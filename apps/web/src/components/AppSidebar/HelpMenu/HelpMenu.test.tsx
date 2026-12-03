import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/data-layer', () => ({ trackEvent }));

const authMock = vi.hoisted(() => ({
  value: { user: { mcpServerUrl: 'https://mcp.example.com' } as { mcpServerUrl?: string } | null },
}));
vi.mock('../../../features/idp', () => ({ useAuth: () => authMock.value }));
vi.mock('../../../app/store/hooks', () => ({ useFlags: () => ({ flags: null }) }));
vi.mock('../../../app/store/hooks/useContentPopovers', () => ({
  useContentPopovers: () => ({ open: vi.fn() }),
}));

import { HelpMenu } from './HelpMenu';

const openMenu = (name: string) => {
  fireEvent.keyDown(screen.getByRole('button', { name }), { key: 'Enter' });
};

const selectAiAssistantEntry = () => {
  openMenu('Help & AI Assistant');
  fireEvent.click(screen.getByRole('menuitem', { name: 'Let your AI do this' }));
};

const queryPanel = () => screen.queryByRole('dialog', { name: 'Connect your AI assistant' });

const openAiAssistantPanel = () => {
  selectAiAssistantEntry();
  return screen.findByRole('dialog', { name: 'Connect your AI assistant' });
};

const shownEvents = () =>
  trackEvent.mock.calls.filter(([payload]) => payload.event === 'mcp_promo_shown');

describe('HelpMenu', () => {
  beforeEach(() => {
    trackEvent.mockClear();
    authMock.value = { user: { mcpServerUrl: 'https://mcp.example.com' } };
  });

  it('becomes "Help & AI Assistant" and lists the AI entry last, under Online Chat', () => {
    render(<HelpMenu openSetupChecklist={vi.fn()} withAiAssistant />);

    const trigger = screen.getByRole('button', { name: 'Help & AI Assistant' });
    expect(trigger).toHaveTextContent('Help & AI Assistant');
    expect(trigger.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    openMenu('Help & AI Assistant');

    const menu = screen.getByRole('menu');
    expect(menu.children[0]).not.toHaveAttribute('role', 'separator');
    const items = within(menu).getAllByRole('menuitem');
    expect(items[items.length - 1]).toHaveTextContent('Let your AI do this');
    expect(items[items.length - 2]).toHaveTextContent('Online Chat');
    expect(items[items.length - 2].nextElementSibling).toBe(items[items.length - 1]);
  });

  it.each([
    ['without the prop', false, 'https://mcp.example.com'],
    ['without an MCP server URL', true, undefined],
  ])('stays "Help" with no AI assistant entry %s', (_case, withAiAssistant, mcpServerUrl) => {
    authMock.value = { user: { mcpServerUrl } };
    render(<HelpMenu openSetupChecklist={vi.fn()} withAiAssistant={withAiAssistant} />);

    openMenu('Help');

    expect(screen.getAllByRole('menuitem')[0]).toHaveTextContent('What´s new');
    expect(screen.queryByRole('menuitem', { name: 'Let your AI do this' })).toBeNull();
  });

  it('opens the AI assistant panel from the entry and sends shown once', async () => {
    render(<HelpMenu openSetupChecklist={vi.fn()} withAiAssistant />);

    const panel = await openAiAssistantPanel();

    expect(screen.queryByRole('menu')).toBeNull();
    expect(within(panel).getByText('Add to Claude')).toBeTruthy();
    await waitFor(() => {
      expect(panel).toContainElement(document.activeElement as HTMLElement);
    });
    expect(trackEvent).toHaveBeenCalledTimes(1);
    const payload = trackEvent.mock.calls[0][0] as { details: string };
    expect(payload).toMatchObject({ event: 'mcp_promo_shown', label: 'sidebar_connect' });
    expect(JSON.parse(payload.details)).toMatchObject({
      placement: 'sidebar_connect',
      mcp_part: 'both',
      mode: 'connector',
    });
  });

  // A pointer move over the closing menu used to take focus and close a panel that was open.
  it('opens the panel only after the closing menu is gone', async () => {
    // An exit animation keeps the closed menu in the DOM, as in a browser.
    const exitAnimation = document.createElement('style');
    exitAnimation.textContent = '[role="menu"][data-state="closed"] { animation-name: menu-exit; }';
    document.head.append(exitAnimation);

    try {
      render(<HelpMenu openSetupChecklist={vi.fn()} withAiAssistant />);
      selectAiAssistantEntry();

      const closingMenu = screen.getByRole('menu');
      expect(closingMenu).toHaveAttribute('data-state', 'closed');
      fireEvent.pointerMove(within(closingMenu).getByRole('menuitem', { name: 'Online Chat' }), {
        pointerType: 'mouse',
      });
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(queryPanel()).toBeNull();
      expect(trackEvent).not.toHaveBeenCalled();

      fireEvent.animationEnd(closingMenu, { animationName: 'menu-exit' });

      const panel = await screen.findByRole('dialog', { name: 'Connect your AI assistant' });
      expect(screen.queryByRole('menu')).toBeNull();
      await waitFor(() => {
        expect(panel).toContainElement(document.activeElement as HTMLElement);
      });
      expect(shownEvents()).toHaveLength(1);
    } finally {
      exitAnimation.remove();
    }
  });

  it('returns focus to the Help item on Escape and sends shown for each opening', async () => {
    render(<HelpMenu openSetupChecklist={vi.fn()} withAiAssistant />);

    const panel = await openAiAssistantPanel();
    fireEvent.keyDown(panel, { key: 'Escape' });

    expect(queryPanel()).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Help & AI Assistant' })).toHaveFocus();
    });

    await openAiAssistantPanel();

    expect(shownEvents()).toHaveLength(2);
  });
});
