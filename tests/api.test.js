const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { loadConfig } = require('../src/config');
const { createStore } = require('../src/db');
const { createApp } = require('../src/app');

class TestClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  #storeCookies(headers) {
    const raw = headers.getSetCookie ? headers.getSetCookie() : [];
    for (const entry of raw) {
      const [pair] = entry.split(';');
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (!value) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  #cookieHeader() {
    if (this.cookies.size === 0) return '';
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async request(method, urlPath, body) {
    const headers = {};
    const cookie = this.#cookieHeader();
    if (cookie) headers.Cookie = cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    this.#storeCookies(res.headers);
    const data = await res.json().catch(() => null);
    return { status: res.status, data, headers: res.headers };
  }

  async uploadImage(urlPath, mimeType, buffer) {
    const headers = { 'Content-Type': mimeType };
    const cookie = this.#cookieHeader();
    if (cookie) headers.Cookie = cookie;
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method: 'POST',
      headers,
      body: buffer
    });
    this.#storeCookies(res.headers);
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }
}

async function withServer(fn, configOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-api-'));
  const config = {
    ...loadConfig(),
    sqlitePath: path.join(dir, 'api.db'),
    maxAuthAttempts: 4,
    ...configOverrides
  };
  const store = await createStore(config);
  const app = createApp({ store, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminSlug = await app.locals.getAdminSlug();
    await fn(baseUrl, { adminSlug, store, config });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('hides admin endpoints on /admin, omits admin metadata from /api/state, and throttles probing', async () => {
  await withServer(
    async (baseUrl, { adminSlug }) => {
      assert.ok(adminSlug && !adminSlug.toLowerCase().includes('admin'));

      const probePaths = [
        '/admin',
        '/admin/',
        '/api/admin/login',
        '/api/admin/setup',
        '/api/admin/state'
      ];
      for (let i = 0; i < probePaths.length; i += 1) {
        const method = probePaths[i].includes('/login') || probePaths[i].includes('/setup') ? 'POST' : 'GET';
        const res = await fetch(`${baseUrl}${probePaths[i]}`, {
          method,
          headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
          body: method === 'POST' ? '{}' : undefined
        });
        assert.equal(res.status, 404, `${probePaths[i]} should return 404`);
      }

      const flood = await fetch(`${baseUrl}/wp-admin`);
      assert.equal(flood.status, 429);
      assert.ok(Number(flood.headers.get('retry-after')) >= 1);

      const publicState = await new TestClient(baseUrl).request('GET', '/api/state');
      assert.equal(publicState.status, 200);
      assert.equal('hasAdminPasscode' in publicState.data.settings, false);
      assert.equal('isAdmin' in publicState.data.session, false);
      assert.equal(JSON.stringify(publicState.data).includes(adminSlug), false);

      const homeHtml = await (await fetch(`${baseUrl}/`)).text();
      assert.equal(homeHtml.includes(adminSlug), false);

      const secretRes = await fetch(`${baseUrl}/${encodeURIComponent(adminSlug)}`);
      assert.equal(secretRes.status, 200);
      assert.match(secretRes.headers.get('cache-control') || '', /no-store/i);
      assert.match(secretRes.headers.get('x-robots-tag') || '', /noindex/i);
    },
    { maxProbeRequestsPerIp: 5 }
  );
});

test('enforces strong organizer password, progressive brute-force lockout, and ignores spoofed X-Forwarded-For', async () => {
  await withServer(
    async (baseUrl, { adminSlug }) => {
      const organizer = new TestClient(baseUrl);
      for (const weak of ['1234', 'santa2026', 'NoSymbol123', 'With Space1!']) {
        const bad = await organizer.request('POST', `/api/${adminSlug}/setup`, {
          title: 'Группа',
          budget: '5000',
          eventDate: '28 декабря',
          passcode: weak
        });
        assert.equal(bad.status, 400);
      }

      const setup = await organizer.request('POST', `/api/${adminSlug}/setup`, {
        title: 'Группа',
        budget: '5000',
        eventDate: '28 декабря',
        passcode: 'Santa#Class2026!'
      });
      assert.equal(setup.status, 201);

      const logout = await organizer.request('POST', `/api/${adminSlug}/logout`, {});
      assert.equal(logout.status, 200);

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const res = await fetch(`${baseUrl}/api/${adminSlug}/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': `198.51.100.${attempt}`
          },
          body: JSON.stringify({ passcode: `WrongPass#${attempt}` })
        });
        assert.equal(res.status, attempt < 3 ? 401 : 429);
      }

      const locked = await fetch(`${baseUrl}/api/${adminSlug}/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': '203.0.113.99'
        },
        body: JSON.stringify({ passcode: 'Santa#Class2026!' })
      });
      assert.equal(locked.status, 429);
      assert.ok(Number(locked.headers.get('retry-after')) >= 1);
    },
    { maxAdminAuthRequestsPerIp: 25, maxAdminAuthRequestsGlobal: 50, trustProxy: false }
  );
});

test('never draws self for Алексей or any classmate across repeated API draw/reset cycles', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const names = ['Алексей', 'Ольга', 'Дмитрий', 'Павел', 'Мария', 'Кирилл'];
    const players = [];
    for (const name of names) {
      const client = new TestClient(baseUrl);
      const reg = await client.request('POST', '/api/auth/register', { name, confirmed: true });
      assert.equal(reg.status, 201);
      players.push({ name, id: reg.data.participant.id, client });
    }

    const organizer = players[0].client;
    const setup = await organizer.request('POST', `/api/${adminSlug}/setup`, {
      title: '11 класс',
      budget: '7500',
      eventDate: '28 декабря',
      passcode: 'Santa#Group2026!'
    });
    assert.equal(setup.status, 201);

    for (let round = 0; round < 15; round += 1) {
      const draw = await organizer.request('POST', `/api/${adminSlug}/draw`, {});
      assert.equal(draw.status, 200);

      const seenTargets = new Set();
      for (const player of players) {
        const me = await player.client.request('GET', '/api/me');
        assert.equal(me.status, 200);
        assert.ok(me.data.target);
        assert.notEqual(me.data.target.id, player.id);
        assert.notEqual(me.data.target.name, player.name);
        if (player.name === 'Алексей') {
          assert.notEqual(me.data.target.name, 'Алексей');
        }
        seenTargets.add(me.data.target.id);
      }
      assert.equal(seenTargets.size, players.length);

      const reset = await organizer.request('POST', `/api/${adminSlug}/draw/reset`, {});
      assert.equal(reset.status, 200);
    }
  });
});

test('class flow: register by name, upload photo, build wishlist, browse classmates, draw, and reveal', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const alexey = new TestClient(baseUrl);
    const marina = new TestClient(baseUrl);
    const timur = new TestClient(baseUrl);
    const dana = new TestClient(baseUrl);

    // 1. Register simply by typing a name
    const r1 = await alexey.request('POST', '/api/auth/register', { name: 'Алексей' });
    assert.equal(r1.status, 201);
    assert.match(r1.data.accessCode, /^[A-Z0-9]{6}$/);

    const r2 = await marina.request('POST', '/api/auth/register', { name: 'Марина Ким' });
    const r3 = await timur.request('POST', '/api/auth/register', { name: 'Тимур' });
    const r4 = await dana.request('POST', '/api/auth/register', { name: 'Дана' });
    assert.equal(r2.status, 201);
    assert.equal(r3.status, 201);
    assert.equal(r4.status, 201);

    // Duplicate name rejected cleanly
    const dup = await new TestClient(baseUrl).request('POST', '/api/auth/register', {
      name: 'марина ким'
    });
    assert.equal(dup.status, 409);

    // Logout is disabled so students stay in their profile
    const logoutBlocked = await alexey.request('POST', '/api/auth/logout', {});
    assert.equal(logoutBlocked.status, 403);

    // 2. Marina uploads a PNG product photo and adds multiple wishlist items
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const upload = await marina.uploadImage('/api/media', 'image/png', fakePng);
    assert.equal(upload.status, 201);

    const badUpload = await marina.uploadImage(
      '/api/media',
      'image/png',
      Buffer.from('<svg>xss</svg>')
    );
    assert.equal(badUpload.status, 400);

    const w1 = await marina.request('POST', '/api/wishlist', {
      title: 'Беспроводные наушники',
      imageUrl: upload.data.url,
      url: 'kaspi.kz/shop/p/sony-123',
      description: 'Белые или бежевые'
    });
    assert.equal(w1.status, 201);

    const w2 = await marina.request('POST', '/api/wishlist', {
      title: 'Книга по дизайну',
      description: 'В мягкой обложке'
    });
    assert.equal(w2.status, 201);

    // Served photo has strict nosniff + png content-type
    const imgRes = await fetch(`${baseUrl}${upload.data.url}`);
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/png');
    assert.equal(imgRes.headers.get('x-content-type-options'), 'nosniff');

    // 3. Alexey opens "Список учеников" and clicks Marina to see her full wishlist
    const roster = await alexey.request('GET', '/api/participants');
    assert.equal(roster.status, 200);
    assert.equal(roster.data.participants.length, 4);
    const marinaSummary = roster.data.participants.find((p) => p.name === 'Марина Ким');
    assert.equal(marinaSummary.wishCount, 2);
    assert.deepEqual(marinaSummary.previewImages, [upload.data.url]);

    const marinaProfile = await alexey.request('GET', `/api/participants/${marinaSummary.id}`);
    assert.equal(marinaProfile.status, 200);
    assert.equal(marinaProfile.data.wishlist.length, 2);
    assert.equal(marinaProfile.data.wishlist[0].title, 'Беспроводные наушники');
    assert.equal('recipientId' in marinaProfile.data.participant, false);

    // 4. First-time organizer setup + draw
    const setup = await alexey.request('POST', `/api/${adminSlug}/setup`, {
      title: 'Группа · Тайный Санта',
      budget: 'до 5000 ₸',
      eventDate: '28 декабря',
      passcode: 'Santa#Group2026!'
    });
    assert.equal(setup.status, 201);

    const draw = await alexey.request('POST', `/api/${adminSlug}/draw`);
    assert.equal(draw.status, 200);
    assert.equal(draw.data.participantCount, 4);
    assert.equal('pairs' in draw.data, false);

    // 5. Everyone checks who they got; Marina adds a 3rd wish AFTER draw and her Santa sees it
    const players = [
      { name: 'Алексей', client: alexey },
      { name: 'Марина Ким', client: marina },
      { name: 'Тимур', client: timur },
      { name: 'Дана', client: dana }
    ];
    const pairs = new Map();
    for (const p of players) {
      const me = await p.client.request('GET', '/api/me');
      assert.equal(me.status, 200);
      assert.ok(me.data.target);
      assert.notEqual(me.data.target.name, p.name);
      pairs.set(p.name, me.data.target.name);
    }

    await marina.request('POST', '/api/wishlist', {
      title: 'Тёплый плед',
      description: 'Серый, мягкий'
    });
    const marinasSanta = players.find((p) => pairs.get(p.name) === 'Марина Ким');
    const santaMe = await marinasSanta.client.request('GET', '/api/me');
    assert.equal(santaMe.data.target.wishlist.length, 3);

    // 6. Login from another device using access code
    const newDevice = new TestClient(baseUrl);
    const login = await newDevice.request('POST', '/api/auth/login', {
      name: 'Алексей',
      accessCode: r1.data.accessCode
    });
    assert.equal(login.status, 200);
    assert.equal((await newDevice.request('GET', '/api/me')).data.participant.name, 'Алексей');
  }, { defaultRoster: [] });
});

test('serves SPA HTML and static assets cleanly', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const res = await fetch(`${baseUrl}/`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.match(await res.text(), /Тайный Санта/);
  });
});

test('persists multiple photos per wishlist item across create, update, and classmate view', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const owner = new TestClient(baseUrl);
    const viewer = new TestClient(baseUrl);

    const regOwner = await owner.request('POST', '/api/auth/register', { name: 'Дамир' });
    assert.equal(regOwner.status, 201);
    const regViewer = await viewer.request('POST', '/api/auth/register', { name: 'Алина' });
    assert.equal(regViewer.status, 201);

    const pngHeader = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52
    ]);
    const uploadRes = await owner.uploadImage('/api/media', 'image/png', pngHeader);
    assert.equal(uploadRes.status, 201);
    const uploadedUrl = uploadRes.data.url;

    const created = await owner.request('POST', '/api/wishlist', {
      title: 'Клавиатура Keychron',
      description: 'Механическая, линейные свитчи',
      url: 'https://ozon.ru/product/keychron-k2',
      images: [uploadedUrl, 'https://cdn.example.com/keychron-side.jpg']
    });
    assert.equal(created.status, 201);
    assert.deepEqual(created.data.item.images, [
      uploadedUrl,
      'https://cdn.example.com/keychron-side.jpg'
    ]);
    assert.equal(created.data.item.imageUrl, uploadedUrl);

    const updated = await owner.request('PATCH', `/api/wishlist/${created.data.item.id}`, {
      title: 'Клавиатура Keychron Q1',
      description: 'Обновлённое описание',
      url: 'https://ozon.ru/product/keychron-q1',
      images: [
        'https://cdn.example.com/q1-front.jpg',
        uploadedUrl,
        'https://cdn.example.com/q1-box.jpg'
      ]
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.item.images.length, 3);
    assert.equal(updated.data.item.imageUrl, 'https://cdn.example.com/q1-front.jpg');

    const profile = await viewer.request('GET', `/api/participants/${regOwner.data.participant.id}`);
    assert.equal(profile.status, 200);
    assert.equal(profile.data.wishlist.length, 1);
    assert.deepEqual(profile.data.wishlist[0].images, [
      'https://cdn.example.com/q1-front.jpg',
      uploadedUrl,
      'https://cdn.example.com/q1-box.jpg'
    ]);
  }, { defaultRoster: [] });
});

test('enforces class roster picker, confirmation, second-entry code check, and blocked logout', async () => {
  const defaultCfg = loadConfig();
  assert.deepEqual(defaultCfg.defaultRoster, []);
  assert.equal(defaultCfg.organizerName, '');

  await withServer(async (baseUrl, { adminSlug }) => {
    const guest = new TestClient(baseUrl);
    const stateBefore = await guest.request('GET', '/api/state');
    assert.equal(stateBefore.status, 200);
    assert.equal(stateBefore.data.settings.rosterMode, true);
    assert.equal(stateBefore.data.roster.length, 5);
    assert.equal(stateBefore.data.roster[0].name, 'Анна Сергеевна');
    assert.equal(stateBefore.data.roster[4].name, 'Никита');
    assert.ok(stateBefore.data.roster.every((m) => m.claimed === false));

    // Rejects arbitrary names not in the class roster
    const outsider = await guest.request('POST', '/api/auth/register', {
      name: 'Случайный Гость',
      confirmed: true
    });
    assert.equal(outsider.status, 403);

    // Rejects registration without explicit confirmation
    const unconfirmed = await guest.request('POST', '/api/auth/register', {
      name: 'Алексей'
    });
    assert.equal(unconfirmed.status, 400);

    // First-time confirmed entry works and assigns canonical roster spelling + personal code
    const alexey = new TestClient(baseUrl);
    const firstJoin = await alexey.request('POST', '/api/auth/register', {
      name: '  алексей ',
      confirmed: true
    });
    assert.equal(firstJoin.status, 201);
    assert.equal(firstJoin.data.participant.name, 'Алексей');
    assert.match(firstJoin.data.accessCode, /^[A-Z0-9]{6}$/);

    // Class state now marks Алексей as claimed
    const stateAfter = await guest.request('GET', '/api/state');
    const alexeyEntry = stateAfter.data.roster.find((m) => m.name === 'Алексей');
    assert.equal(alexeyEntry.claimed, true);

    // Rascal picking Алексей a second time cannot register without the code
    const prankster = new TestClient(baseUrl);
    const hijackAttempt = await prankster.request('POST', '/api/auth/register', {
      name: 'Алексей',
      confirmed: true
    });
    assert.equal(hijackAttempt.status, 409);
    assert.equal(hijackAttempt.data.code, 'ALREADY_CLAIMED');

    // Wrong code is rejected
    const wrongCode = await prankster.request('POST', '/api/auth/login', {
      name: 'Алексей',
      accessCode: 'WRONG1'
    });
    assert.equal(wrongCode.status, 401);

    // Valid code from first registration succeeds on second device
    const validReentry = await prankster.request('POST', '/api/auth/login', {
      name: 'Алексей',
      accessCode: firstJoin.data.accessCode
    });
    assert.equal(validReentry.status, 200);
    assert.equal(validReentry.data.participant.name, 'Алексей');

    // Logout stays disabled so user stays in profile
    const logoutRes = await alexey.request('POST', '/api/auth/logout', {});
    assert.equal(logoutRes.status, 403);
    assert.equal((await alexey.request('GET', '/api/me')).status, 200);
  }, { defaultRoster: ['Анна Сергеевна', 'Алексей', 'Ольга', 'Мария', 'Никита'] });
});

test('enables Vercel serverless proxy awareness, Secure cookies over HTTPS proxy, and Neon SSL normalization', async () => {
  const { normalizePgDatabaseUrl } = require('../src/db/pg-store');

  assert.equal(
    normalizePgDatabaseUrl('postgresql://user:pass@ep-cool.us-east-1.aws.neon.tech/neondb?sslmode=require'),
    'postgresql://user:pass@ep-cool.us-east-1.aws.neon.tech/neondb?sslmode=verify-full'
  );
  assert.equal(
    normalizePgDatabaseUrl('postgresql://user:pass@localhost:5432/santa?sslmode=require'),
    'postgresql://user:pass@localhost:5432/santa?sslmode=require'
  );
  assert.equal(
    normalizePgDatabaseUrl(
      'postgresql://user:pass@ep-cool.us-east-1.aws.neon.tech/neondb?sslmode=require&uselibpqcompat=true'
    ),
    'postgresql://user:pass@ep-cool.us-east-1.aws.neon.tech/neondb?sslmode=require&uselibpqcompat=true'
  );

  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  try {
    const cfg = loadConfig();
    assert.equal(cfg.isServerless, true);
    assert.equal(cfg.trustProxy, true);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-vercel-'));
    const store = await createStore({ sqlitePath: path.join(dir, 'v.db') });
    const app = createApp({ store, config: { ...cfg, sqlitePath: path.join(dir, 'v.db'), databaseUrl: '' } });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    try {
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const res = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-For': '198.51.100.42'
        },
        body: JSON.stringify({ name: 'Алексей', confirmed: true })
      });
      assert.equal(res.status, 201);
      const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [res.headers.get('set-cookie')];
      assert.ok(setCookies.some((c) => /santa_user=/.test(c) && /;\s*Secure/i.test(c)));
    } finally {
      await new Promise((r) => server.close(r));
      await store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});
