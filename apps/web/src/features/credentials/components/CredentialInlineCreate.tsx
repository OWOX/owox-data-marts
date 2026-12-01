import toast from 'react-hot-toast';
import { wasErrorToastShown } from '../../../app/api';
import { extractApiError } from '../../../app/api/extract-api-error.util';
import { reportSavedValidation } from '../report-saved-validation';
import type {
  CreateCredentialRequest,
  Credential,
  CredentialDefinition,
  CustomConnectorFieldSpec,
} from '../types';
import { useCredentialActions } from '../useCredentials';
import { CredentialForm } from './CredentialConfigSheet/CredentialForm';

export interface CredentialInlineCreateProps {
  definitions: CredentialDefinition[];
  allowedDefinitionIds: readonly string[];
  /** Hosts and field list a new custom connector Credential takes from the manifest. */
  customConnectorPrefill?: { hosts: string[]; fieldList: CustomConnectorFieldSpec[] };
  providerLogo?: string | null;
  onCreated: (credential: Credential) => void;
}

/** Creates a first Credential in the Credential field of a host form, without a Sheet. */
export function CredentialInlineCreate({
  definitions,
  allowedDefinitionIds,
  customConnectorPrefill,
  providerLogo,
  onCreated,
}: CredentialInlineCreateProps) {
  const actions = useCredentialActions();
  const finishCreate = (saved: Credential) => {
    reportSavedValidation(saved, 'Credential created');
    onCreated(saved);
  };

  return (
    <CredentialForm
      layout='inline'
      credential={null}
      definitions={definitions}
      allowedDefinitionIds={allowedDefinitionIds}
      defaultSharing='not-shared'
      customConnectorPrefill={customConnectorPrefill}
      providerLogo={providerLogo}
      isSaving={actions.isSaving}
      onSubmit={async input => {
        try {
          finishCreate(await actions.create(input as CreateCredentialRequest));
        } catch (caught) {
          if (wasErrorToastShown(caught)) return;
          toast.error(extractApiError(caught).message ?? 'Could not save the Credential');
        }
      }}
      onOAuthConnected={finishCreate}
    />
  );
}
