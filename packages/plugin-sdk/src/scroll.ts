// `performance.now()` keeps the throttle steady when the system clock steps.
const THROTTLE_MS = 100;

/**
 * Reports the scroll position of the document, and nothing else.
 *
 * The host hides its menu bar from these reports. A scroll in an inner element must not
 * count, so the listener sits on `document` without capture.
 */
export function reportScroll(
  send: (position: { top: number; max: number }) => void,
  signal: AbortSignal
): void {
  let lastSent: string | undefined;
  let lastAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const flush = () => {
    timer = undefined;
    lastAt = performance.now();
    const scroller = document.scrollingElement ?? document.documentElement;
    // The iOS rubber band gives a negative offset.
    const top = Math.max(0, Math.round(scroller.scrollTop));
    const max = Math.max(0, Math.round(scroller.scrollHeight - scroller.clientHeight));
    const key = `${top}:${max}`;
    if (key === lastSent) return;
    lastSent = key;
    send({ top, max });
  };

  const onScroll = () => {
    if (timer !== undefined) return;
    const wait = lastAt + THROTTLE_MS - performance.now();
    if (wait <= 0) flush();
    else timer = setTimeout(flush, wait);
  };

  document.addEventListener('scroll', onScroll, { passive: true });
  signal.addEventListener(
    'abort',
    () => {
      document.removeEventListener('scroll', onScroll);
      clearTimeout(timer);
    },
    { once: true }
  );
}
