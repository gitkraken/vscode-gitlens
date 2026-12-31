/**
 * Unattended GitKraken sign-in for E2E workers (#5682).
 *
 * The normal sign-in can't run under the test host: VS Code refuses the "open external website" dialog in tests.
 * Instead a worker signs in by itself:
 *
 * 1. Our own `state` -> `GET <site>/login` with the test account's session cookie and `redirect: manual`; the
 *    sign-in code is in the `Location` of the first 307 (no browser).
 * 2. The `vscode://eamodio.gitlens/login?code=&state=` deep link is handed to the instance through the harness
 *    evaluator (`env.openExternal`); GitLens exchanges the code and signs in.
 * 3. Ready = "Sign Out" on GitLens Settings -> Account, plus "Manage <name>" in Cloud Integrations for every required
 *    provider (a disconnected provider shows "Connect").
 *
 * The backend is chosen by `GK_E2E_ENV` (staging or dev; production only with `GK_E2E_ALLOW_PRODUCTION=1`); the
 * cookie must come from that backend's site.
 * Secrets come from the environment only, and this fixture never logs the cookie, the code, the state or any account
 * text — its diagnostics use fixed vocabularies. GitLens' own log does record the deep link (with its single-use code,
 * exchanged moments later) inside the worker's temp profile, which the harness deletes at teardown.
 *
 * Every sign-in mints a new GitLens token for the test account, and the backend neither expires nor revokes those
 * tokens. Sign in only in the specs that need an account, and never sign out (it is local-only anyway).
 */
import { randomUUID } from 'node:crypto';
import * as process from 'node:process';
import type { FrameLocator } from '@playwright/test';
import type { GitLensPage } from '../pageObjects/gitLensPage.js';
import type { DiagnosisStep } from './signedInDiagnosis.js';
import { describeIntegrationRows, integrationSyncDiagnosis, localTime, runDiagnosis } from './signedInDiagnosis.js';
import type { VSCodeEvaluator } from './vscodeEvaluator.js';

export const signInSecretEnv = 'GK_E2E_ACCESS_TOKEN_COOKIE';

/**
 * `process.env` without the sign-in credentials (`GK_E2E_*`), for every process a test starts: the credentials stay
 * in the Playwright process, which alone signs in, and nothing it spawns — the editor, git, the GK CLI — needs them.
 * Matched without case: Windows names are case-insensitive, so `process.env.GK_E2E_ENV` also reads a `gk_e2e_env`.
 */
export function withoutSignInSecrets(): NodeJS.ProcessEnv {
	return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GK_E2E_')));
}

/** GitKraken backends, as GitLens maps its `gitkraken.env` setting (`src/plus/gk/urlsProvider.ts`). */
export type GkEnvironment = 'production' | 'staging' | 'dev';

const siteHosts: Record<GkEnvironment, string> = {
	production: 'gitkraken.dev',
	staging: 'staging.gitkraken.dev',
	dev: 'dev.gitkraken.dev',
};

/**
 * Each backend's site session cookie. All of them are set on `.gitkraken.dev`, so the staging site also shows
 * production's `accessToken` — which is not the staging session. The dev name is unconfirmed;
 * `GK_E2E_ACCESS_TOKEN_COOKIE_NAME` overrides.
 */
const sessionCookieNames: Record<GkEnvironment, string> = {
	production: 'accessToken',
	staging: 'stagingAccessToken',
	dev: 'devAccessToken',
};

const defaultRequiredIntegrations = ['GitHub', 'GitLab', 'Bitbucket', 'Azure DevOps'];

export interface SignInOptions {
	/** Provider names that must show as connected (e.g. 'GitHub'). Defaults to {@link requiredIntegrations}. */
	requiredIntegrations?: string[];
	/** Simulates Pro when the plan locks a required provider; the spec must end the simulation. */
	simulateProIfLocked?: boolean;
}

export interface SignInDiagnosisContext {
	logFiles: () => string[] | undefined;
	deadline: number;
}

/**
 * The backend this run signs in against: `GK_E2E_ENV` — `staging` or `dev`, or `production` only together with
 * `GK_E2E_ALLOW_PRODUCTION=1`. There is no default: a production sign-in mints a token the backend never expires or
 * revokes, so it has to be asked for explicitly. A code issued by one backend does not exchange on another's API, so
 * the cookie, the code request and GitLens must all point at the same one.
 */
