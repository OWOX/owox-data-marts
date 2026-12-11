import { zodResolver } from '@hookform/resolvers/zod';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Form } from '@owox/ui/components/form';
import { DataStorageType, awsAthenaSchema, type AwsAthenaFormData } from '../../../shared';
import type { DataStorageFormData } from '../../../shared/types/data-storage.schema.ts';
import { AwsAthenaFields } from './AwsAthenaFields';

const { listStorageLocations } = vi.hoisted(() => ({ listStorageLocations: vi.fn() }));

vi.mock('../../../shared/api', () => ({
  dataStorageApiService: { listStorageLocations },
}));

const EU = { locations: [], suggestedLocation: 'eu-west-1' };
const submitted = vi.fn();

function TestForm({
  region = '',
  bucket = 'results',
  credentialId = 'cred-a',
  usesSavedKey,
}: {
  region?: string;
  bucket?: string;
  credentialId?: string;
  usesSavedKey?: boolean;
}) {
  const form = useForm<AwsAthenaFormData>({
    resolver: zodResolver(awsAthenaSchema),
    defaultValues: {
      title: 'New Storage',
      type: DataStorageType.AWS_ATHENA,
      config: { region, outputBucket: bucket },
      reusableCredentialId: credentialId,
    },
    mode: 'onTouched',
  });
  return (
    <Form {...form}>
      <form
        onSubmit={event => {
          event.preventDefault();
          submitted(form.getValues());
        }}
      >
        <AwsAthenaFields
          form={form as unknown as UseFormReturn<DataStorageFormData>}
          storageId='s1'
          usesSavedKey={usesSavedKey}
        />
        <button type='submit'>Save</button>
        <button
          type='button'
          onClick={() => {
            form.setValue('reusableCredentialId', 'cred-b');
          }}
        >
          Switch to cred-b
        </button>
        <output data-testid='dirty'>{String(form.formState.isDirty)}</output>
      </form>
    </Form>
  );
}

const regionField = () => screen.getByRole('combobox', { name: /Region/, hidden: true });
const bucketField = () => screen.getByPlaceholderText('Enter an output bucket');

