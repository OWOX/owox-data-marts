import { MigrationInterface, QueryRunner } from 'typeorm';
import { parsedJson } from '../data-marts/services/storage-credential-conversion/grouping';
import { ConvertSourceCredentials1793000000000 } from './1793000000000-convert-source-credentials';

const CONNECTOR = 'RedditAds';
const FLAT_DEFINITION_ID = 'source:RedditAds:default';
const OAUTH2_DEFINITION_ID = 'source:RedditAds:oauth2';
const KEYS = ['ClientId', 'ClientSecret', 'RedirectUri', 'RefreshToken', 'AccessToken'];
const MOVED = [...KEYS, '_source_credential_id'];

type Config = Record<string, unknown>;

interface SourceDefinition {
  connector?: { source?: { name?: unknown; configuration?: unknown } };
}

/** Reddit Ads reads its keys from AuthType.oauth2 now: its configurations, old key rows and Credentials follow. */
export class MoveRedditAdsKeysToAuthType1796774400000 implements MigrationInterface {
  public readonly name = 'MoveRedditAdsKeysToAuthType1796774400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    // DDL of an earlier migration in this run commits the runner's transaction on MySQL; reopen one.
    if (
      queryRunner.isTransactionActive &&
      ['mysql', 'mariadb'].includes(queryRunner.connection.options.type)
    ) {
      await queryRunner.query('START TRANSACTION');
    }
    const secretsIds = await rewriteConfigurations(queryRunner, toAuthType);
    await moveOldKeyPaths(queryRunner, secretsIds, key => `'$.${key}'`, oauth2Path);
    await renameDefinitionId(queryRunner, FLAT_DEFINITION_ID, OAUTH2_DEFINITION_ID);
    // On an upgrade past both migrations, 1793000000000 ran before the move and skipped these keys.
    await new ConvertSourceCredentials1793000000000(CONNECTOR).up(queryRunner);
  }

  // Credentials that up() converted stay, as in 1793000000000: release N-1 runs them as source:RedditAds:default.
  public async down(queryRunner: QueryRunner): Promise<void> {
    const secretsIds = await rewriteConfigurations(queryRunner, fromAuthType);
    await moveOldKeyPaths(queryRunner, secretsIds, oauth2Path, key => `'$.${key}'`);
    await renameDefinitionId(queryRunner, OAUTH2_DEFINITION_ID, FLAT_DEFINITION_ID);
  }
}

async function rewriteConfigurations(
  queryRunner: QueryRunner,
  rewrite: (config: Config) => boolean
): Promise<string[]> {
  const rows: { id: string; definition: unknown }[] = await queryRunner.query(
    `SELECT id, definition FROM data_mart
    WHERE definitionType = 'CONNECTOR' AND INSTR(CAST(definition AS CHAR), '"${CONNECTOR}"') > 0`
  );
  const secretsIds = new Set<string>();
  for (const row of rows) {
    let definition: SourceDefinition | null;
    try {
      definition = parsedJson(row.definition) as SourceDefinition | null;
    } catch {
      // A definition that does not parse does not run either.
      continue;
    }
    const source = definition?.connector?.source;
    if (source?.name !== CONNECTOR || !Array.isArray(source.configuration)) continue;
    let changed = false;
    for (const config of source.configuration as unknown[]) {
      if (!isRecord(config)) continue;
      if (typeof config._secrets_id === 'string') secretsIds.add(config._secrets_id);
      changed = rewrite(config) || changed;
    }
    if (changed) {
      await queryRunner.query('UPDATE data_mart SET definition = ? WHERE id = ?', [
        JSON.stringify(definition),
        row.id,
      ]);
    }
  }
  return [...secretsIds];
}

function toAuthType(config: Config): boolean {
  const authType = isRecord(config.AuthType) ? config.AuthType : {};
  if (isRecord(authType.oauth2)) return false;
  const oauth2: Config = {};
  for (const key of MOVED) {
    if (!Object.hasOwn(config, key)) continue;
    oauth2[key] = config[key];
    delete config[key];
  }
  config.AuthType = { ...authType, oauth2 };
  return true;
}

function fromAuthType(config: Config): boolean {
  const authType = config.AuthType;
  if (!isRecord(authType) || !isRecord(authType.oauth2)) return false;
  const { oauth2, ...rest } = authType;
  Object.assign(config, oauth2);
  if (Object.keys(rest).length > 0) config.AuthType = rest;
  else delete config.AuthType;
  return true;
}

function oauth2Path(key: string): string {
  return `'$."AuthType.oauth2.${key}"'`;
}

/** A run puts each value of an old key row at the configuration path that its key spells. */
async function moveOldKeyPaths(
  queryRunner: QueryRunner,
  ids: readonly string[],
  from: (key: string) => string,
  to: (key: string) => string
): Promise<void> {
  for (const id of ids) {
    for (const key of KEYS) {
      await queryRunner.query(
        `UPDATE connector_source_credentials
        SET credentials = JSON_REMOVE(JSON_SET(credentials, ${to(key)}, credentials->>${from(key)}), ${from(key)})
        WHERE id = ? AND LOWER(connectorName) = 'redditads' AND credentials->>${from(key)} IS NOT NULL AND credentials->>${to(key)} IS NULL`,
        [id]
      );
    }
  }
}

/** A binding's requirementSnapshot stays: a Source binding resolves by its key alone. */
async function renameDefinitionId(queryRunner: QueryRunner, from: string, to: string) {
  await queryRunner.query(
    `UPDATE credential SET definitionId = ? WHERE definitionSource = 'builtin' AND definitionId = ?`,
    [to, from]
  );
  await queryRunner.query('UPDATE credential_setup SET definitionId = ? WHERE definitionId = ?', [
    to,
    from,
  ]);
}

function isRecord(value: unknown): value is Config {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