export function gkEnvironment(): GkEnvironment {
	const value = (process.env.GK_E2E_ENV ?? '').trim().toLowerCase();
	if (value === 'staging' || value === 'dev') return value;
	if (value === 'production' || value === 'prod') {
		if (process.env.GK_E2E_ALLOW_PRODUCTION === '1') return 'production';

		throw new Error(
			'GK_E2E_ENV=production also needs GK_E2E_ALLOW_PRODUCTION=1 — a production sign-in mints a token the backend never expires or revokes',
		);
	}

	throw new Error(
		`GK_E2E_ENV must be staging or dev, or production with GK_E2E_ALLOW_PRODUCTION=1 (got "${value || '<unset>'}")`,
	);
}

/** User settings a signed-in worker needs for {@link gkEnvironment} (none for production). */
export function gkEnvironmentUserSettings(): Record<string, unknown> {
	const env = gkEnvironment();
	return env === 'production' ? {} : { 'gitkraken.env': env };
}

/** Whether this run can sign in. Specs gate on it with `test.skip(!canSignIn(), …)`. */
export function canSignIn(): boolean {
	const has = Boolean(process.env[signInSecretEnv]?.trim());
	if (!has && process.env.E2E_REQUIRE_SIGNIN) {
		throw new Error(`${signInSecretEnv} is required (E2E_REQUIRE_SIGNIN) but not set`);
	}

	return has;
}

/**
 * Providers that must show as connected: `E2E_REQUIRED_INTEGRATIONS` (comma-separated) or the cloud git hosts.
 * `none` checks the sign-in alone.
 */
export function requiredIntegrations(): string[] {
	const value = (process.env.E2E_REQUIRED_INTEGRATIONS ?? '').trim();
	if (value.toLowerCase() === 'none') return [];

	const names = value
		.split(',')
		.map(s => s.trim())
		.filter(Boolean);
	return names.length ? names : defaultRequiredIntegrations;
}

export async function signInToGitKraken(
	evaluate: VSCodeEvaluator['evaluate'],
	gitlens: GitLensPage,
	options?: SignInOptions,
	diagnosis?: SignInDiagnosisContext,
): Promise<void> {
	// Trimmed: a stored secret often carries a trailing newline, which would break the cookie header
	const cookie = process.env[signInSecretEnv]?.trim();
	if (!cookie) throw new Error(`${signInSecretEnv} is not set`);

	const required = options?.requiredIntegrations ?? requiredIntegrations();
	const env = gkEnvironment();

	if (env !== 'production') {
		// GitLens honours `gitkraken.env` only in a pre-release (date-versioned) build or in Development mode, and the
		// harness runs extensions in Test mode — a release-versioned build would silently stay on production and the
		// exchange would fail. Say so up front.
		const version = await evaluate(
			vscode => vscode.extensions.getExtension('eamodio.gitlens')?.packageJSON.version as string | undefined,
		);
		if (!(Number(version?.split('.')[0]) > 2020)) {
			throw new Error(
				`GK_E2E_ENV=${env} needs a pre-release build (GitLens ${version ?? '?'} ignores gitkraken.env): run \`pnpm run patch-pre\` before bundling`,
			);
		}
	}

	const start = Date.now();
	const state = randomUUID();
	const code = await getSignInCodeWithRetry(env, cookie, state);
	log(`[${env}] code received in ${Date.now() - start} ms`);

	const delivered = Date.now();
	await evaluate(
		// The host's own scheme (`vscode-insiders`, a fork's) — a `vscode://` link would reach another editor, or none
		async (vscode, query: string) =>
			vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}://eamodio.gitlens/login?${query}`)),
		`code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
	);

	// Signing in opens GitLens Settings -> Account by itself
	const settings = await gitlens.getGitLensWebview('GitLens Settings', 'webviewPanel', 60_000);
	let missing: string | undefined;
	try {
		if (settings == null) throw new Error('GitLens Settings did not open after the sign-in deep link');

		// `locator.waitFor`, not `expect`: a failed matcher puts an ARIA snapshot of its target into Playwright's
		// error-context — here the Account page, with the account's name and e-mail
		await settings.getByText('Sign Out', { exact: true }).first().waitFor({ state: 'visible', timeout: 60_000 });
		log(`signed in after ${Date.now() - delivered} ms; plan: ${JSON.stringify(await accountPlanLabels(settings))}`);

		await settings.getByText('Cloud Integrations', { exact: true }).first().click();
		for (const name of required) {
			const manage = settings.getByText(`Manage ${name}`, { exact: true }).first();
			const isConnected = () =>
				manage.waitFor({ state: 'attached', timeout: 30_000 }).then(
					() => true,
					() => false,
				);

			let connected = await isConnected();
			if (!connected && (await lockedByPlan(settings, name))) {
				if (!options?.simulateProIfLocked) {
					throw new Error(
						`${name} is locked behind Pro on the test account (plan logged above), so whether it is connected can't be seen`,
					);
				}

				log(`${name} is locked behind Pro: simulating Pro to check its connection`);
				await gitlens.startSubscriptionSimulation();
				connected = await isConnected();
			}
			if (!connected) {
				missing = name;
				throw new Error(`${name} is not connected on the test account`);
			}
		}
		log(`integrations connected after ${Date.now() - delivered} ms: ${required.join(', ')}`);
	} catch (ex) {
		const words = settings == null ? ['<no GitLens Settings webview>'] : await settingsStateWords(settings);
		log(`sign-in FAILED — settings state: ${JSON.stringify(words)}`);
		if (diagnosis != null) {
			await logSignInDiagnosis(evaluate, gitlens, settings, missing, diagnosis);
		}
		throw ex;
	}

	// Leave the workbench as a signed-out worker would have it
	await evaluate(async vscode => {
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	});
}

