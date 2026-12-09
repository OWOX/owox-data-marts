import { zodResolver } from '@hookform/resolvers/zod';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useForm } from 'react-hook-form';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { Form } from '@owox/ui/components/form';
import {
  DataStorageType,
  googleBigQuerySchema,
  type GoogleBigQueryFormData,
} from '../../../shared';
import { GoogleBigQueryFields, type BigQueryFillState } from './GoogleBigQueryFields';

const { listStorageNamespaces, listStorageLocations } = vi.hoisted(() => ({
  listStorageNamespaces: vi.fn(),
  listStorageLocations: vi.fn(),
}));

vi.mock('../../../shared/api', () => ({
  dataStorageApiService: { listStorageNamespaces, listStorageLocations },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const never = () => new Promise<never>(() => undefined);

const EU_SUMMARY = {
  locations: [
    { location: 'EU', datasetCount: 19 },
    { location: 'US', datasetCount: 1 },
  ],
  suggestedLocation: 'EU',
};

const NO_MAJORITY = {
  locations: [
    { location: 'EU', datasetCount: 10 },
    { location: 'US', datasetCount: 10 },
  ],
};

function TestForm({
  onValid = vi.fn(),
  projectId = 'my-project',
  location = 'US',
  credentialId = '6f1c1b1e-8a43-4c5e-9a39-0d5b3c6f2a10',
  storageId,
  onFillStateChange,
}: {
  onValid?: (data: GoogleBigQueryFormData) => void;
  projectId?: string;
  location?: string;
  credentialId?: string;
  storageId?: string;
  onFillStateChange?: (state: BigQueryFillState) => void;
}) {
  const form = useForm<GoogleBigQueryFormData>({
    resolver: zodResolver(googleBigQuerySchema),
    defaultValues: {
      title: 'New Storage',
      type: DataStorageType.GOOGLE_BIGQUERY,
      config: { projectId, location },
      reusableCredentialId: credentialId,
    },
    mode: 'onTouched',
  });

  return (
    <Form {...form}>
      <form onSubmit={e => void form.handleSubmit(onValid)(e)}>
        <GoogleBigQueryFields
          form={form}
          storageId={storageId}
          onFillStateChange={onFillStateChange}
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

const projectField = () => screen.getByRole('combobox', { name: /Project ID/ });
const locationField = () => screen.getByRole('combobox', { name: /Location/ });

async function typeProjectId(text: string) {
  fireEvent.click(projectField());
  fireEvent.change(await screen.findByPlaceholderText('Search or enter a Project ID'), {
    target: { value: text },
  });
  fireEvent.click(await screen.findByRole('option', { name: `Use "${text}"` }));
  await waitFor(() => {
    expect(projectField()).toHaveTextContent(text);
  });
}

async function pickOption(field: () => HTMLElement, name: string | RegExp) {
  fireEvent.click(field());
  fireEvent.click(await screen.findByRole('option', { name }));
  await waitFor(() => {
    expect(screen.queryByRole('listbox')).toBeNull();
  });
}

async function switchToCredentialB() {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Switch to cred-b' }));
    await Promise.resolve();
  });
}

async function settle<T>(call: ReturnType<typeof deferred<T>>, value: T) {
  await act(async () => {
    call.resolve(value);
    await call.promise;
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  listStorageNamespaces.mockImplementation(never);
  listStorageLocations.mockImplementation(never);
});

describe('GoogleBigQueryFields', () => {
  it('holds connection settings only: the Credential is chosen elsewhere', () => {
    render(<TestForm />);

    expect(screen.queryByText(/Authentication method/i)).toBeNull();
    expect(screen.queryByText(/Service Account/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Connect with Google/ })).toBeNull();
    expect(projectField()).toBeInTheDocument();
  });

  it('highlights a Project ID that is a project name before anything is sent', async () => {
    const onValid = vi.fn();
    render(<TestForm onValid={onValid} projectId='BASE DE LEADS SAFETY' />);

    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/Use the Project ID, not the project name/)).toBeInTheDocument();
    expect(projectField()).toHaveAttribute('aria-invalid', 'true');
    expect(projectField().getAttribute('aria-describedby')).toMatch(/form-item-message/);
    expect(onValid).not.toHaveBeenCalled();
  });

  it('clears the Project ID and keeps the focus on the field', () => {
    render(<TestForm projectId='my-project-123' />);

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));

    expect(projectField()).toHaveTextContent('Select or enter a Project ID');
    expect(projectField()).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
  });

  it('saves a pasted Project ID without the surrounding whitespace', async () => {
    const onValid = vi.fn();
    render(<TestForm onValid={onValid} projectId='  my-project-123 ' />);

    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onValid).toHaveBeenCalled();
    });
    const [data] = onValid.mock.calls[0] as [GoogleBigQueryFormData];
    expect(data.config.projectId).toBe('my-project-123');
  });
});

