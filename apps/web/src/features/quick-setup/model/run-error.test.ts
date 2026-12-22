import { describe, expect, it } from 'vitest';
import { runErrorText } from './run-error';

const error = (text: string, eventType?: string) =>
  JSON.stringify({ type: 'error', at: '2026-12-18T11:26:51.005Z', eventType, error: text });

describe('runErrorText', () => {
  it("takes the connector's failure over the errors logged before it", () => {
    expect(
      runErrorText([
        error('Importing 2026-11-01: error processing account 2: Token revoked', 'LOG'),
        error('Token revoked', 'CONTROL'),
        error('Error: Token revoked\n    at makeRequest'),
      ])
    ).toBe('Token revoked');
  });

  it('takes the first error as text when there is no failure event', () => {
    expect(runErrorText([error('Not found: Table users_'), 'plain'])).toBe(
      'Not found: Table users_'
    );
    expect(runErrorText([])).toBeUndefined();
    expect(runErrorText(undefined)).toBeUndefined();
  });
});
