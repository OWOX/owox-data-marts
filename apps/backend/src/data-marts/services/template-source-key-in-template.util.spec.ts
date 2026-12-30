import { findTemplateTagBySourceKey } from './template-source-key-in-template.util';

describe('findTemplateTagBySourceKey', () => {
  it.each([
    ['{{table source="orders"}}', '{{table source="orders"}}'],
    ["a {{value path='x' sourceKey='orders' }} b", "{{value path='x' sourceKey='orders' }}"],
    ['{{table source="main"}} {{table source="orders"}}', '{{table source="orders"}}'],
    ['{{a} {{table source="orders"}}', '{{table source="orders"}}'],
    ['{{#if x {{table source="orders"}}', '{{#if x {{table source="orders"}}'],
    ['{{table source="orders"} }', null],
    ['{{table source="orders"', null],
    ['table source="orders"}}', null],
    ['{{table}} source="orders" {{table}}', null],
    ['{{table datasource="orders"}}', null],
    ['{{table source="orders_2025"}}', null],
    ['', null],
  ])('%s → %s', (template, expected) => {
    expect(findTemplateTagBySourceKey(template, 'orders')).toBe(expected);
  });

  it('reads special characters of a source key as text', () => {
    expect(findTemplateTagBySourceKey('{{table source="a}.b"}}', 'a}.b')).toBe(
      '{{table source="a}.b"}}'
    );
    expect(findTemplateTagBySourceKey('{{table source="a}xb"}}', 'a}.b')).toBeNull();
  });

  it('reads a long template with unclosed tags in a short time', () => {
    const template = '{'.repeat(200_000);

    const started = Date.now();

    expect(findTemplateTagBySourceKey(template, 'orders')).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});
