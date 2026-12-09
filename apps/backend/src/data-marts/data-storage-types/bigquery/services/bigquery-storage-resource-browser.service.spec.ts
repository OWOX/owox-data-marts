import { BadRequestException } from '@nestjs/common';
import { OAuth2Client } from 'google-auth-library';
import type { DataStorage } from '../../../entities/data-storage.entity';
import { DataStorageType } from '../../enums/data-storage-type.enum';
import { StorageResourceBrowserFacade } from '../../facades/storage-resource-browser.facade';
import type { DataStorageCredentials } from '../../data-storage-credentials.type';
import { BigQueryStorageResourceBrowser } from './bigquery-storage-resource-browser.service';

// The real providers module pulls the whole Nest graph; the facade needs only its token.
jest.mock('../../data-storage-providers', () => ({
  STORAGE_RESOURCE_BROWSER_RESOLVER: 'STORAGE_RESOURCE_BROWSER_RESOLVER',
}));
const mockProjectsList = jest.fn();
const mockGetDatasets = jest.fn();
jest.mock('googleapis', () => ({
  google: { bigquery: () => ({ projects: { list: mockProjectsList } }) },
}));
jest.mock('@google-cloud/bigquery', () => ({
  BigQuery: jest.fn().mockImplementation(() => ({
    projectId: '{{projectId}}',
    getDatasets: mockGetDatasets,
  })),
}));

const oauthCredentials = {
  type: 'bigquery_oauth',
  oauth2Client: new OAuth2Client(),
  oauthClientId: 'client-id',
} as unknown as DataStorageCredentials;

const serviceAccountCredentials = {
  type: 'service_account',
  project_id: 'key-project',
  private_key_id: 'key-id',
  private_key: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n',
  client_email: 'bot@example.com',
  client_id: 'client-id',
  client_x509_cert_url: 'https://example.com/cert',
} as unknown as DataStorageCredentials;

const datasets = (...locations: (string | undefined)[]) => [
  locations.map((location, i) => ({ id: `d${String(i)}`, metadata: { location } })),
];

