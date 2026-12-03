import type { Ref } from 'react';
import { Eye } from 'lucide-react';
import { Button } from '@owox/ui/components/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@owox/ui/components/tooltip';

interface DataMartPreviewButtonProps {
  /** Why the preview cannot run right now; null when it can. */
  disabledReason: string | null;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement>;
}

/** Shows the data preview in place of the Output Schema. */
export function DataMartPreviewButton({
  disabledReason,
  onClick,
  ref,
}: DataMartPreviewButtonProps) {
  const button = (
    <Button
      ref={ref}
      type='button'
      variant='outline'
      disabled={disabledReason !== null}
      onClick={onClick}
    >
      <Eye className='h-4 w-4' />
      <span>Preview data</span>
    </Button>
  );

  if (disabledReason) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span tabIndex={0} className='inline-flex'>
            {button}
          </span>
        </TooltipTrigger>
        <TooltipContent>{disabledReason}</TooltipContent>
      </Tooltip>
    );
  }

  return button;
}
