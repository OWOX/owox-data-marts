import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRefreshOnReturn } from './useRefreshOnReturn';

const leaveAndReturn = () => {
  window.dispatchEvent(new Event('blur'));
  window.dispatchEvent(new Event('focus'));
};

describe('useRefreshOnReturn', () => {
  beforeEach(() => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls onReturn once when the tab comes back after arm', () => {
    const onReturn = vi.fn();
    const { result } = renderHook(() => useRefreshOnReturn(onReturn));
    act(() => {
      result.current();
    });
    leaveAndReturn();
    window.dispatchEvent(new Event('focus'));
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('calls onReturn when the tab becomes visible again after arm', () => {
    const onReturn = vi.fn();
    const { result } = renderHook(() => useRefreshOnReturn(onReturn));
    act(() => {
      result.current();
    });
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('does not call again for a second return without leaving in between', () => {
    const onReturn = vi.fn();
    const { result } = renderHook(() => useRefreshOnReturn(onReturn));
    act(() => {
      result.current();
    });
    leaveAndReturn();
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('focus'));
    expect(onReturn).toHaveBeenCalledTimes(1);
  });

  it('does not call onReturn without arm', () => {
    const onReturn = vi.fn();
    renderHook(() => useRefreshOnReturn(onReturn));
    leaveAndReturn();
    expect(onReturn).not.toHaveBeenCalled();
  });

  it('calls the latest onReturn', () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result, rerender } = renderHook(({ cb }) => useRefreshOnReturn(cb), {
      initialProps: { cb: first },
    });
    act(() => {
      result.current();
    });
    rerender({ cb: second });
    leaveAndReturn();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
