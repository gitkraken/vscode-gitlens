import type { GitRemote } from '@gitlens/git/models/remote.js';
import { CancellationError } from '@gitlens/utils/cancellation.js';
import { gate } from '@gitlens/utils/decorators/gate.js';
import { debug } from '@gitlens/utils/decorators/log.js';
import type { Disposable } from '@gitlens/utils/disposable.js';
import type { IntegrationIds, SupportedCloudIntegrationIds } from '../constants.js';
import {
	GitCloudHostIntegrationId,
	GitSelfManagedHostIntegrationId,
	IssuesCloudHostIntegrationId,
	IssuesSelfManagedHostIntegrationId,
} from '../constants.js';
import type { IntegrationServiceContext } from '../context.js';
import type { IntegrationService } from '../integrationService.js';
import type { GitHostIntegration } from '../models/gitHostIntegration.js';
import type { ApiClients } from '../providers/apiClients.js';
import type { Source } from '../telemetry.js';
import { isSelfManagedHostIntegrationId, supportedIntegrationIds } from '../utils/integration.utils.js';
import { CloudIntegrationAuthenticationProvider } from './cloudIntegrationAuthenticationProvider.js';
import type { CloudIntegrationSync } from './cloudIntegrationObservations.js';
import type { CloudIntegrationService } from './cloudIntegrationService.js';
import type { ConfiguredIntegrationService } from './configuredIntegrationService.js';
import type {
	IntegrationAuthenticationProvider,
	IntegrationAuthenticationSessionDescriptor,
} from './integrationAuthenticationProvider.js';
import type { ProviderAuthenticationSession, RelationshipSessionGuard } from './models.js';
import { getSessionIdentity, sessionExpiry } from './models.js';
import { ObservedAuthenticationProvider } from './observedAuthenticationProvider.js';

export type TrackedSession = (() => Promise<boolean>) & { readonly isRetired: () => boolean };

export class IntegrationAuthenticationService implements Disposable {
	private disposed = false;
	private readonly providers = new Map<IntegrationIds, IntegrationAuthenticationProvider>();

	constructor(
		private readonly configuredIntegrationService: ConfiguredIntegrationService,
		readonly ctx: IntegrationServiceContext,
		/**
		 * Lazy accessor for the owning {@link IntegrationService}. Injected by the composition root
		 * ({@link createIntegrationManager}) to break the auth↔service construction cycle without a
		 * mutable setter or a host round-trip; only resolved at runtime (long after construction).
		 */
		private readonly getIntegrationService: () => IntegrationService,
		/** The package's cloud token-exchange client, constructed by the composition root. */
		readonly cloudIntegrations: CloudIntegrationService,
	) {}

	dispose(): void {
		if (this.disposed) return;

		this.disposed = true;
		this.providers.forEach(p => p.dispose());
		this.providers.clear();
	}

	/**
	 * Initiates the cloud-integration connect flow on the owning service. Cloud auth providers call
	 * this when they need a session that doesn't exist yet (see
	 * {@link CloudIntegrationAuthenticationProvider}).
	 */
	connectCloudIntegrations(
		connect: { integrationIds: SupportedCloudIntegrationIds[]; skipIfConnected?: boolean; skipPreSync?: boolean },
		source?: Source,
	): Promise<boolean> {
		return this.getIntegrationService().connectCloudIntegrations(connect, source);
	}

	/**
	 * Resolves the connected git-host integration for a `GitRemote`, via the owning service. Lets
	 * package-internal callers (e.g. the Bitbucket provider) resolve a remote's integration without a
	 * host round-trip.
	 */
	getByRemote(remote: GitRemote): Promise<GitHostIntegration | undefined> {
		return this.getIntegrationService().getByRemote(remote);
	}

	/** Resolves the per-integration `ignoreSSLErrors` flag via the owning service (host-config-backed). */
	ignoreSSLErrors(integration: GitHostIntegration | { id: IntegrationIds; domain?: string }): boolean | 'force' {
		return this.getIntegrationService().ignoreSSLErrors(integration);
	}

	/** The package-built per-provider API clients, via the owning service (built once + memoized there). */
	get apis(): ApiClients {
		return this.getIntegrationService().apis;
	}

	async get(providerId: IntegrationIds): Promise<IntegrationAuthenticationProvider> {
		return this.ensureProvider(providerId);
	}

	async clearAbsentCloudScope(
		id: IntegrationIds,
		descriptor: IntegrationAuthenticationSessionDescriptor,
		sync: CloudIntegrationSync,
	): Promise<boolean> {
		const provider = await this.get(id);
		if (provider instanceof CloudIntegrationAuthenticationProvider) {
			return provider.clearSessions(descriptor, sync);
		}

		return this.configuredIntegrationService.dispatchHostListRetirement(id, descriptor.domain, sync, () =>
			provider.deleteAllSessions(descriptor),
		);
	}

	isCloudListCurrent(id: IntegrationIds, domain: string, sync: CloudIntegrationSync): boolean {
		return (
			!this.disposed &&
			sync.isCurrent() &&
			!this.configuredIntegrationService.hasNewCloudConnection(id, domain, sync.mark)
		);
	}

	getSignOutMark(): number {
		return this.configuredIntegrationService.getSignOutMark();
	}

	captureConfiguredConnection(id: IntegrationIds, connectionId: string): Promise<(() => boolean) | undefined> {
		return this.configuredIntegrationService.captureConfiguredConnection(id, connectionId);
	}

