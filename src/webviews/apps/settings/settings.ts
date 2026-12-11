import './settings.scss';
import type { Remote, Subscription } from '@eamodio/supertalk';
import { subscribe } from '@eamodio/supertalk';
import { ContextProvider, provide } from '@lit/context';
import * as l10n from '@vscode/l10n';
import { html, nothing } from 'lit';
import { customElement, query } from 'lit/decorators.js';
import { isMac } from '@env/platform.js';
import { localizedContent } from '@gitlens/components/localizedContent.js';
import type { SettingsServices } from '../../settings/settingsService.js';
import { SignalWatcherWebviewApp } from '../shared/appBase.js';
import { createOnboardingDismissals, onboardingDismissalsContext } from '../shared/contexts/onboardingDismissals.js';
import { createDefaultSubscriptionContextState, subscriptionContext } from '../shared/contexts/subscription.js';
import { setDefaultDateLocales } from '../shared/date.js';
import { subscribeAll } from '../shared/events/subscriptions.js';
import { getHost } from '../shared/host/context.js';
import { RpcController } from '../shared/rpc/rpcController.js';
import { SettingsActions } from './actions.js';
import { settingsAppStyles } from './settings.css.js';
import type { SettingsState } from './state.js';
import { createSettingsState, settingsStateContext } from './state.js';
import './components/settings-detail.js';
import './components/settings-nav.js';
import '../shared/components/button.js';
import '@gitlens/components/components/codeIcon.js';
import '../shared/components/gitlens-logo-circle.js';
import '../shared/components/gl-error-banner.js';
import '../shared/components/segmented/segmented.js';
import '../shared/components/skeleton-loader.js';
import '../shared/components/split-panel/split-panel.js';

/** Keeps the nav rail usable but never dominant while dragging the divider */
function navSnap({ pos, size }: { pos: number; size: number }): number {
	if (size <= 0) return pos;

	const px = (pos / 100) * size;
	const clamped = Math.max(170, Math.min(480, px));
	return (clamped / size) * 100;
}

@customElement('gl-settings-app')
export class GlSettingsApp extends SignalWatcherWebviewApp {
	static override styles = [settingsAppStyles];

	@query('#search')
	private _search?: HTMLInputElement;

	private _host = getHost();

	/** Instance-owned state — created here with persistence support, passed to actions as a parameter. */
	@provide({ context: settingsStateContext })
	private _state: SettingsState = createSettingsState(this._host.storage);

	/**
	 * Subscription context for `gl-settings-account` (Account section) and the nav's avatar. Seeded with
	 * defaults, then swapped to the host-side RemoteSignals in `_onRpcReady` (same bridge as Graph/Home),
	 * so account/avatar state stays live without copying through the settings state signals.
	 */
	private readonly _subscriptionCtx = new ContextProvider(this, {
		context: subscriptionContext,
		initialValue: createDefaultSubscriptionContextState(),
	});

	private readonly _onboardingDismissals = createOnboardingDismissals();

	private readonly _onboardingDismissalsProvider = new ContextProvider(this, {
		context: onboardingDismissalsContext,
		initialValue: this._onboardingDismissals,
	});

	private _actions?: SettingsActions;
	/**
	 * RPC event subscription — released at disconnect (before the actions its subscriber captured
	 * are disposed) and recreated per ready against the new session's actions.
	 */
	private _eventsSubscription?: Subscription;
	private _stopAutoPersist?: () => void;

	protected override readonly _rpc = new RpcController<SettingsServices>(this, {
		rpcOptions: {
			webviewId: () => this._webview?.webviewId,
			webviewInstanceId: () => this._webview?.webviewInstanceId,
			endpoint: () => this._host.createEndpoint(),
		},
		onReady: services => this._onRpcReady(services),
		onError: error => this._state.error.set(error.message),
	});

	override connectedCallback(): void {
		super.connectedCallback?.();

		this.consumeContext();

		window.addEventListener('keydown', this.handleGlobalKeyDown);
	}

	override disconnectedCallback(): void {
		window.removeEventListener('keydown', this.handleGlobalKeyDown);

		// Unsubscribe BEFORE the actions/state below are disposed: the retained handle would
		// otherwise re-issue its subscriber — which closes over those disposed objects — on the
		// next handshake, ahead of `_onRpcReady`'s replacement. A fresh subscription is created
		// per ready anyway, so nothing is lost by releasing this one here.
		this._eventsSubscription?.unsubscribe();
		this._eventsSubscription = undefined;

		this._stopAutoPersist?.();
		this._stopAutoPersist = undefined;

		this._actions?.dispose();
		this._actions = undefined;

		this._onboardingDismissals.dispose();

		// `resetAll()` only — `dispose()` is permanent teardown (it clears the signal
		// registrations), and this element can reconnect during startup churn; a disposed state
		// group would make the next session's `startAutoPersist()` watch nothing.
		this._state.resetAll();

		super.disconnectedCallback?.();
	}