async function wait(ms = 500) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function type(text: string) {
  fireEvent.change(bucketField(), { target: { value: text } });
  await wait();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  listStorageLocations.mockResolvedValue(EU);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('AwsAthenaFields Region from the Output Bucket', () => {
  it('fills an empty Region from the Output Bucket and keeps the form clean', async () => {
    render(<TestForm />);
    await wait();

    expect(regionField()).toHaveTextContent('eu-west-1');
    expect(screen.getByText('Output Bucket results is in eu-west-1.')).toBeInTheDocument();
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(listStorageLocations).toHaveBeenCalledWith(
      's1',
      'results',
      'cred-a',
      expect.objectContaining({ skipLoadingIndicator: true })
    );
  });

  it('shows a note and Use eu-west-1 when the typed Region is different', async () => {
    render(<TestForm region='us-east-1' />);
    await wait();

    expect(screen.getByText(/Output Bucket results is in eu-west-1\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Use eu-west-1' }));

    expect(regionField()).toHaveTextContent('eu-west-1');
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
  });

  it('never replaces a saved Region', async () => {
    render(<TestForm region='us-east-1' />);
    await wait();

    expect(regionField()).toHaveTextContent('us-east-1');
    expect(screen.getByRole('button', { name: 'Use eu-west-1' })).toBeInTheDocument();
  });

  it('keeps a Region the user changed after a fill-in when the answer comes again', async () => {
    listStorageLocations
      .mockResolvedValueOnce(EU)
      .mockResolvedValueOnce({ locations: [], suggestedLocation: 'us-east-2' });
    render(<TestForm />);
    await wait();
    expect(regionField()).toHaveTextContent('eu-west-1');
    // The member picks the very value the form filled in.
    fireEvent.click(regionField());
    fireEvent.click(screen.getByRole('option', { name: /eu-west-1/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch to cred-b', hidden: true }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(listStorageLocations).toHaveBeenCalledTimes(2);

    expect(regionField()).toHaveTextContent('eu-west-1');
    expect(screen.getByRole('button', { name: 'Use us-east-2', hidden: true })).toBeInTheDocument();
  });

  it('clears the fill-in when the Output Bucket changes and fills in the new region', async () => {
    listStorageLocations.mockResolvedValueOnce(EU).mockResolvedValueOnce({
      locations: [],
      suggestedLocation: 'us-east-2',
    });
    render(<TestForm />);
    await wait();
    expect(regionField()).toHaveTextContent('eu-west-1');

    await type('other');

    expect(regionField()).toHaveTextContent('us-east-2');
    expect(screen.getByText('Output Bucket other is in us-east-2.')).toBeInTheDocument();
  });

  it('clears the fill-in when the Output Bucket changes and the new answer has no region', async () => {
    listStorageLocations.mockResolvedValueOnce(EU).mockResolvedValueOnce({ locations: [] });
    render(<TestForm />);
    await wait();
    expect(regionField()).toHaveTextContent('eu-west-1');

    await type('other');

    expect(regionField()).not.toHaveTextContent('eu-west-1');
    expect(screen.queryByText(/is in eu-west-1/)).toBeNull();
  });

  it('clears an untouched fill-in when the Credential changes and the new answer fails', async () => {
    listStorageLocations.mockResolvedValueOnce(EU).mockRejectedValueOnce(new Error('403'));
    render(<TestForm />);
    await wait();
    expect(regionField()).toHaveTextContent('eu-west-1');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch to cred-b' }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(regionField()).not.toHaveTextContent('eu-west-1');
    expect(screen.queryByText(/is in eu-west-1/)).toBeNull();
  });

  it('sends one request for fast typing', async () => {
    render(<TestForm bucket='' />);
    await wait();
    fireEvent.change(bucketField(), { target: { value: 'r' } });
    await wait(100);
    fireEvent.change(bucketField(), { target: { value: 're' } });
    await wait(100);
    fireEvent.change(bucketField(), { target: { value: 'res' } });
    await wait();

    expect(listStorageLocations).toHaveBeenCalledTimes(1);
    expect(listStorageLocations.mock.calls[0]?.[1]).toBe('res');
  });

  it('shows nothing when the request fails', async () => {
    listStorageLocations.mockRejectedValue(new Error('403'));
    render(<TestForm />);
    await wait();

    expect(screen.queryByText(/Output Bucket results is in/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Use / })).toBeNull();
    expect(regionField()).toHaveTextContent('Select');
  });

  it('sends no request without a Credential', async () => {
    render(<TestForm credentialId='' />);
    await wait();

    expect(listStorageLocations).not.toHaveBeenCalled();
  });

  it('clears the filled-in Region at once when the Output Bucket changes', async () => {
    render(<TestForm />);
    await wait();
    expect(regionField()).toHaveTextContent('eu-west-1');

    fireEvent.change(bucketField(), { target: { value: 'other' } });
    await wait(0);

    expect(regionField()).not.toHaveTextContent('eu-west-1');
    fireEvent.click(screen.getByRole('button', { name: 'Save', hidden: true }));
    expect(submitted).toHaveBeenCalledTimes(1);
    expect(submitted.mock.calls[0]?.[0].config.region).toBe('');
  });

  it('asks without a Credential for a Storage on its own key', async () => {
    render(<TestForm credentialId='' usesSavedKey />);
    await wait();

    expect(listStorageLocations).toHaveBeenCalledWith(
      's1',
      'results',
      undefined,
      expect.objectContaining({ skipLoadingIndicator: true })
    );
    expect(regionField()).toHaveTextContent('eu-west-1');
  });

  it('leaves the fill-in alone when only the folder of the Output Bucket changes', async () => {
    render(<TestForm />);
    await wait();
    expect(regionField()).toHaveTextContent('eu-west-1');
    expect(listStorageLocations).toHaveBeenCalledTimes(1);

    fireEvent.change(bucketField(), { target: { value: 'results/owox/' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save', hidden: true }));
    expect(submitted.mock.calls[0]?.[0].config.region).toBe('eu-west-1');

    await wait();
    expect(listStorageLocations).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Output Bucket results is in eu-west-1.')).toBeInTheDocument();
  });

  it('asks with the picked Credential after the saved key was used', async () => {
    render(<TestForm credentialId='' usesSavedKey />);
    await wait();
    expect(regionField()).toHaveTextContent('eu-west-1');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch to cred-b', hidden: true }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(listStorageLocations).toHaveBeenLastCalledWith(
      's1',
      'results',
      'cred-b',
      expect.anything()
    );
  });
});
