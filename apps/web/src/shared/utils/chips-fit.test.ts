import { describe, expect, it } from 'vitest';
import { countChipsThatFit } from './chips-fit';

describe('countChipsThatFit', () => {
  it('fits every chip when they all fit, with no room kept for the overflow button', () => {
    expect(countChipsThatFit([50, 50, 50], 166, 8, 40)).toBe(3);
  });

  it('keeps room for the overflow button once they do not all fit', () => {
    // 40 (button) + 8 + 50 + 8 + 50 = 156; a third chip would need 214.
    expect(countChipsThatFit([50, 50, 50], 165, 8, 40)).toBe(2);
  });

  it('fits none when even one chip beside the overflow button is too wide', () => {
    expect(countChipsThatFit([80, 80], 100, 8, 40)).toBe(0);
  });
});
