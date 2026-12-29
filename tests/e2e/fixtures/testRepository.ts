import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import * as process from 'node:process';
import { withoutSignInSecrets } from './gkSignIn.js';

export interface TestRepository {
	readonly url: string | undefined;
	readonly token: string | undefined;
	readonly tokenUser: string;
}

// KEEP: tokens trimmed — a stored secret often ends in a newline
export const githubTestRepository: TestRepository = {
	url: process.env.E2E_GITHUB_REPO_URL,
	token: process.env.GK_E2E_GITHUB_TOKEN?.trim(),
	tokenUser: 'x-access-token',
};

export const gitlabTestRepository: TestRepository = {
	url: process.env.E2E_GITLAB_REPO_URL,
	token: process.env.GK_E2E_GITLAB_TOKEN?.trim(),
	// KEEP: the user name the fixture project's deploy token was created with
	tokenUser: 'gl-e2e-read',
};

export const bitbucketTestRepository: TestRepository = {
	url: process.env.E2E_BITBUCKET_REPO_URL?.trim(),
	token: process.env.GK_E2E_BITBUCKET_TOKEN?.trim(),
	// SEE: accepted for access tokens and API tokens alike — https://support.atlassian.com/bitbucket-cloud/docs/using-api-tokens/
	tokenUser: 'x-token-auth',
};

export const azureDevOpsTestRepository: TestRepository = {
	url: process.env.E2E_AZURE_DEVOPS_REPO_URL?.trim(),
	token: process.env.GK_E2E_AZURE_DEVOPS_TOKEN?.trim(),
	// SEE: Azure DevOps ignores the user name of a PAT — https://learn.microsoft.com/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate
	tokenUser: '',
};

export const testRepositoryUrl = githubTestRepository.url;

// The spec's git runs synchronously, so a stalled remote would block the event loop and with it Playwright's own
// timeouts and the teardown that removes the credential: each call is bounded, and a timeout throws
const cloneTimeout = 120_000;
const gitTimeout = 60_000;

const linkedWorktreeBranch = 'linked-worktree';

/**
 * One worker's clone of the test repository. A spec creates it from its `vscodeOptions.setup` (the workspace the
 * editor opens), removes its credential in an `afterAll` that takes no fixtures, and deletes it in a worker fixture
 * torn down after the editor — on Windows, files an editor holds open can't be deleted.
 */
export class TestRepositoryClone {
	path: string | undefined;

	/** @param tag prefixes the clone's warnings in the job log, e.g. `[5106]` */
	constructor(
		private readonly tag: string,
		private readonly repository: TestRepository = githubTestRepository,
	) {}

	/** Clones the test repository into `parentDir`; returns the clone's path. */
	create(parentDir: string): string {
		this.path = path.join(parentDir, path.basename(this.repository.url!));
		cloneTestRepository(this.repository, this.path);
		return this.path;
	}

	// KEEP: with a single worktree the Worktrees view stays empty, so nothing would show that it loaded
	createWithLinkedWorktree(parentDir: string): string {
		const clone = this.create(parentDir);
		git(
			clone,
			'worktree',
			'add',
			'--quiet',
			'-b',
			linkedWorktreeBranch,
			path.join(parentDir, linkedWorktreeBranch),
		);
		return clone;
	}

	/**
	 * Removes the clone's credential. As early as possible: the clone itself is removed only after the editor closes,
	 * and must not hold the token until then (its worktrees share it). Run it in an `afterAll` without fixtures, so it
	 * also runs when the worker failed to start or sign in — the clone is set up before the sign-in.
	 */
	removeCredential(): void {
		if (this.path == null || !this.repository.token) return;

		try {
			git(this.path, 'config', '--local', '--remove-section', `http.${this.repository.url}/`);
		} catch (ex) {
			console.warn(
				`${this.tag} could not remove the clone credential: ${ex instanceof Error ? ex.name : 'error'}`,
			);
		}
	}

