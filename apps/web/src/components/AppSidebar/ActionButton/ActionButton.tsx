import { useEffect, useRef, useState, type MouseEvent } from 'react';
import type { AxiosRequestConfig } from 'axios';
import { NavLink, useLocation, useNavigate } from 'react-router';
import { Loader2, Plus } from 'lucide-react';
import { useProjectRoute } from '../../../shared/hooks';
import { dataMartService } from '../../../features/data-marts/shared';
import { useQuickSetupEnabled } from '../../../features/quick-setup';

export function ActionButton() {
  const { scope } = useProjectRoute();
  const navigate = useNavigate();
  const quickSetup = useQuickSetupEnabled();
  const [checking, setChecking] = useState(false);
  const { key } = useLocation();
  const here = useRef(key);
  useEffect(() => {
    here.current = key;
  }, [key]);

  // A project without Data Marts starts with the quick setup; a failed check keeps the usual form
  const openFirstInQuickSetup = (event: MouseEvent) => {
    const newTab = event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0;
    if (!quickSetup || newTab) return;
    event.preventDefault();
    if (checking) return;
    setChecking(true);
    // The user who went elsewhere while the check ran stays there
    const from = here.current;
    const go = (path: string) => {
      if (here.current === from) void navigate(scope(path));
    };
    dataMartService
      .hasDataMarts({ skipLoadingIndicator: true, skipErrorToast: true } as AxiosRequestConfig)
      .then(
        has => {
          go(has ? '/data-marts/create' : '/quick-setup?new');
        },
        () => {
          go('/data-marts/create');
        }
      )
      .finally(() => {
        setChecking(false);
      });
  };

  return (
    <NavLink
      to={scope('/data-marts/create')}
      onClick={openFirstInQuickSetup}
      aria-busy={checking}
      data-sidebar='menu-button'
      data-size='md'
      className={`peer/menu-button ring-sidebar-ring bg-primary hover:bg-primary-hover text-primary-foreground hover:text-primary-foreground flex h-8 w-full items-center gap-2 overflow-hidden rounded-full p-2 text-left text-sm outline-hidden transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-0! focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&>span:last-child]:truncate [&>svg]:size-4 [&>svg]:shrink-0`}
    >
      <div className='flex aspect-square size-8 items-center justify-center'>
        {checking ? (
          <Loader2 className='size-4 shrink-0 animate-spin' />
        ) : (
          <Plus className='size-4 shrink-0' />
        )}
      </div>

      <div className='grid flex-1 text-left text-sm leading-tight'>
        <span className='truncate font-medium'>New Data Mart</span>
      </div>
    </NavLink>
  );
}
