/** The height of the phone menu bar above the plugin, in CSS pixels (`h-11`). */
const BAR_HEIGHT = 44;
/** A small move is frequently not intentional, so the bar ignores it. */
const SCROLL_THRESHOLD = 8;
/** A smaller scroll range counts as position 0; else a change of the padding can cause a resize loop. */
const MIN_SCROLL_RANGE = 96;

export interface BarState {
  /** The position from which the next move is measured. */
  anchor: number;
  hidden: boolean;
  /** The plugin starts below the bar; false lets the bar lie over the plugin. */
  padded: boolean;
}

export const INITIAL_BAR_STATE: BarState = { anchor: 0, hidden: false, padded: true };

export function nextBarState(state: BarState, position: { top: number; max: number }): BarState {
  if (position.top <= 0) return INITIAL_BAR_STATE;
  // The padding makes `max` larger by the bar height, so compare both cases as padded.
  if (position.max + (state.padded ? 0 : BAR_HEIGHT) < MIN_SCROLL_RANGE) {
    // The anchor follows the position, so content that grows later does not read as a long move.
    if (state.anchor === position.top && !state.hidden && state.padded) return state;
    return { anchor: position.top, hidden: false, padded: true };
  }
  if (position.top - state.anchor > SCROLL_THRESHOLD) {
    // Without the padding the page is shorter, so the browser can clamp the top; stay below the clamp.
    const anchor = state.padded
      ? Math.min(position.top, Math.max(0, position.max - BAR_HEIGHT))
      : position.top;
    return { anchor, hidden: true, padded: false };
  }
  if (state.anchor - position.top > SCROLL_THRESHOLD) {
    return { ...state, anchor: position.top, hidden: false };
  }
  return state;
}
