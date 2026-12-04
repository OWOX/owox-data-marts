import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Table } from '@tanstack/react-table';
import type { BaseSchemaField } from '../../../../../shared/types/data-mart-schema.types';
import type { SchemaToolbar } from '../../types/schema-toolbar';
import { TableToolbar } from './TableToolbar';

const schemaToolbar: SchemaToolbar = {
  showAiHelper: false,
  refresh: { disabled: false, onClick: vi.fn() },
  ai: {
    disabled: false,
    loading: { metadata: false, aliases: false, descriptions: false },
    onGenerateMetadata: vi.fn(),
    onGenerateDescriptions: vi.fn(),
    onGenerateAliases: vi.fn(),
  },
};

function renderToolbar(props: {
  onAddField: () => void;
  onAddCalculatedField?: () => void;
  disabled?: boolean;
}) {
  render(
    <TableToolbar
      // The toolbar does not read the table.
      table={{} as Table<BaseSchemaField>}
      searchInputId='search'
      filterValue=''
      onFilterChange={vi.fn()}
      schemaToolbar={schemaToolbar}
      {...props}
    />
  );
  return screen.getByRole('button', { name: 'Add field' });
}

describe('TableToolbar — add', () => {
  it('with both adds, shows one "Add field" button whose menu holds both', async () => {
    const onAddField = vi.fn();
    const onAddCalculatedField = vi.fn();
    const add = renderToolbar({ onAddField, onAddCalculatedField });

    expect(screen.queryByRole('button', { name: 'Add new field' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add calculated field' })).not.toBeInTheDocument();

    fireEvent.pointerDown(add, { button: 0, ctrlKey: false });
    expect(screen.getAllByRole('menuitem').map(item => item.textContent)).toEqual([
      'Field',
      'Calculated field',
    ]);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Field' }));

    await waitFor(() => {
      expect(onAddField).toHaveBeenCalledTimes(1);
    });
    expect(onAddCalculatedField).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('opens the menu and chooses an item from the keyboard', async () => {
    const onAddField = vi.fn();
    const onAddCalculatedField = vi.fn();
    const add = renderToolbar({ onAddField, onAddCalculatedField });

    add.focus();
    fireEvent.keyDown(add, { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Calculated field' }), {
      key: 'Enter',
    });

    await waitFor(() => {
      expect(onAddCalculatedField).toHaveBeenCalledTimes(1);
    });
    expect(onAddField).not.toHaveBeenCalled();
  });

  it('with only "Add field", a click adds at once and opens no menu', () => {
    const onAddField = vi.fn();
    const add = renderToolbar({ onAddField });

    fireEvent.pointerDown(add, { button: 0, ctrlKey: false });
    fireEvent.click(add);

    expect(onAddField).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it.each([
    ['with the menu', vi.fn()],
    ['without the menu', undefined],
  ])('is disabled while the schema refreshes, %s', (_, onAddCalculatedField) => {
    const add = renderToolbar({ onAddField: vi.fn(), onAddCalculatedField, disabled: true });

    expect(add).toBeDisabled();
  });
});
