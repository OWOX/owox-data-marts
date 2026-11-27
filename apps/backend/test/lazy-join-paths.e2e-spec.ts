import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import { AUTH_HEADER, closeTestApp, createTestApp, setDataMartSchema } from '@owox/test-utils';
import { buildBlendedFieldUnifiedName } from '../src/data-marts/services/blended-field-name';

const DUCKDB_SCHEMA = {
  type: 'duckdb-data-mart-schema',
  fields: ['f0', 'f1'].map(name => ({
    name,
    type: 'BIGINT',
    status: 'CONNECTED',
  })),
};

export interface LazyJoinPathsSeed {
  /** Eight Data Marts, every ordered pair joined: 13,699 join paths from each. */
  dense: { storageId: string; dataMartIds: string[]; aliases: string[] };
  /** Two Data Marts and one relationship: below the join path limit. */
  small: { storageId: string; mainDataMartId: string };
}

async function createPublishedDataMart(
  agent: supertest.Agent,
  app: INestApplication,
  storageId: string,
  title: string
): Promise<string> {
  const created = await agent.post('/api/data-marts').set(AUTH_HEADER).send({ title, storageId });
  expect(created.status).toBe(201);
  const id: string = created.body.id;
  const definition = await agent
    .put(`/api/data-marts/${id}/definition`)
    .set(AUTH_HEADER)
    .send({
      definitionType: 'SQL',
      definition: { sqlQuery: 'SELECT * FROM (VALUES (1, 10), (2, 20), (3, 30)) t(f0, f1)' },
    });
  expect(definition.status).toBe(200);
  const published = await agent.put(`/api/data-marts/${id}/publish`).set(AUTH_HEADER);
  expect(published.status).toBe(200);
  await agent
    .put(`/api/data-marts/${id}/availability`)
    .set(AUTH_HEADER)
    .send({ availableForReporting: true, availableForMaintenance: true });
  await setDataMartSchema(agent, app, id, DUCKDB_SCHEMA);
  return id;
}

async function createDuckDbStorage(agent: supertest.Agent): Promise<string> {
  const storage = await agent.post('/api/data-storages').set(AUTH_HEADER).send({ type: 'DUCKDB' });
  expect(storage.status).toBe(201);
  await agent
    .put(`/api/data-storages/${storage.body.id}/availability`)
    .set(AUTH_HEADER)
    .send({ availableForUse: true, availableForMaintenance: true });
  return storage.body.id;
}

async function relate(
  agent: supertest.Agent,
  sourceId: string,
  targetId: string,
  targetAlias: string
): Promise<void> {
  const res = await agent
    .post(`/api/data-marts/${sourceId}/relationships`)
    .set(AUTH_HEADER)
    .send({
      targetDataMartId: targetId,
      targetAlias,
      joinConditions: [{ sourceFieldName: 'f0', targetFieldName: 'f0' }],
    });
  expect(res.status).toBe(201);
}

export async function seedLazyJoinPaths(
  agent: supertest.Agent,
  app: INestApplication
): Promise<LazyJoinPathsSeed> {
  const denseStorageId = await createDuckDbStorage(agent);
  const aliases = Array.from({ length: 8 }, (_, i) => `dm${i + 1}`);
  const dataMartIds: string[] = [];
  for (const alias of aliases) {
    dataMartIds.push(await createPublishedDataMart(agent, app, denseStorageId, `Dense ${alias}`));
  }
  for (const [i, sourceId] of dataMartIds.entries()) {
    for (const [j, targetId] of dataMartIds.entries()) {
      if (i !== j) await relate(agent, sourceId, targetId, aliases[j]);
    }
  }

  const smallStorageId = await createDuckDbStorage(agent);
  const mainDataMartId = await createPublishedDataMart(agent, app, smallStorageId, 'Small main');
  const joinedDataMartId = await createPublishedDataMart(
    agent,
    app,
    smallStorageId,
    'Small joined'
  );
  await relate(agent, mainDataMartId, joinedDataMartId, 'joined');

  return {
    dense: { storageId: denseStorageId, dataMartIds, aliases },
    small: { storageId: smallStorageId, mainDataMartId },
  };
}

describe('Lazy join paths (e2e)', () => {
  let app: INestApplication;
  let agent: supertest.Agent;
  let duckDataDir: string;
  let seed: LazyJoinPathsSeed;

  beforeAll(async () => {
    duckDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'owox-lazy-join-paths-e2e-'));
    process.env.DUCKDB_DATA_DIR = duckDataDir;
    const testApp = await createTestApp();
    app = testApp.app;
    agent = testApp.agent;
    seed = await seedLazyJoinPaths(agent, app);
  }, 600_000);

  afterAll(async () => {
    await closeTestApp(app);
    fs.rmSync(duckDataDir, { recursive: true, force: true });
    delete process.env.DUCKDB_DATA_DIR;
  });

  const denseMain = () => seed.dense.dataMartIds[0];
  const schemaUrl = (id: string) => `/api/data-marts/${id}/blendable-schema`;

  it('rejects a dense graph without the opt-in', async () => {
    const res = await agent.get(schemaUrl(denseMain())).set(AUTH_HEADER);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('TOO_MANY_JOIN_PATHS');
  });

  it('returns only the first level with the opt-in', async () => {
    const res = await agent.get(`${schemaUrl(denseMain())}?lazyJoinPaths=true`).set(AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.joinPathMode).toBe('lazy');
    expect(res.body.availableSources).toHaveLength(7);
    for (const source of res.body.availableSources) {
      expect(source.depth).toBe(1);
      expect(source.hasChildren).toBe(true);
    }
  });

  it('lists the children of a source', async () => {
    const res = await agent
      .get(`${schemaUrl(denseMain())}/children?path=${seed.dense.aliases[1]}`)
      .set(AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.availableSources).toHaveLength(6);
    for (const source of res.body.availableSources) expect(source.depth).toBe(2);
  });

  it('resolves a depth-3 column name into its path', async () => {
    const [, a, b] = seed.dense.aliases;
    const columnName = buildBlendedFieldUnifiedName(`${a}.${b}.${seed.dense.aliases[3]}`, 'f0');
    const res = await agent
      .post(`${schemaUrl(denseMain())}/resolve`)
      .set(AUTH_HEADER)
      .send({ columnNames: [columnName], aliasPaths: [] });
    expect(res.status).toBe(200);
    expect(res.body.joinPathMode).toBe('lazy');
    expect(res.body.availableSources).toHaveLength(3);
    expect(res.body.blendedFields).toHaveLength(1);
  });

  it('searches the joined fields page by page', async () => {
    const res = await agent.get(`${schemaUrl(denseMain())}/search?q=f1&limit=5`).set(AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.hits.length).toBeGreaterThan(0);
    expect(typeof res.body.nextCursor).toBe('string');
  });

  it('rejects a search shorter than 2 characters', async () => {
    const res = await agent.get(`${schemaUrl(denseMain())}/search?q=f`).set(AUTH_HEADER);
    expect(res.status).toBe(400);
  });

  it('returns the full body plus joinPathMode full on a small graph', async () => {
    const plain = await agent.get(schemaUrl(seed.small.mainDataMartId)).set(AUTH_HEADER);
    const lazy = await agent
      .get(`${schemaUrl(seed.small.mainDataMartId)}?lazyJoinPaths=true`)
      .set(AUTH_HEADER);
    expect(plain.status).toBe(200);
    expect(lazy.status).toBe(200);
    expect(plain.body.joinPathMode).toBeUndefined();
    expect(lazy.body).toEqual({ ...plain.body, joinPathMode: 'full' });
  });
});
