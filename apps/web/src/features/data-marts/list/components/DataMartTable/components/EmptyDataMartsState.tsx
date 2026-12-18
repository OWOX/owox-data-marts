import { useProjectRoute } from '../../../../../../shared/hooks';
import { DataMartPlusIcon } from '../../../../../../shared';
import { GraduationCap, SquarePlay } from 'lucide-react';
import {
  AiAssistantHandoff,
  AiAssistantIcons,
  buildMcpPrompt,
  useIsMcpSetupPromoAvailable,
} from '../../../../../mcp-promo';
import { OpenSetupForSiteHint, useQuickSetupEnabled } from '../../../../../quick-setup';
import { dataMartPresetsList } from '../../../../shared/utils/data-mart-presets';
import { DataMartDefinitionType } from '../../../../shared';
import {
  EmptyStateCard,
  EmptyStateCardHeader,
  EmptyStateCardTitle,
  EmptyStateCardSubTitle,
  EmptyStateCardIllustration,
  EmptyStateCardContent,
  EmptyStateCardSection,
  EmptyStateCardSectionTitle,
  EmptyStateCardSectionContent,
  EmptyStateCardActionButton,
} from '../../../../../../shared/components/EmptyStateCard';

export function EmptyDataMartsState() {
  const { scope, projectId } = useProjectRoute();
  const isAiAvailable = useIsMcpSetupPromoAvailable();
  // A newcomer's pick starts the quick setup with it; a blank Data Mart is made by hand
  const quickSetup = useQuickSetupEnabled();
  const presetLink = (key: string) =>
    scope(
      !quickSetup || key === 'blank'
        ? `/data-marts/create?preset=${key}`
        : `/quick-setup?new&preset=${key}`
    );

  // Split presets for visual grouping
  const connectorPresets = dataMartPresetsList.filter(
    p => p.definitionType === DataMartDefinitionType.CONNECTOR
  );

  const otherPresets = dataMartPresetsList.filter(
    p => p.definitionType !== DataMartDefinitionType.CONNECTOR
  );

  return (
    <EmptyStateCard>
      {quickSetup && <OpenSetupForSiteHint />}
      {!(projectId && isAiAvailable) && (
        <EmptyStateCardIllustration>
          <DataMartPlusIcon className='animate-icon-entrance' />
        </EmptyStateCardIllustration>
      )}

      <EmptyStateCardHeader>
        <EmptyStateCardTitle>Let’s Build Your First Data&nbsp;Mart</EmptyStateCardTitle>
        <EmptyStateCardSubTitle>
          Connect the source you need or query the data you already have in storage.
        </EmptyStateCardSubTitle>
      </EmptyStateCardHeader>

      <EmptyStateCardContent>
        {/* Connector-based section */}
        <EmptyStateCardSection>
          <EmptyStateCardSectionTitle>Connect a data source</EmptyStateCardSectionTitle>
          <EmptyStateCardSectionContent>
            {connectorPresets.map(preset => (
              <EmptyStateCardActionButton
                key={preset.key}
                href={presetLink(preset.key)}
                icon={preset.icon && <preset.icon className='h-4 w-4' />}
                title={preset.title}
                variant='outline'
              />
            ))}
          </EmptyStateCardSectionContent>
        </EmptyStateCardSection>

        {/* SQL-based and Blank */}
        <EmptyStateCardSection>
          <EmptyStateCardSectionTitle>
            Use existing SQL, Table or start from scratch
          </EmptyStateCardSectionTitle>
          <EmptyStateCardSectionContent>
            {otherPresets.map(preset => (
              <EmptyStateCardActionButton
                key={preset.key}
                href={presetLink(preset.key)}
                icon={preset.icon && <preset.icon className='h-4 w-4' />}
                title={preset.title}
                variant='outline'
              />
            ))}
          </EmptyStateCardSectionContent>
        </EmptyStateCardSection>

        {/* Help */}
        <EmptyStateCardSectionContent>
          <EmptyStateCardActionButton
            href='https://www.youtube.com/playlist?list=PLvcNVLV5BVbHHCekyAZBEIVnlC4i1qcHx'
            icon={<SquarePlay className='h-4 w-4' />}
            title='Watch a 2-minute demo'
            variant='ghost'
            target='_blank'
          />
          <EmptyStateCardActionButton
            href='https://docs.owox.com/docs/getting-started/core-concepts/?utm_source=owox_data_marts&utm_medium=empty_data_marts_page&utm_campaign=help_buttons'
            icon={<GraduationCap className='h-4 w-4' />}
            title='Core concepts'
            variant='ghost'
            target='_blank'
          />
        </EmptyStateCardSectionContent>
      </EmptyStateCardContent>

      {projectId && isAiAvailable && (
        <section className='relative flex w-full max-w-xl flex-col gap-4 self-start rounded-xl border-b border-gray-200 bg-white p-6 shadow-sm dark:border-0 dark:bg-white/6'>
          <AiAssistantIcons size='lg' />
          <div className='flex flex-col gap-1'>
            <h3 className='text-lg font-semibold'>Set it up with AI</h3>
            <p className='text-muted-foreground text-sm'>
              Your AI assistant creates the Data Mart with you, step by step.
            </p>
          </div>
          <AiAssistantHandoff
            layout='block'
            mode='prompt'
            placement='empty_project'
            mcpPart='setup'
            prompt={buildMcpPrompt('empty_project', { projectId })}
          />
        </section>
      )}
    </EmptyStateCard>
  );
}
