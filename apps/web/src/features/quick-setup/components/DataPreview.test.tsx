import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { QuickSetupApi } from '../model/api';
import { DataPreview } from './DataPreview';

const api = {
  getDataMart: vi.fn(() => Promise.resolve({ schema: { fields: [{ name: 'date' }] } })),
  previewDataMart: vi.fn(() =>
    Promise.resolve({ columns: [{ name: 'date', type: 'DATE' }], rows: [['2026-12-16']] })
  ),
};
const fakeApi = api as unknown as QuickSetupApi;

describe('DataPreview', () => {
  it('holds the place while the preview loads, then shows rows without column filters', async () => {
    render(<DataPreview api={fakeApi} dataMartId='dm1' tick={1} runKey='r1' loading />);

    expect(screen.getByText('Loading the preview…')).toBeInTheDocument();
    expect(await screen.findByText('2026-12-16')).toBeInTheDocument();
    expect(screen.queryByText('Loading the preview…')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Filter date' })).not.toBeInTheDocument();
  });

  it('shows a note instead of loading forever when the Data Mart cannot be read', async () => {
    api.getDataMart.mockRejectedValueOnce(new Error('Network error'));
    render(<DataPreview api={fakeApi} dataMartId='dm1' tick={1} runKey='r1' loading />);

    expect(await screen.findByText('Network error')).toBeInTheDocument();
    expect(screen.queryByText('Loading the preview…')).not.toBeInTheDocument();
  });

  it('drops that note once the Data Mart is read again, while its schema is still to come', async () => {
    api.getDataMart
      .mockRejectedValueOnce(new Error('Network error'))
      .mockResolvedValueOnce({ schema: { fields: [] } });
    const { rerender } = render(
      <DataPreview api={fakeApi} dataMartId='dm1' tick={1} runKey='r1' loading />
    );
    expect(await screen.findByText('Network error')).toBeInTheDocument();

    rerender(<DataPreview api={fakeApi} dataMartId='dm1' tick={2} runKey='r1' loading />);

    expect(await screen.findByText('Loading the preview…')).toBeInTheDocument();
    expect(screen.queryByText('Network error')).not.toBeInTheDocument();
  });

  it('says no data was loaded once the load ends with no schema', async () => {
    api.getDataMart.mockResolvedValueOnce({ schema: { fields: [] } });
    const { rerender } = render(
      <DataPreview api={fakeApi} dataMartId='dm1' tick={1} runKey='r1' loading />
    );
    expect(screen.getByText('Loading the preview…')).toBeInTheDocument();

    rerender(<DataPreview api={fakeApi} dataMartId='dm1' tick={1} runKey='r1' />);

    expect(await screen.findByText('No data loaded yet.')).toBeInTheDocument();
    expect(screen.queryByText('Loading the preview…')).not.toBeInTheDocument();
  });
});