describe('GoogleBigQueryFields Project ID', () => {
  it('fills in the only project with its hint and keeps the form clean', async () => {
    listStorageNamespaces.mockResolvedValue([{ id: 'p1', label: 'Project One' }]);
    const onFillStateChange = vi.fn();
    render(
      <TestForm
        storageId='s1'
        credentialId='cred-a'
        projectId=''
        location=''
        onFillStateChange={onFillStateChange}
      />
    );

    expect(await screen.findByText('Only project available.')).toBeInTheDocument();
    expect(projectField()).toHaveTextContent('p1');
    expect(listStorageNamespaces).toHaveBeenCalledWith('s1', 'cred-a', expect.anything());
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: true,
      projectIdSource: 'auto',
      locationSource: null,
    });
  });

  it('fills in the Service Account key project with its hint', async () => {
    listStorageNamespaces.mockResolvedValue([{ id: 'key-project', source: 'service_account_key' }]);
    render(<TestForm storageId='s1' projectId='' location='' />);

    expect(await screen.findByText('From the Service Account key.')).toBeInTheDocument();
    expect(projectField()).toHaveTextContent('key-project');
  });

  it('lists several projects with the friendly name and fills in nothing', async () => {
    const call = deferred<unknown>();
    listStorageNamespaces.mockReturnValue(call.promise);
    render(<TestForm storageId='s1' projectId='' location='' />);
    await settle(call, [
      { id: 'p1', label: 'Marketing' },
      { id: 'p2', label: 'p2' },
    ]);

    expect(projectField()).toHaveTextContent('Select or enter a Project ID');
    expect(screen.queryByText('Only project available.')).toBeNull();
    fireEvent.click(projectField());
    const listbox = await screen.findByRole('listbox');
    expect(
      within(listbox)
        .getAllByRole('option')
        .map(o => o.textContent)
    ).toEqual(['p1 (Marketing)', 'p2']);

    fireEvent.change(screen.getByPlaceholderText('Search or enter a Project ID'), {
      target: { value: 'market' },
    });

    await waitFor(() => {
      expect(
        within(listbox)
          .getAllByRole('option')
          .map(o => o.textContent)
      ).toEqual(['p1 (Marketing)', 'Use "market"']);
    });
  });

  it('does not replace a saved Project ID', async () => {
    const call = deferred<unknown>();
    listStorageNamespaces.mockReturnValue(call.promise);
    render(<TestForm storageId='s1' projectId='saved-project' location='US' />);
    await settle(call, [{ id: 'p1' }]);

    expect(projectField()).toHaveTextContent('saved-project');
    expect(screen.queryByText('Only project available.')).toBeNull();
  });

  it('keeps a custom Project ID when one project arrives later', async () => {
    const call = deferred<unknown>();
    listStorageNamespaces.mockReturnValue(call.promise);
    const onFillStateChange = vi.fn();
    render(
      <TestForm storageId='s1' projectId='' location='' onFillStateChange={onFillStateChange} />
    );
    await typeProjectId('my-own');

    await settle(call, [{ id: 'p1' }]);

    expect(projectField()).toHaveTextContent('my-own');
    expect(screen.queryByText('Only project available.')).toBeNull();
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: 'typed',
      locationSource: null,
    });
  });

  it('ignores a project list that arrives after the Credential changed', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    listStorageNamespaces.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    render(<TestForm storageId='s1' credentialId='cred-a' projectId='' location='' />);

    await switchToCredentialB();
    await settle(first, [{ id: 'project-a' }]);

    expect(listStorageNamespaces).toHaveBeenLastCalledWith('s1', 'cred-b', expect.anything());
    expect(projectField()).toHaveTextContent('Select or enter a Project ID');
    expect(screen.queryByText('Only project available.')).toBeNull();
  });

  it('clears a fill-in when the Credential changes and fills in again', async () => {
    const second = deferred<unknown>();
    listStorageNamespaces
      .mockResolvedValueOnce([{ id: 'project-a' }])
      .mockReturnValueOnce(second.promise);
    render(<TestForm storageId='s1' credentialId='cred-a' projectId='' location='' />);
    await waitFor(() => {
      expect(projectField()).toHaveTextContent('project-a');
    });

    await switchToCredentialB();

    expect(projectField()).toHaveTextContent('Select or enter a Project ID');
    expect(screen.queryByText('Only project available.')).toBeNull();

    await settle(second, [{ id: 'project-b' }]);

    expect(projectField()).toHaveTextContent('project-b');
    expect(screen.getByText('Only project available.')).toBeInTheDocument();
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
  });

  it('keeps a typed Project ID when the Credential changes', async () => {
    listStorageNamespaces.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'project-b' }]);
    render(<TestForm storageId='s1' credentialId='cred-a' projectId='' location='' />);
    await typeProjectId('typed-1');

    await switchToCredentialB();
    fireEvent.click(projectField());
    expect(await screen.findByRole('option', { name: 'project-b' })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('listbox')).toBeNull();
    });

    expect(listStorageNamespaces).toHaveBeenLastCalledWith('s1', 'cred-b', expect.anything());
    expect(projectField()).toHaveTextContent('typed-1');
    expect(screen.queryByText('Only project available.')).toBeNull();
  });

  it('shows the empty line for an OAuth Credential without projects', async () => {
    listStorageNamespaces.mockResolvedValue([]);
    render(<TestForm storageId='s1' projectId='' location='' />);

    expect(
      await screen.findByText(
        'This Credential has no access to any projects. Enter the Project ID.'
      )
    ).toBeInTheDocument();
  });

  it('shows the error line with the reason', async () => {
    const reason =
      'Google did not accept this Credential. Reconnect the Google account or replace the Service Account key.';
    listStorageNamespaces.mockRejectedValue({ response: { data: { message: reason } } });
    render(<TestForm storageId='s1' projectId='' location='' />);

    expect(
      await screen.findByText("Couldn't load projects. Enter the Project ID.")
    ).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it('shows no failure line while a Project ID is saved', async () => {
    const reason = 'You do not have permission to edit this Storage.';
    listStorageNamespaces.mockRejectedValue({
      response: { status: 403, data: { message: reason } },
    });
    render(<TestForm storageId='s1' projectId='saved-project' location='US' />);

    await waitFor(() => {
      expect(listStorageNamespaces).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText("Couldn't load projects. Enter the Project ID.")).toBeNull();
    expect(screen.queryByText(reason)).toBeNull();
  });

  it('shows the error line when the call fails without a reason', async () => {
    listStorageNamespaces.mockRejectedValue(new Error('Network Error'));
    render(<TestForm storageId='s1' projectId='' location='' />);

    expect(
      await screen.findByText("Couldn't load projects. Enter the Project ID.")
    ).toBeInTheDocument();
  });

  it('marks a project chosen from the list as picked', async () => {
    listStorageNamespaces.mockResolvedValue([{ id: 'p1' }, { id: 'p2' }]);
    const onFillStateChange = vi.fn();
    render(
      <TestForm storageId='s1' projectId='' location='' onFillStateChange={onFillStateChange} />
    );

    await pickOption(projectField, /^p2/);

    expect(projectField()).toHaveTextContent('p2');
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: 'picked',
      locationSource: null,
    });
  });

  it('removes the hint when the member types another Project ID', async () => {
    listStorageNamespaces.mockResolvedValue([{ id: 'p1' }]);
    const onFillStateChange = vi.fn();
    render(
      <TestForm storageId='s1' projectId='' location='' onFillStateChange={onFillStateChange} />
    );
    expect(await screen.findByText('Only project available.')).toBeInTheDocument();

    await typeProjectId('other-project');

    expect(screen.queryByText('Only project available.')).toBeNull();
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: 'typed',
      locationSource: null,
    });
  });

  it('says the projects are loading inside the list and keeps the field open for typing', async () => {
    render(<TestForm storageId='s1' projectId='' location='' />);

    expect(screen.queryByText('Loading projects...')).toBeNull();
    fireEvent.click(projectField());
    expect(
      await within(await screen.findByRole('listbox')).findByText('Loading projects...')
    ).toBeInTheDocument();
    expect(screen.queryByText('No projects found')).toBeNull();
  });
});

