import { zodResolver } from '@hookform/resolvers/zod';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useForm, type UseFormReturn } from 'react-hook-form';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Form } from '@owox/ui/components/form';
import { DataStorageType, databricksSchema, type DatabricksFormData } from '../../../shared';
import type { DataStorageFormData } from '../../../shared/types/data-storage.schema.ts';
import { DatabricksFields } from './DatabricksFields';

const { listStorageWarehouses } = vi.hoisted(() => ({ listStorageWarehouses: vi.fn() }));

vi.mock('../../../shared/api', () => ({
  dataStorageApiService: { listStorageWarehouses },
}));

const HOST = 'adb-1.2.azuredatabricks.net';
const PATH = '/sql/1.0/warehouses/w1';
const ONE = [{ id: 'w1', name: 'Analytics', httpPath: PATH }];
const TWO = [...ONE, { id: 'w2', name: 'Reports', httpPath: '/sql/1.0/warehouses/w2' }];

function TestForm({
  host = HOST,
  httpPath = '',
  credentialId = 'cred-1',
  onSubmit = () => undefined,
}: {
  host?: string;
  httpPath?: string;
  credentialId?: string;
  onSubmit?: (data: DatabricksFormData) => void;
}) {
  const form = useForm<DatabricksFormData>({
    resolver: zodResolver(databricksSchema),
    defaultValues: {
      title: 'New Storage',
      type: DataStorageType.DATABRICKS,
      config: { host, httpPath },
      reusableCredentialId: credentialId,
    },
    mode: 'onTouched',
  });
  return (
    <Form {...form}>
      <form
        onSubmit={event => {
          void form.handleSubmit(onSubmit)(event);
        }}
      >
        <DatabricksFields
          form={form as unknown as UseFormReturn<DataStorageFormData>}
          storageId='storage-1'
        />
        <button
          type='button'
          onClick={() => {
            form.setValue('reusableCredentialId', 'cred-2');
          }}
        >
          Switch to cred-2
        </button>
        <button
          type='button'
          onClick={() => {
            form.setValue('reusableCredentialId', 'cred-1');
          }}
        >
          Switch to cred-1
        </button>
        <button type='submit'>Save</button>
        <output data-testid='dirty'>{String(form.formState.isDirty)}</output>
        <output data-testid='path'>{form.watch('config.httpPath')}</output>
      </form>
    </Form>
  );
}

const hostField = () => screen.getByPlaceholderText(/adb-123456/);
const pathField = () => screen.getByRole('combobox', { name: /HTTP Path/, hidden: true });

