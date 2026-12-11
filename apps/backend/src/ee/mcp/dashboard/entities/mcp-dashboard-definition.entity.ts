import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('mcp_dashboard_definition')
@Index('idx_mcp_dashboard_definition_last_used', ['lastUsedAt'])
@Index('idx_mcp_dashboard_definition_author', ['projectId', 'createdById', 'lastUsedAt'])
export class McpDashboardDefinition {
  @PrimaryColumn({ type: 'varchar', length: 64 })
  id: string;

  @Column({ type: 'varchar', length: 255 })
  projectId: string;

  @Column({ type: 'varchar', length: 255 })
  createdById: string;

  @Column({ type: 'text' })
  config: string;

  @Column({ type: 'datetime' })
  createdAt: Date;

  @Column({ type: 'datetime' })
  lastUsedAt: Date;
}
