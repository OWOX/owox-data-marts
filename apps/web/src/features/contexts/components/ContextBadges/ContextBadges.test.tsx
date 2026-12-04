import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@owox/ui/components/tooltip';
import type { ContextSummary } from '../../types/context.types';
import { ContextBadges } from './ContextBadges';

const CONTEXTS: ContextSummary[] = [
  { id: 'ctx-1', name: 'Marketing', icon: 'purchases' },
  { id: 'ctx-2', name: 'Finance', icon: 'purchases' },
  { id: 'ctx-3', name: 'Sales', icon: null },
  { id: 'ctx-4', name: 'Support' },
];

// Every chip, and the "+N" chip, is 80 px wide; the row is `rowWidth` px wide.
function measureRowAs(rowWidth: number) {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe() {
        this.callback([], this as unknown as ResizeObserver);
      }
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(80);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(rowWidth);
}

describe('ContextBadges', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('draws each context with its icon, or the default one when none is picked', () => {
    render(
      <TooltipProvider>
        <ContextBadges
          contexts={[
            { id: 'ctx-1', name: 'Marketing', icon: 'purchases' },
            { id: 'ctx-2', name: 'Finance', icon: null },
            { id: 'ctx-3', name: 'Sales' },
          ]}
        />
      </TooltipProvider>
    );

    const badgeOf = (name: string) => screen.getByText(name).parentElement;
    expect(badgeOf('Marketing')?.querySelector('svg')).toHaveClass('lucide-shopping-cart');
    expect(badgeOf('Finance')?.querySelector('svg')).toHaveClass('lucide-tags');
    expect(badgeOf('Sales')?.querySelector('svg')).toHaveClass('lucide-tags');
  });

  it('draws nothing without contexts', () => {
    const { container } = render(<ContextBadges contexts={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows every context as plain text by default, even in a narrow row', () => {
    measureRowAs(100);

    render(<ContextBadges contexts={CONTEXTS} />);

    for (const { name } of CONTEXTS) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps one line: the contexts that do not fit go into a card behind "+N"', () => {
    measureRowAs(200);

    render(<ContextBadges contexts={CONTEXTS} singleLine onContextClick={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Marketing' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Finance' })).toBeNull();
    const more = screen.getByRole('button', { name: '3 more contexts: Finance, Sales, Support' });
    expect(more).toHaveTextContent('+3');
    expect(more.querySelector('svg')).not.toBeNull();

    fireEvent.click(more);

    const iconOf = (name: string) => screen.getByRole('button', { name }).querySelector('svg');
    expect(iconOf('Finance')).toHaveClass('lucide-shopping-cart');
    expect(iconOf('Sales')).toHaveClass('lucide-tags');
    expect(iconOf('Support')).toHaveClass('lucide-tags');
  });

  it('names one hidden context in the singular', () => {
    measureRowAs(150);

    render(<ContextBadges contexts={CONTEXTS.slice(0, 2)} singleLine onContextClick={vi.fn()} />);

    expect(screen.getByRole('button', { name: '1 more context: Finance' })).toHaveTextContent('+1');
  });

  it('fits the row before the first resize report', () => {
    measureRowAs(200);
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    );

    render(<ContextBadges contexts={CONTEXTS} singleLine onContextClick={vi.fn()} />);

    expect(screen.queryByRole('button', { name: 'Finance' })).toBeNull();
    expect(screen.getByRole('button', { name: /^3 more contexts/ })).toBeInTheDocument();
  });

  it('keeps the card open when "+N" is clicked while the card is open', async () => {
    measureRowAs(200);
    render(<ContextBadges contexts={CONTEXTS} singleLine onContextClick={vi.fn()} />);
    const more = screen.getByRole('button', { name: /^3 more contexts/ });
    fireEvent.click(more);
    const sales = screen.getByRole('button', { name: 'Sales' });
    // The card starts to listen for a press outside it one tick after it opens.
    await act(() => new Promise(resolve => setTimeout(resolve, 0)));

    fireEvent.pointerDown(more);
    fireEvent.click(more);

    expect(sales).toBeInTheDocument();
  });

  it('closes the card when a context in it is picked', async () => {
    measureRowAs(200);
    const onContextClick = vi.fn();
    render(<ContextBadges contexts={CONTEXTS} singleLine onContextClick={onContextClick} />);
    fireEvent.click(screen.getByRole('button', { name: /^3 more contexts/ }));

    fireEvent.click(screen.getByRole('button', { name: 'Sales' }));

    expect(onContextClick).toHaveBeenLastCalledWith(CONTEXTS[2]);
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Sales' })).not.toBeInTheDocument();
    });
  });

  it('keeps the first context on show when not even it fits beside "+N"', () => {
    measureRowAs(100);

    render(<ContextBadges contexts={CONTEXTS} singleLine onContextClick={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Marketing' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^3 more contexts/ })).toHaveTextContent('+3');
  });

  it('reports a click on a context once and keeps it from the parent', () => {
    measureRowAs(200);
    const onContextClick = vi.fn();
    const onParentClick = vi.fn();

    render(
      <div onClick={onParentClick}>
        <ContextBadges contexts={CONTEXTS} singleLine onContextClick={onContextClick} />
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Marketing' }));
    expect(onContextClick).toHaveBeenCalledTimes(1);
    expect(onContextClick).toHaveBeenLastCalledWith(CONTEXTS[0]);

    fireEvent.click(screen.getByRole('button', { name: /^3 more contexts/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Sales' }));
    expect(onContextClick).toHaveBeenCalledTimes(2);
    expect(onContextClick).toHaveBeenLastCalledWith(CONTEXTS[2]);

    expect(onParentClick).not.toHaveBeenCalled();
  });
});
