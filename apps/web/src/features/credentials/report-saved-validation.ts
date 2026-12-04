import toast from 'react-hot-toast';
import type { Credential } from './types';

export function reportSavedValidation(credential: Credential, action: string): void {
  if (credential.validationState === 'verified') {
    toast.success(`${action}; the provider accepted it`);
    return;
  }
  if (credential.validatedAt) {
    toast(`${action}; provider validation was inconclusive`);
    return;
  }
  toast.success(action);
}
