const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createStore } = require('../src/db');
const { createApp } = require('../src/app');

class TestClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  async request(method, urlPath, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const rawSetCookies =
      typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of rawSetCookies) {
      const pair = String(raw).split(';')[0];
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (v) this.cookies.set(k, v);
      else this.cookies.delete(k);
    }
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }
}

async function withChatServer(fn, dbPathArg = null) {
  const ownsDir = !dbPathArg;
  const dir = ownsDir ? fs.mkdtempSync(path.join(os.tmpdir(), 'santa-chat-')) : '';
  const sqlitePath = dbPathArg || path.join(dir, 'chat.db');
  const config = {
    ...loadConfig(),
    databaseUrl: '',
    sqlitePath
  };
  const store = await createStore(config);
  const app = createApp({ store, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const adminSlug = await app.locals.getAdminSlug();
    await fn({ baseUrl, adminSlug, store, sqlitePath });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    if (ownsDir) fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('shared class chat supports anonymous and open messages, replies, strict anonymity, validation, and permanent history', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-chat-persist-'));
  const dbPath = path.join(dir, 'chat-persist.db');

  try {
    let alexeyId;
    let olgaId;
    let sofiaId;
    let anonQuestionId;

    await withChatServer(async ({ baseUrl, adminSlug }) => {
      const anon = new TestClient(baseUrl);
      const alexey = new TestClient(baseUrl);
      const olga = new TestClient(baseUrl);
      const sofia = new TestClient(baseUrl);

      // Unauthenticated users cannot read or write chat
      assert.equal((await anon.request('GET', '/api/chat')).status, 401);
      assert.equal((await anon.request('POST', '/api/chat', { body: 'Привет' })).status, 401);

      const r1 = await alexey.request('POST', '/api/auth/register', { name: 'Алексей', confirmed: true });
      const r2 = await olga.request('POST', '/api/auth/register', { name: 'Ольга', confirmed: true });
      const r3 = await sofia.request('POST', '/api/auth/register', { name: 'София', confirmed: true });
      assert.equal(r1.status, 201);
      assert.equal(r2.status, 201);
      assert.equal(r3.status, 201);
      alexeyId = r1.data.participant.id;
      olgaId = r2.data.participant.id;
      sofiaId = r3.data.participant.id;

      // Setup avatar for София to ensure open messages display her avatar
      await alexey.request('POST', `/api/${adminSlug}/setup`, { passcode: 'Santa#Class2026!' });
      const png1x1 = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        'base64'
      );
      const upCookie = [...alexey.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
      const upRes = await fetch(`${baseUrl}/api/${adminSlug}/avatar-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'image/png', Cookie: upCookie },
        body: png1x1
      });
      const upJson = await upRes.json();
      assert.equal(upRes.status, 201);
      await alexey.request('PUT', `/api/${adminSlug}/avatars`, {
        name: 'София',
        url: upJson.url
      });

      // Validation checks
      assert.equal((await olga.request('POST', '/api/chat', { body: '   ', anonymous: true })).status, 400);
      assert.equal(
        (await olga.request('POST', '/api/chat', { body: 'x'.repeat(801), anonymous: false })).status,
        400
      );
      assert.equal(
        (await olga.request('POST', '/api/chat', { body: 'hi', anonymous: 'yes' })).status,
        400
      );
      assert.equal(
        (await olga.request('POST', '/api/chat', { body: 'hi' }, { Origin: 'https://evil.example' }))
          .status,
        403
      );

      // Olga posts anonymous question
      const qRes = await olga.request('POST', '/api/chat', {
        body: 'София, тебе какие больше нравятся герои с Гарри Поттера?',
        anonymous: true
      });
      assert.equal(qRes.status, 201);
      assert.equal(qRes.data.message.anonymous, true);
      assert.equal(qRes.data.message.authorName, 'Аноним');
      assert.equal(qRes.data.message.avatarUrl, '');
      assert.equal(qRes.data.message.isMine, true);
      assert.equal('participantId' in qRes.data.message, false);
      anonQuestionId = qRes.data.message.id;

      // Another classmate (София) fetches chat: NEVER sees Olga's name or ID anywhere in JSON
      const feedSofia = await sofia.request('GET', '/api/chat');
      assert.equal(feedSofia.status, 200);
      assert.equal(feedSofia.data.messages.length, 1);
      const serialized = JSON.stringify(feedSofia.data);
      assert.equal(serialized.includes('Ольга'), false);
      assert.equal(serialized.includes(olgaId), false);
      assert.equal(feedSofia.data.messages[0].isMine, false);
      assert.equal(feedSofia.data.messages[0].authorName, 'Аноним');

      // София replies openly (non-anonymous) referencing the anonymous message
      await new Promise((r) => setTimeout(r, 5));
      const aRes = await sofia.request('POST', '/api/chat', {
        body: 'Мне больше нравится Гарри Поттер!',
        anonymous: false,
        replyToId: anonQuestionId
      });
      assert.equal(aRes.status, 201);
      assert.equal(aRes.data.message.anonymous, false);
      assert.equal(aRes.data.message.authorName, 'София');
      assert.equal(aRes.data.message.avatarUrl, upJson.url);
      assert.equal(aRes.data.message.replyTo.id, anonQuestionId);
      assert.equal(aRes.data.message.replyTo.authorName, 'Аноним');
      assert.equal(aRes.data.message.replyTo.anonymous, true);

      // Incremental ?after=&afterId= cursor returns only newer/non-cursor messages even at same ms
      const sameMsRes = await olga.request('POST', '/api/chat', {
        body: 'Быстрое второе сообщение',
        anonymous: true
      });
      assert.equal(sameMsRes.status, 201);

      const afterFeed = await alexey.request(
        'GET',
        `/api/chat?after=${encodeURIComponent(qRes.data.message.createdAt)}&afterId=${encodeURIComponent(qRes.data.message.id)}`
      );
      assert.equal(afterFeed.status, 200);
      assert.equal(afterFeed.data.messages.length, 2);
      assert.equal(afterFeed.data.messages[0].id, aRes.data.message.id);
      assert.equal(afterFeed.data.messages[1].id, sameMsRes.data.message.id);

      // Empty incremental poll returns 0 messages quickly
      const emptyAfter = await alexey.request(
        'GET',
        `/api/chat?after=${encodeURIComponent(sameMsRes.data.message.createdAt)}&afterId=${encodeURIComponent(sameMsRes.data.message.id)}`
      );
      assert.equal(emptyAfter.status, 200);
      assert.equal(emptyAfter.data.messages.length, 0);
    }, dbPath);

    // Reopen server on the same DB file -> full chat history is permanently preserved
    await withChatServer(async ({ baseUrl }) => {
      const maria = new TestClient(baseUrl);
      const r4 = await maria.request('POST', '/api/auth/register', { name: 'Мария', confirmed: true });
      assert.equal(r4.status, 201);

      const persisted = await maria.request('GET', '/api/chat');
      assert.equal(persisted.status, 200);
      assert.equal(persisted.data.messages.length, 3);
      assert.equal(persisted.data.messages[0].authorName, 'Аноним');
      assert.equal(persisted.data.messages[1].authorName, 'София');
      assert.equal(persisted.data.messages[2].authorName, 'Аноним');
      assert.equal(persisted.data.messages[1].replyTo.id, anonQuestionId);
      assert.equal(JSON.stringify(persisted.data).includes(olgaId), false);
      assert.equal(JSON.stringify(persisted.data).includes(alexeyId), false);
      assert.equal(JSON.stringify(persisted.data).includes(sofiaId), false);
    }, dbPath);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
