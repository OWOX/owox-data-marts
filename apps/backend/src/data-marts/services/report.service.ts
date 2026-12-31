import { isDeepStrictEqual } from 'node:util';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository, OptimisticLockVersionMismatchError } from 'typeorm';
import { Transactional } from 'typeorm-transactional';
import { DataDestinationConfig } from '../data-destination-types/data-destination-config.type';
import {
  DataDestinationType,
  isPullBasedDataDestinationType,
} from '../data-destination-types/enums/data-destination-type.enum';
import { LookerStudioConnectorCredentialsType } from '../data-destination-types/looker-studio-connector/schemas/looker-studio-connector-credentials.schema';
import { Report } from '../entities/report.entity';
import { ReportRunStatus } from '../enums/report-run-status.enum';
import { ScheduledTriggerService } from './scheduled-trigger.service';
import { SystemTimeService } from '../../common/scheduler/services/system-time.service';
import { ReportDataCacheService } from './report-data-cache.service';

/**
 * Service managing Report entity persistence and queries.
 *
 * Responsibilities:
 * - Fetches reports with relationships (dataMart, dataDestination)
 * - Updates report run status after execution
 * - Manages report lifecycle (deletion with cascade)
 * - Provides Looker Studio-specific queries with secret validation
 *
 * @see Report - Entity managed by this service
 */
@Injectable()
export class ReportService {
  constructor(
    @InjectRepository(Report)
    private readonly repository: Repository<Report>,
    private readonly scheduledTriggerService: ScheduledTriggerService,
    private readonly systemTimeService: SystemTimeService,
    private readonly reportDataCacheService: ReportDataCacheService
  ) {}

  /**
   * Fetches report by ID with related entities.
   *
   * @param id - Report identifier
   * @returns Report with dataMart and dataDestination relations
   * @throws NotFoundException if report not found
   */
  async getById(id: string, options: { withDeleted?: boolean } = {}): Promise<Report> {
    const report = await this.repository.findOne({
      where: { id },
      relations: ['dataMart', 'dataDestination'],
      withDeleted: options.withDeleted,
    });

    if (!report) {
      throw new NotFoundException(`Report with id ${id} not found`);
    }

    return report;
  }

  /**
   * Fetches reports by IDs within a project with related entities.
   */
  async getByIdsAndProjectIdAndDataMartIds(
    ids: string[],
    projectId: string,
    dataMartIds: string[]
  ): Promise<Report[]> {
    if (ids.length === 0 || dataMartIds.length === 0) {
      return [];
    }

    return this.repository.find({
      where: {
        id: In(ids),
        dataMart: {
          id: In(dataMartIds),
          projectId,
        },
      },
      relations: ['dataMart', 'dataDestination'],
    });
  }

  /**
   * Fetches report by ID with ownership validation. Ensures report belongs to specified dataMart and project.
   *
   * @param id - Report identifier
   * @param dataMartId - Expected dataMart ID
   * @param projectId - Expected project ID
   * @returns Report with relations
   * @throws NotFoundException if report not found or doesn't match ownership
   */
  async getByIdAndDataMartIdAndProjectId(
    id: string,
    dataMartId: string,
    projectId: string
  ): Promise<Report> {
    const report = await this.repository.findOne({
      where: {
        id,
        dataMart: {
          id: dataMartId,
          projectId,
        },
      },
      relations: ['dataMart', 'dataDestination', 'dataDestination.credential'],
    });

    if (!report) {
      throw new NotFoundException(`Report with id ${id} not found`);
    }

    return report;
  }

  async getByIdAndProjectId(id: string, projectId: string): Promise<Report> {
    const report = await this.repository.findOne({
      where: { id, dataMart: { projectId } },
      relations: ['dataMart'],
    });

    if (!report) {
      throw new NotFoundException(`Report with id ${id} not found`);
    }

    return report;
  }

