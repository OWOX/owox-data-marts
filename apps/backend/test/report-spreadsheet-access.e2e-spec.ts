import { INestApplication } from '@nestjs/common';
import type { IdpProvider, Payload } from '@owox/idp-protocol';
import {
  AUTH_HEADER,
  closeTestApp,
  createTestApp,
  ReportBuilder,
  setupPublishedDataMart,
} from '@owox/test-utils';
import * as supertest from 'supertest';
import { DataDestinationType } from '../src/data-marts/data-destination-types/enums/data-destination-type.enum';
import { GoogleSheetsApiAdapterFactory } from '../src/data-marts/data-destination-types/google-sheets/adapters/google-sheets-api-adapter.factory';
import { ProjectMemberDto } from '../src/idp/dto/domain/project-member.dto';
import { IdpProjectionsFacade } from '../src/idp/facades/idp-projections.facade';
import {
  boundDestinationCredentialId,
  createServiceAccountCredential,
} from './fixtures/destination-credentials';

const VIEWER_AUTH_HEADER = { 'x-owox-authorization': 'viewer-token' };

const COLLEAGUE_AUTH_HEADER = { 'x-owox-authorization': 'colleague-token' };

const ADMIN_PAYLOAD: Payload = {
  userId: '0',
  email: 'admin@localhost',
  roles: ['admin'],
  fullName: 'Admin',
  projectId: '0',
};
const VIEWER_PAYLOAD: Payload = {
  userId: '2',
  email: 'viewer@localhost',
  roles: ['viewer'],
  fullName: 'Business User',
  projectId: '0',
};
const COLLEAGUE_PAYLOAD: Payload = {
  ...VIEWER_PAYLOAD,
  userId: '3',
  email: 'colleague@localhost',
  fullName: 'Colleague',
};
const resolvePayload = (token: string) => {
  if (token.startsWith('viewer')) return VIEWER_PAYLOAD;
  return token.startsWith('colleague') ? COLLEAGUE_PAYLOAD : ADMIN_PAYLOAD;
};

const OWNER_GRANT = { type: 'user', role: 'owner', emailAddress: 'owner@example.com' };
const VIEWER_GRANT = { type: 'user', role: 'writer', emailAddress: 'viewer@localhost' };

interface FakeSpreadsheet {
  sheets: { properties: { sheetId: number; title: string } }[];
}

/** Google with two spreadsheets: `foreign` belongs to somebody else, `shared` is shared with the viewer. */
function fakeGoogle() {
  const grants: Record<string, object[]> = {
    foreign: [OWNER_GRANT],
    shared: [OWNER_GRANT, VIEWER_GRANT],
  };
  const google = { grants, deletedSheetIds: [] as number[], driveCapable: true };
  const adapter = {
    getSpreadsheet: async (id: string) => ({
      properties: { title: id },
      sheets: [0, 1, 2, 3, 4]
        .filter(sheetId => !google.deletedSheetIds.includes(sheetId))
        .map(sheetId => ({ properties: { sheetId, title: `Sheet ${sheetId}` } })),
    }),
    findSheetByTitle: ({ sheets }: FakeSpreadsheet, title: string) =>
      sheets.find(sheet => sheet.properties.title === title),
    findSheetById: ({ sheets }: FakeSpreadsheet, sheetId: number) =>
      sheets.find(sheet => sheet.properties.sheetId === sheetId),
    listFilePermissions: async (id: string) => grants[id],
    isFileCreatedFor: async () => false,
    // The report.created and report.deleted listeners keep the metadata of the sheet.
    getDeveloperMetadata: async () => [],
    findAllOwoxReportMetadataForSheet: () => [],
    batchUpdate: async () => undefined,
  };
  return Object.assign(google, { adapter });
}

