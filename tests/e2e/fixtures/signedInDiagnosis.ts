// KEEP: the CI log is public — print fixed phrases, times, counts, HTTP statuses and names from the lists below,
// never text copied from the GitLens log, a page, a response or an error
import { readFileSync } from 'node:fs';

const providerNames = new Map<string, string>([
	['github', 'GitHub'],
	['cloud-github-enterprise', 'GitHub Enterprise'],
	['githubenterprise', 'GitHub Enterprise'],
	['gitlab', 'GitLab'],
	['cloud-gitlab-self-hosted', 'GitLab Self-Hosted'],
	['gitlabselfhosted', 'GitLab Self-Hosted'],
	['bitbucket', 'Bitbucket'],
	['bitbucket-server', 'Bitbucket Data Center'],
	['bitbucketserver', 'Bitbucket Data Center'],
	['azuredevops', 'Azure DevOps'],
	['azure', 'Azure DevOps'],
	['azure-devops-server', 'Azure DevOps Server'],
	['azuredevopsserver', 'Azure DevOps Server'],
	['jira', 'Jira'],
	['jira-server', 'Jira Data Center'],
	['jiraserver', 'Jira Data Center'],
	['linear', 'Linear'],
	['trello', 'Trello'],
	['asana', 'Asana'],
]);
const integrationNames = new Set(providerNames.values());
const pullRequestStates = new Set(['open', 'opened', 'closed', 'merged']);

function providerName(id: string): string {
	return providerNames.get(id.toLowerCase()) ?? 'another provider';
}

// KEEP: whole error phrases only — a bare word also matches the name of a project or an account
const failureKinds: [pattern: RegExp, kind: string][] = [
	[/\brate limit (?:exceeded|reached)|exceeding usage of resource|Too Many Requests/i, 'rate limit'],
	[/Service Unavailable|Bad Gateway|Gateway Time-?out|Internal Server Error/i, 'server error'],
	[
		/\btimed out\b|\b(?:connection|request|connect) timeout\b|ETIMEDOUT|TimeoutError|Timeout (?:after )?\d+ms/i,
		'timeout',
	],
	[/AbortError|CancellationError|(?:was|been) (?:aborted|cancell?ed)/i, 'cancelled'],
	[/fetch failed|ECONNRE\w+|ENOTFOUND|EAI_AGAIN|socket hang up/i, 'network error'],
	[
		/AuthenticationError|Authentication (?:is )?required|credentials (?:are either invalid|do not have)|(?::|\)) (?:Unauthorized|Forbidden)\b/i,
		'authentication error',
	],
];

function failureKind(text: string): string {
	const status =
		/(?:\bHTTP(?:\/[\d.]+)? |\bstatus(?: code)?:? |\bfailure |\bfailed: )([45]\d\d)\b(?! items| ?ms\b)|(?:\bfailure |: )\(([45]\d\d)\)/i.exec(
			text,
		);
	if (status != null) return `HTTP ${status[1] ?? status[2]}`;

	return failureKinds.find(([pattern]) => pattern.test(text))?.[1] ?? 'other error';
}

type LogEvent = { pattern: RegExp; describe: (match: RegExpExecArray, text: string) => string };

const integrationSyncEvents: LogEvent[] = [
	{
		pattern: /Failed to get connected providers from cloud/,
		describe: (_, text) => `the list of connections was refused (${failureKind(text)})`,
	},
	{
		pattern: /Retryable failure \((\d{3})\) (getting|refreshing) ([\w-]+) token from cloud/,
		describe: ([, status, action, id]) => `${providerName(id)}: ${action} the token failed (HTTP ${status})`,
	},
	{
		pattern: /Failed to (get|refresh) ([\w-]+) token from cloud/,
		describe: ([, action, id], text) =>
			`${providerName(id)}: the service refused to ${action} the token (${failureKind(text)})`,
	},
	{
		pattern: /Failed to sync connection '[^']*' for ([\w-]+)/,
		describe: ([, id], text) => `${providerName(id)}: the connection was not stored (${failureKind(text)})`,
	},
	{
		pattern: /Skipping connection '[^']*' for ([\w-]+)/,
		describe: ([, id]) => `${providerName(id)}: the connection was skipped (address or token mismatch)`,
	},
	{
		pattern: /Failed to run providerOnConnect for ([\w-]+)/,
		describe: ([, id], text) => `${providerName(id)}: the step after connecting failed (${failureKind(text)})`,
	},
	{
		pattern: /GitKraken request failed:/,
		describe: (_, text) => `a GitKraken API request failed (${failureKind(text)})`,
	},
	{
		pattern:
			/\bServerConnection\.fetchGkApi\(path=v1\/provider-tokens(?:\/([\w-]+))?[^\n]*?\bcompleted\b[^\n]*?\[\*?(\d+)ms\]/,
		describe: ([, target, ms]) => {
			const what =
				target == null ? 'connection list' : target === 'tokens' ? 'token' : `${providerName(target)} token`;
			return `${what} request ended in ${ms} ms, its result is not logged here`;
		},
	},
	{
		pattern: /\bIntegrationService\.syncCloudIntegrationsCore\b[^\n]*?\b(completed|failed)\b[^\n]*?\[\*?(\d+)ms\]/,
		describe: ([, outcome, ms], text) =>
			outcome === 'failed'
				? `integration sync failed in ${ms} ms (${failureKind(text)})`
				: `integration sync ended in ${ms} ms`,
	},
];

