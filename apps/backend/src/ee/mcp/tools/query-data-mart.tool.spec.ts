import { z } from 'zod';
import { NotFoundException, BadRequestException } from '@nestjs/common';
import { QueryDataMartTool } from './query-data-mart.tool';
import { GetDataMartDetailsTool } from './data-mart-details.tool';
import { BigQueryApiAdapterFactory } from '../../../data-marts/data-storage-types/bigquery/adapters/bigquery-api-adapter.factory';
import { DataStorageType } from '../../../data-marts/data-storage-types/enums/data-storage-type.enum';
import { DataMartStatus } from '../../../data-marts/enums/data-mart-status.enum';
import { BigQueryReportHeadersGenerator } from '../../../data-marts/data-storage-types/bigquery/services/bigquery-report-headers-generator.service';
import { BigQueryReportReader } from '../../../data-marts/data-storage-types/bigquery/services/bigquery-report-reader.service';
import { DataMartDefinitionType } from '../../../data-marts/enums/data-mart-definition-type.enum';
import { McpDataMartsFacadeImpl } from '../../../data-marts/facades/mcp-data-marts.facade.impl';
import { QueryDataMartService } from '../../../data-marts/use-cases/query-data-mart.service';
import {
  hasUniqueCountFieldCandidate,
  UnsupportedOperatorError,
  UnsupportedAggregationError,
  UnsupportedDateBucketError,
} from './query-data-mart.input';
import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import { ProjectOperationBlockedException } from '../../../common/exceptions/project-operation-blocked.exception';
import { ProjectBlockedReason } from '../../../data-marts/enums/project-blocked-reason.enum';
import { StorageCredentialUnavailableException } from '../../../data-marts/exceptions/storage-credential-unavailable.exception';
import { OwoxStorageSettingUpException } from '../../../data-marts/owox-storage/owox-storage.exceptions';
import {
  QueryAbortedError,
  QueryTimeoutError,
} from '../../../data-marts/facades/mcp-data-marts.facade';
import { UNIQUE_COUNT_CONFIG_MAX_SOURCES } from '../../../data-marts/dto/schemas/unique-count-config.schema';
import type { PublicOriginService } from '../../../common/config/public-origin.service';
import { ROWS_PAYLOAD_BYTE_CAP } from './tabular-serializer';

const AUTH_CTX = {
  projectId: 'p1',
  userId: 'u1',
  roles: ['admin'] as string[],
};