/**
 * Whether Cloud Integrations shows the integration locked behind Pro. A Pro-only integration (Azure DevOps among the
 * defaults) offers "Unlock with Pro" in place of "Manage" on an account without Pro — an expired trial — even while
 * connected, so its connection can't be read from the page: this tells that apart from "not connected".
 */
export async function lockedByPlan(settings: FrameLocator, name: string): Promise<boolean> {
	const row = settings.locator('li.row').filter({ has: settings.getByText(name, { exact: true }) });
	return (await row.getByText('Unlock with Pro', { exact: true }).count()) > 0;
}

function log(message: string): void {
	console.log(`[gk-sign-in] ${message}`);
}

const maxDiagnosisTime = 30_000;

async function logSignInDiagnosis(
	evaluate: VSCodeEvaluator['evaluate'],
	gitlens: GitLensPage,
	settings: FrameLocator | null,
	missing: string | undefined,
	{ logFiles, deadline }: SignInDiagnosisContext,
): Promise<void> {
	const failedAt = localTime();
	const steps: DiagnosisStep[] = [
		{ label: 'integration sync in the GitLens log', run: () => integrationSyncDiagnosis(logFiles()) },
	];
	if (settings != null && missing != null) {
		steps.unshift({ label: 'page when the wait ended', limit: 3000, run: () => integrationRows(settings) });
		steps.push(
			{ label: 'same page before closing it', limit: 3000, run: () => integrationRows(settings) },
			{
				label: 'newly opened page',
				stateful: true,
				run: signal => reopenedIntegrationRows(evaluate, gitlens, settings, missing, signal),
			},
		);
	}

	const lines = await runDiagnosis(steps, Math.min(maxDiagnosisTime, deadline - Date.now()));
	log(`diagnosis, failed at ${failedAt}:\n${lines.join('\n')}`);
}

async function integrationRows(settings: FrameLocator): Promise<string> {
	const rows = await settings.locator('li.row').evaluateAll(elements =>
		elements.map(el => ({
			name: el.querySelector('.row__title > span')?.textContent?.trim() ?? '',
			connected: el.classList.contains('row--connected'),
			locked: el.textContent?.includes('Unlock with Pro') ?? false,
		})),
	);
	return describeIntegrationRows(rows);
}

