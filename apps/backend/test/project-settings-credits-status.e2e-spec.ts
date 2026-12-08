import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import { createTestApp, closeTestApp, AUTH_HEADER } from '@owox/test-utils';

describe('Project credits status (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;

  beforeAll(async () => {
    const testApp = await createTestApp();
    app = testApp.app;
    agent = testApp.agent;
  }, 120_000);

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('answers false when the balance integration is not configured', async () => {
    const res = await agent.get('/api/projects/settings/credits-status').set(AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ creditsUsedUp: false });
  });
});
