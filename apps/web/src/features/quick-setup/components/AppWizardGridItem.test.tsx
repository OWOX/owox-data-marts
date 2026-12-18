import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppWizardGridItem } from '@owox/ui/components/common/wizard';
import { TooltipProvider } from '@owox/ui/components/tooltip';

describe('AppWizardGridItem', () => {
  it('is a focusable button only when it can be clicked, and Enter and Space click it', () => {
    const onClick = vi.fn();
    render(
      <TooltipProvider>
        <AppWizardGridItem title='Pick me' onClick={onClick} />
        <AppWizardGridItem title='Busy' onClick={onClick} disabled disabledTooltip={null} />
        <a href='#x'>
          <AppWizardGridItem title='In a link' />
        </a>
      </TooltipProvider>
    );

    const item = screen.getByRole('button', { name: 'Pick me' });
    expect(item).toHaveAttribute('tabindex', '0');
    fireEvent.keyDown(item, { key: 'Enter' });
    fireEvent.keyDown(item, { key: ' ' });
    expect(onClick).toHaveBeenCalledTimes(2);

    expect(screen.getByText('Busy').closest('[tabindex]')).toBeNull();
    expect(screen.getByText('In a link').closest('[tabindex]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'In a link' })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByText('Busy'), { key: 'Enter' });
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  it('shows Coming soon on a disabled item unless its tooltip is turned off', () => {
    render(
      <TooltipProvider>
        <AppWizardGridItem title='Later' disabled />
        <AppWizardGridItem title='Loading' disabled disabledTooltip={null} />
      </TooltipProvider>
    );

    expect(screen.getByText('Later').closest('[data-slot="tooltip-trigger"]')).not.toBeNull();
    expect(screen.getByText('Loading').closest('[data-slot="tooltip-trigger"]')).toBeNull();
  });
});
