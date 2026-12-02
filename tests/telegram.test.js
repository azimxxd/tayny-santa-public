const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadConfig } = require('../src/config');
const { createStore } = require('../src/db');
const { createApp } = require('../src/app');
const { createTelegramService, NOTIFICATION_STYLES, TelegramApiError } = require('../src/telegram');

class TestClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
  }

  async request(method, urlPath, body) {
    const headers = {};
    if (this.cookies.size > 0) {
      headers.Cookie = [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });

    const rawSetCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie')]
          : [];
    for (const entry of rawSetCookies) {
      const pair = entry.split(';')[0];
      const eq = pair.indexOf('=');
      if (eq > 0) {
        const name = pair.slice(0, eq).trim();
        const val = pair.slice(eq + 1).trim();
        if (val) this.cookies.set(name, val);
        else this.cookies.delete(name);
      }
    }
    const data = await res.json().catch(() => null);
    return { status: res.status, data };
  }
}

function makeFakeTelegramApi() {
  let msgSeq = 100;
  const sent = [];
  const edited = [];
  const callbacks = [];
  let failSendError = null;

  const apiClient = {
    getMe: async () => ({ id: 1000000001, is_bot: true, username: 'Secret_Santa_Test_bot' }),
    deleteWebhook: async () => true,
    setMyCommands: async () => true,
    getUpdates: async () => [],
    sendMessage: async (payload) => {
      if (failSendError) throw failSendError;
      msgSeq += 1;
      const entry = { messageId: msgSeq, ...payload };
      sent.push(entry);
      return { message_id: msgSeq };
    },
    editMessageText: async (payload) => {
      edited.push(payload);
      return { message_id: payload.messageId };
    },
    answerCallbackQuery: async (payload) => {
      callbacks.push(payload);
      return true;
    }
  };

  return {
    apiClient,
    sent,
    edited,
    callbacks,
    setSendError: (err) => {
      failSendError = err;
    }
  };
}

