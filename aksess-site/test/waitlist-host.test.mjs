// What the Worker does on waitlist.getaksess.com now that the waitlist is
// closed. No network: fetch and the asset binding are fakes.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import worker from '../src/worker.js';
import { unsubscribeUrl } from '../src/unsubscribe-token.js';

const HOST = 'https://waitlist.getaksess.com';

let resendCalls = [];
globalThis.fetch = async (url, init = {}) => {
  resendCalls.push({ url: String(url), method: init.method, body: init.body && JSON.parse(init.body) });
  return new Response('{}', { status: 200 });
};

let assetPaths = [];
const env = {
  RESEND_API_KEY: 're_fake_key_for_tests',
  UNSUBSCRIBE_SECRET: 'fake-unsubscribe-secret',
  ASSETS: {
    async fetch(request) {
      const { pathname } = new URL(request.url);
      assetPaths.push(pathname);
      return pathname === '/email/hero.jpg'
        ? new Response('jpeg bytes', { headers: { 'Content-Type': 'image/jpeg' } })
        : new Response(null, { status: 404 });
    },
  },
};

async function call(path, init) {
  resendCalls = [];
  assetPaths = [];
  return worker.fetch(new Request(HOST + path, init), env, {});
}

const link = async () => {
  const u = new URL(await unsubscribeUrl('ada@example.com', env));
  return u.pathname + u.search;
};

test('GET /api/unsubscribe shows the page and unsubscribes nobody', async () => {
  const r = await call(await link(), { headers: { Accept: 'text/html' } });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Unsubscribing…/);
  assert.equal(resendCalls.length, 0);
});

test('POST /api/unsubscribe (one-click) unsubscribes', async () => {
  const r = await call(await link(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'List-Unsubscribe=One-Click',
  });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
  assert.deepEqual(resendCalls.map((c) => [c.method, c.body]), [['PATCH', { unsubscribed: true }]]);
});

test('/email/* is served from the static files', async () => {
  const r = await call('/email/hero.jpg');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(assetPaths, ['/email/hero.jpg']);
});

test('a missing /email/ file is a 404, not a redirect', async () => {
  assert.equal((await call('/email/nope.png')).status, 404);
});

test('/api/subscribe is 410 on every host and method and never reaches Resend', async () => {
  const attempts = [
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"new@example.com"}' },
    { method: 'GET' },
    { method: 'OPTIONS' },
  ];
  const hosts = [HOST, 'https://aksess-coming-soon.example.workers.dev', 'https://getaksess.com', 'http://127.0.0.1:8787'];
  for (const host of hosts) {
    for (const init of attempts) {
      resendCalls = [];
      const r = await worker.fetch(new Request(`${host}/api/subscribe`, init), env, {});
      assert.equal(r.status, 410, `${init.method} ${host}`);
      assert.match((await r.json()).error, /waitlist is closed/);
      assert.equal(resendCalls.length, 0);
    }
  }
});

test('every other path is a 301 to the main site: path dropped, query kept', async () => {
  const cases = [
    ['/', 'https://getaksess.com/'],
    ['/index.html', 'https://getaksess.com/'],
    ['/some/deep/page', 'https://getaksess.com/'],
    ['/?utm_source=ig&ref=a%20b', 'https://getaksess.com/?utm_source=ig&ref=a%20b'],
    ['/join?x=1', 'https://getaksess.com/?x=1'],
    ['/api/', 'https://getaksess.com/'],
    ['/api/unsubscribe/extra', 'https://getaksess.com/'],
    ['/email', 'https://getaksess.com/'],
  ];
  for (const [path, to] of cases) {
    const r = await call(path);
    assert.equal(r.status, 301, path);
    assert.equal(r.headers.get('location'), to, path);
  }
});

test('other hosts are not redirected', async () => {
  const r = await worker.fetch(new Request('http://127.0.0.1:8787/email/hero.jpg'), env, {});
  assert.equal(r.status, 200);
});