describe('BigQueryStorageResourceBrowser (given credentials)', () => {
  const resolve = jest.fn().mockRejectedValue(new Error('saved Credential must not be resolved'));
  const browser = new BigQueryStorageResourceBrowser({ resolve } as never);
  const emptyStorage = {
    type: DataStorageType.GOOGLE_BIGQUERY,
    config: null,
  } as unknown as DataStorage;

  beforeEach(() => {
    jest.clearAllMocks();
    resolve.mockRejectedValue(new Error('saved Credential must not be resolved'));
  });

  it('lists projects with the given credentials and an empty config', async () => {
    mockProjectsList.mockResolvedValue({
      data: { projects: [{ id: 'p1', friendlyName: 'Project One' }] },
    });

    expect(await browser.listNamespaces(emptyStorage, oauthCredentials)).toEqual([
      { id: 'p1', label: 'Project One' },
    ]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('returns the key project with its source when a Service Account lists no projects', async () => {
    mockProjectsList.mockResolvedValue({ data: { projects: [] } });

    expect(await browser.listNamespaces(emptyStorage, serviceAccountCredentials)).toEqual([
      { id: 'key-project', source: 'service_account_key' },
    ]);
  });

  it('returns the key project when Google fails for a Service Account', async () => {
    mockProjectsList.mockRejectedValue({ code: 403 });

    expect(await browser.listNamespaces(emptyStorage, serviceAccountCredentials)).toEqual([
      { id: 'key-project', source: 'service_account_key' },
    ]);
  });

  it('throws the Google error for OAuth credentials with no saved project', async () => {
    const error = { code: 401 };
    mockProjectsList.mockRejectedValue(error);

    await expect(browser.listNamespaces(emptyStorage, oauthCredentials)).rejects.toBe(error);
  });

  it('keeps the projects already listed when a later page fails for OAuth credentials', async () => {
    mockProjectsList
      .mockResolvedValueOnce({
        data: { projects: [{ id: 'p1', friendlyName: 'Project One' }], nextPageToken: 'next' },
      })
      .mockRejectedValueOnce({ code: 503 });

    expect(await browser.listNamespaces(emptyStorage, oauthCredentials)).toEqual([
      { id: 'p1', label: 'Project One' },
    ]);
  });

  it('falls back to the saved project when no Credential is passed', async () => {
    resolve.mockResolvedValue(serviceAccountCredentials);
    mockProjectsList.mockResolvedValue({ data: { projects: [] } });
    const storage = {
      ...emptyStorage,
      config: { projectId: 'saved-project', location: 'US' },
    } as unknown as DataStorage;

    expect(await browser.listNamespaces(storage)).toEqual([{ id: 'saved-project' }]);
  });

  it('ignores the saved project when a selected Service Account Credential lists no projects', async () => {
    mockProjectsList.mockResolvedValue({ data: { projects: [] } });
    const storage = {
      ...emptyStorage,
      config: { projectId: 'saved-project', location: 'US' },
    } as unknown as DataStorage;

    expect(await browser.listNamespaces(storage, serviceAccountCredentials)).toEqual([
      { id: 'key-project', source: 'service_account_key' },
    ]);
  });

  it('throws the Google error for a selected OAuth Credential even with a saved project', async () => {
    const error = { code: 401 };
    mockProjectsList.mockRejectedValue(error);
    const storage = {
      ...emptyStorage,
      config: { projectId: 'saved-project', location: 'US' },
    } as unknown as DataStorage;

    await expect(browser.listNamespaces(storage, oauthCredentials)).rejects.toBe(error);
  });

  it('returns no projects for OAuth credentials when Google lists none', async () => {
    mockProjectsList.mockResolvedValue({ data: { projects: [] } });

    expect(await browser.listNamespaces(emptyStorage, oauthCredentials)).toEqual([]);
  });

  it('never returns the client placeholder project id', async () => {
    mockProjectsList.mockResolvedValue({ data: { projects: [] } });

    const result = await browser.listNamespaces(emptyStorage, oauthCredentials);

    expect(JSON.stringify(result)).not.toContain('{{projectId}}');
  });

  describe('listLocations', () => {
    it('suggests the location of 19 of 20 datasets', async () => {
      mockGetDatasets.mockResolvedValue(datasets(...Array(19).fill('EU'), 'US'));

      expect(await browser.listLocations(emptyStorage, 'p1', oauthCredentials)).toEqual({
        locations: [
          { location: 'EU', datasetCount: 19 },
          { location: 'US', datasetCount: 1 },
        ],
        suggestedLocation: 'EU',
      });
    });

    it('does not suggest a location for 18 of 20 datasets', async () => {
      mockGetDatasets.mockResolvedValue(datasets(...Array(18).fill('EU'), 'US', 'US'));

      const summary = await browser.listLocations(emptyStorage, 'p1', oauthCredentials);

      expect(summary.suggestedLocation).toBeUndefined();
    });

    it('skips datasets without a location', async () => {
      mockGetDatasets.mockResolvedValue(datasets('EU', 'EU', 'EU', undefined, undefined));

      expect(await browser.listLocations(emptyStorage, 'p1', oauthCredentials)).toEqual({
        locations: [{ location: 'EU', datasetCount: 3 }],
        suggestedLocation: 'EU',
      });
    });

    it('reads every page of datasets and counts them all', async () => {
      const page = (location: string, n: number, nextPageToken?: string) => [
        Array.from({ length: n }, (_, i) => ({
          id: `${location}${String(i)}`,
          metadata: { location },
        })),
        nextPageToken ? { pageToken: nextPageToken } : null,
      ];
      mockGetDatasets
        .mockResolvedValueOnce(page('EU', 10, 'next'))
        .mockResolvedValueOnce(page('US', 10));

      expect(await browser.listLocations(emptyStorage, 'p1', oauthCredentials)).toEqual({
        locations: [
          { location: 'EU', datasetCount: 10 },
          { location: 'US', datasetCount: 10 },
        ],
      });
      expect(mockGetDatasets).toHaveBeenCalledTimes(2);
      expect(mockGetDatasets).toHaveBeenLastCalledWith(
        expect.objectContaining({ autoPaginate: false, pageToken: 'next' })
      );
    });

    it('gives no suggestion when short pages pass the cap on the last page', async () => {
      const page = (from: number, n: number, token?: string) => [
        Array.from({ length: n }, (_, i) => ({
          id: `d${String(from + i)}`,
          metadata: { location: 'EU' },
        })),
        token ? { pageToken: token } : null,
      ];
      mockGetDatasets
        .mockResolvedValueOnce(page(0, 1990, 'next'))
        .mockResolvedValueOnce(page(1990, 20));

      const summary = await browser.listLocations(emptyStorage, 'p1', oauthCredentials);

      expect(summary).toEqual({ locations: [{ location: 'EU', datasetCount: 2000 }] });
    });

    it('gives no suggestion when the listing stops at the cap', async () => {
      mockGetDatasets.mockResolvedValue([
        Array.from({ length: 2000 }, (_, i) => ({
          id: `d${String(i)}`,
          metadata: { location: 'EU' },
        })),
        { pageToken: 'more' },
      ]);

      const summary = await browser.listLocations(emptyStorage, 'p1', oauthCredentials);

      expect(summary).toEqual({ locations: [{ location: 'EU', datasetCount: 2000 }] });
      expect(mockGetDatasets).toHaveBeenCalledTimes(1);
    });

    it('returns no suggestion for a project without datasets', async () => {
      mockGetDatasets.mockResolvedValue([[]]);

      expect(await browser.listLocations(emptyStorage, 'p1', oauthCredentials)).toEqual({
        locations: [],
      });
    });
  });
});

describe('StorageResourceBrowserFacade.listLocations', () => {
  it('refuses location suggestion for a provider without it', async () => {
    const provider = { type: DataStorageType.GOOGLE_BIGQUERY, listNamespaces: jest.fn() };
    const facade = new StorageResourceBrowserFacade({
      tryResolve: () => Promise.resolve(provider),
    } as never);
    const storage = { type: DataStorageType.GOOGLE_BIGQUERY } as DataStorage;

    await expect(facade.listLocations(storage, 'p1')).rejects.toThrow(
      new BadRequestException(
        `Location suggestion is not supported for storage type: ${DataStorageType.GOOGLE_BIGQUERY}`
      )
    );
  });
});
