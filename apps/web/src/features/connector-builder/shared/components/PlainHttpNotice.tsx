import type { ReactNode } from 'react';

/** Warns that a connector sends data without encryption. It never blocks an action. */
export function PlainHttpNotice({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <p id={id} role='status' className='text-warning text-sm'>
      {children}
    </p>
  );
}
