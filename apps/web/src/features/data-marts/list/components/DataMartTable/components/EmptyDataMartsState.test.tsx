// @vitest-environment happy-dom
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  mcpServerUrl: undefined as string | undefined,
  canEdit: true,
  quickSetup: false,
  trackEvent: vi.fn(),
}));

vi.mock('../../../../../idp', () => ({
  useAuth: () => ({ user: { mcpServerUrl: mocks.mcpServerUrl } }),
  useRole: () => ({ canEdit: mocks.canEdit }),
}));
vi.mock('../../../../../quick-setup/model/feature-flag', () => ({
  useQuickSetupEnabled: () => mocks.quickSetup,
}));
vi.mock('../../../../../../utils/data-layer', () => ({ trackEvent: mocks.trackEvent }));
vi.mock('../../../../../quick-setup/components/ConnectorSetupCards', () => ({
  ConnectorSetupCards: ({ from }: { from: string }) => <div>connector cards from {from}</div>,
}));
vi.mock('../../../../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => path, projectId: 'project-1' }),
}));

import { EmptyDataMartsState } from './EmptyDataMartsState';

const headings = () => screen.getAllByRole('heading', { level: 3 }).map(h => h.textContent);

const renderState = () =>
  render(
    <MemoryRouter>
      <EmptyDataMartsState />
    </MemoryRouter>
  );

const leftHeadings = ['Connect a data source', 'Use existing SQL, Table or start from scratch'];

// The illustration is decorative and hidden from assistive technology, so the test finds it by its rings.
const rings = (container: HTMLElement) => container.querySelector('.animate-ring-pulse');

// A unit test computes no layout. It checks what keeps the rings from taking clicks from the content.
const expectDecorativeIllustration = (container: HTMLElement) => {
  expect(rings(container)?.closest('[aria-hidden="true"]')).toHaveClass('pointer-events-none');
  expect(screen.getByRole('heading', { level: 2 }).parentElement).toHaveClass('relative');
  expect(screen.getByRole('link', { name: 'Core concepts' }).parentElement).toHaveClass('relative');
};

describe('EmptyDataMartsState', () => {
  beforeEach(() => {
    mocks.mcpServerUrl = undefined;
    mocks.canEdit = true;
    mocks.quickSetup = false;
    mocks.trackEvent.mockClear();
  });

  it('offers every connector as a card instead of a few presets', () => {
    renderState();

    expect(screen.getByText('connector cards from empty_state')).toBeInTheDocument();
    for (const name of [
      'Facebook Ads',
      'LinkedIn Ads',
      'TikTok Ads',
      'Microsoft Ads',
      'Other connector',
    ]) {
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
  });

  it('starts the quick setup from a preset only while it is on, and a blank Data Mart by hand', () => {
    const href = (name: string) => screen.getByRole('link', { name }).getAttribute('href');
    const { unmount } = renderState();
    expect(href('SQL query')).toBe('/data-marts/create?preset=sql');
    unmount();

    mocks.quickSetup = true;
    renderState();
    expect(href('SQL query')).toBe('/quick-setup?new&preset=sql');
    expect(href('Blank Data Mart')).toBe('/data-marts/create?preset=blank');
  });

  it('shows a separate Set it up with AI block after the left column when MCP is available', () => {
    mocks.mcpServerUrl = 'https://mcp.owox.com/mcp';
    renderState();

    expect(headings()).toEqual([...leftHeadings, 'Set it up with AI']);
    const block = screen.getByRole('heading', { name: 'Set it up with AI' }).closest('section');
    expect(block).not.toBeNull();
    const inBlock = within(block!);
    expect(inBlock.queryByText('Connect a data source')).toBeNull();
    expect(
      inBlock.getByText('Your AI assistant creates the Data Mart with you, step by step.')
    ).toBeInTheDocument();
    expect(inBlock.getByRole('button', { name: 'Copy prompt' })).toBeInTheDocument();
    const href = decodeURIComponent(
      inBlock.getByRole('link', { name: 'Open in Claude' }).getAttribute('href') ?? ''
    );
    expect(href).toContain('set up my first Data Mart in project project-1');
    expect(inBlock.getByRole('link', { name: 'Open in ChatGPT' })).toBeInTheDocument();
    expect(screen.queryByText('Opens Claude or ChatGPT with a ready prompt')).toBeNull();
  });

  it('reports the empty project placement once and tracks the open links', () => {
    mocks.mcpServerUrl = 'https://mcp.owox.com/mcp';
    renderState();

    const shown = mocks.trackEvent.mock.calls.filter(([p]) => p.event === 'mcp_promo_shown');
    expect(shown).toHaveLength(1);
    expect(shown[0][0]).toMatchObject({ label: 'empty_project', context: 'setup' });
    fireEvent.click(screen.getByRole('link', { name: 'Open in Claude' }));
    fireEvent.click(screen.getByRole('link', { name: 'Open in ChatGPT' }));
    const clicked = mocks.trackEvent.mock.calls.filter(([p]) => p.event === 'mcp_promo_clicked');
    expect(clicked.map(([p]) => [p.label, p.value])).toEqual([
      ['empty_project', 'claude'],
      ['empty_project', 'chatgpt'],
    ]);
  });

  it('shows no block and sends no event to a viewer', () => {
    mocks.mcpServerUrl = 'https://mcp.owox.com/mcp';
    mocks.canEdit = false;
    renderState();

    expect(headings()).toEqual(leftHeadings);
    expect(mocks.trackEvent).not.toHaveBeenCalled();
  });

  it('shows the illustration only when the Set it up with AI block is absent', () => {
    mocks.mcpServerUrl = 'https://mcp.owox.com/mcp';
    const { container, unmount } = renderState();

    expect(screen.getByRole('heading', { name: 'Set it up with AI' })).toBeInTheDocument();
    expect(rings(container)).toBeNull();
    unmount();

    mocks.canEdit = false;
    const viewer = renderState();

    expect(screen.queryByRole('heading', { name: 'Set it up with AI' })).toBeNull();
    expectDecorativeIllustration(viewer.container);
  });

  it('looks as before without an MCP server url', () => {
    const { container } = renderState();

    expect(headings()).toEqual(leftHeadings);
    expect(mocks.trackEvent).not.toHaveBeenCalled();
    expectDecorativeIllustration(container);
  });
});
