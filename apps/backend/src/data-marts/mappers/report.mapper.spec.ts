import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ReportMapper } from './report.mapper';
import { DataMartMapper } from './data-mart.mapper';
import { DataDestinationMapper } from './data-destination.mapper';
import { Report } from '../entities/report.entity';
import { ReportDto } from '../dto/domain/report.dto';
import { ReportDataHeader } from '../dto/domain/report-data-header.dto';
import { BigQueryFieldType } from '../data-storage-types/bigquery/enums/bigquery-field-type.enum';
import { CreateReportRequestApiDto } from '../dto/presentation/create-report-request-api.dto';
import { UpdateReportRequestApiDto } from '../dto/presentation/update-report-request-api.dto';
import { AuthorizationContext } from '../../idp';

const mockAuthContext = (): AuthorizationContext =>
  ({ projectId: 'proj-1', userId: 'user-1', roles: [] }) as unknown as AuthorizationContext;

const minimalReport = (): Partial<Report> => ({
  id: 'report-1',
  title: 'Test',
  dataMart: { id: 'dm-1' } as any,
  dataDestination: { id: 'dd-1' } as any,
  destinationConfig: { type: 'google-sheets' } as any,
  createdAt: new Date('2026-01-01'),
  modifiedAt: new Date('2026-01-02'),
  runsCount: 0,
  owners: [],
});

