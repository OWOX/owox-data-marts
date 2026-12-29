import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const trackEvent = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ user: {} as Record<string, unknown> }));
vi.mock('../../../utils/data-layer', () => ({ trackEvent }));
vi.mock('../../../features/idp', () => ({ useAuth: () => auth }));

import { ConnectAiAssistantAction } from './ConnectAiAssistantAction';

describe('ConnectAiAssistantAction', () => {
  beforeEach(() => {
    trackEvent.mockClear();
    auth.user = {};
  });

  it('sends shown, tracks clicks and closes the popover on the buttons only', () => {
    const onClick = vi.fn();
    render(<ConnectAiAssistantAction onClick={onClick} />);
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'mcp_promo_shown',
        label: 'setup_checklist',
        context: 'both',
      })
    );
    fireEvent.click(screen.getByRole('link', { name: 'Claude' }));
    fireEvent.click(screen.getByRole('link', { name: 'ChatGPT' }));
    const guide = screen.getByRole('link', { name: 'How to set up the MCP connection' });
    expect(guide).toHaveAttribute(
      'href',
      'https://www.owox.com/docs/getting-started/setup-guide/mcp-server?utm_source=owox_data_marts&utm_medium=setup_checklist&utm_campaign=mcp_promo'
    );
    fireEvent.click(guide);
    const values = trackEvent.mock.calls
      .filter(([e]) => e.event === 'mcp_promo_clicked')
      .map(([e]) => e.value);
    expect(values).toEqual(['claude', 'chatgpt', 'docs']);
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('leads a self-managed deployment to the custom connector settings', () => {
    auth.user = { mcpServerUrl: 'https://data-marts.example.com/mcp', mcpCustomConnector: true };
    render(<ConnectAiAssistantAction />);

    expect(screen.getByRole('link', { name: 'Claude' })).toHaveAttribute(
      'href',
      'https://claude.ai/customize/connectors'
    );
    expect(screen.getByRole('link', { name: 'ChatGPT' })).toHaveAttribute(
      'href',
      'https://chatgpt.com/plugins'
    );
    expect(screen.getByText('https://data-marts.example.com/mcp')).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'How to set up the MCP connection' }).getAttribute('href')
    ).toMatch(/#self-managed-deployments$/);
  });

  it('leads to the deployment guide while the deployment has no HTTPS address', () => {
    auth.user = { mcpServerUrl: 'http://localhost:3000/mcp', mcpCustomConnector: true };
    render(<ConnectAiAssistantAction />);

    expect(screen.getByText('Claude and ChatGPT need a public HTTPS address.')).toBeInTheDocument();
    expect(screen.queryByText('http://localhost:3000/mcp')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How to set it up' }).getAttribute('href')).toMatch(
      /deployment-guide\/mcp-server-setup\?.*utm_medium=setup_checklist/
    );
  });
});
