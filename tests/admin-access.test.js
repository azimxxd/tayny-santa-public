const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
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
      if (!val) this.cookies.delete(key);
      else this.cookies.set(key, val);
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

async function withServer(fn, extraConfig = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-access-'));
  const config = {
    ...loadConfig(),
    databaseUrl: '',
    sqlitePath: path.join(dir, 'access.db'),
    maxAuthAttempts: 12,
    organizerName: 'Алексей',
    defaultRoster: ['Алексей', 'Ольга', 'Мария', 'Иван', 'Дмитрий'],
    ...extraConfig
  };
  const store = await createStore(config);
  const app = createApp({ store, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  try {
    const adminSlug = await app.locals.getAdminSlug();
    await fn(baseUrl, { adminSlug, store, config });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('Alexey eternal login code works across resets, admin button & slug are hidden from others, and passcode stays required', async () => {
  const TEST_ETERNAL_CODE = 'MixedCase.TestCode!99';
  await withServer(async (baseUrl, { adminSlug }) => {
    const anon = new TestClient(baseUrl);
    const alexey = new TestClient(baseUrl);
    const olga = new TestClient(baseUrl);

    assert.equal(
      (await alexey.request('POST', '/api/auth/register', { name: 'Алексей', confirmed: true })).status,
      201
    );
    assert.equal(
      (await olga.request('POST', '/api/auth/register', { name: 'Ольга', confirmed: true })).status,
      201
    );

    // 1. Setup organizer password from Alexey's browser
    assert.equal(
      (
        await alexey.request('POST', `/api/${adminSlug}/setup`, {
          title: 'Группа',
          passcode: 'Santa#Group2026!'
        })
      ).status,
      201
    );
    assert.equal((await alexey.request('POST', `/api/${adminSlug}/logout`, {})).status, 200);

    // 2. /api/state exposes adminPath ONLY to verified Alexey, never to anon or other students
    const anonState = await anon.request('GET', '/api/state');
    assert.equal('adminPath' in anonState.data.session, false);

    const olgaState = await olga.request('GET', '/api/state');
    assert.equal(olgaState.data.session.isParticipant, true);
    assert.equal('adminPath' in olgaState.data.session, false);
    assert.equal(JSON.stringify(olgaState.data).includes(adminSlug), false);

    const alexeyState = await alexey.request('GET', '/api/state');
    assert.equal(alexeyState.data.session.isParticipant, true);
    assert.equal(alexeyState.data.session.adminPath, adminSlug);

    // 3. Even if another logged-in classmate discovers adminSlug, server returns 404
    assert.equal((await olga.request('GET', `/${adminSlug}`)).status, 404);
    assert.equal((await olga.request('GET', `/api/${adminSlug}/session`)).status, 404);
    assert.equal(
      (await olga.request('POST', `/api/${adminSlug}/login`, { passcode: 'Santa#Group2026!' })).status,
      404
    );

    // 4. Even logged-in Alexey still needs organizer password to enter admin
    const adminSessBefore = await alexey.request('GET', `/api/${adminSlug}/session`);
    assert.equal(adminSessBefore.status, 200);
    assert.equal(adminSessBefore.data.isAdmin, false);
    assert.equal((await alexey.request('GET', `/api/${adminSlug}/state`)).status, 401);

    // 5. Alexey rotates his 6-char code — configured eternal code still works on another device (and NEVER for others)
    const rotated = await alexey.request('POST', '/api/me/access-code', {});
    assert.equal(rotated.status, 200);

    const olgaEternalTry = await new TestClient(baseUrl).request('POST', '/api/auth/login', {
      name: 'Ольга',
      accessCode: TEST_ETERNAL_CODE
    });
    assert.equal(olgaEternalTry.status, 400);

    const alexeyBadCode = await new TestClient(baseUrl).request('POST', '/api/auth/login', {
      name: 'Алексей',
      accessCode: 'WRONG99'
    });
    assert.equal(alexeyBadCode.status, 401);

    const alexeyPhone2 = new TestClient(baseUrl);
    const eternalLogin = await alexeyPhone2.request('POST', '/api/auth/login', {
      name: 'Алексей',
      accessCode: TEST_ETERNAL_CODE
    });
    assert.equal(eternalLogin.status, 200);
    assert.equal(eternalLogin.data.participant.name, 'Алексей');

    const phone2State = await alexeyPhone2.request('GET', '/api/state');
    assert.equal(phone2State.data.session.adminPath, adminSlug);
  }, { organizerAccessCode: TEST_ETERNAL_CODE });
});

test('only Alexey can grant self-avatar permissions, and permitted classmates can edit only their own avatar', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const alexey = new TestClient(baseUrl);
    const olga = new TestClient(baseUrl);
    const maria = new TestClient(baseUrl);
    const adminOnlyNoUser = new TestClient(baseUrl);

    assert.equal(
      (await alexey.request('POST', '/api/auth/register', { name: 'Алексей', confirmed: true })).status,
      201
    );
    assert.equal(
      (await olga.request('POST', '/api/auth/register', { name: 'Ольга', confirmed: true })).status,
      201
    );
    assert.equal(
      (await maria.request('POST', '/api/auth/register', { name: 'Мария', confirmed: true })).status,
      201
    );

    assert.equal(
      (
        await adminOnlyNoUser.request('POST', `/api/${adminSlug}/setup`, {
          title: 'Группа',
          passcode: 'Santa#Group2026!'
        })
      ).status,
      201
    );

    // Preset an avatar for Алексей and a wishlist photo for Мария
    const alexeyOrigCrop = await adminOnlyNoUser.uploadBinary(`/api/${adminSlug}/avatar-media`, 'image/png', PNG_1X1);
    assert.equal(alexeyOrigCrop.status, 201);
    assert.equal(
      (
        await adminOnlyNoUser.request('PUT', `/api/${adminSlug}/avatars`, {
          name: 'Алексей',
          url: alexeyOrigCrop.data.url
        })
      ).status,
      200
    );

    const mariaWishMedia = await maria.uploadBinary('/api/media', 'image/png', PNG_1X1);
    assert.equal(mariaWishMedia.status, 201);

    // 1. Without permission, self-avatar endpoints are strictly forbidden
    const meOlgaBefore = await olga.request('GET', '/api/me');
    assert.equal(meOlgaBefore.data.participant.canEditAvatar, false);
    assert.equal((await olga.uploadBinary('/api/me/avatar-media', 'image/png', PNG_1X1)).status, 403);
    assert.equal(
      (await olga.request('PUT', '/api/me/avatar', { url: alexeyOrigCrop.data.url })).status,
      403
    );
    assert.equal((await olga.request('DELETE', '/api/me/avatar')).status, 403);

    // 2. Granting avatar permissions fails unless BOTH admin passcode AND Alexey participant session are verified
    const noAlexeyGrant = await adminOnlyNoUser.request('PUT', `/api/${adminSlug}/avatar-permissions`, {
      name: 'Ольга',
      allowed: true
    });
    assert.equal(noAlexeyGrant.status, 403);

    const alexeyNoAdminGrant = await alexey.request('PUT', `/api/${adminSlug}/avatar-permissions`, {
      name: 'Ольга',
      allowed: true
    });
    assert.equal(alexeyNoAdminGrant.status, 401);

    // Log Alexey into admin panel with organizer passcode
    assert.equal(
      (await alexey.request('POST', `/api/${adminSlug}/login`, { passcode: 'Santa#Group2026!' })).status,
      200
    );

    assert.equal(
      (await alexey.request('PUT', `/api/${adminSlug}/avatar-permissions`, { name: 'Ольга', allowed: 'yes' }))
        .status,
      400
    );
    assert.equal(
      (await alexey.request('PUT', `/api/${adminSlug}/avatar-permissions`, { name: 'Несуществующий', allowed: true }))
        .status,
      404
    );

    const grantRes = await alexey.request('PUT', `/api/${adminSlug}/avatar-permissions`, {
      name: 'Ольга',
      allowed: true
    });
    assert.equal(grantRes.status, 200);
    assert.equal(grantRes.data.avatarPermissions['ольга'], true);

    // 3. Olga now sees canEditAvatar: true and can upload/set ONLY her own avatar
    const meOlgaAfter = await olga.request('GET', '/api/me');
    assert.equal(meOlgaAfter.data.participant.canEditAvatar, true);
    assert.equal((await maria.request('GET', '/api/me')).data.participant.canEditAvatar, false);

    const olgaCrop = await olga.uploadBinary('/api/me/avatar-media', 'image/png', PNG_1X1);
    assert.equal(olgaCrop.status, 201);
    const olgaSrc = await olga.uploadBinary('/api/me/avatar-media', 'image/png', PNG_1X1);
    assert.equal(olgaSrc.status, 201);

    // Cannot reference Maria's wishlist media blob or external/absolute URLs as Olga's avatar
    const hijackMedia = await olga.request('PUT', '/api/me/avatar', {
      url: mariaWishMedia.data.url
    });
    assert.equal(hijackMedia.status, 403);

    const hijackAbsMedia = await olga.request('PUT', '/api/me/avatar', {
      url: `https://evil.example${mariaWishMedia.data.url}`
    });
    assert.equal(hijackAbsMedia.status, 403);

    const extMedia = await olga.request('PUT', '/api/me/avatar', {
      url: 'https://evil.example/tracker.png'
    });
    assert.equal(extMedia.status, 403);

    // Even if body includes { name: 'Алексей' }, backend ignores body.name and updates ONLY Ольга
    const saveSelf = await olga.request('PUT', '/api/me/avatar', {
      name: 'Алексей',
      url: olgaCrop.data.url,
      sourceUrl: olgaSrc.data.url,
      zoom: 2.5,
      offsetX: 0.2,
      offsetY: -0.1,
      rotation: 90
    });
    assert.equal(saveSelf.status, 200);
    assert.equal(saveSelf.data.avatar.url, olgaCrop.data.url);

    const adminState = await alexey.request('GET', `/api/${adminSlug}/state`);
    assert.equal(adminState.data.settings.avatars['ольга'].url, olgaCrop.data.url);
    assert.equal(adminState.data.settings.avatars['алексей'].url, alexeyOrigCrop.data.url);

    // Deleting own avatar removes Olga's avatar and keeps Maria's media & Alexey's avatar intact
    const delSelf = await olga.request('DELETE', '/api/me/avatar');
    assert.equal(delSelf.status, 200);
    assert.equal(delSelf.data.avatar, null);
    assert.equal((await fetch(`${baseUrl}${mariaWishMedia.data.url}`)).status, 200);

    // 4. Revoking access immediately blocks Olga again
    const revokeRes = await alexey.request('PUT', `/api/${adminSlug}/avatar-permissions`, {
      name: 'Ольга',
      allowed: false
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(Boolean(revokeRes.data.avatarPermissions['ольга']), false);
    assert.equal((await olga.request('GET', '/api/me')).data.participant.canEditAvatar, false);
    assert.equal((await olga.uploadBinary('/api/me/avatar-media', 'image/png', PNG_1X1)).status, 403);
  });
});

test('CSRF Origin/Sec-Fetch-Site guards and strict pairing isolation prevent cross-site and full-DB leaks', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const alexey = new TestClient(baseUrl);
    const olga = new TestClient(baseUrl);
    const maria = new TestClient(baseUrl);

    for (const [client, name] of [
      [alexey, 'Алексей'],
      [olga, 'Ольга'],
      [maria, 'Мария']
    ]) {
      assert.equal(
        (await client.request('POST', '/api/auth/register', { name, confirmed: true })).status,
        201
      );
    }

    await alexey.request('POST', `/api/${adminSlug}/setup`, { passcode: 'Santa#Group2026!' });
    await alexey.request('POST', `/api/${adminSlug}/draw`, {});

    // Cross-origin CSRF attempts on mutating endpoints must fail 403
    const crossOriginWish = await fetch(`${baseUrl}/api/wishlist`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'https://evil.attacker.example'
      },
      body: JSON.stringify({ title: 'CSRF Test' })
    });
    assert.equal(crossOriginWish.status, 403);

    const crossSiteFetch = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'cross-site'
      },
      body: JSON.stringify({ name: 'Алексей', accessCode: 'WRONG9' })
    });
    assert.equal(crossSiteFetch.status, 403);

    const nullOrigin = await fetch(`${baseUrl}/api/me/about`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: 'null'
      },
      body: JSON.stringify({ about: 'hack' })
    });
    assert.equal(nullOrigin.status, 403);

    // Neither admin state, public state, nor classmate endpoints leak any recipient pairings or code hashes
    const pubState = await olga.request('GET', '/api/state');
    assert.equal(JSON.stringify(pubState.data).includes('recipientId'), false);
    assert.equal(JSON.stringify(pubState.data).includes('accessCodeHash'), false);

    const listAll = await olga.request('GET', '/api/participants');
    assert.equal(listAll.status, 200);
    for (const p of listAll.data.participants) {
      assert.equal('recipientId' in p, false);
      assert.equal('accessCodeHash' in p, false);
      assert.equal('telegramChatId' in p, false);
    }

    const adminState = await alexey.request('GET', `/api/${adminSlug}/state`);
    assert.equal(adminState.status, 200);
    for (const p of adminState.data.participants) {
      // Organizer manages pairs manually, so the admin-only state exposes recipientId.
      assert.equal('recipientId' in p, true);
      assert.equal('accessCodeHash' in p, false);
      assert.equal('telegramChatId' in p, false);
    }
    assert.equal('adminPinHash' in adminState.data.settings, false);

    // Security header check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');

    // Only authenticated user's own /api/me shows ONLY their own single target
    const meOlga = await olga.request('GET', '/api/me');
    assert.equal(meOlga.status, 200);
    assert.ok(meOlga.data.target && meOlga.data.target.id);
    assert.notEqual(meOlga.data.target.id, meOlga.data.participant.id);

    // 5. Admin wishlist-access toggle freezes adding, editing, deleting, and photo uploading
    const wish1 = await olga.request('POST', '/api/wishlist', { title: 'AirPods' });
    assert.equal(wish1.status, 201);

    // Non-admin cannot toggle wishlist-access
    assert.equal(
      (await olga.request('PUT', `/api/${adminSlug}/wishlist-access`, { allowWishlistEdits: false })).status,
      404
    );

    const lockRes = await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, {
      allowWishlistEdits: false
    });
    assert.equal(lockRes.status, 200);
    assert.equal(lockRes.data.allowWishlistEdits, false);
    assert.equal((await olga.request('GET', '/api/state')).data.settings.allowWishlistEdits, false);

    // When locked, adding, editing, deleting, note update, and media upload are rejected with 403
    assert.equal((await olga.request('POST', '/api/wishlist', { title: 'Лишний подарок' })).status, 403);
    assert.equal(
      (await olga.request('PATCH', `/api/wishlist/${wish1.data.item.id}`, { title: 'Изменено' })).status,
      403
    );
    assert.equal((await olga.request('DELETE', `/api/wishlist/${wish1.data.item.id}`)).status, 403);
    assert.equal((await olga.request('PATCH', '/api/me/about', { about: 'новая заметка' })).status, 403);
    assert.equal((await olga.uploadBinary('/api/media', 'image/png', PNG_1X1)).status, 403);

    // Unlocking restores normal wishlist operations
    const unlockRes = await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, {
      allowWishlistEdits: true
    });
    assert.equal(unlockRes.status, 200);
    assert.equal(unlockRes.data.allowWishlistEdits, true);
    assert.equal(
      (await olga.request('PATCH', `/api/wishlist/${wish1.data.item.id}`, { title: 'AirPods Pro' })).status,
      200
    );
  });
});

