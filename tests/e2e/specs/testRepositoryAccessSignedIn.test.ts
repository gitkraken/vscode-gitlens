import * as process from 'node:process';
import { createTmpDir, expect, test } from '../baseTest.js';
import type { TestRepository } from '../fixtures/testRepository.js';
import {
	azureDevOpsTestRepository,
	bitbucketTestRepository,
	describeGitFailure,
	git,
	isReadableWithoutToken,
	TestRepositoryClone,
} from '../fixtures/testRepository.js';

const hosts: { name: string; repository: TestRepository; urlVariable: string; tokenSecret: string }[] = [
	{
		name: 'Bitbucket',
		repository: bitbucketTestRepository,
		urlVariable: 'E2E_BITBUCKET_REPO_URL',
		tokenSecret: 'GK_E2E_BITBUCKET_TOKEN',
	},
	{
		name: 'Azure DevOps',
		repository: azureDevOpsTestRepository,
		urlVariable: 'E2E_AZURE_DEVOPS_REPO_URL',
		tokenSecret: 'GK_E2E_AZURE_DEVOPS_TOKEN',
	},
];

function attempt<T>(what: string, repository: TestRepository, run: () => T): T {
	try {
		return run();
	} catch (ex) {
		// KEEP: no `cause` — the git error's message and stderr would reach the public job log
		// oxlint-disable-next-line preserve-caught-error
		throw new Error(`${what}: ${describeGitFailure(ex, repository)}`);
	}
}

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

// KEEP: no `vscode` fixture — the tag only picks the CI job that holds the secrets, and a sign-in mints a token
test.describe('Test repository access', { tag: '@signed-in' }, () => {
	test.describe.configure({ retries: 0 });

	for (const { name, repository, urlVariable, tokenSecret } of hosts) {
		test(`${tokenSecret} reads the ${name} test repository`, async () => {
			test.setTimeout(300_000);

			const missing = [!repository.url && urlVariable, !repository.token && tokenSecret].filter(Boolean);
			if (missing.length && process.env.E2E_REQUIRE_SIGNIN) {
				throw new Error(`${missing.join(' and ')} not set in the e2e-staging Environment`);
			}

			test.skip(missing.length > 0, `${missing.join(' and ')} not set`);

			expect(
				/^\w+:\/\/[^/]*@/.test(repository.url!),
				`${urlVariable} carries a user name or credential before the host: set the plain repository URL`,
			).toBe(false);

			const target = `${urlVariable} (${repository.url})`;
			expect(
				attempt(`Reading ${target} without a token`, repository, () => isReadableWithoutToken(repository.url!)),
				`${urlVariable} is readable without a token, so the token can't be checked: make the repository private`,
			).toBe(false);

			const clone = new TestRepositoryClone(`[5106-${name}]`, repository);
			try {
				const parentDir = await createTmpDir();
				const dir = attempt(`Cloning ${target} with ${tokenSecret}`, repository, () => clone.create(parentDir));
				const branches = git(dir, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin');
				expect(branches, `${urlVariable} is an empty repository: push a default branch`).not.toBe('');
				attempt(`Fetching ${target} with the credential kept in the clone`, repository, () =>
					git(dir, 'fetch', '--quiet', 'origin'),
				);
			} finally {
				await clone.remove();
			}
		});
	}
});
