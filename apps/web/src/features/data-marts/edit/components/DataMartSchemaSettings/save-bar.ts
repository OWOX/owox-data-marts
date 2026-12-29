/**
 * Marks the Output Schema's Save / Discard bar. While the schema has unsaved edits the bar sticks
 * to the bottom of the viewport, so the table looks it up to keep a row it scrolls to clear of it.
 */
export const SCHEMA_SAVE_BAR_ATTRIBUTE = 'data-schema-save-bar';

/**
 * The lowest point of the viewport a row can be seen at: the top of the save bar where it covers
 * the viewport, otherwise the viewport's bottom. A bar still in its place below the table sits
 * under every row, so taking the smaller of the two is right either way.
 */
export function visibleViewportBottom(): number {
  const bar = document.querySelector(`[${SCHEMA_SAVE_BAR_ATTRIBUTE}]`);
  const barTop = bar ? bar.getBoundingClientRect().top : Infinity;
  return Math.min(window.innerHeight, barTop);
}
