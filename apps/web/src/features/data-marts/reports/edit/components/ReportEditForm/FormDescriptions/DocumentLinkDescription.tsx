import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@owox/ui/components/accordion';
import { CopyableField } from '@owox/ui/components/common/copyable-field';

interface DocumentLinkDescriptionProps {
  accessEmail?: string;
}

/**
 * Accordion with step-by-step instructions for copy and paste document link.
 */
export default function DocumentLinkDescription({ accessEmail }: DocumentLinkDescriptionProps) {
  return (
    <Accordion variant='common' type='single' collapsible>
      <AccordionItem value='service-account-details'>
        <AccordionTrigger>How do I get a correct document link?</AccordionTrigger>
        <AccordionContent>
          <p className='mb-2'>
            Tip: click <strong>Create document</strong> to auto-create a new Google Sheet in the
            selected destination — the link is filled in for you. Or paste an existing document URL
            manually:
          </p>
          <p className='mb-2'>
            To get the correct Google Sheets document URL with a Sheet ID (GID), follow these steps:
          </p>
          <ol className='list-inside list-decimal space-y-2 text-sm'>
            <li>
              Open your Google Sheets document and select the specific <strong>sheet tab</strong>{' '}
              where the data should be inserted.
            </li>
            <li>
              {accessEmail ? (
                <>
                  Share the document with the following email and grant it <strong>Editor</strong>{' '}
                  access:
                  <CopyableField
                    value={accessEmail}
                    className='bg-background mt-1 w-fit max-w-full'
                  >
                    {accessEmail}
                  </CopyableField>
                  You need Editor access to the document too.
                </>
              ) : (
                <>
                  Share the document with the service account email and grant it{' '}
                  <strong>Editor</strong> access. You need Editor access to the document too.
                </>
              )}
            </li>
            <li>
              While the correct sheet is selected, copy the URL from your browser's address bar — it
              should include the <code className='text-sm font-semibold'>gid</code> of that sheet.
            </li>
            <li>Paste this URL into the field above.</li>
          </ol>
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