  /**
   * Same lookup as {@link getByIdAndProjectId}, but also loads the destination.
   * Kept separate so the lean version stays lean — only flows that call the
   * destination's own API (Google Sheets, Slack, …) pay for the extra join.
   */
  async getByIdAndProjectIdWithDestination(id: string, projectId: string): Promise<Report> {
    const report = await this.repository.findOne({
      where: { id, dataMart: { projectId } },
      relations: ['dataMart', 'dataDestination'],
    });

    if (!report) {
      throw new NotFoundException(`Report with id ${id} not found`);
    }

    return report;
  }

  /**
   * Persists a new destination config, leaving every other field untouched.
   *
   * A targeted UPDATE rather than `save(report)`: this can run while a scheduled
   * run is writing `lastRunStatus`/`runsCount` on the same row, and saving a whole
   * entity loaded earlier would roll those columns back.
   */
  async updateDestinationConfig(
    reportId: string,
    destinationConfig: DataDestinationConfig
  ): Promise<void> {
    await this.repository.update(reportId, { destinationConfig });
  }

  /**
   * In the caller's transaction, right before it writes a new target: throws when the report got
   * another target after it was read. A save writes only the columns that it changes, so two saves
   * that passed the check could together store a Destination and a spreadsheet that nobody checked.
   */
  async assertSameTarget(read: {
    id: string;
    destinationId: string;
    destinationConfig: DataDestinationConfig;
  }): Promise<void> {
    const query = this.repository
      .createQueryBuilder('report')
      .select(['report.id', 'report.destinationConfig'])
      .where('report.id = :id AND report.dataDestination = :destinationId', read);
    const { type } = this.repository.manager.connection.options;
    if (type === 'mysql' || type === 'mariadb') query.setLock('pessimistic_write');
    const current = await query.getOne();
    if (!current || !isDeepStrictEqual(current.destinationConfig, read.destinationConfig)) {
      throw new ConflictException('This report has just changed. Reload it and save it again.');
    }
  }

  /**
   * Checks whether any report already exists for the given data mart +
   * destination pair. Used by flows where the pair is unique by design —
   * e.g. Looker Studio reports, whose id is deterministic per pair.
   */
  async existsByDataMartIdAndDestinationIdAndProjectId(
    dataMartId: string,
    destinationId: string,
    projectId: string
  ): Promise<boolean> {
    return this.repository.exists({
      where: {
        dataMart: { id: dataMartId, projectId },
        dataDestination: { id: destinationId },
      },
    });
  }

  /** Only what a check of the reports' targets needs, with the owners and the id of the Data Mart. */
  async getAllByDestinationIdAndProjectId(
    destinationId: string,
    projectId: string
  ): Promise<Report[]> {
    return this.repository.find({
      select: {
        id: true,
        title: true,
        createdById: true,
        destinationConfig: true,
        dataMart: { id: true },
        owners: true,
      },
      where: { dataDestination: { id: destinationId }, dataMart: { projectId } },
      relations: { dataMart: true, owners: true },
      loadEagerRelations: false,
    });
  }

  /** Ids of the project's other reports that write into this sheet, through any Destination. */
  async findIdsByGoogleSheet(
    projectId: string,
    spreadsheetId: string,
    sheetId: number,
    exceptReportId?: string
  ): Promise<string[]> {
    const query = this.repository
      .createQueryBuilder('report')
      .select('report.id', 'id')
      .innerJoin('report.dataMart', 'dataMart', 'dataMart.projectId = :projectId', { projectId })
      .innerJoin('report.dataDestination', 'dest', 'dest.type = :destType', {
        destType: DataDestinationType.GOOGLE_SHEETS,
      })
      .where(`JSON_EXTRACT(report.destinationConfig, '$.spreadsheetId') = :spreadsheetId`, {
        spreadsheetId,
      })
      .andWhere(`JSON_EXTRACT(report.destinationConfig, '$.sheetId') = :sheetId`, { sheetId });
    if (exceptReportId) query.andWhere('report.id != :exceptReportId', { exceptReportId });
    const rows = await query.getRawMany<{ id: string }>();
    return rows.map(row => row.id);
  }

