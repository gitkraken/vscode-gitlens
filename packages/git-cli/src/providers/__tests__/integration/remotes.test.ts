import * as assert from 'assert';
import { execSync } from 'node:child_process';
import type { TestRepo } from './helpers.js';
import { createTestRepo } from './helpers.js';

suite('RemotesSubProvider', () => {
	let repo: TestRepo;

	suiteSetup(() => {
		repo = createTestRepo();
		// Add a couple of remotes
		execSync('git remote add origin https://github.com/test/repo.git', { cwd: repo.path, stdio: 'pipe' });
		execSync('git remote add upstream git@github.com:upstream/repo.git', { cwd: repo.path, stdio: 'pipe' });
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('getRemotes returns all remotes', async () => {
		const remotes = await repo.provider.remotes.getRemotes(repo.path);
		assert.strictEqual(remotes.length, 2);

		const names = remotes.map(r => r.name);
		assert.ok(names.includes('origin'), 'Should include origin');
		assert.ok(names.includes('upstream'), 'Should include upstream');
	});

	test('remotes have correct URLs', async () => {
		const remotes = await repo.provider.remotes.getRemotes(repo.path);

		const origin = remotes.find(r => r.name === 'origin');
		assert.ok(origin, 'Should find origin');
		assert.ok(origin.urls.length > 0, 'Origin should have URLs');
		assert.ok(
			origin.urls.some(u => u.url.includes('github.com/test/repo')),
			'Origin URL should contain github.com/test/repo',
		);

		const upstream = remotes.find(r => r.name === 'upstream');
		assert.ok(upstream, 'Should find upstream');
		assert.ok(
			upstream.urls.some(u => u.url.includes('github.com')),
			'Upstream URL should contain github.com',
		);
	});

	test('adding a remote with fetch, then removing it, refreshes a count that excludes remote-tracking branches', async () => {
		const { path, provider, cleanup } = (await import('./helpers.js')).createTestRepo();
		try {
			const excluding = { excluding: { remotes: true } };
			const unpushed = await provider.commits.getCommitCount(path, 'HEAD', excluding);
			assert.ok(unpushed != null && unpushed > 0, 'with no remotes, every commit is unpushed');

			await provider.remotes.addRemote(path, 'self', path, { fetch: true });
			assert.strictEqual(
				await provider.commits.getCommitCount(path, 'HEAD', excluding),
				0,
				'the fetched tracking branches contain every commit',
			);

			await provider.remotes.removeRemote(path, 'self');
			assert.strictEqual(
				await provider.commits.getCommitCount(path, 'HEAD', excluding),
				unpushed,
				'removing the remote deletes its tracking branches',
			);
		} finally {
			cleanup();
		}
	});

	test('changing a remote URL refreshes cached remotes and preserves remote configuration', async () => {
		const testRepo = createTestRepo();
		try {
			const { path, provider } = testRepo;
			await provider.remotes.addRemote(path, 'origin', 'https://example.com/old.git');
			execSync('git config remote.origin.pushurl git@example.com:push.git', { cwd: path, stdio: 'pipe' });
			execSync('git config branch.main.remote origin', { cwd: path, stdio: 'pipe' });
			const before = await provider.remotes.getRemotes(path);
			assert.strictEqual(before[0].urls.find(u => u.type === 'fetch')?.url, 'https://example.com/old.git');

			await provider.remotes.setRemoteUrl(path, 'origin', 'git@example.com:new.git');

			const after = await provider.remotes.getRemotes(path);
			assert.strictEqual(after[0].urls.find(u => u.type === 'fetch')?.url, 'git@example.com:new.git');
			assert.strictEqual(
				execSync('git config remote.origin.pushurl', { cwd: path, encoding: 'utf8' }).trim(),
				'git@example.com:push.git',
			);
			assert.strictEqual(
				execSync('git config branch.main.remote', { cwd: path, encoding: 'utf8' }).trim(),
				'origin',
			);
		} finally {
			testRepo.cleanup();
		}
	});

	test('changing a missing remote fails without creating one', async () => {
		const testRepo = createTestRepo();
		try {
			await assert.rejects(testRepo.provider.remotes.setRemoteUrl(testRepo.path, 'missing', '/new/path'));
			assert.deepStrictEqual(await testRepo.provider.remotes.getRemotes(testRepo.path), []);
		} finally {
			testRepo.cleanup();
		}
	});

	test('getRemotes returns empty for repo without remotes', async () => {
		// Use a separate repo to avoid cache issues
		const { path: emptyPath, provider: emptyProvider, cleanup } = (await import('./helpers.js')).createTestRepo();
		try {
			const remotes = await emptyProvider.remotes.getRemotes(emptyPath);
			assert.strictEqual(remotes.length, 0);
		} finally {
			cleanup();
		}
	});
});
