import { act, render } from '@testing-library/react';
import toast from 'react-hot-toast';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateCredentialRequest, Credential } from '../types';
import type { CredentialFormProps } from './CredentialConfigSheet/CredentialForm';
import { CredentialInlineCreate } from './CredentialInlineCreate';

const form = vi.hoisted(() => ({ props: null as null | CredentialFormProps }));
const actions = vi.hoisted(() => ({ create: vi.fn(), isSaving: false }));

vi.mock('./CredentialConfigSheet/CredentialForm', () => ({
  CredentialForm: (props: CredentialFormProps) => {
    form.props = props;
    return null;
  },
}));
vi.mock('../useCredentials', () => ({ useCredentialActions: () => actions }));
vi.mock('react-hot-toast', () => ({
  default: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));

const input: CreateCredentialRequest = {
  title: 'Google Service Account',
  definitionId: 'google-service-account',
  secret: { value: '{}' },
};

function created(overrides: Partial<Credential> = {}): Credential {
  return {
    id: 'cred-new',
    title: 'Google Service Account',
    validationState: 'unknown',
    validatedAt: null,
    ...overrides,
  } as Credential;
}

const apiError = (message: string) => ({ response: { data: { message } } });

function renderBlock({ onCreated }: { onCreated: (credential: Credential) => void }) {
  render(
    <CredentialInlineCreate
      definitions={[]}
      allowedDefinitionIds={['google-service-account', 'google-oauth']}
      onCreated={onCreated}
    />
  );
}

describe('CredentialInlineCreate', () => {
  const onCreated = vi.fn();

  beforeEach(() => {
    form.props = null;
    actions.create.mockReset();
    onCreated.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it('creates the Credential, reports validation and hands it over', async () => {
    actions.create.mockResolvedValue(created({ validationState: 'verified' }));
    renderBlock({ onCreated });

    await act(() => form.props!.onSubmit(input));

    expect(form.props!.layout).toBe('inline');
    expect(form.props!.defaultSharing).toBe('not-shared');
    expect(form.props!.allowedDefinitionIds).toEqual(['google-service-account', 'google-oauth']);
    expect(form.props!.initialDefinitionId).toBeUndefined();
    expect(actions.create).toHaveBeenCalledWith(input);
    expect(toast.success).toHaveBeenCalledWith('Credential created; the provider accepted it');
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'cred-new' }));
  });

  it('keeps the block and shows the API message when create fails', async () => {
    actions.create.mockRejectedValue(apiError('Invalid key'));
    renderBlock({ onCreated });

    await act(() => form.props!.onSubmit(input));

    expect(toast.error).toHaveBeenCalledWith('Invalid key');
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('says the save failed when the API gives no message', async () => {
    actions.create.mockRejectedValue(new Error('Network Error'));
    renderBlock({ onCreated });

    await act(() => form.props!.onSubmit(input));

    expect(toast.error).toHaveBeenCalledWith('Could not save the Credential');
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('hands over a Credential connected through OAuth', () => {
    renderBlock({ onCreated });

    act(() => {
      form.props!.onOAuthConnected!(created());
    });

    expect(toast.success).toHaveBeenCalledWith('Credential created');
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: 'cred-new' }));
  });
});
