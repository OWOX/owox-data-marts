import { act, fireEvent, render, screen } from '@testing-library/react';
import { SearchInput } from '@owox/ui/components/common/search-input';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `SearchInput` is a `@owox/ui` primitive. `packages/ui` has no test runner, so its contract is
 * pinned here. Other screens use the default widths and must keep them.
 */
describe('SearchInput: the debounce', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends only the last text of quick keystrokes, once', () => {
    const onChange = vi.fn();
    render(<SearchInput id='search' value='' onChange={onChange} />);
    const box = screen.getByRole('textbox');

    for (const text of ['c', 'cl', 'cli']) {
      fireEvent.change(box, { target: { value: text } });
      act(() => {
        vi.advanceTimersByTime(200);
      });
    }
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('cli');
  });

  it('drops the pending text when the value is cleared from outside', () => {
    const onChange = vi.fn();
    const { rerender } = render(<SearchInput id='search' value='clicks' onChange={onChange} />);
    const box = screen.getByRole('textbox');

    fireEvent.change(box, { target: { value: 'clicks_total' } });
    rerender(<SearchInput id='search' value='' onChange={onChange} />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(onChange).not.toHaveBeenCalled();
    expect(box).toHaveValue('');
  });

  it('sends nothing after it unmounts', () => {
    const onChange = vi.fn();
    const { unmount } = render(<SearchInput id='search' value='' onChange={onChange} />);

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'clicks' } });
    unmount();
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('SearchInput: the wrapper width', () => {
  it('keeps the fixed widths when no wrapper class is given', () => {
    render(<SearchInput id='search' value='' onChange={vi.fn()} />);

    expect(screen.getByRole('textbox').parentElement?.className).toBe(
      'relative w-48 md:w-52 lg:w-96 xl:w-128'
    );
  });

  it('replaces the fixed widths with the wrapper class', () => {
    render(
      <SearchInput id='search' value='' onChange={vi.fn()} wrapperClassName='min-w-40 max-w-128' />
    );

    expect(screen.getByRole('textbox').parentElement?.className).toBe(
      'relative min-w-40 max-w-128'
    );
  });
});
