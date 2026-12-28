// The id, then its name in parentheses: smaller, muted, and truncated when long.
export function IdWithName({
  id,
  name,
  truncateId = false,
}: {
  id: string;
  name?: string;
  /** Lets an id wider than the row truncate; the name still gives way first. */
  truncateId?: boolean;
}) {
  return (
    <span className='flex min-w-0 flex-1 items-baseline gap-1.5'>
      <span className={truncateId ? 'min-w-0 truncate' : 'shrink-0'}>{id}</span>
      {name && name !== id && (
        <>
          {/* A flex row does not draw this space; it keeps the text "id (name)". */}{' '}
          <span
            className={
              truncateId
                ? 'text-muted-foreground min-w-0 shrink-[999] truncate text-xs'
                : 'text-muted-foreground min-w-0 truncate text-xs'
            }
          >
            ({name})
          </span>
        </>
      )}
    </span>
  );
}