describe('ReportMapper — uniqueCountConfig round-trip', () => {
  let mapper: ReportMapper;

  const mockDataMartMapper = {
    toDomainDto: jest.fn().mockReturnValue({ id: 'dm-1' }),
    toResponse: jest.fn().mockResolvedValue({ id: 'dm-1' }),
    toResponseList: jest.fn(),
  };

  const mockDataDestinationMapper = {
    toDomainDto: jest.fn().mockReturnValue({ id: 'dd-1' }),
    toApiResponse: jest.fn().mockResolvedValue({ id: 'dd-1' }),
  };
  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ReportMapper,
        { provide: DataMartMapper, useValue: mockDataMartMapper },
        { provide: DataDestinationMapper, useValue: mockDataDestinationMapper },
      ],
    }).compile();

    mapper = module.get<ReportMapper>(ReportMapper);
  });

  it('toCreateDomainCommand: uniqueCountConfig=true is threaded through', () => {
    const dto: Partial<CreateReportRequestApiDto> = {
      title: 'R',
      dataMartId: 'dm-1',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
      uniqueCountConfig: true,
    };

    const cmd = mapper.toCreateDomainCommand(mockAuthContext(), dto as CreateReportRequestApiDto);

    expect(cmd.uniqueCountConfig).toBe(true);
  });

  it('toCreateDomainCommand: absent uniqueCountConfig becomes null', () => {
    const dto: Partial<CreateReportRequestApiDto> = {
      title: 'R',
      dataMartId: 'dm-1',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
    };

    const cmd = mapper.toCreateDomainCommand(mockAuthContext(), dto as CreateReportRequestApiDto);

    expect(cmd.uniqueCountConfig).toBeNull();
  });

  it('toDomainDto: entity.uniqueCountConfig=true is threaded through', () => {
    const entity = {
      ...minimalReport(),
      uniqueCountConfig: true as boolean | null | undefined,
    } as Report;

    const dto = mapper.toDomainDto(entity);

    expect(dto.uniqueCountConfig).toBe(true);
  });

  it('toDomainDto: entity.uniqueCountConfig=null becomes null in dto', () => {
    const entity = {
      ...minimalReport(),
      uniqueCountConfig: null as boolean | null | undefined,
    } as Report;

    const dto = mapper.toDomainDto(entity);

    expect(dto.uniqueCountConfig).toBeNull();
  });

  it('toResponse: dto.uniqueCountConfig=true appears in response', async () => {
    const reportDto = new ReportDto(
      'report-1',
      'Test',
      { id: 'dm-1' } as any,
      { id: 'dd-1' } as any,
      {} as any,
      new Date(),
      new Date(),
      undefined,
      undefined,
      undefined,
      0,
      null,
      [],
      undefined,
      null,
      null,
      null,
      false,
      false,
      false,
      null,
      null,
      true // uniqueCountConfig
    );

    const response = await mapper.toResponse(reportDto);

    expect(response.uniqueCountConfig).toBe(true);
    expect(mockDataMartMapper.toResponse).toHaveBeenCalledWith(reportDto.dataMart);
  });

  it('toResponseList: maps a Data Mart shared by reports once, through the batch', async () => {
    mockDataMartMapper.toResponse.mockClear();
    mockDataMartMapper.toResponseList.mockReset();
    mockDataMartMapper.toResponseList.mockImplementation(async (dms: { id: string }[]) =>
      dms.map(dm => ({ id: dm.id, mapped: true }))
    );
    const dto = (id: string, dataMartId: string) =>
      new ReportDto(
        id,
        id,
        { id: dataMartId } as any,
        { id: 'dd-1' } as any,
        {} as any,
        new Date(),
        new Date()
      );

    const responses = await mapper.toResponseList([
      dto('r1', 'dm-1'),
      dto('r2', 'dm-2'),
      dto('r3', 'dm-1'),
    ]);

    expect(mockDataMartMapper.toResponseList).toHaveBeenCalledTimes(1);
    expect(mockDataMartMapper.toResponseList).toHaveBeenCalledWith([
      { id: 'dm-1' },
      { id: 'dm-2' },
    ]);
    expect(mockDataMartMapper.toResponse).not.toHaveBeenCalled();
    expect(responses.map(r => [r.id, r.dataMart])).toEqual([
      ['r1', { id: 'dm-1', mapped: true }],
      ['r2', { id: 'dm-2', mapped: true }],
      ['r3', { id: 'dm-1', mapped: true }],
    ]);
  });

  it('toUpdateDomainCommand: uniqueCountConfig=false is threaded through', () => {
    const dto: Partial<UpdateReportRequestApiDto> = {
      title: 'R',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
      uniqueCountConfig: false,
    };

    const cmd = mapper.toUpdateDomainCommand(
      'report-1',
      mockAuthContext(),
      dto as UpdateReportRequestApiDto
    );

    expect(cmd.uniqueCountConfig).toBe(false);
  });

  it('toUpdateDomainCommand: absent uniqueCountConfig becomes null', () => {
    const dto: Partial<UpdateReportRequestApiDto> = {
      title: 'R',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
    };

    const cmd = mapper.toUpdateDomainCommand(
      'report-1',
      mockAuthContext(),
      dto as UpdateReportRequestApiDto
    );

    expect(cmd.uniqueCountConfig).toBeNull();
  });

  // M1: malformed output-control configs must be rejected at the request→domain seam
  // with a 400, not parsed for the first time inside the @Transactional service (→ 500).
  it('toCreateDomainCommand: malformed aggregationConfig (wrong-typed function) → BadRequestException (400)', () => {
    const dto: Partial<CreateReportRequestApiDto> = {
      title: 'R',
      dataMartId: 'dm-1',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
      aggregationConfig: [{ column: 'revenue', function: 'NOT_A_FUNCTION' }] as any,
    };

    expect(() =>
      mapper.toCreateDomainCommand(mockAuthContext(), dto as CreateReportRequestApiDto)
    ).toThrow(BadRequestException);
  });

  it('toUpdateDomainCommand: malformed aggregationConfig (wrong-typed function) → BadRequestException (400)', () => {
    const dto: Partial<UpdateReportRequestApiDto> = {
      title: 'R',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
      aggregationConfig: [{ column: 'revenue', function: 42 }] as any,
    };

    expect(() =>
      mapper.toUpdateDomainCommand('report-1', mockAuthContext(), dto as UpdateReportRequestApiDto)
    ).toThrow(BadRequestException);
  });

  it('toCreateDomainCommand: malformed dateTruncConfig (bad unit) → BadRequestException (400)', () => {
    const dto: Partial<CreateReportRequestApiDto> = {
      title: 'R',
      dataMartId: 'dm-1',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
      dateTruncConfig: [{ column: 'date', unit: 'HOUR' }] as any,
    };

    expect(() =>
      mapper.toCreateDomainCommand(mockAuthContext(), dto as CreateReportRequestApiDto)
    ).toThrow(BadRequestException);
  });

  it('toCreateDomainCommand: well-formed configs pass through untouched', () => {
    const dto: Partial<CreateReportRequestApiDto> = {
      title: 'R',
      dataMartId: 'dm-1',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
      columnConfig: ['revenue', 'date'],
      filterConfig: [{ column: 'revenue', operator: 'gt', value: 1 }] as any,
      sortConfig: [{ column: 'date', direction: 'asc' }] as any,
      aggregationConfig: [{ column: 'revenue', function: 'SUM' }] as any,
      dateTruncConfig: [{ column: 'date', unit: 'MONTH' }] as any,
    };

    const cmd = mapper.toCreateDomainCommand(mockAuthContext(), dto as CreateReportRequestApiDto);

    expect(cmd.aggregationConfig).toEqual([{ column: 'revenue', function: 'SUM' }]);
    expect(cmd.dateTruncConfig).toEqual([{ column: 'date', unit: 'MONTH' }]);
  });

  it('toOutputSchemaResponse: publishes alias as title', () => {
    expect(
      mapper.toOutputSchemaResponse([
        new ReportDataHeader('date', 'Date', 'Reporting day', BigQueryFieldType.DATE),
        new ReportDataHeader('clicks'),
      ])
    ).toEqual([
      {
        name: 'date',
        title: 'Date',
        description: 'Reporting day',
        type: 'DATE',
        aggregateFunction: undefined,
        calculatedFieldLevel: undefined,
      },
      {
        name: 'clicks',
        title: undefined,
        description: undefined,
        type: undefined,
        aggregateFunction: undefined,
        calculatedFieldLevel: undefined,
      },
    ]);
  });

  // `type` alone cannot tell a calculated metric from a re-summable column; `rollupAggregations`
  // says how it combines.
  it('toOutputSchemaResponse: carries the aggregate function and the calculated-field level', () => {
    expect(
      mapper.toOutputSchemaResponse([
        new ReportDataHeader(
          'revenue | SUM',
          'Revenue, $ | SUM',
          undefined,
          BigQueryFieldType.NUMERIC,
          'SUM'
        ),
        new ReportDataHeader(
          'ctr',
          'CTR, %',
          undefined,
          BigQueryFieldType.FLOAT,
          undefined,
          'metric'
        ),
      ])
    ).toEqual([
      expect.objectContaining({ name: 'revenue | SUM', aggregateFunction: 'SUM' }),
      expect.objectContaining({ name: 'ctr', calculatedFieldLevel: 'metric' }),
    ]);
  });

  it('toOutputSchemaResponse: copies the rollup functions, and leaves them out when the header has none', () => {
    const [revenue, clicks] = mapper.toOutputSchemaResponse([
      new ReportDataHeader(
        'revenue',
        undefined,
        undefined,
        BigQueryFieldType.FLOAT,
        undefined,
        'metric',
        ['SUM']
      ),
      new ReportDataHeader('clicks'),
    ]);

    expect(revenue.rollupAggregations).toEqual(['SUM']);
    expect(clicks.rollupAggregations).toBeUndefined();
  });

  it('toDomainDto: a stored runAfterConnectorRunById maps to a true flag', () => {
    const on = mapper.toDomainDto({
      ...minimalReport(),
      runAfterConnectorRunById: 'user-1',
    } as Report);
    const off = mapper.toDomainDto({
      ...minimalReport(),
      runAfterConnectorRunById: null,
    } as Report);

    expect([on.runAfterConnectorRun, off.runAfterConnectorRun]).toEqual([true, false]);
  });

  it('toResponse: exposes the flag as a boolean, never the stored user id', async () => {
    const dto = mapper.toDomainDto({
      ...minimalReport(),
      runAfterConnectorRunById: 'user-1',
    } as Report);

    const response = await mapper.toResponse(dto);

    expect(response.runAfterConnectorRun).toBe(true);
    expect(JSON.stringify(response)).not.toContain('user-1');
  });

  it('toUpdateDomainCommand: runAfterConnectorRun stays undefined when omitted and is threaded when sent', () => {
    const base: Partial<UpdateReportRequestApiDto> = {
      title: 'R',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
    };

    const omitted = mapper.toUpdateDomainCommand(
      'report-1',
      mockAuthContext(),
      base as UpdateReportRequestApiDto
    );
    const sent = mapper.toUpdateDomainCommand('report-1', mockAuthContext(), {
      ...base,
      runAfterConnectorRun: false,
    } as UpdateReportRequestApiDto);

    expect(omitted.runAfterConnectorRun).toBeUndefined();
    expect(sent.runAfterConnectorRun).toBe(false);
  });

  it('create and update commands carry the email of the auth context', () => {
    const context = { ...mockAuthContext(), email: 'ann@owox.com' };
    const dto = { title: 'R', dataDestinationId: 'dd-1', destinationConfig: {} };

    expect(mapper.toCreateDomainCommand(context, dto as CreateReportRequestApiDto).userEmail).toBe(
      'ann@owox.com'
    );
    expect(
      mapper.toUpdateDomainCommand('report-1', context, dto as UpdateReportRequestApiDto).userEmail
    ).toBe('ann@owox.com');
  });

  it('toCreateDomainCommand: threads runAfterConnectorRun', () => {
    const cmd = mapper.toCreateDomainCommand(mockAuthContext(), {
      title: 'R',
      dataMartId: 'dm-1',
      dataDestinationId: 'dd-1',
      destinationConfig: {} as any,
      runAfterConnectorRun: true,
    } as CreateReportRequestApiDto);

    expect(cmd.runAfterConnectorRun).toBe(true);
  });
});
