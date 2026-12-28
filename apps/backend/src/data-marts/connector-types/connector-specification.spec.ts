import { ConnectorSpecification } from './connector-specification';

describe('ConnectorSpecification', () => {
  it('keeps parse on a field and on a oneOf item', () => {
    const parse = { strip: 'act_', prefix: 'x' };
    const [field] = ConnectorSpecification.parse([
      {
        name: 'AccountIDs',
        parse,
        attributes: ['MULTIPLE'],
        oneOf: [{ label: 'L', value: 'v', items: { Inner: { name: 'Inner', parse } } }],
      },
    ]);
    expect(field.parse).toEqual(parse);
    expect(field.attributes).toEqual(['MULTIPLE']);
    expect(field.oneOf?.[0].items.Inner.parse).toEqual(parse);
  });

  it('drops a parse it cannot read and keeps the field', () => {
    for (const parse of ['act_', { strip: 5 }, null]) {
      const [field] = ConnectorSpecification.parse([
        { name: 'A', parse, attributes: ['MULTIPLE'] },
      ]);
      expect(field.parse).toBeUndefined();
      expect(field.attributes).toEqual(['MULTIPLE']);
    }
  });

  it('accepts a field without parse', () => {
    const [field] = ConnectorSpecification.parse([{ name: 'A' }]);
    expect(field).not.toHaveProperty('parse');
  });
});
