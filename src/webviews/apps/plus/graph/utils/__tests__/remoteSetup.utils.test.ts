import * as assert from 'assert';
import type { GraphRepository, GraphUnrecognizedRemote } from '../../../../../plus/graph/protocol.js';
import { getFeaturedUnrecognizedRemote } from '../remoteSetup.utils.js';

const github: GraphRepository['provider'] = {
	name: 'GitHub',
	supportedFeatures: {},
	url: 'https://github.com/acme/api',
	bestRemoteName: 'upstream',
};

function makeRepo(
	unrecognizedRemotes: readonly GraphUnrecognizedRemote[] | undefined,
	provider?: GraphRepository['provider'],
): GraphRepository {
	return {
		id: '/api',
		name: 'api',
		path: '/api',
		uri: 'file:///api',
		virtual: false,
		provider: provider,
		unrecognizedRemotes: unrecognizedRemotes,
	};
}

suite('getFeaturedUnrecognizedRemote', () => {
	const origin: GraphUnrecognizedRemote = { name: 'origin', domain: 'git.acme.io', primary: true };
	const mirror: GraphUnrecognizedRemote = { name: 'mirror', domain: 'git.mirror.io', primary: false };

	test('features the primary remote, even when another remote resolves to a provider', () => {
		assert.strictEqual(getFeaturedUnrecognizedRemote(makeRepo([mirror, origin])), origin);
		assert.strictEqual(getFeaturedUnrecognizedRemote(makeRepo([mirror, origin], github)), origin);
	});

	test('features a non-primary remote when no remote resolves to a provider', () => {
		assert.strictEqual(getFeaturedUnrecognizedRemote(makeRepo([mirror])), mirror);
	});

	test('features nothing when the primary is recognized and another remote resolves', () => {
		assert.strictEqual(getFeaturedUnrecognizedRemote(makeRepo([mirror], github)), undefined);
	});

	test('features nothing without unrecognized remotes', () => {
		assert.strictEqual(getFeaturedUnrecognizedRemote(makeRepo([])), undefined);
		assert.strictEqual(getFeaturedUnrecognizedRemote(makeRepo(undefined)), undefined);
		assert.strictEqual(getFeaturedUnrecognizedRemote(makeRepo(undefined, github)), undefined);
	});
});
