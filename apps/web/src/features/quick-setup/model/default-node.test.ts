import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_NODE, defaultNode } from './default-node';

const SOURCES = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../../../packages/connectors/src/Sources'
);

function fieldsSchemaOf(connector: string): string {
  const reference = readdirSync(join(SOURCES, connector)).find(name => name.includes('Reference'));
  if (!reference) throw new Error(`${connector} has no API reference`);
  const dir = join(SOURCES, connector, reference);
  const file = readdirSync(dir).find(name => name.endsWith('FieldsSchema.js'));
  if (!file) throw new Error(`${connector} has no FieldsSchema`);
  return readFileSync(join(dir, file), 'utf8');
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

describe('defaultNode', () => {
  const nodes = (...names: string[]) => names.map(name => ({ name }));

  it('defaults Facebook to the insights by campaign', () => {
    expect(
      defaultNode(
        'FacebookMarketing',
        nodes('ad-account-user', 'ad-account', 'ad-account/insights-by-campaign')
      )
    ).toBe('ad-account/insights-by-campaign');
  });

  it('takes the first node of a connector absent from the table', () => {
    expect(defaultNode('Shopify', nodes('orders', 'products'))).toBe('orders');
  });

  it('takes the first node when the listed node is missing from the fields', () => {
    expect(defaultNode('TikTokAds', nodes('advertiser', 'campaigns'))).toBe('advertiser');
  });

  it('has no node without fields', () => {
    expect(defaultNode('TikTokAds', [])).toBeUndefined();
  });

  it.each(Object.entries(DEFAULT_NODE))(
    'finds %s node %s in the bundled FieldsSchema',
    (connector, node) => {
      expect(fieldsSchemaOf(connector)).toMatch(
        new RegExp(`^\\s*["']?${escape(node)}["']?\\s*:\\s*\\{`, 'm')
      );
    }
  );
});
