import { describe, expect, it } from 'vitest';
import { DataStorageType } from '../../data-storage/shared/model/types/data-storage-type.enum';
import {
  emptyStatePreset,
  entryLinkHint,
  HINT_SOURCES,
  owoxComCookies,
  readSetupHint,
  sameConnector,
} from './setup-hint';

describe('owoxComCookies', () => {
  it("reads the site's keys in the setup's terms", () => {
    expect(
      owoxComCookies(
        '_ga=1; app_source=tik-tok-ads; app_storage=aws-athena; app_destination=data-studio'
      )
    ).toEqual({
      connector: 'tik-tok-ads',
      storage: DataStorageType.AWS_ATHENA,
      destinations: ['looker-studio'],
    });
    expect(owoxComCookies('app_storage=owox-storage; app_destination=microsoft-teams')).toEqual({
      storage: 'OWOX',
      destinations: ['ms-teams'],
    });
  });

  it('drops keys the setup has no choice for', () => {
    expect(
      owoxComCookies('app_storage=legacy-google-bigquery; app_destination=grok; source=google')
    ).toEqual({});
    expect(owoxComCookies('app_storage=%E0%A4%A')).toEqual({});
  });
});

it('reads the pick on the empty Data Marts page as the kind of source and its connector', () => {
  expect(emptyStatePreset('?new&preset=facebook')).toEqual({
    source: 'connector',
    connector: 'FacebookMarketing',
  });
  expect(emptyStatePreset('?preset=connector')).toEqual({ source: 'connector' });
  expect(emptyStatePreset('?preset=sql')).toEqual({ source: 'sql' });
  expect(emptyStatePreset('?preset=table')).toEqual({ source: 'table' });
  expect(emptyStatePreset('?preset=blank')).toEqual({});
  expect(emptyStatePreset('?preset=shopify')).toEqual({});
  expect(emptyStatePreset('')).toEqual({});
});

it('reads a connector card only on the page the link names', () => {
  const link = '?new&connector=Shopify&from=connectors_page';
  expect(entryLinkHint(link, 'connectors_page')).toEqual({
    source: 'connector',
    connector: 'Shopify',
  });
  expect(entryLinkHint(link, 'empty_state')).toEqual({});
  expect(entryLinkHint('?new&from=connectors_page', 'connectors_page')).toEqual({});
});

describe('HINT_SOURCES', () => {
  const read = (search: string) => {
    window.history.replaceState(null, '', `/quick-setup${search}`);
    try {
      return readSetupHint(HINT_SOURCES);
    } finally {
      window.history.replaceState(null, '', '/');
    }
  };

  it('names the page a connector card was picked on', () => {
    expect(read('?new&connector=Shopify&from=connectors_page')).toEqual({
      source: 'connector',
      connector: 'Shopify',
      from: ['connectors_page'],
    });
    expect(read('?new&connector=Shopify&from=empty_state')).toEqual({
      source: 'connector',
      connector: 'Shopify',
      from: ['empty_state'],
    });
    expect(read('?new&preset=sql')).toEqual({ source: 'sql', from: ['empty_state'] });
  });
});

describe('readSetupHint', () => {
  it('takes each part from the first signal that has it and names the signals used', () => {
    expect(
      readSetupHint([
        { name: 'link', read: () => ({ connector: 'GoogleAds' }) },
        {
          name: 'broken',
          read: () => {
            throw new Error('blocked');
          },
        },
        { name: 'site', read: () => ({ connector: 'tik-tok-ads', destinations: ['email'] }) },
        { name: 'unused', read: () => ({ connector: 'shopify' }) },
      ])
    ).toEqual({ connector: 'GoogleAds', destinations: ['email'], from: ['link', 'site'] });
    expect(readSetupHint([{ name: 'site', read: () => ({}) }])).toEqual({});
  });
});

it('matches a connector by name whatever its case and separators', () => {
  expect(sameConnector('TikTokAds', 'tik-tok-ads')).toBe(true);
  expect(sameConnector('GitHub', 'git-hub')).toBe(true);
  expect(sameConnector('LinkedInAds', 'linked-in-pages')).toBe(false);
});
