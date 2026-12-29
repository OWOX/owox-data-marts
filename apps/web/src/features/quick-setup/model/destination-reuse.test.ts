import { describe, expect, it } from 'vitest';
import type { DataDestinationResponseDto } from '../../data-destination/shared/services/types';
import {
  destinationsReady,
  findReusableDestination,
  withDefaultRecipients,
} from './destination-reuse';
import type { DeliveryKind, DestinationKind, QuickSetupGoal } from './types';

const goal: QuickSetupGoal = {
  sourceKind: 'connector',
  destinationKinds: [],
  recipients: ['Me@x.com', 'b@x.com'],
  channelAddresses: {
    slack: 's@slack.com',
    'ms-teams': 't@teams.com',
    'google-chat': 'c@chat.com',
  },
  googleChatMode: 'email',
};

const dest = (id: string, extra: Partial<DataDestinationResponseDto>) =>
  ({ id, title: id, ownerUsers: [{ userId: 'u1' }], ...extra }) as DataDestinationResponseDto;
const notMine = { ownerUsers: [{ userId: 'u2' }] } as Partial<DataDestinationResponseDto>;
const emailCreds = (...to: string[]) =>
  ({ type: 'email-credentials', to }) as DataDestinationResponseDto['credentials'];
const sheets = (id: string, credential: object | null, folderId?: string) =>
  dest(id, {
    type: 'GOOGLE_SHEETS' as never,
    reusableCredential: credential as never,
    config: folderId === undefined ? null : { folderId },
  });
const account = { access: 'visible', state: 'ready', definitionId: 'google-oauth' };
const serviceAccount = { ...account, definitionId: 'google-service-account' };

const cases: [
  string,
  DeliveryKind,
  Partial<QuickSetupGoal>,
  DataDestinationResponseDto[],
  string | undefined,
][] = [
  [
    'Looker Studio by type',
    'looker-studio',
    {},
    [
      dest('e', { type: 'EMAIL' as never, credentials: emailCreds('me@x.com') }),
      dest('l', { type: 'LOOKER_STUDIO' as never }),
    ],
    'l',
  ],
  [
    'a teammate’s destination shared for use',
    'looker-studio',
    {},
    [dest('l', { type: 'LOOKER_STUDIO' as never, ...notMine, availableForUse: true })],
    'l',
  ],
  [
    'a teammate’s destination shared for maintenance',
    'looker-studio',
    {},
    [dest('l', { type: 'LOOKER_STUDIO' as never, ...notMine, availableForMaintenance: true })],
    'l',
  ],
  [
    'not a teammate’s destination listed only to an admin',
    'looker-studio',
    {},
    [
      dest('l', {
        type: 'LOOKER_STUDIO' as never,
        ...notMine,
        availableForUse: false,
        availableForMaintenance: false,
      }),
    ],
    undefined,
  ],
  ['Excel is never reused', 'excel', {}, [dest('x', { type: 'EXCEL' as never })], undefined],
  [
    'Email with the same recipients in any order and case',
    'email',
    {},
    [dest('e', { type: 'EMAIL' as never, credentials: emailCreds('b@x.com', 'me@x.com') })],
    'e',
  ],
  [
    'Email with other recipients',
    'email',
    {},
    [dest('e', { type: 'EMAIL' as never, credentials: emailCreds('me@x.com') })],
    undefined,
  ],
  [
    'Slack by address',
    'slack',
    {},
    [
      dest('e', { type: 'EMAIL' as never, credentials: emailCreds('s@slack.com') }),
      dest('s', { type: 'SLACK' as never, credentials: emailCreds('s@slack.com') }),
    ],
    's',
  ],
  [
    'Slack with another address',
    'slack',
    {},
    [dest('s', { type: 'SLACK' as never, credentials: emailCreds('other@slack.com') })],
    undefined,
  ],
  [
    'Teams by address',
    'ms-teams',
    {},
    [dest('t', { type: 'MS_TEAMS' as never, credentials: emailCreds('t@teams.com') })],
    't',
  ],
  [
    'Google Chat in email mode by address',
    'google-chat',
    {},
    [dest('c', { type: 'GOOGLE_CHAT' as never, credentials: emailCreds('c@chat.com') })],
    'c',
  ],
  [
    'Google Chat webhook is never auto-picked',
    'google-chat',
    { googleChatMode: 'webhook' },
    [
      dest('w', {
        type: 'GOOGLE_CHAT' as never,
        credentials: { type: 'google-chat-credentials', configured: true } as never,
      }),
    ],
    undefined,
  ],
  ['Sheets on a ready Google account', 'google-sheets', {}, [sheets('g', account)], 'g'],
  [
    'Sheets on a credential that is not ready',
    'google-sheets',
    {},
    [sheets('g', { ...account, state: 'disabled' })],
    undefined,
  ],
  ['Sheets without a credential', 'google-sheets', {}, [sheets('g', null)], undefined],
  [
    'Sheets on a service account with a folder',
    'google-sheets',
    {},
    [sheets('g', serviceAccount, 'f1')],
    'g',
  ],
  [
    'Sheets on a service account without a folder',
    'google-sheets',
    {},
    [sheets('g', serviceAccount), sheets('h', serviceAccount, '')],
    undefined,
  ],
];

describe('findReusableDestination', () => {
  it.each(cases)('%s', (_, kind, patch, destinations, expected) => {
    expect(findReusableDestination(kind, { ...goal, ...patch }, destinations, 'u1')?.id).toBe(
      expected
    );
  });
});