async function wait(ms = 500) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function changeHost(value: string) {
  fireEvent.change(hostField(), { target: { value } });
  await wait();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  listStorageWarehouses.mockResolvedValue(ONE);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('DatabricksFields HTTP Path from the SQL warehouses', () => {
  it('lists the SQL warehouses after the Credential and Host are set', async () => {
    listStorageWarehouses.mockResolvedValue(TWO);
    render(<TestForm />);
    await wait();

    expect(listStorageWarehouses).toHaveBeenCalledWith(
      'storage-1',
      HOST,
      'cred-1',
      expect.objectContaining({ skipLoadingIndicator: true })
    );
    fireEvent.click(pathField());
    expect(screen.getByText('Analytics')).toBeInTheDocument();
    expect(screen.getByText(`(${PATH})`)).toBeInTheDocument();
  });

  it('does not ask for warehouses while the Host is not a host name', async () => {
    render(<TestForm host={`https://${HOST}/`} />);
    await wait();

    expect(listStorageWarehouses).not.toHaveBeenCalled();
  });

  it('fills in the only warehouse when HTTP Path is empty', async () => {
    render(<TestForm />);
    await wait();

    expect(screen.getByTestId('path')).toHaveTextContent(PATH);
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  it('does not replace a saved HTTP Path', async () => {
    render(<TestForm httpPath='/sql/1.0/warehouses/saved' />);
    await wait();

    expect(screen.getByTestId('path')).toHaveTextContent('/sql/1.0/warehouses/saved');
  });

  it('keeps a typed HTTP Path that is not in the list', async () => {
    listStorageWarehouses.mockResolvedValue(TWO);
    render(<TestForm />);
    await wait();
    fireEvent.click(pathField());
    fireEvent.change(screen.getByPlaceholderText('Search or enter an HTTP Path'), {
      target: { value: '/sql/1.0/warehouses/mine' },
    });
    fireEvent.click(screen.getByRole('option', { name: /\/sql\/1\.0\/warehouses\/mine/ }));

    expect(screen.getByTestId('path')).toHaveTextContent('/sql/1.0/warehouses/mine');
  });

  it('clears the filled-in path when the Credential changes', async () => {
    listStorageWarehouses.mockResolvedValueOnce(ONE).mockRejectedValueOnce(new Error('403'));
    render(<TestForm />);
    await wait();
    expect(screen.getByTestId('path')).toHaveTextContent(PATH);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch to cred-2' }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByTestId('path')).toBeEmptyDOMElement();
  });

  it('clears the filled-in path when the Host changes', async () => {
    listStorageWarehouses.mockResolvedValueOnce(ONE).mockRejectedValueOnce(new Error('403'));
    render(<TestForm />);
    await wait();
    expect(screen.getByTestId('path')).toHaveTextContent(PATH);

    await changeHost('adb-9.2.azuredatabricks.net');

    expect(screen.getByTestId('path')).toBeEmptyDOMElement();
  });

  it('clears the filled-in path at once when the Host is typed, and does not save it', async () => {
    const onSubmit = vi.fn();
    render(<TestForm onSubmit={onSubmit} />);
    await wait();
    expect(screen.getByTestId('path')).toHaveTextContent(PATH);

    fireEvent.change(hostField(), { target: { value: 'adb-9.2.azuredatabricks.net' } });
    await wait(100);
    expect(screen.getByTestId('path')).toBeEmptyDOMElement();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('does not fill in an old path after a switch back to an earlier Credential', async () => {
    let resolveB: (value: typeof ONE) => void = () => undefined;
    listStorageWarehouses
      .mockResolvedValueOnce(ONE)
      .mockReturnValueOnce(
        new Promise<typeof ONE>(resolve => {
          resolveB = resolve;
        })
      )
      .mockResolvedValueOnce([]);
    render(<TestForm />);
    await wait();
    expect(screen.getByTestId('path')).toHaveTextContent(PATH);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch to cred-2' }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByTestId('path')).toBeEmptyDOMElement();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Switch to cred-1' }));
    });
    expect(screen.getByTestId('path')).toBeEmptyDOMElement();
    await act(async () => {
      resolveB(ONE);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByTestId('path')).toBeEmptyDOMElement();
    expect(
      screen.getByText('This Credential has no access to any SQL warehouses. Enter the HTTP Path.')
    ).toBeInTheDocument();
  });

  it('ignores an answer for an old Host', async () => {
    let resolveFirst: (value: typeof ONE) => void = () => undefined;
    listStorageWarehouses
      .mockReturnValueOnce(
        new Promise<typeof ONE>(resolve => {
          resolveFirst = resolve;
        })
      )
      .mockResolvedValueOnce([]);
    render(<TestForm />);
    await wait();
    await changeHost('adb-9.2.azuredatabricks.net');
    await act(async () => {
      resolveFirst(ONE);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByTestId('path')).toBeEmptyDOMElement();
    expect(
      screen.getByText('This Credential has no access to any SQL warehouses. Enter the HTTP Path.')
    ).toBeInTheDocument();
  });

  it('hides the warehouses of the previous Host while the Host is typed', async () => {
    listStorageWarehouses
      .mockResolvedValueOnce(ONE)
      .mockResolvedValueOnce([{ id: 'w9', name: 'Other', httpPath: '/sql/1.0/warehouses/w9' }]);
    render(<TestForm httpPath='/sql/1.0/warehouses/saved' />);
    await wait();
    fireEvent.change(hostField(), { target: { value: 'adb-9.2.azuredatabricks.net' } });
    await wait(100);

    fireEvent.click(pathField());
    expect(screen.queryByText('Analytics')).toBeNull();
    expect(screen.getByText('Loading SQL warehouses...')).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't load SQL warehouses/)).toBeNull();
    expect(screen.queryByText(/no access to any SQL warehouses/)).toBeNull();

    await wait(500);
    expect(screen.getByText('Other')).toBeInTheDocument();
    expect(screen.queryByText('Analytics')).toBeNull();
  });

  it('shows the loading line at once when a valid Host is pasted into an empty field', async () => {
    render(<TestForm host='' />);
    await wait();
    fireEvent.change(hostField(), { target: { value: HOST } });
    await wait(100);

    fireEvent.click(pathField());
    expect(screen.getByText('Loading SQL warehouses...')).toBeInTheDocument();
    expect(screen.queryByText(/No SQL warehouses found/)).toBeNull();
  });

  it('does not show the loading line when the Host is cleared or not a host name', async () => {
    render(<TestForm />);
    await wait();
    for (const value of ['', 'https://x']) {
      fireEvent.change(hostField(), { target: { value } });
      await wait(100);

      fireEvent.click(pathField());
      expect(screen.queryByText('Loading SQL warehouses...')).toBeNull();
    }
  });

  it('shows the error lines only while HTTP Path is empty', async () => {
    listStorageWarehouses.mockRejectedValue({
      response: { data: { message: 'Databricks answered 403: Invalid access token.' } },
    });
    render(<TestForm />);
    await wait();

    expect(
      screen.getByText("Couldn't load SQL warehouses. Enter the HTTP Path.")
    ).toBeInTheDocument();
    expect(screen.getByText('Databricks answered 403: Invalid access token.')).toBeInTheDocument();
  });

  it('hides the error lines when HTTP Path has a value', async () => {
    listStorageWarehouses.mockRejectedValue({
      response: { data: { message: 'Databricks answered 403: Invalid access token.' } },
    });
    render(<TestForm httpPath='/sql/1.0/warehouses/saved' />);
    await wait();

    expect(screen.queryByText(/Couldn't load SQL warehouses/)).toBeNull();
    expect(screen.queryByText(/Invalid access token/)).toBeNull();
  });

  it('shows the no-access line for an empty list', async () => {
    listStorageWarehouses.mockResolvedValue([]);
    render(<TestForm />);
    await wait();

    expect(
      screen.getByText('This Credential has no access to any SQL warehouses. Enter the HTTP Path.')
    ).toBeInTheDocument();
  });

  it('saves the Host without the spaces around it', async () => {
    const onSubmit = vi.fn();
    render(<TestForm host={`  ${HOST}  `} httpPath={PATH} onSubmit={onSubmit} />);
    await wait();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].config.host).toBe(HOST);
  });
});
