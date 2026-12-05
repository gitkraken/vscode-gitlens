import { CancellationError } from '@gitlens/utils/cancellation.js';
import { trace } from '@gitlens/utils/decorators/log.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import type { Event } from '@gitlens/utils/event.js';
import { Emitter } from '@gitlens/utils/event.js';
import type { IntegrationIds } from '../constants.js';
import type { Sources } from '../telemetry.js';
import { areDomainsOnSameHost } from '../utils/domain.utils.js';
import { isNonExpiringZeroTokenIntegrationId, isSelfManagedHostIntegrationId } from '../utils/integration.utils.js';
import type { CloudIntegrationSync } from './cloudIntegrationObservations.js';
import type { ConfiguredIntegrationService } from './configuredIntegrationService.js';
import type {
	GetSessionOptions,
	IntegrationAuthenticationProvider,
	IntegrationAuthenticationSessionDescriptor,
	RejectedTokenRefreshOptions,
} from './integrationAuthenticationProvider.js';
import type { IntegrationAuthenticationService } from './integrationAuthenticationService.js';
import type { ProviderAuthenticationSession } from './models.js';
import { isSupportedCloudIntegrationId } from './models.js';

// The package's implementation of the public `IntegrationAuthenticationProvider` contract, kept out of that module so
// the contract's declarations never reach the internal services these classes are built on.

const maxSmallIntegerV8 = 2 ** 30 - 1; // Max number that can be stored in V8's smis (small integers)

/**
 * What {@link IntegrationAuthenticationProviderBase.getSession} passes down once it has decided the stored
 * session can't be served as-is. `refreshIfExpired` is its own conclusion, not a caller's option.
 */
type GetNewSessionOptions = GetSessionOptions & { refreshIfExpired?: boolean; skipConnect?: boolean };

abstract class IntegrationAuthenticationProviderBase<
	ID extends IntegrationIds = IntegrationIds,
