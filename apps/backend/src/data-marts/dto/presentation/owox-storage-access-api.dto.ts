import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsNotEmpty, IsString } from 'class-validator';

export class OwoxStorageAccessRequestApiDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  projectId: string;

  @ApiProperty({ type: [String], maxItems: 100 })
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  userIds: string[];
}

export class OwoxStorageAccessResponseApiDto {
  @ApiProperty({ description: 'True also while a deleted OWOX Storage can still be restored.' })
  hasOwoxStorage: boolean;

  @ApiProperty({
    type: [String],
    description: 'The given users who can edit every OWOX Storage of the project.',
  })
  fullAccessUserIds: string[];
}
