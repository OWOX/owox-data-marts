import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString } from 'class-validator';

export class ResolveJoinPathsRequestApiDto {
  @ApiProperty({ type: [String], description: 'Blended column names to resolve', maxItems: 2000 })
  @IsArray()
  @ArrayMaxSize(2000)
  @IsString({ each: true })
  columnNames: string[];

  @ApiProperty({ type: [String], description: 'Join path aliases to resolve', maxItems: 500 })
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  aliasPaths: string[];

  @ApiProperty({ required: false })
  @IsOptional()
  @IsBoolean()
  includeDraftTargets?: boolean;
}
