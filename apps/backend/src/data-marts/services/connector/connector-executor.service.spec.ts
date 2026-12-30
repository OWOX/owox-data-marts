import { ConfigService } from '@nestjs/config';

// ConnectorRunService (the recovery sweep, exercised below) decorates `run` with
// @Transactional(), which needs an initialized transactional context at import time.
jest.mock('typeorm-transactional', () => ({
  Transactional: () => () => undefined,
}));

import { OwoxEventDispatcher } from '../../../common/event-dispatcher/owox-event-dispatcher';
import { ConnectorMessage } from '../../connector-types/connector-message/schemas/connector-message.schema';
import { ConnectorMessageType } from '../../connector-types/enums/connector-message-type-enum';
import { ConnectorDefinitionService } from './connector-definition.service';

jest.mock('@owox/connectors', () => ({
  Connectors: {
    GoogleSheets: { GoogleSheetsSource: { readsOutputSchemaFieldTypes: true } },
  },
  Core: {
    ConfigDto: jest.fn().mockImplementation(function (this: unknown, data: unknown) {
      Object.assign(this as object, data);
    }),
    EXECUTION_STATUS: {
      IMPORT_IN_PROGRESS: 1,
      CLEANUP_IN_PROGRESS: 2,
      IMPORT_DONE: 3,
      CLEANUP_DONE: 4,
      ERROR: 5,
    },
    GENERATED_REFRESH_TOKEN_CREDENTIAL_FIELD: 'generated_refresh_token',
    MAX_MANUAL_BACKFILL_DAYS: 31,
    EVENT_TYPE: {
      LOG: 'LOG',
      DATA: 'DATA',
      TRACE: 'TRACE',
      ANALYTICS: 'ANALYTICS',
      STATE: 'STATE',
      CONTROL: 'CONTROL',
      CREDENTIALS: 'CREDENTIALS',
    },
    LOG_LEVEL: {
      INFO: 'info',
      WARN: 'warn',
      ERROR: 'error',
    },
    CONTROL_ACTION: {
      STARTED: 'started',
      COMPLETED: 'completed',
      FAILED: 'failed',
      PAUSED: 'paused',
      CANCELLED: 'cancelled',
    },
  },
}));

import { Logger } from '@nestjs/common';

import { CredentialsExpiredException } from '../../exceptions/google-oauth.exceptions';
import { StorageCredentialUnavailableException } from '../../exceptions/storage-credential-unavailable.exception';
import { SourceCredentialUnavailableException } from '../../exceptions/source-credential-unavailable.exception';
import { BusinessViolationException } from '../../../common/exceptions/business-violation.exception';
import { DataMartValidationCode } from '../../data-storage-types/interfaces/data-mart-validator.interface';
import { DATA_MART_ERROR_MESSAGES } from '../../errors/data-mart-error-messages';
import type { CredentialService } from '../../credentials/services/credential.service';
import {
  ConnectorExecutorService,
  MAX_MERGED_RUN_OUTPUT_ENTRIES,
} from './connector-executor.service';
import { ConnectorProcessSpawnerService } from './connector-process-spawner.service';
import { ConnectorStorageConfigService } from './connector-storage-config.service';
import { ConnectorSourceConfigService } from './connector-source-config.service';
import { ConnectorCredentialInjectorService } from './connector-credential-injector.service';
import {
  RUN_ROTATION_LEASE_WAIT_MS,
  SourceCredentialInjectorService,
} from './source-credential-injector.service';
import { ConnectorSourceCredentialsService } from './connector-source-credentials.service';
import { ConnectorOutputCaptureService } from '../../connector-types/connector-message/services/connector-output-capture.service';
import { ConnectorStateService } from '../../connector-types/connector-message/services/connector-state.service';
import { GracefulShutdownService } from '../../../common/scheduler/services/graceful-shutdown.service';
import { SystemTimeService } from '../../../common/scheduler/services/system-time.service';
import { ProjectBillingService } from '../project-billing/project-billing.service';
import { OwoxStorageUsageService } from '../../owox-storage/owox-storage-usage.service';
import { OwoxStorageReadinessService } from '../../owox-storage/owox-storage-readiness.service';
import { DataMartService } from '../data-mart.service';
import { DataMartRunStatus } from '../../enums/data-mart-run-status.enum';
import { DataMartRunType } from '../../enums/data-mart-run-type.enum';
import { DataMart } from '../../entities/data-mart.entity';
import { DataMartRun } from '../../entities/data-mart-run.entity';
import { ProjectBlockedReason } from '../../enums/project-blocked-reason.enum';
import { ConnectorRunService } from './connector-run.service';
import { ConnectorService } from './connector.service';
import { ConnectorRunTriggerService } from './connector-run-trigger.service';
import { DataStorageType } from '../../data-storage-types/enums/data-storage-type.enum';
import { Repository } from 'typeorm';
import { ConnectorLoadReportsService } from '../connector-load-reports.service';
import { ProjectOperationBlockedException } from '../../../common/exceptions/project-operation-blocked.exception';