	/**
	 * Deletes the clone and its worktrees. Worktrees live next to the clone (`<repo>.worktrees/…`), and
	 * `git worktree remove` leaves the intermediate directories of slashed branch names behind, so the whole parent goes
	 * with the clone. A clone left behind still holds the private test repository (and its credential, if
	 * {@link removeCredential} couldn't remove it), so a failure throws rather than pass unnoticed.
	 */
	async remove(): Promise<void> {
		if (this.path == null) return;

		await rm(path.dirname(this.path), {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 500,
		}).catch((ex: unknown) => {
			console.warn(`${this.tag} could not remove the clone and its worktrees: ${String(ex)}`);
			throw ex;
		});
	}
}

/**
 * Clones the test repository. With a token, the credential is an `http.<repository>/.extraheader`, as
 * `actions/checkout` sets one: handed to `git clone` through `GIT_CONFIG_*` (not its arguments, which show in process
 * lists and error messages), then written to the clone's own config so the editor's later fetches authenticate too.
 * Never in the remote URL, which git and GitLens display and log. The credential is removed from the clone's config
 * first thing at teardown, the clone is then deleted, and the header is masked out of the GitLens log diagnosis
 * ({@link redactLog}).
 */
function cloneTestRepository({ url, token, tokenUser }: TestRepository, dest: string): void {
	const env = nonInteractiveGitEnv();
	if (!token) {
		execFileSync('git', ['clone', '--quiet', url!, dest], {
			stdio: 'pipe',
			env: env,
			timeout: cloneTimeout,
		});
		return;
	}

	const key = `http.${url}/.extraheader`;
	const header = `AUTHORIZATION: basic ${Buffer.from(`${tokenUser}:${token}`).toString('base64')}`;
	execFileSync('git', ['clone', '--quiet', url!, dest], {
		stdio: 'pipe',
		timeout: cloneTimeout,
		env: {
			...env,
			GIT_CONFIG_COUNT: '2',
			GIT_CONFIG_KEY_1: key,
			GIT_CONFIG_VALUE_1: header,
		},
	});
	appendFileSync(path.join(dest, '.git', 'config'), `[http "${url}/"]\n\textraheader = ${header}\n`);
}

/**
 * The environment the spec's own git runs in: no `GK_E2E_*`, and no credential prompts — a private repository
 * without a usable token fails instead of waiting on a terminal prompt or Git Credential Manager's dialog.
 */
function nonInteractiveGitEnv(): NodeJS.ProcessEnv {
	return {
		...withoutSignInSecrets(),
		GIT_TERMINAL_PROMPT: '0',
		GCM_INTERACTIVE: 'never',
		// KEEP: describeGitFailure matches git's English messages
		LC_ALL: 'C',
		// KEEP: no credential helpers for the spec's own git — after a rejected token git would erase stored credentials
		GIT_CONFIG_COUNT: '1',
		GIT_CONFIG_KEY_0: 'credential.helper',
		GIT_CONFIG_VALUE_0: '',
	};
}

/** Runs the spec's own git in `cwd`, bounded and without credential prompts; returns its trimmed stdout. */
export function git(cwd: string, ...args: string[]): string {
	return execFileSync('git', args, {
		cwd: cwd,
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		env: nonInteractiveGitEnv(),
		timeout: gitTimeout,
	}).trim();
}

const gitFailures: { pattern: RegExp; denied: boolean; reason: string }[] = [
	{
		pattern: /returned error: 403|TF401027/i,
		denied: true,
		reason: 'access refused (403): the token lacks read access, or the URL points to another or renamed repository',
	},
	{
		pattern:
			/could not read (?:Username|Password)|Authentication failed|returned error: 401|unable to update url base from redirection/i,
		denied: true,
		reason: 'not authenticated (401): the token is expired, revoked or of the wrong type or organization, or the URL points to another or renamed repository',
	},
	{
		pattern: /repository '.*' not found|returned error: 404|TF401019|TF200016/i,
		denied: true,
		reason: 'repository not found (404): the URL is wrong, or the token has no access to it',
	},
	{
		pattern:
			/Could not resolve host|Failed to connect|Could not connect|Connection (?:was )?reset|timed? ?out|returned error: 5\d\d/i,
		denied: false,
		reason: 'the host did not answer (network or host outage, not the token)',
	},
];

