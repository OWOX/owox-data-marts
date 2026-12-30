import { beforeEach, describe, expect, it, jest } from '@jest/globals';

const requestMock = jest.fn<(url: string) => Promise<{ data: unknown }>>();

jest.unstable_mockModule('axios', () => ({
  __esModule: true,
  default: {
    create: () => ({
      get: requestMock,
      put: requestMock,
      post: requestMock,
      delete: requestMock,
    }),
    isAxiosError: () => false,
  },
}));

jest.unstable_mockModule('@owox/internal-helpers', () => ({
  createMailingProvider: jest.fn(),
  disableConditionalCaching: jest.fn(),
  ImpersonatedIdTokenFetcher: jest.fn().mockImplementation(() => ({
    getIdToken: async () => 'id-token',
  })),
  LogLevel: {},
  LoggerFactory: { createNamedLogger: jest.fn() },
  parseMysqlSslEnv: jest.fn(),
  sendSecureHtml: jest.fn(),
}));

const { IdentityOwoxClient } = await import('./IdentityOwoxClient.js');
const { IdpNotFoundException } = await import('../core/exceptions.js');

const client = new IdentityOwoxClient({
  clientBaseUrl: 'https://idp.example.com',
  clientTimeout: '3s',
  clientBackchannelPrefix: '/internal',
  c2cServiceAccountEmail: 'service@example.iam.gserviceaccount.com',
  c2cTargetAudience: 'https://idp.example.com/internal',
});

type Call = (id: string) => Promise<unknown>;
const project = '/internal/idp/bi-project';
const calls: [string, Call, string][] = [
  [
    'getProjectForUser user',
    id => client.getProjectForUser(id, 'p'),
    '/internal/idp/users/{id}/projects/p',
  ],
  [
    'getProjectForUser project',
    id => client.getProjectForUser('u', id),
    '/internal/idp/users/u/projects/{id}',
  ],
  ['getProjectMembers', id => client.getProjectMembers(id), `${project}/{id}/members`],
  [
    'inviteProjectMember',
    id => client.inviteProjectMember(id, 'e', 'r', 'a'),
    `${project}/{id}/members`,
  ],
  [
    'removeProjectMember project',
    id => client.removeProjectMember(id, 'u', 'a'),
    `${project}/{id}/members/u`,
  ],
  [
    'removeProjectMember user',
    id => client.removeProjectMember('p', id, 'a'),
    `${project}/p/members/{id}`,
  ],
  [
    'changeProjectMemberRole project',
    id => client.changeProjectMemberRole(id, 'u', 'r', 'a'),
    `${project}/{id}/members/u/role`,
  ],
  [
    'changeProjectMemberRole user',
    id => client.changeProjectMemberRole('p', id, 'r', 'a'),
    `${project}/p/members/{id}/role`,
  ],
  [
    'getUserProvisioningSettings',
    id => client.getUserProvisioningSettings(id, 'a'),
    `${project}/{id}/user-provisioning-settings`,
  ],
  [
    'updateUserProvisioningSettings',
    id =>
      client.updateUserProvisioningSettings(id, 'a', {
        mode: 'manual',
        defaultRole: 'viewer',
      } as never),
    `${project}/{id}/user-provisioning-settings`,
  ],
  [
    'listProjectMembershipRequests',
    id => client.listProjectMembershipRequests(id, 'a'),
    `${project}/{id}/membership-requests`,
  ],
  [
    'approveProjectMembershipRequest project',
    id => client.approveProjectMembershipRequest(id, 'q', 'r', 'a'),
    `${project}/{id}/membership-requests/q/approve`,
  ],
  [
    'approveProjectMembershipRequest request',
    id => client.approveProjectMembershipRequest('p', id, 'r', 'a'),
    `${project}/p/membership-requests/{id}/approve`,
  ],
  [
    'declineProjectMembershipRequest project',
    id => client.declineProjectMembershipRequest(id, 'q', 'a'),
    `${project}/{id}/membership-requests/q/decline`,
  ],
  [
    'declineProjectMembershipRequest request',
    id => client.declineProjectMembershipRequest('p', id, 'a'),
    `${project}/p/membership-requests/{id}/decline`,
  ],
  [
    'getUserProvisioningRequestAccessContext',
    id => client.getUserProvisioningRequestAccessContext('u', id),
    `${project}/{id}/user-provisioning/request-access-context`,
  ],
  [
    'requestProjectAccess',
    id => client.requestProjectAccess('u', id, 'viewer'),
    `${project}/{id}/user-provisioning/request-access`,
  ],
];

describe('IdentityOwoxClient path segments', () => {
  beforeEach(() => {
    requestMock.mockReset().mockRejectedValue(new Error('stop after the request'));
  });

  it.each(calls)('%s sends the id as one path segment', async (_name, call, path) => {
    await expect(call('a/../b?c#d')).rejects.toThrow('stop after the request');
    expect(requestMock.mock.calls[0]?.[0]).toBe(path.replace('{id}', 'a%2F..%2Fb%3Fc%23d'));

    requestMock.mockClear();
    await expect(call('User_1-a.b')).rejects.toThrow('stop after the request');
    expect(requestMock.mock.calls[0]?.[0]).toBe(path.replace('{id}', 'User_1-a.b'));
  });

  it.each(calls)('%s sends no request for an id that is not a segment', async (_name, call) => {
    for (const id of ['', '.', '..']) {
      await expect(call(id)).rejects.toThrow(IdpNotFoundException);
    }
    expect(requestMock).not.toHaveBeenCalled();
  });
});
