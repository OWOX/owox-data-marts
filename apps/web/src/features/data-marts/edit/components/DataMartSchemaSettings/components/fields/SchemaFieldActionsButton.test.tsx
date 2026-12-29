import { fireEvent, render, screen } from '@testing-library/react';
import type { Row } from '@tanstack/react-table';
import { describe, expect, it, vi } from 'vitest';
import { SchemaFieldActionsButton } from './SchemaFieldActionsButton';

const row = { index: 3 } as Row<unknown>;

describe('SchemaFieldActionsButton', () => {
  it('hides a field shown in reports in one click, its eye showing only on hover', () => {
    const onToggle = vi.fn();
    render(<SchemaFieldActionsButton row={row} onToggleHiddenForReporting={onToggle} />);

    const eye = screen.getByRole('button', { name: 'Hide from reports' });
    expect(eye).toHaveAttribute('aria-pressed', 'false');
    expect(eye).toHaveClass('opacity-0', 'group-hover:opacity-100');

    fireEvent.click(eye);
    expect(onToggle).toHaveBeenCalledWith(3);
  });

  it("keeps a hidden field's crossed eye in sight without hovering", () => {
    const onToggle = vi.fn();
    render(
      <SchemaFieldActionsButton
        row={row}
        isHiddenForReporting
        onToggleHiddenForReporting={onToggle}
        onDeleteRow={vi.fn()}
      />
    );

    const eye = screen.getByRole('button', { name: 'Hide from reports' });
    expect(eye).toHaveAttribute('aria-pressed', 'true');
    expect(eye).not.toHaveClass('opacity-0');
    // Only the state is always shown; Delete still waits for the hover.
    expect(screen.getByRole('button', { name: 'Delete field' })).toHaveClass('opacity-0');

    fireEvent.click(eye);
    expect(onToggle).toHaveBeenCalledWith(3);
  });

  it('marks a hidden field where the schema cannot be edited', () => {
    render(<SchemaFieldActionsButton row={row} isHiddenForReporting />);

    expect(screen.getByRole('img', { name: 'Hidden from reports' })).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('deletes a field only after confirmation', () => {
    const onDelete = vi.fn();
    render(<SchemaFieldActionsButton row={row} onDeleteRow={onDelete} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete field' }));
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledWith(3);
  });

  it('offers a nested field only on a RECORD row', () => {
    const onAdd = vi.fn();
    const { rerender } = render(
      <SchemaFieldActionsButton row={row} onAddNestedField={onAdd} isRecordType={() => false} />
    );
    expect(screen.queryByRole('button', { name: 'Add nested field' })).not.toBeInTheDocument();

    rerender(
      <SchemaFieldActionsButton row={row} onAddNestedField={onAdd} isRecordType={() => true} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Add nested field' }));
    expect(onAdd).toHaveBeenCalledWith(3);
  });

  it('shows nothing for a visible field the table does not let you change', () => {
    const { container } = render(<SchemaFieldActionsButton row={row} />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(container.querySelector('svg')).toBeNull();
  });
});