describe('destination defaults', () => {
  const ids = { credentialIds: {}, destinationIds: {}, reportIds: {}, triggerIds: [] };
  const only = (destinationKinds: DestinationKind[], patch: Partial<QuickSetupGoal> = {}) => ({
    sourceKind: 'connector' as const,
    destinationKinds,
    ...patch,
  });

  const mail = (id: string, ...to: string[]) =>
    dest(id, { type: 'EMAIL' as never, credentials: emailCreds(...to) });

  it.each<[string, DataDestinationResponseDto[], string[] | undefined]>([
    ['the user without Email destinations', [], ['me@x.com']],
    ['the only Email destination, whoever it sends to', [mail('t', 'team@x.com')], ['team@x.com']],
    [
      'the one sent to the user alone among several',
      [mail('t', 'team@x.com'), mail('both', 'a@x.com', 'me@x.com'), mail('me', 'ME@x.com')],
      ['ME@x.com'],
    ],
    [
      'one sent to the user among several',
      [mail('t', 'team@x.com'), mail('both', 'a@x.com', 'me@x.com')],
      ['a@x.com', 'me@x.com'],
    ],
    [
      'the user when none of several sends to them',
      [mail('a', 'a@x.com'), mail('b', 'b@x.com')],
      ['me@x.com'],
    ],
    [
      'the user when the only one is not theirs to use',
      [dest('t', { ...notMine, type: 'EMAIL' as never, credentials: emailCreds('team@x.com') })],
      ['me@x.com'],
    ],
  ])('sends Email to %s', (_, destinations, expected) => {
    expect(
      withDefaultRecipients(only(['email']), 'me@x.com', destinations, 'u1').recipients
    ).toEqual(expected);
  });

  it('keeps recipients the setup chose, and waits for the destinations', () => {
    expect(withDefaultRecipients(goal, 'me@x.com', [], 'u1').recipients).toEqual(goal.recipients);
    expect(
      withDefaultRecipients(only(['email']), 'me@x.com', undefined, 'u1').recipients
    ).toBeUndefined();
    expect(withDefaultRecipients(only(['email']), undefined, [], 'u1').recipients).toBeUndefined();
  });

  it.each<[string, DataDestinationResponseDto[] | undefined, boolean | undefined]>([
    ['while the destinations load', undefined, undefined],
    ['to the user alone', [], true],
    ['to an Email destination of the user alone', [mail('t', 'me@x.com')], true],
    ['to an Email destination that includes others', [mail('t', 'team@x.com', 'me@x.com')], false],
    ['to an Email destination of other people', [mail('t', 'team@x.com')], false],
  ])('readies default Email %s', (_, destinations, expected) => {
    expect(destinationsReady(only(['email']), ids, destinations, 'u1', 'me@x.com')).toBe(expected);
  });

  it.each<
    [
      string,
      QuickSetupGoal,
      Partial<typeof ids>,
      DataDestinationResponseDto[] | undefined,
      boolean | undefined,
    ]
  >([
    ['Looker Studio and Excel', only(['looker-studio', 'excel']), {}, undefined, true],
    ['Email with an address', only(['email'], { recipients: ['me@x.com'] }), {}, undefined, true],
    ['Email without an address', only(['email']), {}, [], false],
    [
      'Email with an invalid address',
      only(['email'], { recipients: ['me'] }),
      {},
      undefined,
      false,
    ],
    [
      'a Slack channel',
      only(['slack'], { channelAddresses: { slack: 's@slack.com' } }),
      {},
      undefined,
      true,
    ],
    ['Slack without a channel', only(['slack']), {}, undefined, false],
    ['Teams without a channel', only(['ms-teams']), {}, undefined, false],
    [
      'Chat with a saved webhook',
      only(['google-chat'], { googleChatMode: 'webhook' }),
      { credentialIds: { 'google-chat': 'c' } },
      undefined,
      true,
    ],
    [
      'Chat with a chosen webhook destination',
      only(['google-chat'], { googleChatMode: 'webhook' }),
      { destinationIds: { 'google-chat': 'd' } },
      undefined,
      true,
    ],
    ['Chat without a webhook', only(['google-chat']), {}, [], false],
    [
      'Sheets with its destination',
      only(['google-sheets']),
      { destinationIds: { 'google-sheets': 'g' } },
      undefined,
      true,
    ],
    [
      'Sheets with a reusable destination',
      only(['google-sheets']),
      {},
      [sheets('g', account)],
      true,
    ],
    ['Sheets without a credential', only(['google-sheets']), {}, [], false],
    [
      'Sheets while the destinations load',
      only(['google-sheets', 'looker-studio']),
      {},
      undefined,
      undefined,
    ],
    [
      'Slack missing while the destinations load',
      only(['google-sheets', 'slack']),
      {},
      undefined,
      false,
    ],
  ])('%s', (_, g, patch, destinations, expected) => {
    expect(destinationsReady(g, { ...ids, ...patch }, destinations, 'u1')).toBe(expected);
  });

  it('counts AI assistants as ready without listing the destinations', () => {
    expect(destinationsReady(only(['claude', 'chatgpt']), ids, undefined, 'u1')).toBe(true);
  });

  it('asks again for an address the destination would reject', () => {
    const g = only(['slack'], { channelAddresses: { slack: 'a@b..com' } });
    expect(destinationsReady(g, ids, [], 'u1')).toBe(false);
  });
});