> implements IntegrationAuthenticationProvider {
	protected readonly disposables: Disposable[] = [];
	protected readonly primaryResponses = new WeakMap<ProviderAuthenticationSession, 'named' | 'legacy'>();

	constructor(
		protected readonly authenticationService: IntegrationAuthenticationService,
		protected readonly configuredIntegrationService: ConfiguredIntegrationService,
	) {}

	dispose(): void {
		this.disposables.forEach(d => d.dispose());
	}

	private readonly _onDidChange = new Emitter<void>();
	get onDidChange(): Event<void> {
		return this._onDidChange.event;
	}

	protected abstract get authProviderId(): ID;

	@trace()
	async deleteSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options?: { preserveConfigured?: boolean; signOutMark?: number; sync?: CloudIntegrationSync },
	): Promise<void> {
		const domain = isSelfManagedHostIntegrationId(this.authProviderId) ? descriptor?.domain : undefined;
		const configured = this.configuredIntegrationService.getConfigured(this.authProviderId, {
			domain: domain,
		});

		// Scope the descriptor to cloud so resolveConnectionId targets the cloud variant's id: this is a
		// cloud-only delete, and a mixed local+cloud connection whose local descriptor is primary would
		// otherwise resolve the local id and leave the cloud secret intact.
		const deleted = await this.configuredIntegrationService.deleteStoredSessions(
			this.authProviderId,
			{ ...descriptor, cloud: true },
			true,
			{
				preserveConfigured: options?.preserveConfigured ?? true,
				signOutMark: options?.signOutMark,
				sync: options?.sync,
			},
		);

		if (deleted && configured?.length) {
			this.fireChange();
		}
	}

	@trace()
	async deleteAllSessions(descriptor?: IntegrationAuthenticationSessionDescriptor): Promise<void> {
		await this.clearSessions(descriptor);
	}

	async clearSessions(
		descriptor?: IntegrationAuthenticationSessionDescriptor,
		sync?: CloudIntegrationSync,
	): Promise<boolean> {
		const domain = isSelfManagedHostIntegrationId(this.authProviderId) ? descriptor?.domain : undefined;
		const configured = this.configuredIntegrationService.getConfigured(this.authProviderId, { domain: domain });
		const cleared = await this.configuredIntegrationService.deleteAllStoredSessions(
			this.authProviderId,
			undefined,
			domain,
			sync,
		);
		if (cleared && configured.length) {
			this.fireChange();
		}
		return cleared;
	}

	@trace()
	async getSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options?: GetSessionOptions,
		authority?: CloudIntegrationSync,
	): Promise<ProviderAuthenticationSession | undefined> {
		// KEEP: taken before queueing, so a sign-out while this waits refuses its store.
		const signOutMark = this.configuredIntegrationService.getSignOutMark();
		if (!this.configuredIntegrationService.serializesCredentialAcquisition(this.authProviderId)) {
			return this.acquireSession(descriptor, options, signOutMark, signOutMark, authority);
		}

		const connectionId = descriptor.connectionId || this.getImplicitCloudConnectionId(descriptor, options);
		// KEEP: connecting reaches this provider's own getSession again, so it runs after the queued acquisition.
		const session = await this.configuredIntegrationService.withCredentialAcquisition(
			this.authProviderId,
			connectionId,
			() =>
				this.acquireSession(
					connectionId != null ? { ...descriptor, connectionId: connectionId } : descriptor,
					{ ...options, skipConnect: true },
					signOutMark,
					this.configuredIntegrationService.getStoredWriteMark(),
					authority,
				),
		);
		if (session != null || !options?.createIfNeeded || options.forceNewSession) return session;
		// KEEP: a sign-out or replacement since the mark refused the fetched credential; it is not a missing one.
		if (
			this.configuredIntegrationService.isSessionRetiredSince(
				this.authProviderId,
				{ id: connectionId ?? '', domain: descriptor.domain, cloud: descriptor.cloud },
				signOutMark,
			)
		) {
			return undefined;
		}

		return this.connectNewSession(descriptor, options);
	}

	private getImplicitCloudConnectionId(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options: GetSessionOptions | undefined,
	): string | undefined {
		const connectionId = this.configuredIntegrationService.getConfiguredConnectionId(
			this.authProviderId,
			descriptor.domain,
			true,
		);
		const stored = this.configuredIntegrationService.resolveConnectionId(
			this.authProviderId,
			options?.sync ? { ...descriptor, cloud: true } : descriptor,
		);
		return connectionId === stored ? connectionId : undefined;
	}

	private async acquireSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options: (GetSessionOptions & { skipConnect?: boolean }) | undefined,
		initialSignOutMark: number,
		acquisitionMark: number,
		authority?: CloudIntegrationSync,
	): Promise<ProviderAuthenticationSession | undefined> {
		let signOutMark = initialSignOutMark;
		let session;
		let previousToken;
		let refetched: ProviderAuthenticationSession | undefined;
		if (options?.forceNewSession) {
			if (isSelfManagedHostIntegrationId(this.authProviderId)) {
				const connectionId =
					descriptor.connectionId ||
					this.configuredIntegrationService.getConfiguredConnectionId(
						this.authProviderId,
						descriptor.domain,
						true,
					);
				if (
					!this.configuredIntegrationService.isConnectionConfiguredForHost(
						this.authProviderId,
						connectionId,
						descriptor.domain,
					)
				) {
					return undefined;
				}

				descriptor = { ...descriptor, connectionId: connectionId };
			}
			// Cloud-only delete (see deleteSession): scope to cloud so the cloud variant's id is cleared even
			// when a mixed local+cloud connection's local descriptor is primary. A sign-out, so a token fetched before
			// it is not stored back; the mark is taken after it, so this session's own fetch is not refused.
			await this.configuredIntegrationService.deleteStoredSessions(
				this.authProviderId,
				{ ...descriptor, cloud: true },
				true,
				{ signOut: true, preserveConfigured: isSelfManagedHostIntegrationId(this.authProviderId) },
			);
			signOutMark = this.configuredIntegrationService.getSignOutMark();
			acquisitionMark = signOutMark;
		} else {
			const stored = await this.configuredIntegrationService.getStoredSession(
				this.authProviderId,
				options?.sync ? { ...descriptor, cloud: true } : descriptor,
			);
			previousToken = stored?.accessToken;
			if (options?.sync && options.refetch) {
				refetched = stored;
			} else {
				session = stored;
			}
		}

		const isExpiredSession = session?.expiresAt != null && new Date(session.expiresAt).getTime() < Date.now();
		// A rejected token has to re-resolve even when the stored session looks perfectly healthy: that is
		// the whole point — the provider refused it while its expiry still says valid. Without this the
		// stored session short-circuits here and the refresh below is never reached.
		const scopedRecovery = options?.isRejectedToken?.(session?.accessToken) === true;
		const refreshRejectedToken = scopedRecovery || (options?.refreshRejectedToken === true && session != null);
		if (session == null || isExpiredSession || refreshRejectedToken) {
			session = await this.getNewSession(descriptor, {
				...options,
				refreshIfExpired: isExpiredSession,
				refreshRejectedToken: refreshRejectedToken,
				isRejectedToken: scopedRecovery ? options?.isRejectedToken : undefined,
			});
			if (
				session == null &&
				options?.refetch &&
				refetched != null &&
				this.configuredIntegrationService.isSessionRetiredSince(
					this.authProviderId,
					refetched,
					signOutMark,
					acquisitionMark,
				)
			) {
				throw new CancellationError();
			}

			if (session != null) {
				const primaryResponse = this.primaryResponses.get(session);
				const stored = await this.configuredIntegrationService.storeSession(this.authProviderId, session, {
					signOutMark: signOutMark,
					acquisitionMark: acquisitionMark,
					expectedStoredAccessToken: scopedRecovery ? previousToken : undefined,
					primaryResponse: primaryResponse,
					sync: authority,
				});
				if (authority?.isCurrent() === false) throw new CancellationError();

				const primary =
					primaryResponse === 'named'
						? this.configuredIntegrationService.supersedingPrimary(
								this.authProviderId,
								session,
								signOutMark,
							)
						: undefined;
				if (primary != null) {
					const current = await this.configuredIntegrationService.peekStoredSession(
						this.authProviderId,
						primary,
						true,
						descriptor.domain,
					);
					if (
						current == null ||
						this.configuredIntegrationService.supersedingPrimary(
							this.authProviderId,
							session,
							signOutMark,
						) !== primary
					) {
						throw new CancellationError();
					}

					session = current;
				} else if (!stored) {
					session = await this.configuredIntegrationService.peekStoredSession(
						this.authProviderId,
						session.id,
						session.cloud,
						descriptor.domain,
					);
					options?.isRejectedToken?.(session?.accessToken);
				} else if (refetched?.id != null && refetched.id !== session.id) {
					// The replacement belongs to a different connection (the cloud's primary moved to another
					// account), so it was stored beside the one it replaces rather than over it. Drop the old token
					// as the up-front delete used to, or an unscoped read would keep resolving it until the next sync.
					await this.configuredIntegrationService.deleteStoredSessions(
						this.authProviderId,
						{ ...descriptor, connectionId: refetched.id, cloud: true },
						true,
						{
							preserveConfigured: true,
							signOutMark: signOutMark,
							unobservedSince: signOutMark,
							sync: authority,
						},
					);
				}
			}
		}

		if (session?.cloud && this.configuredIntegrationService.lastCloudLogout > signOutMark) {
			throw new CancellationError();
		}

		if (previousToken !== session?.accessToken) {
			this.fireChange();
		}

		return session;
	}

	protected connectNewSession(
		_descriptor: IntegrationAuthenticationSessionDescriptor,
		_options: GetSessionOptions | undefined,
	): Promise<ProviderAuthenticationSession | undefined> {
		return Promise.resolve(undefined);
	}

	protected abstract getNewSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options?: GetNewSessionOptions,
	): Promise<ProviderAuthenticationSession | undefined>;

	protected fireChange(): void {
		queueMicrotask(() => this._onDidChange.fire());
	}
}

