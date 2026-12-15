import { describe, expect, it } from 'vitest';
import type {
  ConnectorConfig,
  ConnectorDefinitionConfig,
} from '../../../data-marts/edit/model/types/connector-definition-config';
import {
  mergeConnectorConfiguration,
  mergeFullConnectorDefinition,
} from './merge-connector-configuration';

const tiktokFields = [
  {
    name: 'ad_insights',
    uniqueKeys: ['advertiser_id', 'stat_time_day'],
    uniqueKeysByDataLevel: { AUCTION_AD: ['advertiser_id', 'ad_id', 'stat_time_day'] },
  },
  {
    name: 'campaigns',
    uniqueKeys: ['campaign_id'],
    uniqueKeysByDataLevel: { AUCTION_AD: ['campaign_id', 'ad_id'] },
  },
];

const definition = (
  source: Partial<ConnectorDefinitionConfig['connector']['source']> = {},
  fullyQualifiedName = 'tiktok_ads_owox.ad_insights'
): ConnectorDefinitionConfig => ({
  connector: {
    source: {
      name: 'TikTokAds',
      configuration: [{ AdvertiserIDs: '1' }, { AdvertiserIDs: '2' }],
      node: 'ad_insights',
      fields: ['advertiser_id', 'stat_time_day', 'spend'],
      ...source,
    },
    storage: { fullyQualifiedName },
  },
});

const connector = (
  source: Partial<ConnectorConfig['source']> = {},
  fullyQualifiedName = 'tiktok_ads_owox.ad_insights'
): ConnectorConfig => definition(source, fullyQualifiedName).connector;

describe('mergeConnectorConfiguration', () => {
  it('replaces the edited configuration and unions the fields', () => {
    const merged = mergeConnectorConfiguration(
      definition(),
      1,
      connector({
        configuration: [{ AdvertiserIDs: '3' }],
        node: 'ignored',
        fields: ['spend', 'ad_id'],
        version: 4,
      })
    );

    expect(merged).toEqual(
      definition({
        configuration: [{ AdvertiserIDs: '1' }, { AdvertiserIDs: '3' }],
        fields: ['advertiser_id', 'stat_time_day', 'spend', 'ad_id'],
        version: 4,
      })
    );
  });

  it('follows the active version when the edit carries none', () => {
    const merged = mergeConnectorConfiguration(definition({ version: 2 }), 0, connector());

    expect(merged.connector.source.version).toBeUndefined();
  });

  it('replaces the whole configuration and the fields of Google Sheets', () => {
    const merged = mergeConnectorConfiguration(
      definition({ name: 'GoogleSheets', node: 'sheet', fields: ['A', 'B'] }),
      1,
      connector({ name: 'GoogleSheets', configuration: [{ SheetName: 'Fact' }], fields: ['A'] })
    );

    expect(merged.connector.source.configuration).toEqual([{ SheetName: 'Fact' }]);
    expect(merged.connector.source.fields).toEqual(['A']);
  });
});

describe('mergeFullConnectorDefinition', () => {
  it('takes the connector as is without a saved definition', () => {
    const next = connector({ configuration: [{ AdvertiserIDs: '9' }] });

    expect(mergeFullConnectorDefinition(undefined, next, tiktokFields)).toEqual({
      connector: next,
    });
  });

  it('takes a new node and target and keeps the other configurations', () => {
    const merged = mergeFullConnectorDefinition(
      definition(),
      connector(
        { configuration: [{ AdvertiserIDs: '5' }], node: 'campaigns', fields: ['campaign_id'] },
        'tiktok_ads_owox.campaigns'
      ),
      tiktokFields
    );

    expect(merged).toEqual(
      definition(
        {
          configuration: [{ AdvertiserIDs: '5' }, { AdvertiserIDs: '2' }],
          node: 'campaigns',
          fields: ['campaign_id'],
        },
        'tiktok_ads_owox.campaigns'
      )
    );
  });

  it('drops a field the user unticked', () => {
    const merged = mergeFullConnectorDefinition(
      definition(),
      connector({ fields: ['advertiser_id', 'stat_time_day'] }),
      tiktokFields
    );

    expect(merged.connector.source.fields).toEqual(['advertiser_id', 'stat_time_day']);
  });

  it('carries the version of the connector', () => {
    const merged = mergeFullConnectorDefinition(
      definition({ version: 2 }),
      connector({ version: 3 }),
      tiktokFields
    );

    expect(merged.connector.source.version).toBe(3);
  });

  it('drops the other configurations when the connector changes', () => {
    const merged = mergeFullConnectorDefinition(
      definition(),
      connector({ name: 'FacebookMarketing', configuration: [{ AccountIDs: '1' }] }),
      tiktokFields
    );

    expect(merged.connector.source.configuration).toEqual([{ AccountIDs: '1' }]);
  });

  it('keeps no other configuration of Google Sheets', () => {
    const merged = mergeFullConnectorDefinition(
      definition({ name: 'GoogleSheets' }),
      connector({ name: 'GoogleSheets', configuration: [{ SheetName: 'Fact' }] }),
      tiktokFields
    );

    expect(merged.connector.source.configuration).toEqual([{ SheetName: 'Fact' }]);
  });

  it('keeps the unique keys of a kept configuration at another data level', () => {
    const merged = mergeFullConnectorDefinition(
      definition({
        configuration: [{ AdvertiserIDs: '1' }, { AdvertiserIDs: '2', DataLevel: 'AUCTION_AD' }],
      }),
      connector({ configuration: [{ AdvertiserIDs: '1' }] }),
      tiktokFields
    );

    expect(merged.connector.source.configuration).toEqual([
      { AdvertiserIDs: '1' },
      { AdvertiserIDs: '2', DataLevel: 'AUCTION_AD' },
    ]);
    expect(merged.connector.source.fields).toEqual([
      'advertiser_id',
      'stat_time_day',
      'spend',
      'ad_id',
    ]);
  });

  it('keeps the default-level unique keys of a kept configuration without a data level', () => {
    const spec = [{ name: 'DataLevel', default: 'AUCTION_AD' }];
    const merged = mergeFullConnectorDefinition(
      definition({
        configuration: [{ AdvertiserIDs: '1' }, { AdvertiserIDs: '2' }],
      }),
      connector({
        configuration: [{ AdvertiserIDs: '1', DataLevel: 'AUCTION_ADVERTISER' }],
        fields: ['advertiser_id', 'stat_time_day', 'spend'],
      }),
      tiktokFields,
      spec
    );

    expect(merged.connector.source.fields).toEqual([
      'advertiser_id',
      'stat_time_day',
      'spend',
      'ad_id',
    ]);
  });

  it('keeps the plain unique keys of the node when no data level resolves', () => {
    const merged = mergeFullConnectorDefinition(
      definition(),
      connector({ node: 'campaigns', fields: ['status'] }),
      tiktokFields
    );

    expect(merged.connector.source.fields).toEqual(['status', 'campaign_id']);
  });
});
