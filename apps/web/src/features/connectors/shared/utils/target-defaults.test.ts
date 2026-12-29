import { describe, expect, it } from 'vitest';
import { DataStorageType } from '../../../data-storage/shared/model/types/data-storage-type.enum';
import {
  buildTargetFqn,
  getDefaultTarget,
  getDestinationName,
  parseTargetFqn,
  validateTarget,
} from './target-defaults';

const facebook = {
  connectorDisplayName: 'Facebook Ads',
  destinationName: 'facebook_ads_ad_account',
};

describe('getDefaultTarget', () => {
  it.each([
    [
      DataStorageType.GOOGLE_BIGQUERY,
      {
        datasetName: 'facebook_ads_owox',
        tableName: 'facebook_ads_ad_account',
        fullyQualifiedName: 'facebook_ads_owox.facebook_ads_ad_account',
      },
    ],
    [
      DataStorageType.AWS_ATHENA,
      {
        datasetName: 'facebook_ads_owox',
        tableName: 'facebook_ads_ad_account',
        fullyQualifiedName: 'facebook_ads_owox.facebook_ads_ad_account',
      },
    ],
    [
      DataStorageType.DUCKDB,
      {
        datasetName: 'facebook_ads_owox',
        tableName: 'facebook_ads_ad_account',
        fullyQualifiedName: 'facebook_ads_owox.facebook_ads_ad_account',
      },
    ],
    [
      DataStorageType.SNOWFLAKE,
      {
        datasetName: 'facebook_ads_owox',
        schemaName: 'PUBLIC',
        tableName: 'facebook_ads_ad_account',
        fullyQualifiedName: 'facebook_ads_owox."PUBLIC"."facebook_ads_ad_account"',
      },
    ],
    [
      DataStorageType.DATABRICKS,
      {
        datasetName: 'facebook_ads_owox',
        catalogName: 'main',
        schemaName: 'facebook_ads_owox',
        tableName: 'facebook_ads_ad_account',
        fullyQualifiedName: 'main.facebook_ads_owox.facebook_ads_ad_account',
      },
    ],
    [
      DataStorageType.AWS_REDSHIFT,
      {
        datasetName: 'facebook_ads_owox',
        schemaName: 'facebook_ads_owox',
        tableName: 'facebook_ads_ad_account',
        fullyQualifiedName: '"facebook_ads_owox"."facebook_ads_ad_account"',
      },
    ],
  ])('suggests the %s target of Facebook Ads', (storageType, expected) => {
    expect(getDefaultTarget({ ...facebook, storageType })).toEqual(expected);
  });

  it('writes into the fixed dataset of an OWOX Storage', () => {
    expect(
      getDefaultTarget({
        ...facebook,
        storageType: DataStorageType.GOOGLE_BIGQUERY,
        fixedDatasetName: 'owox_ds',
      })
    ).toEqual({
      datasetName: 'owox_ds',
      tableName: 'facebook_ads_ad_account',
      fullyQualifiedName: 'owox_ds.facebook_ads_ad_account',
    });
  });

  it('replaces characters an identifier cannot hold', () => {
    expect(
      getDefaultTarget({
        connectorDisplayName: 'Bank-of Canada',
        destinationName: 'FX rates-daily',
        storageType: DataStorageType.GOOGLE_BIGQUERY,
      }).fullyQualifiedName
    ).toBe('bank_of_canada_owox.FX_rates_daily');
  });
});

describe('buildTargetFqn', () => {
  it('rebuilds the name with a suffixed table', () => {
    expect(
      buildTargetFqn(
        { datasetName: 'DB', schemaName: 'SCHEMA', tableName: 'table_2' },
        DataStorageType.SNOWFLAKE
      )
    ).toBe('DB."SCHEMA"."table_2"');
    expect(
      buildTargetFqn({ schemaName: 'SCHEMA', tableName: 'table_2' }, DataStorageType.AWS_REDSHIFT)
    ).toBe('"SCHEMA"."table_2"');
  });

  it('keeps an already quoted identifier as is', () => {
    expect(
      buildTargetFqn({ schemaName: '"S"', tableName: '"t"' }, DataStorageType.AWS_REDSHIFT)
    ).toBe('"S"."t"');
  });

  it.each([
    [DataStorageType.SNOWFLAKE, { schemaName: 'S', tableName: 't' }],
    [DataStorageType.AWS_REDSHIFT, { datasetName: 'd', tableName: 't' }],
    [DataStorageType.DATABRICKS, { schemaName: 'S', tableName: 't' }],
    [DataStorageType.GOOGLE_BIGQUERY, { tableName: 't' }],
  ])('gives an empty name when a %s part is missing', (storageType, parts) => {
    expect(buildTargetFqn(parts, storageType)).toBe('');
  });
});

