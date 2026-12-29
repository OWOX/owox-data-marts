import type { CreateGoogleSheetDocumentResponseDto } from '../../../../data-destination/shared/services/data-destination.service';

/**
 * Warning for a created Google Sheet that lost its folder or was not shared with the requester.
 *
 * The backend flags these downgrades when the connected OAuth token lacks a Drive scope. Older
 * backends omit the flags (undefined), so only an explicit true/false warns.
 */
export function getGoogleSheetDocumentWarning({
  placedInRoot,
  sharedWithRequester,
}: Pick<CreateGoogleSheetDocumentResponseDto, 'placedInRoot' | 'sharedWithRequester'>):
  | string
  | undefined {
  const issues: string[] = [];
  if (placedInRoot === true) {
    issues.push('the selected Drive folder was not used (it was created in your Drive root)');
  }
  if (sharedWithRequester === false) {
    issues.push('it was not shared with you');
  }
  if (!issues.length) return undefined;
  return (
    `Google Sheet created, but ${issues.join(', and ')}. A Credential maintainer can ` +
    'reconnect this Destination’s Credential on the Credentials page to grant Drive access.'
  );
}