test('per-student wishlist-access controls individual editing independently and supports smart bulk toggle', async () => {
  await withServer(async (baseUrl, { adminSlug }) => {
    const alexey = new TestClient(baseUrl);
    const olga = new TestClient(baseUrl);
    const maria = new TestClient(baseUrl);

    for (const [client, name] of [
      [alexey, 'Алексей'],
      [olga, 'Ольга'],
      [maria, 'Мария']
    ]) {
      assert.equal(
        (await client.request('POST', '/api/auth/register', { name, confirmed: true })).status,
        201
      );
    }

    assert.equal(
      (await alexey.request('POST', `/api/${adminSlug}/setup`, { passcode: 'Santa#Group2026!' })).status,
      201
    );

    // Restrict roster to 3 classmates so we can also test full-class normalization cleanly
    assert.equal(
      (
        await alexey.request('PATCH', `/api/${adminSlug}/settings`, {
          title: 'Тайный Санта',
          roster: 'Алексей\nОльга\nМария\nИван'
        })
      ).status,
      200
    );

    // Non-admin cannot modify individual wishlist access
    assert.equal(
      (await olga.request('PUT', `/api/${adminSlug}/wishlist-access`, { name: 'Мария', allowed: false })).status,
      404
    );

    // Unknown classmate returns 404
    assert.equal(
      (await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, { name: 'Незнакомец', allowed: false })).status,
      404
    );

    // Create initial wishes while everyone is allowed
    const olgaWish = await olga.request('POST', '/api/wishlist', { title: 'Наушники' });
    assert.equal(olgaWish.status, 201);
    const mariaWish = await maria.request('POST', '/api/wishlist', { title: 'Книга' });
    assert.equal(mariaWish.status, 201);

    // 1. Lock ONLY Ольга while Мария and others remain open
    const lockOlga = await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, {
      name: 'Ольга',
      allowed: false
    });
    assert.equal(lockOlga.status, 200);
    assert.equal(lockOlga.data.allowWishlistEdits, true);
    assert.deepEqual(lockOlga.data.wishlistEditPermissions, { ольга: false });

    // Ольга sees locked state and cannot mutate wishlist, note, or upload photo
    assert.equal((await olga.request('GET', '/api/me')).data.participant.canEditWishlist, false);
    assert.equal((await olga.request('GET', '/api/state')).data.settings.allowWishlistEdits, false);
    assert.equal((await olga.request('POST', '/api/wishlist', { title: 'Блок' })).status, 403);
    assert.equal(
      (await olga.request('PATCH', `/api/wishlist/${olgaWish.data.item.id}`, { title: 'Новое' })).status,
      403
    );
    assert.equal((await olga.request('DELETE', `/api/wishlist/${olgaWish.data.item.id}`)).status, 403);
    assert.equal((await olga.request('PATCH', '/api/me/about', { about: 'размер M' })).status, 403);
    assert.equal((await olga.uploadBinary('/api/media', 'image/png', PNG_1X1)).status, 403);

    // Мария STILL can add, edit, and delete wishes
    assert.equal((await maria.request('GET', '/api/me')).data.participant.canEditWishlist, true);
    assert.equal((await maria.request('GET', '/api/state')).data.settings.allowWishlistEdits, true);
    assert.equal(
      (await maria.request('PATCH', `/api/wishlist/${mariaWish.data.item.id}`, { title: 'Книга v2' })).status,
      200
    );

    // 2. Global lock disables everyone and clears overrides
    const lockAll = await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, {
      allowWishlistEdits: false
    });
    assert.equal(lockAll.status, 200);
    assert.equal(lockAll.data.allowWishlistEdits, false);
    assert.deepEqual(lockAll.data.wishlistEditPermissions, {});
    assert.equal((await maria.request('POST', '/api/wishlist', { title: 'Закрыто' })).status, 403);

    // 3. Re-open ONLY Ольга (and pre-registered roster member Иван) while class stays locked
    const openOlgaOnly = await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, {
      name: 'Ольга',
      allowed: true
    });
    assert.equal(openOlgaOnly.status, 200);
    assert.equal(openOlgaOnly.data.allowWishlistEdits, false);
    assert.deepEqual(openOlgaOnly.data.wishlistEditPermissions, { ольга: true });

    const openIvanOnly = await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, {
      name: 'Иван',
      allowed: true
    });
    assert.equal(openIvanOnly.status, 200);
    assert.equal(openIvanOnly.data.wishlistEditPermissions['иван'], true);

    assert.equal((await olga.request('GET', '/api/me')).data.participant.canEditWishlist, true);
    assert.equal(
      (await olga.request('PATCH', `/api/wishlist/${olgaWish.data.item.id}`, { title: 'Наушники Pro' })).status,
      200
    );
    assert.equal((await maria.request('GET', '/api/me')).data.participant.canEditWishlist, false);
    assert.equal((await maria.request('POST', '/api/wishlist', { title: 'Всё ещё закрыто' })).status, 403);

    // Admin state exposes wishlistEditPermissions cleanly
    const adminState = await alexey.request('GET', `/api/${adminSlug}/state`);
    assert.equal(adminState.status, 200);
    assert.equal(adminState.data.settings.allowWishlistEdits, false);
    assert.deepEqual(adminState.data.settings.wishlistEditPermissions, { ольга: true, иван: true });

    // 4. Enabling the remaining classmates normalizes back to allowWishlistEdits=true & {}
    await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, { name: 'Алексей', allowed: true });
    const allNormalized = await alexey.request('PUT', `/api/${adminSlug}/wishlist-access`, {
      name: 'Мария',
      allowed: true
    });
    assert.equal(allNormalized.status, 200);
    assert.equal(allNormalized.data.allowWishlistEdits, true);
    assert.deepEqual(allNormalized.data.wishlistEditPermissions, {});

    // 5. Verify frontend smart single-button summary state machine
    const { summarizeWishlistAccess } = await import('../public/js/components/wishlist-access-sheet.js');
    const roster = [
      { key: 'алексей', name: 'Алексей' },
      { key: 'ольга', name: 'Ольга' },
      { key: 'мария', name: 'Мария' }
    ];
    // All enabled -> allEnabled=true (button shows "Выключить всем")
    const sAllOn = summarizeWishlistAccess({
      rosterEntries: roster,
      allowWishlistEdits: true,
      wishlistEditPermissions: {}
    });
    assert.equal(sAllOn.allEnabled, true);
    assert.equal(sAllOn.enabledCount, 3);

    // Only 1 disabled -> allEnabled=false (button switches to "Включить всем")
    const sOneOff = summarizeWishlistAccess({
      rosterEntries: roster,
      allowWishlistEdits: true,
      wishlistEditPermissions: { ольга: false }
    });
    assert.equal(sOneOff.allEnabled, false);
    assert.equal(sOneOff.enabledCount, 2);
    assert.equal(sOneOff.disabledCount, 1);

    // All disabled -> allEnabled=false (button shows "Включить всем")
    const sAllOff = summarizeWishlistAccess({
      rosterEntries: roster,
      allowWishlistEdits: false,
      wishlistEditPermissions: {}
    });
    assert.equal(sAllOff.allEnabled, false);
    assert.equal(sAllOff.allDisabled, true);
    assert.equal(sAllOff.enabledCount, 0);

    // 1 enabled, 2 disabled -> allEnabled=false (button still shows "Включить всем")
    const sOneOn = summarizeWishlistAccess({
      rosterEntries: roster,
      allowWishlistEdits: false,
      wishlistEditPermissions: { алексей: true }
    });
    assert.equal(sOneOn.allEnabled, false);
    assert.equal(sOneOn.enabledCount, 1);
    assert.equal(sOneOn.disabledCount, 2);
  });
});

