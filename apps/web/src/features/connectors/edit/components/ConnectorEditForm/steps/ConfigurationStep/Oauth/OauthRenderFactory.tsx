import type {
  ConnectorSpecificationOneOfResponseApiDto,
  ConnectorSpecificationResponseApiDto,
} from '../../../../../../shared/api/types';
import { useOAuth } from '../../../../../../shared/model/hooks/useOAuth';
import { FacebookOauthRender } from './impl/FacebookOauthRender';
import { TikTokOauthRender } from './impl/TikTokOauthRender';
import { MicrosoftOauthRender } from './impl/MicrosoftOauthRender';
import { GoogleAdsOauthRender } from './impl/GoogleAdsOauthRender';
import { GoogleSheetsOauthRender } from './impl/GoogleSheetsOauthRender';
import { LinkedInOauthRender } from './impl/LinkedInOauthRender';
import { RedditOauthRender } from './impl/RedditOauthRender';
import { useState, useEffect, useMemo, useRef, useContext } from 'react';
import type {
  OAuthCallbackResponseDto,
  OAuthStatusResponseDto,
  OAuthSettingsResponseDto,
} from '../../../../../../shared/api/types/response/oauth.response.dto';
import type { OAuthExchangeCredentialTarget } from '../../../../../../shared/api/types/request';
import { Button } from '@owox/ui/components/button';
import { NestedConfigurationField } from '../NestedConfigurationField';
import { SECRET_MASK } from '../../../../../../../../shared/constants/secrets';
import { CredentialSetupRecoveryContext } from '../../../../../../../credentials/credential-setup-recovery';

const SOURCE_CREDENTIAL_KEY = '_source_credential_id';

interface OauthRenderFactoryProps {
  specification: ConnectorSpecificationResponseApiDto;
  option?: ConnectorSpecificationOneOfResponseApiDto;
  configuration: Record<string, unknown>;
  onValueChange: (name: string, value: unknown) => void;
  connectorName: string;
  isEditingExisting?: boolean;
  onManagedModeChange?: (isManaged: boolean) => void;
  /** Makes the exchange create, or with an id reconnect, this reusable Credential. */
  credential?: OAuthExchangeCredentialTarget;
  onExchanged?: (exchanged: OAuthCallbackResponseDto) => void;
}

export interface OauthRenderComponentProps {
  specification: ConnectorSpecificationResponseApiDto;
  configuration: Record<string, unknown>;
  onValueChange: (name: string, value: unknown) => void;
  connectorName: string;
  option?: ConnectorSpecificationOneOfResponseApiDto;
  isLoading: boolean;
  status: OAuthStatusResponseDto | null;
  settings: OAuthSettingsResponseDto | null;
  onOAuthSuccess: (
    credentials: Record<string, unknown>,
    /** A step a Credential's connect finishes first, such as picking files. */
    beforeFinish?: (exchanged: OAuthCallbackResponseDto) => Promise<void>
  ) => Promise<OAuthCallbackResponseDto | null>;
  /** Rendered for a Credential, not for a Data Mart configuration. */
  forCredential?: boolean;
}

