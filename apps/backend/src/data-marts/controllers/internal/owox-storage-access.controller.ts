import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { InternalApiGuard } from '../../../common/guards/internal-api.guard';
import { Auth, Role } from '../../../idp';
import { GetOwoxStorageAccessCommand } from '../../dto/domain/get-owox-storage-access.command';
import {
  OwoxStorageAccessRequestApiDto,
  OwoxStorageAccessResponseApiDto,
} from '../../dto/presentation/owox-storage-access-api.dto';
import { GetOwoxStorageAccessService } from '../../use-cases/get-owox-storage-access.service';
import { GetOwoxStorageAccessSpec } from '../spec/internal/owox-storage-access.api';

@UseGuards(InternalApiGuard)
@Controller('internal/owox-storage-access')
export class OwoxStorageAccessController {
  constructor(private readonly getOwoxStorageAccessService: GetOwoxStorageAccessService) {}

  @Post()
  @HttpCode(200)
  @GetOwoxStorageAccessSpec()
  @Auth(Role.none())
  getAccess(
    @Body() request: OwoxStorageAccessRequestApiDto
  ): Promise<OwoxStorageAccessResponseApiDto> {
    return this.getOwoxStorageAccessService.run(
      new GetOwoxStorageAccessCommand(request.projectId, request.userIds)
    );
  }
}
