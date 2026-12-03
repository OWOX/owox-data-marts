import { Button } from '@owox/ui/components/button';
import { useSidebar } from '@owox/ui/components/sidebar';
import { cn } from '@owox/ui/lib/utils';
import { Menu } from 'lucide-react';
import { useState } from 'react';

/** The menu bar above a plugin on a phone; the layout's floating button would cover the plugin. */
export function PluginMobileBar({ name, hidden }: { name?: string; hidden: boolean }) {
  const { toggleSidebar } = useSidebar();
  const [focused, setFocused] = useState(false);
  // A bar that moves away from the focus leaves a keyboard user with no visible focus.
  const away = hidden && !focused;

  return (
    <div
      inert={away}
      onFocus={event => {
        // A tap focuses the button too, and the sidebar returns focus to it; only the keyboard pins the bar.
        setFocused(event.target.matches(':focus-visible'));
      }}
      onBlur={() => {
        setFocused(false);
      }}
      className={cn(
        'bg-background absolute inset-x-0 top-0 z-10 flex h-11 items-center gap-1 border-b pr-4 transition-transform motion-reduce:transition-none md:hidden',
        away && '-translate-y-full'
      )}
    >
      <Button variant='ghost' size='icon' className='size-7 shrink-0' onClick={toggleSidebar}>
        <Menu className='h-4 w-4' />
        <span className='sr-only'>Toggle Sidebar</span>
      </Button>
      {name && <span className='truncate text-sm font-medium'>{name}</span>}
    </div>
  );
}
