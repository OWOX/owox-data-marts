// @vitest-environment happy-dom
import '@testing-library/jest-dom';
import { render, screen } from '@testing-library/react';
import type { MouseEventHandler, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

// Radix dropdowns need real pointer events — render everything inline instead
// (the established pattern for menu tests in this codebase).
vi.mock('@owox/ui/components/dropdown-menu', () => {
  const passthrough = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: passthrough,
    DropdownMenuTrigger: passthrough,
    DropdownMenuContent: passthrough,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({
      children,
      onClick,
      disabled,
    }: {
      children?: ReactNode;
      onClick?: MouseEventHandler<HTMLButtonElement>;
      disabled?: boolean;
    }) => (
      <button type='button' disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  };
});

// The tooltip opens on hover only; render its content inline to read the hint.
vi.mock('@owox/ui/components/tooltip', () => {
  const passthrough = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Tooltip: passthrough,
    TooltipTrigger: passthrough,
    TooltipContent: ({ children }: { children?: ReactNode }) => (
      <span role='tooltip'>{children}</span>
    ),
  };
});

import { DataDestinationType, JSON_CONFIG_NO_ACCESS_HINT } from '../../../shared';
import { DataDestinationActionsCell } from './DataDestinationActionsCell';

const PUBLIC_FIELDS = { deploymentUrl: 'https://example.test', destinationId: 'dest-1' };

describe('DataDestinationActionsCell', () => {
  it('shows a member without the secret key a disabled Copy JSON Config and whom to ask', () => {
    render(
      <DataDestinationActionsCell
        id='dest-1'
        type={DataDestinationType.LOOKER_STUDIO}
        credentials={PUBLIC_FIELDS}
      />
    );

    expect(screen.getByRole('button', { name: 'Copy JSON Config' })).toBeDisabled();
    expect(screen.getByRole('tooltip')).toHaveTextContent(JSON_CONFIG_NO_ACCESS_HINT);
    expect(screen.queryByRole('button', { name: 'Rotate Secret Key' })).not.toBeInTheDocument();
  });

  it('keeps Copy JSON Config and Rotate Secret Key for a member who receives the key', () => {
    render(
      <DataDestinationActionsCell
        id='dest-1'
        type={DataDestinationType.LOOKER_STUDIO}
        credentials={{ ...PUBLIC_FIELDS, destinationSecretKey: 'key-1' }}
      />
    );

    expect(screen.getByRole('button', { name: 'Copy JSON Config' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Rotate Secret Key' })).toBeEnabled();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('adds no JSON Config action to other destination types', () => {
    render(
      <DataDestinationActionsCell
        id='dest-2'
        type={DataDestinationType.GOOGLE_SHEETS}
        credentials={{}}
      />
    );

    expect(screen.queryByRole('button', { name: 'Copy JSON Config' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });
});
