import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { EditableText } from '@owox/ui/components/common/editable-text';
import { ExpandAllButton } from '@owox/ui/components/common/expand-all-button';
import { ExpandButton } from '@owox/ui/components/common/expand-button';
import { SortableTableRow } from '@owox/ui/components/common/sortable-table-row';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';
import type { Row, Table } from '@tanstack/react-table';
import { EyeOff } from 'lucide-react';
import { useCallback, useMemo } from 'react';
import { DataStorageType } from '../../../../../data-storage';
import type { BigQuerySchemaField } from '../../../../shared/types/data-mart-schema.types';
import {
  BigQueryFieldMode,
  BigQueryFieldType,
  DataMartSchemaFieldStatus,
} from '../../../../shared/types/data-mart-schema.types';
import {
  SchemaFieldActionsButton,
  SchemaFieldDescriptionText,
  SchemaFieldModeSelect,
  SchemaFieldPrimaryKeyCheckbox,
  SchemaFieldTypeSelect,
} from '../components';
import { useDragAndDrop, useNestedFieldOperations, useRecordExpansion } from '../hooks';
import type { ExtendedColumnDef } from './BaseSchemaTable';
import { BaseSchemaTable } from './BaseSchemaTable';
import { renderFieldAliasAi, renderFieldDescriptionAi } from '../utils/render-field-ai';
import type { SchemaAiHelper } from '../types/ai-helper';
import type { SchemaToolbar } from '../types/schema-toolbar';
import type { SchemaField } from '../calculated/formula-reference-index';
import { InheritedFieldMetadata } from '../components/InheritedFieldMetadata';
import { DataQualityFieldMark } from '../../../../data-quality/components/DataQualityFieldMark';
import { useDataQualityFieldMarks } from '../../../../data-quality/model/data-quality-field-marks';

/** The field names from the top level down to the row at this index path, such as "1.0". */
function fieldNamesAt(fields: readonly BigQuerySchemaField[], indexPath: string): string[] {
  const names: string[] = [];
  let siblings: readonly BigQuerySchemaField[] | undefined = fields;
  for (const index of indexPath.split('.')) {
    const field: BigQuerySchemaField | undefined = siblings?.[Number(index)];
    if (!field) return [];
    names.push(field.name);
    siblings = field.fields;
  }
  return names;
}

/**
 * Props for the BigQuerySchemaTable component
 */
interface BigQuerySchemaTableProps {
  /** The fields to display in the table */
  fields: BigQuerySchemaField[];
  /** Callback function to call when the fields change */
  onFieldsChange?: (fields: BigQuerySchemaField[]) => void;
  /** AI helper handlers; omit to hide AI buttons. */
  aiHelper?: SchemaAiHelper;
  schemaToolbar: SchemaToolbar;
}

/**
 * Component for displaying and editing BigQuery schema fields
 * Handles nested record fields with expand/collapse functionality
 */
