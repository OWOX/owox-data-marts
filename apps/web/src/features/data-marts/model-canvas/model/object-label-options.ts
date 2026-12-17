import type { ObjectLabelOption } from '../../shared/canvas/object-labels';

/** The Models canvas settings checkboxes — one per thing a card shows, in card order. */
export const MODEL_CANVAS_OBJECT_LABEL_OPTIONS: readonly ObjectLabelOption[] = [
  { parts: ['source'], label: 'Input source', helper: 'View, Table, SQL, Pattern or Connector' },
  { parts: ['fields'], label: 'Fields', helper: 'Number of fields in the Output Schema' },
  { parts: ['triggers'], label: 'Triggers', helper: 'Scheduled triggers of the Data Mart' },
  { parts: ['reports'], label: 'Reports', helper: 'Reports built on the Data Mart' },
  { parts: ['relationships'], label: 'Relationships', helper: 'Joins with other Data Marts' },
  { parts: ['status'], label: 'Draft badge', helper: 'Shown on Data Marts not yet published' },
  {
    parts: ['footer'],
    label: 'Quality and sharing',
    helper: 'Data Quality, Data Last Updated and sharing icons',
  },
  {
    parts: ['fieldAlias'],
    label: 'Field aliases',
    helper: 'Output Schema alias in place of the name',
  },
  {
    parts: ['fieldDescription'],
    label: 'Field descriptions',
    helper: 'Output Schema description under each field',
  },
];
