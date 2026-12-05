export {
	CancelledRunError,
	endStdin,
	findExecutable,
	fsExists,
	run,
	RunError,
	runSpawn,
	withoutTrace2EventLines,
} from '@gitlens/utils/env/node/exec.js';
export type {
	ProcessSpawner,
	ProcessSpawnOptions,
	RunExitResult,
	RunOptions,
	RunResult,
	SpawnedProcess,
} from '@gitlens/utils/env/node/exec.js';
export { isWindows } from '@gitlens/utils/env/node/platform.js';
