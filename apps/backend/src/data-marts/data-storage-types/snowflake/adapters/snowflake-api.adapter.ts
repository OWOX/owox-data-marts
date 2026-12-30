import { Readable } from 'node:stream';
import { Logger } from '@nestjs/common';
import * as snowflake from 'snowflake-sdk';
import { SnowflakeConfig } from '../schemas/snowflake-config.schema';
import { SnowflakeCredentials } from '../schemas/snowflake-credentials.schema';
import { SnowflakeAuthMethod } from '../enums/snowflake-auth-method.enum';
import { SnowflakeQueryMetadata } from '../interfaces/snowflake-query-metadata';
import { SnowflakeQueryExplainJsonResponse } from '../interfaces/snowflake-query-explain-json-response';
import { escapeSnowflakeIdentifier } from '../utils/snowflake-identifier.utils';

export interface SnowflakeQueryOptions {
  dryRun?: boolean;
  queryTimeoutMs?: number;
  signal?: AbortSignal;
  streamResult?: boolean;
}

/**
 * Adapter for Snowflake API operations
 *
 * Connection Management:
 * - Each adapter instance creates a dedicated Snowflake connection
 * - Connection is lazy-loaded on first use via isUp() checks
 * - Connection must be explicitly destroyed via destroy() method
 * - Suitable for current transient-scoped usage pattern
 *
 * Note: Unlike BigQuery/Athena SDKs which provide internal connection pooling,
 * Snowflake SDK requires manual connection management. For high-concurrency
 * scenarios, consider implementing a connection pool at the factory level.
 */
export class SnowflakeApiAdapter {
  public static readonly SNOWFLAKE_QUERY_ERROR_PREFIX = 'Query execution failed:';

  private readonly logger = new Logger(SnowflakeApiAdapter.name);

  private readonly connection: snowflake.Connection;

  /**
   * @param credentials - Snowflake credentials
   * @param config - Snowflake configuration
   * @throws Error if invalid credentials or config are provided
   */
  constructor(credentials: SnowflakeCredentials, config: SnowflakeConfig) {
    snowflake.configure({
      logLevel: 'OFF',
    });
    const connectionOptions: snowflake.ConnectionOptions = {
      account: config.account,
      warehouse: config.warehouse,
      retryTimeout: 10000,
      sfRetryMaxLoginRetries: 1,
      // The driver skips revocation checks by default; ADVISORY connects even if a CRL check fails.
      certRevocationCheckMode: 'ADVISORY',
    };

    if (credentials.authMethod === SnowflakeAuthMethod.PASSWORD) {
      connectionOptions.username = credentials.username;
      connectionOptions.password = credentials.password;
    } else if (credentials.authMethod === SnowflakeAuthMethod.KEY_PAIR) {
      connectionOptions.username = credentials.username;
      connectionOptions.authenticator = 'SNOWFLAKE_JWT';
      connectionOptions.privateKey = credentials.privateKey;
      if (credentials.privateKeyPassphrase) {
        connectionOptions.privateKeyPass = credentials.privateKeyPassphrase;
      }
    }

    this.connection = snowflake.createConnection(connectionOptions);
  }