describe('QueryDataMartTool', () => {
  const facade = {
    queryDataMart: jest.fn(),
    listDataMarts: jest.fn(),
    getDataMartDetails: jest.fn(),
  };
  const cls = { update: jest.fn(), get: jest.fn(), set: jest.fn(), runWithContext: jest.fn() };
  const publicOrigin = {
    getPublicOrigin: jest.fn(() => 'https://app.owox.com'),
  } as unknown as jest.Mocked<PublicOriginService>;
  const reports = { hasDataMartReports: jest.fn() };
  const appEditionConfig = {
    getPricingUrl: jest.fn((projectId: string) => `https://app.owox.com/ui/${projectId}/pricing`),
  };
  const tool = new QueryDataMartTool(
    facade as never,
    cls as never,
    publicOrigin,
    reports as never,
    appEditionConfig as never
  );

  beforeEach(() => {
    jest.clearAllMocks();
    reports.hasDataMartReports.mockResolvedValue(false);
  });

  it('exposes the MCP contract', () => {
    expect(tool.name).toBe('query_data_mart');
    expect(tool.requiredScopes).toEqual(['mcp:read', 'mcp:write']);
    expect(tool.annotations).toMatchObject({
      title: 'Query Data Mart',
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
    });
  });

  // get_data_mart_details_by_id gives the operators and aggregations for each field. The
  // description refers to them and keeps only the two rules that models break most frequently.
  it('refers to the per-field operators and aggregations instead of a per-type table', () => {
    expect(tool.description).toContain('operators_by_category');
    expect(tool.description).toContain("the field's allowedAggregations");
    expect(tool.description).not.toContain('- number (');
    expect(tool.description).toContain('sliceCategory for slices');
    expect(tool.description).toContain('NOT available on number fields');
    expect(tool.description).toContain('mode is REPEATED');
    expect(tool.description).toContain('type or sliceType');
    expect(tool.description).toContain('Arrays are column-only');
  });

  // If the details tool renames one of these keys, the description refers to a key that is gone.
  it('refers only to keys that get_data_mart_details_by_id returns', () => {
    const { outputSchema } = new GetDataMartDetailsTool({} as never, {} as never);
    expect(Object.keys(outputSchema)).toEqual(
      expect.arrayContaining(['fields', 'joined_fields', 'operators_by_category'])
    );
    expect(Object.keys(outputSchema.fields.element.shape)).toEqual(
      expect.arrayContaining(['category', 'allowedAggregations', 'calculated'])
    );
    expect(Object.keys(outputSchema.joined_fields.element.shape)).toEqual(
      expect.arrayContaining(['category', 'allowedAggregations', 'sliceType', 'sliceCategory'])
    );
  });

  // A filter on a joined field sees one value per join key, and a query without aggregation
  // returns rows that are not grouped.
  it('describes when rows are grouped and what a filter on a joined field sees', () => {
    expect(tool.description).toContain('group-by dimensions only when the query aggregates');
    expect(tool.description).toContain('one value per join key');
    expect(tool.description).not.toContain('raw rows BEFORE aggregation');
    // Text is the type that models filter on most, and its default is a joined list of values.
    expect(tool.description).toContain('all text values joined into one string');
    // A filter on a metric Calculated Field also makes the query aggregate.
    expect(tool.description).toContain('"metric" Calculated Field in fields or filters');
    expect(tool.description).toContain('list it in fields too');
  });

  // The gap this closes is in query BUILDING, not in reading the response: the description already
  // says never to recompute a value the response contains, and says nothing about preferring a
  // metric the schema already defines. So the agent pulls the inputs, aggregates them, and divides
  // — arithmetic it performs over the rows that survived the limit, and the number it prints
  // carries no truncation marker of its own.
  it('tells the agent to select a ready metric instead of rebuilding it from its inputs', () => {
    expect(tool.description).toContain(
      'Prefer a metric the data mart already defines: when get_data_mart_details_by_id shows a ' +
        'field whose "calculated" level is "metric"'
    );
    expect(tool.description).toContain(
      'Do not rebuild it by aggregating its inputs and dividing them yourself'
    );
    expect(tool.description).toContain(
      'on such a field an empty allowedAggregations means "already computed", never "unusable"'
    );
    // Scoped, not a general definition of []: this server also publishes an empty set for array
    // fields and for any field whose settings leave no MCP-callable aggregation, and on those
    // "already computed" is false.
    expect(tool.description).not.toContain('; an empty allowedAggregations means');
  });

  // A model copies the documented example verbatim into `fields`, so the description must show the
  // SQL name. The display form is recognised too, but only to reach the purpose-written
  // UnmatchedUniqueCountFieldError instead of the generic field_not_found (#6792).
  it('illustrates the joined Unique Count field with a name the tool recognises', () => {
    expect(hasUniqueCountFieldCandidate(['orders__unique_count'])).toBe(true);
    expect(hasUniqueCountFieldCandidate(['Orders Unique Count'])).toBe(true);
    expect(tool.description).toContain('"orders__unique_count"');
    expect(tool.description).not.toContain('"Orders Unique Count"');
    expect(tool.description).not.toContain('"<Prefix> Unique Count"');
  });

  // The tool enforces both halves (UniqueCountFieldUnsupportedClauseError): a model that reads only
  // one half retries a rejected call instead of moving the field back to "fields".
  it('states where a joined Unique Count field may be used', () => {
    expect(tool.description).toContain('Use it only in fields and sort.');
  });

  it('rejects input missing required fields', () => {
    expect(() => tool['parseInput']({ data_mart_id: 'dm1' })).toThrow();
  });

  describe('success path', () => {
    it('returns returned_rows from serializer and truncated from facade when cap is not hit', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['name', 'value'],
        columnMetadata: [
          { name: 'name', displayName: 'Customer name' },
          { name: 'value', displayName: 'Revenue' },
        ],
        rows: [
          ['alpha', '1'],
          ['beta', '2'],
        ],
        returnedRows: 2,
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['name', 'value'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBeFalsy();
      const sc = result.structuredContent as {
        columns: string[];
        rows: string;
        returned_rows: number;
        truncated: boolean;
        totals: null;
      };
      expect(sc.returned_rows).toBe(2);
      expect(sc.truncated).toBe(false);
      expect(sc.columns).toEqual(['Customer name', 'Revenue']);
      expect(sc.rows.split('\n')[0]).toBe(sc.columns.join('\t'));
      expect(result.structuredContent).toMatchObject({
        column_metadata: [
          { name: 'name', display_name: 'Customer name' },
          { name: 'value', display_name: 'Revenue' },
        ],
        source: {
          data_mart: {
            id: 'dm1',
            title: 'Orders',
            url: 'https://app.owox.com/ui/p1/data-marts/dm1/data-setup',
          },
        },
        calculation_origin: { rows: 'taken_from_owox', totals: 'not_available' },
      });
    });

    it('keeps result headers non-empty, unique, and TSV-safe when aliases are malformed', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['created_at', 'updated_at', 'event_date', 'notes'],
        columnMetadata: [
          { name: 'created_at', displayName: '  ' },
          { name: 'updated_at', displayName: 'Date' },
          { name: 'event_date', displayName: 'Date' },
          { name: 'notes', displayName: 'Notes\tand\ncomments' },
        ],
        rows: [['2026-01-01', '2026-01-02', '2026-01-03', 'hello']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['created_at', 'updated_at', 'event_date', 'notes'] },
        AUTH_CTX as never
      );

      const structuredContent = result.structuredContent as {
        columns: string[];
        column_metadata: Array<{ name: string; display_name: string }>;
        rows: string;
      };
      expect(structuredContent.columns).toEqual([
        'created_at',
        'Date (updated_at)',
        'Date (event_date)',
        'Notes\\tand\\ncomments',
      ]);
      expect(structuredContent.rows.split('\n')[0]).toBe(structuredContent.columns.join('\t'));
      expect(structuredContent.column_metadata).toEqual([
        { name: 'created_at', display_name: 'created_at' },
        { name: 'updated_at', display_name: 'Date (updated_at)' },
        { name: 'event_date', display_name: 'Date (event_date)' },
        { name: 'notes', display_name: 'Notes\\tand\\ncomments' },
      ]);
    });

    it('explains how technical totals keys map to display columns', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['revenue | SUM'],
        columnMetadata: [{ name: 'revenue | SUM', displayName: 'Revenue' }],
        rows: [['42']],
        truncated: false,
        totals: { 'revenue | SUM': 42 },
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['revenue'] },
        AUTH_CTX as never
      );

      expect(result.structuredContent).toMatchObject({
        columns: ['Revenue'],
        column_metadata: [{ name: 'revenue | SUM', display_name: 'Revenue' }],
        totals: { 'revenue | SUM': 42 },
      });
      expect((result.structuredContent as { _instruction: string })._instruction).toContain(
        'column_metadata[].name'
      );
    });

    describe('data_last_updated', () => {
      const baseResponse = {
        columns: ['revenue'],
        columnMetadata: [{ name: 'revenue', displayName: 'Revenue' }],
        rows: [['42']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      };

      const callTool = () =>
        tool.handler({ data_mart_id: 'dm1', fields: ['revenue'] }, AUTH_CTX as never);

      it('serialises the measured block and marks it as measured by OWOX', async () => {
        facade.queryDataMart.mockResolvedValue({
          ...baseResponse,
          dataLastUpdated: {
            dataLastUpdatedAt: '2026-07-25T08:30:00.000Z',
            computedAt: '2026-07-28T00:00:00.000Z',
            coverage: 'complete',
            sources: [
              { table: 'my-project.ds.orders', dataLastUpdatedAt: '2026-07-25T08:30:00.000Z' },
            ],
          },
        });

        const result = await callTool();

        expect(result.structuredContent).toMatchObject({
          data_last_updated: {
            data_last_updated_at: '2026-07-25T08:30:00.000Z',
            computed_at: '2026-07-28T00:00:00.000Z',
            coverage: 'complete',
            sources: [
              {
                table: 'my-project.ds.orders',
                data_last_updated_at: '2026-07-25T08:30:00.000Z',
              },
            ],
          },
          calculation_origin: { data_last_updated: 'measured_by_owox' },
        });
      });

      it('tells the model to attribute the time to the source tables, not to the data', async () => {
        facade.queryDataMart.mockResolvedValue({
          ...baseResponse,
          dataLastUpdated: {
            dataLastUpdatedAt: '2026-07-25T08:30:00.000Z',
            computedAt: '2026-07-28T00:00:00.000Z',
            coverage: 'complete',
            sources: [],
          },
        });

        const instruction = (await callTool()).structuredContent as { _instruction: string };

        expect(instruction._instruction).toContain('SOURCE TABLES');
        // Business phrasing, not the raw ISO value — the ISO stays in the structured block only.
        expect(instruction._instruction).toContain('July 25, 2026 at 08:30 UTC');
        expect(instruction._instruction).not.toContain('2026-07-25T08:30:00.000Z');
      });

      it('flags partial coverage as a lower bound', async () => {
        facade.queryDataMart.mockResolvedValue({
          ...baseResponse,
          dataLastUpdated: {
            dataLastUpdatedAt: '2026-07-25T08:30:00.000Z',
            computedAt: '2026-07-28T00:00:00.000Z',
            coverage: 'partial',
            sources: [
              {
                table: 'my-project.ds.sheet_feed',
                dataLastUpdatedAt: null,
                note: 'external table — data lives outside BigQuery, modification time not tracked',
              },
            ],
          },
        });

        const result = await callTool();
        const sc = result.structuredContent as {
          _instruction: string;
          data_last_updated: { sources: { note?: string }[] };
        };

        expect(sc._instruction).toContain('at least as recent as');
        expect(sc.data_last_updated.sources[0].note).toContain('external table');
      });

      it('tells the model to say "not determined" rather than imply freshness when unknown', async () => {
        facade.queryDataMart.mockResolvedValue({
          ...baseResponse,
          dataLastUpdated: {
            dataLastUpdatedAt: null,
            computedAt: '2026-07-28T00:00:00.000Z',
            coverage: 'unavailable',
            sources: [],
          },
        });

        const result = await callTool();
        const sc = result.structuredContent as {
          _instruction: string;
          calculation_origin: { data_last_updated: string };
        };

        expect(sc.calculation_origin.data_last_updated).toBe('not_available');
        expect(sc._instruction).toContain('could not determine it');
      });

      it('still answers when the block is missing entirely — it must never fail a paid query', async () => {
        facade.queryDataMart.mockResolvedValue(baseResponse);

        const result = await callTool();

        expect(result.isError).toBeFalsy();
        expect(result.structuredContent).toMatchObject({
          data_last_updated: { data_last_updated_at: null, coverage: 'unavailable' },
          calculation_origin: { data_last_updated: 'not_available' },
        });
      });
    });

    it('sets truncated: true when the facade signals truncation', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['id'],
        columnMetadata: [{ name: 'id', displayName: 'Order ID' }],
        rows: [['1'], ['2'], ['3']],
        returnedRows: 3,
        truncated: true,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['id'] }, AUTH_CTX as never);

      expect(result.isError).toBeFalsy();
      const sc = result.structuredContent as {
        truncated: boolean;
        truncation?: { reasons: string[] };
        _instruction: string;
      };
      expect(sc.truncated).toBe(true);
      expect(sc.truncation).toEqual({ reasons: ['row_limit'] });
      expect(sc._instruction).toContain('Rows are incomplete');
    });

    it('reports the payload byte cap separately from a row-limit truncation', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['notes'],
        columnMetadata: [{ name: 'notes', displayName: 'Notes' }],
        rows: [['x'.repeat(ROWS_PAYLOAD_BYTE_CAP)]],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['notes'] },
        AUTH_CTX as never
      );

      expect(result.structuredContent).toMatchObject({
        returned_rows: 0,
        truncated: true,
        truncation: { reasons: ['payload_byte_cap'] },
      });
    });

    it('maps sort rules to the facade sortConfig (field → column)', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['date', 'revenue'],
        columnMetadata: [
          { name: 'date', displayName: 'Order date' },
          { name: 'revenue', displayName: 'Revenue' },
        ],
        rows: [['2026-05-01', '10']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['date', 'revenue'],
          sort: [{ field: 'revenue', direction: 'desc' }],
        },
        AUTH_CTX as never
      );

      expect(facade.queryDataMart).toHaveBeenCalledTimes(1);
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          sortConfig: [{ column: 'revenue', direction: 'desc' }],
        })
      );
    });

    it('forwards the request AbortSignal to the facade', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['id'],
        columnMetadata: [{ name: 'id', displayName: 'Order ID' }],
        rows: [['1']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });
      const controller = new AbortController();

      await tool.handler(
        { data_mart_id: 'dm1', fields: ['id'] },
        AUTH_CTX as never,
        controller.signal
      );

      expect(facade.queryDataMart).toHaveBeenCalledTimes(1);
      expect(facade.queryDataMart.mock.calls[0][1]).toBe(controller.signal);
    });

    it('writes executed SQL into MCP tool diagnostics (CLS)', async () => {
      cls.update.mockClear();
      facade.queryDataMart.mockResolvedValue({
        columns: ['id'],
        columnMetadata: [{ name: 'id', displayName: 'Order ID' }],
        rows: [['1']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
        executedSql: 'SELECT id FROM t',
      });
      await tool.handler({ data_mart_id: 'dm1', fields: ['id'] }, AUTH_CTX as never);
      expect(cls.update).toHaveBeenCalledWith('McpToolDiagnostics', {
        executedSql: 'SELECT id FROM t',
      });
    });
  });

  describe('joined Unique Count pseudo-field (#6792)', () => {
    const availableSources = [
      { aliasPath: 'orders', name: 'orders__unique_count', displayName: 'Orders Unique Count' },
    ];

    const mockQueryResult = () =>
      facade.queryDataMart.mockResolvedValue({
        columns: ['customer_email', 'orders__unique_count'],
        columnMetadata: [
          { name: 'customer_email', displayName: 'Customer email' },
          { name: 'orders__unique_count', displayName: 'Orders Unique Count' },
        ],
        rows: [['a@b.com', '3']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

    it('maps a joined Unique Count pseudo-field in `fields` onto uniqueCountConfig', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });
      mockQueryResult();

      await tool.handler(
        { data_mart_id: 'dm1', fields: ['customer_email', 'orders__unique_count'] },
        AUTH_CTX as never
      );

      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({ uniqueCountConfig: ['orders'] })
      );
    });

    it('asks the details for the fields it names', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });
      mockQueryResult();

      await tool.handler(
        { data_mart_id: 'dm1', fields: ['customer_email', 'orders__unique_count'] },
        AUTH_CTX as never
      );

      expect(facade.getDataMartDetails).toHaveBeenCalledWith(
        expect.objectContaining({
          includeJoinedFields: true,
          fieldNames: ['customer_email', 'orders__unique_count'],
        })
      );
    });

    // The real getDataMartDetails response repeats each pseudo-field in `joinedFields` (that is how
    // the model discovers it) as well as in `uniqueCountSources` — mirrored here exactly, because a
    // details payload that omits it makes the whole split look like it works when it does not.
    it('maps the pseudo-field from the details payload the facade actually returns', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [{ name: 'customer_email' }],
        joinedFields: [
          {
            name: 'orders__unique_count',
            displayName: 'Orders Unique Count',
            type: 'INTEGER',
            description:
              "Number of unique Orders records, counted by that Data Mart's primary key.",
            sourceDataMart: 'Orders',
            allowedAggregations: [],
          },
        ],
        uniqueCountSources: availableSources,
      });
      mockQueryResult();

      await tool.handler(
        { data_mart_id: 'dm1', fields: ['customer_email', 'orders__unique_count'] },
        AUTH_CTX as never
      );

      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          fields: ['customer_email'],
          uniqueCountConfig: ['orders'],
        })
      );
    });

    it('does not leak the pseudo-field into the column list', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });
      mockQueryResult();

      await tool.handler(
        { data_mart_id: 'dm1', fields: ['customer_email', 'orders__unique_count'] },
        AUTH_CTX as never
      );

      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({ fields: ['customer_email'] })
      );
    });

    it('does not call getDataMartDetails when no field looks like a Unique Count pseudo-field', async () => {
      mockQueryResult();

      await tool.handler({ data_mart_id: 'dm1', fields: ['customer_email'] }, AUTH_CTX as never);

      expect(facade.getDataMartDetails).not.toHaveBeenCalled();
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({ fields: ['customer_email'] })
      );
      expect(facade.queryDataMart.mock.calls[0][0]).not.toHaveProperty('uniqueCountConfig');
    });

    it('rejects a Unique Count-looking field that matches no available source, naming the sources that DO offer one', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['customer_email', 'bogus__unique_count'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'field_not_found' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('bogus__unique_count');
      expect(msg).toContain('orders__unique_count');
      expect(msg).toContain('Orders Unique Count');
      expect(facade.queryDataMart).not.toHaveBeenCalled();
    });

    it('refuses more joined Unique Count fields than the report cap allows, before querying', async () => {
      const offered = Array.from({ length: UNIQUE_COUNT_CONFIG_MAX_SOURCES + 1 }, (_, i) => ({
        aliasPath: `s${i}`,
        name: `s${i}__unique_count`,
        displayName: `S${i} Unique Count`,
      }));
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: offered,
        uniqueCountSources: offered,
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: offered.map(s => s.name) },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_input' });
      expect((result.structuredContent as { message?: string }).message).toContain(
        String(UNIQUE_COUNT_CONFIG_MAX_SOURCES)
      );
      expect(facade.queryDataMart).not.toHaveBeenCalled();
    });

    it('names no sources when the data mart offers no Unique Count field at all', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: [],
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['bogus__unique_count'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain(
        'No joined source in this data mart currently offers a Unique Count field'
      );
      expect(msg).toContain('bogus__unique_count');
    });

    // On a large join graph the details hold only the requested names, so "no source offers one"
    // would be a claim about sources nobody looked at.
    it('names the Unique Count name form and the search tool on a large join graph', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: [],
        joinPathMode: 'lazy',
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['bogus__unique_count'] },
        AUTH_CTX as never
      );

      expect(result.structuredContent).toMatchObject({ error_code: 'field_not_found' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('bogus__unique_count');
      expect(msg).toContain('__unique_count');
      expect(msg).toContain('search_joined_fields');
      expect(msg).not.toContain('No joined source');
    });

    it('queries a REAL native field whose name ends in the pseudo-field suffix (#6792)', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Daily',
        description: '',
        fields: [{ name: 'daily__unique_count', type: 'INTEGER' }],
        joinedFields: [],
        uniqueCountSources: [],
      });
      facade.queryDataMart.mockResolvedValue({
        columns: ['daily__unique_count'],
        columnMetadata: [{ name: 'daily__unique_count', displayName: 'daily__unique_count' }],
        rows: [['7']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Daily' },
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['daily__unique_count'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBeFalsy();
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({ fields: ['daily__unique_count'] })
      );
      expect(facade.queryDataMart.mock.calls[0][0]).not.toHaveProperty('uniqueCountConfig');
    });

    it('queries a REAL joined field whose name collides with a pseudo-field name (#6792)', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [{ name: 'orders__unique_count', type: 'STRING' }],
        // The facade drops a pseudo-field whose name a real field owns rather than advertising
        // both (see "skips the pseudo-field when a joined source owns a real field of the same
        // name" in mcp-data-marts.facade.impl.spec.ts) — so this source offers none, and the real
        // field is the only claimant on the name.
        uniqueCountSources: [],
      });
      facade.queryDataMart.mockResolvedValue({
        columns: ['orders__unique_count'],
        columnMetadata: [{ name: 'orders__unique_count', displayName: 'orders__unique_count' }],
        rows: [['abc']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['orders__unique_count'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBeFalsy();
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({ fields: ['orders__unique_count'] })
      );
      expect(facade.queryDataMart.mock.calls[0][0]).not.toHaveProperty('uniqueCountConfig');
    });

    it('sends only the pseudo-field with no other column ("how many unique orders in total")', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });
      facade.queryDataMart.mockResolvedValue({
        columns: ['orders__unique_count'],
        columnMetadata: [{ name: 'orders__unique_count', displayName: 'Orders Unique Count' }],
        rows: [['3']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['orders__unique_count'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBeFalsy();
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({ fields: [], uniqueCountConfig: ['orders'] })
      );
    });

    // The ORDER BY resolves to the outer SELECT alias the sleeve emits, so the sort is forwarded
    // untouched — under the SQL-safe name, which is the only name the validator knows.
    it('forwards a sort on the pseudo-field to the facade instead of rejecting it', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });
      facade.queryDataMart.mockResolvedValue({
        columns: ['customer_email', 'orders__unique_count'],
        columnMetadata: [
          { name: 'customer_email', displayName: 'customer_email' },
          { name: 'orders__unique_count', displayName: 'Orders Unique Count' },
        ],
        rows: [['a@b.c', '3']],
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['customer_email', 'orders__unique_count'],
          sort: [{ field: 'orders__unique_count', direction: 'desc' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBeFalsy();
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          fields: ['customer_email'],
          uniqueCountConfig: ['orders'],
          sortConfig: [{ column: 'orders__unique_count', direction: 'desc' }],
        })
      );
    });

    it('rejects aggregating the pseudo-field, naming the offending clause', async () => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['customer_email', 'orders__unique_count'],
          aggregations: [{ field: 'orders__unique_count', function: 'SUM' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'unique_count_selection_only' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('orders__unique_count');
      expect(msg).toContain('aggregations');
      // Must not send the model back to re-add the field to "fields" — it is already there,
      // and doing so would just reproduce the same rejection on the next call. Nor may it call
      // sorting forbidden: a sort on the metric is now valid and the message must not talk the
      // model out of it.
      expect(msg).not.toMatch(/add .* to "fields"/i);
      expect(msg).not.toMatch(/cannot be [^.]*sorted/i);
      expect(facade.queryDataMart).not.toHaveBeenCalled();
    });

    it.each([
      ['filters', { filters: [{ field: 'orders__unique_count', operator: 'gt', value: 1 }] }],
      ['slices', { slices: [{ field: 'orders__unique_count', operator: 'gt', value: 1 }] }],
      ['date_buckets', { date_buckets: [{ field: 'orders__unique_count', unit: 'MONTH' }] }],
    ])('still rejects the pseudo-field in %s', async (clause, extra) => {
      facade.getDataMartDetails.mockResolvedValue({
        id: 'dm1',
        name: 'Orders',
        description: '',
        fields: [],
        joinedFields: [],
        uniqueCountSources: availableSources,
      });

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['customer_email', 'orders__unique_count'],
          ...extra,
        } as never,
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'unique_count_selection_only' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('orders__unique_count');
      expect(msg).toContain(clause);
      expect(facade.queryDataMart).not.toHaveBeenCalled();
    });
  });

  describe('report offer', () => {
    const answered = {
      columns: ['name', 'value'],
      columnMetadata: [
        { name: 'name', displayName: 'Customer name' },
        { name: 'value', displayName: 'Revenue' },
      ],
      rows: [['alpha', '1']],
      returnedRows: 1,
      truncated: false,
      totals: null,
      dataMart: { id: 'dm1', title: 'Orders', definitionType: 'CONNECTOR' },
    };
    const answer = async () => {
      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['name', 'value'] },
        AUTH_CTX as never
      );
      expect(result.isError).toBeFalsy();
      return result.structuredContent as { next_step?: string };
    };
    const nextStepOf = async () => (await answer()).next_step;

    it('offers a report with a schedule, and the reason, when the Data Mart has no report', async () => {
      facade.queryDataMart.mockResolvedValue(answered);

      const output = await answer();
      const nextStep = output.next_step;

      expect(z.object(tool.outputSchema).strict().safeParse(output).success).toBe(true);
      expect(reports.hasDataMartReports).toHaveBeenCalledWith({
        dataMartId: 'dm1',
        projectId: 'p1',
        userId: 'u1',
        roles: ['admin'],
      });
      expect(nextStep).toContain('one time in this conversation');
      expect(nextStep).toMatch(/add_report[^]*create_report_run_schedule/);
      expect(nextStep).toContain('Reason: ');
      expect(nextStep).toContain('list_data_mart_run_schedules');
      // A user who has only reporting access cannot create a run schedule.
      expect(nextStep).toContain('ask a Data Mart owner');
      expect(nextStep).toMatch(
        /Project Admin, a Data Mart owner or a user with maintenance access[^.]*create_data_mart_run_schedule/
      );
      // A report that keeps the dates of the query sends the same past period on each run.
      expect(nextStep).toMatch(
        /fixed dates in the filters and slices[^]*relative operator[^]*in_last_n_days[^]*If it is not clear, ask/
      );
      expect(nextStep).toContain('joined Unique Count field');
      expect(nextStep).toMatch(
        /daily schedule[^]*09:00[^]*connector Data Mart, the run schedule at 08:00[^]*time zone that the user named[^]*UTC[^]*same time_zone[^]*more frequent schedule only when the user asks/
      );
      expect(nextStep).toContain('Skip what the user already has or refused');
      expect(nextStep).toContain('only when the user agrees');
    });

    // A SQL or table Data Mart has no run schedule, so the check would tell the user a wrong thing.
    it('does not ask for a run schedule of a Data Mart that is not a connector Data Mart', async () => {
      facade.queryDataMart.mockResolvedValue({
        ...answered,
        dataMart: { ...answered.dataMart, definitionType: 'SQL' },
      });

      const nextStep = await nextStepOf();

      expect(nextStep).toMatch(/add_report[^]*create_report_run_schedule/);
      expect(nextStep).not.toContain('list_data_mart_run_schedules');
    });

    it('offers nothing when the Data Mart already has a report', async () => {
      facade.queryDataMart.mockResolvedValue(answered);
      reports.hasDataMartReports.mockResolvedValue(true);

      expect(await nextStepOf()).toBeUndefined();
    });

    it('offers nothing when the query returns no rows', async () => {
      facade.queryDataMart.mockResolvedValue({ ...answered, rows: [], returnedRows: 0 });

      expect(await nextStepOf()).toBeUndefined();
      expect(reports.hasDataMartReports).not.toHaveBeenCalled();
    });

    // The offer is optional: a failed lookup must not fail the answer.
    it('returns the rows without an offer when the report lookup fails', async () => {
      facade.queryDataMart.mockResolvedValue(answered);
      reports.hasDataMartReports.mockRejectedValue(new Error('db down'));

      expect(await nextStepOf()).toBeUndefined();
    });
  });

  describe('error mapping', () => {
    it('maps QueryTimeoutError → query_timeout (actionable, mentions not billed)', async () => {
      facade.queryDataMart.mockRejectedValue(new QueryTimeoutError(30000));

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'query_timeout' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toMatch(/not billed/i);
      expect(msg).toMatch(/fewer fields|limit|aggregate|filter/i);
    });

    it('maps QueryAbortedError → query_cancelled', async () => {
      facade.queryDataMart.mockRejectedValue(new QueryAbortedError());

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'query_cancelled' });
    });

    it('maps NotFoundException → permission_denied without leaking the exception message', async () => {
      facade.queryDataMart.mockRejectedValue(
        new NotFoundException('Data Mart with id dm1 and projectId p1 not found')
      );

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error_code: 'permission_denied',
        error_scope: 'data_mart',
      });
      expect(result.content?.[0]).toMatchObject({
        type: 'text',
        text: expect.stringContaining('permission_denied'),
      });
      // The raw exception embeds the id/projectId — the tool must return a static message, not forward it.
      expect(JSON.stringify(result)).not.toContain('projectId p1');
    });

    it('maps UnsupportedOperatorError → unsupported_operator (defensive path — every current operator maps)', async () => {
      // No enum operator triggers this today; keep the mapping honest for a future
      // operator that ships in the schema ahead of its internal support.
      facade.queryDataMart.mockRejectedValue(new UnsupportedOperatorError('future_op'));

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'unsupported_operator' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain("'future_op'");
      expect(msg).toContain('Supported operators:');
    });

    it('passes the calendar presets through to the facade as relative_date rules', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['d'],
        columnMetadata: [{ name: 'd', displayName: 'Date' }],
        rows: [['2026-07-20']],
        returnedRows: 1,
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['d'],
          filters: [
            { field: 'd', operator: 'this_week' },
            { field: 'd', operator: 'in_next_n_days', value: 7 },
          ],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBeFalsy();
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          filterConfig: [
            {
              column: 'd',
              operator: 'relative_date',
              value: { kind: 'this_week' },
              placement: 'post-join',
            },
            {
              column: 'd',
              operator: 'relative_date',
              value: { kind: 'next_n_days', n: 7 },
              placement: 'post-join',
            },
          ],
        })
      );
    });

    it('invalid aggregation function fails at schema parse (ZodError) → invalid_input', async () => {
      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['f1'],
          aggregations: [{ field: 'f1', function: 'BOGUS_FN' as never }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_input' });
      // zod v4's default enum-rejection message names the field and lists valid options, but
      // (unlike v3) no longer echoes the specific rejected value back in the message text.
      expect((result.structuredContent as { message?: string }).message).toContain(
        'aggregations.0.function'
      );
    });

    it('invalid date bucket unit fails at schema parse (ZodError) → invalid_input', async () => {
      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['order_date'],
          date_buckets: [{ field: 'order_date', unit: 'DECADE' as never }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_input' });
      expect((result.structuredContent as { message?: string }).message).toContain(
        'date_buckets.0.unit'
      );
    });

    it('missing required data_mart_id (ZodError) → invalid_input', async () => {
      const result = await tool.handler({ fields: ['f1'] } as never, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_input' });
    });

    it('surfaces UnsupportedDateBucketError via instanceof (not error.name)', () => {
      const err = new UnsupportedDateBucketError('DECADE');
      expect(err instanceof UnsupportedDateBucketError).toBe(true);
      expect(err instanceof Error).toBe(true);
    });

    it('maps BusinessViolationException with unknownColumns → field_not_found', async () => {
      const err = new BusinessViolationException('Disconnected columns: "ghost_field"', {
        unknownColumns: ['ghost_field'],
        dataMartId: 'dm1',
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['ghost_field'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'field_not_found' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('ghost_field');
      expect(msg).toContain('get_data_mart_details_by_id');
      const c0 = result.content![0] as { type: string; text: string };
      expect(JSON.parse(c0.text)).toMatchObject({
        error_code: 'field_not_found',
      });
    });

    it('tells the agent a HIDDEN field cannot be found by re-fetching the schema', async () => {
      // The standard advice — look it up and copy it verbatim — is an endless loop here: a hidden
      // column is stripped from the very schema the agent is sent to re-read. `field_not_found`
      // would be that same loop by another route: the system instructions answer it with "call it
      // again with detail_level=with_joined_fields".
      const err = new BusinessViolationException('Hidden columns: "ROAS"', {
        unknownColumns: ['ROAS'],
        hiddenColumns: ['ROAS'],
        dataMartId: 'dm1',
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['ROAS'] },
        AUTH_CTX as never
      );

      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(result.structuredContent).toMatchObject({
        error_code: 'field_hidden_from_reporting',
      });
      expect(msg).toContain('hidden from reporting');
      expect(msg).toContain('Do not re-fetch the schema');
      expect(msg).not.toContain('never guess or invent field names');
    });

    it('names every clause a hidden field has to be removed from, not just "fields"', async () => {
      // The validator raises this for a filter, sort, aggregation, slice or date bucket as well,
      // and "drop it from fields" changes nothing when the name is in a filter.
      const err = new BusinessViolationException('Hidden columns: "cost"', {
        unknownColumns: ['cost'],
        hiddenColumns: ['cost'],
        dataMartId: 'dm1',
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['date'],
          filters: [{ field: 'cost', operator: 'gt', value: 10 }],
        },
        AUTH_CTX as never
      );

      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('any filter, slice, sort, aggregation or date bucket');
    });

    it('still sends the agent to the schema when a real unknown rides along with a hidden one', async () => {
      const err = new BusinessViolationException('…', {
        unknownColumns: ['ROAS', 'typo_field'],
        hiddenColumns: ['ROAS'],
        dataMartId: 'dm1',
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['ROAS', 'typo_field'] },
        AUTH_CTX as never
      );

      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('get_data_mart_details_by_id');
      // …and still says which of them re-fetching will never turn up.
      expect(msg).toContain('ROAS exist but are hidden from reporting');
      // The hidden one is carved out of the list the agent is told to look up, not listed twice.
      expect(msg).toContain('Unknown field(s) in this data mart: typo_field.');
    });

    it('maps BusinessViolationException with reservedNameColumns → field_name_reserved, without the raw message', async () => {
      const err = new BusinessViolationException(
        "buildValueSleeveGroupCte: dimension column(s) [_val] collide with a reserved internal alias ('_oid', '_val', '_dedup') of the sleeve 'sleeve_orders_hitId' computing [SUM(revenue)] — rename the field/output alias",
        { reservedNameColumns: ['_val'] }
      );
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['_val', 'revenue'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'field_name_reserved' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      // Unnameable = unfixable: the caller can only act if the offending field is named.
      expect(msg).toContain('_val');
      expect(msg).toMatch(/rename/i);
      // The field exists — a schema re-fetch would just loop the model.
      expect(msg).toContain('do not re-fetch the schema');
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).not.toContain('buildValueSleeveGroupCte');
      expect(text).not.toContain('sleeve_orders_hitId');
      expect(text).not.toContain('SUM(revenue)');
    });

    // A calculated-field refusal raised outside the output-controls validator must not fall
    // to the generic fallback — "Verify the field names, filters, and aggregations… then retry" —
    // which names nothing, is unactionable, and actively misdirects, since the field names are
    // right and re-fetching the schema only keeps confirming them.
    //
    // Parametrized over the payload each REAL producer writes. The branch once read only the
    // plural key, whose sole producer is a guard on the schema-save dry-run path — so at query
    // time it matched nothing and every case below took the fallback.
    it.each([
      [
        'a renderer/sleeve refusal (singular key — the common one)',
        { calculatedField: 'session_key' },
        "Calculated field 'session_key': SUM(DISTINCT ...) reads the joined source 'orders'. " +
          'Only COUNT(DISTINCT ...) can be de-duplicated over a joined Data Mart — drop the ' +
          "DISTINCT, or compute this part on the calculated field's own Data Mart",
      ],
      [
        'a joined Data Mart’s calculated column, reachable with a bare projection',
        { dataMartId: 'dm1', joinedCalculatedColumns: ['session_key'] },
        '`session_key` mixes its own Data Mart and a joined one in one aggregation.',
      ],
      [
        'composeMetricsOnly’s no-userId guard (plural key)',
        { calculatedFields: ['session_key'] },
        'The calculated field [session_key] read from a joined Data Mart, which cannot be ' +
          "validated without the saving user's identity",
      ],
    ])(
      'maps %s to its own refusal, not the generic fallback',
      async (_case, errorDetails: Record<string, unknown>, reason: string) => {
        const err = new BusinessViolationException(reason, errorDetails);
        facade.queryDataMart.mockRejectedValue(err);

        const result = await tool.handler(
          { data_mart_id: 'dm1', fields: ['session_key', 'orders__amount'] },
          AUTH_CTX as never
        );

        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error_code: 'calculated_field_not_supported',
        });
        const msg = (result.structuredContent as { message?: string }).message ?? '';
        // The refusal's own reason survives — it is the only text that says WHY.
        expect(msg).toContain(reason.replace(/\.$/, ''));
        expect(msg).not.toContain('.. Drop');
        // Unnameable = unfixable: the offending field must be named for the agent to act.
        expect(msg).toContain('session_key');
        expect(msg).toContain('do not re-fetch the schema');
        expect(msg).not.toContain('Verify the field names');
      }
    );

    it('maps BadRequestException with FILTER_COLUMN_UNKNOWN → field_not_found', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: { errors: [{ code: 'FILTER_COLUMN_UNKNOWN', column: 'bad_col' }] },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'field_not_found' });
    });

    it('maps INVALID_OPERATOR_FOR_TYPE → invalid_operator listing the operators that fit', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            {
              code: 'INVALID_OPERATOR_FOR_TYPE',
              column: 'revenue',
              type: 'FLOAT',
              operator: 'contains',
            },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['revenue'],
          filters: [{ field: 'revenue', operator: 'contains', value: '1' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_operator' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain("'contains'");
      expect(msg).toContain("'revenue'");
      expect(msg).toContain('FLOAT');
      // Lists the operators a number field DOES accept…
      expect(msg).toContain('between');
      expect(msg).toContain('gte');
      // …and steers away from a schema re-fetch loop.
      expect(msg).toContain('do not re-fetch the schema');
      expect(msg).not.toContain('contains, ');
    });

    it('reports ALL validation-error families in one response (no round-trip per class)', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            {
              code: 'INVALID_OPERATOR_FOR_TYPE',
              column: 'revenue',
              type: 'FLOAT',
              operator: 'contains',
            },
            { code: 'AGGREGATION_FUNCTION_NOT_ALLOWED_FOR_FIELD', column: 'name', function: 'SUM' },
            { code: 'SORT_COLUMN_NOT_SELECTED', column: 'ts' },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['revenue'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      // error_code = highest-priority family (shared-mapper order), message carries every family.
      expect(result.structuredContent).toMatchObject({ error_code: 'field_not_selected' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain("'contains'");
      expect(msg).toContain('SUM(name)');
      expect(msg).toContain('missing from "fields"');
      expect(msg).toContain('ts');
    });

    it('translates internal relative_date back to the MCP preset names in the error', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            {
              code: 'INVALID_OPERATOR_FOR_TYPE',
              column: 'session_time',
              type: 'TIME',
              operator: 'relative_date',
            },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['session_time'],
          filters: [{ field: 'session_time', operator: 'this_week' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_operator' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      // The caller's vocabulary, not the internal operator name.
      expect(msg).not.toContain("'relative_date'");
      expect(msg).toContain('this_week');
      expect(msg).toContain('in_last_n_days');
      expect(msg).toContain("'session_time'");
    });

    it('explains a boolean VALUE on a non-boolean field instead of naming is_true', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            {
              code: 'INVALID_OPERATOR_FOR_TYPE',
              column: 'utm_source',
              type: 'STRING',
              operator: 'is_true',
            },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['utm_source'],
          filters: [{ field: 'utm_source', operator: 'eq', value: true }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      // Points at the VALUE (the real problem), not at an operator the caller never sent.
      expect(msg).toContain('boolean true/false value');
      expect(msg).toContain("'utm_source'");
      expect(msg).not.toContain("operator 'is_true'");
    });

    it('maps boolean eq with a non-boolean value → value guidance, not an operator list', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            {
              code: 'INVALID_OPERATOR_FOR_TYPE',
              column: 'active',
              type: 'BOOLEAN',
              operator: 'eq',
            },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['active'],
          filters: [{ field: 'active', operator: 'eq', value: 'true' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_operator' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain("'active'");
      expect(msg).toContain('boolean true or false');
    });

    it('maps DATE_TRUNC_REQUIRES_DATE_COLUMN and TIMEZONE_REQUIRES_TIMESTAMP → invalid_date_bucket', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            { code: 'DATE_TRUNC_REQUIRES_DATE_COLUMN', column: 'channel', type: 'STRING' },
            { code: 'DATE_TRUNC_TIMEZONE_REQUIRES_TIMESTAMP', column: 'day', type: 'DATE' },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['channel', 'day'],
          date_buckets: [
            { field: 'channel', unit: 'MONTH' },
            { field: 'day', unit: 'DAY', time_zone: 'Europe/Kyiv' },
          ],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_date_bucket' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain("'channel'");
      expect(msg).toContain('not a date/timestamp');
      expect(msg).toContain("'day'");
      expect(msg).toContain('remove time_zone');
      expect(msg).toContain('do not re-fetch the schema');
    });

    it('maps DATE_TRUNC_INVALID_TIMEZONE and COLUMN_IS_AGGREGATED → invalid_date_bucket', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            { code: 'DATE_TRUNC_INVALID_TIMEZONE', column: 'ts', timeZone: 'Kyiv' },
            { code: 'DATE_TRUNC_COLUMN_IS_AGGREGATED', column: 'ts2' },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        { data_mart_id: 'dm1', fields: ['ts', 'ts2'] },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_date_bucket' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain("'Kyiv' is not a valid IANA time zone");
      expect(msg).toContain('both aggregated and date-bucketed');
    });

    it('passes an in filter through to the facade (natively supported)', async () => {
      facade.queryDataMart.mockResolvedValue({
        columns: ['channel'],
        columnMetadata: [{ name: 'channel', displayName: 'Channel' }],
        rows: [['fb']],
        returnedRows: 1,
        truncated: false,
        totals: null,
        dataMart: { id: 'dm1', title: 'Orders' },
      });

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['channel'],
          filters: [{ field: 'channel', operator: 'in', value: ['fb', 'google'] }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBeFalsy();
      expect(facade.queryDataMart.mock.calls[0][0]).toEqual(
        expect.objectContaining({
          filterConfig: [
            { column: 'channel', operator: 'in', value: ['fb', 'google'], placement: 'post-join' },
          ],
        })
      );
    });

    it('rejects an in filter with an empty array via a clear invalid_input-style error', async () => {
      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['channel'],
          filters: [{ field: 'channel', operator: 'in', value: [] }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('non-empty array');
    });

    it('maps PRE_JOIN_FILTERS_REQUIRE_JOINED_DATA_MART → slices_not_applicable (move to filters)', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: { errors: [{ code: 'PRE_JOIN_FILTERS_REQUIRE_JOINED_DATA_MART' }] },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['channel'],
          slices: [{ field: 'channel', operator: 'eq', value: 'fb' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'slices_not_applicable' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('filters');
    });

    it('rejects an aggregation function not advertised by the tool (STRING_AGG) at schema parse → invalid_input', async () => {
      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['name'],
          aggregations: [{ field: 'name', function: 'STRING_AGG' as never }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_input' });
      expect((result.structuredContent as { message?: string }).message).toContain(
        'aggregations.0.function'
      );
    });

    it('maps AGGREGATION_COLUMN_NOT_SELECTED → field_not_selected (structural, names the column, no schema re-fetch)', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: { errors: [{ code: 'AGGREGATION_COLUMN_NOT_SELECTED', column: 'revenue' }] },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['ts'],
          aggregations: [{ field: 'revenue', function: 'SUM' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'field_not_selected' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('revenue');
      expect(msg).toContain('"fields"');
      expect(msg).not.toContain('get_data_mart_details_by_id');
    });

    it('maps DATE_TRUNC_COLUMN_NOT_SELECTED → field_not_selected (bucket field not in fields)', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: { errors: [{ code: 'DATE_TRUNC_COLUMN_NOT_SELECTED', column: 'ts' }] },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['revenue'],
          date_buckets: [{ field: 'ts', unit: 'MONTH' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'field_not_selected' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('ts');
    });

    it('maps INVALID_OPERATOR_FOR_TYPE on a slice → invalid_operator with pre-join guidance', async () => {
      // A slice runs pre-join, so the validator checks the operator against the field's RAW type
      // (STRING here) and carries an aliasPath. The tool must point the model at `sliceType`.
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            {
              code: 'INVALID_OPERATOR_FOR_TYPE',
              column: 'ga__campaign_name',
              type: 'STRING',
              operator: 'gt',
              aliasPath: 'ga',
            },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['ga__campaign_name'],
          slices: [{ field: 'ga__campaign_name', operator: 'gt', value: 1 }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'invalid_operator' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('ga__campaign_name');
      expect(msg).toMatch(/sliceType|pre-join/i);
    });

    it('maps ProjectOperationBlockedException (BI_PROJECT_NOT_ACTIVE) → project_inactive', async () => {
      facade.queryDataMart.mockRejectedValue(
        new ProjectOperationBlockedException([ProjectBlockedReason.BI_PROJECT_NOT_ACTIVE])
      );

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'project_inactive' });
    });

    it('maps ProjectOperationBlockedException (OVERDRAFT_LIMIT_EXCEEDED) → insufficient_credits', async () => {
      facade.queryDataMart.mockRejectedValue(
        new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
      );

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        error_code: 'insufficient_credits',
        message:
          'This OWOX Data Marts project has reached its credit limit. Upgrade your plan to get more credits: https://app.owox.com/ui/p1/pricing',
      });
    });

    it('names no Pricing page without a license key', async () => {
      appEditionConfig.getPricingUrl.mockReturnValueOnce(null as never);
      facade.queryDataMart.mockRejectedValue(
        new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
      );

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect((result.structuredContent as { message?: string }).message).toBe(
        'This OWOX Data Marts project has reached its credit limit. Upgrade your plan to get more credits.'
      );
    });

    it('maps ProjectOperationBlockedException (LICENSE_REQUIRED) → restricted with its reason', async () => {
      const blocked = new ProjectOperationBlockedException([ProjectBlockedReason.LICENSE_REQUIRED]);
      facade.queryDataMart.mockRejectedValue(blocked);

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        error_code: 'restricted',
        message: blocked.message,
      });
      expect(blocked.message).toContain('LICENSE_KEY');
    });

    it('prioritizes insufficient_credits over project_inactive when both reasons are present', async () => {
      facade.queryDataMart.mockRejectedValue(
        new ProjectOperationBlockedException([
          ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED,
          ProjectBlockedReason.BI_PROJECT_NOT_ACTIVE,
        ])
      );

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'insufficient_credits' });
    });

    it('passes the who-can-fix message of an unavailable Storage Credential through', async () => {
      const message =
        "This Storage's Credential is disabled. A Credential maintainer can enable it on the Credentials page.";
      facade.queryDataMart.mockRejectedValue(
        new StorageCredentialUnavailableException(message, false)
      );

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        error_code: 'storage_credential_unavailable',
        message,
      });
    });

    it('passes the setting-up message of a new OWOX Storage through, so the agent waits', async () => {
      const error = new OwoxStorageSettingUpException();
      facade.queryDataMart.mockRejectedValue(error);

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toEqual({
        error_code: 'storage_setting_up',
        message: error.message,
      });
    });

    it('routes unknown errors to a sanitized query_failed — never forwards the raw message', async () => {
      facade.queryDataMart.mockRejectedValue(
        new Error('Syntax error near SELECT revenue FROM `secret_project.dataset` at [1:42]')
      );

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'query_failed' });
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).not.toContain('secret_project');
      expect(text).not.toContain('SELECT revenue');
    });

    it('maps source-access BusinessViolationException → permission_denied without leaking titles/identity', async () => {
      const err = new BusinessViolationException(
        'Cannot build report SQL, user "Jane Doe <jane@corp.com>" is missing access to data marts: "Restricted Revenue"',
        { userId: 'u1', deniedDataMartIds: ['dm9'], deniedAliasPaths: ['orders'] }
      );
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'permission_denied' });
      expect(result.structuredContent).not.toHaveProperty('error_scope');
      const text = (result.content?.[0] as { text: string }).text;
      expect(text).not.toContain('Restricted Revenue');
      expect(text).not.toContain('jane@corp.com');
      expect(text).not.toContain('Jane Doe');
    });

    it('maps AGGREGATION_FUNCTION_NOT_ALLOWED_FOR_FIELD → aggregation_not_allowed (names field+function, no schema re-fetch)', async () => {
      const err = new BadRequestException({
        message: 'Output controls validation failed',
        details: {
          errors: [
            {
              code: 'AGGREGATION_FUNCTION_NOT_ALLOWED_FOR_FIELD',
              column: 'revenue',
              function: 'P95',
            },
          ],
        },
      });
      facade.queryDataMart.mockRejectedValue(err);

      const result = await tool.handler(
        {
          data_mart_id: 'dm1',
          fields: ['revenue'],
          aggregations: [{ field: 'revenue', function: 'P95' }],
        },
        AUTH_CTX as never
      );

      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error_code: 'aggregation_not_allowed' });
      const msg = (result.structuredContent as { message?: string }).message ?? '';
      expect(msg).toContain('P95(revenue)');
      expect(msg).not.toContain('get_data_mart_details_by_id');
    });

    it('surfaces UnsupportedOperatorError via instanceof (not error.name)', () => {
      const err = new UnsupportedOperatorError('in');
      expect(err instanceof UnsupportedOperatorError).toBe(true);
      expect(err instanceof Error).toBe(true);
    });

    it('surfaces UnsupportedAggregationError via instanceof (not error.name)', () => {
      const err = new UnsupportedAggregationError('BOGUS');
      expect(err instanceof UnsupportedAggregationError).toBe(true);
      expect(err instanceof Error).toBe(true);
    });
  });
});

