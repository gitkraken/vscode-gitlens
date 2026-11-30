import * as assert from 'assert';
import { execFileSync } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIndexLockHeldError } from '@gitlens/git/errors.js';
import type { TestRepo } from './helpers.js';
import { createTestRepo } from './helpers.js';

suite('StagingGitSubProvider — a lock held past core’s retries', () => {
	let repo: TestRepo;

	suiteSetup(() => {
		repo = createTestRepo();
	});

	suiteTeardown(() => {
		repo.cleanup();
	});

	test('rethrows a failure a host recognizes as the held lock', async () => {
		writeFileSync(join(repo.path, 'locked.txt'), 'hello\n');
		const lock = join(repo.path, '.git', 'index.lock');
		writeFileSync(lock, '');

		try {
			let caught: unknown;
			try {
				await repo.provider.staging.stageFile(repo.path, 'locked.txt');
			} catch (ex) {
				caught = ex;
			}

			assert.ok(caught != null, 'the write should fail while the lock is held');

			const shape = caught as { code?: number | string; stderr?: string; original?: unknown };
			// The provider wraps git's failure; the shape a host sees is the underlying error's
			const source = (shape.original as typeof shape | undefined) ?? shape;
			assert.strictEqual(
				isIndexLockHeldError({ code: source.code, stderr: source.stderr }),
				true,
				'git’s own lock failure should be recognizable from the error it threw',
			);
			assert.ok(!existsSync(join(repo.path, 'locked.txt.orig')));
		} finally {
			if (existsSync(lock)) {
				unlinkSync(lock);
			}
			execFileSync('git', ['reset', '-q', '--', 'locked.txt'], { cwd: repo.path, stdio: 'pipe' });
		}
	});
});