async function reopenedIntegrationRows(
	evaluate: VSCodeEvaluator['evaluate'],
	gitlens: GitLensPage,
	settings: FrameLocator,
	missing: string,
	signal: AbortSignal,
): Promise<string[]> {
	await gitlens.closeAllEditors();
	await settings.locator('body').waitFor({ state: 'detached', timeout: 5000 });
	signal.throwIfAborted();
	await evaluate(async vscode => {
		await vscode.commands.executeCommand('gitlens.showSettingsPage!integrations');
	});
	signal.throwIfAborted();
	const reopened = await gitlens.getGitLensWebview('GitLens Settings', 'webviewPanel', 10_000);
	if (reopened == null) return ['<the page did not open>'];

	await reopened.locator('li.row').first().waitFor({ state: 'attached', timeout: 10_000 });
	const first = await integrationRows(reopened);
	const appeared = await reopened
		.getByText(`Manage ${missing}`, { exact: true })
		.first()
		.waitFor({ state: 'attached', timeout: 3000 })
		.then(
			() => true,
			() => false,
		);
	return [
		`at ${localTime()}: ${first}`,
		`${missing} ${appeared ? 'is connected on it' : 'did not show as connected on it within 3 s'}`,
	];
}

function sessionCookieName(env: GkEnvironment): string {
	return process.env.GK_E2E_ACCESS_TOKEN_COOKIE_NAME?.trim() || sessionCookieNames[env];
}

/**
 * The code arrives in the first redirect of this request, so `redirect_uri` only selects the flow and never delivers
 * anything here — it stays the value the site is known to accept.
 */
function loginUrl(host: string, state: string): string {
	return `https://${host}/login?state=${encodeURIComponent(state)}&redirect_uri=${encodeURIComponent(
		'vscode://eamodio.gitlens/did-authenticate',
	)}&source=gitlens&ide=code`;
}

/**
 * Headers for the sign-in code request. Off production the site sits behind Cloudflare Access (its API does not), so
 * the request also carries an Access credential: a service token (`GK_E2E_CF_ACCESS_CLIENT_ID` /
 * `GK_E2E_CF_ACCESS_CLIENT_SECRET`) or a browser's short-lived `CF_Authorization` cookie (`GK_E2E_CF_AUTHORIZATION`).
 * Never sent to production.
 */
function siteRequestHeaders(env: GkEnvironment, cookie: string): Record<string, string> {
	const cookies = [`${sessionCookieName(env)}=${cookie}`];
	const headers: Record<string, string> = {};

	if (env !== 'production') {
		const id = process.env.GK_E2E_CF_ACCESS_CLIENT_ID?.trim();
		const secret = process.env.GK_E2E_CF_ACCESS_CLIENT_SECRET?.trim();
		if (id && secret) {
			headers['CF-Access-Client-Id'] = id;
			headers['CF-Access-Client-Secret'] = secret;
		}

		const cfAuthorization = process.env.GK_E2E_CF_AUTHORIZATION?.trim();
		if (cfAuthorization) {
			cookies.push(`CF_Authorization=${cfAuthorization}`);
		}
	}

	headers.Cookie = cookies.join('; ');
	return headers;
}

class SignInCodeError extends Error {
	constructor(
		message: string,
		readonly retryable: boolean,
	) {
		super(message);
	}
}

/**
 * Asking for a code is retried (network blips, 5xx); the exchange is not — a token is minted only when GitLens
 * exchanges the code, so retrying here costs no extra token.
 */
async function getSignInCodeWithRetry(
	env: GkEnvironment,
	cookie: string,
	state: string,
	attempts = 3,
): Promise<string> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await getSignInCode(env, cookie, state);
		} catch (ex) {
			if (attempt >= attempts || (ex instanceof SignInCodeError && !ex.retryable)) throw ex;

			log(`code request failed (attempt ${attempt}/${attempts}), retrying`);
			await new Promise(resolve => setTimeout(resolve, 1000 * 2 ** (attempt - 1)));
		}
	}
}

