import path from 'node:path';
import { litPlugin } from '@wc-toolkit/cem-generator-lit';

export default {
	include: [
		'src/webviews/apps/**/*.ts',
		'packages/components/src/**/*.ts',
		'packages/plus/commit-graph-ui/src/**/*.ts',
	],
	exclude: ['**/__tests__/**', '**/*.test.ts'],
	plugins: [litPlugin()],
	modulePathResolver: {
		modulePathTemplate: modulePath => path.relative(process.cwd(), modulePath).replace(/\.ts$/, '.js'),
	},
};
