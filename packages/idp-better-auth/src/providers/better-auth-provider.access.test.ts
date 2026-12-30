import { type IncomingMessage, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, jest } from '@jest/globals';
import Database from 'better-sqlite3';
import express from 'express';
import type { Role } from '../types/index.js';
import type { BetterAuthProvider as Provider } from './better-auth-provider.js';

jest.unstable_mockModule('@owox/internal-helpers', () => ({
  disableConditionalCaching: jest.fn(),
  LoggerFactory: {
    createNamedLogger: () => ({
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
      trace: jest.fn(),
      log: jest.fn(),
    }),
  },
  LogLevel: { ERROR: 'error', WARN: 'warn', INFO: 'info', DEBUG: 'debug' },
  sendSecureHtml: (res: express.Response, html: string) => res.send(html),
}));

// A static import of idp-protocol loads the real internal-helpers before the mock.
const { AuthorizationError } = await import('@owox/idp-protocol');
const { BetterAuthProvider } = await import('./better-auth-provider.js');

// Skipped when better-sqlite3 has no native binding (e.g. the `--ignore-scripts` CI job).
let sqliteAvailable = false;
try {
  new Database(':memory:').close();
  sqliteAvailable = true;
} catch {
  sqliteAvailable = false;
}
const describeSqlite = sqliteAvailable ? describe : describe.skip;

