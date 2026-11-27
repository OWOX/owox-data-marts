import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { INestApplication } from '@nestjs/common';
import * as supertest from 'supertest';
import {
  AUTH_HEADER,
  closeTestApp,
  createTestApp,
  DataDestinationBuilder,
  EMAIL_REPORT_DESTINATION_CONFIG,
  setDataMartSchema,
  waitForReportCompletion,
} from '@owox/test-utils';
import { EMAIL_PROVIDER_FACADE } from '../src/common/email/shared/email-provider.facade';
import { DataDestinationType } from '../src/data-marts/data-destination-types/enums/data-destination-type.enum';
import {
  buildBlendedFieldUnifiedName,
  buildJoinedUniqueCountColumnName,
} from '../src/data-marts/services/blended-field-name';

const DUCKDB_SCHEMA = {
  type: 'duckdb-data-mart-schema',
  fields: [
    { name: 'f0', type: 'BIGINT', status: 'CONNECTED', isPrimaryKey: true },
    { name: 'f1', type: 'BIGINT', status: 'CONNECTED' },
  ],
};

interface LazyJoinPathsSeed {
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
    .send({ availableForReporting: true, availableForMaintenance: true })
    .expect(204);
  await setDataMartSchema(agent, app, id, DUCKDB_SCHEMA);
  return id;
}

