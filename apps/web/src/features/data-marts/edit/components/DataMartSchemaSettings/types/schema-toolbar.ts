import type { ReactNode } from 'react';

/**
 * Configuration for the schema table toolbar.
 * Keeps business logic in DataMartSchemaSettings while allowing
 * presentation components to render toolbar actions.
 */
export interface SchemaToolbar {
  showAiHelper: boolean;

  /** The Data Quality chip. It stands with the field counts, before the buttons. */
  qualityStatus?: ReactNode;

  /** "Preview data", at the right end of the toolbar row. */
  previewAction?: ReactNode;

  refresh: {
    disabled: boolean;
    onClick: () => void;
  };

  ai: {
    disabled: boolean;
    loading: {
      metadata: boolean;
      aliases: boolean;
      descriptions: boolean;
    };
    onGenerateMetadata: () => void;
    onGenerateDescriptions: () => void;
    onGenerateAliases: () => void;
  };
}
