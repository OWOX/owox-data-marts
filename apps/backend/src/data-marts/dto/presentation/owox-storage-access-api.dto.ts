import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsNotEmpty, IsString } from 'class-validator';

export class OwoxStorageAccessRequestApiDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  projectId: string;

  @ApiProperty({ type: [String], maxItems: 1000 })
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  userIds: string[];
}

export class OwoxStorageAccessResponseApiDto {
  @ApiProperty({ description: 'True also for an OWOX Storage whose data is deleted.' })
  hasOwoxStorage: boolean;

  @ApiProperty({
    type: [String],
    description: 'The given users who can edit every OWOX Storage of the project.',
  })
  fullAccessUserIds: string[];
}
