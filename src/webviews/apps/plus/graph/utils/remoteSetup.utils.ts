import type { GraphRepository, GraphUnrecognizedRemote } from '../../../../plus/graph/protocol.js';

export function getFeaturedUnrecognizedRemote(repo: GraphRepository): GraphUnrecognizedRemote | undefined {
	const remotes = repo.unrecognizedRemotes;
	return remotes?.find(r => r.primary) ?? (repo.provider == null ? remotes?.[0] : undefined);
}
