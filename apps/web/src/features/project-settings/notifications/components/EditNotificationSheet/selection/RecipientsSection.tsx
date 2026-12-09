import { FormSection } from '@owox/ui/components/form';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@owox/ui/components/accordion';
import { RecipientsSelector } from './RecipientsSelector';
import { FieldItem, FieldLabel, FieldDescription } from '../form/FormField';
import type { ProjectMember } from '../../../types';
import { ExternalAnchor } from '@owox/ui/components/common/external-anchor';
import { useProjectRoute } from '../../../../../../shared/hooks';

interface RecipientsSectionProps {
  members: ProjectMember[];
  selectedUserIds: string[];
  onChange: (userIds: string[]) => void;
  isLoading?: boolean;
  disabled?: boolean;
}

export function RecipientsSection({
  members,
  selectedUserIds,
  onChange,
  isLoading,
  disabled,
}: RecipientsSectionProps) {
  const { scope } = useProjectRoute();

  return (
    <FormSection title='Recipients'>
      <FieldItem>
        <FieldLabel tooltip='Select team members who should receive notifications'>
          Team members
        </FieldLabel>
        <RecipientsSelector
          members={members}
          selectedUserIds={selectedUserIds}
          onChange={onChange}
          isLoading={isLoading}
          disabled={disabled}
        />
        <FieldDescription>
          <Accordion variant='common' type='single' collapsible>
            <AccordionItem value='recipients-info'>
              <AccordionTrigger>How to add new recipients to this notification?</AccordionTrigger>
              <AccordionContent>
                <p className='mb-2'>
                  Only project members can receive notifications. To add new recipients, first
                  invite them to the project through{' '}
                  <ExternalAnchor href={scope('/project-settings/members')}>
                    Project Settings → Members
                  </ExternalAnchor>{' '}
                  page.
                </p>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        </FieldDescription>
      </FieldItem>
    </FormSection>
  );
}
