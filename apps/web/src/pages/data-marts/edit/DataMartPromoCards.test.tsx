// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  // Stable per status: a fresh object each render would re-trigger the page's sync effects.
  outlet: () => {
    const cached = mocks.cache[mocks.statusCode];
    if (cached) return cached;
    return (mocks.cache[mocks.statusCode] = {
      projectId: 'project-1',
      dataMart: {
        id: 'dm-1',
        status: { code: mocks.statusCode },
        createdAt: new Date('2026-01-01'),
        createdByUser: null,
        businessOwnerUsers: [],
        technicalOwnerUsers: [],
        contexts: [],
      },
    });
  },
  cache: {} as Record<string, unknown>,
  statusCode: 'DRAFT',
  trackEvent: vi.fn(),
}));

vi.mock('../../../utils/data-layer', () => ({ trackEvent: mocks.trackEvent }));
vi.mock('../../../features/idp', () => ({
  useAuth: () => ({ user: { mcpServerUrl: 'https://mcp.example.com' } }),
  useRole: () => ({ canEdit: true }),
}));
vi.mock('../../../features/idp/hooks/useRole', () => ({ useIsAdmin: () => false }));
vi.mock('react-router', async importOriginal => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useOutletContext: () => mocks.outlet(),
}));
vi.mock('../../../features/data-marts/edit/model', () => ({
  useDataMartContext: () => ({
    dataMart: { id: 'dm-1', status: { code: mocks.statusCode } },
    updateDataMartStorage: vi.fn(),
  }),
}));
vi.mock('../../../features/data-marts/edit', () => ({
  ConnectorManualRunButton: () => null,
  DataMartDataStorageView: () => null,
  DataMartDefinitionSettings: () => null,
  DataMartSchemaSettings: () => null,
  DataMartOverview: () => null,
}));
vi.mock(
  '../../../features/data-marts/edit/components/DataMartRelationships/DataMartRelationshipsContent',
  () => ({ DataMartRelationshipsContent: () => null })
);
vi.mock('../../../features/data-marts/data-quality', () => ({
  DataQualityFieldMarksProvider: ({ children }: { children: React.ReactNode }) => children,
  // Rendered so a chip back in the card header would show in the test below.
  DataQualityStatusChip: () => <button type='button'>Data Quality status</button>,
}));
vi.mock('../../../features/data-marts/edit/components/OwnersEditor', () => ({
  OwnersEditor: () => null,
}));
vi.mock('../../../features/data-marts/edit/components/DataMartMemberAccess', () => ({
  DataMartMemberAccessList: () => null,
  MemberAccessWarning: () => null,
  MemberAvatars: () => null,
  countMembersSharingWouldLetIn: () => 0,
  countMembersWhoCannotSee: () => 0,
  membersInContext: () => [],
  membersSharingOpensTo: () => [],
  useDataMartMemberAccess: () => ({ members: [], isLoading: false }),
}));
vi.mock('../../../features/contexts/components/ContextPicker/ContextPicker', () => ({
  ContextPicker: () => null,
}));
vi.mock('../../../features/contexts/components/AddContextSheet/AddContextSheet', () => ({
  AddContextSheet: () => null,
}));
vi.mock('../../../features/contexts/hooks/useInlineContextCreate', () => ({
  useInlineContextCreate: () => ({}),
}));

import { MemoryRouter, Route, Routes } from 'react-router';
import DataMartDataSetupContent from './DataMartDataSetupContent';
import DataMartOverviewContent from './DataMartOverviewContent';

const wrap = (ui: React.ReactElement) =>
  render(
    <MemoryRouter initialEntries={['/project-1']}>
      <Routes>
        <Route path='/:projectId' element={ui} />
      </Routes>
    </MemoryRouter>
  );
/** Opens the dialog of the row with this title and returns the hrefs of its links. */
const promptHrefs = (title: string) => {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(title) }));
  return allHrefs();
};
const allHrefs = () =>
  decodeURIComponent(
    screen
      .getAllByRole('link')
      .map(a => a.getAttribute('href') ?? '')
      .join(' ')
  );

const shown = () =>
  mocks.trackEvent.mock.calls.map(([p]) => p).filter(p => p.event === 'mcp_promo_shown');

describe('Data Mart promo cards', () => {
  beforeEach(() => {
    localStorage.clear();
    mocks.trackEvent.mockClear();
    mocks.statusCode = 'DRAFT';
  });

  it.each(['DRAFT', 'PUBLISHED'])(
    'shows no AI assistant row on the Data Setup tab of a %s Data Mart',
    statusCode => {
      mocks.statusCode = statusCode;
      wrap(<DataMartDataSetupContent />);

      expect(screen.getByTestId('datamartTabDataSetup')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /AI assistant/ })).not.toBeInTheDocument();
      expect(shown()).toEqual([]);
    }
  );

  it('shows the Overview card for a published Data Mart with its id', () => {
    mocks.statusCode = 'PUBLISHED';
    wrap(<DataMartOverviewContent />);

    expect(promptHrefs('Ask this Data Mart in your AI assistant')).toContain(
      'answer my questions with Data Mart dm-1 in project project-1'
    );
  });

  it('hides the Overview card for a draft', () => {
    wrap(<DataMartOverviewContent />);

    expect(screen.queryByText('Ask this Data Mart in your AI assistant')).not.toBeInTheDocument();
  });

  it('reports the placement of the Overview card for a published Data Mart', () => {
    mocks.statusCode = 'PUBLISHED';
    wrap(<DataMartOverviewContent />);
    expect(shown()).toEqual([
      expect.objectContaining({ label: 'overview_card', context: 'consumption' }),
    ]);
  });
});

describe('Data Setup Output Schema card', () => {
  it('keeps its header to the title, with no chip and no Preview data', () => {
    wrap(<DataMartDataSetupContent />);

    expect(screen.getByRole('button', { name: 'Output Schema' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Data Quality status' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview data' })).not.toBeInTheDocument();
  });
});