	private async _onRpcReady(services: Remote<SettingsServices>): Promise<void> {
		const s = this._state;

		try {
			const [settings, subscription] = await Promise.all([services.settings, services.subscription]);

			// Subscription changes invalidate the promo cache (`gl-feature-badge`).
			this._promos.connect(this._rpc.connection!);

			const actions = new SettingsActions(s, services, settings);
			this._actions = actions;

			// Swap the subscription context to the host-side RemoteSignals directly (no copy), exactly as
			// Graph/Home do — this feeds `gl-settings-account` and the nav's avatar. Supertalk proxy properties
			// are thenable at runtime.
			/* eslint-disable @typescript-eslint/await-thenable -- Supertalk proxy properties are thenable at runtime */
			const [
				subscriptionSignal,
				orgSettingsSignal,
				avatarSignal,
				hasAccountSignal,
				orgCountSignal,
				aiUsageSignal,
			] = await Promise.all([
				subscription.subscriptionState,
				subscription.orgSettingsState,
				subscription.avatarState,
				subscription.hasAccountState,
				subscription.organizationsCountState,
				subscription.aiUsageState,
			]);
			/* eslint-enable @typescript-eslint/await-thenable */
			this._subscriptionCtx.setValue(
				{
					subscription: subscriptionSignal,
					orgSettings: orgSettingsSignal,
					avatar: avatarSignal,
					hasAccount: hasAccountSignal,
					organizationsCount: orgCountSignal,
					aiUsage: aiUsageSignal,
				},
				true,
			);

			this._onboardingDismissals.connect(this._rpc.connection!);

			this._stopAutoPersist = s.startAutoPersist();

			// Subscribe to events FIRST so changes during the initial fetch aren't missed — synchronous:
			// `subscribe()` buffers the wire subscribe until the connection's handshake completes.
			// Recreated per ready (not `??=`): the subscriber closes over this session's state/actions —
			// see the equivalent note in commitDetails.ts.
			this._eventsSubscription?.unsubscribe();
			this._eventsSubscription = subscribe<SettingsServices>(this._rpc.connection!, async remoteServices => {
				const [settings, integrations, ai, agents, walkthrough, notifications] = await Promise.all([
					remoteServices.settings,
					remoteServices.integrations,
					remoteServices.ai,
					remoteServices.agents,
					remoteServices.walkthrough,
					remoteServices.notifications,
				]);

				return subscribeAll([
					() =>
						settings.onConfigChanged(snapshot => {
							setDefaultDateLocales(snapshot.config.defaultDateLocale);
							s.config.set(snapshot.config);
							s.customSettings.set(snapshot.customSettings);
							s.hiddenRefPatterns.set(snapshot.hiddenRefPatterns);
						}),
					() =>
						settings.onAnchorRequested(e => {
							actions.openAnchor(e.anchor, e.remotesRequest);
						}),
					// Shared-service events feeding the Cloud Integrations & AI panels (and the Autolinks banner)
					() =>
						integrations.onIntegrationsChanged(data => {
							s.cloudIntegrations.set(data.integrations);
						}),
					() =>
						ai.onModelChanged(() => {
							// Fires for scope-only changes too (the payload is always the global model), so
							// route through `refreshAiModels()` to re-read both it and the scoped list rather
							// than setting `s.aiModel` from a payload that may not reflect what changed.
							void actions.refreshAiModels();
						}),
					() =>
						ai.onStateChanged(state => {
							s.aiState.set(state);
						}),
					// Get Started walkthrough steps' live progress
					() =>
						walkthrough.onProgressChanged(progress => {
							s.walkthrough.set(progress);
						}),
					() =>
						agents.onAgentsChanged(list => {
							s.agents.set(list);
						}),
					() =>
						agents.onClaudeLiveListingChanged(state => {
							s.claudeLiveListing.set(state);
						}),
					// The Notifications category (its visibility, the nav's unread count, and the inbox)
					() =>
						notifications.onNotificationsChanged(state => {
							s.notifications.set(state);
						}),
				]);
			});
			// Wait for the subscriptions to land before the initial fetch below, preserving the
			// subscribe-before-fetch guarantee (`ready` settles once, so reconnects don't re-wait).
			await this._eventsSubscription.ready;

			const context = await settings.getInitialContext();
			setDefaultDateLocales(context.config.defaultDateLocale);
			s.config.set(context.config);
			s.customSettings.set(context.customSettings);
			s.hiddenRefPatterns.set(context.hiddenRefPatterns);
			s.version.set(context.version);
			s.scopes.set(context.scopes);
			// The persisted scope can outlive its validity (e.g. workspace scope
			// restored with no folder open) — writes must never land in a scope
			// that isn't offered
			if (!context.scopes.some(([scope]) => scope === s.scope.get())) {
				s.scope.set('user');
			}
			if (context.anchor) {
				actions.openAnchor(context.anchor, context.remotesRequest);
			}
			s.loading.set(false);

			// Populate the shared-service signals progressively — the panels show
			// skeletons until each resolves, so none of these gate `loading`
			void actions.loadSharedServices();
		} catch (ex) {
			// Keep the loading gate up — rendering interactive controls over
			// missing config would show (and write) the wrong values
			s.error.set(ex instanceof Error ? ex.message : String(ex));
		}
	}

