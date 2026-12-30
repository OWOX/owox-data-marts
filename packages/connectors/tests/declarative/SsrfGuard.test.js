import assert from 'node:assert';
import http from 'node:http';
import net from 'node:net';
import { describe, it, test, before, after, beforeEach } from 'node:test';
import { SsrfGuard } from '../../src/Core/Declarative/SsrfGuard.js';

// A stub resolver that maps a host to fixed addresses, so tests never hit real
// DNS. `dns.lookup(host, { all: true })` returns [{ address, family }].
function stubLookup(map) {
  return async host => {
    const addrs = map[host];
    if (!addrs) {
      const e = new Error(`stub: no record for ${host}`);
      e.code = 'ENOTFOUND';
      throw e;
    }
    return addrs;
  };
}

// A developer's shell can hold the switch, which turns off what these tests check.
const shellLocalEgress = process.env.OW_ALLOW_LOCAL_EGRESS;
before(() => {
  delete process.env.OW_ALLOW_LOCAL_EGRESS;
});
after(() => {
  if (shellLocalEgress !== undefined) process.env.OW_ALLOW_LOCAL_EGRESS = shellLocalEgress;
});

describe('SsrfGuard', () => {
  // A resolver that echoes literal IPs back (matches dns.lookup on a literal IP)
  // and maps the allowlisted host used across the literal-check tests to a public
  // address so those checks still exercise only the literal/allowlist logic.
  const echoLookup = async host => {
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return [{ address: host, family: 4 }];
    if (host.startsWith('[')) return [{ address: host.slice(1, -1), family: 6 }];
    return [{ address: '93.184.216.34', family: 4 }];
  };
  const guard = new SsrfGuard(['api.example.com'], { lookup: echoLookup });

  it('allows an https URL on an allowlisted host', async () => {
    await assert.doesNotReject(() => guard.assertAllowed('https://api.example.com/v1/data'));
  });

  it('rejects a host not on the allowlist', async () => {
    await assert.rejects(
      () => guard.assertAllowed('https://evil.com/x'),
      /host "evil.com" is not allowed/
    );
  });

  it('rejects non-https schemes', async () => {
    await assert.rejects(
      () => guard.assertAllowed('http://api.example.com/x'),
      /must use https:\/\//
    );
  });

  it('rejects literal private/loopback/link-local IPs even if "allowlisted"', async () => {
    const g = new SsrfGuard(['169.254.169.254', '127.0.0.1', '10.0.0.5'], { lookup: echoLookup });
    await assert.rejects(
      () => g.assertAllowed('https://169.254.169.254/latest/meta-data'),
      /blocked IP/
    );
    await assert.rejects(() => g.assertAllowed('https://127.0.0.1/x'), /blocked IP/);
    await assert.rejects(() => g.assertAllowed('https://10.0.0.5/x'), /blocked IP/);
  });

  it('rejects a malformed URL', async () => {
    await assert.rejects(() => guard.assertAllowed('not a url'), /invalid URL/);
  });

  it('rejects IPv6 loopback/link-local/unique-local/IPv4-mapped (bracketed)', async () => {
    const g = new SsrfGuard([], { lookup: echoLookup });
    await assert.rejects(() => g.assertAllowed('https://[::1]/x'), /blocked IP/);
    await assert.rejects(() => g.assertAllowed('https://[fe80::1]/x'), /blocked IP/);
    await assert.rejects(() => g.assertAllowed('https://[fc00::1]/x'), /blocked IP/);
    await assert.rejects(() => g.assertAllowed('https://[fd00::1]/x'), /blocked IP/);
    await assert.rejects(() => g.assertAllowed('https://[::ffff:169.254.169.254]/x'), /blocked IP/);
  });

  it('matches an allowlisted host even with a trailing dot', async () => {
    const g = new SsrfGuard(['api.example.com'], { lookup: echoLookup });
    await assert.doesNotReject(() => g.assertAllowed('https://api.example.com./x'));
  });

  it('blocked IP wins over an allowlist entry (order invariant)', async () => {
    const g = new SsrfGuard(['127.0.0.1'], { lookup: echoLookup });
    await assert.rejects(() => g.assertAllowed('https://127.0.0.1/x'), /blocked IP/);
  });

  it('assertPublicHttps allows any public https host but blocks private IPs', async () => {
    const g = new SsrfGuard([], { lookup: echoLookup });
    await assert.doesNotReject(() =>
      g.assertPublicHttps('https://cdn.report-storage.example/r.json')
    );
    await assert.rejects(
      () => g.assertPublicHttps('http://cdn.example/r.json'),
      /must use https:\/\//
    );
    await assert.rejects(() => g.assertPublicHttps('https://169.254.169.254/r'), /blocked IP/);
    await assert.rejects(() => g.assertPublicHttps('https://[::1]/r'), /blocked IP/);
  });

  // --- DNS resolve-and-validate (Task 1.1) ---

  it('assertAllowed rejects a hostname that resolves to a private IP', async () => {
    const lookup = stubLookup({ 'internal.example.com': [{ address: '10.0.0.5', family: 4 }] });
    const guard = new SsrfGuard(['internal.example.com'], { lookup });
    await assert.rejects(
      () => guard.assertAllowed('https://internal.example.com/x'),
      /resolves to blocked/
    );
  });

  it('assertAllowed allows a hostname that resolves only to public IPs', async () => {
    const lookup = stubLookup({ 'example.com': [{ address: '93.184.216.34', family: 4 }] });
    const guard = new SsrfGuard(['example.com'], { lookup });
    await assert.doesNotReject(() => guard.assertAllowed('https://example.com/x'));
  });

  it('assertAllowed rejects when ANY resolved address is private (mixed A records)', async () => {
    const lookup = stubLookup({
      'rebind.example.com': [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    });
    const guard = new SsrfGuard(['rebind.example.com'], { lookup });
    await assert.rejects(
      () => guard.assertAllowed('https://rebind.example.com/x'),
      /resolves to blocked/
    );
  });

  it('assertAllowed rejects when a resolved IPv6 address is private', async () => {
    const lookup = stubLookup({ 'v6.example.com': [{ address: 'fd00::1', family: 6 }] });
    const guard = new SsrfGuard(['v6.example.com'], { lookup });
    await assert.rejects(
      () => guard.assertAllowed('https://v6.example.com/x'),
      /resolves to blocked/
    );
  });

  it('assertPublicHttps also resolves DNS and rejects a private resolved IP', async () => {
    const lookup = stubLookup({ 'cdn.evil.example': [{ address: '127.0.0.1', family: 4 }] });
    const guard = new SsrfGuard([], { lookup });
    await assert.rejects(
      () => guard.assertPublicHttps('https://cdn.evil.example/r.json'),
      /resolves to blocked/
    );
  });

  it('isBlockedIp is a static helper covering bare (un-bracketed) IPv4 and IPv6', () => {
    assert.strictEqual(SsrfGuard.isBlockedIp('10.0.0.5'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('127.0.0.1'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('169.254.169.254'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('93.184.216.34'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('::1'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('fe80::1'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('fd00::1'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('2606:2800:220:1:248:1893:25c8:1946'), false);
  });

  // --- Reserved ranges that reach infrastructure but were not in the blocklist ---

  it('isBlockedIp blocks CGNAT 100.64.0.0/10 (Alibaba/OCI metadata, GKE ranges)', () => {
    assert.strictEqual(SsrfGuard.isBlockedIp('100.100.100.200'), true); // Alibaba metadata
    assert.strictEqual(SsrfGuard.isBlockedIp('100.64.0.1'), true); // first host in range
    assert.strictEqual(SsrfGuard.isBlockedIp('100.127.255.255'), true); // last host in range
    assert.strictEqual(SsrfGuard.isBlockedIp('100.80.1.1'), true);
    // Boundaries: these sit OUTSIDE the /10 and must stay reachable.
    assert.strictEqual(SsrfGuard.isBlockedIp('100.63.255.255'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('100.128.0.1'), false);
  });

  it('isBlockedIp blocks the IPv6 unspecified address :: (routes to loopback on Linux)', () => {
    assert.strictEqual(SsrfGuard.isBlockedIp('::'), true); // bare, as dns.lookup returns it
    assert.strictEqual(SsrfGuard.isBlockedIp('[::]'), true); // bracketed, as URL.hostname returns it
  });

  it('isBlockedIp blocks benchmarking, protocol-assignment, multicast and broadcast ranges', () => {
    assert.strictEqual(SsrfGuard.isBlockedIp('198.18.0.1'), true); // 198.18.0.0/15
    assert.strictEqual(SsrfGuard.isBlockedIp('198.19.255.255'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('192.0.0.1'), true); // 192.0.0.0/24
    assert.strictEqual(SsrfGuard.isBlockedIp('192.0.2.1'), true); // documentation
    assert.strictEqual(SsrfGuard.isBlockedIp('198.51.100.1'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('203.0.113.255'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('224.0.0.1'), true); // 224.0.0.0/4 multicast
    assert.strictEqual(SsrfGuard.isBlockedIp('239.255.255.255'), true);
    assert.strictEqual(SsrfGuard.isBlockedIp('255.255.255.255'), true); // limited broadcast
    assert.strictEqual(SsrfGuard.isBlockedIp('240.0.0.1'), true); // 240.0.0.0/4 reserved
    // Neighbours that must stay reachable.
    assert.strictEqual(SsrfGuard.isBlockedIp('198.17.255.255'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('198.20.0.1'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('192.0.1.1'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('192.0.3.1'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('198.51.101.1'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('203.0.112.1'), false);
    assert.strictEqual(SsrfGuard.isBlockedIp('223.255.255.255'), false);
  });

  it('isBlockedIp blocks the IPv6 documentation ranges', () => {
    for (const ip of ['2001:db8::1', '[2001:db8:1::1]', '2001:0DB8::1', '3fff::1', '3fff:fff::1'])
      assert.strictEqual(SsrfGuard.isBlockedIp(ip), true, ip);
    for (const ip of ['2001:db9::1', '2001:4860:4860::8888', '3fff:1000::1', '3ffe::1'])
      assert.strictEqual(SsrfGuard.isBlockedIp(ip), false, ip);
  });

  it('blocks the reserved range, the default GKE Service range and the Azure platform address', () => {
    for (const ip of [
      '240.0.0.1',
      '250.1.2.3',
      '255.255.255.255',
      '34.118.224.1',
      '34.118.239.255',
      '168.63.129.16',
    ])
      assert.strictEqual(SsrfGuard.isBlockedIp(ip), true, ip);
    for (const ip of ['34.118.223.255', '34.118.240.0', '223.255.255.255', '168.63.129.15'])
      assert.strictEqual(SsrfGuard.isBlockedIp(ip), false, ip);
  });

  it('isBlockedIp permits only IPv6 global unicast, without 6to4 and Teredo', () => {
    const blocked = [
      '::1',
      '::',
      'fe80::1',
      'febf::1',
      'fc00::1',
      'fd00::1',
      'fec0::1', // site-local
      'ff02::1', // multicast
      '::ffff:8.8.8.8',
      '64:ff9b::7f00:1',
      '64:ff9b:1::1', // NAT64 for a local network
      '2002:a00:1::1', // 6to4, embeds 10.0.0.1
      '2001::1', // Teredo
      '2001:0:1::1',
    ];
    const permitted = ['2606:4700:4700::1111', '2a00:1450:4001:81b::200e', '2001:4860:4860::8888'];
    for (const ip of [...blocked, ...permitted])
      for (const form of [ip, `[${ip}]`])
        assert.strictEqual(SsrfGuard.isBlockedIp(form), blocked.includes(ip), form);
  });

  it('isBlockedIp blocks the NAT64 well-known prefix 64:ff9b::/96', () => {
    assert.strictEqual(SsrfGuard.isBlockedIp('64:ff9b::7f00:1'), true); // embeds 127.0.0.1
    assert.strictEqual(SsrfGuard.isBlockedIp('[64:ff9b::a9fe:a9fe]'), true); // embeds 169.254.169.254
  });

  // --- Self-allowlisting: the allowlist is built FROM the manifest ---
  //
  // ManifestParser._collectHosts derives allowedHosts from raw.baseUrl, so a
  // manifest author picks their own allowlist. The blocklist is therefore the
  // only real boundary, and it must win regardless of what the manifest asked
  // for. The pre-existing "order invariant" case above pins that ordering for
  // 127.0.0.1; these pin it for the ranges that were missing from the
  // blocklist, which is where a self-allowlisting manifest actually got out.

  it('a manifest cannot self-allowlist a CGNAT metadata address via baseUrl', async () => {
    const g = new SsrfGuard(['100.100.100.200'], { lookup: echoLookup });
    await assert.rejects(
      () => g.assertAllowed('https://100.100.100.200/latest/meta-data'),
      /blocked IP/
    );
  });

  it('a manifest cannot self-allowlist the unspecified address [::]', async () => {
    const g = new SsrfGuard(['[::]'], { lookup: echoLookup });
    await assert.rejects(() => g.assertAllowed('https://[::]:80/x'), /blocked IP/);
  });

  // --- DNS resolution failures must not fail open ---

  const noWait = async () => {};

  function throwingLookup(code) {
    return async () => {
      const e = new Error(`stub: ${code}`);
      e.code = code;
      throw e;
    };
  }

  it('assertAllowed fails CLOSED when the resolver returns a temporary failure', async () => {
    const g = new SsrfGuard(['api.example.com'], {
      lookup: throwingLookup('EAI_AGAIN'),
      sleep: noWait,
    });
    await assert.rejects(
      () => g.assertAllowed('https://api.example.com/x'),
      /could not be resolved/
    );
  });

  it('assertAllowed fails CLOSED on a resolver SERVFAIL or timeout', async () => {
    const servfail = new SsrfGuard(['api.example.com'], {
      lookup: throwingLookup('ESERVFAIL'),
      sleep: noWait,
    });
    await assert.rejects(
      () => servfail.assertAllowed('https://api.example.com/x'),
      /could not be resolved/
    );
    const timeout = new SsrfGuard(['api.example.com'], {
      lookup: throwingLookup('ETIMEOUT'),
      sleep: noWait,
    });
    await assert.rejects(
      () => timeout.assertAllowed('https://api.example.com/x'),
      /could not be resolved/
    );
  });

  it('assertPublicHttps also fails CLOSED on a temporary resolver failure', async () => {
    const g = new SsrfGuard([], { lookup: throwingLookup('EAI_AGAIN'), sleep: noWait });
    await assert.rejects(
      () => g.assertPublicHttps('https://cdn.example/r.json'),
      /could not be resolved/
    );
  });

  // Short link resolution remembers a refusal instead of asking again on every run
  it('assertPublicHttps marks refusals, but not a lookup that did not answer', async () => {
    const lookup = stubLookup({ 'cdn.evil.example': [{ address: '10.0.0.5', family: 4 }] });
    const g = new SsrfGuard([], { lookup });
    const refusals = ['http://cdn.example/r', 'https://192.0.0.8/r', 'https://cdn.evil.example/r'];
    for (const url of refusals) {
      await assert.rejects(
        () => g.assertPublicHttps(url),
        err => err.isRefusal === true
      );
    }

    const flaky = new SsrfGuard([], { lookup: throwingLookup('EAI_AGAIN'), sleep: noWait });
    await assert.rejects(
      () => flaky.assertPublicHttps('https://cdn.example/r'),
      err => err.isRefusal === undefined
    );
  });

  // The guard runs before the request, outside its retries, so one resolver hiccup failed
  // the account although the fetch itself would have asked again.
  it('asks a resolver that did not answer again before failing closed', async () => {
    let calls = 0;
    const flaky = async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('temporary'), { code: 'EAI_AGAIN' });
      return [{ address: '93.184.216.34', family: 4 }];
    };
    const g = new SsrfGuard(['api.example.com'], { lookup: flaky, sleep: noWait });

    await assert.doesNotReject(() => g.assertAllowed('https://api.example.com/x'));
    assert.strictEqual(calls, 3);
  });

  it('a genuinely non-existent name stays tolerated (fetch reports the DNS error)', async () => {
    // NXDOMAIN/ENODATA prove there is no address to connect to, so there is
    // nothing to block; letting fetch surface its own clearer error is kept.
    const nx = new SsrfGuard(['gone.example.com'], { lookup: throwingLookup('ENOTFOUND') });
    await assert.doesNotReject(() => nx.assertAllowed('https://gone.example.com/x'));
    const nodata = new SsrfGuard(['gone.example.com'], { lookup: throwingLookup('ENODATA') });
    await assert.doesNotReject(() => nodata.assertAllowed('https://gone.example.com/x'));
  });
});

describe('SsrfGuard and plain HTTP', () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  const guard = new SsrfGuard(['tracker.example.com', '93.184.216.7', 'api.example.com'], {
    plainHttpHosts: ['tracker.example.com', '93.184.216.7'],
    lookup: publicLookup,
  });
  const cannotSend = address =>
    `Cannot send a request to ${address}: the address must use https://, unless the connector's manifest writes it with http://.`;
  const refusedWith = message => ({ message, isRefusal: true });

  it('allows http for a host that the manifest writes with http://', async () => {
    for (const url of [
      'http://tracker.example.com/x',
      'http://93.184.216.7:8080/x',
      'HTTP://Tracker.Example.COM./x',
    ])
      await assert.doesNotReject(() => guard.assertAllowed(url), url);
  });

  it('still allows https for that host', async () => {
    await assert.doesNotReject(() => guard.assertAllowed('https://tracker.example.com/x'));
  });

  it('refuses http for any other host of the manifest', async () => {
    await assert.rejects(
      () => guard.assertAllowed('http://api.example.com:81/x?key=1'),
      refusedWith(cannotSend('http://api.example.com:81'))
    );
  });

  it('refuses every scheme other than http and https', async () => {
    for (const [url, address] of [
      ['ftp://user:key@tracker.example.com/x', 'ftp://tracker.example.com'],
      ['file:///etc/passwd', 'file://'],
      ['data:text/plain,x', 'data://'],
    ]) {
      const refused = refusedWith(cannotSend(address));
      await assert.rejects(() => guard.assertAllowed(url), refused);
      await assert.rejects(() => guard.assertPublicHttps(url), refused);
    }
  });

  it('refuses http to a host outside the manifest', async () => {
    await assert.rejects(
      () => guard.assertAllowed('http://evil.example/x'),
      refusedWith(cannotSend('http://evil.example'))
    );
  });

  // A built-in connector resolves short links through the guard, and it has no manifest.
  it('does not name the manifest when the guard has no plain HTTP host', async () => {
    const httpsOnly = new SsrfGuard(['api.example.com'], { lookup: publicLookup });
    const refused = refusedWith(
      'Cannot send a request to http://api.example.com: the address must use https://.'
    );
    await assert.rejects(() => httpsOnly.assertAllowed('http://api.example.com/x'), refused);
    await assert.rejects(() => httpsOnly.assertPublicHttps('http://api.example.com/x'), refused);
  });

  it('refuses http to a blocked address of a plain HTTP host', async () => {
    const hosts = ['tracker.example.com', '169.254.169.254'];
    const rebound = new SsrfGuard(hosts, {
      plainHttpHosts: hosts,
      lookup: async () => [{ address: '169.254.169.254', family: 4 }],
    });
    await assert.rejects(
      () => rebound.assertAllowed('http://tracker.example.com/x'),
      /resolves to blocked address/
    );
    await assert.rejects(
      () => rebound.assertAllowed('http://169.254.169.254/latest/meta-data'),
      /blocked IP/
    );
    await assert.rejects(
      () => rebound.assertPublicHttps('http://169.254.169.254/latest/meta-data'),
      /blocked IP/
    );
  });

  it('assertPublicHttps allows http only for a plain HTTP host', async () => {
    await assert.doesNotReject(() => guard.assertPublicHttps('http://tracker.example.com/r.json'));
    await assert.rejects(
      () => guard.assertPublicHttps('http://cdn.example/r.json'),
      refusedWith(cannotSend('http://cdn.example'))
    );
  });

  it('assertRedirect stops a hop from http to https on the same host', async () => {
    await assert.rejects(
      () =>
        guard.assertRedirect(
          'https://tracker.example.com/a?key=1',
          'http://tracker.example.com:8080/a?key=1'
        ),
      refusedWith(
        'The API redirects http://tracker.example.com:8080 to https://tracker.example.com. ' +
          'Change the address in the connector to https://tracker.example.com.'
      )
    );
    await assert.rejects(
      () => guard.assertRedirect('https://tracker.example.com./a', 'http://tracker.example.com/a'),
      /^Error: The API redirects /
    );
  });

  it('assertRedirect refuses a hop from https to http, also to a plain HTTP host', async () => {
    await assert.rejects(
      () =>
        guard.assertRedirect(
          'http://tracker.example.com:8080/a?key=1',
          'https://api.example.com:8443/a?key=1'
        ),
      refusedWith(
        'The API at https://api.example.com:8443 gave the address http://tracker.example.com:8080. ' +
          'A connector that uses HTTPS does not send requests over HTTP.'
      )
    );
  });

  // An address that an API returns arrives as it is, and the URL parser drops these characters.
  it('assertNotDowngraded sees http behind the characters that a URL parser drops', () => {
    for (const url of [' http://tracker.example.com/a', 'ht\ntp://tracker.example.com/a'])
      assert.throws(
        () => guard.assertNotDowngraded(url, 'https://tracker.example.com/a'),
        /gave the address http:\/\/tracker\.example\.com\./
      );
  });

  it('assertNotDowngraded refuses http when it cannot tell what gave the address', () => {
    for (const from of [undefined, 'not a url'])
      assert.throws(
        () => guard.assertNotDowngraded('http://tracker.example.com/a', from),
        /invalid URL/
      );
  });

  it('assertRedirect accepts http to http, https to https, and http to https on another allowed host', async () => {
    for (const [next, from] of [
      ['http://93.184.216.7/b', 'http://tracker.example.com/a'],
      ['https://api.example.com/b', 'https://tracker.example.com/a'],
      ['https://api.example.com/b', 'http://tracker.example.com/a'],
    ])
      await assert.doesNotReject(() => guard.assertRedirect(next, from), `${from} to ${next}`);
  });

  it('assertRedirect checks the next address as assertAllowed does', async () => {
    await assert.rejects(
      () => guard.assertRedirect('https://evil.example/b', 'https://api.example.com/a'),
      /host "evil\.example" is not allowed/
    );
    await assert.rejects(
      () => guard.assertRedirect('http://api.example.com/b', 'http://tracker.example.com/a'),
      refusedWith(cannotSend('http://api.example.com'))
    );
  });

  it('assertRedirect refuses an allowed address when it does not get the previous one', async () => {
    for (const next of ['http://tracker.example.com/a', 'https://tracker.example.com/a'])
      await assert.rejects(() => guard.assertRedirect(next), /invalid URL/);
  });
});

// `fetch` resolves the host again after assertAllowed, so only a check inside its own lookup
// sees the address that the socket gets.
describe('SsrfGuard when the connection opens', () => {
  const PUBLIC = { address: '93.184.216.34', family: 4 };
  const LOOPBACK = { address: '127.0.0.1', family: 4 };
  let server;
  let port;
  let requests;

  before(async () => {
    server = http.createServer((req, res) => {
      requests += 1;
      res.end(req.headers.host);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  after(() => {
    server.close();
    server.closeAllConnections();
  });
  beforeEach(() => {
    requests = 0;
  });

  const guardWith = lookup => new SsrfGuard(['rebind.test'], { lookup });
  const fetchThrough = async guard =>
    fetch(`http://rebind.test:${port}/`, { dispatcher: await guard.dispatcher() });

  it('refuses at connect time a host that resolved public during the check', async () => {
    const answers = [[PUBLIC], [LOOPBACK]];
    const guard = guardWith(async () => answers.shift());
    await guard.assertAllowed('https://rebind.test/x');
    await assert.rejects(
      () => fetchThrough(guard),
      err =>
        err.cause.isRefusal === true &&
        /rebind\.test" resolves to blocked address "127\.0\.0\.1"/.test(err.cause.message)
    );
    assert.strictEqual(requests, 0);
  });

  it('refuses at connect time when only one of the addresses is blocked', async () => {
    const guard = guardWith(async () => [PUBLIC, { address: '10.0.0.5', family: 4 }]);
    await assert.rejects(
      () => fetchThrough(guard),
      err => /resolves to blocked address "10\.0\.0\.5"/.test(err.cause.message)
    );
    assert.strictEqual(requests, 0);
  });

  it('refuses at connect time a host that did not exist during the check', async () => {
    let calls = 0;
    const guard = guardWith(async () => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('no such host'), { code: 'ENOTFOUND' });
      return [LOOPBACK];
    });
    await guard.assertAllowed('https://rebind.test/x');
    await assert.rejects(
      () => fetchThrough(guard),
      err => /resolves to blocked address "127\.0\.0\.1"/.test(err.cause.message)
    );
    assert.strictEqual(requests, 0);
  });

  it('connects to the address that it checked', async t => {
    // The local server is on a blocked address, so the block list is off for this request.
    const checked = t.mock.method(SsrfGuard, 'isBlockedIp', () => false);
    const response = await fetchThrough(guardWith(async () => [LOOPBACK]));
    assert.strictEqual(await response.text(), `rebind.test:${port}`);
    assert.deepStrictEqual(
      checked.mock.calls.map(call => call.arguments),
      [['127.0.0.1']]
    );
    assert.strictEqual(requests, 1);
  });

  // Without ADDRCONFIG a host with IPv4 only gets IPv6 answers, and Node then gives the IPv4
  // attempt 250 ms.
  it('gives the resolver the options that Node passes', async t => {
    t.mock.method(SsrfGuard, 'isBlockedIp', () => false);
    let seen;
    const response = await fetchThrough(
      guardWith(async (host, options) => {
        seen = options;
        return [LOOPBACK];
      })
    );
    await response.text();
    assert.strictEqual(typeof seen?.hints, 'number');
  });

  it('asks the system resolver with those options, for all addresses', async () => {
    const { lookup } = new SsrfGuard([]);
    for (const family of [4, 6]) {
      // A machine can have no IPv6 record for localhost.
      const addresses = await lookup('localhost', { family, all: false }).catch(() => []);
      assert.ok(Array.isArray(addresses));
      assert.ok(
        addresses.every(address => address.family === family),
        `family ${family}: ${JSON.stringify(addresses)}`
      );
    }
  });

  it('serves a lookup that asks for one address', async t => {
    t.mock.method(SsrfGuard, 'isBlockedIp', () => false);
    const autoSelectFamily = net.getDefaultAutoSelectFamily();
    net.setDefaultAutoSelectFamily(false);
    try {
      const response = await fetchThrough(guardWith(async () => [LOOPBACK]));
      assert.strictEqual(await response.text(), `rebind.test:${port}`);
    } finally {
      net.setDefaultAutoSelectFamily(autoSelectFamily);
    }
  });

  it('passes a resolver error to the request', async () => {
    const guard = guardWith(async () => {
      throw Object.assign(new Error('temporary'), { code: 'EAI_AGAIN' });
    });
    await assert.rejects(
      () => fetchThrough(guard),
      err => err.cause.code === 'EAI_AGAIN' && err.cause.isRefusal === undefined
    );
    assert.strictEqual(requests, 0);
  });

  // node:net throws outside the request on an empty list, and the request then never ends.
  it('fails the request when the resolver gives no address', { timeout: 5000 }, async () => {
    await assert.rejects(
      () => fetchThrough(guardWith(async () => [])),
      err => /host "rebind\.test" has no address/.test(err.cause.message)
    );
  });

  it('gives no dispatcher when local egress is allowed outside production', () =>
    withEnvRestore(async () => {
      process.env.OW_ALLOW_LOCAL_EGRESS = '1';
      delete process.env.NODE_ENV;
      const guard = guardWith(async () => [LOOPBACK]);
      assert.strictEqual(await guard.dispatcher(), undefined);
      process.env.NODE_ENV = 'production';
      assert.ok(await guard.dispatcher(), 'production ignores the switch');
    }));
});

// --- OW_ALLOW_LOCAL_EGRESS gate ---

const stubLookupLocal = async () => [{ address: '127.0.0.1', family: 4 }];

test('OW_ALLOW_LOCAL_EGRESS off: http+localhost still blocked', async () => {
  delete process.env.OW_ALLOW_LOCAL_EGRESS;
  const guard = new SsrfGuard(['localhost'], { lookup: stubLookupLocal });
  await assert.rejects(() => guard.assertAllowed('http://localhost:3000/x'), /https/);
  await assert.rejects(() => guard.assertAllowed('https://localhost:3000/x'), /blocked IP\/host/);
});

test('OW_ALLOW_LOCAL_EGRESS on: allowlisted http+localhost passes', async () => {
  process.env.OW_ALLOW_LOCAL_EGRESS = '1';
  try {
    const guard = new SsrfGuard(['localhost'], { lookup: stubLookupLocal });
    await guard.assertAllowed('http://localhost:3000/x'); // must not throw
  } finally {
    delete process.env.OW_ALLOW_LOCAL_EGRESS;
  }
});

test('OW_ALLOW_LOCAL_EGRESS on: non-allowlisted host still blocked', async () => {
  process.env.OW_ALLOW_LOCAL_EGRESS = '1';
  try {
    const guard = new SsrfGuard(['localhost'], { lookup: stubLookupLocal });
    await assert.rejects(() => guard.assertAllowed('http://evil.internal:3000/x'), /not allowed/);
  } finally {
    delete process.env.OW_ALLOW_LOCAL_EGRESS;
  }
});

test('OW_ALLOW_LOCAL_EGRESS on: assertPublicHttps relaxed for localhost', async () => {
  process.env.OW_ALLOW_LOCAL_EGRESS = '1';
  try {
    const guard = new SsrfGuard([], { lookup: stubLookupLocal });
    await guard.assertPublicHttps('http://localhost:9999/download'); // must not throw
  } finally {
    delete process.env.OW_ALLOW_LOCAL_EGRESS;
  }
});

// --- OW_ALLOW_LOCAL_EGRESS refused in production (defense-in-depth) ---
//
// Save/restore BOTH env vars around every case below (try/finally) so a
// thrown assertion never leaks OW_ALLOW_LOCAL_EGRESS or NODE_ENV into a
// sibling test — including restoring to "unset" rather than "" when the var
// was not previously set.

function withEnvRestore(fn) {
  const prevFlag = process.env.OW_ALLOW_LOCAL_EGRESS;
  const prevNodeEnv = process.env.NODE_ENV;
  return fn().finally(() => {
    if (prevFlag === undefined) delete process.env.OW_ALLOW_LOCAL_EGRESS;
    else process.env.OW_ALLOW_LOCAL_EGRESS = prevFlag;
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = prevNodeEnv;
  });
}

test('OW_ALLOW_LOCAL_EGRESS on + NODE_ENV=production: flag is refused, allowlisted http+localhost still blocked', () =>
  withEnvRestore(async () => {
    process.env.OW_ALLOW_LOCAL_EGRESS = '1';
    process.env.NODE_ENV = 'production';
    const guard = new SsrfGuard(['localhost'], { lookup: stubLookupLocal });
    // Same assertions as the "off" case above — in production the flag must
    // behave exactly as if it were never set.
    await assert.rejects(() => guard.assertAllowed('http://localhost:3000/x'), /https/);
    await assert.rejects(() => guard.assertAllowed('https://localhost:3000/x'), /blocked IP\/host/);
  }));

test('OW_ALLOW_LOCAL_EGRESS on + NODE_ENV=production: assertPublicHttps also refuses the flag', () =>
  withEnvRestore(async () => {
    process.env.OW_ALLOW_LOCAL_EGRESS = '1';
    process.env.NODE_ENV = 'production';
    const guard = new SsrfGuard([], { lookup: stubLookupLocal });
    await assert.rejects(() => guard.assertPublicHttps('http://localhost:9999/download'), /https/);
  }));

test('OW_ALLOW_LOCAL_EGRESS on + NODE_ENV explicitly non-production: flag is still honored', () =>
  withEnvRestore(async () => {
    process.env.OW_ALLOW_LOCAL_EGRESS = '1';
    process.env.NODE_ENV = 'development';
    const guard = new SsrfGuard(['localhost'], { lookup: stubLookupLocal });
    await guard.assertAllowed('http://localhost:3000/x'); // must not throw
  }));

test('OW_ALLOW_LOCAL_EGRESS on + NODE_ENV unset: flag is still honored (matches pre-existing behavior)', () =>
  withEnvRestore(async () => {
    process.env.OW_ALLOW_LOCAL_EGRESS = '1';
    delete process.env.NODE_ENV;
    const guard = new SsrfGuard(['localhost'], { lookup: stubLookupLocal });
    await guard.assertAllowed('http://localhost:3000/x'); // must not throw
  }));