test('organizer manually adds participants, assigns pairs, opens them, and keeps editing afterwards', async () => {
  await withServer(
    async (baseUrl, { adminSlug }) => {
      const admin = new TestClient(baseUrl);
      const base = `/api/${adminSlug}`;
      assert.equal(
        (await admin.request('POST', `${base}/setup`, { title: 'Санта', passcode: 'Santa#Group2026!' })).status,
        201
      );

      const added = {};
      for (const name of ['Аня', 'Боря', 'Вика']) {
        const res = await admin.request('POST', `${base}/participants`, { name });
        assert.equal(res.status, 201);
        assert.match(res.data.accessCode, /^\S{6,}$/);
        added[name] = res.data;
      }
      assert.equal((await admin.request('POST', `${base}/participants`, { name: 'аня' })).status, 409);

      const setPair = (giver, receiver) =>
        admin.request('PUT', `${base}/participants/${added[giver].participantId}/recipient`, {
          recipientId: receiver ? added[receiver].participantId : null
        });

      assert.equal((await admin.request('POST', `${base}/draw/publish`, {})).status, 400);
      assert.equal((await setPair('Аня', 'Аня')).status, 400);
      assert.equal((await setPair('Аня', 'Боря')).status, 200);
      const taken = await setPair('Вика', 'Боря');
      assert.equal(taken.status, 409);
      assert.match(taken.data.error, /Аня/);
      assert.equal((await setPair('Боря', 'Вика')).status, 200);

      const state = await admin.request('GET', `${base}/state`);
      const anyaRow = state.data.participants.find((p) => p.name === 'Аня');
      assert.equal(anyaRow.recipientId, added['Боря'].participantId);

      assert.equal((await admin.request('POST', `${base}/draw/publish`, {})).status, 200);
      assert.equal((await admin.request('POST', `${base}/draw/publish`, {})).status, 409);

      const anya = new TestClient(baseUrl);
      assert.equal(
        (await anya.request('POST', '/api/auth/login', { name: 'Аня', accessCode: added['Аня'].accessCode })).status,
        200
      );
      const me = await anya.request('GET', '/api/me');
      assert.equal(me.status, 200);
      assert.equal(me.data.target.name, 'Боря');

      // Public self-registration stays closed, but the organizer can still add and pair people.
      assert.equal((await new TestClient(baseUrl).request('POST', '/api/auth/register', { name: 'Чужой' })).status, 403);
      const gosha = await admin.request('POST', `${base}/participants`, { name: 'Гоша' });
      assert.equal(gosha.status, 201);
      added['Гоша'] = gosha.data;
      assert.equal((await setPair('Вика', 'Гоша')).status, 200);
      assert.equal((await setPair('Гоша', 'Аня')).status, 200);

      // Re-pointing Anya resets her reveal so she sees the new card.
      assert.equal((await anya.request('POST', '/api/reveal', {})).status, 200);
      assert.equal((await setPair('Аня', null)).status, 200);
      const meAfter = await anya.request('GET', '/api/me');
      assert.equal(meAfter.data.target, null);

      assert.equal(
        (await admin.request('DELETE', `${base}/participants/${added['Гоша'].participantId}`)).status,
        200
      );
      const finalState = await admin.request('GET', `${base}/state`);
      assert.equal(finalState.data.participants.find((p) => p.name === 'Вика').recipientId, null);
    },
    { organizerName: '', defaultRoster: [] }
  );
});
