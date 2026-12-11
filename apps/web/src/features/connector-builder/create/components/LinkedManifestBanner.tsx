import type { ReactNode } from 'react';
import { ShieldCheck, TriangleAlert } from 'lucide-react';
import { ExternalAnchor } from '@owox/ui/components/common/external-anchor';
import { cn } from '@owox/ui/lib/utils';
import type { ManifestLink } from '../../shared/model/manifestLink';

const loadedFrom = (link: ManifestLink) => `Loaded from ${link.shown}.`;

/**
 * The icon and the heading of the source, in its colour. The banner and the Replace confirmation
 * share them, so that the two cannot show different sources.
 */
function SourceHeading({ link, children }: { link: ManifestLink; children: ReactNode }) {
  const Icon = link.trusted ? ShieldCheck : TriangleAlert;
  const tone = link.trusted ? 'text-success' : 'text-warning';
  return (
    <div className='flex items-start gap-2'>
      <Icon className={cn(tone, 'mt-0.5 size-4 shrink-0')} aria-hidden='true' />
      <div className='min-w-0'>
        <p className={cn(tone, 'font-medium')}>
          {link.trusted ? 'From OWOX Community Connectors' : 'Not from OWOX Community Connectors'}
        </p>
        {children}
      </div>
    </div>
  );
}

/** The source of the manifest in the Replace confirmation. */
export function LinkedManifestSource({ link }: { link: ManifestLink }) {
  return (
    <SourceHeading link={link}>
      {!link.trusted && <p className='break-words'>{loadedFrom(link)}</p>}
    </SourceHeading>
  );
}

/** Takes the place of the banner while the manifest of the link loads. */
export function LinkedManifestLoading({ link }: { link: ManifestLink }) {
  return (
    <div className='px-6 pt-6'>
      <p role='status' className='text-muted-foreground text-sm'>
        Loading the manifest from {new URL(link.url).host}…
      </p>
    </div>
  );
}

/** Where the manifest from an install link came from, and whether OWOX reviewed it. */
export function LinkedManifestBanner({ link }: { link: ManifestLink }) {
  return (
    <div className='px-6 pt-6'>
      <div
        role='status'
        className={cn(
          'rounded-md px-3 py-2 text-sm',
          link.trusted ? 'bg-success-bg' : 'bg-warning-bg'
        )}
      >
        <SourceHeading link={link}>
          {link.trusted ? (
            <>
              <p className='text-muted-foreground'>
                OWOX reviewed this manifest before adding it to the repository. Publish to add the
                connector to this project.
              </p>
              <ExternalAnchor href={link.repositoryPage} variant='inline'>
                View on GitHub
              </ExternalAnchor>
            </>
          ) : (
            <p className='text-muted-foreground break-words'>
              {loadedFrom(link)} OWOX did not review it. Before you publish, check the Base URL.
              Keys you add go only to the hosts of this manifest: the Credential form lists them.
            </p>
          )}
        </SourceHeading>
      </div>
    </div>
  );
}
