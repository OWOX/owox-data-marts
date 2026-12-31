import type { Payload } from '@owox/idp-protocol';
import { AUTH_HEADER, DataDestinationBuilder, ReportBuilder } from '@owox/test-utils';
import { DataDestinationType } from '../src/data-marts/data-destination-types/enums/data-destination-type.enum';
import { DataMartDefinitionType } from '../src/data-marts/enums/data-mart-definition-type.enum';
import { ProjectMemberDto } from '../src/idp/dto/domain/project-member.dto';
import { IdpProjectionsFacade } from '../src/idp/facades/idp-projections.facade';
import {
  bootHarness,
  closeHarness,
  createSqlMart,
  Harness,
  PROJECT_ID,
} from './utils/joined-models-duckdb.harness';

const EDITOR_AUTH_HEADER = { 'x-owox-authorization': 'editor-token' };

const ref = (title: string, id: string) => `[${title}](dm:${id})`;

const ADMIN: Payload = { userId: '0', email: 'admin@localhost', roles: ['admin'], projectId: '0' };
const EDITOR: Payload = {
  userId: '1',
  email: 'editor@localhost',
  roles: ['editor'],
  projectId: '0',
};

describe('Data Mart definition and its type (e2e)', () => {
  let h: Harness;
  let ordersId: string;
  let sharedId: string;
  let ownId: string;

  const putDefinition = (definitionType: string, definition: object) =>
    h.agent
      .put(`/api/data-marts/${ownId}/definition`)
      .set(EDITOR_AUTH_HEADER)
      .send({ definitionType, definition });

  const ordersQuery = () => `SELECT * FROM ${ref('Orders', ordersId)} p`;

  beforeAll(async () => {
    h = await bootHarness('owox-definition-type-e2e-');

    const idp = (h.app.getHttpAdapter().getInstance() as { get(name: string): unknown }).get(
      'idp'
    ) as { introspectToken(token: string): unknown; parseToken(token: string): unknown };
    const resolvePayload = async (token: string) => (token.startsWith('editor') ? EDITOR : ADMIN);
    jest.spyOn(idp, 'introspectToken').mockImplementation(resolvePayload);
    jest.spyOn(idp, 'parseToken').mockImplementation(resolvePayload);
    jest
      .spyOn(h.app.get(IdpProjectionsFacade), 'getProjectMembers')
      .mockResolvedValue([
        new ProjectMemberDto('0', 'admin@localhost', 'Admin', undefined, 'admin', true, false),
        new ProjectMemberDto('1', 'editor@localhost', 'Editor', undefined, 'editor', true, false),
      ]);

    ordersId = (await createSqlMart(h, 'Orders', "SELECT 'orders-note' AS note")).id;
    await h.agent
      .put(`/api/data-marts/${ordersId}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForReporting: false, availableForMaintenance: false })
      .expect(204);
    sharedId = (await createSqlMart(h, 'Shared', 'SELECT 1 AS n')).id;

    const own = await h.agent
      .post('/api/data-marts')
      .set(EDITOR_AUTH_HEADER)
      .send({ title: 'Own', storageId: h.storageId });
    expect(own.status).toBe(201);
    ownId = own.body.id;
  }, 120_000);

  afterAll(async () => {
    await closeHarness(h);
  });

  it('refuses SQL that references a Data Mart the user cannot use', async () => {
    const res = await putDefinition('SQL', { sqlQuery: ordersQuery() });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('DATA_MART_REFERENCE_ACCESS_DENIED');
  });

  it.each(['TABLE', 'VIEW'])('refuses a sqlQuery saved as %s', async type => {
    const res = await putDefinition(type, { sqlQuery: ordersQuery() });

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('DATA_MART_DEFINITION_TYPE_MISMATCH');
  });

  it('stores only the fields of the definition type', async () => {
    const res = await putDefinition('TABLE', {
      fullyQualifiedName: 'main.t',
      sqlQuery: ordersQuery(),
    });

    expect(res.status).toBe(200);
    const stored = await h.dataMartService.getByIdAndProjectId(ownId, PROJECT_ID);
    expect(stored.definition).toEqual({ fullyQualifiedName: 'main.t' });
  });

  it('does not resolve references of a stored record that is not SQL', async () => {
    expect((await putDefinition('SQL', { sqlQuery: 'SELECT 1 AS n' })).status).toBe(200);
    await h.agent.put(`/api/data-marts/${ownId}/publish`).set(AUTH_HEADER).expect(200);
    await h.agent
      .put(`/api/data-marts/${ownId}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForReporting: true, availableForMaintenance: true })
      .expect(204);
    const destination = await h.agent
      .post('/api/data-destinations')
      .set(AUTH_HEADER)
      .send(
        new DataDestinationBuilder()
          .withType(DataDestinationType.LOOKER_STUDIO)
          .withCredentials({ type: 'looker-studio-credentials' })
          .build()
      );
    expect(destination.status).toBe(201);
    await h.agent
      .put(`/api/data-destinations/${destination.body.id}/availability`)
      .set(AUTH_HEADER)
      .send({ availableForUse: true, availableForMaintenance: true })
      .expect(204);
    const report = await h.agent
      .post('/api/reports')
      .set(AUTH_HEADER)
      .send(
        new ReportBuilder().withDataMartId(ownId).withDataDestinationId(destination.body.id).build()
      );
    expect(report.status).toBe(201);

    const generatedSql = () =>
      h.agent.get(`/api/reports/${report.body.id}/generated-sql`).set(AUTH_HEADER);
    const before = await generatedSql();
    expect(before.status).toBe(200);
    expect(before.body.sql).toContain('SELECT 1 AS n');

    const record = await h.dataMartService.getByIdAndProjectId(ownId, PROJECT_ID);
    record.definitionType = DataMartDefinitionType.TABLE;
    record.definition = { sqlQuery: ordersQuery() };
    await h.dataMartService.save(record);

    const res = await generatedSql();

    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('DATA_MART_REFERENCE_INPUT_SOURCE_MISMATCH');
    expect(JSON.stringify(res.body)).not.toContain('orders-note');
  });

  it('saves SQL that references a shared Data Mart', async () => {
    const res = await putDefinition('SQL', {
      sqlQuery: `SELECT * FROM ${ref('Shared', sharedId)} s`,
    });

    expect(res.status).toBe(200);
  });
});
