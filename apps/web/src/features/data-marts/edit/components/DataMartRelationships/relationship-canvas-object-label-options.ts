import type { ObjectLabelOption } from '../../../shared/canvas/object-labels';

/**
 * What the Data Mart details checkbox hides: every pill of a card. The SQL Alias
 * pill has no part of its own and follows them (see `relationshipCardBadgeList`).
 */
export const CARD_DETAILS_PARTS = [
  'source',
  'fields',
  'triggers',
  'reports',
  'relationships',
] as const;

/**
 * The Joinable Data Marts diagram settings checkboxes. Unlike the Models canvas,
 * one checkbox covers all the pills of a card. There is no draft option: the
 * warning above a card already names a draft.
 */
export const RELATIONSHIP_CANVAS_OBJECT_LABEL_OPTIONS: readonly ObjectLabelOption[] = [
  {
    parts: CARD_DETAILS_PARTS,
    label: 'Data Mart details',
    helper: 'Input source, SQL Alias, Fields, Triggers, Reports and Relationships',
  },
  {
    parts: ['footer'],
    label: 'Data Quality',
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
