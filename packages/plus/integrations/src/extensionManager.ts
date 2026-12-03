import { createIntegrationService } from './integrationService.js';
import type { IntegrationManager } from './manager.js';
import type { IntegrationManagerContext } from './managerContext.js';
import { toIntegrationServiceContext } from './managerContext.js';

// KEEP: never import `index.js` or the GitLab merge request writer here; the extension's bundle budget depends on it.
export function createExtensionIntegrationManager(ctx: IntegrationManagerContext): IntegrationManager {
	return createIntegrationService(toIntegrationServiceContext(ctx));
}
