import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JoinPathSearchDto } from '../dto/domain/blendable-schema.dto';
import { SearchJoinPathsCommand } from '../dto/domain/search-join-paths.command';
import { AccessDecisionService, Action, EntityType } from '../services/access-decision';
import { BlendableSchemaService } from '../services/blendable-schema.service';
import { DataMartService } from '../services/data-mart.service';
import { omitInaccessibleSourceDetails } from '../services/inaccessible-source-details';

@Injectable()
export class SearchJoinPathsService {
  constructor(
    private readonly blendableSchemaService: BlendableSchemaService,
    private readonly dataMartService: DataMartService,
    private readonly accessDecisionService: AccessDecisionService
  ) {}

  async run(command: SearchJoinPathsCommand): Promise<JoinPathSearchDto> {
    if (!command.userId) {
      throw new UnauthorizedException('Authenticated user is required');
    }

    await this.dataMartService.getByIdAndProjectId(command.dataMartId, command.projectId);

    const canSee = await this.accessDecisionService.canAccess(
      command.userId,
      command.roles,
      EntityType.DATA_MART,
      command.dataMartId,
      Action.SEE,
      command.projectId
    );
    if (!canSee) {
      throw new ForbiddenException('You do not have access to this DataMart');
    }

    const accessor = { userId: command.userId, roles: command.roles };
    const page = await this.blendableSchemaService.searchJoinPaths(
      command.dataMartId,
      command.projectId,
      accessor,
      {
        query: command.query,
        cursor: command.cursor,
        limit: command.limit,
        includeDraftTargets: command.includeDraftTargets,
      }
    );
    omitInaccessibleSourceDetails({
      availableSources: page.hits.map(hit => hit.source),
      blendedFields: page.hits.flatMap(hit => hit.fields),
      hiddenFieldNames: [],
    });
    return page;
  }
}
