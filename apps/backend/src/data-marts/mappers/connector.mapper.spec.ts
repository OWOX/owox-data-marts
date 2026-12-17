import { ConnectorMapper } from './connector.mapper';

describe(ConnectorMapper.name, () => {
  describe('toFieldOptionsResponse', () => {
    it('passes an option link through and leaves it out when the option has none', () => {
      const mapper = new ConnectorMapper();
      const url = 'https://docs.google.com/spreadsheets/d/a/edit#gid=7';

      const response = mapper.toFieldOptionsResponse([
        { value: 'Targets', label: 'Targets', url },
        { value: 'Data', label: 'Data' },
      ]);

      expect(response).toEqual([
        { value: 'Targets', label: 'Targets', url },
        { value: 'Data', label: 'Data' },
      ]);
      expect(response[1]).not.toHaveProperty('url');
    });

    it('passes fills through and leaves it out when the option has none', () => {
      const response = new ConnectorMapper().toFieldOptionsResponse([
        { value: '1', label: 'One', fills: { LoginCustomerId: '9' } },
        { value: '2', label: 'Two' },
      ]);

      expect(response[0].fills).toEqual({ LoginCustomerId: '9' });
      expect(response[1]).not.toHaveProperty('fills');
    });
  });

  describe('toSpecificationResponse', () => {
    it('keeps parse and MULTIPLE for a field and a oneOf item', () => {
      const parse = { strip: 'act_' };
      const item = { name: 'A', parse, attributes: ['MULTIPLE'] };
      const [out] = new ConnectorMapper().toSpecificationResponse([
        { ...item, oneOf: [{ label: 'l', value: 'v', items: { A: item } }] },
      ]);

      expect(out.parse).toEqual(parse);
      expect(out.attributes).toEqual(['MULTIPLE']);
      expect(out.oneOf?.[0].items.A.parse).toEqual(parse);
    });
  });
});
