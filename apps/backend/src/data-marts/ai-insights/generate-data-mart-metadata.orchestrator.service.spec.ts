import { GenerateDataMartMetadataOrchestratorService } from './generate-data-mart-metadata.orchestrator.service';
import { DataMartMetadataScope, GenerateDataMartMetadataRequest } from './ai-insights-types';
import { DataMartDefinitionType } from '../enums/data-mart-definition-type.enum';
import { DataMartSchemaFieldStatus } from '../data-storage-types/enums/data-mart-schema-field-status.enum';
import { DataMart } from '../entities/data-mart.entity';

describe('GenerateDataMartMetadataOrchestratorService', () => {
  const METADATA_SAMPLE_ROW_LIMIT = 30;

  const buildSchema = (
    fields: Array<{
      name: string;
      status: DataMartSchemaFieldStatus;
      isHiddenForReporting?: boolean;
      description?: string;
      calculated?: { formula: string; level: 'metric' };
    }>
  ) => ({
    type: 'bigquery-data-mart-schema',
    fields: fields.map(f => ({
      name: f.name,
      type: 'STRING',
      status: f.status,
      isHiddenForReporting: f.isHiddenForReporting ?? false,
      description: f.description,
      ...(f.calculated ? { calculated: f.calculated } : {}),
    })),
  });

  const createService = (schema: unknown, description = 'desc') => {
    const dataMart = {
      id: 'dm-1',
      projectId: 'proj-1',
      definitionType: DataMartDefinitionType.SQL,
      title: 'Test Mart',
      description,
      schema,
    } as unknown as DataMart;

    const dataMartService = {
      actualizeSchemaIfExpired: jest.fn().mockResolvedValue(dataMart),
    };
    const dataMartSampleDataService = {
      sampleColumns: jest.fn().mockResolvedValue({ columns: [], rows: [] }),
    };
    const definitionValidatorFacade = {
      checkIsValid: jest.fn().mockResolvedValue(undefined),
    };
    const generateDataMartMetadataAgent = {
      run: jest.fn().mockResolvedValue({ fields: [] }),
    };

    const service = new GenerateDataMartMetadataOrchestratorService(
      dataMartService as never,
      dataMartSampleDataService as never,
      definitionValidatorFacade as never,
      generateDataMartMetadataAgent as never,
      {} as never,
      {} as never
    );

    return { service, dataMartSampleDataService, generateDataMartMetadataAgent };
  };

  const request: GenerateDataMartMetadataRequest = {
    dataMartId: 'dm-1',
    projectId: 'proj-1',
    scope: DataMartMetadataScope.ALL_FIELD_METADATA,
    useSample: true,
  };

  it('excludes DISCONNECTED fields from the sample query', async () => {
    const schema = buildSchema([
      { name: 'campaign', status: DataMartSchemaFieldStatus.CONNECTED },
      { name: 'country', status: DataMartSchemaFieldStatus.CONNECTED },
      { name: 'clicks', status: DataMartSchemaFieldStatus.CONNECTED },
      { name: 'impressions', status: DataMartSchemaFieldStatus.DISCONNECTED },
    ]);
    const { service, dataMartSampleDataService } = createService(schema);

    await service.run(request);

    expect(dataMartSampleDataService.sampleColumns).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      ['campaign', 'country', 'clicks'],
      undefined,
      METADATA_SAMPLE_ROW_LIMIT
    );
  });

  it('keeps isHiddenForReporting fields in the sample query (AI may still alias/describe them)', async () => {
    const schema = buildSchema([
      { name: 'campaign', status: DataMartSchemaFieldStatus.CONNECTED },
      {
        name: 'internal_id',
        status: DataMartSchemaFieldStatus.CONNECTED,
        isHiddenForReporting: true,
      },
      { name: 'clicks', status: DataMartSchemaFieldStatus.CONNECTED },
    ]);
    const { service, dataMartSampleDataService } = createService(schema);

    await service.run(request);

    expect(dataMartSampleDataService.sampleColumns).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      ['campaign', 'internal_id', 'clicks'],
      undefined,
      METADATA_SAMPLE_ROW_LIMIT
    );
  });

  it('keeps CONNECTED_WITH_DEFINITION_MISMATCH fields in the sample query', async () => {
    const schema = buildSchema([
      { name: 'campaign', status: DataMartSchemaFieldStatus.CONNECTED },
      { name: 'clicks', status: DataMartSchemaFieldStatus.CONNECTED_WITH_DEFINITION_MISMATCH },
    ]);
    const { service, dataMartSampleDataService } = createService(schema);

    await service.run(request);

    expect(dataMartSampleDataService.sampleColumns).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      ['campaign', 'clicks'],
      undefined,
      METADATA_SAMPLE_ROW_LIMIT
    );
  });

  it('excludes a calculated field from the sample query — it has no physical column', async () => {
    const schema = buildSchema([
      { name: 'campaign', status: DataMartSchemaFieldStatus.CONNECTED },
      { name: 'clicks', status: DataMartSchemaFieldStatus.CONNECTED },
      {
        name: 'ctr',
        status: DataMartSchemaFieldStatus.CONNECTED,
        calculated: { formula: 'SUM({{ref field="clicks"}})', level: 'metric' },
      },
    ]);
    const { service, dataMartSampleDataService } = createService(schema);

    await service.run(request);

    expect(dataMartSampleDataService.sampleColumns).toHaveBeenCalledWith(
      'dm-1',
      'proj-1',
      ['campaign', 'clicks'],
      undefined,
      METADATA_SAMPLE_ROW_LIMIT
    );
  });

  it('skips the sample fetch when every field is DISCONNECTED', async () => {
    const schema = buildSchema([
      { name: 'campaign', status: DataMartSchemaFieldStatus.DISCONNECTED },
      { name: 'impressions', status: DataMartSchemaFieldStatus.DISCONNECTED },
    ]);
    const { service, dataMartSampleDataService, generateDataMartMetadataAgent } =
      createService(schema);

    await service.run(request);

    expect(dataMartSampleDataService.sampleColumns).not.toHaveBeenCalled();
    expect(generateDataMartMetadataAgent.run).toHaveBeenCalledWith(
      expect.objectContaining({ sampleColumns: null, sampleRows: null }),
      expect.anything()
    );
  });

  describe('addresses in the AI result', () => {
    const OTHER = '![s](https://other.example/x) [s](https://other.example/x)';

    const generate = async (
      scope: DataMartMetadataScope,
      aiResult: object,
      description?: string,
      fieldDescription?: string
    ) => {
      const schema = buildSchema([
        {
          name: 'cost_usd',
          status: DataMartSchemaFieldStatus.CONNECTED,
          description: fieldDescription,
        },
      ]);
      const { service, generateDataMartMetadataAgent } = createService(schema, description);
      generateDataMartMetadataAgent.run.mockResolvedValue(aiResult);
      return service.run({ ...request, scope, fieldName: 'cost_usd', useSample: false });
    };

    it.each([
      [DataMartMetadataScope.TITLE, { title: 's s' }],
      [DataMartMetadataScope.DESCRIPTION, { description: 's s' }],
      [DataMartMetadataScope.FIELD_ALIAS, { fields: [{ name: 'cost_usd', alias: 's s' }] }],
      [
        DataMartMetadataScope.FIELD_DESCRIPTION,
        { fields: [{ name: 'cost_usd', description: 's s' }] },
      ],
      [DataMartMetadataScope.ALL_FIELD_ALIASES, { fields: [{ name: 'cost_usd', alias: 's s' }] }],
      [
        DataMartMetadataScope.ALL_FIELD_DESCRIPTIONS,
        { fields: [{ name: 'cost_usd', description: 's s' }] },
      ],
      [
        DataMartMetadataScope.ALL_FIELD_METADATA,
        { fields: [{ name: 'cost_usd', alias: 's s', description: 's s' }] },
      ],
    ])(
      'keeps only the text of an unknown image and link for the scope %s',
      async (scope, result) => {
        await expect(
          generate(scope, {
            title: OTHER,
            description: OTHER,
            fields: [{ name: 'cost_usd', alias: OTHER, description: OTHER }],
          })
        ).resolves.toEqual(result);
      }
    );

    it('keeps the image and the link of the current description', async () => {
      const current = '![logo](https://shop.example/l.png) [docs](https://shop.example/docs)';

      await expect(
        generate(
          DataMartMetadataScope.DESCRIPTION,
          { description: `${current} ${OTHER}` },
          `Old text. ${current}`
        )
      ).resolves.toEqual({ description: `${current} s s` });
    });

    it('keeps the image and the link of a current field description', async () => {
      const current = '![unit](https://shop.example/u.png) [docs](https://shop.example/cost)';

      await expect(
        generate(
          DataMartMetadataScope.FIELD_DESCRIPTION,
          { fields: [{ name: 'cost_usd', description: `${current} ${OTHER}` }] },
          undefined,
          `Old text. ${current}`
        )
      ).resolves.toEqual({ fields: [{ name: 'cost_usd', description: `${current} s s` }] });
    });

    it('keeps only the text around a tag with attributes in a title and an alias', async () => {
      const text = '<img src="https://other.example/x"> Sales';

      await expect(generate(DataMartMetadataScope.TITLE, { title: text })).resolves.toEqual({
        title: 'Sales',
      });
      await expect(
        generate(DataMartMetadataScope.FIELD_ALIAS, { fields: [{ name: 'cost_usd', alias: text }] })
      ).resolves.toEqual({ fields: [{ name: 'cost_usd', alias: 'Sales' }] });
    });

    it.each(['Old text.', ''])(
      'keeps a tag in a description when the current one is %j',
      async current => {
        const description = 'Orders of <b class="x">paid</b> plans';
        const fields = [{ name: 'cost_usd', description }];

        await expect(
          generate(DataMartMetadataScope.DESCRIPTION, { description }, current)
        ).resolves.toEqual({ description });
        await expect(
          generate(DataMartMetadataScope.FIELD_DESCRIPTION, { fields }, current)
        ).resolves.toEqual({ fields });
      }
    );

    it('knows the addresses of the sample rows and of the current texts', async () => {
      const site = (name: string) => `www.${name}.example`;
      const field = { name: 'page', type: 'STRING', status: DataMartSchemaFieldStatus.CONNECTED };
      const schema = {
        type: 'bigquery-data-mart-schema',
        fields: [
          { ...field, alias: `Page of ${site('alias')}` },
          { ...field, name: 'event', fields: [{ ...field, description: `On ${site('nested')}` }] },
        ],
      };
      const { service, dataMartSampleDataService, generateDataMartMetadataAgent } = createService(
        schema,
        `Orders of ${site('description')}`
      );
      dataMartSampleDataService.sampleColumns.mockResolvedValue({
        columns: ['page', 'event'],
        rows: [[site('row'), { page: site('record') }]],
      });
      const text =
        ['row', 'record', 'alias', 'nested', 'description'].map(site).join(' ') + ': a_b [EU]';
      const fields = [{ name: 'page', alias: text, description: text }];
      generateDataMartMetadataAgent.run.mockResolvedValue({ fields });

      await expect(service.run(request)).resolves.toEqual({ fields });
    });

    it('does not know an image from a sample row', async () => {
      const { service, dataMartSampleDataService, generateDataMartMetadataAgent } = createService(
        buildSchema([{ name: 'page', status: DataMartSchemaFieldStatus.CONNECTED }])
      );
      const image = '![s](https://other.example/p.png)';
      dataMartSampleDataService.sampleColumns.mockResolvedValue({
        columns: ['page'],
        rows: [[image]],
      });
      generateDataMartMetadataAgent.run.mockResolvedValue({ description: `Orders ${image}` });

      await expect(
        service.run({ ...request, scope: DataMartMetadataScope.DESCRIPTION })
      ).resolves.toEqual({ description: 'Orders s' });
    });

    it('writes no Markdown escapes into a title, an alias and a field description', async () => {
      const text = 'www.other.example: orders_2024 [EU] *';
      const result = '(link removed): orders_2024 [EU] *';

      await expect(generate(DataMartMetadataScope.TITLE, { title: text })).resolves.toEqual({
        title: result,
      });
      await expect(
        generate(DataMartMetadataScope.ALL_FIELD_METADATA, {
          fields: [{ name: 'cost_usd', alias: text, description: text }],
        })
      ).resolves.toEqual({ fields: [{ name: 'cost_usd', alias: result, description: result }] });
    });

    it('does not change a plain alias', async () => {
      const fields = [{ name: 'cost_usd', alias: 'cost_usd' }];

      await expect(generate(DataMartMetadataScope.FIELD_ALIAS, { fields })).resolves.toEqual({
        fields,
      });
    });
  });
});
