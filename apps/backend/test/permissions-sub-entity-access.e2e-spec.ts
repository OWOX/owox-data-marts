import { INestApplication } from '@nestjs/common';
import * as crypto from 'crypto';
import * as supertest from 'supertest';
import {
  createTestApp,
  closeTestApp,
  setupReportPrerequisites,
  AUTH_HEADER,
} from '@owox/test-utils';
import { IdpProjectionsFacade } from '../src/idp/facades/idp-projections.facade';
import { ProjectMemberDto } from '../src/idp/dto/domain/project-member.dto';
import type { IdpProvider, Payload } from '@owox/idp-protocol';

const EDITOR_AUTH_HEADER = { 'x-owox-authorization': 'editor-token' };
const VIEWER_AUTH_HEADER = { 'x-owox-authorization': 'viewer-token' };
const REMOVED_AUTH_HEADER = { 'x-owox-authorization': 'removed-token' };
const DEMOTED_AUTH_HEADER = { 'x-owox-authorization': 'demoted-token' };

const ADMIN_PAYLOAD: Payload = {
  userId: '0',
  email: 'admin@localhost',
  roles: ['admin'],
  fullName: 'Admin',
  projectId: '0',
};
const EDITOR_PAYLOAD: Payload = {
  userId: '1',
  email: 'editor@localhost',
  roles: ['editor'],
  fullName: 'Technical User',
  projectId: '0',
};
const VIEWER_PAYLOAD: Payload = {
  userId: '2',
  email: 'viewer@localhost',
  roles: ['viewer'],
  fullName: 'Business User',
  projectId: '0',
};

function resolvePayload(token: string): Payload {
  if (token.startsWith('viewer')) return VIEWER_PAYLOAD;
  if (token.startsWith('editor')) return EDITOR_PAYLOAD;
  return ADMIN_PAYLOAD;
}

// parseToken keeps the old roles of these two tokens, introspectToken knows the current ones
function introspectPayload(token: string): Payload | null {
  if (token === 'removed-token') return null;
  if (token === 'demoted-token') return { ...ADMIN_PAYLOAD, roles: ['viewer'] };
  return resolvePayload(token);
}

/**
 * Permissions Model: Sub-entity access control.
 *
 * Verifies that Scheduled Triggers, Insights, InsightArtifacts, InsightTemplates,
 * AI Assistant sessions, trigger controllers, and Destination Credential changes
 * enforce parent DataMart / Destination access checks.
 */