function findGitFailure(ex: unknown): (typeof gitFailures)[number] | undefined {
	const output = (ex as { stderr?: Buffer | string }).stderr?.toString() ?? '';
	return gitFailures.find(({ pattern }) => pattern.test(output));
}

export function describeGitFailure(ex: unknown, { token, tokenUser }: TestRepository): string {
	const { code, status, stderr } = ex as { code?: string; status?: number | null; stderr?: Buffer | string };
	if (code === 'ETIMEDOUT') return 'git timed out (network or host outage, not the token)';

	const output = stderr?.toString() ?? '';
	const reason = findGitFailure(ex)?.reason ?? 'git failed for an unrecognized reason';

	// KEEP: the job log is public, and GitHub masks only the token itself, not its base64 form
	const secrets = token ? [token, Buffer.from(`${tokenUser}:${token}`).toString('base64')] : [];
	const message = output
		.split('\n')
		.filter(l => /^(?:fatal|error|remote):/.test(l))
		.map(l => secrets.reduce((line, secret) => line.replaceAll(secret, '<redacted>'), l))
		.map(l =>
			l
				.replace(/\/\/[^/@\s]*@/g, '//')
				.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>')
				.trim(),
		)
		.join(' ')
		.slice(0, 400);
	return `${reason}; git said: ${message || `nothing (${code ?? `exit code ${status ?? 'unknown'}`})`}`;
}

export function isReadableWithoutToken(url: string): boolean {
	try {
		execFileSync('git', ['ls-remote', '--quiet', url], {
			stdio: 'pipe',
			env: nonInteractiveGitEnv(),
			timeout: gitTimeout,
		});
		return true;
	} catch (ex) {
		// KEEP: only a refusal proves the repository private — an outage here would let a bad token pass
		if (findGitFailure(ex)?.denied) return false;

		throw ex;
	}
}

export function localBranches(repo: string): string[] {
	return git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
}

/** `git worktree list` paths, normalized — GitLens reports a lowercase drive and forward slashes on Windows. */
export function worktreePaths(repo: string): string[] {
	return git(repo, 'worktree', 'list', '--porcelain')
		.split('\n')
		.filter(l => l.startsWith('worktree '))
		.map(l => normalizePath(l.slice('worktree '.length)));
}

export function worktreeBranches(repo: string): string[] {
	const lines = git(repo, 'worktree', 'list', '--porcelain').split('\n');
	// KEEP: the Worktrees view names a detached worktree by folder and abbreviated sha, which git doesn't give here
	if (lines.includes('detached')) throw new Error('worktreeBranches: a detached worktree has no branch name');

	return lines.filter(l => l.startsWith('branch refs/heads/')).map(l => l.slice('branch refs/heads/'.length));
}

export function normalizePath(p: string): string {
	return path.resolve(p).replaceAll('\\', '/').toLowerCase();
}

/**
 * Masks what the GitLens log can carry from this worker's sign-in before any of it reaches the job log, where
 * GitHub masks only the configured secrets — never the account tokens a sign-in mints:
 * - the GK CLI sign-in, `gk auth login -t <token>`: a failed one is logged as `Command failed: <command>` with the
 *   CLI's stderr on the lines after it, and at debug level any stderr is logged with the command (`[EXEC] …`).
 *   Entries naming it are dropped whole, continuation lines included, so no quoting or echo of the token can
 *   slip past a pattern;
 * - the sign-in callback, logged as a link with its one-time `code` and `state`;
 * - anything token-shaped left over (`-t` / `--token` values, `token=`, bearer and basic authorization headers —
 *   the test repository's clone credential among them — and JWT-shaped strings), and e-mail addresses.
 */
