import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const trackEvent = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/data-layer', () => ({ trackEvent }));

const authMock = vi.hoisted(() => ({
  value: { user: null as { mcpServerUrl?: string; mcpCustomConnector?: boolean } | null },
}));
vi.mock('../../idp', () => ({ useAuth: () => authMock.value }));

import {
  CHATGPT_CUSTOM_CONNECTOR_URL,
  CHATGPT_PLUGIN_URL,
  CLAUDE_CUSTOM_CONNECTOR_URL,
  CLAUDE_DIRECTORY_URL,
} from '../constants';
import { ConnectAiAssistantPromoActions } from './ConnectAiAssistantPromoActions';

const CTX = { placement: 'reports_promo', mcpPart: 'consumption', mode: 'connector' } as const;

describe('ConnectAiAssistantPromoActions', () => {
  beforeEach(() => {
    trackEvent.mockClear();
    authMock.value = { user: null };
  });

  it.each([
    ['Claude', 'claude'],
    ['ChatGPT', 'chatgpt'],
    ['How to set up the MCP connection', 'docs'],
  ])('tracks a click on %s', (label, action) => {
    render(<ConnectAiAssistantPromoActions ctx={CTX} />);
    fireEvent.click(screen.getByRole('link', { name: label }));
    expect(trackEvent).toHaveBeenCalledTimes(1);
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'mcp_promo_clicked',
        label: 'reports_promo',
        context: 'consumption',
        value: action,
      })
    );
  });

  it.each([
    ['project_reports_page', 'reports_list'],
    ['dm_page_destinations_tab', 'empty_state'],
  ])('keeps the exact UTM-tagged guide link for %s / %s', (medium, campaign) => {
    render(<ConnectAiAssistantPromoActions ctx={CTX} utmMedium={medium} utmCampaign={campaign} />);
    expect(
      screen.getByRole('link', { name: 'How to set up the MCP connection' }).getAttribute('href')
    ).toBe(
      `https://www.owox.com/docs/getting-started/setup-guide/mcp-server?utm_source=owox_data_marts&utm_medium=${medium}&utm_campaign=${campaign}`
    );
  });

  it('links the plain guide without UTM values', () => {
    render(<ConnectAiAssistantPromoActions ctx={CTX} />);
    expect(
      screen.getByRole('link', { name: 'How to set up the MCP connection' }).getAttribute('href')
    ).toBe('https://www.owox.com/docs/getting-started/setup-guide/mcp-server');
  });

  it('links the OWOX connector in the assistants directories', () => {
    render(<ConnectAiAssistantPromoActions ctx={CTX} />);
    expect(screen.getByRole('link', { name: 'Claude' }).getAttribute('href')).toBe(
      CLAUDE_DIRECTORY_URL
    );
    expect(screen.getByRole('link', { name: 'ChatGPT' }).getAttribute('href')).toBe(
      CHATGPT_PLUGIN_URL
    );
    expect(screen.queryByText('Your MCP URL')).toBeNull();
  });

  it('shows the deployment URL to copy on a self-managed deployment', () => {
    authMock.value = {
      user: { mcpServerUrl: 'https://dm.example.com/mcp', mcpCustomConnector: true },
    };
    render(
      <ConnectAiAssistantPromoActions
        ctx={CTX}
        utmMedium='project_reports_page'
        utmCampaign='reports_list'
      />
    );
    expect(screen.getByRole('link', { name: 'Claude' }).getAttribute('href')).toBe(
      CLAUDE_CUSTOM_CONNECTOR_URL
    );
    expect(screen.getByRole('link', { name: 'ChatGPT' }).getAttribute('href')).toBe(
      CHATGPT_CUSTOM_CONNECTOR_URL
    );
    expect(screen.getByText('https://dm.example.com/mcp')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Copy MCP URL to clipboard'));
    expect(trackEvent).toHaveBeenCalledWith(
      expect.objectContaining({ event: 'mcp_promo_clicked', value: 'copy' })
    );
    expect(
      screen.getByRole('link', { name: 'How to set up the MCP connection' }).getAttribute('href')
    ).toMatch(/utm_campaign=reports_list#self-managed-deployments$/);
  });

  it('leads to the deployment guide while the deployment has no HTTPS address', () => {
    authMock.value = {
      user: { mcpServerUrl: 'http://localhost:3000/mcp', mcpCustomConnector: true },
    };
    render(
      <ConnectAiAssistantPromoActions
        ctx={CTX}
        utmMedium='project_reports_page'
        utmCampaign='reports_list'
      />
    );
    expect(screen.getByText('Claude and ChatGPT need a public HTTPS address.')).toBeTruthy();
    expect(screen.queryByText('http://localhost:3000/mcp')).toBeNull();
    expect(screen.getByRole('link', { name: 'How to set it up' }).getAttribute('href')).toBe(
      'https://www.owox.com/docs/getting-started/deployment-guide/mcp-server-setup?utm_source=owox_data_marts&utm_medium=project_reports_page&utm_campaign=reports_list'
    );
  });
});
