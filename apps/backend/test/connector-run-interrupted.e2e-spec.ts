import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import { DataSource } from 'typeorm';
import { createTestApp, closeTestApp, setupConnectorDataMart, AUTH_HEADER } from '@owox/test-utils';
import { RunType } from '../src/common/scheduler/shared/types';
import { DataMartRun } from '../src/data-marts/entities/data-mart-run.entity';
import { DataMartRunStatus } from '../src/data-marts/enums/data-mart-run-status.enum';
import { DataMartRunType } from '../src/data-marts/enums/data-mart-run-type.enum';

// A restart leaves a connector run INTERRUPTED until the retry sweep resumes the same run.
describe('Interrupted connector run (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;
  let dataMartId: string;
  let runId: string;

  beforeAll(async () => {
    const testApp = await createTestApp();
    app = testApp.app;
    agent = testApp.agent;
    dataMartId = (await setupConnectorDataMart(agent, app)).dataMartId;

    const run = await app.get(DataSource).getRepository(DataMartRun).save({
      dataMartId,
      type: DataMartRunType.CONNECTOR,
      status: DataMartRunStatus.INTERRUPTED,
      runType: RunType.manual,
      definitionRun: null,
    });
    runId = run.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('refuses a new manual run while the interrupted run waits to resume', async () => {
    const res = await agent
      .post(`/api/data-marts/${dataMartId}/manual-run`)
      .set(AUTH_HEADER)
      .send({});

    expect(res.status).toBe(400);
  });

  it('cancels the interrupted run', async () => {
    const res = await agent
      .post(`/api/data-marts/${dataMartId}/runs/${runId}/cancel`)
      .set(AUTH_HEADER);

    expect(res.status).toBe(204);
    const run = await app.get(DataSource).getRepository(DataMartRun).findOneByOrFail({ id: runId });
    expect(run.status).toBe(DataMartRunStatus.CANCELLED);
  });

  it('accepts a new manual run after the cancel', async () => {
    const res = await agent
      .post(`/api/data-marts/${dataMartId}/manual-run`)
      .set(AUTH_HEADER)
      .send({});

    expect(res.status).toBe(201);
  });
});
