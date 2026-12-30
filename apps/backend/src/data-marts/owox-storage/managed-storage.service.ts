import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Not, Repository } from 'typeorm';
import { ManagedStorage } from '../entities/managed-storage.entity';
import type { OwoxStorageLocation } from './owox-storage-settings';

@Injectable()
export class ManagedStorageService {
  constructor(
    @InjectRepository(ManagedStorage)
    private readonly repository: Repository<ManagedStorage>
  ) {}

  findByStorageId(storageId: string): Promise<ManagedStorage | null> {
    if (!storageId) return Promise.resolve(null);
    return this.repository.findOne({ where: { storageId } });
  }

  async findByStorageIds(ids: readonly string[]): Promise<Map<string, ManagedStorage>> {
    if (ids.length === 0) return new Map();
    const rows = await this.repository.find({ where: { storageId: In([...ids]) } });
    return new Map(rows.map(row => [row.storageId, row]));
  }

  findByProject(projectId: string): Promise<ManagedStorage[]> {
    // TypeORM drops an undefined filter and would return the storages of all projects.
    if (!projectId) return Promise.resolve([]);
    return this.repository.find({ where: { projectId } });
  }

  findByProjectAndLocation(
    projectId: string,
    location: OwoxStorageLocation
  ): Promise<ManagedStorage | null> {
    return this.repository.findOne({ where: { projectId, location } });
  }

  findPendingDeprovision(): Promise<ManagedStorage[]> {
    return this.repository.find({ where: { deprovisionPending: true } });
  }

  // False when the record is not deleted, so a restore that lost a race changes nothing.
  async markRestored(storageId: string): Promise<boolean> {
    const { affected } = await this.repository.update(
      { storageId, deprovisionedAt: Not(IsNull()) },
      { deprovisionedAt: null, deprovisionPending: false }
    );
    return affected === 1;
  }

  // Before the first destructive call, so a deletion that fails partway stays deleted and retryable.
  async markDeleting(storageId: string, now: Date): Promise<boolean> {
    const { affected } = await this.repository.update(
      { storageId, deprovisionedAt: IsNull() },
      { deprovisionedAt: now, deprovisionPending: true }
    );
    return affected === 1;
  }

  async setDeprovisionPending(storageId: string, pending: boolean): Promise<void> {
    await this.repository.update(
      { storageId, deprovisionedAt: Not(IsNull()) },
      { deprovisionPending: pending }
    );
  }

  create(record: Omit<ManagedStorage, 'createdAt' | 'modifiedAt'>): Promise<ManagedStorage> {
    return this.repository.save(record);
  }

  async remove(storageId: string): Promise<void> {
    await this.repository.delete({ storageId });
  }
}
