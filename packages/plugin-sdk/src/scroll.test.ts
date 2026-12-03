import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportScroll } from './scroll.js';

describe('reportScroll', () => {
  const scroller = { scrollTop: 0, scrollHeight: 1500, clientHeight: 500 };
  let controller: AbortController;
  let send: ReturnType<typeof vi.fn>;

  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    document.dispatchEvent(new Event('scroll'));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'scrollingElement', { value: scroller, configurable: true });
    Object.assign(scroller, { scrollTop: 0, scrollHeight: 1500, clientHeight: 500 });
    controller = new AbortController();
    send = vi.fn();
    reportScroll(send, controller.signal);
  });

  afterEach(() => {
    controller.abort();
    vi.useRealTimers();
    Reflect.deleteProperty(document, 'scrollingElement');
  });

  it('sends the rounded position of the document', () => {
    scrollTo(120.4);

    expect(send).toHaveBeenCalledWith({ top: 120, max: 1000 });
  });

  it('sends nothing for the scroll of an inner element', () => {
    const inner = document.createElement('div');
    document.body.append(inner);
    inner.dispatchEvent(new Event('scroll'));
    inner.remove();

    expect(send).not.toHaveBeenCalled();
  });

  it('counts a negative offset as 0', () => {
    scrollTo(-30);

    expect(send).toHaveBeenCalledWith({ top: 0, max: 1000 });
  });

  it('sends at most once each 100 ms, then one trailing message', () => {
    scrollTo(10);
    scrollTo(20);
    scrollTo(30);
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(100);

    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({ top: 30, max: 1000 });
  });

  it('skips a position that equals the last one sent', () => {
    scrollTo(10);
    vi.advanceTimersByTime(100);
    scrollTo(10.2);
    vi.advanceTimersByTime(100);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stops after the signal aborts and clears the trailing send', () => {
    scrollTo(10);
    scrollTo(20);
    controller.abort();
    vi.advanceTimersByTime(200);
    scrollTo(30);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('removes the listener when the signal aborts', () => {
    scrollTo(10);
    vi.advanceTimersByTime(100);
    controller.abort();

    scrollTo(20);
    vi.advanceTimersByTime(200);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('sends the second position at 100 ms and not before', () => {
    scrollTo(10);
    vi.advanceTimersByTime(99);
    scrollTo(20);
    expect(send).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);

    expect(send).toHaveBeenCalledTimes(2);
  });

  it('does not depend on the system clock', () => {
    scrollTo(10);
    vi.setSystemTime(Date.now() - 60_000);
    vi.advanceTimersByTime(100);

    scrollTo(20);

    expect(send).toHaveBeenCalledTimes(2);
  });
});