function redactLog(lines: string[]): string[] {
	const entryStart = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/;
	const cliSignIn = /auth\s+login/i;

	const kept: string[] = [];
	let dropping = false;
	for (const line of lines) {
		if (entryStart.test(line)) {
			dropping = cliSignIn.test(line);
		} else if (cliSignIn.test(line)) {
			dropping = true;
		}
		if (dropping) continue;

		kept.push(
			line
				.replace(/(\s-t\s+|--token[=\s]+)("[^"]*"|'[^']*'|\S+)/gi, '$1<redacted>')
				.replace(/([?&](?:code|state|token)(?:=|%3D))[^&\s"')]+/gi, '$1<redacted>')
				.replace(/(\b(?:Bearer|Basic)\s+)\S+/gi, '$1<redacted>')
				.replace(/\b(?:gh[opsur]_[A-Za-z0-9]{20,}|github_pat_\w+|gl(?:pat|dt)-[\w.-]{20,})\b/g, '<redacted>')
				.replace(/("?(?:access|refresh)_?token"?\s*[:=]\s*"?)[^"\s,}]+/gi, '$1<redacted>')
				.replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, '<redacted>')
				.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '<email>'),
		);
	}
	return kept;
}

export function gitlensLogDiagnosis(electronArgs: string[]): string[] {
	const files = gitlensLogFiles(electronArgs);
	if (files == null) return ['<no --user-data-dir>'];
	if (!files.length) return ['<no GitLens log under the profile>'];

	const relevant =
		/launchpad|pullrequest|pull request|mergerequest|merge request|gitlab|bitbucket|azure|no current user|unsupported provider|startreview|startwork|start work|review|issue|viewer|integration|error|warn/i;
	const worktreeAdd = /\[GIT\b.*\] git worktree add\b/;
	const worktreeRead = /\[GIT\b.*\] git (?:worktree list\b|diff --quiet HEAD --)/;
	const logs = files.map(f => ({
		window: /[\\/](window\d+)[\\/]/.exec(f)?.[1] ?? path.basename(f),
		lines: redactLog(readFileSync(f, 'utf8').split('\n')),
	}));
	const worktreeLines = logs.flatMap(({ window, lines }) => {
		const omitted = Math.max(0, lines.filter(l => worktreeRead.test(l)).length - 40);
		let reads = 0;
		const kept = lines.filter(l => worktreeAdd.test(l) || (worktreeRead.test(l) && ++reads > omitted));
		return [
			...(omitted ? [`<${omitted} earlier list and diff lines omitted>`] : []),
			...kept.map(l => l.slice(0, 400)),
		].map(l => `${window}: ${l}`);
	});

	return [
		'-- git worktree add, worktree list and diff --quiet HEAD, by window:',
		...(worktreeLines.length ? worktreeLines : ['<none in the GitLens log>']),
		'-- other relevant lines:',
		...logs
			.flatMap(({ lines }) => lines)
			.filter(l => relevant.test(l))
			.map(l => l.slice(0, 400))
			.slice(-80),
	];
}

export function gitlensLogFiles(electronArgs: string[]): string[] | undefined {
	const userDataDir = electronArgs.find(a => a.startsWith('--user-data-dir='))?.slice('--user-data-dir='.length);
	if (userDataDir == null) return undefined;

	const files: string[] = [];
	const walk = (dir: string): void => {
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (e.isDirectory()) {
				walk(full);
			} else if (full.includes('eamodio.gitlens') && e.name.endsWith('.log')) {
				files.push(full);
			}
		}
	};
	walk(path.join(userDataDir, 'logs'));
	return files;
}
