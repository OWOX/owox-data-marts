/**
 * Utility functions for Looker Studio configuration
 */

import type { LookerStudioCredentials } from '../types/looker-studio-credentials.ts';

/**
 * Generates a JSON configuration string for Looker Studio
 * @returns A formatted JSON string
 * @param credentials
 */
export function generateLookerStudioJsonConfig(credentials: LookerStudioCredentials): string {
  return JSON.stringify(credentials, null, 2);
}

/**
 * Shown in place of the JSON Config to a member without Copy Credentials access.
 * A saved Data Studio destination always has a secret key, so a response without
 * one means the member may not copy it.
 */
export const JSON_CONFIG_NO_ACCESS_HINT =
  'To copy the JSON Config, ask an owner of this destination to add you as an owner or turn on Shared for maintenance.';
