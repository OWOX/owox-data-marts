import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import {
  createTestApp,
  closeTestApp,
  AUTH_HEADER,
  DataDestinationBuilder,
  ReportBuilder,
  setupReportPrerequisites,
} from '@owox/test-utils';
import type { IdpProvider, Payload } from '@owox/idp-protocol';
import { DataDestinationType } from '../src/data-marts/data-destination-types/enums/data-destination-type.enum';
import { IdpProjectionsFacade } from '../src/idp/facades/idp-projections.facade';
import { ProjectMemberDto } from '../src/idp/dto/domain/project-member.dto';
import { ContextAccessService } from '../src/data-marts/services/context/context-access.service';
import { ProjectRole } from '../src/data-marts/enums/project-role.enum';
import { RoleScope } from '../src/data-marts/enums/role-scope.enum';

// The secret key of a Data Studio Destination goes to every member who can see the
// Destination. A Report shows its Destination to everyone who sees the Report's Data Mart,
// so a Report carries the key only for a member who also sees the Destination.
const VIEWER_AUTH_HEADER = { 'x-owox-authorization': 'viewer-token' };
const PROJECT_ID = '0';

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

// Tests are order-dependent: they walk one Destination from Shared for use to Not shared.
describe('Data Studio Destination secret key (e2e)', () => {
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

    // Only a project member can own a Destination; the Business User creates one below.
    jest
      .spyOn(app.get(IdpProjectionsFacade), 'getProjectMembers')
      .mockResolvedValue([
        new ProjectMemberDto('0', 'admin@localhost', 'Admin', undefined, 'admin', true, false),
        new ProjectMemberDto(
          '2',
          'viewer@localhost',
          'Business User',
          undefined,
          'viewer',
          true,
          false
        ),
      ]);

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

  it('Shared for use: the list shows a non-owner the secret key', async () => {
    const res = await agent.get('/api/data-destinations').set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    const found = res.body.find((item: { id: string }) => item.id === destinationId);
    expect(found).toBeDefined();
    expect(found.credentials.destinationSecretKey).toEqual(expect.any(String));
  });

  it('Shared for use: the Destination itself shows a non-owner the secret key', async () => {
    const res = await agent.get(`/api/data-destinations/${destinationId}`).set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.credentials).toMatchObject({
      type: 'looker-studio-credentials',
      destinationId,
      destinationSecretKey: expect.any(String),
    });
  });

  it('Shared for use: a Report shows a non-owner the secret key', async () => {
    const res = await agent.get(`/api/reports/${reportId}`).set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(res.body.dataDestinationAccess.credentials.destinationSecretKey).toEqual(
      expect.any(String)
    );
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

  it('Owner: a Business User reads the secret key of their own Destination, shared or not', async () => {
    const created = await agent
      .post('/api/data-destinations')
      .set(VIEWER_AUTH_HEADER)
      .send(
        new DataDestinationBuilder()
          .withTitle('Business User Data Studio')
          .withType(DataDestinationType.LOOKER_STUDIO)
          .withCredentials({ type: 'looker-studio-credentials' })
          .build()
      );
    expect(created.status).toBe(201);
    expect(created.body.credentials.destinationSecretKey).toEqual(expect.any(String));

    // Not shared leaves the owner path as the only way to see it.
    await agent
      .put(`/api/data-destinations/${created.body.id}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForUse: false, availableForMaintenance: false })
      .expect(204);

    const res = await agent
      .get(`/api/data-destinations/${created.body.id}`)
      .set(VIEWER_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.credentials.destinationSecretKey).toEqual(
      created.body.credentials.destinationSecretKey
    );
  });

  it('Outside the contexts of a member: a Report shows no secret key', async () => {
    const createContext = async (name: string): Promise<string> => {
      const res = await agent.post('/api/contexts').set(AUTH_HEADER).send({ name });
      expect(res.status).toBe(201);
      return res.body.id;
    };
    const contextAccess = app.get(ContextAccessService);
    const setDestinationContext = (contextId: string) =>
      contextAccess.updateDestinationContexts(destinationId, PROJECT_ID, [contextId], '0', [
        'admin',
      ]);
    const readReport = () => agent.get(`/api/reports/${reportId}`).set(VIEWER_AUTH_HEADER);

    const memberContextId = await createContext('Member context');
    const otherContextId = await createContext('Other context');

    // The Business User keeps the Data Mart and the Report: both stay in their context.
    await agent
      .put(`/api/data-marts/${dataMartId}/contexts`)
      .set(AUTH_HEADER)
      .send({ contextIds: [memberContextId] })
      .expect(200);
    await contextAccess.updateMember('2', PROJECT_ID, {
      role: ProjectRole.VIEWER,
      roleScope: RoleScope.SELECTED_CONTEXTS,
      contextIds: [memberContextId],
    });
    await setAvailability(true, false);

    await setDestinationContext(otherContextId);
    const outside = await readReport();
    expect(outside.status).toBe(200);
    expect(outside.body.dataDestinationAccess.id).toBe(destinationId);
    expect(outside.body.dataDestinationAccess.credentials.destinationSecretKey).toBeUndefined();

    // The same Destination in the context of the member: the key is back.
    await setDestinationContext(memberContextId);
    const inside = await readReport();
    expect(inside.status).toBe(200);
    expect(inside.body.dataDestinationAccess.credentials.destinationSecretKey).toEqual(
      expect.any(String)
    );
  });
});
