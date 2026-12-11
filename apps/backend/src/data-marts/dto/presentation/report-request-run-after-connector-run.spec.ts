import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { CreateReportRequestApiDto } from './create-report-request-api.dto';
import { UpdateReportRequestApiDto } from './update-report-request-api.dto';

describe.each([
  ['CreateReportRequestApiDto', CreateReportRequestApiDto],
  ['UpdateReportRequestApiDto', UpdateReportRequestApiDto],
])('%s runAfterConnectorRun', (_name, Dto) => {
  const errorsFor = async (extra: Record<string, unknown>) => {
    const errors = await validate(
      plainToInstance(Dto as new () => object, {
        title: 'R',
        dataMartId: 'dm-1',
        dataDestinationId: 'dd-1',
        destinationConfig: {},
        ...extra,
      })
    );
    return errors.filter(e => e.property === 'runAfterConnectorRun');
  };

  it('accepts an omitted field', async () => {
    expect(await errorsFor({})).toHaveLength(0);
  });

  it.each([true, false])('accepts %s', async value => {
    expect(await errorsFor({ runAfterConnectorRun: value })).toHaveLength(0);
  });

  it.each([null, 'true', 1])('rejects %p', async value => {
    expect(await errorsFor({ runAfterConnectorRun: value })).toHaveLength(1);
  });
});
