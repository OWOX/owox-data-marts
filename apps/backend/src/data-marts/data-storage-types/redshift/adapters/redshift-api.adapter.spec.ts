import { RedshiftConnectionType } from '../enums/redshift-connection-type.enum';
import { RedshiftApiAdapter } from './redshift-api.adapter';

describe('RedshiftApiAdapter', () => {
  it('escapes backslashes and apostrophes in the names it inlines', async () => {
    const adapter = new RedshiftApiAdapter(
      { accessKeyId: 'key', secretAccessKey: 'secret' },
      {
        connectionType: RedshiftConnectionType.SERVERLESS,
        region: 'eu-west-1',
        database: 'dev',
        workgroupName: 'wg',
      }
    );
    const run = jest.spyOn(adapter, 'executeQueryAndGetRows').mockResolvedValue([]);

    await adapter.findTablesByName(String.raw`d\b`, ["it's"]);

    expect(run.mock.calls[0][0]).toContain(String.raw`'d\\b'`);
    expect(run.mock.calls[0][0]).toContain("'it''s'");

    await adapter.getColumnDescriptions("it's", String.raw`d\b`);

    expect(run.mock.calls[1][0]).toContain("'it''s'");
    expect(run.mock.calls[1][0]).toContain(String.raw`'d\\b'`);
  });
});
