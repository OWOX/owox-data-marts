import { mapConnectorSpecification } from './connector-specification.mapper';

describe('mapConnectorSpecification', () => {
  const base = { description: '', label: 'L', default: undefined, requiredType: 'string' };

  it('passes parse through for a field and a oneOf item', () => {
    const parse = { strip: 'act_' };
    const [result] = mapConnectorSpecification({
      A: {
        ...base,
        isRequired: false,
        parse,
        oneOf: [
          {
            label: 'x',
            value: 'x',
            requiredType: 'string',
            items: { B: { ...base, isRequired: false, parse } },
          },
        ],
      },
    } as never);
    expect(result.parse).toEqual(parse);
    expect((result.oneOf?.[0].items.B as { parse: unknown }).parse).toEqual(parse);
  });

  it('keeps the MULTIPLE attribute', () => {
    const [result] = mapConnectorSpecification({
      A: { ...base, isRequired: false, attributes: ['MULTIPLE'] },
    } as never);
    expect(result.attributes).toEqual(['MULTIPLE']);
  });
});
