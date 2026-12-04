import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createProxiedFetch, proxyUrlFromEnv, describeProxy } from '../src/core/proxy.js';

test('sin proxy usa el fetch normal', () => {
  assert.equal(createProxiedFetch(null), fetch);
  assert.equal(proxyUrlFromEnv({}), null);
  assert.equal(proxyUrlFromEnv({ FIXIE_URL: 'http://a:b@x.com:80' }), 'http://a:b@x.com:80');
  assert.equal(describeProxy('http://fixie:clave@velodrome.usefixie.com:80'), 'velodrome.usefixie.com');
});

test('con proxy, la llamada pasa por el proxy', async () => {
  const destino = http.createServer((req, res) => res.end(JSON.stringify({ ok: true, path: req.url })));
  await new Promise((r) => destino.listen(0, '127.0.0.1', r));
  let pasoPorProxy = 0;
  const proxy = http.createServer();
  proxy.on('connect', (req, socket, head) => {
    pasoPorProxy++;
    const [host, port] = req.url.split(':');
    const up = net.connect(Number(port), host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      up.write(head); up.pipe(socket); socket.pipe(up);
    });
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  try {
    const f = createProxiedFetch(`http://usuario:clave@127.0.0.1:${proxy.address().port}`);
    const res = await f(`http://127.0.0.1:${destino.address().port}/orders/1`, { method: 'GET' });
    assert.deepEqual(await res.json(), { ok: true, path: '/orders/1' });
    assert.equal(pasoPorProxy, 1);
  } finally {
    destino.close(); proxy.close();
  }
});