describe('validateTarget', () => {
  it('accepts a valid target', () => {
    expect(
      validateTarget({ datasetName: 'ds', tableName: 't_1' }, DataStorageType.GOOGLE_BIGQUERY)
    ).toEqual({});
  });

  it('requires the dataset and table', () => {
    expect(validateTarget({ datasetName: ' ', tableName: '' }, DataStorageType.AWS_ATHENA)).toEqual(
      { datasetName: 'This field is required', tableName: 'This field is required' }
    );
  });

  it('rejects an identifier that does not start with a letter', () => {
    expect(
      validateTarget({ datasetName: '1ds', tableName: 'a-b' }, DataStorageType.GOOGLE_BIGQUERY)
    ).toEqual({
      datasetName: 'Use letters, numbers, and underscores; start with a letter',
      tableName: 'Use letters, numbers, and underscores; start with a letter',
    });
  });

  it('allows quoted Snowflake schema and table but not an empty quoted one', () => {
    expect(
      validateTarget(
        { datasetName: 'DB', schemaName: '"my schema"', tableName: '""' },
        DataStorageType.SNOWFLAKE
      )
    ).toEqual({ tableName: 'Quoted identifier cannot be empty' });
  });

  it('checks only the schema and table of Redshift', () => {
    expect(
      validateTarget(
        { datasetName: '', schemaName: '"S"', tableName: '1t' },
        DataStorageType.AWS_REDSHIFT
      )
    ).toEqual({ tableName: 'Use letters, numbers, and underscores; start with a letter' });
  });

  it('requires the schema of Redshift', () => {
    expect(
      validateTarget(
        { datasetName: '', schemaName: '', tableName: 't' },
        DataStorageType.AWS_REDSHIFT
      )
    ).toEqual({ schemaName: 'This field is required' });
  });

  it('checks the catalog of Databricks and allows no quoted schema', () => {
    expect(
      validateTarget(
        { datasetName: '', catalogName: '', schemaName: '"S"', tableName: 't' },
        DataStorageType.DATABRICKS
      )
    ).toEqual({
      catalogName: 'This field is required',
      schemaName: 'Use letters, numbers, and underscores; start with a letter',
    });
  });
});

describe('getDestinationName', () => {
  it("takes the node's destination name, else the node name", () => {
    const fields = [
      { name: 'ad_insights', destinationName: 'tiktok_ads_ad_insights' },
      { name: 'raw' },
    ];
    expect(getDestinationName(fields, 'ad_insights')).toBe('tiktok_ads_ad_insights');
    expect(getDestinationName(fields, 'raw')).toBe('raw');
    expect(getDestinationName(null, 'raw')).toBe('raw');
  });
});

describe('parseTargetFqn', () => {
  const empty = { datasetName: '', catalogName: '', schemaName: '' };
  it.each([
    [DataStorageType.GOOGLE_BIGQUERY, 'mkt.fb', { ...empty, datasetName: 'mkt', tableName: 'fb' }],
    [
      DataStorageType.SNOWFLAKE,
      'DB."My Schema"."FB"',
      { ...empty, datasetName: 'DB', schemaName: 'My Schema', tableName: 'FB' },
    ],
    [
      DataStorageType.DATABRICKS,
      'prod.mkt.fb',
      { ...empty, catalogName: 'prod', schemaName: 'mkt', tableName: 'fb' },
    ],
    [
      DataStorageType.AWS_REDSHIFT,
      'db."mkt"."fb"',
      { ...empty, schemaName: 'mkt', tableName: 'fb' },
    ],
    [DataStorageType.GOOGLE_BIGQUERY, 'fb', null],
  ])('%s %s', (storageType, fqn, expected) => {
    expect(parseTargetFqn(fqn, storageType)).toEqual(expected);
  });
});