export function OauthRenderFactory({
  specification,
  option,
  configuration,
  onValueChange,
  connectorName,
  isEditingExisting = false,
  onManagedModeChange,
  credential,
  onExchanged,
}: OauthRenderFactoryProps) {
  const recordOAuthSave = useContext(CredentialSetupRecoveryContext);
  const [isLoading, setIsLoading] = useState(false);
  const [fieldSecretEditing, setFieldSecretEditing] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<OAuthStatusResponseDto | null>(null);
  const [settings, setSettings] = useState<OAuthSettingsResponseDto | null>(null);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const isMounted = () => mounted.current;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const credentialId = useMemo(() => {
    const savedConfig = configuration[specification.name] as Record<string, unknown> | undefined;
    const configValue =
      option?.value && savedConfig
        ? (savedConfig[option.value] as Record<string, unknown>)
        : savedConfig;
    return configValue?.[SOURCE_CREDENTIAL_KEY] as string | undefined;
  }, [configuration, specification.name, option?.value]);

  const fieldPath = useMemo(() => {
    return option ? `${specification.name}.${option.value}` : specification.name;
  }, [specification.name, option]);

  const nestedConfiguration = useMemo(() => {
    const savedConfig = configuration[specification.name] as Record<string, unknown> | undefined;
    if (option?.value && savedConfig) {
      const nestedValue = savedConfig[option.value];
      if (nestedValue && typeof nestedValue === 'object' && !Array.isArray(nestedValue)) {
        return nestedValue as Record<string, unknown>;
      }
      return {};
    }

    if (savedConfig && typeof savedConfig === 'object' && !Array.isArray(savedConfig)) {
      return savedConfig;
    }
    return {};
  }, [configuration, specification.name, option?.value]);

  const detectedMode = useMemo(() => {
    const savedConfig = nestedConfiguration;

    if (SOURCE_CREDENTIAL_KEY in savedConfig) {
      return false;
    }

    if (option?.items) {
      const hasManualFields = Object.keys(option.items).some(
        key => key in savedConfig && savedConfig[key] !== undefined && savedConfig[key] !== ''
      );
      if (hasManualFields) {
        return true;
      }
    }

    return false;
  }, [nestedConfiguration, option]);

  const [isManualMode, setIsManualMode] = useState(detectedMode);

  useEffect(() => {
    const hasOAuthCredential = SOURCE_CREDENTIAL_KEY in nestedConfiguration;

    if (hasOAuthCredential) {
      setIsManualMode(false);
      return;
    }

    const hasManualFields =
      option?.items &&
      Object.keys(option.items).some(
        key =>
          key in nestedConfiguration &&
          nestedConfiguration[key] !== undefined &&
          nestedConfiguration[key] !== ''
      );

    if (hasManualFields) {
      setIsManualMode(true);
    }
  }, [nestedConfiguration, option]);

  const handleNestedValueChange = (itemName: string, value: unknown) => {
    if (!option?.value) return;

    const currentObjectValue = (
      configuration[specification.name] && typeof configuration[specification.name] === 'object'
        ? configuration[specification.name]
        : {}
    ) as Record<string, unknown>;

    onValueChange(specification.name, {
      ...currentObjectValue,
      [option.value]: {
        ...(typeof currentObjectValue[option.value] === 'object' &&
        currentObjectValue[option.value] !== null
          ? (currentObjectValue[option.value] as Record<string, unknown>)
          : {}),
        [itemName]: value,
      },
    });
  };

  // Must go through handleNestedValueChange: the parent's onSecretEditToggle keys
  // off the oneOf container name, so it would overwrite the entire credentials
  // object with a scalar instead of clearing the one field being edited.
  const handleFieldSecretEditToggle = (itemName: string, enable: boolean) => {
    setFieldSecretEditing(prev => ({ ...prev, [itemName]: enable }));
    handleNestedValueChange(itemName, enable ? '' : SECRET_MASK);
  };

  const { checkStatus, getSettings, exchangeCredentials } = useOAuth();

  const handleOAuthSuccess = async (
    credentials: Record<string, unknown>,
    beforeFinish?: (exchanged: OAuthCallbackResponseDto) => Promise<void>
  ) => {
    if (!isMounted()) return null;
    try {
      setIsLoading(true);
      setError(null);
      const exchanged = await exchangeCredentials(
        connectorName,
        credentials,
        fieldPath,
        credential
      );
      if (credential) recordOAuthSave?.(exchanged.credentialId, !isMounted());
      if (!isMounted()) return null;
      const currentConfig = configuration[specification.name] as
        | Record<string, unknown>
        | undefined;

      if (option) {
        onValueChange(specification.name, {
          ...currentConfig,
          [option.value]: {
            [SOURCE_CREDENTIAL_KEY]: exchanged.credentialId,
          },
        });
      } else {
        onValueChange(specification.name, {
          [SOURCE_CREDENTIAL_KEY]: exchanged.credentialId,
        });
      }
      await beforeFinish?.(exchanged);
      if (!isMounted()) {
        if (credential) recordOAuthSave?.(exchanged.credentialId, true);
        return null;
      }
      onExchanged?.(exchanged);
      return exchanged;
    } catch (err) {
      if (!isMounted()) return null;
      const message = err instanceof Error ? err.message : 'Failed to exchange OAuth credentials';
      console.error('Failed to exchange OAuth credentials:', err);
      setError(message);
      return null;
    } finally {
      if (isMounted()) setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!credentialId) {
      setStatus(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;

    const validateCredentials = async () => {
      try {
        setIsLoading(true);
        const fetchedStatus = await checkStatus(connectorName, credentialId);
        if (!cancelled) {
          setStatus(fetchedStatus);
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Failed to validate credentials:', error);
          setStatus({ valid: false });
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };
    void validateCredentials();

    return () => {
      cancelled = true;
    };
  }, [credentialId, connectorName, checkStatus]);

  useEffect(() => {
    const fetchSettings = async () => {
      try {
        const result = await getSettings(connectorName, fieldPath);
        setSettings(result);
      } catch (error) {
        console.error('Failed to fetch settings:', error);
        setSettings(null);
      } finally {
        setSettingsLoaded(true);
      }
    };
    void fetchSettings();
  }, [connectorName, fieldPath, getSettings]);

  const isOAuthEnabled = Boolean(settings?.isEnabled);
  const isSettingsLoading = !settingsLoaded;

  useEffect(() => {
    // While the settings are unknown, assume the managed flow: the manual
    // fields (and any picker-driven fields hidden by managed mode) must not
    // flash before the answer arrives.
    onManagedModeChange?.(!isManualMode && (isSettingsLoading || isOAuthEnabled));
  }, [isManualMode, isOAuthEnabled, isSettingsLoading, onManagedModeChange]);

  useEffect(
    () => () => {
      // The renderer lives only on the OAuth option's tab: once it unmounts
      // (another option was selected) the managed flow no longer applies.
      onManagedModeChange?.(false);
    },
    [onManagedModeChange]
  );

  if (isSettingsLoading && !isManualMode) {
    return (
      <div className='text-muted-foreground mt-2 mb-2 text-sm' role='status'>
        Loading sign-in options...
      </div>
    );
  }

  if ((isManualMode || !isOAuthEnabled) && option?.items) {
    return (
      <div className='space-y-4'>
        {Object.entries(option.items).map(([itemName, itemSpec]) => (
          <NestedConfigurationField
            key={itemName}
            itemName={itemName}
            itemSpec={itemSpec}
            nestedConfiguration={nestedConfiguration}
            isEditingExisting={isEditingExisting}
            isSecretEditing={fieldSecretEditing[itemName] ?? false}
            onSecretEditToggle={handleFieldSecretEditToggle}
            onValueChange={handleNestedValueChange}
            connectorName={connectorName}
          />
        ))}
        {isOAuthEnabled && (
          <Button
            variant='link'
            size='sm'
            type='button'
            onClick={() => {
              onValueChange(specification.name, {
                [option.value]: {},
              });
              setIsManualMode(false);
              setIsLoading(false);
            }}
            className='px-0'
          >
            Back to OAuth
          </Button>
        )}
      </div>
    );
  }

  const oauthComponent = (() => {
    switch (connectorName) {
      case 'FacebookMarketing':
      case 'InstagramInsights':
        return (
          <FacebookOauthRender
            isLoading={isLoading}
            status={status}
            settings={settings}
            onOAuthSuccess={handleOAuthSuccess}
          />
        );
      case 'TikTokAds':
        return (
          <TikTokOauthRender
            isLoading={isLoading}
            status={status}
            settings={settings}
            onOAuthSuccess={handleOAuthSuccess}
          />
        );
      case 'MicrosoftAds':
        return (
          <MicrosoftOauthRender
            isLoading={isLoading}
            status={status}
            settings={settings}
            onOAuthSuccess={handleOAuthSuccess}
          />
        );
      case 'GoogleAds':
        return (
          <GoogleAdsOauthRender
            specification={specification}
            option={option}
            configuration={configuration}
            onValueChange={onValueChange}
            connectorName={connectorName}
            isLoading={isLoading}
            status={status}
            settings={settings}
            onOAuthSuccess={handleOAuthSuccess}
          />
        );
      case 'GoogleSheets':
        return (
          <GoogleSheetsOauthRender
            specification={specification}
            option={option}
            configuration={configuration}
            onValueChange={onValueChange}
            connectorName={connectorName}
            isLoading={isLoading}
            status={status}
            settings={settings}
            onOAuthSuccess={handleOAuthSuccess}
            forCredential={credential !== undefined}
          />
        );
      case 'LinkedInAds':
      case 'LinkedInPages':
        return (
          <LinkedInOauthRender
            isLoading={isLoading}
            status={status}
            settings={settings}
            onOAuthSuccess={handleOAuthSuccess}
          />
        );
      case 'RedditAds':
        return (
          <RedditOauthRender
            isLoading={isLoading}
            status={status}
            settings={settings}
            onOAuthSuccess={handleOAuthSuccess}
          />
        );
      default:
        return null;
    }
  })();

  return (
    <div className='space-y-3'>
      {oauthComponent}
      {error && <div className='text-destructive text-sm'>{error}</div>}
      {option?.items && Object.keys(option.items).length > 0 && (
        <Button
          variant='link'
          size='sm'
          type='button'
          onClick={() => {
            onValueChange(specification.name, {
              [option.value]: {},
            });
            setIsManualMode(true);
          }}
          className='px-0'
        >
          Manually
        </Button>
      )}
    </div>
  );
}
