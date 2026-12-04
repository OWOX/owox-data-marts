import { storageService } from '../../services/localstorage.service';
import type { CredentialConsumer } from './track-credential-created';

export function lastPickedKey(
  userId: string,
  projectId: string,
  consumer: CredentialConsumer,
  consumerType: string
): string {
  return `owox.credentials.last-picked.${userId}.${projectId}.${consumer}.${consumerType}`;
}

export function readLastPicked(key: string): string | null {
  return storageService.get(key);
}

// Only the Credential id is stored, never a secret.
export function rememberPicked(key: string, credentialId: string): void {
  storageService.set(key, credentialId);
}