describe('GoogleBigQueryFields Location', () => {
  it('fills in the suggested Location with its hint', async () => {
    listStorageNamespaces.mockResolvedValue([{ id: 'p1' }]);
    listStorageLocations.mockResolvedValue(EU_SUMMARY);
    const onFillStateChange = vi.fn();
    render(
      <TestForm
        storageId='s1'
        credentialId='cred-a'
        projectId=''
        location=''
        onFillStateChange={onFillStateChange}
      />
    );

    expect(await screen.findByText('19 of 20 datasets are in EU.')).toBeInTheDocument();
    expect(locationField()).toHaveTextContent('EU (multiple regions in Europe)');
    expect(listStorageLocations).toHaveBeenCalledWith('s1', 'p1', 'cred-a', expect.anything());
    expect(screen.getByTestId('dirty')).toHaveTextContent('false');
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: true,
      projectIdSource: 'auto',
      locationSource: 'suggested_kept',
    });
  });

  it('shows the note and fills in on Use for a saved Location that differs', async () => {
    listStorageLocations.mockResolvedValue(EU_SUMMARY);
    const onFillStateChange = vi.fn();
    render(
      <TestForm storageId='s1' projectId='p1' location='US' onFillStateChange={onFillStateChange} />
    );

    expect(
      await screen.findByText('19 of 20 datasets in this project are in EU.')
    ).toBeInTheDocument();
    expect(locationField()).toHaveTextContent('US (multiple regions in United States)');
    expect(locationField().getAttribute('aria-describedby')).toMatch(/form-item-description/);

    fireEvent.click(screen.getByRole('button', { name: 'Use EU' }));

    await waitFor(() => {
      expect(locationField()).toHaveTextContent('EU (multiple regions in Europe)');
    });
    expect(locationField()).toHaveFocus();
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(screen.queryByText('19 of 20 datasets in this project are in EU.')).toBeNull();
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: null,
      locationSource: 'suggested_kept',
    });
  });

  it('marks a Location chosen against the suggestion as suggested_changed', async () => {
    listStorageLocations.mockResolvedValue(EU_SUMMARY);
    const onFillStateChange = vi.fn();
    render(
      <TestForm storageId='s1' projectId='p1' location='' onFillStateChange={onFillStateChange} />
    );
    expect(await screen.findByText('19 of 20 datasets are in EU.')).toBeInTheDocument();

    await pickOption(locationField, 'US (multiple regions in United States)');

    expect(screen.getByText('19 of 20 datasets in this project are in EU.')).toBeInTheDocument();
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: null,
      locationSource: 'suggested_changed',
    });
  });

  it('marks a Location chosen without a suggestion as manual', async () => {
    const call = deferred<unknown>();
    listStorageLocations.mockReturnValue(call.promise);
    const onFillStateChange = vi.fn();
    render(
      <TestForm storageId='s1' projectId='p1' location='' onFillStateChange={onFillStateChange} />
    );
    await settle(call, NO_MAJORITY);

    await pickOption(locationField, 'EU (multiple regions in Europe)');

    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: null,
      locationSource: 'manual',
    });
  });

  it('marks a Location chosen before the suggestion arrives as manual', async () => {
    const call = deferred<unknown>();
    listStorageLocations.mockReturnValue(call.promise);
    const onFillStateChange = vi.fn();
    render(
      <TestForm storageId='s1' projectId='p1' location='' onFillStateChange={onFillStateChange} />
    );

    await pickOption(locationField, 'EU (multiple regions in Europe)');
    await settle(call, EU_SUMMARY);

    expect(screen.queryByText(/datasets/)).toBeNull();
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: null,
      locationSource: 'manual',
    });
  });

  it('clears a filled-in Location when the project changes', async () => {
    const second = deferred<unknown>();
    listStorageNamespaces.mockResolvedValue([{ id: 'project-a' }, { id: 'project-b' }]);
    listStorageLocations.mockResolvedValueOnce(EU_SUMMARY).mockReturnValueOnce(second.promise);
    const onFillStateChange = vi.fn();
    render(
      <TestForm
        storageId='s1'
        projectId='project-a'
        location=''
        onFillStateChange={onFillStateChange}
      />
    );
    expect(await screen.findByText('19 of 20 datasets are in EU.')).toBeInTheDocument();

    await pickOption(projectField, /^project-b/);
    await settle(second, NO_MAJORITY);

    expect(listStorageLocations).toHaveBeenLastCalledWith(
      's1',
      'project-b',
      expect.any(String),
      expect.anything()
    );
    expect(locationField()).toHaveTextContent('Select a location');
    expect(screen.queryByText(/datasets/)).toBeNull();
    expect(screen.getByTestId('dirty')).toHaveTextContent('true');
    expect(onFillStateChange).toHaveBeenLastCalledWith({
      hasFillIn: false,
      projectIdSource: 'picked',
      locationSource: null,
    });
  });

  it('keeps a chosen Location when the project changes', async () => {
    const second = deferred<unknown>();
    listStorageNamespaces.mockResolvedValue([{ id: 'project-a' }, { id: 'project-b' }]);
    listStorageLocations.mockResolvedValueOnce(EU_SUMMARY).mockReturnValueOnce(second.promise);
    render(<TestForm storageId='s1' projectId='project-a' location='' />);
    expect(await screen.findByText('19 of 20 datasets are in EU.')).toBeInTheDocument();
    await pickOption(locationField, 'US (multiple regions in United States)');

    await pickOption(projectField, /^project-b/);
    await settle(second, NO_MAJORITY);

    expect(locationField()).toHaveTextContent('US (multiple regions in United States)');
  });

  it('ignores a suggestion outside the location list', async () => {
    const call = deferred<unknown>();
    listStorageLocations.mockReturnValue(call.promise);
    render(<TestForm storageId='s1' projectId='p1' location='' />);

    await settle(call, {
      locations: [{ location: 'mars-central1', datasetCount: 20 }],
      suggestedLocation: 'mars-central1',
    });

    expect(locationField()).toHaveTextContent('Select a location');
    expect(screen.queryByText(/datasets/)).toBeNull();
  });

  it('counts datasets for a saved Storage when the form opens', () => {
    render(<TestForm storageId='s1' credentialId='cred-a' projectId='p1' location='EU' />);

    expect(listStorageLocations).toHaveBeenCalledTimes(1);
    expect(listStorageLocations).toHaveBeenCalledWith('s1', 'p1', 'cred-a', expect.anything());
  });

  it('counts datasets again when the Credential changes', async () => {
    render(<TestForm storageId='s1' credentialId='cred-a' projectId='p1' location='EU' />);

    await switchToCredentialB();

    expect(listStorageLocations).toHaveBeenLastCalledWith('s1', 'p1', 'cred-b', expect.anything());
    expect(locationField()).toHaveTextContent('EU (multiple regions in Europe)');
  });

  it('does nothing when the location count fails', async () => {
    const call = deferred<unknown>();
    listStorageLocations.mockReturnValue(call.promise);
    render(<TestForm storageId='s1' projectId='p1' location='' />);

    await act(async () => {
      call.reject(new Error('Network Error'));
      await call.promise.catch(() => undefined);
    });

    expect(locationField()).toHaveTextContent('Select a location');
    expect(screen.queryByText(/datasets/)).toBeNull();
  });
});