  /**
   * Fetches all Looker Studio reports for destination with secret validation.
   *
   * @param destinationId - Data destination ID
   * @param secret - Destination secret key for authentication
   * @returns Array of reports matching destination and secret
   */
  async getAllByDestinationIdAndLookerStudioSecret(
    destinationId: string,
    secret: string
  ): Promise<Report[]> {
    return await this.repository
      .createQueryBuilder('report')
      .innerJoinAndSelect('report.dataDestination', 'dest')
      .innerJoinAndSelect('report.dataMart', 'dataMart')
      .innerJoinAndSelect('dataMart.storage', 'storage')
      // Legacy: remove with LegacyStorageCredentialReader.
      .leftJoinAndSelect('storage.credential', 'storageCredential')
      .innerJoin(
        'data_destination_credentials',
        'cred',
        'cred.id = dest.credentialId AND cred.deletedAt IS NULL'
      )
      .where('dest.type = :destType', { destType: DataDestinationType.LOOKER_STUDIO })
      .andWhere('dest.id = :destinationId', { destinationId })
      .andWhere(`JSON_EXTRACT(cred.credentials, '$.type') = :credType`, {
        credType: LookerStudioConnectorCredentialsType,
      })
      .andWhere(`JSON_EXTRACT(cred.credentials, '$.destinationSecretKey') = :secret`, {
        secret,
      })
      .getMany();
  }

  /**
   * Fetches single Looker Studio report with secret validation.
   *
   * @param id - Report identifier
   * @param secret - Destination secret key for authentication
   * @returns Report if found and secret matches, null otherwise
   */
  async getByIdAndLookerStudioSecret(id: string, secret: string): Promise<Report | null> {
    return (
      (await this.repository
        .createQueryBuilder('report')
        .innerJoinAndSelect('report.dataDestination', 'dest')
        .innerJoinAndSelect('report.dataMart', 'dataMart')
        .innerJoinAndSelect('dataMart.storage', 'storage')
        // Legacy: remove with LegacyStorageCredentialReader.
        .leftJoinAndSelect('storage.credential', 'storageCredential')
        .innerJoin(
          'data_destination_credentials',
          'cred',
          'cred.id = dest.credentialId AND cred.deletedAt IS NULL'
        )
        .where('report.id = :id', { id })
        .andWhere('dest.type = :destType', { destType: DataDestinationType.LOOKER_STUDIO })
        .andWhere(`JSON_EXTRACT(cred.credentials, '$.type') = :credType`, {
          credType: LookerStudioConnectorCredentialsType,
        })
        .andWhere(`JSON_EXTRACT(cred.credentials, '$.destinationSecretKey') = :secret`, {
          secret,
        })
        .getOne()) ?? null
    );
  }

  /**
   * Updates report run status after execution completes.
   *
   * @param reportId - Report identifier
   * @param status - Final run status
   * @param error - Optional error message for failed runs
   */
  async updateRunStatus(reportId: string, status: ReportRunStatus, error?: string): Promise<void> {
    await this.repository.update(reportId, {
      lastRunAt: this.systemTimeService.now(),
      lastRunStatus: status,
      lastRunError: error ? error : () => 'NULL',
      runsCount: () => 'runsCount + 1',
    });
  }

  async markRunAsCancelled(reportId: string): Promise<void> {
    await this.repository.update(
      { id: reportId, lastRunStatus: ReportRunStatus.RUNNING },
      {
        lastRunStatus: ReportRunStatus.CANCELLED,
      }
    );
  }

  /**
   * Persists the final run outcome (status + error) as a targeted column update.
   *
   * Deliberately NOT a full entity save: Report's `dataMart`/`dataDestination` relations are
   * eager and cascade-enabled, so `repository.save(report)` diffs the run-start in-memory
   * snapshots against the current DB rows and writes the stale snapshot back — reverting any
   * column another writer changed during the run (e.g. `DataMart.dataLastUpdated`, which the
   * run itself refreshes). A run's finish only ever changes the Report's own scalars.
   *
   * @param report - Report entity carrying the final lastRunStatus/lastRunError
   */
  async updateLastRunOutcome(report: Report): Promise<void> {
    await this.repository.update(report.id, {
      lastRunStatus: report.lastRunStatus,
      lastRunError: report.lastRunError ? report.lastRunError : () => 'NULL',
    });
  }

