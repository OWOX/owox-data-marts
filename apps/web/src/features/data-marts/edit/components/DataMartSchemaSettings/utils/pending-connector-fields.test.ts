import { describe, expect, it } from 'vitest';
import { DataMartDefinitionType } from '../../../../shared';
import type { DataMartDefinitionConfig } from '../../../model/types/data-mart-definition-config';
import { getPendingConnectorFields } from './pending-connector-fields';

function connectorDataMart(fields: string[]) {
  return {
    definitionType: DataMartDefinitionType.CONNECTOR,
    definition: {
      connector: {
        source: { name: 'TikTokAds', configuration: [], node: 'ad_insights', fields },
        storage: { fullyQualifiedName: 'dataset.table' },
      },
    } satisfies DataMartDefinitionConfig,
  };
}

describe('getPendingConnectorFields', () => {
  it('returns the connector fields that the schema does not list', () => {
    const dataMart = connectorDataMart(['ad_id', 'clicks', 'spend']);

    expect(getPendingConnectorFields(dataMart, ['ad_id'])).toEqual(['clicks', 'spend']);
  });

  it('compares names without case, as Athena and Redshift keep columns in lower case', () => {
    const dataMart = connectorDataMart(['adId', 'Clicks']);

    expect(getPendingConnectorFields(dataMart, ['adid', 'CLICKS'])).toEqual([]);
  });

  it('returns no fields for a Data Mart that is not a connector Data Mart', () => {
    const dataMart = {
      definitionType: DataMartDefinitionType.SQL,
      definition: { sqlQuery: 'SELECT 1' },
    };

    expect(getPendingConnectorFields(dataMart, [])).toEqual([]);
  });

  it('returns no fields before the Data Mart loads', () => {
    expect(getPendingConnectorFields(null, [])).toEqual([]);
  });
});