async function withTelegramServer(fn, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-tg-'));
  const config = {
    ...loadConfig(),
    databaseUrl: '',
    sqlitePath: path.join(dir, 'tg.db'),
    telegramBotToken: '',
    telegramBotUsername: '',
    ...options.configOverrides
  };
  const fakeTg = makeFakeTelegramApi();
  if (typeof options.configureFake === 'function') {
    options.configureFake(fakeTg);
  }
  const store = await createStore(config);
  const telegramService = createTelegramService({
    store,
    config,
    apiClient: fakeTg.apiClient,
    logger: { log: () => {}, warn: () => {} }
  });
  const app = createApp({ store, config, telegramService });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminSlug = await app.locals.getAdminSlug();
    await fn({ baseUrl, adminSlug, store, telegramService, fakeTg });
  } finally {
    await telegramService.stop();
    await new Promise((resolve) => server.close(resolve));
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('verifies Telegram username + token via /start, handles bot menu, and sends template notifications without leaks', async () => {
  await withTelegramServer(async ({ baseUrl, adminSlug, store, telegramService, fakeTg }) => {
    const names = ['Алексей', 'Мария', 'Ольга'];
    const clients = {};
    const ids = {};
    for (const name of names) {
      const client = new TestClient(baseUrl);
      const reg = await client.request('POST', '/api/auth/register', { name, confirmed: true });
      assert.equal(reg.status, 201);
      clients[name] = client;
      ids[name] = reg.data.participant.id;
    }

    // Setup admin + draw with exclusions so Алексей 100% gifts Мария
    const setup = await clients['Алексей'].request('POST', `/api/${adminSlug}/setup`, {
      title: '11 класс',
      budget: '7500',
      eventDate: '28 декабря',
      passcode: 'Santa#Class2026!'
    });
    assert.equal(setup.status, 201);

    // Exclude Алексей -> Ольга so Алексей must draw Мария
    const ex1 = await clients['Алексей'].request('POST', `/api/${adminSlug}/exclusions`, {
      giverId: ids['Алексей'],
      receiverId: ids['Ольга'],
      mutual: false
    });
    assert.equal(ex1.status, 201);

    const meBeforeDraw = await clients['Алексей'].request('GET', '/api/me');
    assert.equal(meBeforeDraw.status, 200);
    assert.equal(meBeforeDraw.data.telegram.available, true);
    assert.equal(meBeforeDraw.data.telegram.linked, false);

    // Invalid username rejected
    const badLink = await clients['Алексей'].request('POST', '/api/me/telegram/link', {
      username: '+77011234567'
    });
    assert.equal(badLink.status, 400);

    // Request link with t.me / mixed case
    const linkRes = await clients['Алексей'].request('POST', '/api/me/telegram/link', {
      username: 'https://t.me/Alexey_Dev'
    });
    assert.equal(linkRes.status, 200);
    assert.equal(linkRes.data.username, 'alexey_dev');
    assert.equal(linkRes.data.botUsername, 'Secret_Santa_Test_bot');
    assert.equal(linkRes.data.deepLink, `https://t.me/Secret_Santa_Test_bot?start=${linkRes.data.token}`);

    // Wrong Telegram user trying the deep link is rejected
    await telegramService.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        chat: { id: 999111, type: 'private' },
        from: { id: 999111, username: 'Evil_Classmate' },
        text: `/start ${linkRes.data.token}`
      }
    });
    assert.match(fakeTg.sent.at(-1).text, /создан для @alexey_dev/i);
    assert.equal((await clients['Алексей'].request('GET', '/api/me')).data.telegram.linked, false);

    // Telegram account without username is rejected
    await telegramService.handleUpdate({
      update_id: 2,
      message: {
        message_id: 2,
        chat: { id: 999222, type: 'private' },
        from: { id: 999222 },
        text: `/start ${linkRes.data.token}`
      }
    });
    assert.match(fakeTg.sent.at(-1).text, /не задан @username/i);

    // Exact user sends /start <token>
    await telegramService.handleUpdate({
      update_id: 3,
      message: {
        message_id: 3,
        chat: { id: 555001, type: 'private' },
        from: { id: 555001, username: 'Alexey_Dev' },
        text: `/start ${linkRes.data.token}`
      }
    });

    const alexeyAfterLink = (await clients['Алексей'].request('GET', '/api/me')).data;
    assert.equal(alexeyAfterLink.telegram.linked, true);
    assert.equal(alexeyAfterLink.telegram.username, 'alexey_dev');
    assert.equal(alexeyAfterLink.telegram.enabled, true);
    assert.equal(alexeyAfterLink.telegram.style, 'classic');

    // Public roster never leaks Telegram handle or chatId
    const publicProfile = await clients['Мария'].request('GET', `/api/participants/${ids['Алексей']}`);
    assert.equal(JSON.stringify(publicProfile.data).includes('alexey_dev'), false);
    assert.equal(JSON.stringify(publicProfile.data).includes('555001'), false);

    // Reusing the token for another classmate's account fails (already consumed)
    const camilaLink = await clients['Мария'].request('POST', '/api/me/telegram/link', {
      username: 'Alexey_Dev'
    });
    await telegramService.handleUpdate({
      update_id: 4,
      message: {
        message_id: 4,
        chat: { id: 555001, type: 'private' },
        from: { id: 555001, username: 'Alexey_Dev' },
        text: `/start ${camilaLink.data.token}`
      }
    });
    assert.match(fakeTg.sent.at(-1).text, /уже привязан к другому участнику/i);
    assert.equal((await clients['Мария'].request('GET', '/api/me')).data.telegram.linked, false);

    // Before draw: adding wishlist item triggers 0 notifications
    const beforeDrawCount = fakeTg.sent.length;
    const preWish = await clients['Мария'].request('POST', '/api/wishlist', {
      title: 'Секретная книга до жеребьёвки'
    });
    assert.equal(preWish.status, 201);
    await telegramService.whenIdle();
    assert.equal(fakeTg.sent.length, beforeDrawCount);

    // Run draw -> confirm Алексей's target is Мария (or Ольга excluded => Мария)
    const draw = await clients['Алексей'].request('POST', `/api/${adminSlug}/draw`, {});
    assert.equal(draw.status, 200);
    const alexeyMe = (await clients['Алексей'].request('GET', '/api/me')).data;
    assert.equal(alexeyMe.target.name, 'Мария');

    // Switch variation in Telegram bot menu -> 'intrigue'
    const menuMsg = fakeTg.sent.find((m) => m.replyMarkup && m.chatId === '555001');
    assert.ok(menuMsg);
    await telegramService.handleUpdate({
      update_id: 5,
      callback_query: {
        id: 'cb-style',
        from: { id: 555001, username: 'Alexey_Dev' },
        message: { message_id: menuMsg.messageId, chat: { id: 555001, type: 'private' } },
        data: 'tg_style:intrigue'
      }
    });
    assert.equal(fakeTg.callbacks.at(-1).callbackQueryId, 'cb-style');
    assert.equal((await clients['Алексей'].request('GET', '/api/me')).data.telegram.style, 'intrigue');

    // Мария adds a NEW wishlist item -> Алексей gets anonymous 'intrigue' template without leaking name/title
    const prevSentCount = fakeTg.sent.length;
    const wishRes = await clients['Мария'].request('POST', '/api/wishlist', {
      title: 'УникальныйСекретныйЭспандер123'
    });
    assert.equal(wishRes.status, 201);
    await telegramService.whenIdle();
    assert.equal(fakeTg.sent.length, prevSentCount + 1);
    const notif = fakeTg.sent.at(-1);
    assert.equal(notif.chatId, '555001');
    assert.equal(notif.text, NOTIFICATION_STYLES.find((s) => s.id === 'intrigue').message);
    assert.equal(notif.text.includes('Мария'), false);
    assert.equal(notif.text.includes('УникальныйСекретныйЭспандер123'), false);

    // Editing or deleting wishlist item does NOT spam notifications
    await clients['Мария'].request('PATCH', `/api/wishlist/${wishRes.data.item.id}`, {
      title: 'Обновлённое название'
    });
    await clients['Мария'].request('DELETE', `/api/wishlist/${wishRes.data.item.id}`);
    await telegramService.whenIdle();
    assert.equal(fakeTg.sent.length, prevSentCount + 1);

    // Toggle notifications OFF via Telegram inline button
    await telegramService.handleUpdate({
      update_id: 6,
      callback_query: {
        id: 'cb-toggle',
        from: { id: 555001, username: 'Alexey_Dev' },
        message: { message_id: menuMsg.messageId, chat: { id: 555001, type: 'private' } },
        data: 'tg_toggle'
      }
    });
    assert.equal((await clients['Алексей'].request('GET', '/api/me')).data.telegram.enabled, false);

    await clients['Мария'].request('POST', '/api/wishlist', { title: 'Второй товар пока пауза' });
    await telegramService.whenIdle();
    assert.equal(fakeTg.sent.length, prevSentCount + 1);

    // Re-enable from web API & switch style to 'short', then simulate 403 block handling
    const patchWeb = await clients['Алексей'].request('PATCH', '/api/me/telegram', {
      enabled: true,
      style: 'short'
    });
    assert.equal(patchWeb.status, 200);
    assert.equal(patchWeb.data.telegram.enabled, true);
    assert.equal(patchWeb.data.telegram.style, 'short');

    fakeTg.setSendError(new TelegramApiError('Forbidden: bot was blocked by the user', 403));
    const wishDuringBlock = await clients['Мария'].request('POST', '/api/wishlist', {
      title: 'Товар при заблокированном боте'
    });
    assert.equal(wishDuringBlock.status, 201);
    await telegramService.whenIdle();
    assert.equal((await clients['Алексей'].request('GET', '/api/me')).data.telegram.enabled, false);
    fakeTg.setSendError(null);

    // Expired token is rejected cleanly
    await store.saveTelegramLinkRequest({
      participantId: ids['Мария'],
      username: 'camila_tg',
      token: 'expiredToken1234567890',
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    });
    await telegramService.handleUpdate({
      update_id: 7,
      message: {
        message_id: 7,
        chat: { id: 555002, type: 'private' },
        from: { id: 555002, username: 'camila_tg' },
        text: '/start expiredToken1234567890'
      }
    });
    assert.match(fakeTg.sent.at(-1).text, /Срок действия кода истёк/i);

    // Unlink via web DELETE
    const unlinkRes = await clients['Алексей'].request('DELETE', '/api/me/telegram');
    assert.equal(unlinkRes.status, 200);
    assert.equal(unlinkRes.data.telegram.linked, false);
  });
});