export class CloudIntegrationAuthenticationProvider<
	ID extends IntegrationIds = IntegrationIds,
> extends IntegrationAuthenticationProviderBase<ID> {
	constructor(
		authenticationService: IntegrationAuthenticationService,
		configuredIntegrationService: ConfiguredIntegrationService,
		private readonly _authProviderId: ID,
	) {
		super(authenticationService, configuredIntegrationService);
	}

	protected get authProviderId(): ID {
		return this._authProviderId;
	}

	protected override async getNewSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options?: GetNewSessionOptions,
	): Promise<ProviderAuthenticationSession | undefined> {
		if (options?.forceNewSession) {
			if ((await this.disconnectCloudSession(descriptor)) === 'failure') {
				return undefined;
			}

			void this.connectCloudSession(false, options?.source);
			return undefined;
		}

		// TODO: This is a stopgap to make sure we're not hammering the api on automatic calls to get the session.
		// Ultimately we want to timestamp calls to syncCloudIntegrations and use that to determine whether we should
		// make the call or not.
		// `refreshRejectedToken` joins the list for the same reason `refreshIfExpired` is on it: both mean the
		// session in hand is known-unusable, so skipping the cloud round trip would just re-serve it.
		const session =
			options?.refreshIfExpired ||
			options?.refreshRejectedToken ||
			options?.createIfNeeded ||
			options?.forceNewSession ||
			options?.sync
				? await this.getCloudSession(descriptor, options)
				: undefined;

		if (options?.createIfNeeded && session == null && !options.skipConnect) {
			return this.connectNewSession(descriptor, options);
		}

		return session;
	}

	protected override async connectNewSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options: GetSessionOptions | undefined,
	): Promise<ProviderAuthenticationSession | undefined> {
		const connected = await this.connectCloudSession(true, options?.source);
		if (!connected) return undefined;

		return this.getSession(descriptor, { source: options?.source });
	}

	private connectCloudSession(skipIfConnected: boolean, source: Sources | undefined): Promise<boolean> {
		// Capture in a const so the type guard narrows it to `SupportedCloudIntegrationIds` (a getter
		// access wouldn't narrow), letting us call the service directly without a cast.
		const id = this.authProviderId;
		if (isSupportedCloudIntegrationId(id)) {
			return this.authenticationService.connectCloudIntegrations(
				{ integrationIds: [id], skipIfConnected: skipIfConnected, skipPreSync: true },
				{
					source: source ?? 'integrations',
					detail: {
						action: 'connect',
						integration: id,
					},
				},
			);
		}

		return Promise.resolve(false);
	}

	private async getCloudSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
		options?: RejectedTokenRefreshOptions,
	): Promise<ProviderAuthenticationSession | undefined> {
		const loggedIn = (await this.authenticationService.ctx.account.getAccount()) != null;
		if (!loggedIn) return undefined;

		const cloudIntegrations = this.authenticationService.cloudIntegrations;
		// An unscoped descriptor (no explicit connectionId) would fetch the provider-global primary via
		// `v1/provider-tokens/<provider>`. For a self-managed provider spanning multiple hosts that primary
		// can belong to a different host, so a forced sync of host A would hydrate host B's token here (before
		// reconcile corrects storage). Scope to this host's own configured connection when we have one; fall
		// through to the provider-scoped path only when nothing is configured yet (legacy/first sync).
		const connectionId =
			descriptor.connectionId ??
			(isSelfManagedHostIntegrationId(this.authProviderId)
				? this.configuredIntegrationService.getConfiguredConnectionId(
						this.authProviderId,
						descriptor.domain,
						true,
					)
				: undefined);
		// Refuses a session issued for a DIFFERENT host than the one this connection is keyed by, which would
		// otherwise let host B's token serve host A.
		//
		// A session that names no host is accepted ONLY when it was fetched by a connection id WE have stored
		// for this host. That descriptor is what ties the token to the host, so an absent domain then means the
		// backend did not say rather than that the token belongs elsewhere, and refusing it would strand the
		// refresh.
		//
		// A non-null id is not enough on its own: `descriptor.connectionId` can come from the caller, and with
		// no id at all the fetch goes to the provider-GLOBAL primary endpoint whose token can belong to any
		// configured host. In both of those cases a domainless response must be refused, or a token would be
		// bound to — and sent to — a host it was never issued for.
		const scopedToThisHost = this.configuredIntegrationService.isConnectionConfiguredForHost(
			this.authProviderId,
			connectionId,
			descriptor.domain,
		);
		const isForAnotherHost = (session: { domain: string } | undefined) =>
			session != null &&
			isSelfManagedHostIntegrationId(this.authProviderId) &&
			(!scopedToThisHost || Boolean(session.domain?.trim())) &&
			!areDomainsOnSameHost(session.domain, descriptor.domain);

		const fallbackId =
			connectionId ?? this.configuredIntegrationService.resolveConnectionId(this.authProviderId, descriptor);
		let session = await cloudIntegrations.getConnectionSession(this.authProviderId, undefined, connectionId);
		if (isForAnotherHost(session)) return undefined;
		if (options?.isRejectedToken != null && session?.id != null && session.id !== connectionId) return undefined;

		// GitHub, the cloud self-managed hosts, and Trello return `expiresIn: 0` for a token that never
		// expires; left as 0 the session would be built with `expiresAt = now` and rejected as expired on the
		// next resolution. Map it to the maximum expiry so it isn't refreshed frequently.
		if (session?.expiresIn === 0 && isNonExpiringZeroTokenIntegrationId(this.authProviderId)) {
			session.expiresIn = maxSmallIntegerV8; // maximum expiration length
		}

		// `expiresIn < 60` is a PREDICTION that the token is about to lapse, and it is the only trigger the
		// refresh used to have. It cannot see a token the provider has already refused while the backend
		// still believes it is valid — a revoked grant, retired scopes, an app removed from the org — where
		// `expiresIn` stays high and the doomed token is re-sent on every read. `refreshRejectedToken` is
		// the observed counterpart: the caller saw the provider reject this exact token, so refresh it
		// regardless of what its expiry claims.
		if (
			session != null &&
			(session.expiresIn < 60 ||
				(options?.refreshRejectedToken && (options.isRejectedToken?.(session.accessToken) ?? true)))
		) {
			session = await cloudIntegrations.getConnectionSession(
				this.authProviderId,
				session.accessToken,
				connectionId,
			);
			if (isForAnotherHost(session)) return undefined;
			if (options?.isRejectedToken != null && session?.id != null && session.id !== connectionId) {
				return undefined;
			}
		}

		if (!session) return undefined;

		let sessionProtocol;
		// Only derive a protocol from a domain carrying an explicit scheme; a bare `host:port` (e.g. a
		// self-managed `ghe.example.com:8443`) parses the host as the protocol, corrupting the value.
		if (/^[a-z][a-z\d+\-.]*:\/\//i.test(session.domain)) {
			try {
				sessionProtocol = new URL(session.domain).protocol;
			} catch {
				sessionProtocol = undefined;
			}
		}

		const resolved: ProviderAuthenticationSession = {
			// Prefer the backend's per-connection token id (multi-account); fall back to the resolved
			// primary/legacy connection id so existing single-connection storage keys are preserved.
			id: session.id ?? fallbackId,
			accessToken: session.accessToken,
			scopes: session.scopes ? session.scopes.split(',') : descriptor.scopes,
			account: {
				id: '',
				label: '',
			},
			cloud: true,
			type: session.type,
			expiresAt: new Date(session.expiresIn * 1000 + Date.now()),
			// Note: do not use the session's domain, because the format is different than in our model
			domain: descriptor.domain,
			// That format difference is exactly what `baseUrl` is for: the descriptor's domain is the
			// normalized host this connection is keyed by, so a context path only survives on the wire value.
			// When the backend reports no domain at all, KEEP the address already configured rather than
			// writing `undefined` — `writeSecret` mirrors this onto the descriptor, so falling back to the
			// bare host here would drop a context path the user never changed on the next refresh.
			baseUrl:
				session.domain ||
				this.configuredIntegrationService.getConfiguredBaseUrl(
					this.authProviderId,
					connectionId,
					descriptor.domain,
				),
			protocol: sessionProtocol ?? undefined,
			// Carried for providers whose client needs an app key alongside the token (e.g. Trello).
			appKey: session.appKey,
		};
		if (connectionId == null) {
			this.primaryResponses.set(resolved, session.id == null ? 'legacy' : 'named');
		}
		return resolved;
	}

	private async disconnectCloudSession(
		descriptor: IntegrationAuthenticationSessionDescriptor,
	): Promise<'skip' | 'success' | 'failure'> {
		const loggedIn = (await this.authenticationService.ctx.account.getAccount()) != null;
		if (!loggedIn) return 'skip';

		const cloudIntegrations = this.authenticationService.cloudIntegrations;
		if (!(await cloudIntegrations.disconnect(this.authProviderId, descriptor.connectionId))) return 'failure';

		if (isSelfManagedHostIntegrationId(this.authProviderId)) {
			await this.deleteSession(descriptor, { preserveConfigured: false });
		}

		return 'success';
	}
}