describe('QueryDataMartTool on the real query path', () => {
  it('maps an unavailable Storage Credential raised while resolving the key, unwrapped', async () => {
    const message =
      "This Storage's Credential lost Google authorization. A Credential maintainer can reconnect it on the Credentials page.";
    const unavailable = new StorageCredentialUnavailableException(message, true);
    const credentialsResolver = { resolve: jest.fn().mockRejectedValue(unavailable) };
    const reader = new BigQueryReportReader(
      new BigQueryApiAdapterFactory(credentialsResolver as never),
      {} as never,
      new BigQueryReportHeadersGenerator(),
      credentialsResolver as never
    );
    const storage = {
      id: 'storage-1',
      projectId: 'p1',
      type: DataStorageType.GOOGLE_BIGQUERY,
      config: { projectId: 'my-project' },
    };
    const dataMart = {
      id: 'dm1',
      projectId: 'p1',
      status: DataMartStatus.PUBLISHED,
      storage,
      definitionType: DataMartDefinitionType.SQL,
      definition: { sqlQuery: 'SELECT 1 AS f1' },
      schema: {
        type: 'bigquery-data-mart-schema',
        fields: [{ name: 'f1', type: 'STRING', mode: 'NULLABLE', status: 'CONNECTED' }],
      },
    };
    const service = new QueryDataMartService(
      { getByIdAndProjectId: jest.fn().mockResolvedValue(dataMart) } as never,
      {
        compose: jest.fn().mockResolvedValue({ sql: 'SELECT 1 AS f1', params: [] }),
        inlineStaticSql: jest.fn(),
      } as never,
      { resolve: jest.fn().mockResolvedValue(reader) } as never,
      { computeTotals: jest.fn().mockResolvedValue(null) } as never,
      { resolveForSql: jest.fn(() => new Promise(() => undefined)) } as never,
      { recordMcpQueryRun: jest.fn() } as never,
      { canAccess: jest.fn().mockResolvedValue(true) } as never,
      { verifyCanPerformOperations: jest.fn().mockResolvedValue(undefined) } as never
    );
    const facade = new McpDataMartsFacadeImpl(
      {} as never,
      {} as never,
      {} as never,
      service,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    const tool = new QueryDataMartTool(
      facade,
      { update: jest.fn() } as never,
      { getPublicOrigin: () => 'https://app.owox.com' } as never,
      { hasDataMartReports: jest.fn().mockResolvedValue(false) } as never,
      { getPricingUrl: () => null } as never
    );

    await expect(
      facade.queryDataMart({
        projectId: 'p1',
        userId: 'u1',
        roles: ['admin'],
        dataMartId: 'dm1',
        fields: ['f1'],
        limit: 10,
      })
    ).rejects.toBe(unavailable);
    const result = await tool.handler({ data_mart_id: 'dm1', fields: ['f1'] }, AUTH_CTX as never);

    expect(credentialsResolver.resolve).toHaveBeenCalledWith(storage);
    expect(result.structuredContent).toEqual({
      error_code: 'storage_credential_unavailable',
      message,
    });
  });
});