  /**
   * Connects to Snowflake
   */
  private async connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.connection.connect(err => {
        if (err) {
          reject(new Error(`Failed to connect to Snowflake: ${err.message}`));
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * Destroys the Snowflake connection
   */
  public async destroy(): Promise<void> {
    if (!this.connection || !this.connection.isUp()) {
      return Promise.resolve();
    }

    return new Promise((resolve, reject) => {
      this.connection.destroy(err => {
        if (err) {
          reject(new Error(`Failed to destroy connection: ${err.message}`));
        } else {
          resolve();
        }
      });
    });
  }

  /**
   * Executes a SQL query. `queryTimeoutMs` caps warehouse cost via STATEMENT_TIMEOUT_IN_SECONDS
   * (Snowflake's unit is SECONDS, so the ms budget is rounded up to ≥1s); unset = no change.
   * `signal` (client disconnect/cancel) cancels the running statement immediately so an abandoned
   * query stops billing compute; the cancel surfaces as a rejected promise. Unset = no cancel hook.
   * `rows` holds the full result in memory. With `streamResult` it is unset, and the caller reads
   * the rows from `streamRows` or with `fetchResultsByQueryId`.
   */
  public async executeQuery(
    query: string,
    { dryRun = false, queryTimeoutMs, signal, streamResult = false }: SnowflakeQueryOptions = {}
  ): Promise<{
    queryId: string;
    rows?: Record<string, unknown>[];
    streamRows: () => Readable;
    metadata?: SnowflakeQueryMetadata;
  }> {
    if (!this.connection.isUp()) {
      await this.connect();
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let onAbort: (() => void) | undefined;
      const cleanup = () => {
        settled = true;
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
      };
      const statement = this.connection.execute({
        sqlText: query,
        describeOnly: dryRun,
        streamResult,
        ...(queryTimeoutMs !== undefined
          ? {
              parameters: {
                STATEMENT_TIMEOUT_IN_SECONDS: Math.max(1, Math.ceil(queryTimeoutMs / 1000)),
              },
            }
          : {}),
        complete: (err, stmt, rows) => {
          // A text with several statements first completes a parent statement that has no result.
          if (streamResult && !err && !stmt.getColumns()) return;
          cleanup();
          if (err) {
            reject(
              new Error(
                `${SnowflakeApiAdapter.SNOWFLAKE_QUERY_ERROR_PREFIX} ${err.message}, ${query}`
              )
            );
          } else {
            this.logger.debug(`Query executed: ${query}`);
            if (rows) this.logger.debug(`Query returned ${rows.length} rows`);
            const columns = stmt.getColumns();
            const metadata: SnowflakeQueryMetadata = {
              columns:
                columns?.map(col => ({
                  name: col.getName(),
                  type: col.getType(),
                  nullable: col.isNullable(),
                  precision: col.getPrecision(),
                  scale: col.getScale(),
                })) || [],
            };
            this.logger.debug(`Query metadata: ${JSON.stringify(metadata)}`);
            const queryId = stmt.getQueryId();
            resolve({ queryId, rows, streamRows: () => stmt.streamRows(), metadata });
          }
        },
      });

      // Best-effort warehouse cancel: on abort, cancel the running statement so a gone client stops
      // billing compute. The cancel triggers the complete callback with an error → the promise rejects.
      // `!settled` guards a synchronous complete (would leave a listener attached past resolve).
      if (signal && !settled) {
        onAbort = () => {
          // Guard a driver that throws synchronously on an already-gone statement/connection.
          try {
            statement.cancel(() => undefined);
          } catch {
            /* best-effort cancel */
          }
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  /**
   * Executes a query and returns all rows
   */
  public async executeQueryAndFetchAll(
    query: string,
    options?: { signal?: AbortSignal }
  ): Promise<Record<string, unknown>[]> {
    const { rows } = await this.executeQuery(query, { signal: options?.signal });
    return rows || [];
  }

  /**
   * Executes a dry run query to validate SQL syntax
   * Uses EXPLAIN to validate without executing
   */
  public async executeDryRunQuery(
    query: string,
    options?: { signal?: AbortSignal }
  ): Promise<SnowflakeQueryExplainJsonResponse> {
    const cleanQuery = query.trim().endsWith(';') ? query.trim().slice(0, -1) : query.trim();
    const explainQuery = `EXPLAIN USING JSON (${cleanQuery});`;
    const { streamRows } = await this.executeQuery(explainQuery, {
      signal: options?.signal,
      streamResult: true,
    });
    let plan: Record<string, unknown> | undefined;
    for await (const row of streamRows()) {
      plan = row;
      break; // the plan is one row
    }

    if (!plan) {
      throw new Error('Failed to get explain result');
    }

    const content = plan.content;
    if (typeof content !== 'string') {
      throw new Error('Invalid explain result format');
    }

    this.logger.debug(`Explain result received (${content.length} bytes)`);
    return JSON.parse(content) as SnowflakeQueryExplainJsonResponse;
  }

  /**
   * Checks Snowflake access by running a trivial query (SELECT 1)
   */
  public async checkAccess(): Promise<void> {
    try {
      if (!this.connection.isUp()) {
        await this.connect();
      }
      await this.executeQuery('SELECT 1');
    } catch (e) {
      throw new Error(`Snowflake access error: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /**
   * Gets query status by query ID
   */
  public async getQueryStatus(queryId: string): Promise<'RUNNING' | 'SUCCEEDED' | 'FAILED'> {
    if (!this.connection.isUp()) {
      await this.connect();
    }

    return new Promise((resolve, reject) => {
      this.connection.execute({
        sqlText:
          'SELECT * FROM TABLE(INFORMATION_SCHEMA.QUERY_HISTORY_BY_SESSION()) WHERE QUERY_ID = ?',
        binds: [queryId],
        complete: (err, stmt, rows) => {
          if (err) {
            reject(new Error(`Failed to get query status: ${err.message}`));
            return;
          }

          if (!rows || rows.length === 0) {
            reject(new Error(`Query ${queryId} not found`));
            return;
          }

          const status = rows[0].EXECUTION_STATUS;
          if (status !== 'RUNNING' && status !== 'SUCCEEDED' && status !== 'FAILED') {
            reject(new Error(`Unknown query status: ${status}`));
            return;
          }

          resolve(status);
        },
      });
    });
  }

  /**
   * Gets table schema
   */
  public async getTableSchema(
    databaseName: string,
    schemaName: string,
    tableName: string
  ): Promise<Record<string, unknown>[]> {
    const fullyQualifiedName = `${databaseName}.${schemaName}.${tableName}`;
    const query = `DESCRIBE TABLE ${escapeSnowflakeIdentifier(fullyQualifiedName)}`;
    return this.executeQueryAndFetchAll(query);
  }

  /**
   * Creates a view
   */
  public async createView(viewName: string, query: string): Promise<void> {
    const createViewQuery = `CREATE OR REPLACE VIEW ${escapeSnowflakeIdentifier(viewName)} AS ${query}`;
    await this.executeQuery(createViewQuery, { streamResult: true });
  }

  /**
   * Fetches results from a previous query by queryId using RESULT_SCAN
   */
  public async fetchResultsByQueryId(
    queryId: string,
    offset: number = 0,
    limit: number = 1000
  ): Promise<Record<string, unknown>[]> {
    if (!this.connection.isUp()) {
      await this.connect();
    }

    return new Promise((resolve, reject) => {
      this.connection.execute({
        sqlText: 'SELECT * FROM TABLE(RESULT_SCAN(?)) LIMIT ? OFFSET ?',
        binds: [queryId, limit, offset],
        complete: (err, stmt, rows) => {
          if (err) {
            reject(new Error(`Failed to fetch results: ${err.message}`));
            return;
          }
          resolve(rows || []);
        },
      });
    });
  }
}
