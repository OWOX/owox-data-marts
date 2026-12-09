import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { Credential, CredentialDefinition } from '../../types';
import { ConnectPickedSpreadsheetContext } from '../../connect-picked-spreadsheet';
import { CredentialForm } from './CredentialForm';

const mocks = vi.hoisted(() => ({
  oauthAvailable: true as boolean | undefined,
  byClient: null as null | Record<string, boolean>,
  exchange: vi.fn(),
  authorize: vi.fn(),
  popup: vi.fn(),
  loadConnected: vi.fn(),
}));

// A connector's own OAuth flow, as the connector renderers reach it.
const connectorOAuth = vi.hoisted(() => ({
  exchangeCredentials: vi.fn(),
  checkStatus: vi.fn(),
  getSettings: vi.fn(),
}));
const openPicker = vi.hoisted(() => vi.fn());

vi.mock('../../../connectors/shared/model/hooks/useOAuth', () => ({
  useOAuth: () => connectorOAuth,
}));

vi.mock('../../../connectors/shared/components/FacebookLoginButton', () => ({
  FacebookLoginButton: ({
    children,
    onSuccess,
  }: {
    children?: React.ReactNode;
    onSuccess: (response: { accessToken: string }) => void;
  }) => (
    <button
      type='button'
      onClick={() => {
        onSuccess({ accessToken: 'facebook-token' });
      }}
    >
      {children}
    </button>
  ),
}));

vi.mock('../../../connectors/shared/components/GoogleSheetsLoginButton', () => ({
  GoogleSheetsLoginButton: ({
    children,
    onSuccess,
  }: {
    children?: React.ReactNode;
    onSuccess: (response: { code: string; accessToken: string }) => void;
  }) => (
    <button
      type='button'
      onClick={() => {
        onSuccess({ code: 'google-code', accessToken: 'popup-token' });
      }}
    >
      {children}
    </button>
  ),
}));

vi.mock('../../../google-oauth', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../google-oauth')>()),
  preloadGoogleSheetsPicker: vi.fn(),
  useGoogleSheetsPicker: () => ({ openPicker }),
}));

// The real inputs, plus the onChange of the latest render.
const fieldsInputs = vi.hoisted(() => ({
  onChange: null as null | ((key: string, value: string) => void),
}));

vi.mock('../CredentialFieldsInputs', async importOriginal => {
  const actual = await importOriginal<typeof import('../CredentialFieldsInputs')>();
  return {
    CredentialFieldsInputs: (props: Parameters<typeof actual.CredentialFieldsInputs>[0]) => {
      fieldsInputs.onChange = props.onChange;
      return <actual.CredentialFieldsInputs {...props} />;
    },
  };
});

vi.mock('../../useCredentials', () => ({
  useGoogleOAuthAvailable: (client?: string) =>
    (client && mocks.byClient?.[client]) ?? mocks.oauthAvailable,
  useCredentialActions: () => ({
    authorizeGoogleOAuth: mocks.authorize,
    exchangeGoogleOAuth: mocks.exchange,
    loadConnected: mocks.loadConnected,
  }),
}));

vi.mock('../../../google-oauth/utils/open-google-oauth-popup', () => ({
  openGoogleOAuthPopup: mocks.popup,
  GoogleOAuthPopupClosedError: class extends Error {},
}));

vi.mock('../../../../shared/hooks', () => ({
  useProjectRoute: () => ({ scope: (path: string) => path }),
}));

vi.mock('../../../contexts/components/ContextPicker/ContextPicker', () => ({
  ContextPicker: () => null,
}));

vi.mock('../../../../shared/components/OwnersSection/OwnersSection', () => ({
  OwnersSection: () => null,
}));

const openAiDefinition: CredentialDefinition = {
  id: 'openai',
  source: 'builtin',
  displayName: 'OpenAI',
  description: 'OpenAI API key',
  documentationUrl: 'https://platform.openai.com/docs/quickstart',
  secretLabel: 'API key',
  origins: ['https://api.openai.com'],
  supportsAi: true,
  ai: {
    adapter: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: {
      language: [
        { id: 'gpt-fast', name: 'GPT Fast' },
        { id: 'gpt-reasoning', name: 'GPT Reasoning' },
      ],
      embedding: [{ id: 'embedding-small', name: 'Embedding Small' }],
    },
    recommended: {
      fast: 'gpt-fast',
      reasoning: 'gpt-reasoning',
      embedding: 'embedding-small',
    },
  },
  compatibilityLine: null,
  connectors: [],
};

const decisionDefinition: CredentialDefinition = {
  ...openAiDefinition,
  ai: {
    ...openAiDefinition.ai!,
    models: {
      ...openAiDefinition.ai!.models!,
      decision: [{ id: 'gpt-decision', name: 'GPT Decision' }],
    },
    recommended: { ...openAiDefinition.ai!.recommended, decision: 'gpt-decision' },
  },
};

const githubDefinition: CredentialDefinition = {
  id: 'github',
  source: 'builtin',
  displayName: 'GitHub',
  description: 'GitHub token',
  documentationUrl: 'https://docs.github.com/authentication',
  secretLabel: 'Personal access token',
  origins: ['https://api.github.com'],
  supportsAi: false,
  ai: null,
  compatibilityLine: null,
  connectors: [],
};

const googleDefinition: CredentialDefinition = {
  id: 'google-service-account',
  source: 'builtin',
  displayName: 'BigQuery Service Account',
  description: 'Google Cloud service account JSON key',
  category: 'google',
  documentationUrl: 'https://docs.cloud.google.com/iam/docs/keys-create-delete',
  secretLabel: 'Service account key (JSON)',
  origins: ['https://*.googleapis.com'],
  supportsAi: false,
  ai: null,
  compatibilityLine: null,
  connectors: [],
  auth: { type: 'google-service-account' },
};

const githubCredential: Credential = {
  id: 'credential-1',
  projectId: 'project-1',
  title: 'GitHub production',
  definition: githubDefinition,
  secretConfigured: true,
  definitionConsentRequired: false,
  enabled: true,
  availableForUse: true,
  availableForMaintenance: true,
  validationState: 'unknown',
  validationMessage: null,
  validatedAt: null,
  lastUsedAt: null,
  aiModelMappings: null,
  aiModelMappingModes: null,
  ownerUsers: [{ userId: 'owner-1', fullName: 'Owner', email: 'owner@example.com', avatar: null }],
  contexts: [],
  usedBy: [],
  createdAt: '2026-08-31T10:00:00.000Z',
  modifiedAt: '2026-08-31T10:00:00.000Z',
};

const decisionCredential: Credential = {
  ...githubCredential,
  title: 'OpenAI production',
  definition: decisionDefinition,
  aiModelMappings: {
    fast: 'gpt-fast',
    reasoning: 'gpt-reasoning',
    embedding: 'embedding-small',
    decision: 'gpt-decision',
  },
  aiModelMappingModes: {
    fast: 'recommended',
    reasoning: 'recommended',
    embedding: 'recommended',
    decision: 'recommended',
  },
};

function renderForm(overrides: Partial<React.ComponentProps<typeof CredentialForm>> = {}) {
  return render(
    <MemoryRouter>
      <CredentialForm
        credential={null}
        definitions={[openAiDefinition]}
        isSaving={false}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn()}
        {...overrides}
      />
    </MemoryRouter>
  );
}

