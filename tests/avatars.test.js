const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { loadConfig } = require('../src/config');
const { createStore } = require('../src/db');
const { createApp } = require('../src/app');

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);

class TestClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  #cookieHeader() {
    if (!this.cookies.size) return undefined;
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  #storeCookies(headers) {
    const rawList = typeof headers.getSetCookie === 'function' ? headers.getSetCookie() : [];
    for (const raw of rawList) {
      const pair = String(raw).split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const key = pair.slice(0, eq).trim();
      const val = pair.slice(eq + 1).trim();
      if (!val) {
        this.cookies.delete(key);
      } else {
        this.cookies.set(key, val);
      }
    }
  }

  async request(method, urlPath, body) {
    const headers = {};
    const cookie = this.#cookieHeader();
    if (cookie) headers.Cookie = cookie;
    let payload;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${this.baseUrl}${urlPath}`, { method, headers, body: payload });
    this.#storeCookies(res.headers);
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }

  async uploadBinary(urlPath, contentType, buffer) {
    const headers = { 'Content-Type': contentType };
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

async function withServer(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-avatars-'));
  const config = {
    ...loadConfig(),
    sqlitePath: path.join(dir, 'avatars.db'),
    maxAuthAttempts: 10,
    defaultRoster: ['Алексей', 'Ольга', 'Дмитрий', 'Мария']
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

test('admin class avatars: auth, pre-registration setup, validation, exposure across views, and orphan blob cleanup', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const anon = new TestClient(baseUrl);
    const organizer = new TestClient(baseUrl);

    // 1. Unauthenticated access must fail
    const unauthUpload = await anon.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    assert.equal(unauthUpload.status, 401);

    const unauthPut = await anon.request('PUT', `/api/${adminSlug}/avatars`, {
      name: 'Мария',
      url: '/api/media/00000000-0000-0000-0000-000000000000'
    });
    assert.equal(unauthPut.status, 401);

    const unauthDel = await anon.request('DELETE', `/api/${adminSlug}/avatars?name=Мария`);
    assert.equal(unauthDel.status, 401);

    // 2. Organizer sets up room, 3 classmates register (Мария intentionally stays unregistered first)
    const setup = await organizer.request('POST', `/api/${adminSlug}/setup`, {
      title: 'Группа',
      budget: '7500',
      eventDate: '28 декабря',
      passcode: 'Santa#Group2026!'
    });
    assert.equal(setup.status, 201);

    const alexey = new TestClient(baseUrl);
    const olga = new TestClient(baseUrl);
    const dmitry = new TestClient(baseUrl);
    for (const [client, name] of [
      [alexey, 'Алексей'],
      [olga, 'Ольга'],
      [dmitry, 'Дмитрий']
    ]) {
      const reg = await client.request('POST', '/api/auth/register', { name, confirmed: true });
      assert.equal(reg.status, 201);
    }

    // 3. Upload media blobs and validate payload bounds/names
    const mariaCrop = await organizer.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    assert.equal(mariaCrop.status, 201);
    assert.match(mariaCrop.data.url, /^\/api\/media\/[0-9a-f-]+$/i);

    const mariaSrc = await organizer.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    assert.equal(mariaSrc.status, 201);

    const badZoom = await organizer.request('PUT', `/api/${adminSlug}/avatars`, {
      name: 'Мария',
      url: mariaCrop.data.url,
      zoom: 15
    });
    assert.equal(badZoom.status, 400);

    const badRot = await organizer.request('PUT', `/api/${adminSlug}/avatars`, {
      name: 'Мария',
      url: mariaCrop.data.url,
      rotation: 45
    });
    assert.equal(badRot.status, 400);

    const unknownPerson = await organizer.request('PUT', `/api/${adminSlug}/avatars`, {
      name: 'НесуществующийПерсонаж',
      url: mariaCrop.data.url
    });
    assert.equal(unknownPerson.status, 404);

    // 4. Save avatar with deep crop/zoom (>4x) for unregistered classmate (Мария) and registered classmates
    const saveMaria = await organizer.request('PUT', `/api/${adminSlug}/avatars`, {
      name: 'мАрИя',
      url: mariaCrop.data.url,
      sourceUrl: mariaSrc.data.url,
      zoom: 9.5,
      offsetX: -4.2,
      offsetY: 3.1,
      rotation: 90
    });
    assert.equal(saveMaria.status, 200);
    assert.ok(
      saveMaria.data && typeof saveMaria.data === 'object',
      `Unexpected PUT /avatars response: ${JSON.stringify(saveMaria.data)}`
    );

    const olgaCrop1 = await organizer.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    assert.equal(olgaCrop1.status, 201);
    const olgaSrc = await organizer.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    assert.equal(olgaSrc.status, 201);
    assert.equal(
      (
        await organizer.request('PUT', `/api/${adminSlug}/avatars`, {
          name: 'Ольга',
          url: olgaCrop1.data.url,
          sourceUrl: olgaSrc.data.url,
          zoom: 1.2,
          offsetX: 0,
          offsetY: 0,
          rotation: 0
        })
      ).status,
      200
    );

    const alexeyCrop = await organizer.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    assert.equal(alexeyCrop.status, 201);
    assert.equal(
      (
        await organizer.request('PUT', `/api/${adminSlug}/avatars`, {
          name: 'Алексей',
          url: alexeyCrop.data.url
        })
      ).status,
      200
    );

    // 5. Public /api/state exposes roster avatars for both unregistered and claimed names
    const pubState = await anon.request('GET', '/api/state');
    assert.equal(pubState.status, 200);
    const mariaRoster = pubState.data.roster.find((r) => r.name === 'Мария');
    const olgaRoster = pubState.data.roster.find((r) => r.name === 'Ольга');
    assert.equal(mariaRoster.claimed, false);
    assert.equal(mariaRoster.avatarUrl, mariaCrop.data.url);
    assert.equal(olgaRoster.claimed, true);
    assert.equal(olgaRoster.avatarUrl, olgaCrop1.data.url);

    // 6. Now Мария registers — she immediately gets her pre-set avatar in roster, /api/participants, /api/me
    const mariaClient = new TestClient(baseUrl);
    const regMaria = await mariaClient.request('POST', '/api/auth/register', {
      name: 'Мария',
      confirmed: true
    });
    assert.equal(regMaria.status, 201);

    const listRes = await alexey.request('GET', '/api/participants');
    assert.equal(listRes.status, 200);
    const mariaPub = listRes.data.participants.find((p) => p.name === 'Мария');
    assert.equal(mariaPub.avatarUrl, mariaCrop.data.url);

    const detailRes = await alexey.request('GET', `/api/participants/${mariaPub.id}`);
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.data.participant.avatarUrl, mariaCrop.data.url);

    // 7. Run draw and verify /api/me attaches avatarUrl to both participant and target
    assert.equal((await organizer.request('POST', `/api/${adminSlug}/draw`, {})).status, 200);
    const meMaria = await mariaClient.request('GET', '/api/me');
    assert.equal(meMaria.status, 200);
    assert.equal(meMaria.data.participant.avatarUrl, mariaCrop.data.url);
    assert.ok(meMaria.data.target && meMaria.data.target.name);
    assert.equal(typeof meMaria.data.target.avatarUrl, 'string');
    assert.ok(meMaria.data.target.avatarUrl.startsWith('/api/media/') || meMaria.data.target.name === 'Дмитрий');

    // 8. Admin state exposes avatars map + participant avatarUrl
    const adminState = await organizer.request('GET', `/api/${adminSlug}/state`);
    assert.equal(adminState.status, 200);
    assert.equal(adminState.data.settings.avatars['мария'].url, mariaCrop.data.url);
    assert.equal(adminState.data.settings.avatars['мария'].zoom, 9.5);
    assert.equal(adminState.data.settings.avatars['мария'].offsetX, -4.2);
    assert.equal(adminState.data.settings.avatars['мария'].offsetY, 3.1);
    assert.equal(adminState.data.settings.avatars['алексей'].url, alexeyCrop.data.url);

    // 9. Replacing Ольга's crop deletes replaced crop blob while keeping shared sourceUrl alive
    const olgaCrop2 = await organizer.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    const replaceRes = await organizer.request('PUT', `/api/${adminSlug}/avatars`, {
      name: 'Ольга',
      url: olgaCrop2.data.url,
      sourceUrl: olgaSrc.data.url,
      zoom: 2.1,
      offsetX: 0.1,
      offsetY: -0.1,
      rotation: 180
    });
    assert.equal(replaceRes.status, 200);
    assert.equal((await fetch(`${baseUrl}${olgaCrop1.data.url}`)).status, 404);
    assert.equal((await fetch(`${baseUrl}${olgaCrop2.data.url}`)).status, 200);
    assert.equal((await fetch(`${baseUrl}${olgaSrc.data.url}`)).status, 200);

    // 10. Deleting Мария's avatar deletes both crop & source blobs without harming Мария or room settings
    const delRes = await organizer.request(
      'DELETE',
      `/api/${adminSlug}/avatars?name=${encodeURIComponent('Мария')}`
    );
    assert.equal(delRes.status, 200);
    assert.equal((await fetch(`${baseUrl}${mariaCrop.data.url}`)).status, 404);
    assert.equal((await fetch(`${baseUrl}${mariaSrc.data.url}`)).status, 404);

    const adminAfterDel = await organizer.request('GET', `/api/${adminSlug}/state`);
    assert.equal(adminAfterDel.status, 200);
    assert.equal(adminAfterDel.data.settings.title, 'Группа');
    assert.equal(adminAfterDel.data.settings.budget, '7500');
    assert.equal(Boolean(adminAfterDel.data.settings.avatars['мария']), false);
    assert.ok(adminAfterDel.data.participants.find((p) => p.name === 'Алексей'));
    assert.ok(adminAfterDel.data.participants.find((p) => p.name === 'Мария'));
  });
});

test('sqliteStore migrates legacy NOT NULL media.participant_id schema and supports orphanless cleanup', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-migrate-'));
  const dbPath = path.join(dir, 'legacy.db');

  // Seed legacy SQLite DB with strict media.participant_id NOT NULL constraint
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE participants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      name_norm TEXT NOT NULL UNIQUE,
      access_code_hash TEXT NOT NULL,
      recipient_id TEXT,
      revealed_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE media (
      id TEXT PRIMARY KEY,
      participant_id TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      data BLOB NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE
    );
  `);
  legacy
    .prepare(
      `INSERT INTO participants (id, name, name_norm, access_code_hash, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run('p-alexey', 'Алексей', 'алексей', 'hash-keep', '2026-11-01T00:00:00.000Z');
  legacy
    .prepare(
      `INSERT INTO media (id, participant_id, mime_type, data, created_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run('m-existing', 'p-alexey', 'image/png', PNG_1X1, '2026-11-01T00:00:00.000Z');
  legacy.close();

  const store = await createStore({ sqlitePath: dbPath });
  try {
    // Existing data preserved
    const existingParticipant = await store.getParticipantById('p-alexey');
    assert.equal(existingParticipant.name, 'Алексей');
    const existingMedia = await store.getMedia('m-existing');
    assert.ok(existingMedia);

    // Null participantId now allowed after automatic table rebuild migration
    const avatarBlob = await store.saveMedia({
      participantId: null,
      mimeType: 'image/png',
      buffer: PNG_1X1
    });
    assert.ok(avatarBlob.id);
    assert.ok(await store.getMedia(avatarBlob.id));

    await store.deleteMedia(avatarBlob.id);
    assert.equal(await store.getMedia(avatarBlob.id), null);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
