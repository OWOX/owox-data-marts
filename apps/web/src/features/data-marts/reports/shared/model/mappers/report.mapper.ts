import type { DataMartReport, DestinationConfig } from '../types/data-mart-report';
import type { DestinationConfigDto, ReportResponseDto } from '../../services';
import { mapDataDestinationFromDto } from '../../../../../data-destination/shared/model/mappers/data-destination.mapper';
import { mapDataStorageFromDto } from '../../../../../data-storage/shared/model/mappers';
import { DestinationConfigMapperFactory } from './destination-config-mapper.factory.ts';
import { MAIN_UNIQUE_COUNT_SOURCE } from '../../../../shared/types/output-config';

/**
 * Maps a DestinationConfigDto object to a DestinationConfig entity using the appropriate mapper.
 *
 * @param destinationConfigDto The data transfer object containing destination configuration details.
 * @return The mapped DestinationConfig entity.
 */
export function mapDestinationConfigDtoToEntity(
  destinationConfigDto: DestinationConfigDto
): DestinationConfig {
  const mapper = DestinationConfigMapperFactory.getMapper(destinationConfigDto.type);
  return mapper.mapFromDto(destinationConfigDto);
}

/**
 * Maps a report DTO to a report entity
 */
export function mapReportDtoToEntity(reportDto: ReportResponseDto): DataMartReport {
  const destinationConfig = mapDestinationConfigDtoToEntity(reportDto.destinationConfig);

  return {
    id: reportDto.id,
    title: reportDto.title,
    dataMart: {
      id: reportDto.dataMart.id,
      title: reportDto.dataMart.title,
      definitionType: reportDto.dataMart.definitionType ?? null,
      storage: mapDataStorageFromDto(reportDto.dataMart.storage),
    },
    dataDestination: mapDataDestinationFromDto(reportDto.dataDestinationAccess),
    destinationConfig,
    columnConfig: reportDto.columnConfig ?? null,
    filterConfig: reportDto.filterConfig ?? null,
    sortConfig: reportDto.sortConfig ?? null,
    limitConfig: reportDto.limitConfig ?? null,
    aggregationConfig: reportDto.aggregationConfig ?? null,
    dateTruncConfig: reportDto.dateTruncConfig ?? null,
    uniqueCountConfig:
      reportDto.uniqueCountConfig === true
        ? [MAIN_UNIQUE_COUNT_SOURCE]
        : Array.isArray(reportDto.uniqueCountConfig)
          ? reportDto.uniqueCountConfig
          : [],
    autoAggregationOptOut: reportDto.autoAggregationOptOut ?? [],
    runAfterConnectorRun: reportDto.runAfterConnectorRun ?? false,
    lastRunDate: reportDto.lastRunAt ? new Date(reportDto.lastRunAt) : null,
    lastRunStatus: reportDto.lastRunStatus,
    lastRunError: reportDto.lastRunError,
    runsCount: reportDto.runsCount,
    createdAt: new Date(reportDto.createdAt),
    modifiedAt: new Date(reportDto.modifiedAt),
    createdByUser: reportDto.createdByUser ?? null,
    ownerUsers: reportDto.ownerUsers ?? [],
    canRun: reportDto.canRun,
    canManageTriggers: reportDto.canManageTriggers,
    canEditConfig: reportDto.canEditConfig,
  };
}