	private handleGlobalKeyDown = (e: KeyboardEvent): void => {
		// The native find widget is disabled (it can't see into the per-category
		// shadow DOM), so the platform find shortcut routes to the app's own
		// search. Modifier guard mirrors search-box.ts — plain ctrl+F on macOS
		// is cursor-forward inside text inputs and must not be hijacked.
		if (
			e.key.toLowerCase() === 'f' &&
			!e.shiftKey &&
			!e.altKey &&
			((e.metaKey && !e.ctrlKey && isMac) || (e.ctrlKey && !e.metaKey && !isMac))
		) {
			e.preventDefault();
			this._search?.focus();
			this._search?.select();
		}
	};

	private handleSearchInput(e: Event): void {
		this._actions?.setQuery((e.target as HTMLInputElement).value);
	}

	private handleSearchKeyDown(e: KeyboardEvent): void {
		if (e.key === 'Escape' && this._state.query.get()) {
			e.preventDefault();
			this._actions?.setQuery('');
			if (this._search != null) {
				this._search.value = '';
			}
		}
	}

	private handleSearchClear(): void {
		this._actions?.setQuery('');
		if (this._search != null) {
			this._search.value = '';
		}
		this._search?.focus();
	}

	override render(): unknown {
		const s = this._state;
		const scopes = s.scopes.get();

		return html`<gl-error-banner .error=${s.error}></gl-error-banner>
			<div class="app" aria-busy=${s.loading.get()}>
				<header class="header">
					<div class="header__brand">
						<gitlens-logo-circle aria-hidden="true"></gitlens-logo-circle>
						<h1 class="header__title">${l10n.t('GitLens Settings')}</h1>
						${
							s.version.get()
								? html`<a
										class="header__version"
										href="https://github.com/gitkraken/vscode-gitlens/blob/main/CHANGELOG.md"
										aria-label=${l10n.t('GitLens {version} — open the CHANGELOG', {
											version: s.version.get(),
										})}
										title=${l10n.t('Open the CHANGELOG')}
										>v${s.version.get()}</a
									>`
								: nothing
						}
					</div>
					<div class="header__search">
						<code-icon icon="search" aria-hidden="true"></code-icon>
						<input
							id="search"
							type="search"
							placeholder=${l10n.t('Search settings (try a name like {setting})', {
								setting: 'gitlens.currentLine.format',
							})}
							aria-label=${l10n.t('Search settings')}
							spellcheck="false"
							.value=${s.query.get()}
							?disabled=${s.loading.get()}
							@input=${this.handleSearchInput}
							@keydown=${this.handleSearchKeyDown}
						/>
						${
							s.query.get()
								? html`<gl-button
										class="header__search-clear"
										appearance="input"
										tooltip=${l10n.t('Clear')}
										aria-label=${l10n.t('Clear search')}
										@click=${this.handleSearchClear}
									>
										<code-icon icon="close"></code-icon>
									</gl-button>`
								: nothing
						}
					</div>
					${
						scopes.length > 1
							? html`<div class="header__scope">
									<span id="scope-label">${l10n.t('Save for')}</span>
									<gl-segmented-control
										label=${l10n.t('Save settings for')}
										.options=${scopes.map(([value, label]) => ({ value: value, label: label }))}
										.value=${s.scope.get()}
										@gl-change-value=${(e: Event) =>
											this._actions?.setScope(
												((e.target as HTMLElement & { value?: string }).value ?? 'user') as
													| 'user'
													| 'workspace',
											)}
									></gl-segmented-control>
								</div>`
							: nothing
					}
				</header>
				${
					s.loading.get()
						? s.error.get() != null
							? html`<div class="body body--error" role="alert">
									<code-icon icon="error" aria-hidden="true"></code-icon>
									<span>
										${localizedContent(
											l10n.t('GitLens Settings couldn’t load — {error}. {reload} to try again.'),
											{
												error: s.error.get()!,
												reload: html`<a href="command:workbench.action.reloadWindow"
													>${l10n.t('Reload the window')}</a
												>`,
											},
										)}
									</span>
								</div>`
							: html`<div class="body body--loading">
									<div class="body--loading__nav" aria-hidden="true">
										<skeleton-loader lines="12"></skeleton-loader>
									</div>
									<div class="body--loading__detail" aria-hidden="true">
										<skeleton-loader lines="6"></skeleton-loader>
									</div>
								</div>`
						: html`<gl-split-panel
								class="body"
								primary="start"
								.position=${s.navPosition.get()}
								.snap=${navSnap}
								@gl-split-panel-change=${(e: CustomEvent<{ position: number }>) =>
									s.navPosition.set(e.detail.position)}
							>
								<gl-settings-nav
									slot="start"
									class="body__nav"
									.onSelect=${(id: string) => this._actions?.selectCategory(id)}
								></gl-settings-nav>
								<main slot="end" class="body__detail">
									<gl-settings-detail .actions=${this._actions}></gl-settings-detail>
								</main>
							</gl-split-panel>`
				}
			</div>`;
	}
}
