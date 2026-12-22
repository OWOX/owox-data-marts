import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { OpenSetupForSiteHint } from './OpenSetupForSiteHint';

const navigate = vi.hoisted(() => vi.fn());
const role = vi.hoisted(() => ({ canEdit: true }));
vi.mock('../../idp', () => ({ useRole: () => role }));
vi.mock('../../../shared/hooks', () => ({
  useProjectRoute: () => ({ navigate, projectId: 'p1' }),
}));

describe('OpenSetupForSiteHint', () => {
  beforeEach(() => {
    navigate.mockReset();
    role.canEdit = true;
    localStorage.clear();
    document.cookie = 'app_source=; Max-Age=0';
  });

  it('opens the quick setup once for a source named on owox.com', () => {
    document.cookie = 'app_source=tik-tok-ads';
    render(<OpenSetupForSiteHint />);
    expect(navigate).toHaveBeenCalledWith('/quick-setup?new', { replace: true });

    navigate.mockReset();
    render(<OpenSetupForSiteHint />);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps the empty page for a viewer', () => {
    role.canEdit = false;
    document.cookie = 'app_source=tik-tok-ads';
    render(<OpenSetupForSiteHint />);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('keeps the empty page without a source from owox.com', () => {
    document.cookie = 'app_storage=snowflake';
    render(<OpenSetupForSiteHint />);
    expect(navigate).not.toHaveBeenCalled();
    document.cookie = 'app_storage=; Max-Age=0';
  });
});