const azureLaunchpadEvents: LogEvent[] = [
	{
		pattern: /No current user for integration ([\w-]+)/,
		describe: ([, id]) => `${providerName(id)}: no current user, so Launchpad drops its pull requests`,
	},
	{
		pattern: /Partial failure: Retrieved (\d+) items but some integrations failed/,
		describe: ([, count], text) => `Launchpad got ${count} items, some integrations failed (${failureKind(text)})`,
	},
	{
		pattern: /\bAzureDevOpsIntegration\.searchMyPullRequests\b[^\n]*?\bcompleted\b[^\n]*?\[\*?(\d+)ms\]/,
		describe: ([, ms]) => `Azure DevOps pull request search ended in ${ms} ms`,
	},
	{
		pattern: /\bAzureDevOpsIntegration\.searchMyPullRequests\b/,
		describe: (_, text) => `Azure DevOps pull request search error (${failureKind(text)})`,
	},
	{
		pattern: /\bAzureDevOpsIntegration\.getPullRequest\b[^\n]*?\bcompleted\b[^\n]*?\[\*?(\d+)ms\]/,
		describe: ([, ms]) => `Azure DevOps lookup of one pull request ended in ${ms} ms`,
	},
	{
		pattern: /\bAzureDevOpsIntegration\.getPullRequest\b/,
		describe: (_, text) => `Azure DevOps lookup of one pull request failed (${failureKind(text)})`,
	},
	{
		// KEEP: skips self-hosted servers — an unreachable one on the test account would read as an Azure DevOps failure
		pattern: /\bAzureDevOpsApi\.(?!getCurrentUserOnServer\b)\w+\b(?![^\n]*?\bcompleted\b[^\n]*?\[\*?\d+ms\])/,
		describe: (_, text) => `Azure DevOps request error (${failureKind(text)})`,
	},
	{
		pattern: /\bIntegrationService\.getMyPullRequests\b[^\n]*?\bcompleted\b[^\n]*?\[\*?(\d+)ms\]/,
		describe: ([, ms]) => `pull request search on all integrations ended in ${ms} ms`,
	},
	{
		pattern: /Failed to get (?:pull requests|categorized items)/,
		describe: (_, text) => `Launchpad failed to load (${failureKind(text)})`,
	},
];

type LogEntry = { time: string; level: string; text: string };

function parseLog(content: string): LogEntry[] {
	const entries: LogEntry[] = [];
	for (const line of content.split(/\r?\n/)) {
		const start = /^\d{4}-\d{2}-\d{2} (\d{2}:\d{2}:\d{2}\.\d{3}) \[(trace|debug|info|warning|error)\] (.*)$/.exec(
			line,
		);
		if (start != null) {
			entries.push({ time: start[1], level: start[2], text: start[3] });
		} else if (entries.length) {
			entries.at(-1)!.text += `\n${line}`;
		}
	}
	return entries;
}

const maxEvents = 40;

function logDiagnosis(files: string[] | undefined, events: LogEvent[]): string[] {
	if (files == null) return ['<no --user-data-dir>'];
	if (!files.length) return ['<no GitLens log under the profile>'];

	return files.flatMap(file => {
		const window = /[\\/](window\d+)[\\/]/.exec(file)?.[1] ?? 'window';
		let entries: LogEntry[];
		try {
			entries = parseLog(readFileSync(file, 'utf8'));
		} catch {
			return [`${window}: <GitLens log unreadable>`];
		}

		const lines: string[] = [];
		for (const { time, level, text } of entries) {
			for (const { pattern, describe } of events) {
				const match = pattern.exec(text);
				if (match == null) continue;

				lines.push(`${window}: ${time} ${level}: ${describe(match, text)}`);
				break;
			}
		}

		if (!entries.length) return [`${window}: <no log entries>`];

		const verbose = entries.some(e => e.level === 'debug' || e.level === 'trace');
		return [
			`${window}: ${entries.length} log entries, ${verbose ? 'debug level on' : 'debug level off: only failures and calls over 1.5 s leave a line'}`,
			...(lines.length > maxEvents ? [`${window}: <${lines.length - maxEvents} earlier events omitted>`] : []),
			...(lines.length ? lines.slice(-maxEvents) : [`${window}: <no known events>`]),
		];
	});
}

export function integrationSyncDiagnosis(files: string[] | undefined): string[] {
	return logDiagnosis(files, integrationSyncEvents);
}

