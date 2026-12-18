import { describe, expect, it } from 'vitest';
import { setupIntent } from './pipeline';

describe('setupIntent', () => {
  it('names the connector, the storage and the destinations', () => {
    expect(
      setupIntent(
        {
          sourceKind: 'connector',
          connectorName: 'FacebookMarketing',
          destinationKinds: ['email', 'google-sheets'],
        },
        { connector: { displayName: 'Facebook Ads' }, storageId: 's1' }
      )
    ).toBe(
      'I have started quick setup: I want to load Facebook Ads data into Storage s1 and use it in Google Sheets, Email.'
    );
  });

  it('points at a custom connector and a storage by id, never by the names the user gave them', () => {
    expect(
      setupIntent(
        { sourceKind: 'connector', connectorName: 'my-crm', destinationKinds: [] },
        { connector: { displayName: 'My CRM', isCustom: true, id: 'cc1' }, storageId: 's1' }
      )
    ).toBe('I have started quick setup: I want to load custom connector cc1 data into Storage s1.');
  });

  it('describes a query of stored data before a storage is picked, without destinations', () => {
    expect(setupIntent({ sourceKind: 'sql', destinationKinds: [] }, {})).toBe(
      'I have started quick setup: I want to query an SQL query.'
    );
  });

  it('names a new OWOX Storage by its region', () => {
    expect(
      setupIntent({ sourceKind: 'table', owoxRegion: 'EU', destinationKinds: ['claude'] }, {})
    ).toBe(
      'I have started quick setup: I want to query a table in a new OWOX Storage in EU and use it in Claude.'
    );
  });
});
