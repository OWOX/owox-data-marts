import { describe, expect, it } from 'vitest';
import { getGoogleSheetDocumentWarning } from './google-sheet-document.utils';

describe('getGoogleSheetDocumentWarning', () => {
  it.each([
    [{}, undefined],
    [{ placedInRoot: false, sharedWithRequester: true }, undefined],
    [{ placedInRoot: true }, /^Google Sheet created, but the selected Drive folder was not used/],
    [{ sharedWithRequester: false }, /^Google Sheet created, but it was not shared with you\./],
    [{ placedInRoot: true, sharedWithRequester: false }, /Drive root\), and it was not shared/],
  ])('%o', (flags, expected) => {
    const warning = getGoogleSheetDocumentWarning(flags);
    if (expected) expect(warning).toMatch(expected);
    else expect(warning).toBeUndefined();
  });
});
