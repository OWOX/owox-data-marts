import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PricingAction } from './PricingAction';

let user: { id: string; projectId?: string };
vi.mock('../idp/hooks/useAuthState', () => ({ useUser: () => user }));

beforeEach(() => {
  user = { id: 'user-1', projectId: 'cloud-project' };
});

describe('PricingAction', () => {
  it.each([
    ['FREE', true, 'Upgrade'],
    ['PAID', false, 'Manage'],
    ['FREE', false, 'View plans'],
    ['NOT_PAID', false, 'View plans'],
    [undefined, false, 'View plans'],
  ] as const)('planType %s, primary %s → %s', (planType, primary, name) => {
    render(
      <MemoryRouter>
        <PricingAction planType={planType} primary={primary} />
      </MemoryRouter>
    );
    const link = screen.getByRole('link', { name });
    expect(link).toHaveAttribute('href', '/ui/cloud-project/pricing');
    expect(link.classList.contains('p-0')).toBe(!primary);
    expect(link.classList.contains('h-auto')).toBe(!primary);
  });

  it('renders nothing without a project', () => {
    user = { id: 'user-1' };
    const { container } = render(
      <MemoryRouter>
        <PricingAction primary={false} />
      </MemoryRouter>
    );
    expect(container).toBeEmptyDOMElement();
  });
});
