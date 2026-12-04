import { createIntegrationService } from './integrationService.js';
import type { IntegrationManager } from './manager.js';
import type { IntegrationManagerContext } from './managerContext.js';
import { toIntegrationServiceContext } from './managerContext.js';

// KEEP: importing the GitLab write factories would exceed the extension's webworker bundle budget.
export function createExtensionIntegrationManager(ctx: IntegrationManagerContext): IntegrationManager {
	return createIntegrationService(toIntegrationServiceContext(ctx));
}
