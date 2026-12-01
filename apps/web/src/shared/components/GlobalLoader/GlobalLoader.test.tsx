import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalLoader } from './GlobalLoader';

function barWidth(container: HTMLElement) {
  return parseFloat((container.firstElementChild?.firstElementChild as HTMLElement).style.width);
}

describe('GlobalLoader', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the given progress', () => {
    const { container } = render(<GlobalLoader isLoading progress={0.4} />);

    expect(barWidth(container)).toBe(40);
  });

  it('never moves back, and stops its own estimate while progress is given', () => {
    const { container, rerender } = render(<GlobalLoader isLoading />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const estimate = barWidth(container);
    expect(estimate).toBeGreaterThan(30);

    rerender(<GlobalLoader isLoading progress={0.05} />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(barWidth(container)).toBe(estimate);

    rerender(<GlobalLoader isLoading progress={0.5} />);
    expect(barWidth(container)).toBe(50);

    rerender(<GlobalLoader isLoading />);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(barWidth(container)).toBeGreaterThan(50);

    rerender(<GlobalLoader isLoading={false} />);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(barWidth(container)).toBe(100);
  });

  it('continues the same bar when loading resumes right after it stopped', () => {
    const { container, rerender } = render(<GlobalLoader isLoading />);
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    const estimate = barWidth(container);
    const bar = container.firstElementChild?.firstElementChild;

    rerender(<GlobalLoader isLoading={false} />);
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(barWidth(container)).toBe(estimate);

    rerender(<GlobalLoader isLoading />);
    act(() => {
      vi.advanceTimersByTime(200);
    });
    expect(barWidth(container)).toBeGreaterThan(estimate);
    expect(barWidth(container)).toBeLessThan(100);
    expect(container.firstElementChild?.firstElementChild).toBe(bar);
  });

  it('keeps estimating across short loading phases that follow each other', () => {
    const { container, rerender } = render(<GlobalLoader isLoading />);

    for (let phase = 0; phase < 6; phase++) {
      rerender(<GlobalLoader isLoading />);
      act(() => {
        vi.advanceTimersByTime(100);
      });
      rerender(<GlobalLoader isLoading={false} />);
      act(() => {
        vi.advanceTimersByTime(50);
      });
    }

    expect(barWidth(container)).toBeGreaterThan(30);
    expect(barWidth(container)).toBeLessThan(100);
  });

  it('starts a new bar from 0 once the previous one has finished', () => {
    const { container, rerender } = render(<GlobalLoader isLoading />);
    const bar = container.firstElementChild?.firstElementChild;

    rerender(<GlobalLoader isLoading={false} />);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(barWidth(container)).toBe(100);

    rerender(<GlobalLoader isLoading />);
    expect(barWidth(container)).toBe(0);
    expect(container.firstElementChild?.firstElementChild).not.toBe(bar);

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(container.firstElementChild?.className).not.toContain('opacity-0');
  });

  it('hides the bar once loading has stopped for good', () => {
    const { container, rerender } = render(<GlobalLoader isLoading />);

    rerender(<GlobalLoader isLoading={false} />);
    act(() => {
      vi.advanceTimersByTime(599);
    });
    expect(container.firstElementChild?.className).not.toContain('opacity-0');

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(container.firstElementChild?.className).toContain('opacity-0');
  });

  it('starts a new bar when loading resumes after the progress was complete', () => {
    const { container, rerender } = render(<GlobalLoader isLoading progress={1} />);
    expect(barWidth(container)).toBe(100);

    rerender(<GlobalLoader isLoading={false} />);
    rerender(<GlobalLoader isLoading />);
    expect(barWidth(container)).toBe(0);
  });
});