async function getSignInCode(env: GkEnvironment, cookie: string, state: string): Promise<string> {
	const host = siteHosts[env];

	let rsp: Response;
	try {
		rsp = await fetch(loginUrl(host, state), { redirect: 'manual', headers: siteRequestHeaders(env, cookie) });
	} catch (ex) {
		// Network-level failure (DNS, TLS, reset): report the error kind only — the URL carries the state
		const cause =
			ex instanceof Error && ex.cause instanceof Error
				? ((ex.cause as { code?: string }).code ?? ex.cause.name)
				: undefined;
		throw new SignInCodeError(
			`${host} sign-in code request failed (${ex instanceof Error ? ex.name : 'error'}${cause ? `: ${cause}` : ''})`,
			true,
		);
	}

	const location = rsp.headers.get('location');
	const url = location != null ? new URL(location, `https://${host}`) : undefined;
	if (url != null && url.host !== host) {
		// Never follow a redirect across hosts: the cookie belongs to another backend's site, or the flow moved
		throw new SignInCodeError(
			url.host.endsWith('.cloudflareaccess.com')
				? `${host} is behind Cloudflare Access (${url.host}); set GK_E2E_CF_ACCESS_CLIENT_ID/_SECRET (service token) or GK_E2E_CF_AUTHORIZATION`
				: `${host} redirected to another host (${url.host}); is the cookie from the ${host} site?`,
			false,
		);
	}

	const code = url?.searchParams.get('code');
	if (!code) {
		// Host and path only — the query carries the state (and the code when there is one). A redirect without a
		// code (or a 4xx) means the cookie or the flow is wrong, so only a 5xx is worth retrying
		const target = url != null ? `${url.host}${url.pathname}` : `no Location; ${await describePage(rsp)}`;
		throw new SignInCodeError(
			`${host} did not return a sign-in code (HTTP ${rsp.status} -> ${target}); the cookie may have been signed out or rotated`,
			rsp.status >= 500,
		);
	}

	return code;
}

/**
 * What a page answer (no redirect) looks like, in fixed trait labels only — nothing the response controls is copied
 * out: tells "the session was not recognized" (the site's login page) from "the flow is client-side".
 */
async function describePage(rsp: Response): Promise<string> {
	try {
		const body = await rsp.text();
		const traits = [
			rsp.headers.get('content-type')?.startsWith('text/html') && 'html',
			/<title[^>]*>\s*Log ?in\b/i.test(body) && 'login page title',
			/type=["']?password/i.test(body) && 'password field',
			/sign[ -]?in|log[ -]?in/i.test(body) && 'sign-in words',
			/window\.location|location\.(href|replace)|http-equiv=["']?refresh/i.test(body) && 'client-side redirect',
			/__NEXT_DATA__|id=["']root["']|id=["']app["']/i.test(body) && 'SPA shell',
		].filter(Boolean);
		return `body: ${body.length} chars, ${traits.join(', ') || 'no known traits'}`;
	} catch {
		return 'body: unreadable';
	}
}

/**
 * The plan labels on the Account page, so a later failure shows what the account looked like (plans live per backend,
 * and a trial expires on its own). Exact labels only — the page also carries plan-comparison copy, so this is a hint,
 * not a verdict.
 */
async function accountPlanLabels(settings: FrameLocator): Promise<string[]> {
	const label =
		/^(GitLens )?(Community|Pro|Advanced|Teams|Business|Enterprise|Student)( Trial| \(Trial\)| Preview)?$/;
	return (await settingsTexts(settings)).filter(s => label.test(s)).slice(0, 6);
}

/** Only fixed state words survive — never e-mails, names or values. */
async function settingsStateWords(settings: FrameLocator): Promise<string[]> {
	const state =
		/^(Sign Out|Sign In|Not signed in|Signed in on this device|Manage [A-Za-z ]+|Connect|Cloud Integrations|\d+\/\d+)$/;
	const texts = await settingsTexts(settings);
	return texts.length ? texts.filter(s => state.test(s)) : ['<settings unreadable>'];
}

/** The distinct text nodes of the settings page, shadow roots included. */
async function settingsTexts(settings: FrameLocator): Promise<string[]> {
	try {
		return await settings.locator('body').evaluate(root => {
			const parts = new Set<string>();
			const walk = (node: Node): void => {
				if (node.nodeType === Node.TEXT_NODE) {
					const text = node.textContent?.trim();
					if (text) {
						parts.add(text);
					}
				}

				const shadowRoot = (node as Element).shadowRoot;
				if (shadowRoot) {
					shadowRoot.childNodes.forEach(walk);
				}

				node.childNodes.forEach(walk);
			};
			walk(root);
			return [...parts];
		});
	} catch {
		return [];
	}
}
