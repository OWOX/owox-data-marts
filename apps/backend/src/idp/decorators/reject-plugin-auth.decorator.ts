import { SetMetadata } from '@nestjs/common';
import { AuthorizationError } from '@owox/idp-protocol';

export const REJECT_PLUGIN_AUTH_METADATA = 'rejectPluginAuth';

/** Prevent a plugin runtime token from calling an endpoint, or every endpoint of a controller. */
export const RejectPluginAuth = () => SetMetadata(REJECT_PLUGIN_AUTH_METADATA, true);

/** Re-admit a plugin runtime token on one handler of a controller that refuses it at class level. */
export const AllowPluginAuth = () => SetMetadata(REJECT_PLUGIN_AUTH_METADATA, false);

/** The 403 a refused plugin runtime token gets, from the guard or from a handler that refuses it per request. */
export const pluginAuthRejected = () =>
  new AuthorizationError('Plugin runtime authentication is not allowed for this endpoint');
