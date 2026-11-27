import { DataMart } from '../../entities/data-mart.entity';
import { DataMartRelationship } from '../../entities/data-mart-relationship.entity';
import { DataMartStatus } from '../../enums/data-mart-status.enum';
import { DataStorageType } from '../../data-storage-types/enums/data-storage-type.enum';

// Every Data Mart joins every other one: n marts give n * (n - 1) relationships.
export function makeCompleteGraph(
  n: number,
  fieldsPerMart: number
): { dataMarts: DataMart[]; relationships: DataMartRelationship[] } {
  const storage = {
    id: 'storage-1',
    type: DataStorageType.GOOGLE_BIGQUERY,
  } as unknown as DataMart['storage'];

  const dataMarts = Array.from(
    { length: n },
    (_, i) =>
      ({
        id: `dm-${i}`,
        title: `Data Mart ${i}`,
        projectId: 'project-1',
        createdById: 'user-1',
        status: DataMartStatus.PUBLISHED,
        createdAt: new Date(0),
        modifiedAt: new Date(0),
        storage,
        schema: {
          type: 'bigquery-data-mart-schema',
          fields: Array.from({ length: fieldsPerMart }, (_, f) => ({
            name: `f${f}`,
            type: 'STRING',
            isPrimaryKey: f === 0,
          })),
        },
      }) as unknown as DataMart
  );

  const relationships = dataMarts.flatMap((source, s) =>
    dataMarts.flatMap((target, t) =>
      t === s
        ? []
        : [
            {
              id: `rel-${s}-${t}`,
              targetAlias: `m${t}`,
              joinConditions: [{ sourceFieldName: 'f0', targetFieldName: 'f0' }],
              projectId: 'project-1',
              createdById: 'user-1',
              createdAt: new Date(0),
              modifiedAt: new Date(0),
              sourceDataMart: source,
              targetDataMart: target,
              dataStorage: storage,
            } as unknown as DataMartRelationship,
          ]
    )
  );

  return { dataMarts, relationships };
}