export function azureLaunchpadDiagnosis(files: string[] | undefined): string[] {
	return logDiagnosis(files, [...azureLaunchpadEvents, ...integrationSyncEvents]);
}

export type IntegrationRow = { name: string; connected: boolean; locked: boolean };

export function describeIntegrationRows(rows: IntegrationRow[]): string {
	if (!rows.length) return '<no integration rows: still loading, failed to load, or not open>';

	return rows
		.map(({ name, connected, locked }) => {
			const state = locked ? 'locked behind Pro' : connected ? 'connected' : 'not connected';
			return `${integrationNames.has(name) ? name : 'another integration'}: ${state}`;
		})
		.join(', ');
}

function parseUrl(url: unknown): URL | undefined {
	return typeof url === 'string' && URL.canParse(url) ? new URL(url) : undefined;
}

function looseUrl(url: URL | undefined): string | undefined {
	if (url == null) return undefined;

	const address = `${url.host}${url.pathname.replace(/\/+$/, '')}`.toLowerCase();
	try {
		return decodeURIComponent(address);
	} catch {
		return address;
	}
}

export function describeLaunchpadItems(items: { url?: unknown }[], prUrl: string): string {
	const wanted = parseUrl(prUrl);
	const urls = items.map(i => parseUrl(i.url));
	const onHost = urls.filter(u => u != null && u.host === wanted?.host).length;
	const exact = items.some(i => i.url === prUrl);
	const loose = wanted != null && urls.some(u => looseUrl(u) === looseUrl(wanted));
	const found = exact ? 'found' : loose ? 'found, but its URL differs in case or encoding' : 'not found';
	return `${items.length} items, ${onHost} on the pull request's host; the pull request: ${found}`;
}

const lookupRefusals: [pattern: RegExp, reason: string][] = [
	[
		/^No Launchpad item found matching/,
		'no item returned: the pull request is missing, the request failed, Azure DevOps is not connected, or Launchpad dropped it',
	],
	[/^No connected integrations/, 'no connected integration'],
	[/GitLens Pro is required/, 'refused: Pro is required'],
];

export function describePullRequestLookup(status: number, body: string): string {
	if (status !== 200) return `<HTTP ${status}>`;

	try {
		const { stdout, stderr } = JSON.parse(body) as { stdout?: string; stderr?: string };
		if (stderr) {
			return (
				lookupRefusals.find(([pattern]) => pattern.test(stderr))?.[1] ??
				`lookup failed (${failureKind(stderr)})`
			);
		}

		const { item } = JSON.parse(stdout!) as { item: { state?: unknown } };
		const state = typeof item.state === 'string' ? item.state.toLowerCase() : '';
		return `returned, state: ${pullRequestStates.has(state) ? state : '<unknown>'} (possibly from a cache)`;
	} catch {
		return '<unreadable response>';
	}
}

export type DiagnosisStep = {
	label: string;
	limit?: number;
	// KEEP: set on steps that send requests to GitLens — after one times out or fails, GitLens may still be handling it, so later ones are skipped
	stateful?: boolean;
	// KEEP: check `signal` before each further request — a step that timed out is abandoned, not stopped
	run: (signal: AbortSignal) => string | string[] | Promise<string | string[]>;
};

const timedOut = Symbol('timedOut');

// KEEP: never throws or outlives `budget` ms — it runs while the original failure is still waiting to be reported
export async function runDiagnosis(steps: DiagnosisStep[], budget: number): Promise<string[]> {
	const deadline = Date.now() + budget;
	const lines: string[] = [];
	let unfinished: string | undefined;
	for (const { label, limit, stateful, run } of steps) {
		const remaining = Math.min(limit ?? budget, deadline - Date.now());
		if (remaining <= 0) {
			lines.push(`${label}: <skipped: out of time>`);
			continue;
		}

		if (stateful && unfinished != null) {
			lines.push(`${label}: <skipped: "${unfinished}" did not complete, so GitLens may still be handling it>`);
			continue;
		}

		const controller = new AbortController();
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const result = await Promise.race([
				(async () => run(controller.signal))(),
				new Promise<typeof timedOut>(resolve => {
					timer = setTimeout(resolve, remaining, timedOut);
				}),
			]);
			if (result === timedOut) {
				controller.abort();
				if (stateful) {
					unfinished = label;
				}
				lines.push(`${label}: <no answer in ${remaining} ms>`);
			} else if (typeof result === 'string') {
				lines.push(`${label}: ${result}`);
			} else {
				lines.push(`${label}:`, ...result.map(l => `  ${l}`));
			}
		} catch (ex) {
			if (stateful) {
				unfinished = label;
			}
			lines.push(
				`${label}: <diagnosis failed: ${ex instanceof Error ? failureKind(`${ex.name}: ${ex.message}`) : 'other error'}>`,
			);
		} finally {
			clearTimeout(timer);
		}
	}
	return lines;
}

export function localTime(): string {
	const now = new Date();
	const pad = (value: number, length = 2) => String(value).padStart(length, '0');
	return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`;
}
