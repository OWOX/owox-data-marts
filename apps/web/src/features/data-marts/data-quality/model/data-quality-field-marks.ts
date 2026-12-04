import { createContext, useContext } from 'react';

export interface DataQualityFieldMarks {
  /** The labels of the checks that failed on the field at this path. Empty when none failed. */
  failedChecksOf: (fieldPath: readonly string[]) => readonly string[];
  openDataQuality: () => void;
}

const NONE: DataQualityFieldMarks = {
  failedChecksOf: () => [],
  openDataQuality: () => undefined,
};

/** Empty outside a provider, so a schema table without Data Quality results shows no marks. */
export const DataQualityFieldMarksContext = createContext<DataQualityFieldMarks>(NONE);

export const useDataQualityFieldMarks = (): DataQualityFieldMarks =>
  useContext(DataQualityFieldMarksContext);
