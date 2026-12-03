import { SidebarProvider } from '@owox/ui/components/sidebar';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PluginMobileBar } from './PluginMobileBar';

function renderBar(props: { name?: string; hidden: boolean }, onOpenChange = vi.fn()) {
  const view = render(
    <SidebarProvider open onOpenChange={onOpenChange}>
      <PluginMobileBar {...props} />
    </SidebarProvider>
  );
  const button = screen.getByRole('button', { name: 'Toggle Sidebar' });
  return Object.assign(view, { button, bar: button.parentElement });
}

describe('PluginMobileBar', () => {
  it('shows the menu button and the plugin name', () => {
    renderBar({ name: 'Data Explorer', hidden: false });

    expect(screen.getByText('Data Explorer')).toBeInTheDocument();
  });

  it('shows only the menu button without a name', () => {
    const { bar } = renderBar({ hidden: false });

    expect(bar?.textContent).toBe('Toggle Sidebar');
  });

  it('toggles the sidebar', () => {
    const onOpenChange = vi.fn();
    const { button } = renderBar({ hidden: false }, onOpenChange);

    fireEvent.click(button);

    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('makes a hidden bar inert', () => {
    const { bar, rerender } = renderBar({ hidden: false });
    expect(bar).not.toHaveAttribute('inert');

    rerender(
      <SidebarProvider open>
        <PluginMobileBar hidden />
      </SidebarProvider>
    );

    expect(bar).toHaveAttribute('inert');
  });

  it('moves out of view when hidden and stays in view when shown', () => {
    const { bar, rerender } = renderBar({ hidden: false });
    expect(bar).not.toHaveClass('-translate-y-full');

    rerender(
      <SidebarProvider open>
        <PluginMobileBar hidden />
      </SidebarProvider>
    );

    expect(bar).toHaveClass('-translate-y-full');
  });

  it('does not stay for a focus that is not from the keyboard', () => {
    const { bar, button, rerender } = renderBar({ hidden: false });
    vi.spyOn(button, 'matches').mockReturnValue(false);
    act(() => {
      button.focus();
    });

    rerender(
      <SidebarProvider open>
        <PluginMobileBar hidden />
      </SidebarProvider>
    );

    expect(bar).toHaveAttribute('inert');
  });

  it('stays while the keyboard focus is in the bar', () => {
    const { bar, button, rerender } = renderBar({ hidden: false });
    vi.spyOn(button, 'matches').mockImplementation(selector => selector === ':focus-visible');
    act(() => {
      button.focus();
    });

    rerender(
      <SidebarProvider open>
        <PluginMobileBar hidden />
      </SidebarProvider>
    );
    expect(bar).not.toHaveAttribute('inert');

    act(() => {
      button.blur();
    });
    expect(bar).toHaveAttribute('inert');
  });
});