export function BigQuerySchemaTable({
  fields,
  onFieldsChange,
  aiHelper,
  schemaToolbar,
}: BigQuerySchemaTableProps) {
  // Use the record expansion hook to manage expanded/collapsed state
  const {
    expandedRecords,
    hasRecordFields,
    toggleRecordExpansion,
    toggleAllRecords,
    flattenedFields,
    handleSearchChange,
    isRecordType,
    topLevelFields,
    allExpanded,
  } = useRecordExpansion(fields);

  // Use the nested field operations hook to manage field operations
  const { updateField, handleDeleteRow, handleAddNestedField, handleAddRow } =
    useNestedFieldOperations(
      fields,
      flattenedFields,
      onFieldsChange,
      setExpandedRecords => setExpandedRecords
    );

  // Function to create a new BigQuery field
  const createNewField = useCallback(() => {
    return {
      name: '',
      type: BigQueryFieldType.STRING,
      mode: BigQueryFieldMode.NULLABLE,
      isPrimaryKey: false,
      status: DataMartSchemaFieldStatus.DISCONNECTED,
    };
  }, []);

  // BaseSchemaTable's own naive save (splice/append against its `fields` prop) is wrong here:
  // that prop is `flattenedFields` below, a derived, duplicated-on-expand view, not the true
  // schema tree. `updateField` already knows how to translate a flattened row index into the
  // right (always top-level, for a calculated field) position in the real `fields` array — reuse
  // it instead of re-deriving that translation.
  const saveCalculatedField = useCallback(
    (index: number | undefined, next: SchemaField) => {
      if (!onFieldsChange) return;
      // `next` is built from the row BaseSchemaTable renders — which here is a FLATTENED entry
      // (`flattenedFields` below), not a true schema field. `useRecordExpansion` tacks
      // `path`/`level` onto every flattened row for indentation/expand-state bookkeeping; those
      // are not part of the true schema shape. Left in place, `updateField`'s merge would put
      // `path`/`level` onto a genuine BigQuerySchemaField and into the PUT /:id/schema body.
      // Strip them here, at the seam that owns the flattened representation — the formula cell
      // stays ignorant of how any one table represents its rows.
      const flattened = next as SchemaField & { path?: string; level?: number };
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- discarded on purpose
      const { path: _path, level: _level, ...clean } = flattened;
      if (index === undefined) {
        onFieldsChange([...fields, { ...createNewField(), ...clean } as BigQuerySchemaField]);
      } else {
        updateField(index, clean as Partial<BigQuerySchemaField>);
      }
    },
    [fields, onFieldsChange, createNewField, updateField]
  );

  // Function to render the type cell
  const renderTypeCell = useCallback(
    ({
      row,
    }: {
      row: Row<BigQuerySchemaField>;
      updateField: (index: number, updatedField: Partial<BigQuerySchemaField>) => void;
    }) => (
      <SchemaFieldTypeSelect
        type={row.getValue('type')}
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        onTypeChange={value => {
          updateField(row.index, { type: value as BigQueryFieldType });
        }}
      />
    ),
    [updateField]
  );

  // Define additional columns specific to BigQuery
  const additionalColumns = useMemo<ExtendedColumnDef<BigQuerySchemaField>[]>(
    () => [
      {
        accessorKey: 'mode',
        header: () => (
          <Tooltip>
            <TooltipTrigger className='cursor-default pl-[12px]'>Mode</TooltipTrigger>
            <TooltipContent style={{ whiteSpace: 'pre' }}>
              {`BigQuery Field mode:\nNULLABLE - field can be NULL\nREQUIRED - field cant be NULL\nREPEATED - field is an Array of Type`}
            </TooltipContent>
          </Tooltip>
        ),
        size: 80,
        cell: ({ row }: { row: Row<BigQuerySchemaField> }) => {
          // A calculated field has no warehouse column, so NULLABLE/REQUIRED/REPEATED describes
          // nothing real for it — offering the control would let the analyst set a value the save
          // silently ignores.
          if (row.original.calculated) return null;
          return (
            <SchemaFieldModeSelect
              mode={row.getValue('mode')}
              onModeChange={value => {
                updateField(row.index, { mode: value });
              }}
            />
          );
        },
        columnIndex: 4,
      },
    ],
    [updateField]
  );

  // Custom name column header with expand all button
  const nameColumnHeader = useCallback(
    () => (
      <div className='flex items-center'>
        {hasRecordFields && (
          <ExpandAllButton isAllExpanded={allExpanded} onToggle={toggleAllRecords} />
        )}
        <Tooltip>
          <TooltipTrigger className='cursor-default'>Name</TooltipTrigger>
          <TooltipContent>Field name in the output schema</TooltipContent>
        </Tooltip>
      </div>
    ),
    [hasRecordFields, allExpanded, toggleAllRecords]
  );

  const { failedChecksOf } = useDataQualityFieldMarks();

  // Custom name column cell with indentation and expand button
  const nameColumnCell = useCallback(
    ({
      row,
    }: {
      row: Row<BigQuerySchemaField>;
      updateField: (index: number, updatedField: Partial<BigQuerySchemaField>) => void;
    }) => {
      const field = flattenedFields[row.index];
      const isRecord =
        field.type === BigQueryFieldType.RECORD || field.type === BigQueryFieldType.STRUCT;
      const hasNestedFields = isRecord && field.fields && field.fields.length > 0;
      const path = field.path ?? '';
      const level = field.level ?? 0;
      const isExpanded = expandedRecords.has(path);
      const failedChecks = failedChecksOf(fieldNamesAt(fields, path));

      return (
        <div className='flex items-center'>
          {/* Add indentation based on level */}
          {level > 0 && (
            <div
              style={{ width: `${String(level * 16 - (hasNestedFields ? 4 : 0))}px` }}
              className='flex-shrink-0'
            />
          )}

          {/* Show expand button only for record fields with nested fields */}
          {hasNestedFields ? (
            <ExpandButton
              isExpanded={isExpanded}
              onToggle={() => {
                toggleRecordExpansion(path);
              }}
              ariaLabel={isExpanded ? 'Collapse nested fields' : 'Expand nested fields'}
            />
          ) : (
            // Only add placeholder if there are record fields in the schema
            hasRecordFields && <div className='w-5' /> // Placeholder for alignment
          )}

          <EditableText
            value={row.getValue('name')}
            onValueChange={value => {
              updateField(row.index, { name: value });
            }}
            placeholder={'Field name is required'}
            isBold={true}
            // Only as wide as the name, so the mark stands right after it.
            className={failedChecks.length > 0 ? 'w-auto min-w-0' : undefined}
            trailingContent={
              level === 0 && row.original.isHiddenForReporting ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <EyeOff className='text-muted-foreground h-3.5 w-3.5 shrink-0' />
                  </TooltipTrigger>
                  <TooltipContent>Hidden from reports</TooltipContent>
                </Tooltip>
              ) : undefined
            }
          />
          {/* Beside the editor, not inside it: the editor trigger is itself a button. */}
          <DataQualityFieldMark checks={failedChecks} />
        </div>
      );
    },
    [
      fields,
      flattenedFields,
      expandedRecords,
      hasRecordFields,
      toggleRecordExpansion,
      updateField,
      failedChecksOf,
    ]
  );

  // Custom primary key column cell that only shows checkbox for top-level non-record fields
  const primaryKeyColumnCell = useCallback(
    ({
      row,
    }: {
      row: Row<BigQuerySchemaField>;
      updateField: (index: number, updatedField: Partial<BigQuerySchemaField>) => void;
    }) => {
      const field = flattenedFields[row.index];
      const isRecord =
        field.type === BigQueryFieldType.RECORD || field.type === BigQueryFieldType.STRUCT;
      const level = field.level ?? 0;

      // Only show checkbox for top-level fields (level === 0) that are not record types
      if (level === 0 && !isRecord) {
        return (
          <SchemaFieldPrimaryKeyCheckbox
            isPrimaryKey={row.getValue('isPrimaryKey')}
            onPrimaryKeyChange={value => {
              updateField(row.index, { isPrimaryKey: value });
            }}
          />
        );
      }

      // Return empty div for non-top-level fields or record types
      return <div />;
    },
    [flattenedFields, updateField]
  );

  // Custom description column cell that uses updateField from useNestedFieldOperations
  const descriptionColumnCell = useCallback(
    ({
      row,
    }: {
      row: Row<BigQuerySchemaField>;
      updateField: (index: number, updatedField: Partial<BigQuerySchemaField>) => void;
    }) => {
      const field = flattenedFields[row.index];
      const isTopLevel = (field.level ?? 0) === 0;
      if (field.inheritedFrom) {
        return (
          <InheritedFieldMetadata value={field.description} inheritedFrom={field.inheritedFrom} />
        );
      }
      return (
        <SchemaFieldDescriptionText
          value={row.getValue('description')}
          onValueChange={value => {
            updateField(row.index, { description: value });
          }}
          editorAction={isTopLevel ? renderFieldDescriptionAi(aiHelper, field.name) : undefined}
        />
      );
    },
    [updateField, flattenedFields, aiHelper]
  );

  // Custom alias column cell that uses updateField from useNestedFieldOperations
  const aliasColumnCell = useCallback(
    ({
      row,
    }: {
      row: Row<BigQuerySchemaField>;
      updateField: (index: number, updatedField: Partial<BigQuerySchemaField>) => void;
    }) => {
      const field = flattenedFields[row.index];
      const isTopLevel = (field.level ?? 0) === 0;
      if (field.inheritedFrom) {
        return <InheritedFieldMetadata value={field.alias} inheritedFrom={field.inheritedFrom} />;
      }
      return (
        <EditableText
          value={row.getValue('alias')}
          onValueChange={value => {
            updateField(row.index, { alias: value });
          }}
          placeholder='-'
          editorAction={isTopLevel ? renderFieldAliasAi(aiHelper, field.name) : undefined}
        />
      );
    },
    [updateField, flattenedFields, aiHelper]
  );

  // Custom actions column cell with add nested field option for record types
  const actionsColumnCell = useCallback(
    ({ row }: { row: Row<BigQuerySchemaField>; table: Table<BigQuerySchemaField> }) => {
      const field = flattenedFields[row.index];
      const isTopLevel = (field.level ?? 0) === 0;
      return (
        <SchemaFieldActionsButton
          row={row}
          onDeleteRow={onFieldsChange ? handleDeleteRow : undefined}
          onAddNestedField={onFieldsChange ? handleAddNestedField : undefined}
          isRecordType={isRecordType}
          isHiddenForReporting={isTopLevel ? !!row.original.isHiddenForReporting : undefined}
          onToggleHiddenForReporting={
            onFieldsChange && isTopLevel
              ? (index: number) => {
                  updateField(index, {
                    isHiddenForReporting: !flattenedFields[index].isHiddenForReporting,
                  });
                }
              : undefined
          }
        />
      );
    },
    [
      onFieldsChange,
      handleDeleteRow,
      handleAddNestedField,
      isRecordType,
      flattenedFields,
      updateField,
    ]
  );

  // Use the drag-and-drop hook
  const { handleDragEnd } = useDragAndDrop(fields, onFieldsChange, flattenedFields);

  // Function to get the ID for a row (path or index in flattenedFields)
  const getRowId = useCallback(
    (row: Row<BigQuerySchemaField>) => {
      const field = flattenedFields[row.index];
      return field.path ?? String(flattenedFields.indexOf(field));
    },
    [flattenedFields]
  );

  // Configure sensors for drag-and-drop
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 5, // Minimum distance in pixels before activating
      },
    })
  );

  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
      <BaseSchemaTable
        fields={flattenedFields}
        onFieldsChange={onFieldsChange}
        onAddRow={handleAddRow}
        createNewField={createNewField}
        renderTypeCell={renderTypeCell}
        additionalColumns={additionalColumns}
        fieldsForStatusCount={topLevelFields}
        onSearchChange={handleSearchChange}
        nameColumnHeader={nameColumnHeader}
        nameColumnCell={nameColumnCell}
        primaryKeyColumnCell={primaryKeyColumnCell}
        aliasColumnCell={aliasColumnCell}
        descriptionColumnCell={descriptionColumnCell}
        actionsColumnCell={actionsColumnCell}
        aiHelper={aiHelper}
        schemaToolbar={schemaToolbar}
        storageType={DataStorageType.GOOGLE_BIGQUERY}
        schemaFields={fields}
        onSaveCalculatedField={saveCalculatedField}
        dragContext={SortableContext}
        dragContextProps={{
          items: flattenedFields.map(f => f.path ?? String(flattenedFields.indexOf(f))),
          strategy: verticalListSortingStrategy,
        }}
        rowComponent={SortableTableRow}
        getRowId={getRowId}
      />
    </DndContext>
  );
}
