import { expect, it } from 'vitest';
import { connectorSetupPath } from './entry-link';

it('opens the quick setup with the connector and the page it was picked on', () => {
  expect(connectorSetupPath('TikTokAds', 'empty_state', true)).toBe(
    '/quick-setup?new&connector=TikTokAds&from=empty_state'
  );
  expect(connectorSetupPath('My API & co', 'connectors_page', true)).toBe(
    '/quick-setup?new&connector=My%20API%20%26%20co&from=connectors_page'
  );
});

it('creates a Data Mart with the connector by hand while the quick setup is off', () => {
  expect(connectorSetupPath('TikTokAds', 'connectors_page', false)).toBe(
    '/data-marts/create?connectorName=TikTokAds'
  );
});