	async trackStoredRelationshipSession(
		id: IntegrationIds,
		session: ProviderAuthenticationSession,
		options?: { throwOnLookupError?: boolean },
	): Promise<RelationshipSessionGuard | undefined> {
		const isCurrent = await this.configuredIntegrationService.captureStoredRelationshipCurrency(id, session);
		return isCurrent == null
			? undefined
			: { isCurrent: isCurrent, verify: this.trackStoredSession(id, session, true, options?.throwOnLookupError) };
	}

	trackStoredSession(
		id: IntegrationIds,
		session: ProviderAuthenticationSession,
		checkExpiry = false,
		throwOnLookupError = false,
	): TrackedSession {
		const store = this.configuredIntegrationService;
		const mark = store.getStoredWriteMark();
		const identity = getSessionIdentity(session);
		const isCurrent = async () => {
			if (store.isStoredWriteRetiredSince(id, session, mark)) return false;

			const lookup = store.peekStoredSession(id, session.id, session.cloud ?? false, session.domain);
			const current = await (throwOnLookupError ? lookup : lookup.catch(() => undefined));
			return (
				current != null &&
				!store.isStoredWriteRetiredSince(id, session, mark) &&
				getSessionIdentity(current) === identity &&
				current.account?.id === session.account?.id &&
				(!checkExpiry || sessionExpiry(current.expiresAt) > Date.now())
			);
		};
		return Object.assign(isCurrent, { isRetired: () => store.isStoredWriteRetiredSince(id, session, mark) });
	}

	trackIssuedSession(
		id: IntegrationIds,
		session: ProviderAuthenticationSession,
		isHostSessionCurrent: () => Promise<boolean>,
		observeHostChanges?: boolean,
	): TrackedSession {
		const provider = this.providers.get(id);
		return provider instanceof ObservedAuthenticationProvider
			? Object.assign(isHostSessionCurrent, { isRetired: provider.trackSession(session, observeHostChanges) })
			: this.trackStoredSession(id, session);
	}

	/** The id of the connection a descriptor naming none reads: the primary configured for its host. */
	getPrimaryConnectionId(providerId: IntegrationIds, descriptor: IntegrationAuthenticationSessionDescriptor): string {
		return this.configuredIntegrationService.resolveConnectionId(providerId, descriptor);
	}

	@debug()
	async reset(): Promise<void> {
		// TODO: This really isn't ideal, since it will only work for "cloud" providers as we won't have any more specific descriptors
		await Promise.allSettled(
			supportedIntegrationIds.map(async providerId =>
				(await this.ensureProvider(providerId)).deleteAllSessions(),
			),
		);
	}

	supports(providerId: string): boolean {
		// Linear, Trello and Asana are cloud-backed issue integrations (same as Jira): `ensureProvider` registers a
		// cloud auth provider for them, so a disconnect must offer to sign out of the cloud token too —
		// otherwise the backend token and configured connection survive the disable.
		switch (providerId) {
			case GitCloudHostIntegrationId.AzureDevOps:
			case GitSelfManagedHostIntegrationId.AzureDevOpsServer:
			case GitCloudHostIntegrationId.Bitbucket:
			case GitCloudHostIntegrationId.GitLab:
			case IssuesCloudHostIntegrationId.Jira:
			case IssuesSelfManagedHostIntegrationId.JiraServer:
			case IssuesCloudHostIntegrationId.Linear:
			case IssuesCloudHostIntegrationId.Trello:
			case IssuesCloudHostIntegrationId.Asana:
			case GitCloudHostIntegrationId.GitHub:
				return true;
			default:
				return false;
		}
	}

	@gate()
	private async ensureProvider(providerId: IntegrationIds): Promise<IntegrationAuthenticationProvider> {
		if (this.disposed) throw new CancellationError();

		let provider = this.providers.get(providerId);
		if (provider != null) return provider;

		const hostProvider = await this.ctx.hooks?.createAuthenticationProvider?.({
			id: providerId,
		});
		if (this.disposed) {
			hostProvider?.dispose();
			throw new CancellationError();
		}
		if (hostProvider != null) {
			provider = new ObservedAuthenticationProvider(
				hostProvider,
				isSelfManagedHostIntegrationId(providerId),
				(publication, domains) =>
					this.getIntegrationService().onSessionPublishing(providerId, publication, domains),
				{ id: providerId, store: this.configuredIntegrationService },
			);
			this.providers.set(providerId, provider);
			return provider;
		}

		// Every cloud integration shares one provider, parameterized by id (cloud-only).
		switch (providerId) {
			case GitCloudHostIntegrationId.GitHub:
			case GitSelfManagedHostIntegrationId.CloudGitHubEnterprise:
			case GitCloudHostIntegrationId.GitLab:
			case GitSelfManagedHostIntegrationId.CloudGitLabSelfHosted:
			case GitCloudHostIntegrationId.AzureDevOps:
			case GitSelfManagedHostIntegrationId.AzureDevOpsServer:
			case GitCloudHostIntegrationId.Bitbucket:
			case GitSelfManagedHostIntegrationId.BitbucketServer:
			case IssuesCloudHostIntegrationId.Jira:
			case IssuesSelfManagedHostIntegrationId.JiraServer:
			case IssuesCloudHostIntegrationId.Linear:
			case IssuesCloudHostIntegrationId.Trello:
			case IssuesCloudHostIntegrationId.Asana:
				provider = new CloudIntegrationAuthenticationProvider(
					this,
					this.configuredIntegrationService,
					providerId,
				);
				break;
			default:
				throw new Error(`No authentication provider registered for integration '${String(providerId)}'`);
		}

		this.providers.set(providerId, provider);
		return provider;
	}
}