describe('Permissions Model Sub-Entity Access Control (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;
  let storageId: string;
  let dataMartId: string;
  let dataDestinationId: string;

  beforeAll(async () => {
    const testApp = await createTestApp();
    app = testApp.app;
    agent = testApp.agent;

    const expressApp = (
      app.getHttpAdapter() as { getInstance(): { get(name: string): unknown } }
    ).getInstance();
    const idpProvider = expressApp.get('idp') as IdpProvider;
    jest
      .spyOn(idpProvider, 'introspectToken')
      .mockImplementation(async token => introspectPayload(token));
    jest.spyOn(idpProvider, 'parseToken').mockImplementation(async token => resolvePayload(token));

    const facade = app.get(IdpProjectionsFacade);
    jest
      .spyOn(facade, 'getProjectMembers')
      .mockResolvedValue([
        new ProjectMemberDto('0', 'admin@localhost', 'Admin', undefined, 'admin', true, false),
        new ProjectMemberDto(
          '1',
          'editor@localhost',
          'Technical User',
          undefined,
          'editor',
          true,
          false
        ),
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

    const prereqs = await setupReportPrerequisites(agent);
    storageId = prereqs.storageId;
    dataMartId = prereqs.dataMartId;
    dataDestinationId = prereqs.dataDestinationId;
  }, 120_000);

  afterAll(async () => {
    await closeTestApp(app);
  });

  // ═══════════════════════════════════════════════════════════════
  // SCHEDULED TRIGGERS — parent DM access
  // ═══════════════════════════════════════════════════════════════

  describe('Scheduled Triggers — Not shared DM blocks access', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/scheduled-triggers → 403 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(403);
    });

    it('POST /api/data-marts/:id/scheduled-triggers → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(EDITOR_AUTH_HEADER)
        .send({ type: 'CONNECTOR_RUN', cronExpression: '0 * * * *', timeZone: 'UTC' });
      expect(res.status).toBe(403);
    });

    it('GET /api/data-marts/:id/scheduled-triggers → 200 for admin', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(AUTH_HEADER);
      expect(res.status).toBe(200);
    });
  });

  describe('Scheduled Triggers — Shared for reporting: can see but not manage', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/scheduled-triggers → 200 for non-owner TU (can see)', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(200);
    });

    it('POST /api/data-marts/:id/scheduled-triggers → 403 for non-owner TU (no maintenance)', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(EDITOR_AUTH_HEADER)
        .send({ type: 'CONNECTOR_RUN', cronExpression: '0 * * * *', timeZone: 'UTC' });
      expect(res.status).toBe(403);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // INSIGHTS — parent DM access
  // ═══════════════════════════════════════════════════════════════

  describe('Insights — Not shared DM blocks access', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/insights → 403 for non-owner TU', async () => {
      const res = await agent.get(`/api/data-marts/${dataMartId}/insights`).set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(403);
    });

    it('POST /api/data-marts/:id/insights → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/insights`)
        .set(EDITOR_AUTH_HEADER)
        .send({ title: 'Should Fail' });
      expect(res.status).toBe(403);
    });

    it('GET /api/data-marts/:id/insights → 200 for admin', async () => {
      const res = await agent.get(`/api/data-marts/${dataMartId}/insights`).set(AUTH_HEADER);
      expect(res.status).toBe(200);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // INSIGHT ARTIFACTS — parent DM access
  // ═══════════════════════════════════════════════════════════════

  describe('Insight Artifacts — Not shared DM blocks access', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/insight-artifacts → 403 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/insight-artifacts`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(403);
    });

    it('POST /api/data-marts/:id/insight-artifacts → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/insight-artifacts`)
        .set(EDITOR_AUTH_HEADER)
        .send({ title: 'Should Fail', sql: 'SELECT 1' });
      expect(res.status).toBe(403);
    });

    it('GET /api/data-marts/:id/insight-artifacts → 200 for admin', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/insight-artifacts`)
        .set(AUTH_HEADER);
      expect(res.status).toBe(200);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // INSIGHT TEMPLATES — parent DM access
  // ═══════════════════════════════════════════════════════════════

  describe('Insight Templates — Not shared DM blocks access', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/insight-templates → 403 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/insight-templates`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(403);
    });

    it('POST /api/data-marts/:id/insight-templates → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/insight-templates`)
        .set(EDITOR_AUTH_HEADER)
        .send({ title: 'Should Fail' });
      expect(res.status).toBe(403);
    });

    it('GET /api/data-marts/:id/insight-templates → 200 for admin', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/insight-templates`)
        .set(AUTH_HEADER);
      expect(res.status).toBe(200);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // AI ASSISTANT — parent DM access
  // ═══════════════════════════════════════════════════════════════

  describe('AI Assistant — Not shared DM blocks access', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/ai-assistant/sessions → 403 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/ai-assistant/sessions?scope=template`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(403);
    });

    it('POST /api/data-marts/:id/ai-assistant/sessions → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/ai-assistant/sessions`)
        .set(EDITOR_AUTH_HEADER)
        .send({ scope: 'template', templateId: '00000000-0000-0000-0000-000000000000' });
      expect(res.status).toBe(403);
    });

    it('GET /api/data-marts/:id/ai-assistant/sessions → 200 for admin', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/ai-assistant/sessions?scope=template`)
        .set(AUTH_HEADER);
      expect(res.status).toBe(200);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // TRIGGER CONTROLLERS — schema-actualize, sql-dry-run
  // ═══════════════════════════════════════════════════════════════

  describe('Trigger controllers — Not shared DM blocks trigger creation', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('POST /api/data-marts/:id/schema-actualize-triggers → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/schema-actualize-triggers`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(403);
    });

    it('POST /api/data-marts/:id/sql-dry-run-triggers → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/sql-dry-run-triggers`)
        .set(EDITOR_AUTH_HEADER)
        .send({ sql: 'SELECT 1' });
      expect(res.status).toBe(403);
    });

    it('POST /api/data-marts/:id/schema-actualize-triggers → success for admin', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/schema-actualize-triggers`)
        .set(AUTH_HEADER);
      expect([200, 201]).toContain(res.status);
    });
  });

  describe('Trigger controllers — a sql-dry-run trigger is visible only to its creator', () => {
    it('GET /api/data-marts/:id/sql-dry-run-triggers/:triggerId/status → 404 for another editor, 200 for the creator', async () => {
      const created = await agent
        .post(`/api/data-marts/${dataMartId}/sql-dry-run-triggers`)
        .set(AUTH_HEADER)
        .send({ sql: 'SELECT 1' });
      expect([200, 201]).toContain(created.status);
      const statusUrl = `/api/data-marts/${dataMartId}/sql-dry-run-triggers/${created.body.triggerId}/status`;

      const asEditor = await agent.get(statusUrl).set(EDITOR_AUTH_HEADER);
      expect(asEditor.status).toBe(404);

      const asCreator = await agent.get(statusUrl).set(AUTH_HEADER);
      expect(asCreator.status).toBe(200);
    });
  });

  describe('Trigger controllers — an insight run result needs access to the Data Mart', () => {
    it('GET …/run-triggers/:triggerId/status → 404 for a member who cannot see the Data Mart, 200 once it is shared', async () => {
      const insightId = crypto.randomUUID();
      const created = await agent
        .post(`/api/data-marts/${dataMartId}/insights/${insightId}/run-triggers`)
        .set(AUTH_HEADER);
      expect([200, 201]).toContain(created.status);
      const statusUrl = `/api/data-marts/${dataMartId}/insights/${insightId}/run-triggers/${created.body.triggerId}/status`;

      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
      try {
        const hidden = await agent.get(statusUrl).set(EDITOR_AUTH_HEADER);
        expect(hidden.status).toBe(404);
        const asCreator = await agent.get(statusUrl).set(AUTH_HEADER);
        expect(asCreator.status).toBe(200);
      } finally {
        await agent
          .put(`/api/data-marts/${dataMartId}/availability`)
          .set(AUTH_HEADER)
          .send({ availableForReporting: true, availableForMaintenance: true });
      }

      const visible = await agent.get(statusUrl).set(EDITOR_AUTH_HEADER);
      expect(visible.status).toBe(200);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // DESTINATION CREDENTIAL — ownership check
  // ═══════════════════════════════════════════════════════════════

  describe('Destination Credential — Not shared blocks changing it', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-destinations/${dataDestinationId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-destinations/${dataDestinationId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: true, availableForMaintenance: true });
    });

    it('PUT /api/data-destinations/:id with reusableCredentialId → 403 for non-owner TU', async () => {
      const res = await agent
        .put(`/api/data-destinations/${dataDestinationId}`)
        .set(EDITOR_AUTH_HEADER)
        .send({ title: 'Not mine', reusableCredentialId: crypto.randomUUID() });
      expect(res.status).toBe(403);
      expect(res.body.message).toBe('You do not have permission to edit this Destination');
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // POSITIVE: Shared for maintenance — TU can access sub-entities
  // ═══════════════════════════════════════════════════════════════

  describe('Shared for maintenance — non-owner TU can access sub-entities', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/scheduled-triggers → 200 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(200);
    });

    it('GET /api/data-marts/:id/insights → 200 for non-owner TU', async () => {
      const res = await agent.get(`/api/data-marts/${dataMartId}/insights`).set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(200);
    });

    it('GET /api/data-marts/:id/insight-artifacts → 200 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/insight-artifacts`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(200);
    });

    it('GET /api/data-marts/:id/insight-templates → 200 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/insight-templates`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(200);
    });

    it('GET /api/data-marts/:id/ai-assistant/sessions → 200 for non-owner TU', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/ai-assistant/sessions?scope=template`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(200);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // POSITIVE: Shared for reporting — BU can see triggers list
  // ═══════════════════════════════════════════════════════════════

  describe('Shared for reporting — BU can see but not manage triggers', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('GET /api/data-marts/:id/scheduled-triggers → 200 for BU (can see)', async () => {
      const res = await agent
        .get(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(VIEWER_AUTH_HEADER);
      expect(res.status).toBe(200);
    });

    it('POST /api/data-marts/:id/scheduled-triggers → 403 for BU (cannot manage)', async () => {
      const res = await agent
        .post(`/api/data-marts/${dataMartId}/scheduled-triggers`)
        .set(VIEWER_AUTH_HEADER)
        .send({ type: 'CONNECTOR_RUN', cronExpression: '0 * * * *', timeZone: 'UTC' });
      expect(res.status).toBe(403);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // STORAGE CREDENTIAL — EDIT on the Storage
  // ═══════════════════════════════════════════════════════════════

  describe('Storage Credential — Not shared blocks selecting a Credential', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-storages/${storageId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-storages/${storageId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: true, availableForMaintenance: true });
    });

    it('PUT /api/data-storages/:id with reusableCredentialId → 403 for non-owner TU', async () => {
      const res = await agent
        .put(`/api/data-storages/${storageId}`)
        .set(EDITOR_AUTH_HEADER)
        .send({ title: 'Storage', config: {}, reusableCredentialId: 'credential-1' });
      expect(res.status).toBe(403);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // PUBLISH DRAFTS TRIGGER — parent Storage access
  // ═══════════════════════════════════════════════════════════════

  describe('PublishDraftsTrigger — Not shared Storage blocks trigger', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-storages/${storageId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-storages/${storageId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: true, availableForMaintenance: true });
    });

    it('POST /api/data-storages/:id/publish-drafts-triggers → 403 for non-owner TU', async () => {
      const res = await agent
        .post(`/api/data-storages/${storageId}/publish-drafts-triggers`)
        .set(EDITOR_AUTH_HEADER);
      expect(res.status).toBe(403);
    });

    it('POST /api/data-storages/:id/publish-drafts-triggers → success for admin', async () => {
      const res = await agent
        .post(`/api/data-storages/${storageId}/publish-drafts-triggers`)
        .set(AUTH_HEADER);
      expect([200, 201]).toContain(res.status);
    });
  });

  // ═══════════════════════════════════════════════════════════════
  // INSIGHT ARTIFACT SQL PREVIEW — parent DM access
  // ═══════════════════════════════════════════════════════════════

  describe('InsightArtifactSqlPreview — Not shared DM blocks trigger', () => {
    beforeAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: false, availableForMaintenance: false });
    });

    afterAll(async () => {
      await agent
        .put(`/api/data-marts/${dataMartId}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it('POST /api/data-marts/:id/insight-artifacts/:artifactId/sql-preview-triggers → 403 for non-owner TU', async () => {
      const res = await agent
        .post(
          `/api/data-marts/${dataMartId}/insight-artifacts/00000000-0000-0000-0000-000000000000/sql-preview-triggers`
        )
        .set(EDITOR_AUTH_HEADER)
        .send({ sql: 'SELECT 1' });
      expect(res.status).toBe(403);
    });
  });

  describe('Trigger controllers — the current role decides, not the role in the token', () => {
    const uuid = '00000000-0000-0000-0000-000000000000';
    const martUrl = () => `/api/data-marts/${dataMartId}`;

    // Rows hold functions: dataMartId is set after it.each builds them
    type Row = [string, () => { url: string; body: object }];
    const triggerPosts: Row[] = [
      [
        'SQL dry run',
        () => ({ url: `${martUrl()}/sql-dry-run-triggers`, body: { sql: 'SELECT 1' } }),
      ],
      [
        'SQL preview',
        () => ({
          url: `${martUrl()}/insight-artifacts/${uuid}/sql-preview-triggers`,
          body: { sql: 'SELECT 1' },
        }),
      ],
      ['insight run', () => ({ url: `${martUrl()}/insights/${uuid}/run-triggers`, body: {} })],
      [
        'insight template run',
        () => ({
          url: `${martUrl()}/insight-templates/${uuid}/run-triggers`,
          body: { type: 'manual' },
        }),
      ],
    ];
    const posts: Row[] = [
      ...triggerPosts,
      [
        'data last updated refresh',
        () => ({
          url: '/api/data-marts/data-last-updated/refresh',
          body: { ids: [dataMartId] },
        }),
      ],
    ];

    beforeAll(async () => {
      await agent
        .put(`${martUrl()}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForReporting: true, availableForMaintenance: true });
    });

    it.each(posts)('POST %s → 401 for a removed member', async (_, request) => {
      const { url, body } = request();
      const res = await agent.post(url).set(REMOVED_AUTH_HEADER).send(body);
      expect(res.status).toBe(401);
    });

    it.each(triggerPosts)('POST %s → 403 for a demoted member', async (_, request) => {
      const { url, body } = request();
      const res = await agent.post(url).set(DEMOTED_AUTH_HEADER).send(body);
      expect(res.status).toBe(403);
    });

    it.each([
      ['insight run', () => `${martUrl()}/insights/${uuid}/run-triggers`],
      ['insight template run', () => `${martUrl()}/insight-templates/${uuid}/run-triggers`],
      ['AI assistant run', () => `${martUrl()}/ai-assistant/run-triggers?sessionId=${uuid}`],
    ])('GET %s list → 401 for a removed member', async (_, url) => {
      const res = await agent.get(url()).set(REMOVED_AUTH_HEADER);
      expect(res.status).toBe(401);
    });

    it.each([
      [
        'SQL dry run',
        () => ({ url: `${martUrl()}/sql-dry-run-triggers`, body: { sql: 'SELECT 1' } }),
      ],
      ['insight run', () => ({ url: `${martUrl()}/insights/${uuid}/run-triggers`, body: {} })],
    ])('GET %s trigger result → 401 for a removed member', async (_, request) => {
      const { url, body } = request();
      const created = await agent.post(url).set(AUTH_HEADER).send(body);
      expect(created.status).toBe(201);

      const res = await agent.get(`${url}/${created.body.triggerId}`).set(REMOVED_AUTH_HEADER);
      expect(res.status).toBe(401);
    });

    it('GET AI helper trigger result → 401 for a removed member', async () => {
      const res = await agent
        .get(`${martUrl()}/ai-helper/triggers/${uuid}`)
        .set(REMOVED_AUTH_HEADER);
      expect(res.status).toBe(401);
    });

    it('GET report generated SQL → 401 for a removed member', async () => {
      const res = await agent.get(`/api/reports/${uuid}/generated-sql`).set(REMOVED_AUTH_HEADER);
      expect(res.status).toBe(401);
    });

    it('POST SQL dry run → 201 for an active editor while shared for maintenance', async () => {
      const res = await agent
        .post(`${martUrl()}/sql-dry-run-triggers`)
        .set(EDITOR_AUTH_HEADER)
        .send({ sql: 'SELECT 1' });
      expect(res.status).toBe(201);
    });
  });
});
