import { RelationshipDto } from './relationship.dto';

export interface RelationshipGraphNodeDto {
  relationship: RelationshipDto;
  aliasPath: string;
  depth: number;
  isCycleStub: boolean;
  isBlocked: boolean;
  hasChildren?: boolean;
}

export interface RelationshipGraphDto {
  rootDataMartId: string;
  nodes: RelationshipGraphNodeDto[];
  joinPathMode?: 'full' | 'lazy';
}
