import { describe, expect, it } from 'vitest';
import { INITIAL_BAR_STATE, nextBarState } from './pluginBarState';

const HIDDEN = { anchor: 300, hidden: true, padded: false };
const OVER_CONTENT = { anchor: 200, hidden: false, padded: false };
const HIDDEN_NEAR_END = { anchor: 40, hidden: true, padded: false };

describe('nextBarState', () => {
  it.each([
    [
      'keeps the padding during the first 8 px',
      INITIAL_BAR_STATE,
      { top: 8, max: 500 },
      INITIAL_BAR_STATE,
    ],
    [
      'hides the bar after more than 8 px down',
      INITIAL_BAR_STATE,
      { top: 9, max: 500 },
      { anchor: 9, hidden: true, padded: false },
    ],
    [
      'moves the anchor while the bar is hidden',
      HIDDEN,
      { top: 400, max: 500 },
      { anchor: 400, hidden: true, padded: false },
    ],
    ['ignores 8 px up', HIDDEN, { top: 292, max: 500 }, HIDDEN],
    [
      'shows the bar over the content after more than 8 px up',
      HIDDEN,
      { top: 291, max: 500 },
      { anchor: 291, hidden: false, padded: false },
    ],
    [
      'ignores 8 px down while the bar lies over the content',
      OVER_CONTENT,
      { top: 208, max: 500 },
      OVER_CONTENT,
    ],
    ['puts the plugin below a hidden bar at 0', HIDDEN, { top: 0, max: 500 }, INITIAL_BAR_STATE],
    [
      'puts the plugin below the bar over the content at 0',
      OVER_CONTENT,
      { top: 0, max: 500 },
      INITIAL_BAR_STATE,
    ],
    [
      'does not hide the bar on a short page',
      INITIAL_BAR_STATE,
      { top: 30, max: 30 },
      { anchor: 30, hidden: false, padded: true },
    ],
    [
      'keeps the bar and the padding when the page has the range of a padded page',
      INITIAL_BAR_STATE,
      { top: 95, max: 95 },
      { anchor: 95, hidden: false, padded: true },
    ],
    [
      'hides the bar on a padded page with enough range',
      INITIAL_BAR_STATE,
      { top: 96, max: 96 },
      { anchor: 52, hidden: true, padded: false },
    ],
    [
      'adds the bar height to the range of a page without the padding',
      HIDDEN_NEAR_END,
      { top: 45, max: 51 },
      { anchor: 45, hidden: false, padded: true },
    ],
    [
      'keeps the bar hidden on a page without the padding and with enough range',
      HIDDEN_NEAR_END,
      { top: 45, max: 52 },
      HIDDEN_NEAR_END,
    ],
  ])('%s', (_label, state, position, expected) => {
    expect(nextBarState(state, position)).toEqual(expected);
  });

  it('returns the same state when nothing changes, so the page does not render again', () => {
    expect(nextBarState(HIDDEN, { top: 295, max: 500 })).toBe(HIDDEN);
  });

  it.each([
    [
      { top: 280, max: 300 },
      { top: 256, max: 256 },
    ],
    [
      { top: 100, max: 100 },
      { top: 56, max: 56 },
    ],
  ])('stays hidden when the removed padding makes the browser clamp %j', (hide, clamped) => {
    const hidden = nextBarState({ anchor: 0, hidden: false, padded: true }, hide);

    expect(hidden.hidden).toBe(true);
    expect(nextBarState(hidden, clamped)).toBe(hidden);
  });

  it('measures from the short-range position, so content that grows keeps the bar', () => {
    const short = nextBarState(INITIAL_BAR_STATE, { top: 50, max: 60 });

    expect(nextBarState(short, { top: 45, max: 2000 })).toEqual(short);
  });

  it('returns the same state for the same short-range position', () => {
    const short = nextBarState(INITIAL_BAR_STATE, { top: 50, max: 60 });

    expect(nextBarState(short, { top: 50, max: 60 })).toBe(short);
  });
});
