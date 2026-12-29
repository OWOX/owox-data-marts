import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import {
  AUTH_HEADER,
  closeTestApp,
  createTestApp,
  DataDestinationBuilder,
  DataMartBuilder,
  ReportBuilder,
  StorageBuilder,
} from '@owox/test-utils';
import { DataStorageType } from '../src/data-marts/data-storage-types/enums/data-storage-type.enum';
import { DataDestinationType } from '../src/data-marts/data-destination-types/enums/data-destination-type.enum';
import { DataMartDefinitionValidatorFacade } from '../src/data-marts/data-storage-types/facades/data-mart-definition-validator-facade.service';
import { DataMartSchemaProviderFacade } from '../src/data-marts/data-storage-types/facades/data-mart-schema-provider.facade';

describe('BigQuery report of a Data Mart without an Output Schema (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;

  beforeAll(async () => {
    ({ app, agent } = await createTestApp([
      {
        provide: DataMartDefinitionValidatorFacade,
        useValue: { checkIsValid: async () => undefined },
      },
      {
        provide: DataMartSchemaProviderFacade,
        useValue: {
          getActualDataMartSchema: async () => ({ type: 'bigquery-data-mart-schema', fields: [] }),
        },
      },
    ]));
  }, 120_000);

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('keeps each requested column name one quoted identifier in the generated SQL', async () => {
    const storageId = (
      await agent
        .post('/api/data-storages')
        .set(AUTH_HEADER)
        .send(new StorageBuilder().withType(DataStorageType.GOOGLE_BIGQUERY).build())
    ).body.id;
    const dataMartId = (
      await agent
        .post('/api/data-marts')
        .set(AUTH_HEADER)
        .send(new DataMartBuilder().withStorageId(storageId).build())
    ).body.id;
    await agent
      .put(`/api/data-marts/${dataMartId}/definition`)
      .set(AUTH_HEADER)
      .send({ definitionType: 'TABLE', definition: { fullyQualifiedName: 'proj.ds.events' } });
    expect((await agent.put(`/api/data-marts/${dataMartId}/publish`).set(AUTH_HEADER)).status).toBe(
      200
    );
    const destinationId = (
      await agent
        .post('/api/data-destinations')
        .set(AUTH_HEADER)
        .send(
          new DataDestinationBuilder()
            .withType(DataDestinationType.LOOKER_STUDIO)
            .withCredentials({ type: 'looker-studio-credentials' })
            .build()
        )
    ).body.id;

    const report = await agent
      .post('/api/reports')
      .set(AUTH_HEADER)
      .send({
        ...new ReportBuilder()
          .withDataMartId(dataMartId)
          .withDataDestinationId(destinationId)
          .build(),
        columnConfig: ['x\\', ', (SELECT 1) AS y FROM proj.ds.other --'],
      });
    expect(report.status).toBe(201);

    const res = await agent.get(`/api/reports/${report.body.id}/generated-sql`).set(AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.sql).toContain('`x\\\\`');
    expect(res.body.sql).toContain('`, (SELECT 1) AS y FROM proj`.`ds`.`other --`');
  });
});
