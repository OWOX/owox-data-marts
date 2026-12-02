export interface UserSignal {
  userId: string;
  name: string;
  value: string;
  context?: string;
  occurredAt?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  seenCount: number;
}

export interface UserSignalInput {
  userId: string;
  name: string;
  value: string;
  context?: string;
  /** Milliseconds since the epoch. */
  occurredAt?: number;
}

export const MAX_USER_SIGNALS = 50;

/** A signal seen again sooner than this is the same sighting and is not counted again. */
export const USER_SIGNAL_RECOUNT_MS = 60 * 1000;
