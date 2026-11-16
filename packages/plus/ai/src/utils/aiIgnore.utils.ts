import ignore from 'ignore';
import { filterDiffChunks } from '@gitlens/git/parsers/diffParser.js';
import { isDescendant, normalizePath, relative } from '@gitlens/utils/path.js';
import { AIIgnoreReadError } from '../errors.js';

const lineBreakRegex = /[\n\r\u2028\u2029]/;

/** AI ignore file names in priority order; the first found wins */
export const aiIgnoreFileNames = ['.aiignore', '.cursorignore', '.aiexclude'] as const;

export const defaultAIIgnorePatterns: readonly string[] = [
	'**/pnpm-lock.yaml',
	'**/package-lock.json',
	'**/yarn.lock',
	'**/Cargo.lock',
	'**/Gemfile.lock',
	'**/composer.lock',
	'**/Pipfile.lock',
	'**/poetry.lock',
	'**/go.sum',
	'**/*.min.js',
	'**/*.min.css',
	'**/*.map',
	'**/dist/**',
	'**/out/**',
	'**/build/**',
	'**/node_modules/**',
];

export interface AIIgnoreOptions {
	/** Root of the checkout; `isIgnored` accepts paths relative to it or absolute inside it */
	repoPath: string;
	/** Reads a file by its name relative to the repo root. Reject with the platform's not-found error (`ENOENT`, or VS Code's `FileNotFound`) when absent; any other rejection means the file exists but couldn't be read */
	readFile: (fileName: string) => Promise<string>;
	/** Replaces the defaults, e.g. from a host setting */
	patterns?: readonly string[];
}

export interface AIIgnore {
	isIgnored(path: string): boolean;
	excludeIgnored(paths: readonly string[]): string[];
	/**
	 * Drops each file from a unified diff that names an ignored path on either side, or that names no path it can read,
	 * and any text ahead of the first file other than a commit header or a submodule summary. That includes a tag's
	 * header, since `git show` of a tag on a blob prints the file under it. Can only judge the paths the diff prints:
	 * when diffing a merge, pass `-c --combined-all-paths -C` to git, since its default `--cc` output prints a renamed
	 * file's lines without its name on the side that renamed it. Pass `--no-ext-diff` to `git diff`, or a `diff.external`
	 * tool's output is dropped whole, and pass `--pretty=medium` to `git show`, or a `format.pretty` header is too.
	 */
	filterDiff(diff: string): { diff: string; excluded: number };
}

function isFileNotFoundError(ex: unknown): boolean {
	const code = (ex as { code?: unknown } | null | undefined)?.code;
	return code === 'ENOENT' || code === 'FileNotFound';
}

/** Rejects with an {@link AIIgnoreReadError} when an ignore file exists but can't be read, since nothing can then be said to be allowed */
export async function loadAIIgnore(options: AIIgnoreOptions): Promise<AIIgnore> {
	const { repoPath, readFile, patterns } = options;

	// Case-insensitive on every platform: a miss sends private content while an over-match only costs context, and an
	// option would let hosts drift
	const matcher = ignore({ ignorecase: true }).add(patterns ?? defaultAIIgnorePatterns);

	for (const fileName of aiIgnoreFileNames) {
		let content: string;
		try {
			content = await readFile(fileName);
		} catch (ex) {
			if (isFileNotFoundError(ex)) continue;

			throw new AIIgnoreReadError(fileName, ex);
		}

		matcher.add(content);
		break;
	}

	const isIgnored = (path: string): boolean => {
		try {
			// `relative` alone strips any shared ancestor, which would read a sibling of the repo as a path inside it
			const relativePath = normalizePath(isDescendant(path, repoPath) ? relative(repoPath, path) : path);
			// Git reads `a//b`, `a/./b` and `x/../a/b` as `a/b`, but the rules match them as written
			if (relativePath.split('/').some(s => s === '' || s === '.' || s === '..')) return true;
			// The rules' wildcards don't match across a line break, so `**/dist/**` misses `dist/a\nb.js`
			if (lineBreakRegex.test(relativePath)) return true;

			return matcher.ignores(relativePath);
		} catch {
			// `ignore` throws on a path it can't judge (empty, absolute, `../`), and one it can't judge isn't one it may send
			return true;
		}
	};

	return {
		isIgnored: isIgnored,
		excludeIgnored: paths => paths.filter(p => !isIgnored(p)),
		filterDiff: diff => filterDiffChunks(diff, p => isIgnored(p)),
	};
}
