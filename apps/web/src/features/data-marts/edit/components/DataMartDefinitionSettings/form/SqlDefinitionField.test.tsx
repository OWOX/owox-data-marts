import { render, screen } from '@testing-library/react';
import { FormProvider, useForm } from 'react-hook-form';
import { describe, expect, it, vi } from 'vitest';
import type { DataMartDefinitionFormData } from '../../../model/schema/data-mart-definition.schema';
import { SqlDefinitionField } from './SqlDefinitionField';

// Monaco does not run in jsdom; the hint under the editor is what these tests check.
vi.mock('./DataMartCodeEditor.tsx', () => ({ DataMartCodeEditor: () => null }));

const references = {
  projectId: 'p1',
  dataMartId: 'dm1',
  storageId: 's1',
  storageTitle: 'OWOX Storage',
};

function Harness(props: { isOwoxStorage?: boolean; withReferences?: boolean }) {
  const form = useForm<DataMartDefinitionFormData>();
  return (
    <FormProvider {...form}>
      <SqlDefinitionField
        control={form.control}
        references={props.withReferences === false ? undefined : references}
        isOwoxStorage={props.isOwoxStorage}
      />
    </FormProvider>
  );
}

describe('SqlDefinitionField', () => {
  it('names GoogleSQL and links to the OWOX Storage SQL docs for an OWOX Storage', () => {
    render(<Harness isOwoxStorage />);

    expect(screen.getByText(/Write the query in GoogleSQL\./)).toBeInTheDocument();
    expect(screen.getByText(/Type @ to reference a published Data Mart/)).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /Learn more/ });
    expect(link.getAttribute('href')).toMatch(
      /^https:\/\/docs\.owox\.com\/docs\/storages\/supported-storages\/owox-storage\/\?.*#sql-data-marts$/
    );
  });

  it('does not name a dialect for other storages', () => {
    render(<Harness />);

    expect(screen.queryByText(/GoogleSQL/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Learn more/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Type @ to reference a published Data Mart/)).toBeInTheDocument();
  });

  it('names GoogleSQL without the reference hint when references are not available', () => {
    render(<Harness isOwoxStorage withReferences={false} />);

    expect(screen.getByText(/Write the query in GoogleSQL\./)).toBeInTheDocument();
    expect(screen.queryByText(/Type @/)).not.toBeInTheDocument();
  });
});