async function createDuckDbStorage(agent: supertest.Agent): Promise<string> {
  const storage = await agent.post('/api/data-storages').set(AUTH_HEADER).send({ type: 'DUCKDB' });
  expect(storage.status).toBe(201);
  await agent
    .put(`/api/data-storages/${storage.body.id}/availability`)
    .set(AUTH_HEADER)
    .send({ availableForUse: true, availableForMaintenance: true })
    .expect(204);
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

async function seedLazyJoinPaths(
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
    // The default email provider throws on send; the report run below only needs the send to pass.
    const testApp = await createTestApp([
      { provide: EMAIL_PROVIDER_FACADE, useValue: { sendEmail: jest.fn(async () => undefined) } },
    ]);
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

  it('reads the relationship graph one level at a time with the opt-in', async () => {
    const graphUrl = `/api/data-marts/${denseMain()}/relationships/graph`;
    const plain = await agent.get(graphUrl).set(AUTH_HEADER);
    expect(plain.status).toBe(400);
    expect(JSON.stringify(plain.body)).toContain('TOO_MANY_JOIN_PATHS');

    const lazy = await agent.get(`${graphUrl}?lazy=true`).set(AUTH_HEADER);
    expect(lazy.status).toBe(200);
    expect(lazy.body.joinPathMode).toBe('lazy');
    expect(lazy.body.nodes).toHaveLength(7);
    for (const node of lazy.body.nodes) expect(node).toMatchObject({ depth: 1, hasChildren: true });
  });

  it('rejects a repeated query parameter on the join path routes', async () => {
    const [, a, b] = seed.dense.aliases;
    const urls = {
      graph: `/api/data-marts/${denseMain()}/relationships/graph?lazy=true&path=${a}&path=${b}`,
      children: `${schemaUrl(denseMain())}/children?path=${a}&path=${b}`,
      search: `${schemaUrl(denseMain())}/search?q=ab&q=cd`,
    };
    const statuses: Record<string, number> = {};
    for (const [name, url] of Object.entries(urls)) {
      statuses[name] = (await agent.get(url).set(AUTH_HEADER)).status;
    }
    expect(statuses).toEqual({ graph: 400, children: 400, search: 400 });
  });

  it('returns the full body plus joinPathMode full on a small graph', async () => {
    const plain = await agent.get(schemaUrl(seed.small.mainDataMartId)).set(AUTH_HEADER);
    const lazy = await agent
      .get(`${schemaUrl(seed.small.mainDataMartId)}?lazyJoinPaths=true`)
      .set(AUTH_HEADER);
    expect(plain.status).toBe(200);
    expect(lazy.status).toBe(200);
    expect(plain.body.availableSources).toHaveLength(1);
    expect(plain.body.joinPathMode).toBeUndefined();
    expect(lazy.body).toEqual({ ...plain.body, joinPathMode: 'full' });
  });

  it('reads a depth-2 joined column over HTTP Data with totals and the row count', async () => {
    const joined = buildBlendedFieldUnifiedName(
      `${seed.dense.aliases[1]}.${seed.dense.aliases[2]}`,
      'f1'
    );
    const sort = Buffer.from(JSON.stringify([{ column: 'f0', direction: 'asc' }])).toString(
      'base64url'
    );
    const res = await agent
      .get(
        `/api/external/http-data/data-marts/${denseMain()}.ndjson?column=f0` +
          `&column=${encodeURIComponent(joined)}&sort=${sort}&includeTotalRowCount=true`
      )
      .set(AUTH_HEADER);
    expect(res.status).toBe(200);
    const rows = res.text
      .split('\n')
      .filter(line => line.length > 0)
      .map(line => JSON.parse(line));
    expect(rows).toEqual([
      { f0: 1, [joined]: 10 },
      { f0: 2, [joined]: 20 },
      { f0: 3, [joined]: 30 },
    ]);
    expect(res.headers['x-owox-total-row-count']).toBe('3');

    const run = await agent
      .get(`/api/data-marts/${denseMain()}/runs/${res.headers['x-owox-run-id']}`)
      .set(AUTH_HEADER);
    expect(run.body.totals).toEqual({
      'f0 | SUM': 6,
      'f0 | AVG': 2,
      'f0 | MIN': 1,
      'f0 | MAX': 3,
      [`${joined} | SUM`]: 60,
      [`${joined} | AVG`]: 20,
      [`${joined} | MIN`]: 10,
      [`${joined} | MAX`]: 30,
    });
  }, 120_000);

  it('rejects columns=** above the wildcard cap', async () => {
    const res = await agent
      .get(`/api/external/http-data/data-marts/${denseMain()}.ndjson?columns=**`)
      .set(AUTH_HEADER);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('TOO_MANY_WILDCARD_COLUMNS');
  }, 120_000);

  it('previews the main Data Mart of the dense graph', async () => {
    const res = await agent
      .post(`/api/data-marts/${denseMain()}/preview`)
      .set(AUTH_HEADER)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.rowCount).toBe(3);
  }, 120_000);

  describe('a report on the dense graph', () => {
    const joinedColumn = () =>
      buildBlendedFieldUnifiedName(`${seed.dense.aliases[1]}.${seed.dense.aliases[2]}`, 'f1');
    const uniqueCountColumn = () => buildJoinedUniqueCountColumnName(seed.dense.aliases[1]);
    // Every Data Mart holds the same rows and joins on f0, so each main row meets one row per hop.
    const expectedRows = () => [
      { f0: 3, [joinedColumn()]: 30, [uniqueCountColumn()]: 1 },
      { f0: 2, [joinedColumn()]: 20, [uniqueCountColumn()]: 1 },
      { f0: 1, [joinedColumn()]: 10, [uniqueCountColumn()]: 1 },
    ];
    let reportId: string;

    beforeAll(async () => {
      const destination = await agent
        .post('/api/data-destinations')
        .set(AUTH_HEADER)
        .send(
          new DataDestinationBuilder()
            .withType(DataDestinationType.EMAIL)
            .withCredentials({ type: 'email-credentials', to: ['reports@example.com'] })
            .build()
        )
        .expect(201);
      await agent
        .put(`/api/data-destinations/${destination.body.id}/availability`)
        .set(AUTH_HEADER)
        .send({ availableForUse: true, availableForMaintenance: true })
        .expect(204);
      const report = await agent
        .post('/api/reports')
        .set(AUTH_HEADER)
        .send({
          title: 'Dense report',
          dataMartId: denseMain(),
          dataDestinationId: destination.body.id,
          destinationConfig: {
            ...EMAIL_REPORT_DESTINATION_CONFIG,
            templateSource: { type: 'CUSTOM_MESSAGE', config: { messageTemplate: '{{table}}' } },
          },
          columnConfig: ['f0', joinedColumn()],
          sortConfig: [{ column: joinedColumn(), direction: 'desc' }],
          uniqueCountConfig: [seed.dense.aliases[1]],
        });
      expect(report.status).toBe(201);
      reportId = report.body.id;
    }, 120_000);

    it('reads its rows over HTTP Data', async () => {
      const res = await agent
        .get(`/api/external/http-data/reports/${reportId}.ndjson`)
        .set(AUTH_HEADER);
      expect(res.status).toBe(200);
      const rows = res.text
        .split('\n')
        .filter(line => line.length > 0)
        .map(line => JSON.parse(line));
      expect(rows).toEqual(expectedRows());
    }, 120_000);

    it('runs it with the same rows', async () => {
      const before = await agent.get(`/api/reports/${reportId}`).set(AUTH_HEADER).expect(200);
      await agent.post(`/api/reports/${reportId}/run`).set(AUTH_HEADER).expect(201);

      const completed = await waitForReportCompletion({
        agent,
        reportId,
        runsCountBefore: before.body.runsCount,
        timeoutMs: 100_000,
      });
      expect(completed.lastRunStatus).toBe('SUCCESS');

      const runs = await agent.get(`/api/data-marts/${denseMain()}/runs`).set(AUTH_HEADER);
      const run = (runs.body.runs as Array<{ reportId?: string; logs: string[] | null }>).find(
        r => r.reportId === reportId
      );
      const output = (run?.logs ?? [])
        .map(log => JSON.parse(log) as { type: string; output?: string })
        .find(log => log.type === 'output')?.output;
      const dataLines = (output ?? '').trim().split('\n').slice(2);
      expect(dataLines).toEqual(expectedRows().map(row => `| ${Object.values(row).join(' | ')} |`));
    }, 120_000);
  });
});
