import { ApiProperty } from '@nestjs/swagger';

export class ProjectCreditsStatusResponseApiDto {
  @ApiProperty({ type: Boolean })
  creditsUsedUp: boolean;
}
