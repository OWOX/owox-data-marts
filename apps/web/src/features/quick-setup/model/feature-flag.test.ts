import { describe, expect, it } from 'vitest';
import { quickSetupEnabled } from './feature-flag';

describe('quickSetupEnabled', () => {
  it('is off unless QUICK_SETUP_ENABLED is true', () => {
    expect(quickSetupEnabled(null, 'p1')).toBe(false);
    expect(quickSetupEnabled({}, 'p1')).toBe(false);
    expect(quickSetupEnabled({ QUICK_SETUP_ENABLED: 'false' }, 'p1')).toBe(false);
    expect(quickSetupEnabled({ QUICK_SETUP_ENABLED: ' TRUE ' }, 'p1')).toBe(true);
  });

  it('is on only for the listed projects while a list is set, and for every project without one', () => {
    const flags = { QUICK_SETUP_ENABLED: 'true', QUICK_SETUP_ENABLED_PROJECT_IDS: ' p1, p2 ,' };
    expect(quickSetupEnabled(flags, 'p2')).toBe(true);
    expect(quickSetupEnabled(flags, 'p3')).toBe(false);
    expect(quickSetupEnabled(flags, undefined)).toBe(false);
    expect(
      quickSetupEnabled({ QUICK_SETUP_ENABLED: 'true', QUICK_SETUP_ENABLED_PROJECT_IDS: ' ' }, 'p3')
    ).toBe(true);
    expect(
      quickSetupEnabled(
        { QUICK_SETUP_ENABLED: 'false', QUICK_SETUP_ENABLED_PROJECT_IDS: 'p1' },
        'p1'
      )
    ).toBe(false);
  });
});
