import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';

const SRC = join(__dirname, '..', '..');

// A method signature at class-member depth. The lines since the previous one hold its decorators.
const SIGNATURE = /^ {2}(?:(?:public|protected|private|override|async) )*(\w+)\s*[(<]/;
const WRITE_ROUTE = /^ {2}@(Post|Put|Patch|Delete)\(/m;
const ROUTE = /^ {2}@(Get|Post|Put|Patch|Delete)\(/m;

// Read as text, like plugin-auth-coverage.spec.ts: the invariant is what is written on the handler.
function controllers() {
  return readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter(entry => /[.-]controller\.ts$/.test(entry))
    .map(entry => ({ entry, source: readFileSync(join(SRC, entry), 'utf8') }));
}

function handlers() {
  return controllers().flatMap(({ entry, source }) => {
    const classAuth = /^@Auth\(.*$/m.exec(source)?.[0] ?? '';
    const requiresPlugin = /^@RequirePluginAuth\(\)/m.test(source);
    let block: string[] = [];

    return source.split('\n').flatMap(line => {
      const name = SIGNATURE.exec(line)?.[1];
      if (!name) {
        block.push(line);
        return [];
      }
      const decorators = block.join('\n');
      block = [];
      const auth = /^ {2}@Auth\(.*$/m.exec(decorators)?.[0] ?? classAuth;
      return {
        name,
        id: `${basename(entry)}:${name}`,
        pluginRoute: requiresPlugin && ROUTE.test(decorators),
        writes: WRITE_ROUTE.test(decorators),
        guarded: auth !== '',
        parses: auth.includes('Strategy.PARSE'),
      };
    });
  });
}

// Roles in a parsed token are as old as the token. A new write route here needs a reason.
// GET routes are not pinned: one that queries a warehouse needs its own test.
describe('token strategy coverage', () => {
  it('keeps the local token check only on the pinned write routes', () => {
    const found = handlers()
      .filter(handler => handler.writes && handler.parses)
      .map(handler => handler.id);

    expect(found.sort()).toEqual(
      [
        // Cancels only the caller's own trigger.
        'ui-trigger-controller.ts:abortTriggerRun',
        'ai-helper-trigger.controller.ts:abortTriggerRun',
        'sql-dry-run-trigger.controller.ts:abortTriggerRun',
        // Reads stored data.
        'data-mart.controller.ts:getBatchHealthStatus',
        'data-mart.controller.ts:resolveJoinPaths',
        'data-quality.controller.ts:getSummaries',
        // Signs the caller's own identity for the support chat.
        'intercom.controller.ts:issueJwt',
        // Each call checks the active installation. The role is as old as the runtime token,
        // also for the calls through a Credential.
        'plugin-credential-runtime.controller.ts:fetch',
        'plugin-credential-runtime.controller.ts:generate',
        'plugin-credential-runtime.controller.ts:embed',
        'plugin-credential-runtime.controller.ts:decide',
        'plugin-credential-runtime.controller.ts:stream',
        'plugin-action-runtime.controller.ts:cancel',
        'plugin-schedule-runtime.controller.ts:create',
        'plugin-schedule-runtime.controller.ts:update',
        'plugin-schedule-runtime.controller.ts:pause',
        'plugin-schedule-runtime.controller.ts:resume',
        'plugin-schedule-runtime.controller.ts:delete',
        'plugin-collections.controller.ts:put',
        'plugin-collections.controller.ts:delete',
      ].sort()
    );
  });

  it('checks the current role before it returns a trigger result', () => {
    const results = handlers().filter(handler => handler.name === 'getTriggerResponse');

    expect(results.length).toBeGreaterThan(0);
    expect(results.filter(handler => handler.parses).map(handler => handler.id)).toEqual([]);
  });

  // Another form, such as a constant or a split decorator, would pass the checks above unseen.
  it('reads every @Auth in the one form that this file understands', () => {
    const lines = controllers().flatMap(({ source }) => source.match(/^ *@Auth\(.*$/gm) ?? []);

    expect(lines.length).toBeGreaterThan(0);
    expect(
      lines.filter(line => !/@Auth\(Role\.\w+\((Strategy\.(PARSE|INTROSPECT))?\)\)$/.test(line))
    ).toEqual([]);
  });

  // @RequirePluginAuth() is only metadata: the guard that reads it comes with @Auth.
  it('has @Auth on every plugin runtime route', () => {
    const routes = handlers().filter(handler => handler.pluginRoute);

    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter(handler => !handler.guarded).map(handler => handler.id)).toEqual([]);
  });
});
