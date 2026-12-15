import { Injectable } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { castError } from '@owox/internal-helpers';
import { LessThan, Not, Repository } from 'typeorm';
import { PublicOriginService } from '../../../common/config/public-origin.service';
import {
  DashboardValidationError,
  validateDashboard,
  type DashboardConfig,
} from './dashboard-config';
import { renameAskClaude } from './dashboard-config.schema';
import { buildDashboardExport, sha256, type DashboardExportFile } from './dashboard-export';
import type { DashboardExportTarget } from './dashboard-resource';
import { stringifySortedJson } from './dashboard-rules';
import { embedDashboardTheme } from './dashboard-theme';
import type { DashboardTheme } from './dashboard-theme.schema';
import { McpDashboardDefinition } from './entities/mcp-dashboard-definition.entity';

export const DEFINITION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_DEFINITION_CHARACTERS = 200_000;
export const MAX_DEFINITIONS_PER_AUTHOR = 100;

export class DashboardNotFoundError extends Error {
  constructor() {
    super(
      'OWOX has no dashboard with this dashboard_id for this user. Only the author can use a stored dashboard. OWOX keeps a definition for 30 days after its last use. Send the config again.'
    );
    this.name = 'DashboardNotFoundError';
  }
}

export interface DashboardOwner {
  projectId: string;
  userId: string;
}

export interface RegisteredDashboard {
  id: string;
  config: DashboardConfig;
}

@Injectable()
export class DashboardDefinitionService {
  constructor(
    @InjectRepository(McpDashboardDefinition)
    private readonly definitions: Repository<McpDashboardDefinition>,
    private readonly publicOriginService: PublicOriginService
  ) {}

  async register(
    input: unknown,
    actor: DashboardOwner,
    signal?: AbortSignal
  ): Promise<RegisteredDashboard> {
    const config = validateDashboard(input, actor.projectId);
    if (config.theme) config.theme = await this.embedTheme(config.theme, signal);
    const canonical = stringifySortedJson(config);
    if (canonical.length > MAX_DEFINITION_CHARACTERS)
      throw new DashboardValidationError([
        `The dashboard definition has ${canonical.length} characters. The limit is ${MAX_DEFINITION_CHARACTERS} characters.`,
      ]);
    const id = sha256(`${actor.projectId}\n${actor.userId}\n${canonical}`);
    const now = new Date();
    await this.definitions
      .createQueryBuilder()
      .insert()
      .values({
        id,
        projectId: actor.projectId,
        createdById: actor.userId,
        config: canonical,
        createdAt: now,
        lastUsedAt: now,
      })
      .orUpdate(['lastUsedAt'], ['id'])
      .execute();
    await this.removeSurplus(id, actor);
    return { id, config: JSON.parse(canonical) as DashboardConfig };
  }

  async load(id: string, actor: DashboardOwner): Promise<RegisteredDashboard> {
    const row = await this.definitions.findOneBy({
      id,
      projectId: actor.projectId,
      createdById: actor.userId,
    });
    if (!row || row.lastUsedAt.getTime() < Date.now() - DEFINITION_RETENTION_MS)
      throw new DashboardNotFoundError();
    await this.definitions.update({ id }, { lastUsedAt: new Date() });
    return { id, config: renameAskClaude(JSON.parse(row.config)) as DashboardConfig };
  }

  exportFile(
    dashboard: RegisteredDashboard,
    target: DashboardExportTarget,
    connector: string
  ): DashboardExportFile {
    const origin = new URL(this.publicOriginService.getPublicOrigin()).origin;
    return buildDashboardExport(dashboard.config, dashboard.id, target, connector, origin);
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async removeExpired(): Promise<void> {
    await this.definitions.delete({
      lastUsedAt: LessThan(new Date(Date.now() - DEFINITION_RETENTION_MS)),
    });
  }

  private async removeSurplus(keptId: string, actor: DashboardOwner): Promise<void> {
    const surplus = await this.definitions.find({
      select: { id: true },
      where: { projectId: actor.projectId, createdById: actor.userId, id: Not(keptId) },
      order: { lastUsedAt: 'DESC' },
      skip: MAX_DEFINITIONS_PER_AUTHOR - 1,
      take: MAX_DEFINITIONS_PER_AUTHOR,
    });
    if (surplus.length) await this.definitions.delete(surplus.map(row => row.id));
  }

  private async embedTheme(theme: DashboardTheme, signal?: AbortSignal): Promise<DashboardTheme> {
    try {
      return await embedDashboardTheme(theme, signal);
    } catch (error) {
      throw new DashboardValidationError([castError(error).message]);
    }
  }
}
