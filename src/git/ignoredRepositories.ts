import { arePathsEqual, isAbsolute, joinPaths } from '@gitlens/utils/path.js';

export function isRepositoryIgnored(
	repoPath: string,
	ignoredRepositories: readonly string[],
	workspacePaths: readonly string[],
): boolean {
	return ignoredRepositories.some(path =>
		isAbsolute(path)
			? arePathsEqual(joinPaths(path), joinPaths(repoPath))
			: workspacePaths.some(folder => arePathsEqual(joinPaths(folder, path), joinPaths(repoPath))),
	);
}