test('handles /api/telegram/webhook secret auth, flushes serverless notifications, and avoids overriding active webhook', async () => {
  const webhookSecret = 'wh-secret-test-987654321';
  let slowSendDelayMs = 60;
  let webhookUrlInfo = 'https://secret-santa.example.com/api/telegram/webhook';
  let deleteWebhookCalls = 0;

  await withTelegramServer(
    async ({ baseUrl, adminSlug, store, telegramService, fakeTg }) => {
      const names = ['Алексей', 'Мария', 'Ольга'];
      const clients = {};
      const ids = {};
      for (const name of names) {
        const client = new TestClient(baseUrl);
        const reg = await client.request('POST', '/api/auth/register', { name, confirmed: true });
        assert.equal(reg.status, 201);
        clients[name] = client;
        ids[name] = reg.data.participant.id;
      }

      const setup = await clients['Алексей'].request('POST', `/api/${adminSlug}/setup`, {
        title: '11 класс',
        budget: '7500',
        eventDate: '28 декабря',
        passcode: 'Santa#Class2026!'
      });
      assert.equal(setup.status, 201);

      const ex = await clients['Алексей'].request('POST', `/api/${adminSlug}/exclusions`, {
        giverId: ids['Алексей'],
        receiverId: ids['Ольга'],
        mutual: false
      });
      assert.equal(ex.status, 201);
      assert.equal((await clients['Алексей'].request('POST', `/api/${adminSlug}/draw`, {})).status, 200);

      // Start should NOT delete an existing active webhook unless TELEGRAM_FORCE_POLLING=1
      await telegramService.start();
      assert.equal(deleteWebhookCalls, 0);

      // Request pending link token
      const linkStart = await clients['Алексей'].request('POST', '/api/me/telegram/link', {
        username: 'WebhookUser'
      });
      assert.equal(linkStart.status, 200);
      const token = new URL(linkStart.data.deepLink).searchParams.get('start');

      // Missing or invalid webhook secret must return 403
      const missingHeader = await fetch(`${baseUrl}/api/telegram/webhook`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ update_id: 100 })
      });
      assert.equal(missingHeader.status, 403);

      const wrongHeader = await fetch(`${baseUrl}/api/telegram/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret'
        },
        body: JSON.stringify({ update_id: 101 })
      });
      assert.equal(wrongHeader.status, 403);

      // Malformed non-object payload with valid secret returns 400
      const badPayload = await fetch(`${baseUrl}/api/telegram/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': webhookSecret
        },
        body: JSON.stringify([1, 2, 3])
      });
      assert.equal(badPayload.status, 400);

      // Valid webhook request completes linking
      const goodWebhook = await fetch(`${baseUrl}/api/telegram/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': webhookSecret
        },
        body: JSON.stringify({
          update_id: 102,
          message: {
            message_id: 10,
            chat: { id: 888001, type: 'private' },
            from: { id: 888001, username: 'webhookuser' },
            text: `/start ${token}`
          }
        })
      });
      assert.equal(goodWebhook.status, 200);
      assert.equal((await clients['Алексей'].request('GET', '/api/me')).data.telegram.linked, true);

      // On serverless (isServerless=true), POST /api/wishlist waits for async Telegram delivery
      // BEFORE sending HTTP 201 so Lambda never freezes mid-fetch.
      const beforeCount = fakeTg.sent.length;
      const wishRes = await clients['Мария'].request('POST', '/api/wishlist', {
        title: 'Секрет на миллион'
      });
      assert.equal(wishRes.status, 201);
      assert.equal(fakeTg.sent.length, beforeCount + 1);
      assert.equal(fakeTg.sent.at(-1).chatId, '888001');
      const p = await store.getParticipantById(ids['Алексей']);
      assert.equal(p.telegramChatId, '888001');
    },
    {
      configOverrides: {
        isServerless: true,
        telegramWebhookSecret: webhookSecret
      },
      configureFake: (fakeTg) => {
        const origSend = fakeTg.apiClient.sendMessage;
        fakeTg.apiClient.getWebhookInfo = async () => ({ url: webhookUrlInfo });
        fakeTg.apiClient.deleteWebhook = async () => {
          deleteWebhookCalls += 1;
          return true;
        };
        fakeTg.apiClient.sendMessage = async (payload) => {
          if (slowSendDelayMs > 0) {
            await new Promise((r) => setTimeout(r, slowSendDelayMs));
          }
          return origSend(payload);
        };
      }
    }
  );
});

test('Telegram bot admin dashboard and link/unlink notifications work strictly for ADMIN_TELEGRAM_ID without leaking pairings', async () => {
  const ADMIN_TG_ID = '5366018955';
  await withTelegramServer(
    async ({ baseUrl, adminSlug, clients: _unused, store, telegramService, fakeTg }) => {
      const names = ['Алексей', 'Мария', 'Ольга'];
      const clients = {};
      const ids = {};
      for (const name of names) {
        const client = new TestClient(baseUrl);
        const reg = await client.request('POST', '/api/auth/register', { name, confirmed: true });
        assert.equal(reg.status, 201);
        clients[name] = client;
        ids[name] = reg.data.participant.id;
      }

      await clients['Алексей'].request('POST', `/api/${adminSlug}/setup`, {
        passcode: 'Santa#Class2026!'
      });
      await clients['Алексей'].request('POST', `/api/${adminSlug}/exclusions`, {
        giverId: ids['Алексей'],
        receiverId: ids['Ольга'],
        mutual: false
      });
      await clients['Алексей'].request('POST', `/api/${adminSlug}/draw`, {});

      // Non-admin trying /admin or /status gets normal unlinked message and zero admin stats
      await telegramService.handleUpdate({
        update_id: 201,
        message: {
          message_id: 201,
          chat: { id: 777111, type: 'private' },
          from: { id: 777111, username: 'intruder' },
          text: '/admin'
        }
      });
      assert.doesNotMatch(fakeTg.sent.at(-1).text, /Статус Telegram-бота/);

      await telegramService.handleUpdate({
        update_id: 202,
        callback_query: {
          id: 'cb-evil-admin',
          from: { id: 777111, username: 'intruder' },
          message: { message_id: 1, chat: { id: 777111, type: 'private' } },
          data: 'tg_admin_status'
        }
      });
      assert.equal(fakeTg.callbacks.at(-1).text, 'Нет доступа.');

      // Admin links himself -> gets admin button in menu, NO duplicate self-link alert
      const adminLink = await clients['Алексей'].request('POST', '/api/me/telegram/link', {
        username: 'org_user'
      });
      const adminToken = new URL(adminLink.data.deepLink).searchParams.get('start');
      const sentBeforeSelf = fakeTg.sent.length;
      await telegramService.handleUpdate({
        update_id: 203,
        message: {
          message_id: 203,
          chat: { id: Number(ADMIN_TG_ID), type: 'private' },
          from: { id: Number(ADMIN_TG_ID), username: 'org_user' },
          text: `/start ${adminToken}`
        }
      });
      assert.equal(fakeTg.sent.length, sentBeforeSelf + 1);
      const adminMenuMarkup = JSON.stringify(fakeTg.sent.at(-1).replyMarkup);
      assert.match(adminMenuMarkup, /tg_admin_status/);

      // Maria links -> admin receives push notification immediately with status button
      const mariaLink = await clients['Мария'].request('POST', '/api/me/telegram/link', {
        username: 'maria_ok'
      });
      const mariaToken = new URL(mariaLink.data.deepLink).searchParams.get('start');
      await telegramService.handleUpdate({
        update_id: 204,
        message: {
          message_id: 204,
          chat: { id: 888222, type: 'private' },
          from: { id: 888222, username: 'maria_ok' },
          text: `/start ${mariaToken}`
        }
      });
      const adminLinkPush = fakeTg.sent.find(
        (m) => m.chatId === ADMIN_TG_ID && m.text.includes('Мария')
      );
      assert.ok(adminLinkPush);
      assert.match(adminLinkPush.text, /Новый пользователь привязал бота/);
      assert.match(adminLinkPush.text, /@maria_ok/);

      // Maria pauses notifications via bot, Olga only requests link (pending)
      const mariaMenu = fakeTg.sent.find((m) => m.chatId === '888222' && m.replyMarkup);
      await telegramService.handleUpdate({
        update_id: 205,
        callback_query: {
          id: 'cb-maria-off',
          from: { id: 888222, username: 'maria_ok' },
          message: { message_id: mariaMenu.messageId, chat: { id: 888222, type: 'private' } },
          data: 'tg_toggle'
        }
      });
      // Regular user menu must NOT include admin status button
      assert.equal(JSON.stringify(fakeTg.edited.at(-1).replyMarkup).includes('tg_admin_status'), false);

      await clients['Ольга'].request('POST', '/api/me/telegram/link', { username: 'olga_wait' });

      // Admin checks /status -> sees exact link/notification breakdown and NEVER pairings or tokens
      await telegramService.handleUpdate({
        update_id: 206,
        message: {
          message_id: 206,
          chat: { id: Number(ADMIN_TG_ID), type: 'private' },
          from: { id: Number(ADMIN_TG_ID), username: 'org_user' },
          text: '/status'
        }
      });
      const statusMsg = fakeTg.sent.at(-1);
      assert.equal(statusMsg.chatId, ADMIN_TG_ID);
      assert.match(statusMsg.text, /Привязали ТГ: 2 \(уведомляет: 1 · пауза: 1\)/);
      assert.match(statusMsg.text, /Алексей \(@org_user\) — 🔔 уведомляет/);
      assert.match(statusMsg.text, /Мария \(@maria_ok\) — 🔕 пауза/);
      assert.match(statusMsg.text, /Ольга \(@olga_wait\)/);
      assert.equal(statusMsg.text.includes('дарит'), false);
      assert.equal(statusMsg.text.includes(mariaToken), false);

      // Verify back button works and Maria unlinking notifies admin
      await telegramService.handleUpdate({
        update_id: 207,
        callback_query: {
          id: 'cb-admin-back',
          from: { id: Number(ADMIN_TG_ID), username: 'org_user' },
          message: { message_id: statusMsg.messageId, chat: { id: Number(ADMIN_TG_ID), type: 'private' } },
          data: 'tg_admin_back'
        }
      });
      assert.match(fakeTg.edited.at(-1).text, /Уведомления/);

      await clients['Мария'].request('DELETE', '/api/me/telegram');
      await telegramService.whenIdle();
      const unlinkPush = fakeTg.sent.find(
        (m) => m.chatId === ADMIN_TG_ID && m.text.includes('Отвязал(а) бота: Мария')
      );
      assert.ok(unlinkPush);

      // Verify store.listTelegramStatuses never emits recipientId or linkToken
      const statuses = await store.listTelegramStatuses();
      assert.equal(statuses.length, 3);
      for (const s of statuses) {
        assert.equal('recipientId' in s, false);
        assert.equal('accessCodeHash' in s, false);
        assert.equal('telegramLinkToken' in s, false);
        assert.equal('telegramChatId' in s, false);
      }
    },
    {
      configOverrides: {
        telegramAdminChatId: ADMIN_TG_ID
      }
    }
  );
});
