import express from 'express';
import { once } from 'node:events';
import { connect, type AddressInfo } from 'node:net';
import request from 'supertest';
import { registerHostCheck } from './host-check.config';
import { configureTrustProxy } from './trust-proxy.config';

describe('registerHostCheck', () => {
  const status = async (headers: Record<string, string>, env: NodeJS.ProcessEnv = {}) => {
    const app = express();
    configureTrustProxy(app, env);
    registerHostCheck(app, env);
    app.use((_req, res) => {
      res.json({});
    });
    return (await request(app).get('/api/data-marts').set(headers)).status;
  };

  it.each([
    'localhost:3000',
    'LOCALHOST',
    '127.0.0.1:3000',
    '[::1]:3000',
    '192.168.1.5:3000',
    '172.17.0.2',
  ])('answers on %s with no settings', async host => {
    expect(await status({ host })).toBe(200);
  });

  it.each(['marts.example:3000', 'localhost.example', '127.0.0.1.example', 'undefined'])(
    'refuses the name %s with no settings',
    async host => {
      expect(await status({ host })).toBe(403);
      expect(await status({ host }, { HOST: '0.0.0.0', PUBLIC_ORIGIN: '' })).toBe(403);
      expect(await status({ host }, { HOST: '::', PUBLIC_ORIGIN: 'http://localhost:3000' })).toBe(
        403
      );
    }
  );

  it.each([
    { PUBLIC_ORIGIN: 'https://marts.example' },
    { PUBLIC_ORIGIN: ' http://Marts.example:8080/ ' },
    { PUBLIC_ORIGIN: 'marts.example:8080' },
    { HOST: 'marts.example' },
    { LOOKER_STUDIO_DESTINATION_ORIGIN: 'https://marts.example' },
  ])('answers on the name in %j', async env => {
    expect(await status({ host: 'marts.example:3000' }, env)).toBe(200);
    expect(await status({ host: 'localhost:3000' }, env)).toBe(200);
    expect(await status({ host: 'other.example' }, env)).toBe(403);
  });

  it('reads the Host header, not X-Forwarded-Host', async () => {
    const headers = { host: 'marts.example', 'x-forwarded-host': 'localhost' };

    expect(await status(headers)).toBe(403);
  });

  it('answers a probe that sends no Host header', async () => {
    const app = express();
    registerHostCheck(app, {});
    app.use((_req, res) => {
      res.json({});
    });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const socket = connect((server.address() as AddressInfo).port, '127.0.0.1');
      socket.end('GET / HTTP/1.0\r\n\r\n');
      const [reply] = await once(socket, 'data');
      expect(String(reply)).toMatch(/^HTTP\/1\.1 200 /);
    } finally {
      server.close();
    }
  });

  it('names the setting that adds an address', async () => {
    const app = express();
    registerHostCheck(app, {});

    const response = await request(app).get('/').set('host', 'marts.example');

    expect(response.body.message).toContain('PUBLIC_ORIGIN');
  });
});
