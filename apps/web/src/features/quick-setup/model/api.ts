import type { AxiosRequestConfig } from '../../../app/api';
import { credentialsService } from '../../credentials/credentials.service';
import { dataStorageApiService } from '../../data-storage/shared/api/data-storage-api.service';
import { dataDestinationService } from '../../data-destination/shared/services/data-destination.service';
import { dataMartService } from '../../data-marts/shared/services/data-mart.service';
import { reportService } from '../../data-marts/reports/shared/services/report.service';
import { scheduledTriggerService } from '../../data-marts/scheduled-triggers/services/scheduled-trigger.service';

type Fn<T, K extends keyof T> = T[K] extends (...args: infer A) => infer R
  ? (...args: A) => R
  : never;
type DataMart = typeof dataMartService;

const quiet: AxiosRequestConfig = { skipLoadingIndicator: true, skipErrorToast: true };

export interface QuickSetupApi {
  listStorages: Fn<typeof dataStorageApiService, 'getDataStorages'>;
  getStorage: Fn<typeof dataStorageApiService, 'getDataStorageById'>;
  createStorage: Fn<typeof dataStorageApiService, 'createDataStorage'>;
  createOwoxStorage: Fn<typeof dataStorageApiService, 'createOwoxStorage'>;
  validateStorageAccess: Fn<typeof dataStorageApiService, 'validateAccess'>;
  listCredentials: Fn<typeof credentialsService, 'list'>;
  getCredential: Fn<typeof credentialsService, 'getById'>;
  createCredential: Fn<typeof credentialsService, 'create'>;
  listDataMarts: Fn<DataMart, 'getDataMarts'>;
  createDataMart: Fn<DataMart, 'createDataMart'>;
  getDataMart: Fn<DataMart, 'getDataMartById'>;
  updateDataMartDefinition: Fn<DataMart, 'updateDataMartDefinition'>;
  updateDataMartTitle: Fn<DataMart, 'updateDataMartTitle'>;
  deleteDataMart: Fn<DataMart, 'deleteDataMart'>;
  publishDataMart: Fn<DataMart, 'publishDataMart'>;
  validateDefinition: Fn<DataMart, 'validateDefinition'>;
  createSchemaActualizeTrigger: Fn<DataMart, 'createSchemaActualizeTrigger'>;
  getSchemaActualizeTriggerStatus: Fn<DataMart, 'getSchemaActualizeTriggerStatus'>;
  getSchemaActualizeTriggerResponse: Fn<DataMart, 'getSchemaActualizeTriggerResponse'>;
  getRuns: Fn<DataMart, 'getDataMartRuns'>;
  runDataMart: Fn<DataMart, 'runDataMart'>;
  previewDataMart: Fn<DataMart, 'previewDataMart'>;
  getConnectorTargetConflict: Fn<DataMart, 'getConnectorTargetConflict'>;
  listDestinations: Fn<typeof dataDestinationService, 'getDataDestinations'>;
  getDestination: Fn<typeof dataDestinationService, 'getDataDestinationById'>;
  createDestination: Fn<typeof dataDestinationService, 'createDataDestination'>;
  createGoogleSheetDocument: Fn<typeof dataDestinationService, 'createGoogleSheetDocument'>;
  getReport: Fn<typeof reportService, 'getReportById'>;
  createReport: Fn<typeof reportService, 'createReport'>;
  runReport: Fn<typeof reportService, 'runReport'>;
  listReports: Fn<typeof reportService, 'getReportsByDataMartId'>;
  listTriggers: Fn<typeof scheduledTriggerService, 'getScheduledTriggers'>;
  createTrigger: Fn<typeof scheduledTriggerService, 'createScheduledTrigger'>;
  deleteTrigger: Fn<typeof scheduledTriggerService, 'deleteScheduledTrigger'>;
}

export const quickSetupApi: QuickSetupApi = {
  listStorages: (...a) => dataStorageApiService.getDataStorages(...a),
  getStorage: id => dataStorageApiService.getDataStorageById(id, quiet),
  createStorage: (...a) => dataStorageApiService.createDataStorage(...a),
  createOwoxStorage: (...a) => dataStorageApiService.createOwoxStorage(...a),
  validateStorageAccess: (...a) => dataStorageApiService.validateAccess(...a),
  listCredentials: (...a) => credentialsService.list(...a),
  getCredential: id => credentialsService.getById(id, quiet),
  createCredential: (...a) => credentialsService.create(...a),
  listDataMarts: (...a) => dataMartService.getDataMarts(...a),
  createDataMart: (...a) => dataMartService.createDataMart(...a),
  getDataMart: id => dataMartService.getDataMartById(id, quiet),
  updateDataMartDefinition: (...a) => dataMartService.updateDataMartDefinition(...a),
  updateDataMartTitle: (...a) => dataMartService.updateDataMartTitle(...a),
  deleteDataMart: (...a) => dataMartService.deleteDataMart(...a),
  publishDataMart: (...a) => dataMartService.publishDataMart(...a),
  validateDefinition: (...a) => dataMartService.validateDefinition(...a),
  createSchemaActualizeTrigger: (...a) => dataMartService.createSchemaActualizeTrigger(...a),
  getSchemaActualizeTriggerStatus: (...a) => dataMartService.getSchemaActualizeTriggerStatus(...a),
  getSchemaActualizeTriggerResponse: (...a) =>
    dataMartService.getSchemaActualizeTriggerResponse(...a),
  getRuns: (id, limit, offset) => dataMartService.getDataMartRuns(id, limit, offset, quiet),
  runDataMart: (...a) => dataMartService.runDataMart(...a),
  previewDataMart: (...a) => dataMartService.previewDataMart(...a),
  getConnectorTargetConflict: (...a) => dataMartService.getConnectorTargetConflict(...a),
  listDestinations: (...a) => dataDestinationService.getDataDestinations(...a),
  getDestination: id => dataDestinationService.getDataDestinationById(id, quiet),
  createDestination: (...a) => dataDestinationService.createDataDestination(...a),
  createGoogleSheetDocument: (...a) => dataDestinationService.createGoogleSheetDocument(...a),
  getReport: id => reportService.getReportById(id, quiet),
  createReport: (...a) => reportService.createReport(...a),
  runReport: (...a) => reportService.runReport(...a),
  listReports: id => reportService.getReportsByDataMartId(id, quiet),
  listTriggers: id => scheduledTriggerService.getScheduledTriggers(id, quiet),
  createTrigger: (...a) => scheduledTriggerService.createScheduledTrigger(...a),
  deleteTrigger: (...a) => scheduledTriggerService.deleteScheduledTrigger(...a),
};
