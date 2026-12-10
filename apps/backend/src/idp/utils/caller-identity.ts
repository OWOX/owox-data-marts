import type { ClsService } from 'nestjs-cls';
import { AUTH_CONTEXT } from '../guards/idp.guard';

interface CallerIdentity {
  userId?: string;
  roles?: string[];
}

/** The member identity IdpGuard recorded for the current request, if any. */
export function callerIdentity(cls: ClsService | undefined): CallerIdentity | undefined {
  if (!cls?.isActive()) return undefined;
  return cls.get<CallerIdentity | undefined>(AUTH_CONTEXT);
}