describeSqlite('BetterAuthProvider access', () => {
  const PASSWORD = 'Passw0rd1';

  let server: Server;
  let provider: Provider;

  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise(resolve => server.close(resolve));
    await provider.shutdown();
  });

  async function start(options: { primaryAdminEmail?: string } = {}) {
    const app = express();
    await new Promise<void>(resolve => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    provider = await BetterAuthProvider.create({
      database: { type: 'sqlite', filename: ':memory:' },
      baseURL: base,
      secret: 'x'.repeat(40),
      magicLinkTtl: 3600,
      ...options,
    });
    provider.registerRoutes(app);
    app.post('/auth/access-token', provider.accessTokenMiddleware.bind(provider));
    await provider.initialize();
    const db = (await provider['store'].getAdapter()) as InstanceType<typeof Database>;
    return { provider, db, base };
  }

  function client(base: string) {
    const cookies = new Map<string, string>();
    return async (path: string, body?: unknown) => {
      const res = await fetch(new URL(path, base), {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'manual',
        headers: {
          Origin: base,
          'Content-Type': 'application/json',
          Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      for (const cookie of res.headers.getSetCookie()) {
        const [, name, value] = cookie.match(/^([^=]+)=([^;]*)/)!;
        if (value) cookies.set(name!, value);
        else cookies.delete(name!);
      }
      return {
        status: res.status,
        location: res.headers.get('location'),
        text: await res.text(),
      };
    };
  }

  async function addAccount(account: {
    email: string;
    name: string;
    role?: Role;
    verified: boolean;
  }) {
    const ctx = await provider['auth'].$context;
    const user = await ctx.internalAdapter.createUser({
      email: account.email,
      name: account.name,
      emailVerified: account.verified,
    });
    await ctx.internalAdapter.linkAccount({
      userId: user.id,
      providerId: 'credential',
      accountId: user.id,
      password: await ctx.password.hash(PASSWORD),
    });
    if (account.role) {
      await provider['userManagementService'].ensureUserInDefaultOrganization(
        user.id,
        account.role
      );
    }
    return user.id;
  }

  function signIn(send: ReturnType<typeof client>, email: string) {
    return send('/auth/better-auth/sign-in/email', { email, password: PASSWORD });
  }

  // A version before 0.50.0 let an unverified account sign in.
  async function oldSession(db: InstanceType<typeof Database>, base: string, role?: Role) {
    const userId = await addAccount({ email: 'user@test.io', name: 'User', role, verified: true });
    const user = client(base);
    expect((await signIn(user, 'user@test.io')).status).toBe(200);
    db.prepare('UPDATE user SET emailVerified = 0 WHERE id = ?').run(userId);
    return { user, userId };
  }

  async function openLink(send: ReturnType<typeof client>, link: string) {
    const verified = await send(`/auth/better-auth/magic-link/verify${new URL(link).search}`);
    return send(verified.location!);
  }

  async function accessToken(send: ReturnType<typeof client>): Promise<string> {
    return JSON.parse((await send('/auth/access-token', {})).text).accessToken;
  }

  async function roles(send: ReturnType<typeof client>) {
    return (await provider.introspectToken(await accessToken(send)))!.roles;
  }

  describe('public routes', () => {
    it.each([
      '/sign-up/email',
      '/sign-in/magic-link',
      '/organization/update-member-role',
      '/update-user',
    ])('does not expose %s', async path => {
      const { db, base } = await start();

      const res = await client(base)(`/auth/better-auth${path}`, {
        email: 'new@test.io',
        password: PASSWORD,
        name: 'New',
      });

      expect(res.status).toBe(404);
      expect(db.prepare('SELECT COUNT(*) AS n FROM user').get()).toEqual({ n: 0 });
    });

    it('does not expose the member list to a member', async () => {
      const { base } = await start();
      await addAccount({ email: 'viewer@test.io', name: 'Viewer', role: 'viewer', verified: true });
      const viewer = client(base);
      expect((await signIn(viewer, 'viewer@test.io')).status).toBe(200);

      const res = await viewer(
        '/auth/better-auth/organization/list-members?organizationId=owox_data_marts_organization'
      );

      expect(res.status).toBe(404);
    });

    it.each([
      ['/auth/better-auth/sign-in/email', 401, undefined],
      ['/auth/api/sign-in', 302, expect.stringContaining('Invalid%20email%20or%20password')],
    ])(
      'a Host header with a path does not change the route of %s',
      async (path, status, location) => {
        const { db, base } = await start();

        const res = await new Promise<IncomingMessage>((resolve, reject) => {
          request(
            `${base}${path}`,
            {
              method: 'POST',
              headers: {
                Host: 'x.test/auth/better-auth/sign-in/magic-link?z=',
                'Content-Type': 'application/json',
              },
            },
            res => res.resume().on('end', () => resolve(res))
          )
            .on('error', reject)
            .end(JSON.stringify({ email: 'boss@test.io', password: 'x', callbackURL: `${base}/` }));
        });

        expect(res.statusCode).toBe(status);
        expect(res.headers.location).toEqual(location);
        expect(
          db.prepare("SELECT * FROM verification WHERE identifier LIKE 'magic-link:%'").all()
        ).toEqual([]);
      }
    );

    it('keeps password sign-in, session, password change and sign-out', async () => {
      const { base } = await start();
      await addAccount({ email: 'boss@test.io', name: 'Boss', role: 'admin', verified: true });
      const boss = client(base);

      expect((await signIn(boss, 'boss@test.io')).status).toBe(200);
      const session = await boss('/auth/better-auth/get-session');
      expect(JSON.parse(session.text).user.email).toBe('boss@test.io');
      const change = await boss('/auth/better-auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: 'NewPassw0rd1',
      });
      expect(change.status).toBe(200);
      expect((await boss('/auth/better-auth/sign-out', {})).status).toBe(200);
      expect((await boss('/auth/better-auth/get-session')).text).toBe('null');
    });

    it('refuses password sign-up also inside the server', async () => {
      const { provider } = await start();

      const res = await provider['auth'].api.signUpEmail({
        body: { email: 'new@test.io', password: PASSWORD, name: 'New' },
        asResponse: true,
      });

      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'EMAIL_PASSWORD_SIGN_UP_DISABLED' });
    });
  });

  describe('sign-in form', () => {
    async function submitForm(site?: string) {
      const { base } = await start();
      await addAccount({ email: 'boss@test.io', name: 'Boss', role: 'admin', verified: true });
      return fetch(`${base}/auth/api/sign-in/`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          ...(site ? { 'Sec-Fetch-Site': site } : {}),
        },
        body: new URLSearchParams({
          email: 'boss@test.io',
          password: PASSWORD,
          redirect: '/oauth/authorize?a=1',
        }),
      });
    }

    it.each(['cross-site', 'same-site'])('refuses a %s request', async site => {
      const res = await submitForm(site);

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe(
        '/auth/sign-in?error=Sign%20in%20failed.%20Please%20try%20again.&redirect=%2Foauth%2Fauthorize%3Fa%3D1'
      );
      expect(res.headers.getSetCookie()).toEqual([]);
    });

    it.each(['same-origin', undefined])('signs in a request with source %p', async site => {
      const res = await submitForm(site);

      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('/oauth/authorize?a=1');
      expect(res.headers.getSetCookie().join()).toContain('refreshToken=');
    });
  });

  describe('admin pages', () => {
    it.each(['/auth/dashboard', '/auth/user/any-id'])(
      '%s is closed for an account without a role',
      async path => {
        const { base } = await start();
        await addAccount({ email: 'boss@test.io', name: 'Boss', role: 'admin', verified: true });
        await addAccount({ email: 'guest@test.io', name: 'Guest', verified: true });
        const guest = client(base);
        expect((await signIn(guest, 'guest@test.io')).status).toBe(200);

        const res = await guest(path);

        expect(res.status).toBe(403);
        expect(res.text).not.toContain('boss@test.io');
      }
    );

    it('shows user names and emails as text', async () => {
      const { db, base } = await start();
      const name = `<b onclick="x">A & $& 'B' {{HAS_PASSWORD}}</b>`;
      await addAccount({ email: 'boss@test.io', name: 'Boss', role: 'admin', verified: true });
      const userId = await addAccount({
        email: 'user@test.io',
        name,
        role: 'viewer',
        verified: true,
      });
      db.prepare('UPDATE member SET role = ? WHERE userId = ?').run(name, userId);
      db.prepare('UPDATE user SET email = ? WHERE id = ?').run('<i>user</i>@test.io', userId);
      const boss = client(base);
      await signIn(boss, 'boss@test.io');

      for (const path of ['/auth/dashboard', `/auth/user/${userId}`]) {
        const { status, text } = await boss(path);

        expect(status).toBe(200);
        expect(text).toContain(
          '&lt;b onclick=&quot;x&quot;&gt;A &amp; $&amp; &#39;B&#39; &#123;&#123;HAS_PASSWORD}}&lt;/b&gt;'
        );
        expect(text).toContain('&lt;i&gt;user&lt;/i&gt;@test.io');
        expect(text).not.toMatch(/<b onclick|<i>/);
      }
    });
  });

  describe('invitations', () => {
    async function signInAdmin(base: string) {
      await addAccount({ email: 'boss@test.io', name: 'Boss', role: 'admin', verified: true });
      const boss = client(base);
      expect((await signIn(boss, 'boss@test.io')).status).toBe(200);
      return boss;
    }

    async function invite(email: string, role: Role) {
      const { magicLink } = await provider.inviteMember('0', email, role, 'admin-id');
      return magicLink!;
    }

    async function resetPassword(boss: ReturnType<typeof client>, userId: string): Promise<string> {
      return JSON.parse((await boss(`/auth/reset-password/${userId}`, {})).text).magicLink.url;
    }

    async function openedRoles(base: string, link: string) {
      const send = client(base);
      await openLink(send, link);
      return roles(send);
    }

    // Better Auth reads NODE_ENV when it loads, so the test turns the limit on here.
    async function startWithRateLimit() {
      const { base } = await start();
      (await provider['auth'].$context).rateLimit.enabled = true;
      return base;
    }

    async function inviteMany(count: number) {
      const links: string[] = [];
      for (let i = 0; i < count; i++) links.push(await invite(`u${i}@test.io`, 'viewer'));
      return links;
    }

    it('an admin invites more than five people in a minute', async () => {
      await startWithRateLimit();

      expect(new Set(await inviteMany(7)).size).toBe(7);
    });

    it('other requests for a magic link keep the limit', async () => {
      const base = await startWithRateLimit();
      await inviteMany(6);

      const statuses: number[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await provider['auth'].handler(
          new Request(`${base}/auth/better-auth/sign-in/magic-link`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'u1@test.io' }),
          })
        );
        statuses.push(res.status);
      }

      expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it('invitations at the same moment return the link of each person', async () => {
      const { base } = await start();

      const [viewer, admin] = await Promise.all([
        invite('viewer@test.io', 'viewer'),
        invite('admin@test.io', 'admin'),
      ]);

      expect(viewer).not.toBe(admin);
      expect(await openedRoles(base, viewer)).toEqual(['viewer']);
      expect(await openedRoles(base, admin)).toEqual(['admin']);
    });

    it('a password reset and an invitation at the same moment return their own links', async () => {
      const { base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addAccount({
        email: 'user@test.io',
        name: 'User',
        role: 'editor',
        verified: true,
      });

      const [reset, invitation] = await Promise.all([
        resetPassword(boss, userId),
        invite('new@test.io', 'viewer'),
      ]);

      expect(reset).not.toBe(invitation);
      expect((await signIn(client(base), 'user@test.io')).status).toBe(401);
      expect(await openedRoles(base, reset)).toEqual(['editor']);
      expect(await openedRoles(base, invitation)).toEqual(['viewer']);
    });

    it('two password resets of one person at the same moment return two working links', async () => {
      const { base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addAccount({
        email: 'user@test.io',
        name: 'User',
        role: 'editor',
        verified: true,
      });

      const [first, second] = await Promise.all([
        resetPassword(boss, userId),
        resetPassword(boss, userId),
      ]);

      expect(first).not.toBe(second);
      expect(await openedRoles(base, first)).toEqual(['editor']);
      expect(await openedRoles(base, second)).toEqual(['editor']);
    });

    const NEW_PASSWORD = 'NewPassw0rd1';

    function addEditor() {
      return addAccount({ email: 'user@test.io', name: 'User', role: 'editor', verified: true });
    }

    function sessionCount(db: InstanceType<typeof Database>, userId: string) {
      const count = db.prepare('SELECT COUNT(*) AS n FROM session WHERE userId = ?');
      return (count.get(userId) as { n: number }).n;
    }

    // Better Auth checks the password after it reads the user and before it creates the session.
    async function duringPasswordCheck(run: () => Promise<unknown>) {
      const { password } = await provider['auth'].$context;
      const { verify } = password;
      let running: Promise<unknown> | undefined;
      jest.spyOn(password, 'verify').mockImplementation(async data => {
        await (running ??= run());
        return verify(data);
      });
    }

    async function duringMagicLinkCreation(run: () => Promise<unknown>) {
      const { MagicLinkService } = await import('../services/magic-link-service.js');
      const generate = MagicLinkService.prototype.generateMagicLink;
      jest
        .spyOn(MagicLinkService.prototype, 'generateMagicLink')
        .mockImplementationOnce(async function (this: typeof MagicLinkService.prototype, email) {
          await run();
          return generate.call(this, email);
        });
    }

    it('a sign-in that started before a password reset gets no session', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addEditor();
      await duringPasswordCheck(() => resetPassword(boss, userId));

      const res = await signIn(client(base), 'user@test.io');

      expect(res.status).toBe(401);
      const wrong = await client(base)('/auth/better-auth/sign-in/email', {
        email: 'boss@test.io',
        password: 'WrongPassw0rd',
      });
      expect(res.text).toBe(wrong.text);
      expect(sessionCount(db, userId)).toBe(0);
      expect(await roles(boss)).toEqual(['admin']);
    });

    it('a sign-in with the old password gets no session when the person already has a new one', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addEditor();
      await duringPasswordCheck(async () => {
        const invited = client(base);
        await openLink(invited, await resetPassword(boss, userId));
        expect(await roles(invited)).toEqual(['editor']);
        const password = { password: NEW_PASSWORD, confirmPassword: NEW_PASSWORD };
        expect((await invited('/auth/set-password', password)).status).toBe(200);
      });

      const res = await signIn(client(base), 'user@test.io');

      expect(res.status).toBe(401);
      expect(sessionCount(db, userId)).toBe(1);
    });

    it('a password change that started before a password reset gets no session', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addEditor();
      const user = client(base);
      expect((await signIn(user, 'user@test.io')).status).toBe(200);
      await duringPasswordCheck(() => resetPassword(boss, userId));

      const res = await user('/auth/better-auth/change-password', {
        currentPassword: PASSWORD,
        newPassword: NEW_PASSWORD,
      });

      expect(res.status).toBe(401);
      expect(sessionCount(db, userId)).toBe(0);
      const newSignIn = await client(base)('/auth/better-auth/sign-in/email', {
        email: 'user@test.io',
        password: NEW_PASSWORD,
      });
      expect(newSignIn.status).toBe(401);
    });

    it('a sign-in that ends during a password reset loses its session', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addEditor();
      await duringMagicLinkCreation(async () => {
        expect((await signIn(client(base), 'user@test.io')).status).toBe(200);
      });

      await resetPassword(boss, userId);

      expect(sessionCount(db, userId)).toBe(0);
    });

    it('an admin who resets their own password keeps only the acting session', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      const { id } = db.prepare('SELECT id FROM user').get() as { id: string };
      const other = client(base);
      await duringMagicLinkCreation(async () => {
        expect((await signIn(other, 'boss@test.io')).status).toBe(200);
      });

      await resetPassword(boss, id);

      expect(await roles(boss)).toEqual(['admin']);
      expect((await other('/auth/access-token', {})).status).toBe(401);
      expect(sessionCount(db, id)).toBe(1);
    });

    it('a refused sign-in keeps the session of the new link in the same browser', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addEditor();
      const user = client(base);
      await duringPasswordCheck(async () => openLink(user, await resetPassword(boss, userId)));

      const res = await signIn(user, 'user@test.io');

      expect(res.status).toBe(401);
      expect(await roles(user)).toEqual(['editor']);
      expect(sessionCount(db, userId)).toBe(1);
    });

    it('a session from before a password reset cannot set a password during it', async () => {
      const { base } = await start();
      const boss = await signInAdmin(base);
      const userId = await addEditor();
      const user = client(base);
      expect((await signIn(user, 'user@test.io')).status).toBe(200);
      const store = provider['store'];
      const clear = store.clearUserPassword.bind(store);
      let status: number | undefined;
      jest.spyOn(store, 'clearUserPassword').mockImplementationOnce(async id => {
        await clear(id);
        const password = { password: NEW_PASSWORD, confirmPassword: NEW_PASSWORD };
        status = (await user('/auth/set-password', password)).status;
      });

      await resetPassword(boss, userId);

      expect(status).toBeDefined();
      expect(status).not.toBe(200);
      const newSignIn = await client(base)('/auth/better-auth/sign-in/email', {
        email: 'user@test.io',
        password: NEW_PASSWORD,
      });
      expect(newSignIn.status).toBe(401);
    });

    it('a wrong current password does not end a session that is due for a refresh', async () => {
      const { db, base } = await start();
      const userId = await addEditor();
      const user = client(base);
      expect((await signIn(user, 'user@test.io')).status).toBe(200);
      const expiresAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
      db.prepare('UPDATE session SET expiresAt = ? WHERE userId = ?').run(expiresAt, userId);

      const res = await user('/auth/better-auth/change-password', {
        currentPassword: 'WrongPassw0rd',
        newPassword: NEW_PASSWORD,
      });

      expect(res.status).toBe(400);
      expect(await roles(user)).toEqual(['editor']);
    });

    it('a sign-in without a body is a bad request', async () => {
      const { base } = await start();

      const res = await fetch(`${base}/auth/better-auth/sign-in/email`, {
        method: 'POST',
        headers: { Origin: base },
      });

      expect(res.status).toBe(400);
    });

    it.each(['Project Settings', '/auth/add-user', '/auth/generate-magic-link'])(
      'an invitation from %s gives the role after the link is opened',
      async from => {
        const { db, base } = await start();
        const boss = await signInAdmin(base);
        const users = db.prepare(
          "SELECT email, emailVerified FROM user WHERE lower(email) = 'new.user@test.io'"
        );
        let link: string;
        if (from === 'Project Settings') {
          link = await invite('New.User@Test.io', 'editor');
        } else {
          const res = await boss(from, { email: 'New.User@Test.io', role: 'editor' });
          const { magicLink } = JSON.parse(res.text);
          link = magicLink.url ?? magicLink;
        }

        expect(decodeURIComponent(link)).not.toMatch(/magic-link-success\/./);
        expect(users.all()).toEqual([{ email: 'new.user@test.io', emailVerified: 0 }]);

        const invited = client(base);
        expect((await openLink(invited, link)).location).toBe('/auth/setup-password');

        expect(await roles(invited)).toEqual(['editor']);
        expect(users.all()).toEqual([{ email: 'new.user@test.io', emailVerified: 1 }]);
      }
    );

    it('an access token in the link does not change the role', async () => {
      const { db, base } = await start();
      await addAccount({ email: 'guest@test.io', name: 'Guest', verified: true });
      const guest = client(base);
      await signIn(guest, 'guest@test.io');

      const res = await guest(`/auth/magic-link-success/${await accessToken(guest)}`);

      expect(res.status).toBe(302);
      expect(res.location).toBe('/auth/setup-password');
      expect(db.prepare('SELECT * FROM member').all()).toEqual([]);
    });

    it('an old link does not give a role back', async () => {
      const { db, base } = await start();
      const link = await invite('user@test.io', 'admin');
      const user = client(base);
      await openLink(user, link);
      expect(await roles(user)).toEqual(['admin']);
      const { id } = db.prepare('SELECT id FROM user').get() as { id: string };
      await provider.changeMemberRole('0', id, 'viewer', 'admin-id');

      // Before 0.50.0 the link ended with the encrypted role.
      const oldValue = await provider['authenticationService']['cryptoService'].encrypt('admin');

      for (const path of [
        new URL(link).searchParams.get('callbackURL')!,
        `/auth/magic-link-success/${oldValue}`,
      ]) {
        expect((await user(path)).location).toBe('/auth/setup-password');
        expect(await roles(user)).toEqual(['viewer']);
      }
    });

    it('an account that existed before the invitation gets no access until the link is opened', async () => {
      const { db, base } = await start();
      const { user: before } = await oldSession(db, base);

      const link = await invite('user@test.io', 'admin');

      expect(await roles(before)).toBeUndefined();
      expect((await before('/auth/dashboard')).status).toBe(403);

      const invited = client(base);
      await openLink(invited, link);

      expect((await before('/auth/access-token', {})).status).toBe(401);
      expect((await signIn(before, 'user@test.io')).status).toBe(401);
      expect(await roles(invited)).toEqual(['admin']);
    });

    it('an unverified account with the role admin has no access', async () => {
      const { db, base } = await start();
      const { user, userId } = await oldSession(db, base, 'admin');

      expect((await user('/auth/dashboard')).status).toBe(403);
      await expect(
        provider.issueAccessTokenForProjectMemberApiKey('key-id', userId, '0', 'admin', false)
      ).rejects.toBeInstanceOf(AuthorizationError);
    });

    it('an unverified account cannot sign in with its password', async () => {
      const { base } = await start();
      await addAccount({ email: 'user@test.io', name: 'User', role: 'admin', verified: false });
      const user = client(base);

      expect((await signIn(user, 'user@test.io')).status).toBe(403);
      const res = await user('/auth/api/sign-in', { email: 'user@test.io', password: PASSWORD });

      expect(res.status).toBe(302);
      expect(new URL(res.location!, base).searchParams.get('error')).toBe(
        'This account is not active. Open your magic link, or ask an admin for a new one.'
      );
    });

    it('a restart ends the old session of an unverified account only', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      const { user } = await oldSession(db, base);

      await provider.initialize();

      expect((await user('/auth/access-token', {})).status).toBe(401);
      expect(await roles(boss)).toEqual(['admin']);
    });

    it('a sign-in that runs while the link is opened gets no session', async () => {
      const { db, base } = await start();
      await addAccount({ email: 'user@test.io', name: 'User', verified: false });
      const link = await invite('user@test.io', 'editor');
      const invited = client(base);
      const { password } = await provider['auth'].$context;
      const { verify } = password;
      let opening: ReturnType<typeof openLink> | undefined;
      // Better Auth checks the password after it reads the user and before it creates the session.
      jest.spyOn(password, 'verify').mockImplementation(async data => {
        await (opening ??= openLink(invited, link));
        return verify(data);
      });

      const signIns = await Promise.all([1, 2, 3].map(() => signIn(client(base), 'user@test.io')));

      expect((await opening)?.location).toBe('/auth/setup-password');
      expect(signIns.map(({ status }) => status)).not.toContain(200);
      expect(db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 1 });
      expect(await roles(invited)).toEqual(['editor']);
    });

    it('an access token from before the link is opened never gets the role', async () => {
      const { db, base } = await start();
      const { user: before, userId } = await oldSession(db, base);
      const link = await invite('user@test.io', 'editor');
      const oldToken = await accessToken(before);
      const invited = client(base);
      await openLink(invited, link);
      const newToken = await accessToken(invited);

      expect((await provider.introspectToken(oldToken))!.roles).toBeUndefined();
      expect((await provider.introspectToken(newToken))!.roles).toEqual(['editor']);

      await provider.changeMemberRole('0', userId, 'viewer', 'admin-id');
      expect((await provider.introspectToken(newToken))!.roles).toEqual(['viewer']);
    });

    it('the link of a deleted person signs nobody in and creates no user', async () => {
      const { db, base } = await start();
      const { userId, magicLink } = await provider.inviteMember(
        '0',
        'user@test.io',
        'editor',
        'admin-id'
      );
      await provider.removeMember('0', userId!, 'admin-id');
      const user = client(base);

      expect(decodeURI((await openLink(user, magicLink!)).location!)).toBe(
        '/auth/sign-in?error=This magic link no longer works. Ask an admin for a new one.'
      );

      expect((await user('/auth/access-token', {})).status).toBe(401);
      expect(db.prepare('SELECT * FROM user').all()).toEqual([]);
    });

    it.each(['/auth/add-user', '/auth/generate-magic-link'])(
      'an admin cannot invite their own email with %s',
      async path => {
        const { base } = await start();
        const boss = await signInAdmin(base);

        const res = await boss(path, { email: 'BOSS@test.io', role: 'viewer' });

        expect(res.status).toBe(400);
        expect(JSON.parse(res.text)).toEqual({ error: 'You cannot invite yourself' });
        expect(await roles(boss)).toEqual(['admin']);
      }
    );

    it('an old user row with capital letters gets a working account', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);
      db.prepare(
        `INSERT INTO user (id, email, emailVerified, name, createdAt, updatedAt)
         VALUES ('old-stub', 'Old.Stub@Test.io', 0, '', '2026-01-01', '2026-01-01')`
      ).run();
      await provider.changeMemberRole('0', 'old-stub', 'editor', 'admin-id');

      const res = await boss('/auth/reset-password/old-stub', {});
      const invited = client(base);
      await openLink(invited, JSON.parse(res.text).magicLink.url);

      expect(await roles(invited)).toEqual(['editor']);
    });

    it('an invalid email creates no user', async () => {
      const { db, base } = await start();
      const boss = await signInAdmin(base);

      const res = await boss('/auth/add-user', { email: 'not-an-email', role: 'viewer' });

      expect(res.status).toBe(500);
      expect(db.prepare('SELECT email FROM user').all()).toEqual([{ email: 'boss@test.io' }]);
    });

    it('an admin can create a new link for a person who did not open the first one', async () => {
      const { base } = await start();
      const boss = await signInAdmin(base);
      const { userId } = await provider.inviteMember('0', 'user@test.io', 'editor', 'admin-id');

      const res = await boss(`/auth/reset-password/${userId}`, {});

      expect(res.status).toBe(200);
      const invited = client(base);
      await openLink(invited, JSON.parse(res.text).magicLink.url);
      expect(await roles(invited)).toEqual(['editor']);
    });

    it('the primary admin gets a new link while the email is not verified', async () => {
      const { MagicLinkService } = await import('../services/magic-link-service.js');
      const generate = jest.spyOn(MagicLinkService.prototype, 'generateMagicLink');
      const lastLink = async () => (await generate.mock.results.at(-1)!.value) as string;
      const { db, base } = await start({ primaryAdminEmail: 'Boss@Test.io' });
      const link = await lastLink();
      expect(db.prepare('SELECT email FROM user').all()).toEqual([{ email: 'boss@test.io' }]);

      const boss = client(base);
      await openLink(boss, link);
      expect(await roles(boss)).toEqual(['admin']);
      const password = { password: PASSWORD, confirmPassword: PASSWORD };
      expect((await boss('/auth/set-password', password)).status).toBe(200);
      expect((await signIn(boss, 'boss@test.io')).status).toBe(200);

      await provider.initialize();
      expect(generate).toHaveBeenCalledTimes(1);

      db.prepare('UPDATE user SET emailVerified = 0').run();
      await provider.initialize();
      expect(await lastLink()).not.toBe(link);
      await openLink(boss, await lastLink());
      expect(await roles(boss)).toEqual(['admin']);
    });
  });
});
