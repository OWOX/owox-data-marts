import type { ConnectorSpecificationResponseApiDto } from '../../../../../shared/api/types';
import { RequiredType } from '../../../../../shared/api';
import {
  ConfigurationSecretField,
  ConfigurationComboboxField,
  ConfigurationBooleanField,
  ConfigurationNumberField,
  ConfigurationArrayField,
  ConfigurationObjectField,
  ConfigurationDateField,
  ConfigurationStringField,
  ConfigurationDynamicOptionsField,
  type DynamicOptionsExtras,
} from './ConfigurationField';
import { OauthRenderFactory } from './Oauth/OauthRenderFactory';
import { hasDynamicOptions } from '../../../../../shared/utils/dynamic-options.utils';

interface ConfigurationStepFieldRenderProps {
  specification: ConnectorSpecificationResponseApiDto;
  configuration: Record<string, unknown>;
  onValueChange: (name: string, value: unknown) => void;
  flags?: { isSecret?: boolean; isEditingExisting?: boolean; isSecretEditing?: boolean };
  connectorName: string;
  dynamicOptionsExtras?: DynamicOptionsExtras;
}

export function configurationFieldRender({
  specification,
  configuration,
  onValueChange,
  flags,
  connectorName,
  dynamicOptionsExtras,
}: ConfigurationStepFieldRenderProps) {
  const { requiredType, options: specOptions } = specification;
  const { isSecret = false, isEditingExisting = false, isSecretEditing = false } = flags ?? {};
  const isOAuthFlow =
    specification.attributes &&
    Array.isArray(specification.attributes) &&
    specification.attributes.includes('OAUTH_FLOW');

  if (isOAuthFlow) {
    return (
      <OauthRenderFactory
        specification={specification}
        configuration={configuration}
        onValueChange={onValueChange}
        connectorName={connectorName}
      />
    );
  }

  if (isSecret) {
    return (
      <ConfigurationSecretField
        specification={specification}
        configuration={configuration}
        onValueChange={onValueChange}
        isEditingExisting={isEditingExisting}
        isSecretEditing={isSecretEditing}
      />
    );
  }

  if (hasDynamicOptions(specification)) {
    return (
      <ConfigurationDynamicOptionsField
        specification={specification}
        configuration={configuration}
        onValueChange={onValueChange}
        state={dynamicOptionsExtras?.lists?.[specification.name]}
        action={dynamicOptionsExtras?.actions?.[specification.name]}
        onLabelChange={label => dynamicOptionsExtras?.onLabelChange?.(specification.name, label)}
        custom={dynamicOptionsExtras?.custom}
        hint={dynamicOptionsExtras?.hints?.[specification.name]}
        warning={dynamicOptionsExtras?.warnings?.[specification.name]}
      />
    );
  }

  if (specOptions && specOptions.length > 0) {
    return (
      <ConfigurationComboboxField
        specification={specification}
        configuration={configuration}
        onValueChange={onValueChange}
        specOptions={specOptions}
      />
    );
  }

  switch (requiredType) {
    case RequiredType.BOOLEAN:
      return (
        <ConfigurationBooleanField
          specification={specification}
          configuration={configuration}
          onValueChange={onValueChange}
        />
      );

    case RequiredType.NUMBER:
      return (
        <ConfigurationNumberField
          specification={specification}
          configuration={configuration}
          onValueChange={onValueChange}
        />
      );

    case RequiredType.ARRAY:
      return (
        <ConfigurationArrayField
          specification={specification}
          configuration={configuration}
          onValueChange={onValueChange}
        />
      );

    case RequiredType.OBJECT:
      return (
        <ConfigurationObjectField
          specification={specification}
          configuration={configuration}
          onValueChange={onValueChange}
        />
      );

    case RequiredType.DATE: {
      return (
        <ConfigurationDateField
          specification={specification}
          configuration={configuration}
          onValueChange={onValueChange}
        />
      );
    }

    case RequiredType.STRING:
    default:
      return (
        <ConfigurationStringField
          specification={specification}
          configuration={configuration}
          onValueChange={onValueChange}
        />
      );
  }
}
