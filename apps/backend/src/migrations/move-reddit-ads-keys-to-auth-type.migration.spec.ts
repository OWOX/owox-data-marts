import 'reflect-metadata';
import { DataSource, QueryRunner } from 'typeorm';
import { ConvertSourceCredentials1793000000000 } from './1793000000000-convert-source-credentials';
import { MoveRedditAdsKeysToAuthType1796774400000 } from './1796774400000-move-reddit-ads-keys-to-auth-type';

const APP = { ClientId: 'app-id', RedirectUri: 'https://example.com/callback' };
const SECRETS = { ClientSecret: 'app-secret', RefreshToken: 'refresh', AccessToken: 'access' };
const REPORT = { UserAgent: 'web:test:1.0', AccountIDs: 'a2_1' };

const ON_OLD_KEY_ROW = { _id: 'row', ...APP, ...REPORT, _secrets_id: 'row-1' };
const REDDIT_CONFIGURATION = [
  { _id: 'inline', ...APP, ...SECRETS, ...REPORT },
  ON_OLD_KEY_ROW,
  // A configuration bound to a Credential keeps no key values.
  { _id: 'bound', ...REPORT },
  { _id: 'connected', ...REPORT, _source_credential_id: 'credential-1' },
  { _id: 'already', ...REPORT, AuthType: { oauth2: { ClientId: 'app-id' } } },
];
const SNAPSHOT = JSON.stringify({
  definitionIds: ['custom-connector', 'github', 'source:RedditAds:default'],
  scopes: [],
});
const JSON_COLUMNS = [
  'definition',
  'credentials',
  'requirementSnapshot',
  'secret',
  'publicMetadata',
  'user',
];

const definitionOf = (name: string, configuration: unknown[]) => ({
  connector: {
    source: { name, configuration, node: 'report', fields: ['date'] },
    storage: { fullyQualifiedName: 'dataset.report' },
  },
});

/** A runner that records its queries and answers every read with no rows. */
function runnerFor(type: string) {
  const query = jest.fn(async () => []);
  const runner = {
    connection: { options: { type } },
    isTransactionActive: true,
    query,
  } as unknown as QueryRunner;
  return { runner, query };
}

describe('MoveRedditAdsKeysToAuthType1796774400000 transaction', () => {
  const startsOf = (query: jest.Mock) =>
    query.mock.calls.filter(([sql]) => sql === 'START TRANSACTION').length;

  it('opens exactly one transaction on MySQL, not a second one in the nested conversion', async () => {
    for (const type of ['mysql', 'mariadb']) {
      const { runner, query } = runnerFor(type);

      await new MoveRedditAdsKeysToAuthType1796774400000().up(runner);

      expect(startsOf(query)).toBe(1);
    }
  });

  it('opens none on SQLite', async () => {
    const { runner, query } = runnerFor('better-sqlite3');

    await new MoveRedditAdsKeysToAuthType1796774400000().up(runner);

    expect(startsOf(query)).toBe(0);
  });
});

