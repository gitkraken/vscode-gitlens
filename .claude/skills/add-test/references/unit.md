# Unit Tests

Create `__tests__/<file>.test.ts` next to the source file. Canonical example: `packages/utils/src/__tests__/iterable.test.ts`.

## Template

```typescript
import * as assert from 'assert';
import * as sinon from 'sinon';
import { chunk, map } from '../iterable.js';

suite('Iterable Test Suite', () => {
	let sandbox: sinon.SinonSandbox;

	setup(() => {
		sandbox = sinon.createSandbox();
	});

	teardown(() => {
		sandbox.restore();
	});

	suite('chunk', () => {
		test('keeps the remainder in a last, shorter chunk', () => {
			assert.deepStrictEqual([...chunk([1, 2, 3], 2)], [[1, 2], [3]]);
		});
	});

	suite('map', () => {
		test('calls the mapper once per item', () => {
			const mapper = sandbox.stub().returns('x');

			assert.deepStrictEqual([...map([1, 2], mapper)], ['x', 'x']);
			sinon.assert.calledTwice(mapper);
		});
	});
});
```

Drop the sandbox when nothing is stubbed.

## Rules

- Cover normal paths, edge cases (empty, `undefined`), errors and async results.
- `await` every `assert.rejects(…)`: without it the test ends before the check.
- Don't sleep to let something happen. Await the promise or event, or control the clock with `sandbox.useFakeTimers()`.
- Restore in `teardown` whatever a test changes outside itself (stubs, settings, temp files).
- `*.node.test.ts` files in `packages/` run under `node:test` (`describe` / `it`), not Mocha: `test:mocha` skips them.

## Commands

```bash
# packages/git, git-cli, ipc and utils: no build, no editor
pnpm --filter @gitlens/utils run test:mocha --grep "Iterable Test Suite"

# the same packages: *.node.test.ts files, which test:mocha skips
pnpm --filter @gitlens/git run test:node

# git-cli only: src/**/__tests__/integration/, which test:mocha skips too
pnpm --filter @gitlens/git-cli run test:integration --grep "FeatureName"

# src/: runs inside VS Code from out/tests, so rebuild after every change to the test or the code
pnpm run build:tests
pnpm exec vscode-test --grep "FeatureName"
```

The other packages with tests have only a `test` script. It takes `--grep` too, except in `packages/plus/integrations`, whose script ignores arguments and always runs everything. Pass options without a `--` separator: pnpm forwards it, and the runner then ignores the options after it.
