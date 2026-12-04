import type { CustomRemoteType } from '../../config.js';
import type { WebviewState } from '../protocol.js';

/**
 * Bootstrap state for the Settings webview — metadata only.
 * All data is fetched via RPC (see ./settingsService.ts).
 */
export type State = WebviewState<'gitlens.settings'>;

export type SettingsRemotesRequest =
	| {
			readonly kind: 'draft';
			readonly type: CustomRemoteType;
			readonly domain?: string;
			readonly regex?: string;
			readonly name?: string;
			readonly scope?: 'user' | 'workspace';
	  }
	| {
			readonly kind: 'reveal';
			readonly domain?: string;
			readonly regex?: string;
			readonly scope?: 'user' | 'workspace';
	  };