  /**
   * Updates report fields with optimistic locking (version control).
   *
   * Atomically updates lastRunAt, lastRunError, lastRunStatus, runsCount, and increments version.
   * Throws OptimisticLockVersionMismatchError if the report was concurrently modified.
   *
   * @param report - Report entity with updated fields and current version
   * @throws OptimisticLockVersionMismatchError if version in DB does not match entity version
   */
  async updateReportWithVersionControl(report: Report): Promise<void> {
    const { id, lastRunAt, lastRunError, lastRunStatus, runsCount, version } = report;

    const nextVersion = version + 1;
    const result = await this.repository
      .createQueryBuilder()
      .update(Report)
      .set({
        lastRunAt,
        lastRunError,
        lastRunStatus,
        runsCount,
        version: () => 'version + 1',
      })
      .where('id = :id AND version = :version', { id, version })
      .execute();

    if (result.affected === 0) {
      throw new OptimisticLockVersionMismatchError('Report', version, nextVersion);
    }

    // Update local entity version to match database
    report.version = nextVersion;
  }

  /**
   * Soft-deletes the report, retaining its configuration and owners.
   * Scheduled triggers and cached reader data are removed explicitly.
   *
   * @param report - Report to delete (must have dataMart relation loaded)
   */
  @Transactional()
  async deleteReport(report: Report): Promise<void> {
    // Lock the report before cache publication can pass its active/version check.
    // softRemove would cascade to the shared data mart and destination.
    await this.repository.softDelete(report.id);

    // Delete all triggers related to this report
    await this.scheduledTriggerService.deleteAllByReportIdAndDataMartIdAndProjectId(
      report.id,
      report.dataMart.id,
      report.dataMart.projectId
    );

    await this.reportDataCacheService.invalidateByReportId(report.id);
  }

  /**
   * Deletes all reports for data mart with cascade.
   *
   * Used when deleting data mart to clean up dependent reports.
   *
   * @param dataMartId - DataMart identifier
   * @param projectId - Project identifier for ownership validation
   */
  /**
   * Counts reports built on a data mart. Used to tell the user how much depends on it before a
   * change that could disconnect the fields those reports read.
   */
  async countByDataMartIdAndProjectId(dataMartId: string, projectId: string): Promise<number> {
    return this.repository.count({
      where: {
        dataMart: {
          id: dataMartId,
          projectId,
        },
      },
    });
  }

  /** Reports per Data Mart; Data Marts without reports are absent from the map. */
  async countByDataMartIds(dataMartIds: string[]): Promise<Map<string, number>> {
    if (dataMartIds.length === 0) return new Map();
    const rows = await this.repository
      .createQueryBuilder('r')
      .leftJoin('r.dataMart', 'dm')
      .where('dm.id IN (:...ids)', { ids: dataMartIds })
      .select('dm.id', 'dataMartId')
      .addSelect('COUNT(*)', 'count')
      .groupBy('dm.id')
      .getRawMany<{ dataMartId: string; count: string | number }>();
    return new Map(rows.map(row => [row.dataMartId, Number(row.count)]));
  }

  /** The Data Mart's reports that run after each connector load and that the server can deliver. */
  async findRunAfterConnectorRunReports(dataMartId: string): Promise<Report[]> {
    const reports = await this.repository.find({
      where: { dataMart: { id: dataMartId }, runAfterConnectorRunById: Not(IsNull()) },
      relations: ['dataDestination'],
    });
    return reports.filter(
      report =>
        report.dataDestination != null &&
        !isPullBasedDataDestinationType(report.dataDestination.type)
    );
  }

  async deleteAllByDataMartIdAndProjectId(dataMartId: string, projectId: string): Promise<void> {
    const reports = await this.repository.find({
      where: {
        dataMart: {
          id: dataMartId,
          projectId,
        },
      },
      relations: ['dataMart'],
    });

    for (const report of reports) {
      await this.deleteReport(report);
    }
  }
}
