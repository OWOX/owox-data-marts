// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import { Form } from '@owox/ui/components/form';
import {
  type DataDestinationFormData,
  DataDestinationType,
  JSON_CONFIG_NO_ACCESS_HINT,
} from '../../../shared';
import { LookerStudioFields } from './LookerStudioFields';

interface TestFormProps {
  isEditMode?: boolean;
  destinationSecretKey?: string;
}

function TestForm({ isEditMode, destinationSecretKey }: TestFormProps) {
  const form = useForm<DataDestinationFormData>({
    defaultValues: {
      title: 'Dashboards',
      type: DataDestinationType.LOOKER_STUDIO,
      credentials: isEditMode
        ? {
            deploymentUrl: 'https://example.test',
            destinationId: 'dest-1',
            destinationSecretKey,
          }
        : undefined,
    },
  });

  return (
    <Form {...form}>
      <LookerStudioFields form={form} isEditMode={isEditMode} />
    </Form>
  );
}

describe('LookerStudioFields', () => {
  it('tells a member who opens a destination without its secret key whom to ask', () => {
    render(<TestForm isEditMode />);

    expect(screen.getByText('JSON Config')).toBeInTheDocument();
    expect(screen.getByText(JSON_CONFIG_NO_ACCESS_HINT)).toBeInTheDocument();
  });

  it('shows the JSON Config and no hint to a member who receives the key', () => {
    render(<TestForm isEditMode destinationSecretKey='key-1' />);

    expect(screen.getByText('JSON Config')).toBeInTheDocument();
    expect(screen.queryByText(JSON_CONFIG_NO_ACCESS_HINT)).not.toBeInTheDocument();
  });

  it('shows nothing for a destination that is not created yet', () => {
    render(<TestForm />);

    expect(screen.queryByText('JSON Config')).not.toBeInTheDocument();
    expect(screen.queryByText(JSON_CONFIG_NO_ACCESS_HINT)).not.toBeInTheDocument();
  });
});