describe('MoveRedditAdsKeysToAuthType1796774400000', () => {
  let dataSource: DataSource;
  let runner: QueryRunner;
  const migration = new MoveRedditAdsKeysToAuthType1796774400000();

  const rows = async (table: string) =>
    ((await runner.query(`SELECT * FROM ${table} ORDER BY 1, 2`)) as Record<string, unknown>[]).map(
      row =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            JSON_COLUMNS.includes(key) && typeof value === 'string' ? JSON.parse(value) : value,
          ])
        )
    );
  const configurationOf = async (id: string) =>
    (await rows('data_mart')).find(row => row.id === id)!.definition.connector.source.configuration;
  const oldKeyRow = async (id: string) =>
    (await rows('connector_source_credentials')).find(row => row.id === id)!.credentials;
  const definitionIds = async () =>
    (await rows('credential')).map(({ id, definitionSource, definitionId }) => ({
      id,
      definitionSource,
      definitionId,
    }));
  const everything = async () =>
    Object.fromEntries(
      await Promise.all(
        [
          'data_mart',
          'connector_source_credentials',
          'credential',
          'credential_owners',
          'credential_setup',
          'credential_consumer_binding',
        ].map(async table => [table, await rows(table)])
      )
    );
  const insertCredential = (id: string, definitionSource: string, definitionId: string) =>
    runner.query(
      `INSERT INTO credential (id, projectId, title, definitionSource, definitionId, secret, enabled)
      VALUES (?, 'project-1', ?, ?, ?, '{}', 1)`,
      [id, id, definitionSource, definitionId]
    );
  const bind = (id: string, credentialId: string, consumerId: string, requirementKey: string) =>
    runner.query(
      `INSERT INTO credential_consumer_binding (id, projectId, credentialId, consumerType,
        consumerId, requirementKey, requirementSnapshot, requirementRevision, active)
      VALUES (?, 'project-1', ?, 'connector-config', ?, ?, ?, 'revision-1', 1)`,
      [id, credentialId, consumerId, requirementKey, SNAPSHOT]
    );
  const setRedditConfiguration = (configuration: unknown[]) =>
    runner.query('UPDATE data_mart SET definition = ? WHERE id = ?', [
      JSON.stringify(definitionOf('RedditAds', configuration)),
      'reddit',
    ]);
  /** The shape before 1793000000000: no Credential and no binding. */
  const givenNoCredentials = async () => {
    await runner.query('DELETE FROM credential');
    await runner.query('DELETE FROM credential_consumer_binding');
    await setRedditConfiguration([
      ON_OLD_KEY_ROW,
      {
        _id: 'inline',
        ClientId: 'other-app',
        ClientSecret: 'other-secret',
        RedirectUri: APP.RedirectUri,
        RefreshToken: 'other-refresh',
        ...REPORT,
      },
    ]);
  };
  const redditBindings = async () =>
    (await rows('credential_consumer_binding')).filter(row => row.consumerId === 'reddit');

  beforeEach(async () => {
    dataSource = new DataSource({ type: 'better-sqlite3', database: ':memory:', entities: [] });
    await dataSource.initialize();
    runner = dataSource.createQueryRunner();
    for (const sql of [
      `CREATE TABLE data_mart (id varchar PRIMARY KEY, projectId varchar, title varchar,
        createdAt datetime, definitionType varchar, definition text, deletedAt datetime)`,
      'CREATE TABLE data_mart_technical_owners (data_mart_id varchar, user_id varchar)',
      'CREATE TABLE data_mart_business_owners (data_mart_id varchar, user_id varchar)',
      'CREATE TABLE data_mart_contexts (data_mart_id varchar, context_id varchar)',
      'CREATE TABLE context (id varchar PRIMARY KEY, projectId varchar, deletedAt datetime)',
      `CREATE TABLE connector_source_credentials (id varchar PRIMARY KEY, projectId varchar,
        connectorName varchar, userId varchar, credentials text, user text, expiresAt datetime,
        deletedAt datetime)`,
      `CREATE TABLE credential (id varchar PRIMARY KEY, projectId varchar, title varchar,
        definitionSource varchar, definitionId varchar, secret text, publicMetadata text,
        enabled boolean, availableForUse boolean, availableForMaintenance boolean,
        validationState varchar, createdAt datetime, modifiedAt datetime, deletedAt datetime)`,
      'CREATE TABLE credential_owners (credential_id varchar, user_id varchar)',
      'CREATE TABLE credential_contexts (credential_id varchar, context_id varchar)',
      'CREATE TABLE credential_setup (id varchar PRIMARY KEY, definitionId varchar)',
      `CREATE TABLE credential_consumer_binding (id varchar PRIMARY KEY, projectId varchar,
        credentialId varchar, consumerType varchar, consumerId varchar, requirementKey varchar,
        requirementSnapshot text, requirementRevision varchar, configuredById varchar,
        active boolean, createdAt datetime, modifiedAt datetime)`,
    ]) {
      await runner.query(sql);
    }
    const insertDataMart = (id: string, name: string, configuration: unknown[]) =>
      runner.query(
        `INSERT INTO data_mart (id, projectId, title, createdAt, definitionType, definition)
        VALUES (?, 'project-1', ?, '2026-01-01 00:00:00', 'CONNECTOR', ?)`,
        [id, id, JSON.stringify(definitionOf(name, configuration))]
      );
    await insertDataMart('reddit', 'RedditAds', REDDIT_CONFIGURATION);
    // An unbound configuration that 1793000000000 converts: the Reddit Ads run must leave it.
    await insertDataMart('github', 'GitHub', [{ _id: 'github', _secrets_id: 'row-2' }]);
    await runner.query('INSERT INTO data_mart_technical_owners VALUES (?, ?)', [
      'reddit',
      'user-1',
    ]);
    for (const [id, connectorName, credentials] of [
      ['row-1', 'RedditAds', SECRETS],
      ['row-2', 'GitHub', { AccessToken: 'github-token' }],
    ] as const) {
      await runner.query(
        `INSERT INTO connector_source_credentials (id, projectId, connectorName, credentials)
        VALUES (?, 'project-1', ?, ?)`,
        [id, connectorName, JSON.stringify(credentials)]
      );
    }
    // As OWOX Cloud is after 1793000000000: every Reddit Ads configuration is bound.
    await insertCredential('reddit-credential', 'builtin', 'source:RedditAds:default');
    await insertCredential('github-credential', 'builtin', 'github');
    await insertCredential('external-credential', 'external', 'source:RedditAds:default');
    for (const { _id } of REDDIT_CONFIGURATION) {
      await bind(`reddit-${_id}`, 'reddit-credential', 'reddit', _id);
    }
    await bind('github-binding', 'github-credential', 'other-data-mart', 'github');
    for (const row of [
      ['reddit-setup', 'source:RedditAds:default'],
      ['github-setup', 'github'],
    ]) {
      await runner.query('INSERT INTO credential_setup VALUES (?, ?)', row);
    }
  });

  afterEach(async () => {
    await runner.release();
    await dataSource.destroy();
  });

  it('leaves an old key row of another connector unchanged', async () => {
    const credentials = { ClientId: 'other-connector-app' };
    await runner.query(
      `INSERT INTO connector_source_credentials (id, projectId, connectorName, credentials)
      VALUES ('row-3', 'project-1', 'LinkedInAds', ?)`,
      [JSON.stringify(credentials)]
    );
    await setRedditConfiguration([{ _id: 'row', ...REPORT, _secrets_id: 'row-3' }]);

    await migration.up(runner);

    expect(await oldKeyRow('row-3')).toEqual(credentials);
  });

  it('moves the keys of each Reddit Ads configuration under AuthType.oauth2', async () => {
    await migration.up(runner);

    expect(await configurationOf('reddit')).toEqual([
      { _id: 'inline', ...REPORT, AuthType: { oauth2: { ...APP, ...SECRETS } } },
      { _id: 'row', ...REPORT, _secrets_id: 'row-1', AuthType: { oauth2: APP } },
      { _id: 'bound', ...REPORT, AuthType: { oauth2: {} } },
      {
        _id: 'connected',
        ...REPORT,
        AuthType: { oauth2: { _source_credential_id: 'credential-1' } },
      },
      { _id: 'already', ...REPORT, AuthType: { oauth2: { ClientId: 'app-id' } } },
    ]);
  });

  it('moves the values of an old key row to their AuthType.oauth2 paths', async () => {
    await migration.up(runner);

    expect(await oldKeyRow('row-1')).toEqual({
      'AuthType.oauth2.ClientSecret': 'app-secret',
      'AuthType.oauth2.RefreshToken': 'refresh',
      'AuthType.oauth2.AccessToken': 'access',
    });
  });

  it('converts nothing on a database that 1793000000000 converted, and leaves other connectors', async () => {
    const before = await everything();

    await migration.up(runner);

    const after = await everything();
    expect(after.data_mart.find(row => row.id === 'github')).toEqual(
      before.data_mart.find(row => row.id === 'github')
    );
    expect(await oldKeyRow('row-2')).toEqual({ AccessToken: 'github-token' });
    expect(after.credential_consumer_binding).toEqual(before.credential_consumer_binding);
    expect(after.credential.map(row => row.id)).toEqual(before.credential.map(row => row.id));
    expect(after.credential_owners).toEqual([]);
  });

  it('renames the definition id of built-in Reddit Ads Credentials and their setups', async () => {
    await migration.up(runner);

    expect(await definitionIds()).toEqual([
      {
        id: 'external-credential',
        definitionSource: 'external',
        definitionId: 'source:RedditAds:default',
      },
      { id: 'github-credential', definitionSource: 'builtin', definitionId: 'github' },
      {
        id: 'reddit-credential',
        definitionSource: 'builtin',
        definitionId: 'source:RedditAds:oauth2',
      },
    ]);
    expect(await rows('credential_setup')).toEqual([
      { id: 'github-setup', definitionId: 'github' },
      { id: 'reddit-setup', definitionId: 'source:RedditAds:oauth2' },
    ]);
  });

  it('converts the Reddit Ads keys that 1793000000000 skipped on an upgrade past both', async () => {
    await givenNoCredentials();

    await new ConvertSourceCredentials1793000000000().up(runner);

    expect((await definitionIds()).map(row => row.definitionId)).toEqual(['github']);
    expect(await redditBindings()).toEqual([]);

    await migration.up(runner);

    const credentials = (await rows('credential')).filter(
      row => row.definitionId === 'source:RedditAds:oauth2'
    );
    const credentialOf = async (configId: string) => {
      const binding = (await redditBindings()).find(row => row.requirementKey === configId);
      return credentials.find(row => row.id === binding?.credentialId);
    };
    expect(credentials).toHaveLength(2);
    expect(await credentialOf('row')).toMatchObject({
      secret: { fields: SECRETS },
      publicMetadata: { fields: APP },
    });
    expect(await credentialOf('inline')).toMatchObject({
      secret: { fields: { ClientSecret: 'other-secret', RefreshToken: 'other-refresh' } },
      publicMetadata: { fields: { ClientId: 'other-app', RedirectUri: APP.RedirectUri } },
    });
    expect(await rows('credential_owners')).toEqual(
      credentials.map(row => ({ credential_id: row.id, user_id: 'user-1' }))
    );

    await migration.down(runner);

    // down() keeps them for release N-1, which runs them under the old definition id.
    expect(
      (await rows('credential'))
        .filter(row => credentials.some(converted => converted.id === row.id))
        .map(row => row.definitionId)
    ).toEqual(['source:RedditAds:default', 'source:RedditAds:default']);
    expect(await redditBindings()).toHaveLength(2);
  });

  it('changes nothing when it runs again', async () => {
    await givenNoCredentials();
    await migration.up(runner);
    const once = await everything();

    await migration.up(runner);

    expect(await everything()).toEqual(once);
    expect(await redditBindings()).toHaveLength(2);
  });

  it('down() restores the configurations, old key rows and definition ids', async () => {
    await setRedditConfiguration(REDDIT_CONFIGURATION.filter(item => item._id !== 'already'));
    const before = await everything();

    await migration.up(runner);
    await migration.down(runner);

    expect(await everything()).toEqual(before);
  });

  it('down() gives the release before it its keys at the top level', async () => {
    await migration.down(runner);

    expect((await configurationOf('reddit')).at(-1)).toEqual({
      _id: 'already',
      ...REPORT,
      ClientId: 'app-id',
    });
  });
});
