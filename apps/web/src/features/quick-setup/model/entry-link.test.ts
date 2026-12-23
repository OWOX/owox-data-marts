import { expect, it } from 'vitest';
import { connectorSetupPath } from './entry-link';

it('opens the quick setup with the connector and the page it was picked on', () => {
  expect(
    connectorSetupPath({ name: 'TikTokAds', displayName: 'TikTok Ads' }, 'empty_state', true)
  ).toBe('/quick-setup?new&connector=TikTokAds&from=empty_state');
  expect(
    connectorSetupPath({ name: 'My API & co', displayName: 'My API' }, 'connectors_page', true)
  ).toBe('/quick-setup?new&connector=My%20API%20%26%20co&from=connectors_page');
});

it('creates a Data Mart with the connector by hand while the quick setup is off', () => {
  expect(
    connectorSetupPath({ name: 'TikTokAds', displayName: 'TikTok Ads' }, 'connectors_page', false)
  ).toBe('/data-marts/create?connectorName=TikTokAds&connectorTitle=TikTok%20Ads');
});