describe('Report spreadsheet access (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;
  let dataMartId: string;
  let dataDestinationId: string;
  let google: ReturnType<typeof fakeGoogle>;

  beforeAll(async () => {
    const testApp = await createTestApp();
    app = testApp.app;
    agent = testApp.agent;

    const expressApp = app.getHttpAdapter().getInstance() as { get(name: string): unknown };
    const idpProvider = expressApp.get('idp') as IdpProvider;
    jest.spyOn(idpProvider, 'introspectToken').mockImplementation(async t => resolvePayload(t));
    jest.spyOn(idpProvider, 'parseToken').mockImplementation(async t => resolvePayload(t));
    jest
      .spyOn(app.get(IdpProjectionsFacade), 'getProjectMembers')
      .mockResolvedValue([
        new ProjectMemberDto('0', 'admin@localhost', 'Admin', undefined, 'admin', true, false),
        new ProjectMemberDto('2', 'viewer@localhost', 'Viewer', undefined, 'viewer', true, false),
        new ProjectMemberDto('3', 'colleague@localhost', 'Colleague', undefined, 'viewer', true),
      ]);
    const factory = app.get(GoogleSheetsApiAdapterFactory);
    jest
      .spyOn(factory, 'createWithDriveScope')
      .mockImplementation(async () => ({ ...google, adapter: google.adapter as never }));
    jest
      .spyOn(factory, 'createForCandidate')
      .mockImplementation(async () => ({ ...google, adapter: google.adapter as never }));
    jest
      .spyOn(factory, 'createFromDestination')
      .mockImplementation(async () => google.adapter as never);

    ({ dataMartId } = await setupPublishedDataMart(agent));
    await agent
      .put(`/api/data-marts/${dataMartId}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForReporting: true, availableForMaintenance: false })
      .expect(204);
    dataDestinationId = await givenDestination(AUTH_HEADER, await givenCredential('0'));
    await agent
      .put(`/api/data-destinations/${dataDestinationId}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForUse: true, availableForMaintenance: false })
      .expect(204);
  }, 120_000);

  beforeEach(() => {
    google = fakeGoogle();
  });

  afterAll(async () => {
    await closeTestApp(app);
  });

  const target = (spreadsheetId: string, sheetId: number) => ({
    type: 'google-sheets-config',
    spreadsheetId,
    sheetId,
  });

  const givenCredential = (ownerId: string): Promise<string> =>
    createServiceAccountCredential(app, {
      projectId: '0',
      title: 'Docs writer',
      ownerIds: [ownerId],
      clientEmail: 'docs-writer@acme-docs.iam.gserviceaccount.com',
    });

  /** A Credential of the admin that the viewer can use but not edit. */
  const givenCredentialSharedForUse = async (): Promise<string> => {
    const credentialId = await givenCredential('0');
    await agent
      .put(`/api/credentials/${credentialId}`)
      .set(AUTH_HEADER)
      .send({ availableForUse: true })
      .expect(200);
    return credentialId;
  };

  const givenDestination = async (
    headers: Record<string, string>,
    credentialId: string
  ): Promise<string> =>
    (
      await agent
        .post('/api/data-destinations')
        .set(headers)
        .send({
          title: 'Sheets',
          type: DataDestinationType.GOOGLE_SHEETS,
          reusableCredentialId: credentialId,
        })
        .expect(201)
    ).body.id;

  const create = (
    headers: Record<string, string>,
    spreadsheetId: string,
    sheetId: number,
    destinationId = dataDestinationId
  ) =>
    agent
      .post('/api/reports')
      .set(headers)
      .send(
        new ReportBuilder()
          .withDataMartId(dataMartId)
          .withDataDestinationId(destinationId)
          .withDestinationConfig(target(spreadsheetId, sheetId))
          .build()
      );

  const givenReport = async (
    headers: Record<string, string>,
    spreadsheetId: string,
    sheetId: number
  ): Promise<string> => (await create(headers, spreadsheetId, sheetId).expect(201)).body.id;

  const updateAsViewer = (
    reportId: string,
    spreadsheetId: string,
    sheetId: number,
    title = 'Test Report'
  ) =>
    agent
      .put(`/api/reports/${reportId}`)
      .set(VIEWER_AUTH_HEADER)
      .send({ title, dataDestinationId, destinationConfig: target(spreadsheetId, sheetId) });

  const storedTarget = async (reportId: string) =>
    (await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER).expect(200)).body
      .destinationConfig;

  const reportIds = async () =>
    (await agent.get(`/api/reports/data-mart/${dataMartId}`).set(AUTH_HEADER).expect(200)).body.map(
      (report: { id: string }) => report.id
    );

  it('refuses a report in the spreadsheet of somebody else and creates nothing', async () => {
    const before = await reportIds();

    const res = await create(VIEWER_AUTH_HEADER, 'foreign', 0);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('viewer@localhost');
    expect(await reportIds()).toEqual(before);
  });

  it('creates nothing while Google Drive is temporarily unavailable', async () => {
    const before = await reportIds();
    google.adapter.listFilePermissions = async () => {
      throw Object.assign(new Error('Backend Error'), { code: 503 });
    };

    const res = await create(VIEWER_AUTH_HEADER, 'foreign', 0);

    expect(res.status).toBe(400);
    expect(res.body.message).toBe(
      'Google Drive is temporarily unavailable, so your access to the spreadsheet cannot be ' +
        'checked. Please try again in a few minutes.'
    );
    expect(await reportIds()).toEqual(before);
  });

  it('creates a report in a spreadsheet that the member can edit', async () => {
    await create(VIEWER_AUTH_HEADER, 'shared', 0).expect(201);
  });

  it('refuses to move a report to the spreadsheet of somebody else', async () => {
    const reportId = await givenReport(VIEWER_AUTH_HEADER, 'shared', 0);

    const res = await updateAsViewer(reportId, 'foreign', 0);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('viewer@localhost');
    expect(await storedTarget(reportId)).toEqual(target('shared', 0));
  });

  it('renames a report whose spreadsheet the member can no longer edit', async () => {
    const reportId = await givenReport(VIEWER_AUTH_HEADER, 'shared', 0);
    google.grants.shared = [OWNER_GRANT];

    const res = await updateAsViewer(reportId, 'shared', 0, 'Renamed');

    expect(res.status).toBe(200);
    expect(res.body.title).toBe('Renamed');
  });

  it('lets a member who can edit the Credential use any spreadsheet of its Google account', async () => {
    await create(AUTH_HEADER, 'foreign', 0).expect(201);
  });

  it("refuses the owner of a Destination on somebody else's Credential", async () => {
    const ownDestinationId = await givenDestination(
      VIEWER_AUTH_HEADER,
      await givenCredentialSharedForUse()
    );

    const res = await create(VIEWER_AUTH_HEADER, 'foreign', 0, ownDestinationId);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('viewer@localhost');
  });

  describe('when the owner of a Destination selects a Credential that they can only use', () => {
    let ownCredentialId: string;
    let sharedCredentialId: string;
    let ownDestinationId: string;

    beforeEach(async () => {
      ownCredentialId = await givenCredential('2');
      sharedCredentialId = await givenCredentialSharedForUse();
      ownDestinationId = await givenDestination(VIEWER_AUTH_HEADER, ownCredentialId);
    });

    const selectSharedCredential = () =>
      agent
        .put(`/api/data-destinations/${ownDestinationId}`)
        .set(VIEWER_AUTH_HEADER)
        .send({ title: 'Sheets', reusableCredentialId: sharedCredentialId });

    it('refuses it for a report in the spreadsheet of somebody else', async () => {
      await create(VIEWER_AUTH_HEADER, 'foreign', 0, ownDestinationId).expect(201);

      const res = await selectSharedCredential();

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('for the report "Test Report"');
      expect(res.body.message).toContain('viewer@localhost');
      expect(await boundDestinationCredentialId(app, ownDestinationId)).toBe(ownCredentialId);
    });

    it('refuses it for a report that they created and then left', async () => {
      const report = await create(VIEWER_AUTH_HEADER, 'foreign', 0, ownDestinationId).expect(201);
      await agent
        .put(`/api/reports/${report.body.id}`)
        .set(VIEWER_AUTH_HEADER)
        .send({
          title: 'Test Report',
          dataDestinationId: ownDestinationId,
          destinationConfig: target('foreign', 0),
          ownerIds: [],
        })
        .expect(200);

      const res = await selectSharedCredential();

      expect(res.status).toBe(400);
      expect(res.body.message).toContain('viewer@localhost');
      expect(await boundDestinationCredentialId(app, ownDestinationId)).toBe(ownCredentialId);
    });

    it('accepts it for a report in a spreadsheet that they can edit', async () => {
      await create(VIEWER_AUTH_HEADER, 'shared', 0, ownDestinationId).expect(201);

      await selectSharedCredential().expect(200);

      expect(await boundDestinationCredentialId(app, ownDestinationId)).toBe(sharedCredentialId);
    });
  });

  describe('when a co-owner of the Destination selects a Credential that they can only use', () => {
    let ownCredentialId: string;
    let sharedCredentialId: string;
    let destinationId: string;

    beforeEach(async () => {
      ownCredentialId = await givenCredential('2');
      sharedCredentialId = await givenCredentialSharedForUse();
      destinationId = await givenDestination(VIEWER_AUTH_HEADER, ownCredentialId);
      await agent
        .put(`/api/data-destinations/${destinationId}`)
        .set(VIEWER_AUTH_HEADER)
        .send({ title: 'Sheets', ownerIds: ['2', '3'] })
        .expect(200);
    });

    const selectAsColleague = () =>
      agent
        .put(`/api/data-destinations/${destinationId}`)
        .set(COLLEAGUE_AUTH_HEADER)
        .send({ title: 'Sheets', reusableCredentialId: sharedCredentialId });

    it('refuses it for a report whose creator cannot edit the spreadsheet', async () => {
      await create(VIEWER_AUTH_HEADER, 'foreign', 0, destinationId).expect(201);

      const res = await selectAsColleague();

      expect(res.status).toBe(400);
      expect(res.body.message).toBe(
        'This Credential cannot be used for a report of another member: Google does not show that ' +
          'they can edit its spreadsheet. Ask a person who can edit the Credential to select it.'
      );
      expect(await boundDestinationCredentialId(app, destinationId)).toBe(ownCredentialId);
    });

    it('accepts it for a report whose creator can edit the spreadsheet', async () => {
      await create(VIEWER_AUTH_HEADER, 'shared', 0, destinationId).expect(201);

      await selectAsColleague().expect(200);

      expect(await boundDestinationCredentialId(app, destinationId)).toBe(sharedCredentialId);
    });
  });

  it("refuses to reconnect a report to the sheet of somebody else's report", async () => {
    const reportId = await givenReport(VIEWER_AUTH_HEADER, 'shared', 0);
    await givenReport(AUTH_HEADER, 'shared', 1);
    google.grants.shared = [OWNER_GRANT];
    await updateAsViewer(reportId, 'shared', 0, 'Sheet 1').expect(200);
    google.deletedSheetIds = [0];

    const res = await agent
      .post(`/api/reports/${reportId}/google-sheets/reconnect-sheet`)
      .set(VIEWER_AUTH_HEADER);

    expect(res.status).toBe(400);
    expect(res.body.message).toContain('viewer@localhost');
    expect(await storedTarget(reportId)).toEqual(target('shared', 0));
  });

  describe('when Google does not show the sharing', () => {
    const OCCUPIED =
      'This sheet already has a report that you cannot change, and OWOX Data Marts cannot confirm ' +
      'that you can edit the spreadsheet. Pick another sheet.';

    beforeEach(() => {
      google.driveCapable = false;
    });

    it("refuses the sheet of somebody else's report, but not another sheet", async () => {
      await givenReport(AUTH_HEADER, 'foreign', 1);

      const occupied = await create(VIEWER_AUTH_HEADER, 'foreign', 1);

      expect(occupied.status).toBe(400);
      expect(occupied.body.message).toBe(OCCUPIED);
      await create(VIEWER_AUTH_HEADER, 'foreign', 2).expect(201);
    });

    it('frees the sheet when the report is deleted', async () => {
      const reportId = await givenReport(AUTH_HEADER, 'foreign', 3);
      await create(VIEWER_AUTH_HEADER, 'foreign', 3).expect(400);

      await agent.delete(`/api/reports/${reportId}`).set(AUTH_HEADER).expect(200);

      await create(VIEWER_AUTH_HEADER, 'foreign', 3).expect(201);
    });

    it("moves a report to the sheet of the member's own report", async () => {
      await givenReport(VIEWER_AUTH_HEADER, 'shared', 3);
      const reportId = await givenReport(VIEWER_AUTH_HEADER, 'shared', 4);

      await updateAsViewer(reportId, 'shared', 3).expect(200);

      expect(await storedTarget(reportId)).toEqual(target('shared', 3));
    });
  });
});