describe('CredentialForm', () => {
  it('renders the authentication note inside the Authentication section', () => {
    renderForm({
      initialDefinitionId: 'github',
      definitions: [githubDefinition],
      authenticationNote: <p>Needs Metadata: Read</p>,
    });

    const section = screen.getByText('Authentication').closest('[data-slot="form-section"]');
    const note = screen.getByText('Needs Metadata: Read');
    expect(section).toContainElement(note);
    const secretField = screen.getByLabelText(/Personal access token/);
    expect(
      secretField.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('updates an automatic name with the provider and preserves a name entered by the user', async () => {
    renderForm({ definitions: [openAiDefinition, githubDefinition] });
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(name).toHaveValue('OpenAI');
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Provider' }), { button: 0 });
    fireEvent.click(await screen.findByRole('option', { name: 'GitHub' }));
    expect(name).toHaveValue('GitHub');
    fireEvent.change(name, { target: { value: 'Production account' } });
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Provider' }), { button: 0 });
    fireEvent.click(await screen.findByRole('option', { name: 'OpenAI' }));
    expect(name).toHaveValue('Production account');
  });

  it('preserves a suggested name when the provider changes', async () => {
    renderForm({
      definitions: [openAiDefinition, githubDefinition],
      initialTitle: 'Marketing access',
    });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Marketing access');
    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Provider' }), { button: 0 });
    fireEvent.click(await screen.findByRole('option', { name: 'GitHub' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Marketing access');
  });

  it('keeps the current name of an existing Credential', () => {
    renderForm({
      credential: githubCredential,
      definitions: [githubDefinition],
      initialTitle: 'New suggestion',
    });
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('GitHub production');
  });

  it('uses standard sections and hides non-editable recommended model IDs', () => {
    renderForm();

    expect(screen.getByText('General')).toBeInTheDocument();
    expect(screen.getByText('Authentication')).toBeInTheDocument();
    expect(screen.getByText('AI models')).toBeInTheDocument();
    expect(screen.getByText('Sharing')).toBeInTheDocument();
    expect(screen.queryByLabelText('Model ID')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How to get this key' })).toHaveAttribute(
      'href',
      'https://platform.openai.com/docs/quickstart'
    );
  });

  it('shows a model ID field only after Override model ID is selected', async () => {
    renderForm();

    fireEvent.pointerDown(screen.getByTestId('credentialAiMode-fast'), {
      button: 0,
      ctrlKey: false,
      pointerType: 'mouse',
    });
    fireEvent.click(
      await within(document.body).findByRole('option', { name: 'Override model ID' })
    );

    expect(await screen.findByLabelText('Model ID')).toBeInTheDocument();
  });

  describe('decision model', () => {
    async function openMode(key: string) {
      fireEvent.pointerDown(screen.getByTestId(`credentialAiMode-${key}`), {
        button: 0,
        ctrlKey: false,
        pointerType: 'mouse',
      });
      await within(document.body).findAllByRole('option');
    }

    it('shows a Decision model row with the recommended model for a definition with a decision catalog', () => {
      renderForm({ definitions: [decisionDefinition] });

      expect(screen.getByText('Decision model')).toBeInTheDocument();
      expect(screen.getByTestId('credentialAiMode-decision')).toHaveTextContent(
        'Use recommended model'
      );
    });

    it('has no Decision row for a definition without a decision catalog', () => {
      renderForm();

      expect(screen.queryByText('Decision model')).not.toBeInTheDocument();
      expect(screen.queryByTestId('credentialAiMode-decision')).not.toBeInTheDocument();
    });

    it('offers Not configured for the decision and embedding rows only', async () => {
      renderForm({ definitions: [decisionDefinition] });

      for (const key of ['decision', 'embedding']) {
        await openMode(key);
        expect(within(document.body).getByRole('option', { name: 'Not configured' })).toBeVisible();
        fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      }
      await openMode('fast');
      expect(
        within(document.body).queryByRole('option', { name: 'Not configured' })
      ).not.toBeInTheDocument();
    });

    it('sends null for decision when the maintainer sets it to Not configured', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({
        credential: decisionCredential,
        definitions: [decisionDefinition],
        onSubmit,
      });

      await openMode('decision');
      fireEvent.click(within(document.body).getByRole('option', { name: 'Not configured' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalled();
      });
      const input = onSubmit.mock.calls[0][0];
      expect(input.aiModelMappingModes.decision).toBeNull();
      expect(input.aiModelMappings).not.toHaveProperty('decision');
      expect(input.aiModelMappings.fast).toBe('gpt-fast');
    });

    it('sends null for embedding when the maintainer sets a stored embedding to Not configured', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({
        credential: decisionCredential,
        definitions: [decisionDefinition],
        onSubmit,
      });

      await openMode('embedding');
      fireEvent.click(within(document.body).getByRole('option', { name: 'Not configured' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalled();
      });
      const input = onSubmit.mock.calls[0][0];
      expect(input.aiModelMappingModes.embedding).toBeNull();
      expect(input.aiModelMappings).not.toHaveProperty('embedding');
      expect(input.aiModelMappings.decision).toBe('gpt-decision');
    });

    it('keeps decision when the maintainer edits only the title', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({
        credential: decisionCredential,
        definitions: [decisionDefinition],
        onSubmit,
      });

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Renamed' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({ title: 'Renamed' });
      });
    });

    it('shows Not configured for a Credential without a stored decision', () => {
      renderForm({
        credential: {
          ...decisionCredential,
          aiModelMappings: { fast: 'gpt-fast' },
          aiModelMappingModes: { fast: 'recommended' },
        },
        definitions: [decisionDefinition],
      });

      expect(screen.getByTestId('credentialAiMode-decision')).toHaveTextContent('Not configured');
    });
  });

  it('loads a GitHub definition inline and selects it', async () => {
    const onRequestAddGithubDefinition = vi.fn().mockResolvedValue(githubDefinition);
    renderForm({ onRequestAddGithubDefinition });

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Provider' }), { button: 0 });
    fireEvent.click(
      await within(document.body).findByRole('option', {
        name: 'GitHub definition',
      })
    );

    expect(screen.getByLabelText('GitHub repository')).toBeInTheDocument();
    expect(screen.queryByText('Authentication')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('GitHub repository'), {
      target: { value: ' @owner/repository ' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load definition' }));

    await waitFor(() => {
      expect(onRequestAddGithubDefinition).toHaveBeenCalledWith('@owner/repository');
    });
    expect(await screen.findByText('Personal access token')).toBeInTheDocument();
    expect(screen.queryByLabelText('GitHub repository')).not.toBeInTheDocument();
    expect(screen.queryByText('AI models')).not.toBeInTheDocument();
  });

  it('validates the GitHub repository inline before loading the definition', async () => {
    const onRequestAddGithubDefinition = vi.fn().mockResolvedValue(githubDefinition);
    renderForm({ onRequestAddGithubDefinition });

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Provider' }), { button: 0 });
    fireEvent.click(
      await within(document.body).findByRole('option', { name: 'GitHub definition' })
    );
    fireEvent.change(screen.getByLabelText('GitHub repository'), {
      target: { value: 'owner/repository' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load definition' }));

    expect(await screen.findByText('Enter a repository as @owner/repository')).toBeInTheDocument();
    expect(onRequestAddGithubDefinition).not.toHaveBeenCalled();
  });

  it('shows a GitHub definition load failure inline', async () => {
    const onRequestAddGithubDefinition = vi.fn().mockRejectedValue({
      response: { data: { message: 'Definition release was not found' } },
    });
    renderForm({ onRequestAddGithubDefinition });

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Provider' }), { button: 0 });
    fireEvent.click(
      await within(document.body).findByRole('option', { name: 'GitHub definition' })
    );
    fireEvent.change(screen.getByLabelText('GitHub repository'), {
      target: { value: '@owner/missing' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load definition' }));

    expect(await screen.findByText('Definition release was not found')).toBeInTheDocument();
    expect(screen.getByLabelText('GitHub repository')).toBeInTheDocument();
  });

  it('offers the GitHub App installation link for an inaccessible private definition', async () => {
    const onRequestAddGithubDefinition = vi.fn().mockRejectedValue({
      response: {
        data: {
          code: 'GITHUB_REPO_NOT_ACCESSIBLE',
          message: 'OWOX Data Marts cannot read owner/private-definition.',
          errorDetails: {
            installationUrl: 'https://github.com/apps/owox-data-marts/installations/new',
          },
        },
      },
    });
    renderForm({ onRequestAddGithubDefinition });

    fireEvent.mouseDown(screen.getByRole('combobox', { name: 'Provider' }), { button: 0 });
    fireEvent.click(
      await within(document.body).findByRole('option', { name: 'GitHub definition' })
    );
    fireEvent.change(screen.getByLabelText('GitHub repository'), {
      target: { value: '@owner/private-definition' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Load definition' }));

    expect(
      await screen.findByRole('link', {
        name: 'Give OWOX Data Marts access to this repository',
      })
    ).toHaveAttribute('href', 'https://github.com/apps/owox-data-marts/installations/new');
  });

  it('submits only dirty fields and hides owner-only controls from a maintenance user', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm({
      credential: githubCredential,
      definitions: [githubDefinition],
      canManageAccess: false,
      onSubmit,
    });

    expect(screen.queryByText('Ownership')).not.toBeInTheDocument();
    expect(screen.queryByText('Contexts')).not.toBeInTheDocument();
    expect(screen.queryByText('Sharing')).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Renamed Credential' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ title: 'Renamed Credential' });
    });
  });

  it('takes a Google service account key in a JSON textarea', () => {
    renderForm({ definitions: [googleDefinition] });

    const field = screen.getByPlaceholderText(
      'Paste the service account JSON key or drop the file'
    );
    expect(field.tagName).toBe('TEXTAREA');
    expect(field).toHaveAttribute('spellcheck', 'false');
    expect(screen.getByText('Service account key (JSON)')).toBeInTheDocument();
  });

  it('explains how to get a Google service account key and keeps the docs link', () => {
    renderForm({ definitions: [googleDefinition] });

    expect(screen.getByText('How do I get a Service Account JSON key?')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'How to get this key' })).toHaveAttribute(
      'href',
      'https://docs.cloud.google.com/iam/docs/keys-create-delete'
    );
  });

  it('shows the service account address of a saved key with a copy action', () => {
    renderForm({
      definitions: [googleDefinition],
      credential: {
        ...githubCredential,
        title: 'Docs writer',
        definition: googleDefinition,
        publicMetadata: {
          clientEmail: 'docs-writer@acme-docs.iam.gserviceaccount.com',
          projectId: 'acme-docs',
          privateKeyId: 'key-1',
        },
      },
    });

    expect(screen.getByText('Service account')).toBeInTheDocument();
    expect(screen.getByText('docs-writer@acme-docs.iam.gserviceaccount.com')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy service account email' })).toBeInTheDocument();
    expect(screen.getByText('Share documents with this address as Editor')).toBeInTheDocument();
  });

  describe('Storage providers', () => {
    const snowflakeDefinition: CredentialDefinition = {
      id: 'snowflake-password',
      source: 'builtin',
      displayName: 'Snowflake password',
      description: 'Snowflake user and password',
      documentationUrl: null,
      secretLabel: '',
      category: 'snowflake',
      origins: [],
      supportsAi: false,
      ai: null,
      compatibilityLine: null,
      connectors: [],
      auth: {
        type: 'fields',
        fields: [
          {
            key: 'username',
            label: 'Username',
            input: 'text',
            secret: false,
            required: true,
            identity: true,
          },
          {
            key: 'password',
            label: 'Password',
            input: 'password',
            secret: true,
            required: true,
            identity: false,
          },
        ],
      },
    };
    const googleOAuthDefinition: CredentialDefinition = {
      ...snowflakeDefinition,
      id: 'google-oauth',
      displayName: 'BigQuery Google account',
      category: 'google',
      auth: { type: 'oauth', provider: 'google' },
    };
    const snowflakeCredential: Credential = {
      ...githubCredential,
      definition: snowflakeDefinition,
      publicMetadata: { fields: { username: 'ann' } },
      identity: 'ann',
      setSecretFieldKeys: ['password'],
      usedBy: [
        {
          consumerType: 'storage',
          consumerId: 'storage-1',
          title: 'Warehouse',
          requirementKey: 'storage',
          lastUsedAt: null,
        },
      ],
    };

    it('opens on the OAuth provider and lists it first in its group', async () => {
      renderForm({ definitions: [googleDefinition, googleOAuthDefinition] });

      const input = screen.getByRole('combobox', { name: 'Provider' });
      expect(input).toHaveValue('BigQuery Google account');
      fireEvent.mouseDown(input, { button: 0 });
      const options = await within(document.body).findAllByRole('option');
      expect(options.map(option => option.textContent)).toEqual([
        'BigQuery Google account',
        'BigQuery Service Account',
      ]);
    });

    it('lists only the allowed providers and presets the one that fits', async () => {
      renderForm({
        definitions: [openAiDefinition, githubDefinition, snowflakeDefinition],
        allowedDefinitionIds: ['github', 'snowflake-password'],
        initialDefinitionId: 'snowflake-password',
      });

      const input = screen.getByRole('combobox', { name: 'Provider' });
      expect(input).toHaveValue('Snowflake password');
      fireEvent.mouseDown(input, { button: 0 });
      const options = await within(document.body).findAllByRole('option');
      expect(options.map(option => option.textContent)).toEqual(['Snowflake password', 'GitHub']);
    });

    it('explains the provider choice and the help of each field', () => {
      renderForm({
        definitions: [
          snowflakeDefinition,
          { ...snowflakeDefinition, id: 'snowflake-key-pair', displayName: 'Snowflake key pair' },
        ],
      });

      expect(screen.getByText('Which provider should I choose?')).toBeInTheDocument();
      expect(screen.getByText('How do I find my Snowflake username?')).toBeInTheDocument();
      expect(screen.getByLabelText('Username')).toHaveAttribute('placeholder', 'Enter username');
    });

    it('explains the provider choice when both Google providers are offered', () => {
      renderForm({ definitions: [googleDefinition, googleOAuthDefinition] });

      expect(screen.getByText('Which provider should I choose?')).toBeInTheDocument();
    });

    it('explains only the Google providers the form offers', () => {
      renderForm({
        definitions: [
          googleDefinition,
          googleOAuthDefinition,
          {
            ...googleOAuthDefinition,
            id: 'google-sheets-oauth',
            displayName: 'Sheets Google account',
            auth: { type: 'oauth', provider: 'google', client: 'destination' },
          },
          { ...googleDefinition, id: 'google-chat-webhook', displayName: 'Google Chat webhook' },
        ],
        allowedDefinitionIds: ['google-service-account', 'google-sheets-oauth'],
      });

      fireEvent.click(screen.getByText('Which provider should I choose?'));

      expect(screen.getByText('Google Service Account:')).toBeInTheDocument();
      expect(screen.getByText('Sheets Destination Google account (OAuth):')).toBeInTheDocument();
      expect(screen.queryByText(/BigQuery Google account/)).toBeNull();
      expect(screen.queryByText(/Google Chat webhook:/)).toBeNull();
      expect(screen.queryByText(/BigQuery Data Editor/)).toBeNull();
    });

    it('does not explain the provider choice when the sheet allows one Google provider', () => {
      renderForm({
        definitions: [googleDefinition, googleOAuthDefinition],
        allowedDefinitionIds: ['google-service-account'],
      });

      expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue(
        'BigQuery Service Account'
      );
      expect(screen.queryByText('Which provider should I choose?')).toBeNull();
    });

    it('does not explain the provider choice when Google sign-in is unavailable', () => {
      mocks.oauthAvailable = false;
      try {
        renderForm({ definitions: [googleDefinition, googleOAuthDefinition] });

        expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue(
          'BigQuery Service Account'
        );
        expect(screen.queryByText('Which provider should I choose?')).toBeNull();
      } finally {
        mocks.oauthAvailable = true;
      }
    });

    it('sends fields and no secret when creating a fields Credential', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({ definitions: [snowflakeDefinition], onSubmit });

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Prod' },
      });
      fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ann' } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({
          title: 'Prod',
          definitionId: 'snowflake-password',
          fields: { username: 'ann', password: 'pw' },
          availableForUse: true,
          availableForMaintenance: false,
        });
      });
    });

    it('asks for missing required fields', async () => {
      const onSubmit = vi.fn();
      renderForm({ definitions: [snowflakeDefinition], onSubmit });

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Prod' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByText('Username is required')).toBeInTheDocument();
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('opens the collapsed Authentication section, links and focuses the missing-field error', async () => {
      localStorage.setItem('form-section-credential-authentication', 'false');
      const onSubmit = vi.fn();
      renderForm({ definitions: [snowflakeDefinition], onSubmit });
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Prod' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      const input = await screen.findByLabelText('Username');
      const error = await screen.findByText('Username is required');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input.getAttribute('aria-describedby')).toBe(error.id);
      await waitFor(() => {
        expect(input).toHaveFocus();
      });
      localStorage.removeItem('form-section-credential-authentication');
    });

    it('keeps both values when two inputs change before the form re-renders', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({ definitions: [snowflakeDefinition], onSubmit });
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Prod' },
      });
      // Both changes go through the handler of one render, so neither sees the other's value.
      const onChange = fieldsInputs.onChange!;
      act(() => {
        onChange('username', 'ann');
        onChange('password', 'pw');
      });

      expect(screen.getByLabelText('Username')).toHaveValue('ann');
      expect(screen.getByLabelText('Password')).toHaveValue('pw');
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ fields: { username: 'ann', password: 'pw' } })
        );
      });
    });

    it('links the Provider label and error to the combobox input', async () => {
      renderForm({ definitions: [] });
      const input = screen.getByRole('combobox', { name: 'Provider' });
      expect(document.getElementById(input.id)).toBe(input);
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'x' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      const message = await screen.findByText('Provider is required');
      await waitFor(() => {
        expect(input).toHaveAttribute('aria-invalid', 'true');
      });
      expect(input.getAttribute('aria-describedby')).toContain(message.id);
      expect(screen.getByText('Provider').closest('label')).toHaveAttribute('for', input.id);
    });

    it('starts both sharing switches off for defaultSharing not-shared', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({
        definitions: [snowflakeDefinition],
        defaultSharing: 'not-shared',
        onSubmit,
      });

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Prod' },
      });
      fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ann' } });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'pw' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ availableForUse: false, availableForMaintenance: false })
        );
      });
    });

    it('edits a fields Credential: saved secrets stay empty and untouched fields are omitted', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({
        credential: snowflakeCredential,
        definitions: [snowflakeDefinition],
        canManageAccess: true,
        onSubmit,
      });

      expect(screen.getByLabelText('Username')).toHaveValue('ann');
      expect(screen.getByLabelText('Password')).toHaveValue('');
      expect(screen.getByLabelText('Password')).toHaveAttribute(
        'placeholder',
        'Saved. Enter a new value to replace it.'
      );
      expect(
        screen.queryByText('The new secret applies to 1 Storage that uses this Credential.')
      ).toBeNull();

      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'new' } });
      expect(
        screen.getByText('The new secret applies to 1 Storage that uses this Credential.')
      ).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({ fields: { password: 'new' } });
      });
    });

    it('shows the provider icon of a saved Credential', () => {
      renderForm({
        credential: {
          ...snowflakeCredential,
          definition: { ...snowflakeDefinition, icon: 'snowflake' },
        },
        definitions: [snowflakeDefinition],
      });
      const provider = screen.getByRole('textbox', { name: 'Provider' });

      expect(provider).toBeDisabled();
      expect(provider).toHaveValue('Snowflake password');
      expect(
        provider
          .closest('[data-slot="input-group"]')
          ?.querySelector('[data-align="inline-start"] svg')
      ).toHaveAttribute('width', '16');
    });

    it('warns that the change applies to the Storages when an identity field changes', () => {
      renderForm({
        credential: snowflakeCredential,
        definitions: [snowflakeDefinition],
        canManageAccess: true,
      });
      const warning = 'The new secret applies to 1 Storage that uses this Credential.';
      expect(screen.queryByText(warning)).toBeNull();
      fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'bob' } });
      expect(screen.getByText(warning)).toBeInTheDocument();
    });

    it('blocks reconnecting while an OAuth Credential has unsaved edits', () => {
      renderForm({
        credential: {
          ...snowflakeCredential,
          definition: googleOAuthDefinition,
          publicMetadata: { account: { email: 'ann@x.io', name: null, picture: null }, scopes: [] },
        },
        definitions: [googleOAuthDefinition],
      });
      expect(screen.getByRole('button', { name: 'Authenticated as ann@x.io' })).toBeEnabled();
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Renamed' },
      });
      expect(screen.getByRole('button', { name: 'Authenticated as ann@x.io' })).toBeDisabled();
    });

    it('asks for a required field cleared on a saved Credential instead of dropping it', async () => {
      const onSubmit = vi.fn();
      renderForm({
        credential: snowflakeCredential,
        definitions: [snowflakeDefinition],
        canManageAccess: true,
        onSubmit,
      });

      fireEvent.change(screen.getByLabelText('Username'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByText('Username is required')).toBeInTheDocument();
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('shows Connect with Google instead of Save for a new Google account Credential', async () => {
      const onSubmit = vi.fn();
      const onOAuthConnected = vi.fn();
      const connected = { id: 'credential-2' } as Credential;
      mocks.authorize.mockResolvedValue({
        authorizationUrl: 'https://accounts.google.com/auth?state=s',
      });
      mocks.popup.mockResolvedValue({ code: 'c', state: 's' });
      mocks.exchange.mockResolvedValue(connected);
      renderForm({
        definitions: [googleOAuthDefinition],
        defaultSharing: 'not-shared',
        onSubmit,
        onOAuthConnected,
      });

      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Team' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Connect with Google' }));

      await waitFor(() => {
        expect(onOAuthConnected).toHaveBeenCalledWith(connected);
      });
      expect(mocks.exchange).toHaveBeenCalledWith({
        code: 'c',
        state: 's',
        title: 'Team',
        availableForUse: false,
        availableForMaintenance: false,
      });
      expect(onSubmit).not.toHaveBeenCalled();
    });

    it('offers each Google account only when its own OAuth client is configured', async () => {
      mocks.byClient = { storage: false, destination: true };
      try {
        renderForm({
          definitions: [
            googleDefinition,
            googleOAuthDefinition,
            {
              ...googleOAuthDefinition,
              id: 'google-sheets-oauth',
              displayName: 'Sheets Google account',
              auth: { type: 'oauth', provider: 'google', client: 'destination' },
            },
          ],
          initialDefinitionId: 'google-sheets-oauth',
        });

        const input = screen.getByRole('combobox', { name: 'Provider' });
        expect(input).toHaveValue('Sheets Google account');
        fireEvent.mouseDown(input, { button: 0 });
        const options = await within(document.body).findAllByRole('option');
        expect(options.map(option => option.textContent)).toEqual([
          'Sheets Google account',
          'BigQuery Service Account',
        ]);
      } finally {
        mocks.byClient = null;
      }
    });

    it('does not offer Google account when Google sign-in is unavailable', async () => {
      mocks.oauthAvailable = false;
      try {
        renderForm({
          definitions: [googleDefinition, googleOAuthDefinition],
          allowedDefinitionIds: ['google-service-account', 'google-oauth'],
          initialDefinitionId: 'google-oauth',
        });

        const input = screen.getByRole('combobox', { name: 'Provider' });
        expect(input).toHaveValue('BigQuery Service Account');
        fireEvent.mouseDown(input, { button: 0 });
        const options = await within(document.body).findAllByRole('option');
        expect(options.map(option => option.textContent)).toEqual(['BigQuery Service Account']);
      } finally {
        mocks.oauthAvailable = true;
      }
    });

    it('presets Google account once the availability settings arrive', () => {
      mocks.oauthAvailable = undefined;
      const props = {
        credential: null,
        definitions: [googleDefinition, googleOAuthDefinition],
        initialDefinitionId: 'google-oauth',
        isSaving: false,
        onSubmit: vi.fn(),
        onCancel: vi.fn(),
      };
      const ui = () => (
        <MemoryRouter>
          <CredentialForm {...props} />
        </MemoryRouter>
      );
      const { rerender } = render(ui());
      expect(screen.queryByRole('combobox', { name: 'Provider' })).toBeNull();

      mocks.oauthAvailable = true;
      rerender(ui());
      expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue(
        'BigQuery Google account'
      );
      mocks.oauthAvailable = true;
    });

    it('presets the remaining provider once settings say OAuth is unavailable', () => {
      mocks.oauthAvailable = undefined;
      const props = {
        credential: null,
        definitions: [googleDefinition, googleOAuthDefinition],
        allowedDefinitionIds: ['google-service-account', 'google-oauth'],
        initialDefinitionId: 'google-oauth',
        isSaving: false,
        onSubmit: vi.fn(),
        onCancel: vi.fn(),
      };
      const ui = () => (
        <MemoryRouter>
          <CredentialForm {...props} />
        </MemoryRouter>
      );
      const { rerender } = render(ui());
      expect(screen.queryByRole('combobox', { name: 'Provider' })).toBeNull();

      mocks.oauthAvailable = false;
      rerender(ui());
      expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveValue(
        'BigQuery Service Account'
      );
      mocks.oauthAvailable = true;
    });

    it('treats a whitespace-only saved optional secret as untouched', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const def: CredentialDefinition = {
        ...snowflakeDefinition,
        auth: {
          type: 'fields',
          fields: [
            {
              key: 'username',
              label: 'Username',
              input: 'text',
              secret: false,
              required: true,
              identity: true,
            },
            {
              key: 'passphrase',
              label: 'Passphrase',
              input: 'password',
              secret: true,
              required: false,
              identity: false,
            },
          ],
        },
      };
      renderForm({
        credential: { ...snowflakeCredential, definition: def },
        definitions: [def],
        onSubmit,
      });
      fireEvent.change(screen.getByLabelText('Passphrase'), { target: { value: '   ' } });
      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Renamed' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({ title: 'Renamed' });
      });
    });

    it('removes a saved optional secret with null and gives required secrets no Remove', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const awsDefinition: CredentialDefinition = {
        ...snowflakeDefinition,
        id: 'aws-access-key',
        displayName: 'AWS access key',
        auth: {
          type: 'fields',
          fields: [
            {
              key: 'accessKeyId',
              label: 'Access key ID',
              input: 'text',
              secret: false,
              required: true,
              identity: true,
            },
            {
              key: 'secretAccessKey',
              label: 'Secret access key',
              input: 'password',
              secret: true,
              required: true,
              identity: false,
            },
            {
              key: 'sessionToken',
              label: 'Session token',
              input: 'password',
              secret: true,
              required: false,
              identity: false,
            },
          ],
        },
      };
      renderForm({
        credential: {
          ...snowflakeCredential,
          definition: awsDefinition,
          publicMetadata: { fields: { accessKeyId: 'AKIA' } },
          setSecretFieldKeys: ['secretAccessKey', 'sessionToken'],
        },
        definitions: [awsDefinition],
        canManageAccess: true,
        onSubmit,
      });

      expect(screen.getAllByRole('button', { name: /^Remove/ })).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Remove Session token' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({ fields: { sessionToken: null } });
      });
    });

    it('has no Used by section for a Credential nothing uses', () => {
      renderForm({
        credential: { ...snowflakeCredential, usedBy: [] },
        definitions: [snowflakeDefinition],
        canManageAccess: true,
      });

      expect(screen.getByText('Details')).toBeInTheDocument();
      expect(screen.queryByText('Used by')).toBeNull();
    });

    it('lists the consumers in a Used by section between Sharing and Details', () => {
      renderForm({
        credential: snowflakeCredential,
        definitions: [snowflakeDefinition],
        canManageAccess: true,
      });
      const titles = ['Sharing', 'Used by', 'Details'].map(title => screen.getByText(title));
      expect(titles[0].compareDocumentPosition(titles[1])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(titles[1].compareDocumentPosition(titles[2])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

      fireEvent.click(titles[1]);
      expect(screen.getByRole('link', { name: 'Warehouse' })).toHaveAttribute(
        'href',
        '/data-storages?id=storage-1'
      );
    });
  });

  describe('Source providers', () => {
    const sourceField = (key: string, label: string, secret: boolean) => ({
      key,
      label,
      input: secret ? ('password' as const) : ('text' as const),
      secret,
      required: true,
      identity: false,
    });
    const sourceDefinition = (
      id: string,
      displayName: string,
      fields: ReturnType<typeof sourceField>[]
    ): CredentialDefinition => ({
      id,
      source: 'builtin',
      displayName,
      description: '',
      documentationUrl: null,
      secretLabel: '',
      category: 'ads',
      connectors: [id.split(':')[1]],
      origins: [],
      supportsAi: false,
      ai: null,
      compatibilityLine: null,
      auth: { type: 'fields', fields },
    });
    const facebookDefinition = sourceDefinition('source:FacebookMarketing:oauth2', 'Facebook Ads', [
      sourceField('AccessToken', 'Access Token', true),
    ]);
    const sheetsSourceDefinition: CredentialDefinition = {
      ...sourceDefinition('source:GoogleSheets:oauth2', 'Sheets Source Google account', [
        sourceField('RefreshToken', 'Refresh Token', true),
        sourceField('ClientId', 'Client ID', false),
        sourceField('ClientSecret', 'Client Secret', true),
      ]),
      category: 'google',
    };
    const customDefinition: CredentialDefinition = {
      ...sourceDefinition('custom-connector', 'Custom connector', []),
      category: 'custom-connectors',
      connectors: [],
      auth: { type: 'custom-connector' },
    };

    it('the Sheets destination shows as Sheets Destination Google account', () => {
      renderForm({
        definitions: [
          googleDefinition,
          {
            ...googleDefinition,
            id: 'google-sheets-oauth',
            displayName: 'Sheets Destination Google account',
            auth: { type: 'oauth', provider: 'google', client: 'destination' },
          },
        ],
      });

      fireEvent.click(screen.getByText('Which provider should I choose?'));

      expect(screen.getByText('Sheets Destination Google account (OAuth):')).toBeInTheDocument();
    });

    it('uses a provider name for manual entry and account details for OAuth without replacing a user edit', async () => {
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: true, vars: { AppId: 'app' } });
      renderForm({ definitions: [facebookDefinition] });
      await screen.findByRole('button', { name: 'Continue with Facebook' });
      const name = screen.getByRole('textbox', { name: 'Name' });
      expect(name).toHaveValue('');
      fireEvent.click(screen.getByRole('button', { name: 'Manually' }));
      expect(name).toHaveValue('Facebook Ads');
      fireEvent.click(screen.getByRole('button', { name: 'Back to OAuth' }));
      await screen.findByRole('button', { name: 'Continue with Facebook' });
      expect(name).toHaveValue('');
      fireEvent.click(screen.getByRole('button', { name: 'Manually' }));
      fireEvent.change(name, { target: { value: 'Ads team' } });
      fireEvent.click(screen.getByRole('button', { name: 'Back to OAuth' }));
      await screen.findByRole('button', { name: 'Continue with Facebook' });
      expect(name).toHaveValue('Ads team');
    });

    it('a Source definition with connect shows Connect when the connector OAuth is available and the fields otherwise', async () => {
      const connected = { ...githubCredential, id: 'cred-fb', definition: facebookDefinition };
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: true, vars: { AppId: 'app' } });
      connectorOAuth.exchangeCredentials.mockResolvedValue({
        success: true,
        credentialId: 'cred-fb',
      });
      mocks.loadConnected.mockResolvedValue(connected);
      const onSubmit = vi.fn();
      const onOAuthConnected = vi.fn();
      const { unmount } = renderForm({
        definitions: [facebookDefinition],
        onSubmit,
        onOAuthConnected,
      });

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Ads team' },
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Continue with Facebook' }));

      await waitFor(() => {
        expect(onOAuthConnected).toHaveBeenCalledWith(connected);
      });
      expect(connectorOAuth.getSettings).toHaveBeenCalledWith(
        'FacebookMarketing',
        'AuthType.oauth2'
      );
      expect(connectorOAuth.exchangeCredentials).toHaveBeenCalledWith(
        'FacebookMarketing',
        { accessToken: 'facebook-token' },
        'AuthType.oauth2',
        { title: 'Ads team', availableForUse: true, availableForMaintenance: false }
      );
      expect(mocks.loadConnected).toHaveBeenCalledWith('cred-fb');
      expect(screen.queryByLabelText('Access Token')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
      expect(onSubmit).not.toHaveBeenCalled();
      unmount();

      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: false, vars: {} });
      renderForm({ definitions: [facebookDefinition] });

      expect(await screen.findByLabelText('Access Token')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Continue with Facebook' })).toBeNull();
      expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    });

    it('a retry after a failed finish reconnects the saved Credential instead of creating another', async () => {
      const connected = { ...githubCredential, id: 'cred-fb', definition: facebookDefinition };
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: true, vars: { AppId: 'app' } });
      connectorOAuth.checkStatus.mockResolvedValue({ valid: false });
      connectorOAuth.exchangeCredentials.mockClear().mockResolvedValue({
        success: true,
        credentialId: 'cred-fb',
      });
      mocks.loadConnected
        .mockReset()
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValue(connected);
      const onOAuthConnected = vi.fn();
      renderForm({ definitions: [facebookDefinition], onOAuthConnected });

      fireEvent.click(await screen.findByRole('button', { name: 'Continue with Facebook' }));
      await waitFor(() => {
        expect(mocks.loadConnected).toHaveBeenCalledTimes(1);
      });
      expect(onOAuthConnected).not.toHaveBeenCalled();

      fireEvent.click(await screen.findByRole('button', { name: 'Continue with Facebook' }));

      await waitFor(() => {
        expect(onOAuthConnected).toHaveBeenCalledWith(connected);
      });
      expect(connectorOAuth.exchangeCredentials).toHaveBeenCalledTimes(2);
      expect(connectorOAuth.exchangeCredentials).toHaveBeenLastCalledWith(
        'FacebookMarketing',
        { accessToken: 'facebook-token' },
        'AuthType.oauth2',
        { id: 'cred-fb' }
      );
    });

    it('shows Connect in a card titled with the provider, Manually inside it', async () => {
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: true, vars: { AppId: 'app' } });
      renderForm({ definitions: [facebookDefinition] });

      const connect = await screen.findByRole('button', { name: 'Continue with Facebook' });
      const card = connect.closest<HTMLElement>('[data-slot="form-item"]');
      expect(card).not.toBeNull();
      expect(within(card!).getByText('Connect with Facebook Ads')).toBeInTheDocument();
      expect(within(card!).getByRole('button', { name: 'Manually' })).toBeInTheDocument();
    });

    it('Manually swaps Connect for the fields until Back to OAuth', async () => {
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: true, vars: { AppId: 'app' } });
      renderForm({ definitions: [facebookDefinition] });

      await screen.findByRole('button', { name: 'Continue with Facebook' });
      fireEvent.click(screen.getByRole('button', { name: 'Manually' }));

      expect(screen.getByLabelText('Access Token')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Continue with Facebook' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Back to OAuth' }));

      expect(await screen.findByRole('button', { name: 'Continue with Facebook' })).toBeVisible();
      expect(screen.queryByLabelText('Access Token')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    });

    it('a Sheets Source Google account Credential has Add spreadsheet, which signs in to the same account and opens the Picker', async () => {
      connectorOAuth.getSettings.mockResolvedValue({
        isEnabled: true,
        vars: {
          ClientId: 'sheets-client',
          RedirectUri: 'https://app.example.com/oauth/callback',
          PickerApiKey: 'picker-key',
          ProjectNumber: '42',
        },
      });
      connectorOAuth.checkStatus.mockResolvedValue({
        valid: true,
        user: { id: 'user-1', name: 'Owner', email: 'owner@example.com' },
      });
      openPicker.mockResolvedValue(undefined);
      renderForm({
        credential: {
          ...githubCredential,
          id: 'cred-sheets',
          definition: sheetsSourceDefinition,
          publicMetadata: { fields: { ClientId: 'sheets-client' } },
        },
        definitions: [sheetsSourceDefinition],
      });

      fireEvent.click(await screen.findByRole('button', { name: 'Add spreadsheet' }));

      await waitFor(() => {
        expect(openPicker).toHaveBeenCalledWith(
          expect.objectContaining({
            clientId: 'sheets-client',
            hintEmail: 'owner@example.com',
            apiKey: 'picker-key',
            appId: '42',
            accessToken: undefined,
          })
        );
      });
      expect(connectorOAuth.checkStatus).toHaveBeenCalledWith('GoogleSheets', 'cred-sheets');

      connectorOAuth.exchangeCredentials.mockResolvedValue({
        success: true,
        credentialId: 'cred-sheets',
      });
      fireEvent.click(screen.getByRole('button', { name: 'Connected as Owner' }));

      await waitFor(() => {
        expect(connectorOAuth.exchangeCredentials).toHaveBeenCalledWith(
          'GoogleSheets',
          { code: 'google-code' },
          'AuthType.oauth2',
          { id: 'cred-sheets' }
        );
      });
    });

    it('connecting a Sheets Source Google account opens the Picker after sign-in', async () => {
      const connected = { ...githubCredential, id: 'cred-new', definition: sheetsSourceDefinition };
      connectorOAuth.getSettings.mockResolvedValue({
        isEnabled: true,
        vars: {
          ClientId: 'sheets-client',
          RedirectUri: 'https://app.example.com/oauth/callback',
          PickerApiKey: 'picker-key',
          ProjectNumber: '42',
        },
      });
      connectorOAuth.exchangeCredentials.mockResolvedValue({
        success: true,
        credentialId: 'cred-new',
        user: { id: 'user-2', name: 'New', email: 'new@example.com' },
      });
      mocks.loadConnected.mockResolvedValue(connected);
      let closePicker = () => {};
      openPicker.mockImplementation(
        () =>
          new Promise<void>(resolve => {
            closePicker = resolve;
          })
      );
      const onOAuthConnected = vi.fn();
      renderForm({ definitions: [sheetsSourceDefinition], onOAuthConnected });

      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));

      await waitFor(() => {
        expect(openPicker).toHaveBeenCalledWith(
          expect.objectContaining({
            accessToken: 'popup-token',
            hintEmail: 'new@example.com',
            apiKey: 'picker-key',
            appId: '42',
          })
        );
      });
      // The Picker token stays in the page; the backend gets only the code.
      expect(connectorOAuth.exchangeCredentials.mock.lastCall?.[1]).toEqual({
        code: 'google-code',
      });
      expect(onOAuthConnected).not.toHaveBeenCalled();

      // Closed without picking: the Credential is saved all the same.
      act(() => {
        closePicker();
      });

      await waitFor(() => {
        expect(onOAuthConnected).toHaveBeenCalledWith(connected);
      });
    });

    it('a Sheets Connect from a Data Mart hands over its spreadsheet before the Credential is selected', async () => {
      const spreadsheetUrl = 'https://docs.google.com/spreadsheets/d/picked/edit';
      const connected = { ...githubCredential, id: 'cred-new', definition: sheetsSourceDefinition };
      connectorOAuth.getSettings.mockResolvedValue({
        isEnabled: true,
        vars: {
          ClientId: 'sheets-client',
          RedirectUri: 'https://app.example.com/oauth/callback',
          PickerApiKey: 'picker-key',
          ProjectNumber: '42',
        },
      });
      connectorOAuth.exchangeCredentials.mockResolvedValue({
        success: true,
        credentialId: 'cred-new',
        user: { id: 'user-2', name: 'New', email: 'new@example.com' },
      });
      mocks.loadConnected.mockReset().mockResolvedValue(connected);
      openPicker.mockImplementation(
        async (options: {
          onPicked: (picked: { id: string; name: string; url: string }) => void;
        }) => {
          options.onPicked({ id: 'picked', name: 'Goals', url: spreadsheetUrl });
        }
      );
      const pick = vi.fn();
      const onOAuthConnected = vi.fn();
      render(
        <MemoryRouter>
          <ConnectPickedSpreadsheetContext.Provider value={pick}>
            <CredentialForm
              credential={null}
              definitions={[sheetsSourceDefinition]}
              isSaving={false}
              onSubmit={vi.fn()}
              onCancel={vi.fn()}
              onOAuthConnected={onOAuthConnected}
            />
          </ConnectPickedSpreadsheetContext.Provider>
        </MemoryRouter>
      );

      fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }));

      await waitFor(() => {
        expect(onOAuthConnected).toHaveBeenCalledWith(connected);
      });
      expect(pick).toHaveBeenCalledWith('cred-new', spreadsheetUrl);
      expect(pick.mock.invocationCallOrder[0]).toBeLessThan(
        onOAuthConnected.mock.invocationCallOrder[0]
      );
    });

    it('the provider help is not shown for Sheets Source Google account', () => {
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: false, vars: {} });
      const { unmount } = renderForm({
        definitions: [googleDefinition, sheetsSourceDefinition],
        initialDefinitionId: 'source:GoogleSheets:oauth2',
      });

      expect(screen.queryByText('Which provider should I choose?')).toBeNull();
      unmount();

      renderForm({
        definitions: [googleDefinition, sheetsSourceDefinition],
        allowedDefinitionIds: ['source:GoogleSheets:oauth2', 'google-service-account'],
        initialDefinitionId: 'google-service-account',
      });

      expect(screen.queryByText('Which provider should I choose?')).toBeNull();
    });

    it('custom connector form shows prefilled hosts and fields read-only and asks only for values', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const prefill = {
        hosts: ['api.example.com', 'auth.example.com'],
        fieldList: [
          { key: 'apiKey', label: 'API key', secret: true },
          { key: 'accountId', label: 'Account ID', secret: false },
        ],
      };
      renderForm({ definitions: [customDefinition], customConnectorPrefill: prefill, onSubmit });

      const hosts = screen.getByLabelText('Hosts');
      expect(hosts).toHaveValue('api.example.com\nauth.example.com');
      expect(hosts).toHaveAttribute('readonly');
      expect(screen.queryByLabelText('Field 1 key')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Add field' })).toBeNull();

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Weather' },
      });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'k-1' } });
      fireEvent.change(screen.getByLabelText('Account ID'), { target: { value: 'acc-9' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({
          title: 'Weather',
          definitionId: 'custom-connector',
          customConnector: { ...prefill, fields: { apiKey: 'k-1', accountId: 'acc-9' } },
          availableForUse: true,
          availableForMaintenance: false,
        });
      });
    });

    it('an optional key field may be left empty', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({
        definitions: [customDefinition],
        customConnectorPrefill: {
          hosts: ['api.example.com'],
          fieldList: [
            { key: 'apiKey', label: 'API key', secret: true, required: true },
            { key: 'region', label: 'Region', secret: false, required: false },
          ],
        },
        onSubmit,
      });

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Weather' },
      });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'k-1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      // The server needs a value for every listed field, so an empty optional one is not listed.
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({
          title: 'Weather',
          definitionId: 'custom-connector',
          customConnector: {
            hosts: ['api.example.com'],
            fieldList: [{ key: 'apiKey', label: 'API key', secret: true }],
            fields: { apiKey: 'k-1' },
          },
          availableForUse: true,
          availableForMaintenance: false,
        });
      });
    });

    it('custom connector form without prefill lets the user enter hosts and field names on create only', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      const { unmount } = renderForm({ definitions: [customDefinition], onSubmit });

      fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
        target: { value: 'Weather' },
      });
      fireEvent.change(screen.getByLabelText('Hosts'), {
        target: { value: ' api.example.com \n\n' },
      });
      fireEvent.change(screen.getByLabelText('Field 1 key'), { target: { value: 'apiKey' } });
      fireEvent.change(screen.getByLabelText('Field 1 label'), { target: { value: 'API key' } });
      fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'k-1' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith({
          title: 'Weather',
          definitionId: 'custom-connector',
          customConnector: {
            hosts: ['api.example.com'],
            fieldList: [{ key: 'apiKey', label: 'API key', secret: true }],
            fields: { apiKey: 'k-1' },
          },
          availableForUse: true,
          availableForMaintenance: false,
        });
      });
      unmount();

      const onEdit = vi.fn().mockResolvedValue(undefined);
      renderForm({
        credential: {
          ...githubCredential,
          definition: customDefinition,
          publicMetadata: {
            hosts: ['api.example.com'],
            fieldList: [{ key: 'apiKey', label: 'API key', secret: true }],
            fields: {},
          },
          setSecretFieldKeys: ['apiKey'],
        },
        definitions: [customDefinition],
        onSubmit: onEdit,
      });

      expect(screen.getByLabelText('Hosts')).toHaveAttribute('readonly');
      expect(screen.queryByLabelText('Field 1 key')).toBeNull();
      const apiKey = screen.getByLabelText('API key');
      expect(apiKey).toHaveValue('');
      expect(apiKey).toHaveAttribute('placeholder', 'Saved. Enter a new value to replace it.');
      fireEvent.change(apiKey, { target: { value: 'k-2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => {
        expect(onEdit).toHaveBeenCalledWith({ fields: { apiKey: 'k-2' } });
      });
    });

    it('shows the logo it is given in the Provider field of a saved custom connector Credential', () => {
      const logo = 'data:image/png;base64,AAAA';
      renderForm({
        credential: {
          ...githubCredential,
          definition: customDefinition,
          publicMetadata: { hosts: ['api.example.com'], fieldList: [], fields: {} },
        },
        definitions: [customDefinition],
        providerLogo: logo,
      });

      const provider = screen.getByRole('textbox', { name: 'Provider' });
      expect(
        provider.closest('[data-slot="input-group"]')?.querySelector(`img[src="${logo}"]`)
      ).not.toBeNull();
    });
  });

  it('renders the promo right under the form actions when creating', async () => {
    renderForm({ promo: <div data-testid='promo' /> });
    const promo = await screen.findByTestId('promo');
    expect(promo.closest('form')).toBe(screen.getByTestId('credentialConfigForm'));
    expect(promo.nextElementSibling).toBeNull();
    expect(
      within(promo.previousElementSibling as HTMLElement).getByRole('button', { name: 'Cancel' })
    ).toBeInTheDocument();
  });

  describe('inline layout', () => {
    const googleOAuthDefinition: CredentialDefinition = {
      ...googleDefinition,
      id: 'google-oauth',
      displayName: 'Google OAuth',
      category: 'google',
      auth: { type: 'oauth', provider: 'google', client: 'storage' },
    };
    const fieldsDefinition: CredentialDefinition = {
      ...googleDefinition,
      id: 'test-fields',
      displayName: 'Test Fields',
      auth: {
        type: 'fields',
        fields: [
          {
            key: 'user',
            label: 'User name',
            input: 'text',
            secret: false,
            required: true,
            identity: false,
          },
        ],
      },
    };

    it('shows provider tabs with OAuth first and no Name, sections or Cancel', () => {
      renderForm({ layout: 'inline', definitions: [googleDefinition, googleOAuthDefinition] });

      expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
        'Google OAuth',
        'BigQuery Service Account',
      ]);
      expect(screen.getByRole('tab', { name: 'Google OAuth' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      expect(screen.queryByLabelText('Name')).toBeNull();
      expect(screen.queryByText('Ownership')).toBeNull();
      expect(screen.queryByText('Sharing')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(document.querySelector('form')).toBeNull();
    });

    it('puts the connector sign-in tab first, before the built-in service account', () => {
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: false, vars: {} });
      const sheetsSourceDefinition: CredentialDefinition = {
        ...fieldsDefinition,
        id: 'source:GoogleSheets:oauth2',
        displayName: 'Sheets Source Google account',
        connectors: ['GoogleSheets'],
      };
      renderForm({ layout: 'inline', definitions: [googleDefinition, sheetsSourceDefinition] });

      expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
        'Sheets Source Google account',
        'BigQuery Service Account',
      ]);
      expect(screen.getByRole('tab', { name: 'Sheets Source Google account' })).toHaveAttribute(
        'aria-selected',
        'true'
      );
    });

    it('puts a connector OAuth2 tab before its service account tab', () => {
      connectorOAuth.getSettings.mockResolvedValue({ isEnabled: false, vars: {} });
      const variant = (name: string, displayName: string): CredentialDefinition => ({
        ...fieldsDefinition,
        id: `source:GoogleAds:${name}`,
        displayName,
        connectors: ['GoogleAds'],
      });
      renderForm({
        layout: 'inline',
        definitions: [
          variant('service_account', 'Google Ads service account'),
          variant('oauth2', 'Google Ads Google account'),
        ],
      });

      expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual([
        'Google Ads Google account',
        'Google Ads service account',
      ]);
    });

    it('shows the Service Account fields without tabs when OAuth is not available', () => {
      mocks.oauthAvailable = false;
      try {
        renderForm({ layout: 'inline', definitions: [googleDefinition, googleOAuthDefinition] });

        expect(screen.queryByRole('tab')).toBeNull();
        expect(
          screen.getByRole('textbox', { name: 'Service account key (JSON)' })
        ).toBeInTheDocument();
      } finally {
        mocks.oauthAvailable = true;
      }
    });

    it('renders its fields without the card of a form item, as the host field is the card', () => {
      renderForm({ layout: 'inline', definitions: [fieldsDefinition] });

      expect(screen.getByLabelText('User name').closest('[data-slot="form-item"]')).not.toHaveClass(
        'bg-white'
      );
    });

    it('creates with the provider name as the title on Add Credential', async () => {
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      renderForm({ layout: 'inline', definitions: [googleDefinition], onSubmit });

      fireEvent.change(screen.getByRole('textbox', { name: 'Service account key (JSON)' }), {
        target: { value: '{"type":"service_account"}' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Add Credential' }));

      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({
            title: 'BigQuery Service Account',
            definitionId: 'google-service-account',
            secret: { value: '{"type":"service_account"}' },
          })
        );
      });
    });

    it('runs its own create on Enter in a single-line input, not the host form', async () => {
      const hostSubmit = vi.fn((event: React.SyntheticEvent) => {
        event.preventDefault();
      });
      const onSubmit = vi.fn().mockResolvedValue(undefined);
      render(
        <MemoryRouter>
          <form onSubmit={hostSubmit}>
            <CredentialForm
              layout='inline'
              credential={null}
              definitions={[fieldsDefinition]}
              isSaving={false}
              onSubmit={onSubmit}
            />
            <button type='submit'>Host save</button>
          </form>
        </MemoryRouter>
      );
      const input = screen.getByLabelText('User name');
      fireEvent.change(input, { target: { value: 'loader' } });

      // happy-dom has no implicit submission, so the proof is the prevented default plus our own create.
      expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
      await waitFor(() => {
        expect(onSubmit).toHaveBeenCalledWith(
          expect.objectContaining({ fields: { user: 'loader' } })
        );
      });
      expect(hostSubmit).not.toHaveBeenCalled();
    });

    it('focuses its own missing field, not an invalid field of the host form', async () => {
      const onSubmit = vi.fn();
      render(
        <MemoryRouter>
          <form>
            <input aria-label='Host title' aria-invalid='true' />
            <CredentialForm
              layout='inline'
              credential={null}
              definitions={[fieldsDefinition]}
              isSaving={false}
              onSubmit={onSubmit}
            />
          </form>
        </MemoryRouter>
      );

      fireEvent.click(screen.getByRole('button', { name: 'Add Credential' }));

      expect(await screen.findByText('User name is required')).toBeInTheDocument();
      await waitFor(() => {
        expect(screen.getByLabelText('User name')).toHaveFocus();
      });
      expect(onSubmit).not.toHaveBeenCalled();
    });
  });
});
