import * as assert from 'assert';
import * as sinon from 'sinon';
import type { GitGraphRow } from '@gitlens/git/models/graph.js';
import type { GraphRowsSplice } from '../../../../plus/graph/protocol.js';
import { GraphStateProvider } from '../stateProvider.js';

type FakeThis = {
	rows: GitGraphRow[] | undefined;
	logger: { info: sinon.SinonStub; debug: sinon.SinonStub };
	resyncRows: sinon.SinonStub;
};

const proto = GraphStateProvider.prototype as unknown as {
	applyRowsSplice: (this: FakeThis, splice: GraphRowsSplice) => GitGraphRow[] | undefined;
};

function makeRow(sha: string): GitGraphRow {
	return {
		sha: sha,
		parents: [],
		author: 'A',
		email: 'a@x',
		date: 0,
		message: sha,
		kind: 'commit',
	};
}

function fullReuse(rows: GitGraphRow[], patch?: GraphRowsSplice['patch']): GraphRowsSplice {
	return {
		head: [],
		reusedStart: 0,
		reusedCount: rows.length,
		patch: patch,
		expectedPriorRows: rows.length,
		firstReusedSha: rows[0].sha,
		lastReusedSha: rows.at(-1)?.sha ?? '',
	};
}

suite('GraphStateProvider.applyRowsSplice Test Suite', () => {
	test('a splice that changes nothing returns the held array, and one with a patch returns a new array', () => {
		const rows = [makeRow('a'), makeRow('b'), makeRow('c')];
		const fakeThis: FakeThis = {
			rows: rows,
			logger: { info: sinon.stub(), debug: sinon.stub() },
			resyncRows: sinon.stub(),
		};

		assert.strictEqual(proto.applyRowsSplice.call(fakeThis, fullReuse(rows)), rows);

		const patched = proto.applyRowsSplice.call(
			fakeThis,
			fullReuse(rows, { flags: [null, 5, null], reachability: [null, null, null] }),
		);
		assert.ok(patched);
		assert.notStrictEqual(patched, rows);
		assert.deepStrictEqual(
			patched.map(r => r.sha),
			['a', 'b', 'c'],
		);
		assert.strictEqual(patched[1].contexts?.flags, 5);
		assert.ok(fakeThis.resyncRows.notCalled);
	});
});
