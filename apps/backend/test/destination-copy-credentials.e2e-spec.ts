import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import {
  createTestApp,
  closeTestApp,
  AUTH_HEADER,
  ReportBuilder,
  setupReportPrerequisites,
} from '@owox/test-utils';
import type { IdpProvider, Payload } from '@owox/idp-protocol';

// Copy Credentials on a Destination, as docs/project/ownership-and-sharing.md describes it:
// owners, admins and members of a Destination shared for maintenance read its secret key;
// a member who can only see or use the Destination gets every other field. A Report
// applies the same rule to the Destination it shows.
const VIEWER_AUTH_HEADER = { 'x-owox-authorization': 'viewer-token' };

const PAYLOADS: Record<'admin' | 'viewer', Payload> = {
  admin: {
    userId: '0',
    email: 'admin@localhost',
    roles: ['admin'],
    fullName: 'Admin',
    projectId: '0',
  },
  viewer: {
    userId: '2',
    email: 'viewer@localhost',
    roles: ['viewer'],
    fullName: 'Business User',
    projectId: '0',
  },
};

function resolvePayload(token: string): Payload {
  return token.startsWith('viewer') ? PAYLOADS.viewer : PAYLOADS.admin;
}

// Tests are order-dependent: they walk one Destination through the sharing states.
describe('Destination Copy Credentials access (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;
  let dataMartId: string;
  let destinationId: string;
  let reportId: string;

  const setAvailability = (availableForUse: boolean, availableForMaintenance: boolean) =>
    agent
      .put(`/api/data-destinations/${destinationId}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForUse, availableForMaintenance })
      .expect(204);

  beforeAll(async () => {
    const testApp = await createTestApp();
    app = testApp.app;
    agent = testApp.agent;

    const expressApp = (
      app.getHttpAdapter() as { getInstance(): Express.Application }
    ).getInstance();
    const idpProvider = expressApp.get('idp') as IdpProvider;
    jest.spyOn(idpProvider, 'introspectToken').mockImplementation(async t => resolvePayload(t));
    jest.spyOn(idpProvider, 'parseToken').mockImplementation(async t => resolvePayload(t));

    // Admin builds the chain: published Data Mart -> Data Studio Destination -> Report.
    const prereqs = await setupReportPrerequisites(agent);
    dataMartId = prereqs.dataMartId;
    destinationId = prereqs.dataDestinationId;

    // The helper shares the Destination for both; a new Destination starts shared for
    // use only, and the walk below begins from that state.
    await setAvailability(true, false);

    await agent
      .put(`/api/data-marts/${dataMartId}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForReporting: true, availableForMaintenance: false })
      .expect(204);

    const reportRes = await agent
      .post('/api/reports')
      .set(AUTH_HEADER)
      .send(
        new ReportBuilder().withDataMartId(dataMartId).withDataDestinationId(destinationId).build()
      );
    expect(reportRes.status).toBe(201);
    reportId = reportRes.body.id;
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  it('Shared for use: the list shows a non-owner the Destination without the secret key', async () => {
    const res = await agent.get('/api/data-destinations').set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    const found = res.body.find((item: { id: string }) => item.id === destinationId);
    expect(found).toBeDefined();
    expect(found.credentials).toMatchObject({ type: 'looker-studio-credentials' });
    expect(found.credentials.destinationSecretKey).toBeUndefined();
  });

  it('Shared for use: the Destination itself shows a non-owner no secret key', async () => {
    const res = await agent.get(`/api/data-destinations/${destinationId}`).set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.credentials).toMatchObject({
      type: 'looker-studio-credentials',
      destinationId,
    });
    expect(res.body.credentials.destinationSecretKey).toBeUndefined();
  });

  it('Shared for use: an admin reads the secret key', async () => {
    const res = await agent.get(`/api/data-destinations/${destinationId}`).set(AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.credentials.destinationSecretKey).toEqual(expect.any(String));
  });

  it('Shared for maintenance: a non-owner reads the secret key', async () => {
    await setAvailability(true, true);

    const res = await agent.get(`/api/data-destinations/${destinationId}`).set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.credentials.destinationSecretKey).toEqual(expect.any(String));
  });

  it('Not shared: a non-owner cannot open the Destination', async () => {
    await setAvailability(false, false);

    const direct = await agent
      .get(`/api/data-destinations/${destinationId}`)
      .set(VIEWER_AUTH_HEADER);
    expect(direct.status).toBe(403);

    const list = await agent.get('/api/data-destinations').set(VIEWER_AUTH_HEADER);
    expect(list.status).toBe(200);
    expect(list.body.find((item: { id: string }) => item.id === destinationId)).toBeUndefined();
  });

  it('Not shared: a Report shows a non-owner its Destination without the secret key', async () => {
    const res = await agent.get(`/api/reports/${reportId}`).set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.dataDestinationAccess).toMatchObject({
      id: destinationId,
      credentials: { type: 'looker-studio-credentials', destinationId },
    });
    expect(res.body.dataDestinationAccess.credentials.destinationSecretKey).toBeUndefined();
  });

  it('Not shared: the report list of a Data Mart follows the same rule', async () => {
    const res = await agent.get(`/api/reports/data-mart/${dataMartId}`).set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    const report = res.body.find((item: { id: string }) => item.id === reportId);
    expect(report).toBeDefined();
    expect(report.dataDestinationAccess.credentials).toMatchObject({
      type: 'looker-studio-credentials',
      destinationId,
    });
    expect(report.dataDestinationAccess.credentials.destinationSecretKey).toBeUndefined();
  });

  it('Not shared: a Report shows an admin the secret key', async () => {
    const res = await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.dataDestinationAccess.credentials.destinationSecretKey).toEqual(
      expect.any(String)
    );
  });
});