describe('ConnectorExecutorService', () => {
  const createService = () => {
    const dataMartRunRepository = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation((data: Record<string, unknown>) => data),
      save: jest
        .fn()
        .mockImplementation((entity: Record<string, unknown>) =>
          Promise.resolve({ ...entity, id: 'run-2' })
        ),
    } as unknown as Repository<DataMartRun>;

    // Capture the onMessage callback so spawnConnector can emit connector status messages.
    let capturedOnMessage: ((msg: unknown) => void) | null = null;

    const outputCaptureService = {
      createCapture: jest.fn().mockImplementation((onMessage: (msg: unknown) => void) => {
        capturedOnMessage = onMessage;
        return {
          logCapture: { onStdout: jest.fn(), onStderr: jest.fn() },
          onSpawn: jest.fn(),
        };
      }),
    } as unknown as ConnectorOutputCaptureService;

    const emitSuccessMessage = () => {
      if (capturedOnMessage) {
        capturedOnMessage({
          type: ConnectorMessageType.STATUS,
          status: 3,
          at: new Date().toISOString(),
          toFormattedString: () => 'STATUS: IMPORT_DONE',
        });
      }
    };

    const emitInProgressMessage = () => {
      if (capturedOnMessage) {
        capturedOnMessage({
          type: ConnectorMessageType.STATUS,
          status: 1,
          at: new Date().toISOString(),
          toFormattedString: () => 'STATUS: IMPORT_IN_PROGRESS',
        });
      }
    };

    const emitErrorMessage = () => {
      if (capturedOnMessage) {
        capturedOnMessage({
          type: ConnectorMessageType.ERROR,
          at: new Date().toISOString(),
          error: 'HTTP 429: Too Many Requests',
          toFormattedString: () => '[ERROR] HTTP 429: Too Many Requests',
        });
      }
    };

    const processSpawner = {
      spawnConnector: jest.fn().mockImplementation(() => {
        // Simulate a successful connector run by triggering terminal import status.
        emitSuccessMessage();
        return Promise.resolve();
      }),
    } as unknown as ConnectorProcessSpawnerService;

    const storageConfigService = {
      buildStorageConfig: jest.fn().mockResolvedValue({ toObject: () => ({}) }),
    } as unknown as ConnectorStorageConfigService;

    const sourceConfigService = {
      buildSourceConfig: jest.fn().mockResolvedValue({ toObject: () => ({}) }),
      buildRunConfig: jest.fn().mockReturnValue({ toObject: () => ({}) }),
    } as unknown as ConnectorSourceConfigService;

    const sourceCredentialInjector = {
      resolveBoundConfig: jest.fn().mockResolvedValue(null),
    } as unknown as SourceCredentialInjectorService;

    const credentialInjector = {
      refreshCredentialsForConfig: jest
        .fn()
        .mockImplementation((_p, _c, config) => Promise.resolve(config)),
    } as unknown as ConnectorCredentialInjectorService;

    const connectorStateService = {
      getState: jest.fn().mockResolvedValue(null),
      updateState: jest.fn().mockResolvedValue(undefined),
    } as unknown as ConnectorStateService;

    const gracefulShutdownService = {
      registerActiveProcess: jest.fn(),
      unregisterActiveProcess: jest.fn(),
      isInShutdownMode: jest.fn().mockReturnValue(false),
      updateProcessPid: jest.fn(),
    } as unknown as GracefulShutdownService;

    const systemTimeService = {
      now: jest.fn().mockReturnValue(new Date('2025-01-15')),
    } as unknown as SystemTimeService;

    const eventDispatcher = {
      publishExternal: jest.fn().mockResolvedValue(undefined),
    };

    const projectBilling = {
      verifyCanPerformOperations: jest.fn(),
      registerConnectorRunConsumption: jest.fn().mockResolvedValue(undefined),
    } as unknown as ProjectBillingService;

    const dataMartService = {
      actualizeSchema: jest.fn().mockResolvedValue(undefined),
      updateConnectorSourceFields: jest.fn().mockResolvedValue(true),
    } as unknown as DataMartService;

    const connectorSourceCredentialsService = {
      updateCredentialFields: jest
        .fn()
        .mockResolvedValue({ credentials: { id: 'cred-1' }, updated: true }),
      getCredentialsById: jest.fn().mockResolvedValue(null),
    } as unknown as ConnectorSourceCredentialsService;

    const connectorDefinitionService = {
      tryResolveManifest: jest.fn().mockResolvedValue(null),
    } as unknown as ConnectorDefinitionService;

    const configService = {
      get: jest.fn((_key: string, def: unknown) => def),
    } as unknown as ConfigService;

    const connectorRunTriggerService = {
      createTrigger: jest.fn().mockResolvedValue('trigger-2'),
    } as unknown as ConnectorRunTriggerService;

    const credentialService = {
      updateSecretFields: jest.fn().mockResolvedValue({ updated: true }),
      claimRotation: jest.fn().mockResolvedValue('lease-1'),
      releaseRotation: jest.fn().mockResolvedValue(undefined),
      markRefreshTokenStatic: jest.fn().mockResolvedValue(undefined),
    } as unknown as CredentialService;

    const owoxStorageUsage = {
      assertCanLoad: jest.fn().mockResolvedValue(undefined),
    } as unknown as OwoxStorageUsageService;

    const owoxStorageReadiness = {
      waitUntilReady: jest.fn().mockResolvedValue(undefined),
    } as unknown as OwoxStorageReadinessService;

    const connectorLoadReports = {
      enqueueAfterLoad: jest.fn().mockResolvedValue(undefined),
    } as unknown as ConnectorLoadReportsService;

    const service = new ConnectorExecutorService(
      dataMartRunRepository,
      processSpawner,
      storageConfigService,
      sourceConfigService,
      credentialInjector,
      outputCaptureService,
      connectorStateService,
      gracefulShutdownService,
      systemTimeService,
      eventDispatcher as unknown as OwoxEventDispatcher,
      projectBilling,
      dataMartService,
      connectorDefinitionService,
      connectorSourceCredentialsService,
      configService,
      connectorRunTriggerService,
      credentialService,
      sourceCredentialInjector,
      owoxStorageUsage,
      owoxStorageReadiness,
      connectorLoadReports
    );

    return {
      service,
      connectorLoadReports,
      credentialService,
      owoxStorageUsage,
      owoxStorageReadiness,
      connectorRunTriggerService,
      dataMartRunRepository,
      processSpawner,
      storageConfigService,
      sourceConfigService,
      credentialInjector,
      sourceCredentialInjector,
      outputCaptureService,
      connectorStateService,
      gracefulShutdownService,
      systemTimeService,
      eventDispatcher,
      projectBilling,
      dataMartService,
      connectorDefinitionService,
      emitSuccessMessage,
      emitInProgressMessage,
      connectorSourceCredentialsService,
      emitMessage: (message: unknown) => capturedOnMessage?.(message),
      emitErrorMessage,
      configService,
    };
  };

  const createDataMart = (overrides = {}): DataMart =>
    ({
      id: 'dm-1',
      projectId: 'proj-1',
      definition: {
        connector: {
          source: {
            name: 'TestConnector',
            node: 'test_node',
            fields: ['field1'],
            configuration: [{ _id: 'cfg-1', param: 'val' }],
          },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
      storage: { id: 'storage-1', type: 'GOOGLE_BIGQUERY', config: {} },
      ...overrides,
    }) as unknown as DataMart;

  const createRun = (overrides = {}): DataMartRun =>
    ({
      id: 'run-1',
      dataMartId: 'dm-1',
      status: DataMartRunStatus.RUNNING,
      createdById: 'user-1',
      runType: 'MANUAL',
      ...overrides,
    }) as unknown as DataMartRun;

  const getFirstSourceConfig = (dataMart: DataMart): Record<string, unknown> => {
    const definition = dataMart.definition as {
      connector: { source: { configuration: Array<Record<string, unknown>> } };
    };

    return definition.connector.source.configuration[0];
  };

  it('executes successfully and updates status to SUCCESS', async () => {
    const { service, dataMartRunRepository, projectBilling, eventDispatcher, dataMartService } =
      createService();

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(dataMartRunRepository.update).toHaveBeenCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.RUNNING })
    );
    expect(projectBilling.registerConnectorRunConsumption).toHaveBeenCalled();
    expect(eventDispatcher.publishExternal).toHaveBeenCalled();
    expect(dataMartService.actualizeSchema).toHaveBeenCalledWith('dm-1', 'proj-1');
    const successUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.findIndex(
      ([, update]) => update.status === DataMartRunStatus.SUCCESS
    );
    expect(successUpdate).toBeGreaterThanOrEqual(0);
    // The page refetches the Data Mart when it sees SUCCESS, so the schema must be saved first.
    expect((dataMartService.actualizeSchema as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (dataMartRunRepository.update as jest.Mock).mock.invocationCallOrder[successUpdate]
    );
  });

  const createSheetsDataMart = (overrides = {}) =>
    createDataMart({
      definition: {
        connector: {
          source: {
            name: 'GoogleSheets',
            node: 'sheet',
            fields: ['date'],
            configuration: [{ _id: 'cfg-1', SheetName: 'Growth' }],
          },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
      ...overrides,
    });
  const earlierImportQuery = expect.objectContaining({
    where: expect.objectContaining({ type: 'CONNECTOR' }),
  });

  it('passes the Output Schema to a Google Sheets run without querying earlier runs', async () => {
    const schema = { type: 'bigquery-data-mart-schema', fields: [{ name: 'date', type: 'DATE' }] };
    const { service, sourceConfigService, dataMartRunRepository } = createService();

    await service.executeInBackground(createSheetsDataMart({ schema }), createRun(), null);

    expect((sourceConfigService.buildSourceConfig as jest.Mock).mock.calls[0][6]).toEqual({
      schema,
      hasImportedBefore: false,
    });
    expect(dataMartRunRepository.findOne).not.toHaveBeenCalledWith(earlierImportQuery);
  });

  it('does not query earlier runs for a source that does not read the Output Schema', async () => {
    const { service, sourceConfigService, dataMartRunRepository } = createService();

    await service.executeInBackground(createDataMart({ schema: null }), createRun(), null);

    expect((sourceConfigService.buildSourceConfig as jest.Mock).mock.calls[0][6]).toEqual({
      schema: null,
      hasImportedBefore: false,
    });
    expect(dataMartRunRepository.findOne).not.toHaveBeenCalledWith(earlierImportQuery);
  });

  it('tells a Google Sheets run without an Output Schema whether an earlier import succeeded', async () => {
    for (const earlierImport of [{ id: 'run-0' }, null]) {
      const { service, sourceConfigService, dataMartRunRepository } = createService();
      (dataMartRunRepository.findOne as jest.Mock).mockImplementation(({ where }) =>
        Promise.resolve(where?.type === 'CONNECTOR' ? earlierImport : null)
      );

      await service.executeInBackground(createSheetsDataMart(), createRun(), null);

      expect((sourceConfigService.buildSourceConfig as jest.Mock).mock.calls[0][6]).toEqual({
        schema: null,
        hasImportedBefore: earlierImport !== null,
      });
      expect(dataMartRunRepository.findOne).toHaveBeenCalledWith({
        where: {
          dataMartId: 'dm-1',
          type: 'CONNECTOR',
          status: 'SUCCESS',
          id: expect.objectContaining({ _type: 'not', _value: 'run-1' }),
        },
        select: { id: true },
      });
    }
  });

  it('persists sanitized fields emitted by a successful connector run', async () => {
    const {
      service,
      processSpawner,
      emitMessage,
      emitSuccessMessage,
      dataMartService,
      dataMartRunRepository,
    } = createService();
    const dataMart = createDataMart({
      definition: {
        connector: {
          source: {
            name: 'TestConnector',
            node: 'sheet',
            fields: ['custom_product_type', 'deleted_column'],
            configuration: [{ _id: 'cfg-1', param: 'val' }],
          },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
    });

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.FIELDS_UPDATE,
        at: new Date().toISOString(),
        fields: [
          '_owox_row_number',
          '_owox_imported_at',
          'custom_product_type',
          'custom_product_type',
          'matched_with',
          ' ',
        ],
        toFormattedString: () => '[FIELDS] 6',
      });
      emitSuccessMessage();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(dataMartService.updateConnectorSourceFields).toHaveBeenCalledWith(dataMart, [
      '_owox_row_number',
      '_owox_imported_at',
      'custom_product_type',
      'matched_with',
    ]);
    const successUpdateIndex = (dataMartRunRepository.update as jest.Mock).mock.calls.findIndex(
      ([, update]) => update.status === DataMartRunStatus.SUCCESS
    );
    expect(successUpdateIndex).toBeGreaterThanOrEqual(0);
    expect(
      (dataMartService.updateConnectorSourceFields as jest.Mock).mock.invocationCallOrder[0]
    ).toBeLessThan(
      (dataMartRunRepository.update as jest.Mock).mock.invocationCallOrder[successUpdateIndex]
    );
    expect((dataMartService.actualizeSchema as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      (dataMartRunRepository.update as jest.Mock).mock.invocationCallOrder[successUpdateIndex]
    );
  });

  it('does not persist emitted fields when the connector run fails', async () => {
    const { service, processSpawner, emitMessage, dataMartService } = createService();
    const dataMart = createDataMart({
      definition: {
        connector: {
          source: {
            name: 'TestConnector',
            node: 'sheet',
            fields: ['custom_product_type', 'deleted_column'],
            configuration: [{ _id: 'cfg-1', param: 'val' }],
          },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
    });

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.FIELDS_UPDATE,
        at: new Date().toISOString(),
        fields: ['_owox_row_number', '_owox_imported_at', 'custom_product_type'],
        toFormattedString: () => '[FIELDS] 3',
      });
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(dataMartService.updateConnectorSourceFields).not.toHaveBeenCalled();
  });

  it('keeps the imported run successful and records a warning when field synchronization fails', async () => {
    const {
      service,
      processSpawner,
      emitMessage,
      emitSuccessMessage,
      dataMartService,
      dataMartRunRepository,
    } = createService();
    const dataMart = createDataMart({
      definition: {
        connector: {
          source: {
            name: 'TestConnector',
            node: 'sheet',
            fields: ['existing', 'deleted_column'],
            configuration: [{ _id: 'cfg-1' }],
          },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
    });
    (dataMartService.updateConnectorSourceFields as jest.Mock).mockRejectedValueOnce(
      new Error('database unavailable')
    );
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.FIELDS_UPDATE,
        at: new Date().toISOString(),
        fields: ['_owox_row_number', 'existing'],
        toFormattedString: () => '[FIELDS] 2',
      });
      emitSuccessMessage();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      ([, update]) => update.status === DataMartRunStatus.SUCCESS
    )?.[1];
    expect(finalUpdate).toBeDefined();
    expect(finalUpdate.logs).toEqual(
      expect.arrayContaining([
        expect.stringContaining('source field list could not be synchronized'),
      ])
    );
  });

  it('actualizes schema for DuckDB storage on a successful run', async () => {
    // SP-B2: the DuckDB DataMartSchemaProvider is now registered (see
    // DuckDbDataMartSchemaProvider), so the SP-B1 skip is gone and schema
    // actualization runs unconditionally, DuckDB included, with no spurious
    // ERROR-level log on an otherwise-successful run.
    const { service, dataMartService } = createService();
    const errorSpy = jest.spyOn(Logger.prototype, 'error');

    const duckDbDataMart = createDataMart({
      storage: { type: DataStorageType.DUCKDB, config: {} },
    });
    await service.executeInBackground(duckDbDataMart, createRun(), null);

    expect(dataMartService.actualizeSchema).toHaveBeenCalledWith('dm-1', 'proj-1');
    expect(errorSpy).not.toHaveBeenCalled();

    errorSpy.mockRestore();
  });

  // One trace per request filled the run's log buffer on a long run, and the buffer keeps
  // what came first, so the analytics the load status adds up were dropped.
  it('keeps the analytics that arrive after thousands of request traces', async () => {
    const { service, dataMartRunRepository, processSpawner, emitSuccessMessage, emitMessage } =
      createService();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      for (let i = 0; i < MAX_MERGED_RUN_OUTPUT_ENTRIES + 10; i++) {
        emitMessage({
          type: ConnectorMessageType.LOG,
          at: new Date().toISOString(),
          message: '[TRACE] http_response {"records":1}',
          eventType: 'TRACE',
          toFormattedString: () => '[TRACE] http_response',
        } as never);
      }
      emitMessage({
        type: ConnectorMessageType.LOG,
        at: new Date().toISOString(),
        message: '[ANALYTICS] rows_written=250',
        eventType: 'ANALYTICS',
        toFormattedString: () => '[ANALYTICS] rows_written=250',
      } as never);
      emitSuccessMessage();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      ([, update]) => update.status === DataMartRunStatus.SUCCESS
    )?.[1];
    expect(finalUpdate.logs.join('\n')).toContain('rows_written=250');
    expect(finalUpdate.logs.length).toBeLessThan(MAX_MERGED_RUN_OUTPUT_ENTRIES);
  });

  it('keeps a run SUCCESS when an ERROR line arrives alongside IMPORT_DONE', async () => {
    // The engine withholds IMPORT_DONE whenever an account or a node really failed, so an
    // ERROR next to it is something the run survived: a raw stderr line such as a short
    // link that did not resolve, or a source logging an error it then skipped. main
    // decided the status the same way.
    const {
      service,
      dataMartRunRepository,
      processSpawner,
      projectBilling,
      emitSuccessMessage,
      emitMessage,
    } = createService();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.ERROR,
        at: new Date().toISOString(),
        error: 'Failed to resolve short link https://bit.ly/x: fetch failed',
        toFormattedString: () =>
          '[ERROR] Failed to resolve short link https://bit.ly/x: fetch failed',
      });
      emitSuccessMessage();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    // The terminal write is guarded so a concurrently committed cancel wins, hence the
    // criteria object rather than a bare id.
    expect(dataMartRunRepository.update).toHaveBeenLastCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.SUCCESS })
    );
    expect(projectBilling.registerConnectorRunConsumption).toHaveBeenCalled();
  });

  it('keeps a run SUCCESS when a recovered-from warning is logged alongside IMPORT_DONE', async () => {
    // A WARNING is how the engine reports something it RECOVERED from: MicrosoftAds
    // "Scope … failed, trying next scope…" fires when the NEXT scope succeeds, and
    // GoogleBigQueryStorage "Reducing batch size" fires when the halved MERGE succeeds.
    // Demoting on those recorded a completed import as FAILED — which also skipped
    // billing and fired a failure notification.
    const {
      service,
      dataMartRunRepository,
      processSpawner,
      projectBilling,
      emitSuccessMessage,
      emitMessage,
    } = createService();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.WARNING,
        at: new Date().toISOString(),
        warning: 'Scope ads.read failed, trying next scope...',
        toFormattedString: () => '[WARNING] Scope ads.read failed, trying next scope...',
      });
      emitSuccessMessage();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(dataMartRunRepository.update).toHaveBeenLastCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.SUCCESS })
    );
    expect(projectBilling.registerConnectorRunConsumption).toHaveBeenCalled();
  });

  it('does not mark a run successful when only import in-progress status is emitted', async () => {
    const {
      service,
      dataMartRunRepository,
      processSpawner,
      projectBilling,
      eventDispatcher,
      emitInProgressMessage,
    } = createService();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitInProgressMessage();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(dataMartRunRepository.update).toHaveBeenLastCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.FAILED })
    );
    expect(projectBilling.registerConnectorRunConsumption).not.toHaveBeenCalled();
    expect(eventDispatcher.publishExternal).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({ status: 'unsuccessfully' }),
      })
    );
  });

  // Mimics a real conditional UPDATE ... WHERE status IN (:...statuses): the write
  // only applies if the row's current status is still in the expected set.
  const stubConditionalUpdate = (
    dataMartRunRepository: Repository<DataMartRun>,
    state: { current: DataMartRunStatus; statusHistory: DataMartRunStatus[] }
  ) => {
    (dataMartRunRepository.update as jest.Mock).mockImplementation(
      async (
        criteria: { id: string; status?: { _value?: DataMartRunStatus[] } },
        update: { status?: DataMartRunStatus }
      ) => {
        const expected = criteria.status?._value;
        if (expected && !expected.includes(state.current)) {
          return { affected: 0 };
        }
        if (update.status) {
          state.statusHistory.push(update.status);
          state.current = update.status;
        }
        return { affected: 1 };
      }
    );
  };

  it('does not let a stray completion overwrite a committed cancellation when abort is not delivered', async () => {
    const {
      service,
      dataMartRunRepository,
      processSpawner,
      projectBilling,
      eventDispatcher,
      emitSuccessMessage,
    } = createService();
    const state = { current: DataMartRunStatus.RUNNING, statusHistory: [] as DataMartRunStatus[] };
    stubConditionalUpdate(dataMartRunRepository, state);
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      // Simulate the cancel endpoint committing CANCELLED while this worker keeps running,
      // unaware the abort signal never reached it.
      state.current = DataMartRunStatus.CANCELLED;
      state.statusHistory.push(DataMartRunStatus.CANCELLED);
      emitSuccessMessage();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    // The stray SUCCESS write must never land: the guarded update only fires while
    // the run is non-terminal, and the row was already CANCELLED underneath it.
    expect(state.statusHistory).toEqual([DataMartRunStatus.RUNNING, DataMartRunStatus.CANCELLED]);
    // And since the persisted status is CANCELLED, the project must not be billed
    // and no success/failure webhook may fire for this run.
    expect(projectBilling.registerConnectorRunConsumption).not.toHaveBeenCalled();
    expect(eventDispatcher.publishExternal).not.toHaveBeenCalled();
  });

  it('does not start the connector when the run reached a terminal status before execution', async () => {
    const { service, dataMartRunRepository, processSpawner, eventDispatcher } = createService();
    // Cancel landed between claimRunSlotAtomically and executeInBackground:
    // the row is already CANCELLED when the initial guarded RUNNING write runs.
    const state = {
      current: DataMartRunStatus.CANCELLED,
      statusHistory: [] as DataMartRunStatus[],
    };
    stubConditionalUpdate(dataMartRunRepository, state);

    await service.executeInBackground(createDataMart(), createRun(), null);

    // The run must not be resurrected to RUNNING, the connector must not spawn,
    // and no outcome events may fire for a run the user already cancelled.
    expect(state.statusHistory).toEqual([]);
    expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
    expect(eventDispatcher.publishExternal).not.toHaveBeenCalled();
  });

  it('still persists captured logs when the terminal status write is skipped', async () => {
    const { service, dataMartRunRepository, processSpawner, emitSuccessMessage } = createService();
    const state = { current: DataMartRunStatus.RUNNING, statusHistory: [] as DataMartRunStatus[] };
    stubConditionalUpdate(dataMartRunRepository, state);
    (dataMartRunRepository.findOne as jest.Mock).mockResolvedValue({
      logs: [JSON.stringify({ type: 'log', message: 'earlier log' })],
      errors: [],
    });
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      state.current = DataMartRunStatus.CANCELLED;
      emitSuccessMessage();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    // The status write is correctly skipped, but the log trail must survive:
    // it is the only record of what ran before the cancellation landed.
    const logsOnlyUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1].logs !== undefined && call[1].status === undefined
    );
    expect(logsOnlyUpdate).toBeDefined();
    expect(logsOnlyUpdate![1].logs.join()).toContain('earlier log');
  });

  it('skips execution in shutdown mode and records no error', async () => {
    const { service, gracefulShutdownService, processSpawner, dataMartRunRepository } =
      createService();
    (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
    expect(dataMartRunRepository.update).toHaveBeenCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({
        status: DataMartRunStatus.INTERRUPTED,
        errors: null,
      })
    );
  });

  it('does not read the storage schema before it marks a run INTERRUPTED', async () => {
    // A forced shutdown can close the app during the read, and the run then stays RUNNING.
    // The resumed attempt actualizes the schema at its own end.
    const {
      service,
      dataMartRunRepository,
      processSpawner,
      gracefulShutdownService,
      dataMartService,
    } = createService();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(dataMartRunRepository.update).toHaveBeenCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.INTERRUPTED })
    );
    expect(dataMartService.actualizeSchema).not.toHaveBeenCalled();
  });

  it('keeps the logs when a cancel landed before the interrupted write', async () => {
    const { service, dataMartRunRepository, processSpawner, gracefulShutdownService, emitMessage } =
      createService();
    const state = { current: DataMartRunStatus.RUNNING, statusHistory: [] as DataMartRunStatus[] };
    stubConditionalUpdate(dataMartRunRepository, state);
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.LOG,
        at: '2026-08-01T00:00:00.000Z',
        message: 'imported 2024-01-01',
        toFormattedString: () => '[LOG] imported 2024-01-01',
      });
      // The abort is not delivered during a shutdown, so the cancel only changes the row.
      state.current = DataMartRunStatus.CANCELLED;
      (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(state.current).toBe(DataMartRunStatus.CANCELLED);
    const logsOnlyUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      ([, values]) => values.status === undefined && values.logs !== undefined
    );
    expect(logsOnlyUpdate![1].logs.join()).toContain('imported 2024-01-01');
  });

  it('handles balance check failure', async () => {
    const { service, projectBilling, dataMartRunRepository } = createService();
    const { ProjectOperationBlockedException } =
      await import('../../../common/exceptions/project-operation-blocked.exception');
    (projectBilling.verifyCanPerformOperations as jest.Mock).mockRejectedValue(
      new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
    );

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(dataMartRunRepository.update).toHaveBeenCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.RESTRICTED })
    );
  });

  it('restricts a run on a full OWOX Storage', async () => {
    const { service, owoxStorageUsage, processSpawner, dataMartRunRepository } = createService();
    const { ProjectOperationBlockedException } =
      await import('../../../common/exceptions/project-operation-blocked.exception');
    const blocked = new ProjectOperationBlockedException([ProjectBlockedReason.OWOX_STORAGE_FULL]);
    (owoxStorageUsage.assertCanLoad as jest.Mock).mockRejectedValue(blocked);

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
    expect(dataMartRunRepository.update).toHaveBeenCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({
        status: DataMartRunStatus.RESTRICTED,
        errors: expect.arrayContaining([expect.stringContaining(blocked.message)]),
      })
    );
  });

  it('checks the storage after the billing check', async () => {
    const { service, projectBilling, owoxStorageUsage } = createService();

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(owoxStorageUsage.assertCanLoad).toHaveBeenCalledWith('storage-1');
    expect(
      (projectBilling.verifyCanPerformOperations as jest.Mock).mock.invocationCallOrder[0]
    ).toBeLessThan((owoxStorageUsage.assertCanLoad as jest.Mock).mock.invocationCallOrder[0]);
  });

  it('waits for the access of a new OWOX Storage after the run is claimed, and logs the wait', async () => {
    const {
      service,
      owoxStorageReadiness,
      owoxStorageUsage,
      dataMartRunRepository,
      gracefulShutdownService,
      processSpawner,
    } = createService();
    const wait = owoxStorageReadiness.waitUntilReady as jest.Mock;
    wait.mockImplementation(async (_id: string, _stop: () => boolean, onWaiting: () => void) => {
      onWaiting();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(wait).toHaveBeenCalledWith('storage-1', expect.any(Function), expect.any(Function));
    expect((owoxStorageUsage.assertCanLoad as jest.Mock).mock.invocationCallOrder[0]).toBeLessThan(
      wait.mock.invocationCallOrder[0]
    );
    // The run is RUNNING with a start time while it waits, so Run History explains the wait.
    const update = dataMartRunRepository.update as jest.Mock;
    const running = update.mock.calls.findIndex(
      ([, values]) => values?.status === DataMartRunStatus.RUNNING
    );
    expect(update.mock.invocationCallOrder[running]).toBeLessThan(wait.mock.invocationCallOrder[0]);
    expect(
      update.mock.calls.some(([, values]) =>
        JSON.stringify(values?.logs ?? '').includes('Waiting for the access to this OWOX Storage')
      )
    ).toBe(true);
    expect(processSpawner.spawnConnector).toHaveBeenCalled();
    // Stops waiting when the pod shuts down.
    (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
    expect(wait.mock.calls[0][1]()).toBe(true);
  });

  it('stops waiting for access and does not start the connector when the run is cancelled', async () => {
    const { service, owoxStorageReadiness, processSpawner } = createService();
    const controller = new AbortController();
    let stopped: boolean | undefined;
    (owoxStorageReadiness.waitUntilReady as jest.Mock).mockImplementation(
      async (_id: string, shouldStop: () => boolean, onWaiting: () => void) => {
        onWaiting();
        controller.abort();
        stopped = shouldStop();
      }
    );

    await service.executeInBackground(createDataMart(), createRun(), null, controller.signal);

    expect(stopped).toBe(true);
    expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
  });

  it('leaves the run to the recovery sweep when the pod shuts down during the wait', async () => {
    const {
      service,
      owoxStorageReadiness,
      processSpawner,
      gracefulShutdownService,
      dataMartRunRepository,
    } = createService();
    (owoxStorageReadiness.waitUntilReady as jest.Mock).mockImplementation(
      async (_id: string, _stop: () => boolean, onWaiting: () => void) => {
        onWaiting();
        (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
      }
    );

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
    expect(
      (dataMartRunRepository.update as jest.Mock).mock.calls.some(
        ([, values]) => values?.status === DataMartRunStatus.INTERRUPTED
      )
    ).toBe(true);
  });

  it('skips configuration without _id', async () => {
    const { service, processSpawner } = createService();
    const dm = createDataMart({
      definition: {
        connector: {
          source: {
            name: 'TestConnector',
            node: 'test_node',
            fields: ['f1'],
            configuration: [{ param: 'val' }], // no _id
          },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
    });

    await service.executeInBackground(dm, createRun(), null);

    expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
  });

  it('unregisters active process in finally block', async () => {
    const { service, gracefulShutdownService, processSpawner } = createService();
    (processSpawner.spawnConnector as jest.Mock).mockRejectedValue(new Error('spawn failed'));

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(gracefulShutdownService.unregisterActiveProcess).toHaveBeenCalled();
  });

  it('continues even when actualizeSchema fails', async () => {
    const { service, dataMartService, gracefulShutdownService } = createService();
    (dataMartService.actualizeSchema as jest.Mock).mockRejectedValue(new Error('schema error'));

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(gracefulShutdownService.unregisterActiveProcess).toHaveBeenCalled();
  });

  it('does not reset startedAt when resuming a run that already has one', async () => {
    const { service, dataMartRunRepository } = createService();
    // startedAt is set once, on the first attempt, and survives the
    // INTERRUPTED -> PENDING -> RUNNING churn so Run History keeps the
    // original start time.
    await service.executeInBackground(
      createDataMart(),
      createRun({ startedAt: new Date('2025-01-01') }),
      null
    );

    const updateCall = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.RUNNING
    );

    expect(updateCall).toBeDefined();
    expect(updateCall![1]).not.toHaveProperty('startedAt');
  });

  it('merges pre-interruption logs even for a run interrupted before startedAt was ever set', async () => {
    const { service, dataMartRunRepository, emitInProgressMessage, processSpawner } =
      createService();
    (dataMartRunRepository.findOne as jest.Mock).mockResolvedValue({
      logs: [JSON.stringify({ type: 'log', message: 'pre-interruption log' })],
      errors: [JSON.stringify({ type: 'error', error: 'pre-interruption error' })],
    });
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitInProgressMessage();
    });

    // No startedAt override: a run interrupted before its first RUNNING write
    // (e.g. shutdown hit during the balance check) resumes with startedAt null.
    // Merging must not depend on any per-run resume flag — it always happens.
    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );

    expect(finalUpdate).toBeDefined();
    expect(finalUpdate![1].logs.join()).toContain('pre-interruption log');
    expect(finalUpdate![1].errors.join()).toContain('pre-interruption error');
  });

  /**
   * Drives the WHOLE resume path rather than handing the executor a resume flag: the
   * recovery sweep flips INTERRUPTED -> PENDING and the trigger handler's claim flips
   * PENDING -> RUNNING, so by the time `executeInBackground` reads the row, INTERRUPTED
   * is two transitions in the past and no status check can recognise a resume.
   *
   * That matters because the incremental flusher REPLACES logs/errors with a snapshot of
   * the current attempt's buffers. Left enabled on a resumed attempt it overwrites the
   * earlier attempt's persisted output one interval in, and the terminal merge — which
   * reads the row it just clobbered — then has nothing left to restore.
   */
  it('keeps the first attempt logs when the recovery sweep resumes an interrupted run', async () => {
    const {
      service,
      dataMartRunRepository,
      processSpawner,
      gracefulShutdownService,
      configService,
      emitMessage,
      emitSuccessMessage,
    } = createService();

    // One stateful row stands in for the DB across BOTH attempts: the wipe is only
    // observable when the flusher's write and the terminal merge hit the same row.
    const row: {
      status: DataMartRunStatus;
      logs: string[] | null;
      errors: string[] | null;
    } = { status: DataMartRunStatus.RUNNING, logs: null, errors: null };
    let onIntermediateFlush: () => void = () => undefined;

    (dataMartRunRepository.findOne as jest.Mock).mockImplementation(async () => ({ ...row }));
    (dataMartRunRepository.update as jest.Mock).mockImplementation(
      async (criteria: unknown, patch: Record<string, unknown>) => {
        const expected = (criteria as { status?: { _value?: DataMartRunStatus[] } })?.status
          ?._value;
        if (expected && !expected.includes(row.status)) {
          return { affected: 0 };
        }
        if (patch.status) row.status = patch.status as DataMartRunStatus;
        if (patch.logs !== undefined) row.logs = patch.logs as string[] | null;
        if (patch.errors !== undefined) row.errors = patch.errors as string[] | null;
        // A logs write carrying no status is the flusher's intermediate snapshot.
        if (patch.status === undefined && patch.logs) onIntermediateFlush();
        return { affected: 1 };
      }
    );

    const logMessage = (text: string) => ({
      type: ConnectorMessageType.LOG,
      at: '2026-08-01T00:00:00.000Z',
      message: text,
      toFormattedString: () => `[LOG] ${text}`,
    });

    // Attempt 1: the pod is told to stop mid-import, so the run persists what it got
    // through and is left INTERRUPTED for the sweep.
    (processSpawner.spawnConnector as jest.Mock).mockImplementationOnce(async () => {
      emitMessage(logMessage('first attempt: imported 2024-01-01'));
      (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(row.status).toBe(DataMartRunStatus.INTERRUPTED);
    expect(row.logs!.join()).toContain('first attempt');

    // The REAL sweep: INTERRUPTED -> PENDING, exactly as it runs on the next boot.
    const sweepRepository = {
      find: jest.fn(async ({ where }: { where: { status: DataMartRunStatus; type: string } }) =>
        where.status === row.status && where.type === DataMartRunType.CONNECTOR
          ? [
              {
                id: 'run-1',
                dataMartId: 'dm-1',
                type: DataMartRunType.CONNECTOR,
                status: row.status,
                dataMart: { projectId: 'proj-1' },
                createdById: 'user-1',
                runType: 'MANUAL',
                additionalParams: null,
              },
            ]
          : []
      ),
      update: jest.fn(
        async (criteria: { status: DataMartRunStatus }, patch: { status: DataMartRunStatus }) => {
          if (criteria.status !== row.status) return { affected: 0 };
          row.status = patch.status;
          return { affected: 1 };
        }
      ),
      findOne: jest.fn().mockResolvedValue(null),
    } as unknown as Repository<DataMartRun>;
    const connectorRunTriggerService = {
      createTrigger: jest.fn().mockResolvedValue('trigger-1'),
    } as unknown as ConnectorRunTriggerService;

    await new ConnectorRunService(
      sweepRepository,
      connectorRunTriggerService,
      service,
      {} as SystemTimeService,
      { isNodeFetchedByDate: jest.fn().mockResolvedValue(true) } as unknown as ConnectorService
    ).executeInterruptedRuns();

    expect(row.status).toBe(DataMartRunStatus.PENDING);

    // ...and then the trigger handler's claimRunSlotAtomically: PENDING -> RUNNING
    // followed by a full reload, which is the entity the executor is handed.
    row.status = DataMartRunStatus.RUNNING;
    const resumedRun = createRun({
      status: row.status,
      startedAt: new Date('2026-08-01T00:00:00.000Z'),
      logs: row.logs,
      errors: row.errors,
    });

    // Attempt 2 flushes almost immediately instead of after the 2s default, so it
    // really does write over the row while the run is still going.
    (configService.get as jest.Mock).mockImplementation((key: string, def: unknown) =>
      key === 'CONNECTOR_RUN_LOG_FLUSH_INTERVAL_MS' ? 1 : def
    );
    (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(false);

    // Hold the connector open until an intermediate write has actually landed (or the
    // resumed attempt proved it makes none), so the outcome is not a race.
    const flushSettled = new Promise<void>(resolve => {
      onIntermediateFlush = resolve;
      setTimeout(resolve, 50);
    });
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage(logMessage('second attempt: imported 2024-01-02'));
      await flushSettled;
      emitSuccessMessage();
    });

    await service.executeInBackground(createDataMart(), resumedRun, null);

    expect(row.status).toBe(DataMartRunStatus.SUCCESS);
    const persistedLogs = row.logs!.join();
    expect(persistedLogs).toContain('first attempt: imported 2024-01-01');
    expect(persistedLogs).toContain('second attempt: imported 2024-01-02');
    // Preserved once, not duplicated by the merge.
    expect(row.logs!.filter(entry => entry.includes('first attempt'))).toHaveLength(1);
  });

  it('caps merged logs so repeatedly resumed runs cannot grow the column without bound', async () => {
    const { service, dataMartRunRepository, emitInProgressMessage, processSpawner } =
      createService();
    // A run resumed many times would otherwise concatenate its whole history
    // on every attempt until the json column outgrows max_allowed_packet.
    const existingLogs = Array.from({ length: 12000 }, (_, i) =>
      JSON.stringify({ type: 'log', message: `old entry ${i}` })
    );
    (dataMartRunRepository.findOne as jest.Mock).mockResolvedValue({
      logs: existingLogs,
      errors: [],
    });
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitInProgressMessage();
    });

    await service.executeInBackground(
      createDataMart(),
      createRun({ startedAt: new Date('2025-01-01') }),
      null
    );

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );

    // Capped to the limit, with the truncation notice counted inside it.
    expect(finalUpdate![1].logs).toHaveLength(10000);
    expect(finalUpdate![1].logs[0]).toContain('earlier entries from previous attempts');
    // The tail is what survives — it shows where the run actually got to.
    expect(finalUpdate![1].logs.at(-1)).toContain(ConnectorMessageType.STATUS);
    // The oldest entries are the ones dropped.
    expect(finalUpdate![1].logs.join()).not.toContain('old entry 0"');
  });

  it('caps merged logs by serialized bytes so oversized entries cannot exceed the packet limit', async () => {
    const { service, dataMartRunRepository, emitInProgressMessage, processSpawner } =
      createService();
    // Far fewer entries than the count cap, but each ~3MB: count alone would
    // pass all of them through and the single UPDATE would blow past MySQL's
    // max_allowed_packet. The 6MB byte budget must bite instead.
    const hugeEntries = Array.from({ length: 4 }, (_, i) =>
      JSON.stringify({ type: 'log', message: `huge entry ${i} ${'x'.repeat(3_000_000)}` })
    );
    (dataMartRunRepository.findOne as jest.Mock).mockResolvedValue({
      logs: hugeEntries,
      errors: [],
    });
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitInProgressMessage();
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );

    const logs = finalUpdate![1].logs as string[];
    expect(logs[0]).toContain('earlier entries from previous attempts');
    // Only what fits in the byte budget survives, newest first from the tail.
    const serializedBytes = Buffer.byteLength(JSON.stringify(logs));
    expect(serializedBytes).toBeLessThan(7 * 1024 * 1024);
    expect(logs.join()).toContain('huge entry 3');
    expect(logs.join()).not.toContain('huge entry 0');
  });

  it('persists a connector warning without a second generic error entry', async () => {
    const { service, dataMartRunRepository, processSpawner, emitMessage } = createService();
    // A failing connector emits both: the bare status flag, then the classified cause.
    // Only the cause belongs in errors — the flag carries no detail, and storing it too
    // renders a generic ERROR row beside a run whose only real failure is a warning.
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.STATUS,
        status: 5,
        at: new Date().toISOString(),
        toFormattedString: () => 'STATUS: ERROR',
      });
      emitMessage({
        type: ConnectorMessageType.WARNING,
        at: new Date().toISOString(),
        warning: 'Session has expired',
        toFormattedString: () => '[WARNING] Session has expired',
      });
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );

    const errors = finalUpdate![1].errors as string[];
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('Session has expired');
    // The warning counts as the terminal failure, so the fallback must stay quiet
    expect(errors.join()).not.toContain('finished without terminal success status');
  });

  // The fallback fires whenever the process resolves with no terminal success status and
  // no captured error. Only a shutdown makes that resumable, so severity splits on it.
  const findFallbackEntry = (dataMartRunRepository: Repository<DataMartRun>, status: string) => {
    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === status
    );
    const entry = (finalUpdate![1].errors as string[])
      .map(raw => JSON.parse(raw))
      .find(parsed => `${parsed.warning ?? parsed.error}`.includes('without terminal success'));

    expect(entry).toBeDefined();
    return entry;
  };

  it('still reports a failure when the connector sends a status flag and no detail', async () => {
    // status 5 is the connector explicitly reporting failure on a healthy backend: the run
    // ends FAILED and is never swept, so this must stay an error rather than a warning.
    const { service, dataMartRunRepository, processSpawner, emitMessage } = createService();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitMessage({
        type: ConnectorMessageType.STATUS,
        status: 5,
        at: new Date().toISOString(),
        toFormattedString: () => 'STATUS: ERROR',
      });
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    const fallback = findFallbackEntry(dataMartRunRepository, DataMartRunStatus.FAILED);
    expect(fallback.type).toBe(ConnectorMessageType.ERROR);
    expect(fallback.error).toBe('Connector process finished without terminal success status');
    expect(fallback.warning).toBeUndefined();
  });

  it('keeps a silent exit an error when the backend is healthy', async () => {
    // A connector that exits 0 without ever emitting IMPORT_DONE is a bug, not a blip —
    // downgrading it would let a runner regression fail every run with no error signal.
    const { service, dataMartRunRepository, processSpawner } = createService();
    (processSpawner.spawnConnector as jest.Mock).mockResolvedValue(undefined);

    await service.executeInBackground(createDataMart(), createRun(), null);

    const fallback = findFallbackEntry(dataMartRunRepository, DataMartRunStatus.FAILED);
    expect(fallback.type).toBe(ConnectorMessageType.ERROR);
  });

  it('records a shutdown-interrupted run with no log entry and no error', async () => {
    // The run is marked INTERRUPTED and the retry sweep resumes it, continuing from its
    // last completed date, so a single such attempt is not individually actionable.
    const { service, dataMartRunRepository, processSpawner, gracefulShutdownService } =
      createService();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      // The process is killed mid-run; the spawner resolves quietly during shutdown.
      (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.INTERRUPTED
    );
    expect(finalUpdate![1].errors).toBeNull();
    expect(finalUpdate![1].logs ?? []).toEqual([]);
  });

  it('persists a cancelled configuration as a warning, not an error', async () => {
    const { service, dataMartRunRepository, processSpawner } = createService();
    const controller = new AbortController();
    controller.abort();
    (processSpawner.spawnConnector as jest.Mock).mockRejectedValue(
      new Error('Connector process was aborted')
    );

    await service.executeInBackground(createDataMart(), createRun(), null, controller.signal);

    const persisted = (dataMartRunRepository.update as jest.Mock).mock.calls
      .map(call => call[1]?.errors as string[] | undefined)
      .filter((errors): errors is string[] => Array.isArray(errors) && errors.length > 0)
      .pop();

    expect(persisted![0]).toContain(ConnectorMessageType.WARNING);
    expect(persisted![0]).not.toContain(`"type":"${ConnectorMessageType.ERROR}"`);
  });

  it('persists expired storage credentials as a warning, not an error', async () => {
    const { service, dataMartRunRepository, storageConfigService } = createService();
    (storageConfigService.buildStorageConfig as jest.Mock).mockRejectedValue(
      new CredentialsExpiredException('storage-1', 'storage')
    );

    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );

    const errors = finalUpdate![1].errors as string[];
    expect(errors[0]).toContain(ConnectorMessageType.WARNING);
    expect(errors.join()).toContain('Reconnect the Credential on the Credentials page');
  });

  it('persists an unavailable storage Credential as a warning, not an error', async () => {
    const { service, dataMartRunRepository, storageConfigService } = createService();
    (storageConfigService.buildStorageConfig as jest.Mock).mockRejectedValue(
      new StorageCredentialUnavailableException('The Credential is disabled.', false)
    );

    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );
    const errors = finalUpdate![1].errors as string[];
    expect(errors[0]).toContain(ConnectorMessageType.WARNING);
    expect(errors.join()).toContain('The Credential is disabled.');
  });

  it('persists a table path the run cannot use as a warning, not an error', async () => {
    const { service, dataMartRunRepository, storageConfigService } = createService();
    (storageConfigService.buildStorageConfig as jest.Mock).mockRejectedValue(
      new BusinessViolationException(
        DATA_MART_ERROR_MESSAGES.BIGQUERY_CONNECTOR_IDENTIFIER_INVALID,
        undefined,
        DataMartValidationCode.INVALID_IDENTIFIER_FORMAT
      )
    );
    const errorSpy = jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

    await service.executeInBackground(createDataMart(), createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );
    const errors = finalUpdate![1].errors as string[];
    expect(errors[0]).toContain(ConnectorMessageType.WARNING);
    expect(errors.join()).toContain('Expected: dataset.table, without the project');
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Configuration 1 failed'),
      expect.anything(),
      expect.anything()
    );
  });

  it('logs a schema actualization stopped by an unavailable Credential as a warning', async () => {
    const { service, dataMartService } = createService();
    (dataMartService.actualizeSchema as jest.Mock).mockRejectedValue(
      new StorageCredentialUnavailableException('The Credential is disabled.', false)
    );
    const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);
    const errorSpy = jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

    await service.executeInBackground(createDataMart(), createRun(), null);

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Error schema actualization'),
      expect.anything()
    );
    expect(errorSpy).not.toHaveBeenCalledWith(
      expect.stringContaining('Error schema actualization'),
      expect.anything(),
      expect.anything()
    );
  });

  it('records a configuration missing its _id as a run error', async () => {
    // Skipping it silently left no configuration result at all, so the run persisted as
    // FAILED with errors = null — invisible in run history and in the failure email.
    const { service, dataMartRunRepository } = createService();
    const dataMart = createDataMart({
      definition: {
        connector: {
          source: {
            name: 'TestConnector',
            node: 'test_node',
            fields: ['field1'],
            configuration: [{ param: 'val' }],
          },
          storage: { fullyQualifiedName: 'dataset.table' },
        },
      },
    });

    await service.executeInBackground(dataMart, createRun(), null);

    const finalUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls.find(
      call => call[1]?.status === DataMartRunStatus.FAILED
    );

    expect(finalUpdate![1].errors).not.toBeNull();
    expect((finalUpdate![1].errors as string[]).join()).toContain('missing _id');
  });

  it('marks an aborted connector run as CANCELLED', async () => {
    const { service, dataMartRunRepository, processSpawner, eventDispatcher } = createService();
    const controller = new AbortController();
    controller.abort();
    (processSpawner.spawnConnector as jest.Mock).mockRejectedValue(
      new Error('Connector process was aborted')
    );

    await service.executeInBackground(createDataMart(), createRun(), null, controller.signal);

    expect(dataMartRunRepository.update).toHaveBeenLastCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.CANCELLED })
    );
    expect(eventDispatcher.publishExternal).not.toHaveBeenCalled();
  });

  it('keeps an aborted connector run CANCELLED during graceful shutdown', async () => {
    const { service, dataMartRunRepository, gracefulShutdownService } = createService();
    const controller = new AbortController();
    controller.abort();
    (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);

    await service.executeInBackground(createDataMart(), createRun(), null, controller.signal);

    expect(dataMartRunRepository.update).toHaveBeenLastCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.CANCELLED })
    );
  });

  it('registers consumption when abort arrives after a successful connector upload', async () => {
    const {
      service,
      dataMartRunRepository,
      processSpawner,
      projectBilling,
      eventDispatcher,
      emitSuccessMessage,
    } = createService();
    const controller = new AbortController();
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
      emitSuccessMessage();
      controller.abort();
    });

    await service.executeInBackground(createDataMart(), createRun(), null, controller.signal);

    expect(dataMartRunRepository.update).toHaveBeenLastCalledWith(
      { id: 'run-1', status: expect.anything() },
      expect.objectContaining({ status: DataMartRunStatus.SUCCESS })
    );
    expect(projectBilling.registerConnectorRunConsumption).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'dm-1' }),
      'run-1'
    );
    expect(eventDispatcher.publishExternal).toHaveBeenCalled();
  });

  describe('multi-configuration run outcome', () => {
    // A run executes one configuration per account. The run is SUCCESS only when
    // EVERY configuration succeeded: a partially imported run is not a completed
    // import, and reporting it green hides the accounts that never landed.
    const createMultiConfigDataMart = (): DataMart =>
      createDataMart({
        definition: {
          connector: {
            source: {
              name: 'TestConnector',
              node: 'test_node',
              fields: ['field1'],
              configuration: [
                { _id: 'cfg-1', param: 'account-1' },
                { _id: 'cfg-2', param: 'account-2' },
              ],
            },
            storage: { fullyQualifiedName: 'dataset.table' },
          },
        },
      });

    // The terminal write can be followed by a logs-only update, so read the last
    // call that actually carried a status rather than the last call outright.
    const lastPersistedStatus = (
      dataMartRunRepository: Repository<DataMartRun>
    ): DataMartRunStatus | undefined =>
      (dataMartRunRepository.update as jest.Mock).mock.calls
        .map(call => call[1]?.status as DataMartRunStatus | undefined)
        .filter((status): status is DataMartRunStatus => status !== undefined)
        .pop();

    it('marks a run FAILED when one configuration succeeds and another fails', async () => {
      const {
        service,
        dataMartRunRepository,
        processSpawner,
        projectBilling,
        eventDispatcher,
        emitSuccessMessage,
        emitErrorMessage,
      } = createService();
      let spawnCount = 0;
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        spawnCount += 1;
        if (spawnCount === 1) {
          emitSuccessMessage();
        } else {
          emitErrorMessage();
        }
      });

      await service.executeInBackground(createMultiConfigDataMart(), createRun(), null);

      expect(lastPersistedStatus(dataMartRunRepository)).toBe(DataMartRunStatus.FAILED);
      // Status and billing part company here on purpose. The run is FAILED because one
      // configuration did not import, but the other one DID put rows in the warehouse and
      // that is what consumption measures. Gating billing on the all-success flag made a
      // connector with one permanently broken account free forever.
      expect(projectBilling.registerConnectorRunConsumption).toHaveBeenCalled();
      expect(eventDispatcher.publishExternal).toHaveBeenCalledWith(
        expect.objectContaining({
          payload: expect.objectContaining({ status: 'unsuccessfully' }),
        })
      );
    });

    it('marks a run INTERRUPTED when shutdown cuts it off after a successful configuration', async () => {
      // The damaging case: one account imported before the pod was told to stop.
      // Reporting SUCCESS strands every remaining account — the run leaves the
      // sweep's reach and those accounts are silently never imported.
      const {
        service,
        dataMartRunRepository,
        processSpawner,
        gracefulShutdownService,
        projectBilling,
        eventDispatcher,
        emitSuccessMessage,
      } = createService();
      let spawnCount = 0;
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        spawnCount += 1;
        if (spawnCount === 1) {
          emitSuccessMessage();
          return;
        }
        // Shutdown begins; the second configuration's process is killed and the
        // spawner resolves quietly without a terminal status.
        (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
      });

      await service.executeInBackground(createMultiConfigDataMart(), createRun(), null);

      expect(lastPersistedStatus(dataMartRunRepository)).toBe(DataMartRunStatus.INTERRUPTED);
      // The one partially-successful state that must NOT be billed, and the reason billing
      // keys off the persisted status rather than just "some configuration succeeded": the
      // sweep resumes this run and the resumed attempt registers consumption itself, so
      // charging here would bill one import twice.
      expect(projectBilling.registerConnectorRunConsumption).not.toHaveBeenCalled();
      // An interrupted run is going to be resumed, so no outcome webhook may fire.
      expect(eventDispatcher.publishExternal).not.toHaveBeenCalled();
    });

    it('leaves a shutdown-interrupted partially successful run eligible for the recovery sweep', async () => {
      const {
        service,
        dataMartRunRepository,
        processSpawner,
        gracefulShutdownService,
        emitSuccessMessage,
      } = createService();
      const state = {
        current: DataMartRunStatus.RUNNING,
        statusHistory: [] as DataMartRunStatus[],
      };
      stubConditionalUpdate(dataMartRunRepository, state);
      let spawnCount = 0;
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        spawnCount += 1;
        if (spawnCount === 1) {
          emitSuccessMessage();
          return;
        }
        (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
      });

      await service.executeInBackground(createMultiConfigDataMart(), createRun(), null);

      // Now hand the row the executor actually left behind to the real recovery
      // sweep. Eligibility is not asserted against a constant: the repository
      // stub answers the sweep's own query, so the row comes back only if the
      // executor persisted the status the sweep looks for.
      const interruptedRow = {
        id: 'run-1',
        dataMartId: 'dm-1',
        type: DataMartRunType.CONNECTOR,
        status: state.current,
        dataMart: { projectId: 'proj-1' },
        createdById: 'user-1',
        runType: 'MANUAL',
        additionalParams: null,
      };
      const sweepRepository = {
        find: jest.fn(async ({ where }: { where: { status: DataMartRunStatus; type: string } }) =>
          where.status === interruptedRow.status && where.type === interruptedRow.type
            ? [interruptedRow]
            : []
        ),
        findOne: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      } as unknown as Repository<DataMartRun>;
      const connectorRunTriggerService = {
        createTrigger: jest.fn().mockResolvedValue('trigger-1'),
      } as unknown as ConnectorRunTriggerService;
      const runService = new ConnectorRunService(
        sweepRepository,
        connectorRunTriggerService,
        service,
        {} as SystemTimeService,
        { isNodeFetchedByDate: jest.fn().mockResolvedValue(true) } as unknown as ConnectorService
      );

      await runService.executeInterruptedRuns();

      expect(sweepRepository.update).toHaveBeenCalledWith(
        { id: 'run-1', status: DataMartRunStatus.INTERRUPTED },
        { status: DataMartRunStatus.PENDING, finishedAt: null }
      );
      expect(connectorRunTriggerService.createTrigger).toHaveBeenCalledWith(
        expect.objectContaining({ dataMartRunId: 'run-1' })
      );
    });

    it('marks a run CANCELLED when the user cancels after one configuration succeeded', async () => {
      // The user stopped the run and it did not finish its work — CANCELLED says
      // that, and keeps a deliberate stop out of the failure notifications.
      const {
        service,
        dataMartRunRepository,
        processSpawner,
        projectBilling,
        eventDispatcher,
        emitSuccessMessage,
      } = createService();
      const controller = new AbortController();
      let spawnCount = 0;
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        spawnCount += 1;
        if (spawnCount === 1) {
          emitSuccessMessage();
          controller.abort();
          return;
        }
        throw new Error('Connector process was aborted');
      });

      await service.executeInBackground(
        createMultiConfigDataMart(),
        createRun(),
        null,
        controller.signal
      );

      expect(lastPersistedStatus(dataMartRunRepository)).toBe(DataMartRunStatus.CANCELLED);
      // Billed, unlike the INTERRUPTED case below: a cancelled run is terminal and is never
      // resumed, so this is the only attempt those rows will ever be charged for. The
      // configuration that finished before the cancel landed did deliver its data.
      expect(projectBilling.registerConnectorRunConsumption).toHaveBeenCalled();
      expect(eventDispatcher.publishExternal).not.toHaveBeenCalled();
    });

    describe('loaded marker', () => {
      const terminalWrite = (dataMartRunRepository: Repository<DataMartRun>) =>
        (dataMartRunRepository.update as jest.Mock).mock.calls
          .map(call => call[1])
          .find(update => update?.status !== undefined && update.status !== 'RUNNING');

      const succeedFirstFailSecond = (
        processSpawner: { spawnConnector: unknown },
        emitSuccessMessage: () => void,
        emitErrorMessage: () => void
      ) => {
        let spawnCount = 0;
        (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
          spawnCount += 1;
          if (spawnCount === 1) emitSuccessMessage();
          else emitErrorMessage();
        });
      };

      it('writes loaded=true when any configuration succeeded', async () => {
        const {
          service,
          dataMartRunRepository,
          processSpawner,
          emitSuccessMessage,
          emitErrorMessage,
        } = createService();
        succeedFirstFailSecond(processSpawner, emitSuccessMessage, emitErrorMessage);

        await service.executeInBackground(createMultiConfigDataMart(), createRun(), null);

        expect(terminalWrite(dataMartRunRepository)).toMatchObject({
          status: DataMartRunStatus.FAILED,
          loaded: true,
        });
      });

      it('does not write loaded when every configuration failed', async () => {
        const { service, dataMartRunRepository, processSpawner, emitErrorMessage } =
          createService();
        (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
          emitErrorMessage();
        });

        await service.executeInBackground(createMultiConfigDataMart(), createRun(), null);

        const write = terminalWrite(dataMartRunRepository);
        expect(write.status).toBe(DataMartRunStatus.FAILED);
        expect(write).not.toHaveProperty('loaded');
      });

      it('writes loaded=true on an INTERRUPTED write after a success', async () => {
        const {
          service,
          dataMartRunRepository,
          processSpawner,
          gracefulShutdownService,
          emitSuccessMessage,
        } = createService();
        let spawnCount = 0;
        (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
          spawnCount += 1;
          if (spawnCount === 1) {
            emitSuccessMessage();
            return;
          }
          (gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
        });

        await service.executeInBackground(createMultiConfigDataMart(), createRun(), null);

        expect(terminalWrite(dataMartRunRepository)).toMatchObject({
          status: DataMartRunStatus.INTERRUPTED,
          loaded: true,
        });
      });

      it('keeps loaded=true when a resumed run of an interrupted partial load fails', async () => {
        const { service, dataMartRunRepository, processSpawner, emitErrorMessage } =
          createService();
        (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
          emitErrorMessage();
        });

        await service.executeInBackground(
          createMultiConfigDataMart(),
          createRun({ loaded: true }),
          null
        );

        expect(terminalWrite(dataMartRunRepository)).toMatchObject({
          status: DataMartRunStatus.FAILED,
          loaded: true,
        });
      });

      it('never writes loaded when a cancel landed first', async () => {
        const {
          service,
          dataMartRunRepository,
          processSpawner,
          emitSuccessMessage,
          emitErrorMessage,
        } = createService();
        succeedFirstFailSecond(processSpawner, emitSuccessMessage, emitErrorMessage);
        (dataMartRunRepository.update as jest.Mock).mockImplementation(
          async (_criteria: unknown, values: { finishedAt?: unknown }) => ({
            affected: values?.finishedAt ? 0 : 1,
          })
        );

        await service.executeInBackground(createMultiConfigDataMart(), createRun(), null);

        const loadedWrites = (dataMartRunRepository.update as jest.Mock).mock.calls.filter(
          ([, values]) => values && 'loaded' in values
        );
        expect(loadedWrites.length).toBeGreaterThan(0);
        expect(loadedWrites.every(([criteria]) => criteria?.status)).toBe(true);
      });
    });

    it('does not report SUCCESS for a run that executed no configurations', async () => {
      // Guards the vacuous case: "every configuration succeeded" must not be
      // satisfied by there being none. The definition schema requires at least
      // one configuration, so this only bites on unvalidated/legacy rows.
      const { service, dataMartRunRepository, processSpawner } = createService();
      const dataMart = createDataMart({
        definition: {
          connector: {
            source: {
              name: 'TestConnector',
              node: 'test_node',
              fields: ['field1'],
              configuration: [],
            },
            storage: { fullyQualifiedName: 'dataset.table' },
          },
        },
      });

      await service.executeInBackground(dataMart, createRun(), null);

      expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
      expect(lastPersistedStatus(dataMartRunRepository)).toBe(DataMartRunStatus.FAILED);
    });
  });

  it('only saves allowed credential updates from connector messages', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: {
          generated_refresh_token: 'generated-refresh-token',
          'AuthType.oauth2.RefreshToken': 'should-not-be-saved',
        },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
      'cred-1',
      'proj-1',
      { generated_refresh_token: 'generated-refresh-token' }
    );
  });

  /**
   * The guarded write can legitimately match nothing — another run rotated the same
   * credential first — and when it does, the token this run generated is gone while the
   * one it was refreshed from has already been invalidated upstream. The import itself
   * succeeded, so this is not a run failure; it is the reason the NEXT run will fail to
   * authenticate, and run history is where someone looks for that.
   */
  it('records a warning when a rotated credential could not be persisted, without failing the run', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      dataMartRunRepository,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';

    (connectorSourceCredentialsService.updateCredentialFields as jest.Mock).mockResolvedValue({
      credentials: { id: 'cred-1' },
      updated: false,
    });
    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'generated-refresh-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    const finalRunUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls
      .map(call => call[1])
      .find(update => update.status !== undefined && update.status !== DataMartRunStatus.RUNNING);

    // The data landed, so the run is a success — the credential is next run's problem.
    expect(finalRunUpdate.status).toBe(DataMartRunStatus.SUCCESS);
    expect((finalRunUpdate.logs as string[]).join('\n')).toMatch(/could not be saved/i);
    expect(finalRunUpdate.errors).toBeNull();
  });

  it('saves credential updates even when connector run fails after token rotation', async () => {
    const { service, processSpawner, connectorSourceCredentialsService, emitMessage } =
      createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'generated-refresh-token' },
      });
      return Promise.reject(new Error('storage failed'));
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
      'cred-1',
      'proj-1',
      { generated_refresh_token: 'generated-refresh-token' }
    );
  });

  it('saves the latest accumulated credential update', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'first-token' },
      });
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'latest-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
      'cred-1',
      'proj-1',
      { generated_refresh_token: 'latest-token' }
    );
  });

  it('passes the pre-run generated refresh token snapshot when saving credential updates', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';
    (connectorSourceCredentialsService.getCredentialsById as jest.Mock).mockResolvedValue({
      id: 'cred-1',
      projectId: 'proj-1',
      credentials: { generated_refresh_token: 'old-token' },
    });

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'new-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.getCredentialsById).toHaveBeenCalledWith('cred-1');
    expect(
      (connectorSourceCredentialsService.getCredentialsById as jest.Mock).mock
        .invocationCallOrder[0]
    ).toBeLessThan((processSpawner.spawnConnector as jest.Mock).mock.invocationCallOrder[0]);
    expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
      'cred-1',
      'proj-1',
      { generated_refresh_token: 'new-token' },
      { generated_refresh_token: 'old-token' }
    );
  });

  it('uses nested _source_credential_id before stale _secrets_id when saving credential updates', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    const sourceConfig = getFirstSourceConfig(dataMart);
    sourceConfig._secrets_id = 'secrets-cred';
    sourceConfig.AuthType = { oauth2: { _source_credential_id: 'oauth-cred' } };

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'generated-refresh-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
      'oauth-cred',
      'proj-1',
      { generated_refresh_token: 'generated-refresh-token' }
    );
  });

  it('uses nested _source_credential_id when _secrets_id is missing', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart).AuthType = {
      oauth2: { _source_credential_id: 'oauth-cred' },
    };

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'generated-refresh-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
      'oauth-cred',
      'proj-1',
      { generated_refresh_token: 'generated-refresh-token' }
    );
  });

  it('uses refreshed credential id when saving credential updates', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      credentialInjector,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart).AuthType = {
      oauth2: { _source_credential_id: 'old-oauth-cred' },
    };
    (credentialInjector.refreshCredentialsForConfig as jest.Mock).mockResolvedValue({
      _id: 'cfg-1',
      AuthType: { oauth2: { _source_credential_id: 'new-oauth-cred' } },
    });

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'generated-refresh-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
      'new-oauth-cred',
      'proj-1',
      { generated_refresh_token: 'generated-refresh-token' }
    );
  });

  it('skips credential updates for legacy inline configs without credential reference', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'generated-refresh-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).not.toHaveBeenCalled();
  });

  it('warns when a rotated credential cannot be persisted because the config has no credential reference', async () => {
    const { service, connectorSourceCredentialsService } = createService();
    const dataMart = createDataMart();
    const configWithoutCredentialReference = getFirstSourceConfig(dataMart);
    const warnSpy = jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

    await service['saveConnectorCredentials'](
      configWithoutCredentialReference,
      { generated_refresh_token: 'rt-new' },
      undefined,
      dataMart,
      'run-1',
      'config-1',
      null
    );

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('has no stored credential'),
      expect.objectContaining({ configId: 'config-1' })
    );
    expect(connectorSourceCredentialsService.updateCredentialFields).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it('ignores invalid generated refresh token values from connector messages', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'x'.repeat(4097) },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorSourceCredentialsService.updateCredentialFields).not.toHaveBeenCalled();
  });

  it('marks run failed when saving credential updates fails', async () => {
    const {
      service,
      processSpawner,
      connectorSourceCredentialsService,
      emitMessage,
      emitSuccessMessage,
      dataMartRunRepository,
    } = createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';
    (connectorSourceCredentialsService.updateCredentialFields as jest.Mock).mockRejectedValue(
      new Error('save failed')
    );

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'generated-refresh-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    const finalRunUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls
      .map(call => call[1])
      .find(update => update.status === DataMartRunStatus.FAILED);

    expect(finalRunUpdate).toBeDefined();
    expect(JSON.stringify(finalRunUpdate.errors)).toContain(
      'Failed to update connector credentials: save failed'
    );
  });

  it('does not persist generated refresh token in run logs', async () => {
    const { service, processSpawner, dataMartRunRepository, emitMessage, emitSuccessMessage } =
      createService();
    const dataMart = createDataMart();
    getFirstSourceConfig(dataMart)._secrets_id = 'cred-1';

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: 'secret-token' },
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    const persistedRunUpdates = (dataMartRunRepository.update as jest.Mock).mock.calls.map(
      call => call[1]
    );
    expect(JSON.stringify(persistedRunUpdates)).not.toContain('secret-token');
  });

  describe('connector state updates', () => {
    const SHORT_LINKS = { 'https://short.example/abc': ['https://example.com/landing', 1] };
    const emitStateUpdate = (emitMessage: (message: unknown) => void) =>
      emitMessage({
        type: ConnectorMessageType.STATE_UPDATE,
        at: '2026-09-24 10:00:00',
        state: { shortLinks: SHORT_LINKS },
        toFormattedString: () => '[STATE_UPDATE] shortLinks',
      });

    it('persists connector-owned state for an incremental run, after the cursor write', async () => {
      const { service, connectorStateService, processSpawner, emitMessage } = createService();
      const dataMart = createDataMart();
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitMessage({
          type: ConnectorMessageType.REQUESTED_DATE,
          at: '2026-09-24 09:59:00',
          date: '2026-09-23',
          toFormattedString: () => '[REQUESTED_DATE]',
        });
        emitStateUpdate(emitMessage);
        return Promise.resolve();
      });

      await service.executeInBackground(dataMart, createRun(), null);

      const calls = (connectorStateService.updateState as jest.Mock).mock.calls;
      expect(calls.map(([, , output]) => output.state)).toEqual([
        { date: '2026-09-23' },
        { shortLinks: SHORT_LINKS },
      ]);
      expect(calls[1][0]).toBe(dataMart.id);
    });

    it('persists connector-owned state for a manual backfill too', async () => {
      const { service, connectorStateService, processSpawner, emitMessage } = createService();
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitStateUpdate(emitMessage);
        return Promise.resolve();
      });

      await service.executeInBackground(createDataMart(), createRun(), {
        runType: 'MANUAL_BACKFILL',
        data: { StartDate: '2026-08-01', EndDate: '2026-08-20' },
      });

      expect(connectorStateService.updateState).toHaveBeenCalledTimes(1);
      expect((connectorStateService.updateState as jest.Mock).mock.calls[0][2]).toEqual({
        state: { shortLinks: SHORT_LINKS },
        at: '2026-09-24 10:00:00',
      });
    });
  });

  describe('manual backfill progress', () => {
    const BACKFILL = {
      runType: 'MANUAL_BACKFILL',
      data: { StartDate: '2026-08-01', EndDate: '2026-08-20' },
    };

    const emitCompletedDay = (emitMessage: (message: unknown) => void, date: string) =>
      emitMessage({
        type: ConnectorMessageType.REQUESTED_DATE,
        at: new Date().toISOString(),
        date,
        toFormattedString: () => `[REQUESTED_DATE] ${date}`,
      });

    const progressUpdates = (dataMartRunRepository: Repository<DataMartRun>) =>
      (dataMartRunRepository.update as jest.Mock).mock.calls.filter(
        ([, update]) => update.additionalParams !== undefined
      );

    const twoConfigDataMart = () => {
      const dataMart = createDataMart();
      const definition = dataMart.definition as {
        connector: { source: { configuration: Array<Record<string, unknown>> } };
      };
      definition.connector.source.configuration = [
        { _id: 'cfg-1', param: 'a' },
        { _id: 'cfg-2', param: 'b' },
      ];
      return dataMart;
    };

    it('records a completed day against the run instead of the incremental cursor', async () => {
      // The cursor belongs to incremental loading. A backfill reloads a past period, so
      // moving it would make the next scheduled run skip everything imported since.
      const { service, dataMartRunRepository, connectorStateService, processSpawner, emitMessage } =
        createService();
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitCompletedDay(emitMessage, '2026-08-11');
        return Promise.resolve();
      });

      await service.executeInBackground(createDataMart(), createRun(), BACKFILL);

      expect(connectorStateService.updateState).not.toHaveBeenCalled();
      expect(progressUpdates(dataMartRunRepository)).toEqual([
        [{ id: 'run-1' }, { additionalParams: { backfillProgress: { 'cfg-1': '2026-08-11' } } }],
      ]);
    });

    it('still moves the incremental cursor for an incremental run', async () => {
      const { service, dataMartRunRepository, connectorStateService, processSpawner, emitMessage } =
        createService();
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitCompletedDay(emitMessage, '2026-08-11');
        return Promise.resolve();
      });

      await service.executeInBackground(createDataMart(), createRun(), { runType: 'INCREMENTAL' });

      expect(connectorStateService.updateState).toHaveBeenCalledWith('dm-1', 'cfg-1', {
        state: { date: '2026-08-11' },
        at: expect.any(String),
      });
      expect(progressUpdates(dataMartRunRepository)).toEqual([]);
    });

    it('keeps every completed day, so the run reflects the furthest one reached', async () => {
      const { service, dataMartRunRepository, processSpawner, emitMessage } = createService();
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitCompletedDay(emitMessage, '2026-08-01');
        emitCompletedDay(emitMessage, '2026-08-02');
        return Promise.resolve();
      });

      await service.executeInBackground(createDataMart(), createRun(), BACKFILL);

      const updates = progressUpdates(dataMartRunRepository);
      expect(updates.at(-1)?.[1].additionalParams).toEqual({
        backfillProgress: { 'cfg-1': '2026-08-02' },
      });
    });

    it('resumes the retry on the day after the last one a previous attempt loaded', async () => {
      const { service, sourceConfigService, processSpawner, emitMessage } = createService();
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitCompletedDay(emitMessage, '2026-08-13');
        return Promise.resolve();
      });
      // The interrupted-run sweep replays additionalParams, so the payload arrives nested.
      const run = createRun({
        additionalParams: { payload: BACKFILL, backfillProgress: { 'cfg-1': '2026-08-12' } },
      });

      await service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>
      );

      expect(sourceConfigService.buildRunConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          runType: 'MANUAL_BACKFILL',
          data: { StartDate: '2026-08-13', EndDate: '2026-08-20' },
        }),
        null
      );
    });

    it('explains the shortened period in run history', async () => {
      const { service, dataMartRunRepository, processSpawner } = createService();
      (processSpawner.spawnConnector as jest.Mock).mockResolvedValue(undefined);
      const run = createRun({
        additionalParams: { payload: BACKFILL, backfillProgress: { 'cfg-1': '2026-08-12' } },
      });

      await service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>
      );

      const persisted = (dataMartRunRepository.update as jest.Mock).mock.calls
        .map(([, update]) => JSON.stringify(update.logs ?? []))
        .join();
      expect(persisted).toContain('Resuming manual backfill from 2026-08-13');
      expect(persisted).toContain('days through 2026-08-12 were loaded by a previous attempt');
    });

    it('re-runs the final day when a previous attempt reached the end of the period', async () => {
      // Clamped rather than skipped: re-importing one stored day is idempotent, and the
      // connector still has to confirm its own field and catalog work.
      const { service, sourceConfigService, processSpawner } = createService();
      (processSpawner.spawnConnector as jest.Mock).mockResolvedValue(undefined);
      const run = createRun({
        additionalParams: { payload: BACKFILL, backfillProgress: { 'cfg-1': '2026-08-20' } },
      });

      await service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>
      );

      expect(processSpawner.spawnConnector).toHaveBeenCalled();
      expect(sourceConfigService.buildRunConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { StartDate: '2026-08-20', EndDate: '2026-08-20' },
        }),
        null
      );
    });

    it('keeps the progress of a configuration that is not running in this attempt', async () => {
      // cfg-1 finished on an earlier attempt; cfg-2 checkpointing now must not erase it.
      const { service, dataMartRunRepository, processSpawner, emitMessage } = createService();
      const dataMart = twoConfigDataMart();
      let configIndex = 0;
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        if (configIndex++ === 1) emitCompletedDay(emitMessage, '2026-08-05');
        return Promise.resolve();
      });
      const run = createRun({
        additionalParams: { payload: BACKFILL, backfillProgress: { 'cfg-1': '2026-08-20' } },
      });

      await service.executeInBackground(
        dataMart,
        run,
        run.additionalParams as Record<string, unknown>
      );

      const updates = progressUpdates(dataMartRunRepository);
      expect(updates.at(-1)?.[1].additionalParams).toEqual({
        payload: BACKFILL,
        backfillProgress: { 'cfg-1': '2026-08-20', 'cfg-2': '2026-08-05' },
      });
    });

    it('waits for an in-flight checkpoint before writing the terminal status', async () => {
      // A retry starts from the persisted checkpoint, so a status written first would strand
      // the days this attempt actually loaded. Comparing call order alone cannot show that:
      // a checkpoint that resolves immediately lands first whether or not it is awaited, so
      // the write is held open here and the run must not reach a terminal status until it
      // completes. Deleting the `await` in the configuration's `finally` fails this test.
      const { service, dataMartRunRepository, processSpawner, emitMessage } = createService();

      let releaseCheckpoint: () => void = () => undefined;
      const checkpointWritten = new Promise<void>(resolve => {
        releaseCheckpoint = resolve;
      });

      const terminalStatuses = [DataMartRunStatus.SUCCESS, DataMartRunStatus.FAILED];
      const terminalWrites = () =>
        (dataMartRunRepository.update as jest.Mock).mock.calls.filter(([, update]) =>
          terminalStatuses.includes(update.status)
        );

      (dataMartRunRepository.update as jest.Mock).mockImplementation(async (_criteria, update) => {
        if (update.additionalParams !== undefined) {
          await checkpointWritten;
        }
        return { affected: 1 };
      });
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitCompletedDay(emitMessage, '2026-08-11');
        return Promise.resolve();
      });

      const execution = service.executeInBackground(createDataMart(), createRun(), BACKFILL);
      // Let every microtask that does not depend on the checkpoint settle.
      await new Promise(resolve => setImmediate(resolve));

      expect(terminalWrites()).toHaveLength(0);

      releaseCheckpoint();
      await execution;

      expect(terminalWrites()).not.toHaveLength(0);
    });

    it('ignores a completed day the connector reported in an unusable form', async () => {
      const { service, dataMartRunRepository, processSpawner, emitMessage } = createService();
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitCompletedDay(emitMessage, 'the day before yesterday');
        return Promise.resolve();
      });

      await service.executeInBackground(createDataMart(), createRun(), BACKFILL);

      expect(progressUpdates(dataMartRunRepository)).toEqual([]);
    });

    it('does not fail the run when a checkpoint cannot be saved', async () => {
      // Losing a checkpoint only costs the retry an idempotent re-import.
      const { service, dataMartRunRepository, processSpawner, emitMessage } = createService();
      (dataMartRunRepository.update as jest.Mock).mockImplementation((_criteria, update) =>
        update.additionalParams !== undefined
          ? Promise.reject(new Error('database is gone'))
          : Promise.resolve({ affected: 1 })
      );
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitCompletedDay(emitMessage, '2026-08-11');
        emitSuccessMessageFor(emitMessage);
        return Promise.resolve();
      });

      await service.executeInBackground(createDataMart(), createRun(), BACKFILL);

      const statuses = (dataMartRunRepository.update as jest.Mock).mock.calls.map(
        ([, update]) => update.status
      );
      expect(statuses).toContain(DataMartRunStatus.SUCCESS);
    });
  });

  describe('backfill chain segments', () => {
    // 62 days requested: two segments, 2026-01-01..2026-01-31 and 2026-02-01..2026-03-03.
    const SEGMENT_1 = { startDate: '2026-01-01', endDate: '2026-01-31' };
    const SEGMENT_2 = { startDate: '2026-02-01', endDate: '2026-03-03' };

    const segmentPayload = (window: { startDate: string; endDate: string }) => ({
      runType: 'MANUAL_BACKFILL',
      data: { StartDate: window.startDate, EndDate: window.endDate },
    });

    const chainMeta = (overrides: Record<string, unknown> = {}) => ({
      id: 'chain-1',
      requestedStart: '2026-01-01',
      requestedEnd: '2026-03-03',
      segmentIndex: 1,
      segmentsTotal: 2,
      ...overrides,
    });

    const chainRun = (
      meta: Record<string, unknown> | null = chainMeta(),
      window = SEGMENT_1,
      progress?: string
    ) =>
      createRun({
        additionalParams: {
          payload: segmentPayload(window),
          ...(meta ? { backfill: meta } : {}),
          ...(progress ? { backfillProgress: { 'cfg-1': progress } } : {}),
        },
      });

    const emitDays = (emitMessage: (message: unknown) => void, days: string[]) =>
      days.forEach(date =>
        emitMessage({
          type: ConnectorMessageType.REQUESTED_DATE,
          at: new Date().toISOString(),
          date,
          toFormattedString: () => `[REQUESTED_DATE] ${date}`,
        })
      );

    const execute = (
      ctx: ReturnType<typeof createService>,
      run: DataMartRun,
      days: string[],
      { succeed = true }: { succeed?: boolean } = {}
    ) => {
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitDays(ctx.emitMessage, days);
        if (succeed) emitSuccessMessageFor(ctx.emitMessage);
        return Promise.resolve();
      });
      return ctx.service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>
      );
    };

    const writtenStatuses = (ctx: ReturnType<typeof createService>) =>
      (ctx.dataMartRunRepository.update as jest.Mock).mock.calls
        .map(([, update]) => update.status)
        .filter(Boolean);

    const persistedLogs = (ctx: ReturnType<typeof createService>) =>
      (ctx.dataMartRunRepository.update as jest.Mock).mock.calls
        .flatMap(([, update]) => update.logs ?? [])
        .map((entry: string) => JSON.parse(entry));

    const savedRuns = (ctx: ReturnType<typeof createService>) =>
      (ctx.dataMartRunRepository.save as jest.Mock).mock.calls.map(([entity]) => entity);

    it('finishes the segment run and queues the next segment as its own run', async () => {
      const ctx = createService();

      await execute(ctx, chainRun(), ['2026-01-30', '2026-01-31']);

      expect(ctx.sourceConfigService.buildRunConfig).toHaveBeenCalledWith(
        expect.objectContaining({ data: { StartDate: '2026-01-01', EndDate: '2026-01-31' } }),
        null
      );
      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.SUCCESS);

      expect(savedRuns(ctx)).toEqual([
        expect.objectContaining({
          dataMartId: 'dm-1',
          type: DataMartRunType.CONNECTOR,
          status: DataMartRunStatus.PENDING,
          createdById: 'user-1',
          runType: 'MANUAL',
          additionalParams: {
            payload: segmentPayload(SEGMENT_2),
            backfill: chainMeta({ segmentIndex: 2, anyLoaded: true }),
          },
        }),
      ]);
      expect(ctx.connectorRunTriggerService.createTrigger).toHaveBeenCalledTimes(1);
      expect(ctx.connectorRunTriggerService.createTrigger).toHaveBeenCalledWith({
        dataMartId: 'dm-1',
        projectId: 'proj-1',
        createdById: 'user-1',
        dataMartRunId: 'run-2',
        runType: 'MANUAL',
        payload: {
          payload: segmentPayload(SEGMENT_2),
          backfill: chainMeta({ segmentIndex: 2, anyLoaded: true }),
        },
      });
    });

    it('creates the next segment only after the previous one is terminal', async () => {
      const ctx = createService();

      await execute(ctx, chainRun(), ['2026-01-31']);

      const updateMock = ctx.dataMartRunRepository.update as jest.Mock;
      const terminalIndex = updateMock.mock.calls.findIndex(
        ([, update]) => update.status === DataMartRunStatus.SUCCESS
      );
      expect(terminalIndex).toBeGreaterThanOrEqual(0);
      // The status write is guarded: it only lands while the run is still PENDING/RUNNING.
      expect(updateMock.mock.calls[terminalIndex][0]).toMatchObject({ id: 'run-1' });

      const terminalOrder = updateMock.mock.invocationCallOrder[terminalIndex];
      const saveOrder = (ctx.dataMartRunRepository.save as jest.Mock).mock.invocationCallOrder[0];
      const triggerOrder = (ctx.connectorRunTriggerService.createTrigger as jest.Mock).mock
        .invocationCallOrder[0];
      expect(terminalOrder).toBeLessThan(saveOrder);
      expect(saveOrder).toBeLessThan(triggerOrder);
    });

    it('starts the next segment the day after the previous one ends', async () => {
      const ctx = createService();

      await execute(ctx, chainRun(), ['2026-01-31']);

      const queuedStart = (
        savedRuns(ctx)[0].additionalParams as ReturnType<typeof chainRun>['additionalParams'] & {
          payload: { data: { StartDate: string } };
        }
      ).payload.data.StartDate;
      const dayAfterPrevious = new Date(
        Date.parse(`${SEGMENT_1.endDate}T00:00:00.000Z`) + 86_400_000
      )
        .toISOString()
        .slice(0, 10);
      expect(queuedStart).toBe(dayAfterPrevious);
    });

    it('bills each completed segment by its own run id and publishes its outcome event', async () => {
      const ctx = createService();

      await execute(ctx, chainRun(), ['2026-01-31']);

      expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalledTimes(1);
      expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalledWith(
        expect.anything(),
        'run-1'
      );
      expect(ctx.eventDispatcher.publishExternal).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ status: 'successfully' }) })
      );
      // The schema refresh belongs to the chain's end, not to every segment.
      expect(ctx.dataMartService.actualizeSchema).not.toHaveBeenCalled();
    });

    it('records segment markers in run history', async () => {
      const ctx = createService();

      await execute(ctx, chainRun(), ['2026-01-31']);

      const logs = persistedLogs(ctx);
      expect(logs).toContainEqual(
        expect.objectContaining({
          metric: 'backfill_segment',
          tags: expect.objectContaining({ phase: 'started' }),
          message:
            'Backfill 2026-01-01 – 2026-03-03: loading part 1 of 2 (2026-01-01 – 2026-01-31)',
        })
      );
      expect(logs).toContainEqual(
        expect.objectContaining({
          metric: 'backfill_segment',
          value: 1,
          tags: {
            phase: 'completed',
            segmentStart: '2026-01-01',
            segmentEnd: '2026-01-31',
            backfillStart: '2026-01-01',
            backfillEnd: '2026-03-03',
            segmentsTotal: 2,
            loadedThrough: '2026-01-31',
            chainContinues: true,
          },
          message:
            'Backfill 2026-01-01 – 2026-03-03: part 1 of 2 (2026-01-01 – 2026-01-31) loaded — counted as 1 run',
        })
      );
    });

    it('finishes the chain on the last segment', async () => {
      const ctx = createService();

      await execute(ctx, chainRun(chainMeta({ segmentIndex: 2 }), SEGMENT_2), ['2026-03-03']);

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.SUCCESS);
      expect(ctx.dataMartRunRepository.save).not.toHaveBeenCalled();
      expect(ctx.connectorRunTriggerService.createTrigger).not.toHaveBeenCalled();
      expect(ctx.dataMartService.actualizeSchema).toHaveBeenCalledTimes(1);
      expect(persistedLogs(ctx)).toContainEqual(
        expect.objectContaining({
          tags: expect.objectContaining({ phase: 'completed', chainEnd: 'finished' }),
        })
      );
    });

    it('continues the chain past a failed segment', async () => {
      const ctx = createService();

      await execute(ctx, chainRun(), ['2026-01-10'], { succeed: false });

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.FAILED);
      expect(savedRuns(ctx)).toEqual([
        expect.objectContaining({
          additionalParams: expect.objectContaining({
            backfill: chainMeta({ segmentIndex: 2 }),
          }),
        }),
      ]);
      expect(ctx.projectBilling.registerConnectorRunConsumption).not.toHaveBeenCalled();
      expect(ctx.eventDispatcher.publishExternal).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ status: 'unsuccessfully' }) })
      );
      expect(persistedLogs(ctx)).toContainEqual(
        expect.objectContaining({
          tags: expect.objectContaining({
            phase: 'failed',
            loadedThrough: '2026-01-10',
            chainContinues: true,
          }),
          message:
            'Backfill 2026-01-01 – 2026-03-03: part 1 of 2 (2026-01-01 – 2026-01-31) failed; days through 2026-01-10 were loaded',
        })
      );
    });

    it('continues the chain after several failed segments in a row', async () => {
      const ctx = createService();
      const meta = chainMeta({ segmentIndex: 4, segmentsTotal: 5 });

      await execute(ctx, chainRun(meta), [], { succeed: false });

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.FAILED);
      expect(savedRuns(ctx)).toEqual([
        expect.objectContaining({
          additionalParams: expect.objectContaining({
            backfill: chainMeta({ segmentIndex: 5, segmentsTotal: 5 }),
          }),
        }),
      ]);
      expect(ctx.connectorRunTriggerService.createTrigger).toHaveBeenCalledTimes(1);
      expect(persistedLogs(ctx)).toContainEqual(
        expect.objectContaining({
          tags: expect.objectContaining({ phase: 'failed', chainContinues: true }),
        })
      );
    });

    it('ends the chain after one run for a connector without dated nodes', async () => {
      // A catalog node ignores the window and never reports a day; the one run it got
      // already loaded the whole source.
      const ctx = createService();

      await execute(ctx, chainRun(), []);

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.SUCCESS);
      expect(ctx.dataMartRunRepository.save).not.toHaveBeenCalled();
      expect(ctx.connectorRunTriggerService.createTrigger).not.toHaveBeenCalled();
      expect(persistedLogs(ctx)).toContainEqual(
        expect.objectContaining({ tags: expect.objectContaining({ chainEnd: 'finished' }) })
      );
    });

    it('does not mistake a resumed segment that only re-checks its last day for a dateless one', async () => {
      // The first attempt loaded the whole window before an interruption; the resumed
      // attempt re-checks one day and reports no new date. The recorded checkpoint still
      // proves the connector is dated, so the chain must continue.
      const ctx = createService();

      await execute(ctx, chainRun(chainMeta(), SEGMENT_1, '2026-01-31'), []);

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.SUCCESS);
      expect(ctx.dataMartRunRepository.save).toHaveBeenCalledTimes(1);
    });

    it('queues nothing and bills nothing when a cancel wins the status write', async () => {
      const ctx = createService();
      (ctx.dataMartRunRepository.update as jest.Mock).mockImplementation(
        (criteria: Record<string, unknown>, update: Record<string, unknown>) =>
          Promise.resolve({
            affected: update.status && update.status !== DataMartRunStatus.RUNNING ? 0 : 1,
          })
      );

      await execute(ctx, chainRun(), ['2026-01-31']);

      expect(ctx.dataMartRunRepository.save).not.toHaveBeenCalled();
      expect(ctx.connectorRunTriggerService.createTrigger).not.toHaveBeenCalled();
      expect(ctx.projectBilling.registerConnectorRunConsumption).not.toHaveBeenCalled();
      expect(ctx.eventDispatcher.publishExternal).not.toHaveBeenCalled();
    });

    it('stops the chain when the run is aborted after its segment succeeded', async () => {
      const ctx = createService();
      const controller = new AbortController();
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitDays(ctx.emitMessage, ['2026-01-31']);
        emitSuccessMessageFor(ctx.emitMessage);
        controller.abort();
        return Promise.resolve();
      });
      const run = chainRun();

      await ctx.service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>,
        controller.signal
      );

      expect(ctx.dataMartRunRepository.save).not.toHaveBeenCalled();
      expect(ctx.connectorRunTriggerService.createTrigger).not.toHaveBeenCalled();
    });

    it('keeps the honest outcome and defers the next segment when queueing it fails', async () => {
      const ctx = createService();
      (ctx.dataMartRunRepository.save as jest.Mock).mockRejectedValue(
        new Error('database is gone')
      );

      await execute(ctx, chainRun(), ['2026-01-31']);

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.SUCCESS);
      const lastWrite = (ctx.dataMartRunRepository.update as jest.Mock).mock.calls.at(-1)![1];
      expect(lastWrite.loaded).toBe(true);
      expect(lastWrite.logs.join()).toContain('Could not queue the next backfill segment.');
      expect(lastWrite.logs.join()).toContain('continues automatically within 15 minutes');
      // The database error is for the server log; the run log is user-visible.
      expect(lastWrite.logs.join()).not.toContain('database is gone');
      // The segment itself completed: it is billed and reported as any finished run.
      expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalledWith(
        expect.anything(),
        'run-1'
      );
      expect(ctx.eventDispatcher.publishExternal).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ status: 'successfully' }) })
      );
    });

    it('interrupts without billing or chaining when shutdown cuts a segment short', async () => {
      const ctx = createService();
      (ctx.gracefulShutdownService.isInShutdownMode as jest.Mock)
        .mockReturnValueOnce(false)
        .mockReturnValue(true);

      await execute(ctx, chainRun(), ['2026-01-10'], { succeed: false });

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.INTERRUPTED);
      expect(ctx.dataMartRunRepository.save).not.toHaveBeenCalled();
      expect(ctx.connectorRunTriggerService.createTrigger).not.toHaveBeenCalled();
      expect(ctx.projectBilling.registerConnectorRunConsumption).not.toHaveBeenCalled();
      expect(persistedLogs(ctx).map(entry => entry.tags?.phase)).not.toContain('completed');
      expect(persistedLogs(ctx).map(entry => entry.tags?.phase)).not.toContain('failed');
    });

    it('writes a FAILED segment and queues its successor when shutdown begins during the terminal write', async () => {
      const ctx = createService();
      // The flag flips while the terminal write merges the persisted logs: after the run has
      // decided its status and whether the chain continues. Status and successor must agree.
      (ctx.dataMartRunRepository.findOne as jest.Mock).mockImplementation(() => {
        (ctx.gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
        return Promise.resolve(null);
      });

      await execute(ctx, chainRun(), ['2026-01-10'], { succeed: false });

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.FAILED);
      expect(writtenStatuses(ctx)).not.toContain(DataMartRunStatus.INTERRUPTED);
      expect(savedRuns(ctx)).toHaveLength(1);
      expect(ctx.connectorRunTriggerService.createTrigger).toHaveBeenCalledTimes(1);
      expect(ctx.eventDispatcher.publishExternal).toHaveBeenCalledWith(
        expect.objectContaining({ payload: expect.objectContaining({ status: 'unsuccessfully' }) })
      );
    });

    it('queues the successor of a fully successful segment when shutdown begins after the run', async () => {
      const ctx = createService();
      (ctx.gracefulShutdownService.isInShutdownMode as jest.Mock)
        .mockReturnValueOnce(false)
        .mockReturnValue(true);

      await execute(ctx, chainRun(), ['2026-01-31']);

      // It lands SUCCESS, so nothing would resume it: the repair sweep must not be the one to
      // queue the next segment after every deploy.
      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.SUCCESS);
      expect(savedRuns(ctx)).toHaveLength(1);
      expect(ctx.connectorRunTriggerService.createTrigger).toHaveBeenCalledTimes(1);
      expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalledWith(
        expect.anything(),
        'run-1'
      );
      expect(persistedLogs(ctx)).toContainEqual(
        expect.objectContaining({
          tags: expect.objectContaining({ phase: 'completed', chainContinues: true }),
        })
      );
    });

    it('keeps the terminal marker when the segment filled the log buffer', async () => {
      const ctx = createService();
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        for (let line = 0; line < MAX_MERGED_RUN_OUTPUT_ENTRIES + 200; line++) {
          ctx.emitMessage({
            type: ConnectorMessageType.LOG,
            at: new Date().toISOString(),
            message: `line ${line}`,
            toFormattedString: () => `[LOG] line ${line}`,
          });
        }
        emitDays(ctx.emitMessage, ['2026-01-31']);
        emitSuccessMessageFor(ctx.emitMessage);
        return Promise.resolve();
      });
      const run = chainRun();

      await ctx.service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>
      );

      const terminalWrite = (ctx.dataMartRunRepository.update as jest.Mock).mock.calls.find(
        ([, update]) => update.status === DataMartRunStatus.SUCCESS
      )![1];
      const logs = (terminalWrite.logs as string[]).map(entry => JSON.parse(entry));
      // Exactly at the merged cap: nothing was trimmed, so no truncation notice was prepended
      // and the `started` marker is still the first entry.
      expect(logs).toHaveLength(MAX_MERGED_RUN_OUTPUT_ENTRIES);
      expect(logs[0]).toMatchObject({
        metric: 'backfill_segment',
        tags: expect.objectContaining({ phase: 'started' }),
      });
      expect(logs.at(-1)).toMatchObject({
        metric: 'backfill_segment',
        tags: { phase: 'completed', loadedThrough: '2026-01-31', chainContinues: true },
      });
    });

    describe('with several configurations', () => {
      const twoConfigDataMart = () =>
        createDataMart({
          definition: {
            connector: {
              source: {
                name: 'TestConnector',
                node: 'test_node',
                fields: ['field1'],
                configuration: [
                  { _id: 'cfg-1', param: 'account-1' },
                  { _id: 'cfg-2', param: 'account-2' },
                ],
              },
              storage: { fullyQualifiedName: 'dataset.table' },
            },
          },
        });

      // Configuration 1 loads `firstDays` and succeeds; configuration 2 loads `secondDays` and fails.
      const executeWithFailingSecond = (
        ctx: ReturnType<typeof createService>,
        firstDays: string[],
        secondDays: string[]
      ) => {
        let spawnCount = 0;
        (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
          spawnCount += 1;
          if (spawnCount === 1) {
            emitDays(ctx.emitMessage, firstDays);
            emitSuccessMessageFor(ctx.emitMessage);
          } else {
            emitDays(ctx.emitMessage, secondDays);
          }
          return Promise.resolve();
        });
        const run = chainRun();
        return ctx.service.executeInBackground(
          twoConfigDataMart(),
          run,
          run.additionalParams as Record<string, unknown>
        );
      };

      it('bills a failed segment once when one of its configurations loaded data', async () => {
        const ctx = createService();

        await executeWithFailingSecond(ctx, ['2026-01-31'], ['2026-01-20']);

        expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.FAILED);
        expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalledTimes(1);
        expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalledWith(
          expect.anything(),
          'run-1'
        );
        expect(persistedLogs(ctx)).toContainEqual(
          expect.objectContaining({
            message:
              'Backfill 2026-01-01 – 2026-03-03: part 1 of 2 (2026-01-01 – 2026-01-31) failed; days through 2026-01-20 were loaded — counted as 1 run',
          })
        );
        // The chain goes on regardless: failure isolation.
        expect(savedRuns(ctx)).toHaveLength(1);
      });

      it('reports the frontier of the configurations that checkpointed, and how many did', async () => {
        const ctx = createService();

        await executeWithFailingSecond(ctx, ['2026-01-31'], []);

        expect(persistedLogs(ctx)).toContainEqual(
          expect.objectContaining({
            tags: expect.objectContaining({ phase: 'failed', loadedThrough: '2026-01-31' }),
            message:
              'Backfill 2026-01-01 – 2026-03-03: part 1 of 2 (2026-01-01 – 2026-01-31) failed; days through 2026-01-31 were loaded (1 of 2 configurations) — counted as 1 run',
          })
        );
      });
    });

    it('stops the chain and names the unloaded period when the project is restricted', async () => {
      const ctx = createService();
      const { ProjectOperationBlockedException } =
        await import('../../../common/exceptions/project-operation-blocked.exception');
      (ctx.projectBilling.verifyCanPerformOperations as jest.Mock).mockRejectedValue(
        new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
      );
      const run = chainRun();

      await ctx.service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>
      );

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.RESTRICTED);
      expect(ctx.dataMartRunRepository.save).not.toHaveBeenCalled();
      expect(ctx.connectorRunTriggerService.createTrigger).not.toHaveBeenCalled();
      expect(ctx.projectBilling.registerConnectorRunConsumption).not.toHaveBeenCalled();
      expect(persistedLogs(ctx)).toContainEqual(
        expect.objectContaining({
          tags: expect.objectContaining({
            phase: 'failed',
            chainContinues: false,
            chainEnd: 'stopped',
          }),
          message:
            'Backfill stopped: the project is restricted; parts 1–2 (2026-01-01 – 2026-03-03) were not loaded.',
        })
      );
    });

    it('actualizes the schema after a segment that reported fields even though the chain continues', async () => {
      const ctx = createService();
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        ctx.emitMessage({
          type: ConnectorMessageType.FIELDS_UPDATE,
          at: new Date().toISOString(),
          fields: ['field1', 'field2'],
          toFormattedString: () => '[FIELDS_UPDATE]',
        });
        emitDays(ctx.emitMessage, ['2026-01-31']);
        emitSuccessMessageFor(ctx.emitMessage);
        return Promise.resolve();
      });
      const run = chainRun();

      await ctx.service.executeInBackground(
        createDataMart(),
        run,
        run.additionalParams as Record<string, unknown>
      );

      expect(savedRuns(ctx)).toHaveLength(1);
      expect(ctx.dataMartService.updateConnectorSourceFields).toHaveBeenCalledTimes(1);
      expect(ctx.dataMartService.actualizeSchema).toHaveBeenCalledTimes(1);
    });

    it('windows the next segment by the size the chain was planned with', async () => {
      const ctx = createService();
      // 62 days at 10 days a segment: the chain was planned before the default changed to 31.
      const meta = chainMeta({ segmentDays: 10, segmentsTotal: 7 });

      await execute(ctx, chainRun(meta, { startDate: '2026-01-01', endDate: '2026-01-10' }), [
        '2026-01-10',
      ]);

      expect(savedRuns(ctx)).toEqual([
        expect.objectContaining({
          additionalParams: {
            payload: segmentPayload({ startDate: '2026-01-11', endDate: '2026-01-20' }),
            backfill: { ...meta, segmentIndex: 2, anyLoaded: true },
          },
        }),
      ]);
    });

    it('leaves a backfill of up to 31 days a single run without chain metadata', async () => {
      const ctx = createService();
      const run = chainRun(null, { startDate: '2026-08-01', endDate: '2026-08-31' });

      await execute(ctx, run, ['2026-08-31']);

      expect(writtenStatuses(ctx)).toContain(DataMartRunStatus.SUCCESS);
      expect(ctx.dataMartRunRepository.save).not.toHaveBeenCalled();
      expect(ctx.connectorRunTriggerService.createTrigger).not.toHaveBeenCalled();
      expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalledWith(
        expect.anything(),
        'run-1'
      );
      expect(persistedLogs(ctx).map(entry => entry.metric)).not.toContain('backfill_segment');
    });
  });

  it('forwards manifest with logo stripped for a custom connector', async () => {
    const { service, processSpawner, connectorDefinitionService } = createService();
    (connectorDefinitionService.tryResolveManifest as jest.Mock).mockResolvedValue({
      name: 'CustomConnector',
      logo: 'data:image/png;base64,abc123',
      streams: [],
    });

    await service.executeInBackground(createDataMart(), createRun(), null);

    const seventhArg = (processSpawner.spawnConnector as jest.Mock).mock.calls[0][6];
    expect(seventhArg).toBeDefined();
    expect(seventhArg).toHaveProperty('name', 'CustomConnector');
    expect(seventhArg).not.toHaveProperty('logo');
    expect(seventhArg).toHaveProperty('streams');
  });

  it('forwards null manifest for a bundled connector', async () => {
    const { service, processSpawner, connectorDefinitionService } = createService();
    (connectorDefinitionService.tryResolveManifest as jest.Mock).mockResolvedValue(null);

    await service.executeInBackground(createDataMart(), createRun(), null);

    const seventhArg = (processSpawner.spawnConnector as jest.Mock).mock.calls[0][6];
    expect(seventhArg).toBeNull();
  });

  it('persists REQUESTED_DATE messages to run logs and still updates connector state', async () => {
    const {
      service,
      processSpawner,
      connectorStateService,
      dataMartRunRepository,
      emitMessage,
      emitSuccessMessage,
    } = createService();
    const dataMart = createDataMart();

    (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
      emitMessage({
        type: ConnectorMessageType.REQUESTED_DATE,
        at: '2026-05-02T12:00:00.000Z',
        date: '2026-05-01',
        toFormattedString: () => '[REQUESTED_DATE] 2026-05-01',
      });
      emitSuccessMessage();
      return Promise.resolve();
    });

    await service.executeInBackground(dataMart, createRun(), null);

    expect(connectorStateService.updateState).toHaveBeenCalledWith('dm-1', 'cfg-1', {
      state: { date: '2026-05-01' },
      at: '2026-05-02T12:00:00.000Z',
    });

    const finalRunUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls
      .map(call => call[1])
      .find(update => update.status === DataMartRunStatus.SUCCESS);

    expect(finalRunUpdate).toBeDefined();
    const persistedLogs = (finalRunUpdate.logs as string[]).map(entry => JSON.parse(entry));
    expect(persistedLogs).toContainEqual(
      expect.objectContaining({
        type: ConnectorMessageType.REQUESTED_DATE,
        date: '2026-05-01',
        at: '2026-05-02T12:00:00.000Z',
      })
    );
  });

  /**
   * `addMessageToArray` has always taken a `maxCount`, and not one call site passed one,
   * so a run's four message buffers grew for the whole of its lifetime. The bound that
   * matters is not memory: the flusher turns each buffered message into repeated writes
   * of the whole JSON column, so an unbounded buffer is an unbounded per-write cost.
   *
   * The cap is the merged-output cap, because that is the number of entries that can
   * actually reach the database — `capMergedEntries` discards everything past it at the
   * terminal write, so buffering more than that was always waste.
   */
  it('caps a run-scoped message buffer instead of letting a runaway connector grow it without bound', async () => {
    const { service, processSpawner, emitMessage, emitSuccessMessage, dataMartRunRepository } =
      createService();
    // The per-message logger call is the expensive part of emitting this many, and it is
    // not what is under test.
    const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    try {
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        for (let i = 0; i < MAX_MERGED_RUN_OUTPUT_ENTRIES + 5; i++) {
          emitMessage({
            type: ConnectorMessageType.LOG,
            at: '2026-05-02T12:00:00.000Z',
            message: `line ${i}`,
            toFormattedString: () => `[LOG] line ${i}`,
          });
        }
        emitSuccessMessage();
        return Promise.resolve();
      });

      await service.executeInBackground(createDataMart(), createRun(), null);

      const finalRunUpdate = (dataMartRunRepository.update as jest.Mock).mock.calls
        .map(call => call[1])
        .find(update => update.status === DataMartRunStatus.SUCCESS);
      const persistedLogs = finalRunUpdate.logs as string[];

      // The buffer bound and the merged bound have to compose: the buffer's "cap reached"
      // entry fits, one slot stays free for a backfill segment's terminal marker, so the
      // terminal write has nothing to trim and must not claim a previous attempt was truncated.
      expect(persistedLogs).toHaveLength(MAX_MERGED_RUN_OUTPUT_ENTRIES - 1);
      expect(persistedLogs[persistedLogs.length - 1]).toContain('Maximum number of messages');
      expect(persistedLogs[0]).not.toContain('earlier entries from previous attempts');
    } finally {
      logSpy.mockRestore();
      warnSpy.mockRestore();
    }
  }, 30000);

  describe('createRunLogFlusher', () => {
    // Unit-level companion to the sweep-driven resume test above: that one proves the
    // flag is computed correctly from the real status churn, this one proves the flag
    // still disables streaming.
    it('returns null for a run that already carries an earlier attempt output', () => {
      const { service } = createService();

      const flusher = service['createRunLogFlusher']('run-1', [], [], true);
      expect(flusher).toBeNull();
    });

    it('returns a flusher whose write persists the serialized snapshot for a fresh run', async () => {
      const { service, dataMartRunRepository } = createService();
      const liveLogs: ConnectorMessage[] = [];
      const liveErrors: ConnectorMessage[] = [];
      const flusher = service['createRunLogFlusher']('run-1', liveLogs, liveErrors, false);
      expect(flusher).not.toBeNull();

      liveLogs.push({
        type: ConnectorMessageType.LOG,
        at: '2026-05-02T12:00:00.000Z',
        message: 'hello',
        toFormattedString: () => '[LOG] hello',
      } as unknown as ConnectorMessage);

      await flusher!.flushIfDirty();

      expect(dataMartRunRepository.update).toHaveBeenCalledWith('run-1', {
        logs: [JSON.stringify(liveLogs[0])],
        errors: null,
      });
    });

    /**
     * The snapshot used to be `liveLogs.map(JSON.stringify)`: every flush re-serialized
     * every message the run had produced so far, so a run emitting n messages paid
     * O(n^2) serialization for the same bytes. Only the entries added since the last
     * snapshot are new; the rest were serialized on an earlier tick and cannot have
     * changed, because a buffered message is never mutated after it is pushed.
     */
    it('serializes each message once across successive flushes, not the whole buffer every time', async () => {
      const { service } = createService();
      const liveLogs: ConnectorMessage[] = [];
      const flusher = service['createRunLogFlusher']('run-1', liveLogs, [], false)!;

      // A getter is read exactly once per JSON.stringify of its message, which makes
      // "how many times was this message serialized" directly observable.
      let reads = 0;
      const countingMessage = (index: number): ConnectorMessage => {
        const message = {
          type: ConnectorMessageType.LOG,
          at: '2026-05-02T12:00:00.000Z',
          toFormattedString: () => `[LOG] line ${index}`,
        } as unknown as ConnectorMessage;
        Object.defineProperty(message, 'message', {
          enumerable: true,
          get: () => {
            reads += 1;
            return `line ${index}`;
          },
        });
        return message;
      };

      for (let i = 0; i < 4; i++) {
        liveLogs.push(countingMessage(i));
        await flusher.flushIfDirty();
      }

      // Four messages, four serializations — not 1 + 2 + 3 + 4.
      expect(reads).toBe(4);
    });

    /**
     * Load-bearing for the terminal de-duplication: `persistedSnapshot()` is subtracted
     * from the persisted baseline on the assumption that it describes exactly what this
     * flusher WROTE. A snapshot that aliased the growing buffer would instead describe
     * the run's final state, and the terminal write would then strip entries that were
     * never flushed — losing them outright, which `discountFlushedEntries` is explicitly
     * written to avoid.
     */
    it('hands every flush its own snapshot array, so persistedSnapshot() cannot drift with the buffer', async () => {
      const { service, dataMartRunRepository } = createService();
      const liveLogs: ConnectorMessage[] = [];
      const flusher = service['createRunLogFlusher']('run-1', liveLogs, [], false)!;
      const message = (text: string): ConnectorMessage =>
        ({
          type: ConnectorMessageType.LOG,
          at: '2026-05-02T12:00:00.000Z',
          message: text,
          toFormattedString: () => `[LOG] ${text}`,
        }) as unknown as ConnectorMessage;

      liveLogs.push(message('first'));
      await flusher.flushIfDirty();
      const firstWrite = (dataMartRunRepository.update as jest.Mock).mock.calls[0][1] as {
        logs: string[];
      };

      liveLogs.push(message('second'));
      await flusher.flushIfDirty();

      expect(firstWrite.logs).toHaveLength(1);
      expect(flusher.persistedSnapshot()?.logs).toHaveLength(2);
    });

    /**
     * The flusher and the terminal write describe the SAME execution: the flusher
     * replaces the row's logs with a live snapshot as the run goes, and
     * `updateRunStatus` then concatenates its own captured output onto whatever is
     * persisted — which by then is that snapshot. Every message the flusher managed to
     * write therefore lands a second time, doubling run history, halving the effective
     * 6 MiB output budget, and repeating each error in the failure notification.
     *
     * A stateful repository double is what makes this observable: with `findOne`
     * hard-wired to null the two writes never meet.
     */
    it('does not persist a message the flusher already wrote a second time', async () => {
      const { service, dataMartRunRepository, processSpawner, configService, emitSuccessMessage } =
        createService();

      const row: { logs: string[] | null; errors: string[] | null } = { logs: null, errors: null };
      (dataMartRunRepository.findOne as jest.Mock).mockImplementation(async () => ({ ...row }));

      let resolveFlushed: () => void = () => undefined;
      const flushed = new Promise<void>(resolve => {
        resolveFlushed = resolve;
      });
      (dataMartRunRepository.update as jest.Mock).mockImplementation(
        async (_criteria: unknown, patch: Record<string, unknown>) => {
          if (patch.logs !== undefined) row.logs = patch.logs as string[] | null;
          if (patch.errors !== undefined) row.errors = patch.errors as string[] | null;
          // A logs write with no status is the flusher's intermediate snapshot.
          if (patch.status === undefined && patch.logs) resolveFlushed();
          return { affected: 1 };
        }
      );

      // Flush almost immediately instead of after the 2s default, so the run really
      // does have an intermediate write for the terminal one to collide with.
      (configService.get as jest.Mock).mockImplementation((key: string, def: unknown) =>
        key === 'CONNECTOR_RUN_LOG_FLUSH_INTERVAL_MS' ? 1 : def
      );

      // Hold the connector open until the flusher has actually persisted a snapshot,
      // so the collision is deterministic rather than a race against the interval.
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        emitSuccessMessage();
        await flushed;
      });

      await service.executeInBackground(createDataMart(), createRun(), null);

      // Exactly one message was emitted by the run, so exactly one entry may be stored.
      expect(row.logs).toEqual([expect.stringContaining('"status":3')]);
      expect(row.errors).toBeNull();
    });
  });

  describe('bound Credentials', () => {
    const MISFIT =
      "This Data Mart's Credential no longer fits its connector. Select a fitting Credential.";
    const boundConfig = { _id: 'cfg-1', Token: 'credential-token' };
    const bound = {
      config: boundConfig,
      credentialId: 'cred-9',
      expected: { generated_refresh_token: 'old-token' },
      keyParameters: ['Token'],
    };
    const finalErrors = (dataMartRunRepository: Repository<DataMartRun>): unknown[] =>
      (
        (dataMartRunRepository.update as jest.Mock).mock.calls.find(
          call => call[1]?.status === DataMartRunStatus.FAILED
        )![1].errors as string[]
      ).map(entry => JSON.parse(entry));

    it('an unbound configuration falls back to the old row', async () => {
      const {
        service,
        processSpawner,
        credentialInjector,
        sourceCredentialInjector,
        sourceConfigService,
        connectorSourceCredentialsService,
        credentialService,
        emitMessage,
        emitSuccessMessage,
      } = createService();
      const dataMart = createDataMart();
      getFirstSourceConfig(dataMart)._secrets_id = 'old-row';
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitMessage({
          type: ConnectorMessageType.CREDENTIALS_UPDATE,
          at: new Date().toISOString(),
          credentials: { generated_refresh_token: 'new-token' },
        });
        emitSuccessMessage();
        return Promise.resolve();
      });

      await service.executeInBackground(dataMart, createRun(), null);

      expect(sourceCredentialInjector.resolveBoundConfig).toHaveBeenCalledWith(
        'proj-1',
        'dm-1',
        'TestConnector',
        'cfg-1',
        getFirstSourceConfig(dataMart),
        null
      );
      expect(credentialInjector.refreshCredentialsForConfig).toHaveBeenCalled();
      expect((sourceConfigService.buildSourceConfig as jest.Mock).mock.calls[0][3]).toEqual(
        expect.objectContaining({ _secrets_id: 'old-row' })
      );
      expect(connectorSourceCredentialsService.updateCredentialFields).toHaveBeenCalledWith(
        'old-row',
        'proj-1',
        { generated_refresh_token: 'new-token' }
      );
      expect(credentialService.updateSecretFields).not.toHaveBeenCalled();
      expect((processSpawner.spawnConnector as jest.Mock).mock.calls[0][7]).toBeUndefined();
    });

    it("runs a bound configuration on its Credential's values and key parameters", async () => {
      const {
        service,
        processSpawner,
        credentialInjector,
        sourceCredentialInjector,
        sourceConfigService,
        connectorDefinitionService,
      } = createService();
      (sourceCredentialInjector.resolveBoundConfig as jest.Mock).mockResolvedValue(bound);
      const manifest = { name: 'AcmeApi', nodes: {} };
      const dataMart = createDataMart();
      (connectorDefinitionService.tryResolveManifest as jest.Mock).mockResolvedValue(manifest);

      await service.executeInBackground(dataMart, createRun(), null);

      expect(sourceCredentialInjector.resolveBoundConfig).toHaveBeenCalledWith(
        'proj-1',
        'dm-1',
        'TestConnector',
        'cfg-1',
        getFirstSourceConfig(dataMart),
        manifest
      );
      expect(credentialInjector.refreshCredentialsForConfig).not.toHaveBeenCalled();
      expect((sourceConfigService.buildSourceConfig as jest.Mock).mock.calls[0][3]).toBe(
        boundConfig
      );
      expect((processSpawner.spawnConnector as jest.Mock).mock.calls[0][7]).toEqual(['Token']);
    });

    it('a rotated refresh token is written into the Credential', async () => {
      const {
        service,
        processSpawner,
        sourceCredentialInjector,
        connectorSourceCredentialsService,
        credentialService,
        emitMessage,
        emitSuccessMessage,
      } = createService();
      (sourceCredentialInjector.resolveBoundConfig as jest.Mock).mockResolvedValue(bound);
      const dataMart = createDataMart();
      getFirstSourceConfig(dataMart)._secrets_id = 'old-row';
      (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
        emitMessage({
          type: ConnectorMessageType.CREDENTIALS_UPDATE,
          at: new Date().toISOString(),
          credentials: { generated_refresh_token: 'new-token' },
        });
        emitSuccessMessage();
        return Promise.resolve();
      });

      await service.executeInBackground(dataMart, createRun(), null);

      expect(credentialService.updateSecretFields).toHaveBeenCalledWith(
        'cred-9',
        'proj-1',
        { generated_refresh_token: 'new-token' },
        { generated_refresh_token: 'old-token' }
      );
      expect(connectorSourceCredentialsService.updateCredentialFields).not.toHaveBeenCalled();
      expect(connectorSourceCredentialsService.getCredentialsById).not.toHaveBeenCalled();
    });

    describe('a rotated token reported during the run', () => {
      const rotation = (token: string) => ({
        type: ConnectorMessageType.CREDENTIALS_UPDATE,
        at: new Date().toISOString(),
        credentials: { generated_refresh_token: token },
      });
      const settle = () => new Promise(resolve => setImmediate(resolve));
      const finalUpdate = (dataMartRunRepository: Repository<DataMartRun>) =>
        (dataMartRunRepository.update as jest.Mock).mock.calls
          .map(call => call[1])
          .find(
            update => update.status !== undefined && update.status !== DataMartRunStatus.RUNNING
          );

      /** A bound run whose runner reports `tokens` in turn, each after the previous was handled. */
      const runRotating = async (tokens: string[], during?: () => void) => {
        const created = createService();
        const { processSpawner, sourceCredentialInjector, emitMessage, emitSuccessMessage } =
          created;
        (sourceCredentialInjector.resolveBoundConfig as jest.Mock).mockResolvedValue(bound);
        (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
          for (const token of tokens) {
            emitMessage(rotation(token));
            await settle();
          }
          during?.();
          emitSuccessMessage();
        });
        return created;
      };

      it('is stored while the run is still going', async () => {
        let storedDuringRun: unknown[][] = [];
        const created = await runRotating(['new-token'], () => {
          storedDuringRun = [
            ...(created.credentialService.updateSecretFields as jest.Mock).mock.calls,
          ];
        });

        await created.service.executeInBackground(createDataMart(), createRun(), null);

        expect(storedDuringRun).toEqual([
          [
            'cred-9',
            'proj-1',
            { generated_refresh_token: 'new-token' },
            { generated_refresh_token: 'old-token' },
          ],
        ]);
        expect(created.credentialService.updateSecretFields).toHaveBeenCalledTimes(1);
      });

      it('a second rotation in one run is checked against the first', async () => {
        const { service, credentialService } = await runRotating(['token-1', 'token-2']);

        await service.executeInBackground(createDataMart(), createRun(), null);

        expect((credentialService.updateSecretFields as jest.Mock).mock.calls).toEqual([
          [
            'cred-9',
            'proj-1',
            { generated_refresh_token: 'token-1' },
            { generated_refresh_token: 'old-token' },
          ],
          [
            'cred-9',
            'proj-1',
            { generated_refresh_token: 'token-2' },
            { generated_refresh_token: 'token-1' },
          ],
        ]);
      });

      it('that loses its compare-and-set leaves a warning, stops the later writes, and the run succeeds', async () => {
        const { service, credentialService, dataMartRunRepository } = await runRotating([
          'token-1',
          'token-2',
        ]);
        (credentialService.updateSecretFields as jest.Mock).mockResolvedValue({ updated: false });
        jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

        await service.executeInBackground(createDataMart(), createRun(), null);

        expect(credentialService.updateSecretFields).toHaveBeenCalledTimes(1);
        const final = finalUpdate(dataMartRunRepository);
        expect(final.status).toBe(DataMartRunStatus.SUCCESS);
        expect((final.logs as string[]).join('\n')).toMatch(/could not be saved/i);
        expect(final.errors).toBeNull();
      });

      it("whose write throws fails the configuration with 'Failed to update connector credentials'", async () => {
        const { service, credentialService, dataMartRunRepository } = await runRotating([
          'token-1',
          'token-2',
        ]);
        (credentialService.updateSecretFields as jest.Mock).mockRejectedValue(new Error('db down'));
        jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

        await service.executeInBackground(createDataMart(), createRun(), null);

        expect(credentialService.updateSecretFields).toHaveBeenCalledTimes(1);
        const final = finalUpdate(dataMartRunRepository);
        expect(final.status).toBe(DataMartRunStatus.FAILED);
        expect(JSON.stringify(final.errors)).toContain(
          'Failed to update connector credentials: db down'
        );
        expect(JSON.stringify(final)).not.toContain('token-1');
      });

      describe('the rotation lease', () => {
        const leased = {
          ...bound,
          rotationLease: { credentialId: 'cred-9', leaseId: 'lease-1' },
        };
        const released = [['cred-9', 'lease-1']];

        /** A leased run like `runRotating`, with the releases seen while the runner was still going. */
        const runLeased = async (tokens: string[]) => {
          const seen = { duringRun: [] as unknown[][] };
          const created = await runRotating(tokens, () => {
            seen.duringRun = [
              ...(created.credentialService.releaseRotation as jest.Mock).mock.calls,
            ];
          });
          (created.sourceCredentialInjector.resolveBoundConfig as jest.Mock).mockResolvedValue(
            leased
          );
          return { ...created, seen };
        };

        it('is released after the first stored rotation, before a second write', async () => {
          const { service, credentialService, seen } = await runLeased(['token-1', 'token-2']);

          await service.executeInBackground(createDataMart(), createRun(), null);

          expect(seen.duringRun).toEqual(released);
          expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
          const release = (credentialService.releaseRotation as jest.Mock).mock.invocationCallOrder;
          const writes = (credentialService.updateSecretFields as jest.Mock).mock
            .invocationCallOrder;
          expect(writes[0]).toBeLessThan(release[0]);
          expect(release[0]).toBeLessThan(writes[1]);
        });

        it('is released at once after a lost write', async () => {
          const { service, credentialService, seen } = await runLeased(['token-1']);
          (credentialService.updateSecretFields as jest.Mock).mockResolvedValue({ updated: false });
          jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

          await service.executeInBackground(createDataMart(), createRun(), null);

          expect(seen.duringRun).toEqual(released);
          expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
        });

        it('is kept after an update with no storable token, until the run ends', async () => {
          const { service, credentialService, seen } = await runLeased(['']);

          await service.executeInBackground(createDataMart(), createRun(), null);

          expect(credentialService.updateSecretFields).not.toHaveBeenCalled();
          expect(seen.duringRun).toEqual([]);
          expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
        });

        it('is released when the run stores no rotation', async () => {
          const { service, credentialService } = await runLeased([]);

          await service.executeInBackground(createDataMart(), createRun(), null);

          expect(credentialService.updateSecretFields).not.toHaveBeenCalled();
          expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
        });

        it('is released when the runner crashes', async () => {
          const { service, credentialService, processSpawner } = await runLeased([]);
          (processSpawner.spawnConnector as jest.Mock).mockRejectedValue(
            new Error('runner crashed')
          );
          jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

          await service.executeInBackground(createDataMart(), createRun(), null);

          expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
        });

        it('is released when the run fails before the runner starts', async () => {
          const { service, credentialService, connectorStateService } = await runLeased([]);
          (connectorStateService.getState as jest.Mock).mockRejectedValue(new Error('db down'));
          jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

          await service.executeInBackground(createDataMart(), createRun(), null);

          expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
          expect(credentialService.markRefreshTokenStatic).not.toHaveBeenCalled();
        });

        describe('a run that ends without a rotated token', () => {
          it('marks the Credential static when it succeeds, before releasing the lease', async () => {
            const { service, credentialService } = await runLeased([]);

            await service.executeInBackground(createDataMart(), createRun(), null);

            expect(credentialService.markRefreshTokenStatic).toHaveBeenCalledWith(
              'cred-9',
              'lease-1',
              leased.expected
            );
            expect(
              (credentialService.markRefreshTokenStatic as jest.Mock).mock.invocationCallOrder[0]
            ).toBeLessThan(
              (credentialService.releaseRotation as jest.Mock).mock.invocationCallOrder[0]
            );
          });

          it('leaves the marker alone when it fails', async () => {
            const { service, credentialService, processSpawner, emitMessage } = await runLeased([]);
            (processSpawner.spawnConnector as jest.Mock).mockImplementation(() => {
              emitMessage({
                type: ConnectorMessageType.ERROR,
                at: new Date().toISOString(),
                error: 'HTTP 500',
                toFormattedString: () => '[ERROR] HTTP 500',
              });
              return Promise.resolve();
            });
            jest.spyOn(service['logger'], 'error').mockImplementation(() => undefined);

            await service.executeInBackground(createDataMart(), createRun(), null);

            expect(credentialService.markRefreshTokenStatic).not.toHaveBeenCalled();
            expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
          });

          it('leaves the marker alone when it ran without the lease', async () => {
            const { service, credentialService } = await runRotating([]);

            await service.executeInBackground(createDataMart(), createRun(), null);

            expect(credentialService.markRefreshTokenStatic).not.toHaveBeenCalled();
          });
        });

        it('a rotation that the connector does not save never marks the Credential static', async () => {
          const { service, credentialService, processSpawner, emitMessage, emitSuccessMessage } =
            await runLeased([]);
          (processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
            emitMessage({ ...rotation('token-1'), credentials: {} });
            await settle();
            emitSuccessMessage();
          });

          await service.executeInBackground(createDataMart(), createRun(), null);

          expect(credentialService.updateSecretFields).not.toHaveBeenCalled();
          expect(credentialService.markRefreshTokenStatic).not.toHaveBeenCalled();
          expect((credentialService.releaseRotation as jest.Mock).mock.calls).toEqual(released);
        });

        it('a stored or lost rotation never marks the Credential static', async () => {
          const stored = await runLeased(['token-1']);
          await stored.service.executeInBackground(createDataMart(), createRun(), null);

          const lost = await runLeased(['token-1']);
          (lost.credentialService.updateSecretFields as jest.Mock).mockResolvedValue({
            updated: false,
          });
          jest.spyOn(lost.service['logger'], 'warn').mockImplementation(() => undefined);
          await lost.service.executeInBackground(createDataMart(), createRun(), null);

          expect(stored.credentialService.markRefreshTokenStatic).not.toHaveBeenCalled();
          expect(lost.credentialService.markRefreshTokenStatic).not.toHaveBeenCalled();
        });
      });
    });

    it('a disabled Credential fails the configuration with the fix', async () => {
      const { service, processSpawner, sourceCredentialInjector, dataMartRunRepository } =
        createService();
      const disabled =
        "This Data Mart's Credential is disabled. Select another Credential, or ask a Credential maintainer to enable it.";
      (sourceCredentialInjector.resolveBoundConfig as jest.Mock).mockRejectedValue(
        new SourceCredentialUnavailableException(disabled)
      );
      jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

      await service.executeInBackground(createDataMart(), createRun(), null);

      expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
      expect(finalErrors(dataMartRunRepository)).toEqual([
        expect.objectContaining({ type: ConnectorMessageType.WARNING, warning: disabled }),
      ]);
    });

    it('a rotation lease another run keeps past the wait fails the configuration and spawns nothing', async () => {
      jest.useFakeTimers();
      try {
        const {
          service,
          processSpawner,
          sourceCredentialInjector,
          credentialService,
          dataMartRunRepository,
        } = createService();
        (credentialService.claimRotation as jest.Mock).mockResolvedValue(null);
        const refreshBoundCredential = jest.fn();
        const injector = new SourceCredentialInjectorService(
          {} as never,
          { refreshBoundCredential } as never,
          {
            resolveForConfig: jest.fn().mockResolvedValue({
              credentialId: 'cred-9',
              definitionId: 'custom-connector',
              secret: { fields: { RefreshToken: 'refresh', generated_refresh_token: 'rotated-1' } },
              publicMetadata: null,
            }),
            markConfigUsed: jest.fn(),
          } as never,
          credentialService
        );
        (sourceCredentialInjector.resolveBoundConfig as jest.Mock).mockImplementation(
          (...args: Parameters<SourceCredentialInjectorService['resolveBoundConfig']>) =>
            injector.resolveBoundConfig(...args)
        );
        jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

        const run = service.executeInBackground(createDataMart(), createRun(), null);
        await jest.advanceTimersByTimeAsync(RUN_ROTATION_LEASE_WAIT_MS);
        await run;

        expect(credentialService.claimRotation).toHaveBeenCalledWith('cred-9');
        expect(refreshBoundCredential).not.toHaveBeenCalled();
        expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
        expect(credentialService.releaseRotation).not.toHaveBeenCalled();
        expect(finalErrors(dataMartRunRepository)).toEqual([
          expect.objectContaining({
            type: ConnectorMessageType.WARNING,
            warning: "Another run is refreshing this Credential's token; the next run retries.",
          }),
        ]);
      } finally {
        jest.useRealTimers();
      }
    });

    it(`a Credential that no longer fits fails with "${MISFIT}" and spawns nothing`, async () => {
      const { service, processSpawner, sourceCredentialInjector, dataMartRunRepository } =
        createService();
      (sourceCredentialInjector.resolveBoundConfig as jest.Mock).mockRejectedValue(
        new SourceCredentialUnavailableException(MISFIT)
      );
      jest.spyOn(service['logger'], 'warn').mockImplementation(() => undefined);

      await service.executeInBackground(createDataMart(), createRun(), null);

      expect(processSpawner.spawnConnector).not.toHaveBeenCalled();
      expect(finalErrors(dataMartRunRepository)).toEqual([
        expect.objectContaining({ type: ConnectorMessageType.WARNING, warning: MISFIT }),
      ]);
    });
  });

  describe('reports after a load', () => {
    const twoConfigDataMart = (): DataMart =>
      createDataMart({
        definition: {
          connector: {
            source: {
              name: 'TestConnector',
              node: 'test_node',
              fields: ['field1'],
              configuration: [
                { _id: 'cfg-1', param: 'account-1' },
                { _id: 'cfg-2', param: 'account-2' },
              ],
            },
            storage: { fullyQualifiedName: 'dataset.table' },
          },
        },
      });

    const outcomes = (ctx: ReturnType<typeof createService>, results: boolean[]) => {
      let spawnCount = 0;
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        const succeed = results[spawnCount++];
        if (succeed) ctx.emitSuccessMessage();
        else ctx.emitErrorMessage();
      });
    };

    const enqueued = (ctx: ReturnType<typeof createService>) =>
      ctx.connectorLoadReports.enqueueAfterLoad as jest.Mock;

    const landTerminalWriteAs = (ctx: ReturnType<typeof createService>, landed: boolean) =>
      (ctx.dataMartRunRepository.update as jest.Mock).mockImplementation(
        async (_criteria: unknown, values: { finishedAt?: unknown }) => ({
          affected: values?.finishedAt && !landed ? 0 : 1,
        })
      );

    it('enqueues the reports once after a SUCCESS run', async () => {
      const ctx = createService();

      await ctx.service.executeInBackground(createDataMart(), createRun(), null);

      expect(enqueued(ctx)).toHaveBeenCalledTimes(1);
      expect(enqueued(ctx)).toHaveBeenCalledWith('dm-1');
    });

    it('enqueues after a FAILED run in which one configuration loaded', async () => {
      const ctx = createService();
      outcomes(ctx, [true, false]);

      await ctx.service.executeInBackground(twoConfigDataMart(), createRun(), null);

      expect(enqueued(ctx)).toHaveBeenCalledTimes(1);
    });

    it('does not enqueue after a FAILED run that loaded nothing', async () => {
      const ctx = createService();
      outcomes(ctx, [false, false]);

      await ctx.service.executeInBackground(twoConfigDataMart(), createRun(), null);

      expect(enqueued(ctx)).not.toHaveBeenCalled();
    });

    it('enqueues when the resumed attempt of an interrupted partial load fails', async () => {
      const ctx = createService();
      outcomes(ctx, [false, false]);

      await ctx.service.executeInBackground(twoConfigDataMart(), createRun({ loaded: true }), null);

      expect(enqueued(ctx)).toHaveBeenCalledTimes(1);
    });

    it('does not enqueue a cancelled run', async () => {
      const ctx = createService();
      const controller = new AbortController();
      let spawnCount = 0;
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        if (spawnCount++ === 0) {
          ctx.emitSuccessMessage();
          controller.abort();
        } else {
          ctx.emitErrorMessage();
        }
      });

      await ctx.service.executeInBackground(
        twoConfigDataMart(),
        createRun(),
        null,
        controller.signal
      );

      expect(enqueued(ctx)).not.toHaveBeenCalled();
    });

    it('does not enqueue an INTERRUPTED run', async () => {
      const ctx = createService();
      let spawnCount = 0;
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        if (spawnCount++ === 0) {
          ctx.emitSuccessMessage();
          return;
        }
        (ctx.gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
      });

      await ctx.service.executeInBackground(twoConfigDataMart(), createRun(), null);

      expect(enqueued(ctx)).not.toHaveBeenCalled();
    });

    it('does not enqueue a RESTRICTED run', async () => {
      const ctx = createService();
      (ctx.projectBilling.verifyCanPerformOperations as jest.Mock).mockRejectedValue(
        new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
      );

      await ctx.service.executeInBackground(createDataMart(), createRun({ loaded: true }), null);

      expect(enqueued(ctx)).not.toHaveBeenCalled();
    });

    it('does not enqueue when a cancel committed before the terminal write', async () => {
      const ctx = createService();
      landTerminalWriteAs(ctx, false);

      await ctx.service.executeInBackground(createDataMart(), createRun(), null);

      expect(enqueued(ctx)).not.toHaveBeenCalled();
    });

    it('enqueues a run that ends SUCCESS while the pod shuts down', async () => {
      const ctx = createService();
      (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
        ctx.emitSuccessMessage();
        (ctx.gracefulShutdownService.isInShutdownMode as jest.Mock).mockReturnValue(true);
      });

      await ctx.service.executeInBackground(createDataMart(), createRun(), null);

      expect(enqueued(ctx)).toHaveBeenCalledTimes(1);
    });

    it('still unregisters the process when enqueueing throws', async () => {
      const ctx = createService();
      enqueued(ctx).mockRejectedValue(new Error('enqueue failed'));
      jest.spyOn(ctx.service['logger'], 'error').mockImplementation(() => undefined);

      await expect(
        ctx.service.executeInBackground(createDataMart(), createRun(), null)
      ).resolves.toBeUndefined();

      expect(ctx.gracefulShutdownService.unregisterActiveProcess).toHaveBeenCalledWith(
        'connector-run-run-1'
      );
      expect(ctx.projectBilling.registerConnectorRunConsumption).toHaveBeenCalled();
    });

    it('enqueues, unregisters and propagates when billing throws, keeping the terminal status', async () => {
      const ctx = createService();
      (ctx.projectBilling.registerConnectorRunConsumption as jest.Mock).mockRejectedValue(
        new Error('billing down')
      );

      await expect(
        ctx.service.executeInBackground(createDataMart(), createRun(), null)
      ).rejects.toThrow('billing down');

      expect(enqueued(ctx)).toHaveBeenCalledTimes(1);
      expect(ctx.gracefulShutdownService.unregisterActiveProcess).toHaveBeenCalledWith(
        'connector-run-run-1'
      );
      const statuses = (ctx.dataMartRunRepository.update as jest.Mock).mock.calls
        .map(([, update]) => update?.status)
        .filter(Boolean);
      expect(statuses[statuses.length - 1]).toBe(DataMartRunStatus.SUCCESS);
    });

    describe('in a backfill chain', () => {
      const SEGMENT_1 = { startDate: '2026-01-01', endDate: '2026-01-31' };
      const SEGMENT_2 = { startDate: '2026-02-01', endDate: '2026-03-03' };
      const chainMeta = (overrides: Record<string, unknown> = {}) => ({
        id: 'chain-1',
        requestedStart: '2026-01-01',
        requestedEnd: '2026-03-03',
        segmentIndex: 1,
        segmentsTotal: 2,
        ...overrides,
      });
      const chainRun = (meta: Record<string, unknown>, window = SEGMENT_1) =>
        createRun({
          additionalParams: {
            payload: {
              runType: 'MANUAL_BACKFILL',
              data: { StartDate: window.startDate, EndDate: window.endDate },
            },
            backfill: meta,
          },
        });

      const execute = (
        ctx: ReturnType<typeof createService>,
        run: DataMartRun,
        { succeed, signal }: { succeed: boolean; signal?: AbortSignal }
      ) => {
        (ctx.processSpawner.spawnConnector as jest.Mock).mockImplementation(async () => {
          ctx.emitMessage({
            type: ConnectorMessageType.REQUESTED_DATE,
            at: new Date().toISOString(),
            date: '2026-01-31',
            toFormattedString: () => '[REQUESTED_DATE] 2026-01-31',
          });
          if (succeed) ctx.emitSuccessMessage();
          else ctx.emitErrorMessage();
        });
        return ctx.service.executeInBackground(
          createDataMart(),
          run,
          run.additionalParams as Record<string, unknown>,
          signal
        );
      };

      const savedSegments = (ctx: ReturnType<typeof createService>) =>
        (ctx.dataMartRunRepository.save as jest.Mock).mock.calls.map(([entity]) => entity);

      it('does not enqueue while the chain continues, and carries anyLoaded to the next segment', async () => {
        const ctx = createService();

        await execute(ctx, chainRun(chainMeta()), { succeed: true });

        expect(enqueued(ctx)).not.toHaveBeenCalled();
        expect(savedSegments(ctx)).toEqual([
          expect.objectContaining({
            additionalParams: expect.objectContaining({
              backfill: chainMeta({ segmentIndex: 2, anyLoaded: true }),
            }),
          }),
        ]);
      });

      it('enqueues once when the last segment fails after an earlier one loaded', async () => {
        const ctx = createService();

        await execute(ctx, chainRun(chainMeta({ segmentIndex: 2, anyLoaded: true }), SEGMENT_2), {
          succeed: false,
        });

        expect(enqueued(ctx)).toHaveBeenCalledTimes(1);
      });

      it('loads segment 1, fails segment 2, and enqueues once at the end', async () => {
        const first = createService();
        await execute(first, chainRun(chainMeta()), { succeed: true });
        const next = savedSegments(first)[0] as DataMartRun;

        const second = createService();
        await execute(
          second,
          { ...next, id: 'run-2', status: DataMartRunStatus.RUNNING },
          {
            succeed: false,
          }
        );

        expect(enqueued(first)).not.toHaveBeenCalled();
        expect(enqueued(second)).toHaveBeenCalledTimes(1);
      });

      it('does not enqueue a chain whose segments loaded nothing', async () => {
        const ctx = createService();

        await execute(ctx, chainRun(chainMeta({ segmentIndex: 2 }), SEGMENT_2), {
          succeed: false,
        });

        expect(enqueued(ctx)).not.toHaveBeenCalled();
      });

      it('does not enqueue a chain stopped by cancel', async () => {
        const ctx = createService();
        const controller = new AbortController();
        controller.abort();

        await execute(ctx, chainRun(chainMeta({ segmentIndex: 2, anyLoaded: true }), SEGMENT_2), {
          succeed: false,
          signal: controller.signal,
        });

        expect(enqueued(ctx)).not.toHaveBeenCalled();
      });

      it('does not enqueue a chain stopped by restriction', async () => {
        const ctx = createService();
        (ctx.projectBilling.verifyCanPerformOperations as jest.Mock).mockRejectedValue(
          new ProjectOperationBlockedException([ProjectBlockedReason.OVERDRAFT_LIMIT_EXCEEDED])
        );

        await execute(ctx, chainRun(chainMeta({ segmentIndex: 2, anyLoaded: true }), SEGMENT_2), {
          succeed: false,
        });

        expect(enqueued(ctx)).not.toHaveBeenCalled();
      });

      it('does not enqueue when the last segment found its row CANCELLED', async () => {
        const ctx = createService();
        landTerminalWriteAs(ctx, false);

        await execute(ctx, chainRun(chainMeta({ segmentIndex: 2, anyLoaded: true }), SEGMENT_2), {
          succeed: true,
        });

        expect(enqueued(ctx)).not.toHaveBeenCalled();
      });
    });
  });
});

const emitSuccessMessageFor = (emitMessage: (message: unknown) => void) =>
  emitMessage({
    type: ConnectorMessageType.STATUS,
    status: 3,
    at: new Date().toISOString(),
    toFormattedString: () => 'STATUS: IMPORT_DONE',
  });
