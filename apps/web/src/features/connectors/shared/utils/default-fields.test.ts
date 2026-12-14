import { describe, expect, it } from 'vitest';
import { getDefaultFields } from './default-fields';

const adInsights = {
  name: 'ad_insights',
  uniqueKeys: ['advertiser_id', 'stat_time_day'],
  uniqueKeysByDataLevel: { AUCTION_AD: ['advertiser_id', 'ad_id', 'stat_time_day'] },
  defaultFields: ['stat_time_day', 'spend', 'gone'],
  fields: ['advertiser_id', 'ad_id', 'stat_time_day', 'spend', 'clicks'].map(name => ({ name })),
};

describe('getDefaultFields', () => {
  it('gives the unique keys and then the default fields of the node', () => {
    expect(getDefaultFields([adInsights], 'ad_insights')).toEqual([
      'advertiser_id',
      'stat_time_day',
      'spend',
    ]);
  });

  it('gives the unique keys of a non-default data level', () => {
    expect(getDefaultFields([adInsights], 'ad_insights', 'AUCTION_AD')).toEqual([
      'advertiser_id',
      'ad_id',
      'stat_time_day',
      'spend',
    ]);
  });

  it('falls back to the unique keys of the node for a level without its own', () => {
    expect(getDefaultFields([adInsights], 'ad_insights', 'AUCTION_CAMPAIGN')).toEqual([
      'advertiser_id',
      'stat_time_day',
      'spend',
    ]);
  });

  it('gives nothing for an unknown node', () => {
    expect(getDefaultFields([adInsights], 'other')).toEqual([]);
  });
});
