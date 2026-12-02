const crypto = require('node:crypto');
const { validateTelegramStyle } = require('./validation');
const { resolveRoster } = require('./roster');

const TELEGRAM_MAX_TEXT_LENGTH = 3900;

const BOT_COMMANDS = Object.freeze([
  Object.freeze({ command: 'menu', description: 'Настройки уведомлений' }),
  Object.freeze({ command: 'start', description: 'Статус подключения' })
]);

const NOTIFICATION_STYLES = Object.freeze([
  Object.freeze({
    id: 'classic',
    label: 'Классика',
    emoji: '🎁',
    message: '🎁 В вишлисте твоего получателя появилось новое желание.'
  }),
  Object.freeze({
    id: 'intrigue',
    label: 'Интрига',
    emoji: '✨',
    message: '✨ В «Кому дарю» появилось кое-что новое 👀'
  }),
  Object.freeze({
    id: 'short',
    label: 'Коротко',
    emoji: '⚡',
    message: '⚡ +1 желание в «Кому дарю».'
  }),
  Object.freeze({
    id: 'festive',
    label: 'Новогоднее',
    emoji: '🎅',
    message: '🎅 Новое желание в списке подарков! Загляни на сайт.'
  })
]);

const STYLE_BY_ID = new Map(NOTIFICATION_STYLES.map((style) => [style.id, style]));

function getNotificationStyle(styleId) {
  return STYLE_BY_ID.get(styleId) || NOTIFICATION_STYLES[0];
}

class TelegramApiError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = 'TelegramApiError';
    this.status = status;
  }
}

function makeTelegramHttpClient(botToken) {
  const baseUrl = `https://api.telegram.org/bot${botToken}`;

  async function call(method, payload = undefined, { timeoutMs = 10000, signal = null } = {}) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    const options = {
      method: payload === undefined ? 'GET' : 'POST',
      signal: combinedSignal,
      headers: {}
    };
    if (payload !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(payload);
    }

    const res = await fetch(`${baseUrl}/${method}`, options);
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.ok !== true) {
      const code = Number(data?.error_code || res.status || 500);
      const desc = data?.description || `Telegram API error (${code})`;
      throw new TelegramApiError(desc, code);
    }
    return data.result;
  }

  return {
    getMe: (opts) => call('getMe', undefined, opts),
    getWebhookInfo: (opts) => call('getWebhookInfo', undefined, opts),
    setWebhook: ({ url, secretToken = '', dropPendingUpdates = false } = {}, opts) =>
      call(
        'setWebhook',
        {
          url,
          ...(secretToken ? { secret_token: secretToken } : {}),
          allowed_updates: ['message', 'callback_query'],
          drop_pending_updates: Boolean(dropPendingUpdates)
        },
        opts
      ),
    deleteWebhook: (opts) => call('deleteWebhook', { drop_pending_updates: false }, opts),
    setMyCommands: (commands, opts) => call('setMyCommands', { commands }, opts),
    getUpdates: ({ offset = 0, timeout = 20, signal = null } = {}) =>
      call(
        'getUpdates',
        { offset, timeout, allowed_updates: ['message', 'callback_query'] },
        { timeoutMs: (timeout + 10) * 1000, signal }
      ),
    sendMessage: ({ chatId, text, replyMarkup }) =>
      call('sendMessage', {
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {})
      }),
    editMessageText: ({ chatId, messageId, text, replyMarkup }) =>
      call('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text,
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {})
      }),
    answerCallbackQuery: ({ callbackQueryId, text = '' }) =>
      call('answerCallbackQuery', {
        callback_query_id: callbackQueryId,
        ...(text ? { text } : {})
      })
  };
}

function buildMenuPayload(participant, prefixLine = '', { isAdmin = false } = {}) {
  const style = getNotificationStyle(participant.telegramStyle);
  const enabled = Boolean(participant.telegramEnabled);
  const statusLabel = enabled ? '🔔 Вкл' : '🔕 Выкл';
  const usernameText = participant.telegramUsername ? ` · @${participant.telegramUsername}` : '';

  const lines = [];
  if (prefixLine) lines.push(prefixLine, '');
  lines.push(
    `🎄 Уведомления${usernameText}`,
    `Статус: ${statusLabel}`,
    `Вариант: ${style.emoji} ${style.label}`,
    '',
    `«${style.message}»`
  );
  const text = lines.join('\n');

  const styleButton = (item) => ({
    text: `${item.id === style.id ? '✅ ' : `${item.emoji} `}${item.label}`,
    callback_data: `tg_style:${item.id}`
  });

  const inlineKeyboard = [
    [
      {
        text: enabled ? '🔕 Выключить' : '🔔 Включить',
        callback_data: 'tg_toggle'
      }
    ],
    [styleButton(NOTIFICATION_STYLES[0]), styleButton(NOTIFICATION_STYLES[1])],
    [styleButton(NOTIFICATION_STYLES[2]), styleButton(NOTIFICATION_STYLES[3])],
    [
      { text: '🧪 Тест', callback_data: 'tg_test' },
      { text: '🔌 Отвязать', callback_data: 'tg_unlink' }
    ]
  ];

  if (isAdmin) {
    inlineKeyboard.push([{ text: '📊 Статус бота (админ)', callback_data: 'tg_admin_status' }]);
  }

  return {
    text,
    replyMarkup: { inline_keyboard: inlineKeyboard }
  };
}

function formatAdminStatusText({ settings, rows, rosterCount }) {
  const linkedRows = rows.filter((r) => r.linked);
  const notifiedRows = linkedRows.filter((r) => r.enabled);
  const pausedRows = linkedRows.filter((r) => !r.enabled);
  const pendingRows = rows.filter((r) => !r.linked && r.pendingUsername);
  const unlinkedRows = rows.filter((r) => !r.linked && !r.pendingUsername);

  const lines = [
    '📊 Статус Telegram-бота',
    '',
    `Участников в базе: ${rows.length}${rosterCount > 0 ? ` / ${rosterCount}` : ''}`,
    `Привязали ТГ: ${linkedRows.length} (уведомляет: ${notifiedRows.length} · пауза: ${pausedRows.length})`,
    `Жеребьёвка: ${settings.drawnAt ? 'проведена' : 'ещё не проведена'}`
  ];

  if (linkedRows.length > 0) {
    lines.push('', 'Привязали и получают уведомления:');
    for (const item of [...notifiedRows, ...pausedRows]) {
      const handle = item.username ? ` (@${item.username})` : '';
      const badge = item.enabled ? '🔔 уведомляет' : '🔕 пауза';
      const styleLabel = getNotificationStyle(item.style).label;
      lines.push(`• ${item.name}${handle} — ${badge} (${styleLabel})`);
    }
  } else {
    lines.push('', 'Пока никто не привязал Telegram-бота.');
  }

  if (pendingRows.length > 0) {
    lines.push('', 'Запросили код, ждут /start:');
    for (const item of pendingRows) {
      lines.push(`• ${item.name} (@${item.pendingUsername})`);
    }
  }

  if (unlinkedRows.length > 0) {
    lines.push('', `Без ТГ (из вошедших): ${unlinkedRows.map((r) => r.name).join(', ')}`);
  }

  const joined = lines.join('\n');
  if (joined.length <= TELEGRAM_MAX_TEXT_LENGTH) return joined;
  return `${joined.slice(0, TELEGRAM_MAX_TEXT_LENGTH - 20)}\n… (сокращено)`;
}

function buildUnlinkConfirmPayload() {
  return {
    text: 'Отвязать Telegram от профиля?',
    replyMarkup: {
      inline_keyboard: [
        [
          { text: '✅ Отвязать', callback_data: 'tg_unlink_confirm' },
          { text: 'Отмена', callback_data: 'tg_unlink_cancel' }
        ]
      ]
    }
  };
}

function abortableSleep(ms, signal) {
  if (!signal || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function createTelegramService({ store, config, apiClient = null, logger = console }) {
  const token = String(config?.telegramBotToken || '').trim();
  const enabled = Boolean(token || apiClient);
  const client = apiClient || (token ? makeTelegramHttpClient(token) : null);
  const adminChatIds = new Set(
    String(config?.telegramAdminChatId || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
  );

  function isAdminChat(chatId) {
    const id = String(chatId || '').trim();
    return Boolean(id && adminChatIds.has(id));
  }

  function isAdminActor(chatId, fromId) {
    return isAdminChat(chatId) && isAdminChat(fromId);
  }

  let botUsername = String(config?.telegramBotUsername || '').trim().replace(/^@/, '');
  let initPromise = null;
  let pollingLoopPromise = null;
  let stopController = null;
  const pendingNotifications = new Set();

  async function ensureBotUsername() {
    if (botUsername) return botUsername;
    if (!client) return '';
    if (!initPromise) {
      initPromise = (async () => {
        try {
          const me = await client.getMe();
          if (me?.username) botUsername = String(me.username).trim();
          return botUsername;
        } catch (err) {
          logger.warn('[Telegram] Не удалось получить данные бота (getMe):', err.message);
          return '';
        } finally {
          initPromise = null;
        }
      })();
    }
    return initPromise;
  }

  async function safeSendMessage(chatId, text, replyMarkup = undefined) {
    if (!client || !chatId) return false;
    try {
      await client.sendMessage({ chatId, text, replyMarkup });
      return true;
    } catch (err) {
      if (err?.status === 403 || (err?.status === 400 && /chat not found|blocked/i.test(err.message))) {
        const owner = await store.getParticipantByTelegramChatId(chatId).catch(() => null);
        if (owner) {
          await store.updateTelegramPreferences({ participantId: owner.id, enabled: false }).catch(() => {});
        }
      } else {
        logger.warn('[Telegram] Ошибка отправки сообщения:', err.message);
      }
      return false;
    }
  }

  async function safeAnswerCallback(callbackQueryId, text = '') {
    if (!client || !callbackQueryId) return;
    try {
      await client.answerCallbackQuery({ callbackQueryId, text });
    } catch {
      // ignore stale callback query acknowledgement errors
    }
  }

  async function safeEditMenu(chatId, messageId, payload) {
    if (!client) return;
    try {
      await client.editMessageText({
        chatId,
        messageId,
        text: payload.text,
        replyMarkup: payload.replyMarkup
      });
    } catch (err) {
      if (!/message is not modified/i.test(String(err?.message || ''))) {
        await safeSendMessage(chatId, payload.text, payload.replyMarkup);
      }
    }
  }

  async function notifyAdmins(text, replyMarkup = undefined) {
    if (!client || adminChatIds.size === 0 || !text) return;
    await Promise.allSettled(
      [...adminChatIds].map((adminId) => safeSendMessage(adminId, text, replyMarkup))
    );
  }

  async function notifyAdminParticipantUnlinked(participant) {
    if (!participant || adminChatIds.size === 0) return;
    if (isAdminChat(participant.telegramChatId)) return;
    const handle = participant.telegramUsername ? ` (@${participant.telegramUsername})` : '';
    await notifyAdmins(`🔌 Отвязал(а) бота: ${participant.name}${handle}`, {
      inline_keyboard: [[{ text: '📊 Статус бота', callback_data: 'tg_admin_status' }]]
    });
  }

  async function buildAdminStatusPayload({ showBackButton = false } = {}) {
    const [settings, rows] = await Promise.all([
      store.getSettings(),
      typeof store.listTelegramStatuses === 'function' ? store.listTelegramStatuses() : []
    ]);
    const rosterCount = resolveRoster(settings, config).length;
    const row = [{ text: '🔄 Обновить', callback_data: 'tg_admin_status' }];
    if (showBackButton) {
      row.push({ text: '← Моё меню', callback_data: 'tg_admin_back' });
    }
    return {
      text: formatAdminStatusText({ settings, rows, rosterCount }),
      replyMarkup: { inline_keyboard: [row] }
    };
  }

  async function handleStartToken(msg, linkToken) {
    const chatId = String(msg.chat.id);
    const adminActor = isAdminActor(chatId, msg.from?.id);
    const now = new Date().toISOString();
    const participant = await store.getParticipantByTelegramLinkToken(linkToken);

    if (!participant) {
      const existing = await store.getParticipantByTelegramChatId(chatId);
      if (existing) {
        const menu = buildMenuPayload(existing, '', { isAdmin: adminActor });
        await safeSendMessage(chatId, menu.text, menu.replyMarkup);
        return;
      }
      await safeSendMessage(chatId, 'Код недействителен. Запроси новый на сайте.');
      return;
    }

    if (!participant.telegramLinkExpiresAt || participant.telegramLinkExpiresAt <= now) {
      await safeSendMessage(chatId, 'Срок действия кода истёк. Запроси новый на сайте.');
      return;
    }

    const actualUsername = String(msg.from?.username || '').replace(/^@/, '').toLowerCase();
    const expectedUsername = String(participant.telegramPendingUsername || '')
      .replace(/^@/, '')
      .toLowerCase();

    if (!actualUsername) {
      await safeSendMessage(chatId, 'В Telegram не задан @username. Установи его в настройках.');
      return;
    }

    if (actualUsername !== expectedUsername) {
      await safeSendMessage(
        chatId,
        `Код создан для @${expectedUsername}, а не @${actualUsername}.`
      );
      return;
    }

    const result = await store.completeTelegramLink({
      participantId: participant.id,
      chatId,
      userId: msg.from?.id ? String(msg.from.id) : chatId,
      username: actualUsername,
      linkedAt: now
    });

    if (!result.ok && result.reason === 'already_linked_other') {
      await safeSendMessage(chatId, 'Этот Telegram уже привязан к другому участнику.');
      return;
    }

    const menu = buildMenuPayload(result.participant, `✅ @${actualUsername} привязан`, {
      isAdmin: adminActor
    });
    await safeSendMessage(chatId, menu.text, menu.replyMarkup);

    if (adminChatIds.size > 0 && !isAdminChat(chatId)) {
      await notifyAdmins(
        [
          '🔗 Новый пользователь привязал бота',
          `👤 ${result.participant.name} (@${actualUsername})`,
          `Уведомления: ${result.participant.telegramEnabled ? '🔔 включены' : '🔕 выключены'}`
        ].join('\n'),
        {
          inline_keyboard: [[{ text: '📊 Статус бота', callback_data: 'tg_admin_status' }]]
        }
      );
    }
  }

  async function handleMessage(msg) {
    if (!msg || !msg.chat || msg.chat.type !== 'private') return;
    const chatId = String(msg.chat.id);
    const adminActor = isAdminActor(chatId, msg.from?.id);
    const text = String(msg.text || '').trim();

    const startMatch = text.match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S+))?/i);
    if (startMatch) {
      const rawPayload = startMatch[1] || '';
      if (rawPayload) {
        if (!/^[A-Za-z0-9_-]{8,64}$/.test(rawPayload)) {
          await safeSendMessage(chatId, 'Код недействителен. Запроси новый на сайте.');
          return;
        }
        await handleStartToken(msg, rawPayload);
        return;
      }
      const existing = await store.getParticipantByTelegramChatId(chatId);
      if (existing) {
        const menu = buildMenuPayload(existing, '', { isAdmin: adminActor });
        await safeSendMessage(chatId, menu.text, menu.replyMarkup);
      } else if (adminActor) {
        const statusPayload = await buildAdminStatusPayload({ showBackButton: false });
        await safeSendMessage(chatId, statusPayload.text, statusPayload.replyMarkup);
      } else {
        await safeSendMessage(chatId, 'Подключи уведомления на сайте: «Кому дарю» → «Уведомлять в ТГ».');
      }
      return;
    }

    if (adminActor && /^\/(admin|status|stats)(?:@[A-Za-z0-9_]+)?$/i.test(text)) {
      const existing = await store.getParticipantByTelegramChatId(chatId);
      const statusPayload = await buildAdminStatusPayload({ showBackButton: Boolean(existing) });
      await safeSendMessage(chatId, statusPayload.text, statusPayload.replyMarkup);
      return;
    }

    if (/^\/(menu|settings|help)(?:@[A-Za-z0-9_]+)?$/i.test(text)) {
      const existing = await store.getParticipantByTelegramChatId(chatId);
      if (!existing) {
        if (adminActor) {
          const statusPayload = await buildAdminStatusPayload({ showBackButton: false });
          await safeSendMessage(chatId, statusPayload.text, statusPayload.replyMarkup);
          return;
        }
        await safeSendMessage(chatId, 'Профиль не привязан. Настрой на сайте в «Кому дарю».');
        return;
      }
      const menu = buildMenuPayload(existing, '', { isAdmin: adminActor });
      await safeSendMessage(chatId, menu.text, menu.replyMarkup);
      return;
    }

    const existing = await store.getParticipantByTelegramChatId(chatId);
    if (existing) {
      const menu = buildMenuPayload(existing, '', { isAdmin: adminActor });
      await safeSendMessage(chatId, menu.text, menu.replyMarkup);
    } else if (adminActor) {
      const statusPayload = await buildAdminStatusPayload({ showBackButton: false });
      await safeSendMessage(chatId, statusPayload.text, statusPayload.replyMarkup);
    } else {
      await safeSendMessage(chatId, 'Подключи уведомления на сайте: «Кому дарю» → «Уведомлять в ТГ».');
    }
  }

  async function handleCallbackQuery(query) {
    if (!query || !query.id) return;
    if (query.message?.chat?.type && query.message.chat.type !== 'private') return;
    const chatId = query.message?.chat?.id ? String(query.message.chat.id) : String(query.from?.id || '');
    const adminActor = isAdminActor(chatId, query.from?.id);
    const messageId = query.message?.message_id;
    const data = String(query.data || '');

    if (data === 'tg_admin_status' || data === 'tg_admin_back') {
      if (!adminActor) {
        await safeAnswerCallback(query.id, 'Нет доступа.');
        return;
      }
      const linked = await store.getParticipantByTelegramChatId(chatId);
      if (data === 'tg_admin_status') {
        const payload = await buildAdminStatusPayload({ showBackButton: Boolean(linked) });
        await safeAnswerCallback(query.id, 'Статус обновлён');
        if (messageId) {
          await safeEditMenu(chatId, messageId, payload);
        } else {
          await safeSendMessage(chatId, payload.text, payload.replyMarkup);
        }
        return;
      }
      if (!linked) {
        await safeAnswerCallback(query.id);
        return;
      }
      await safeAnswerCallback(query.id);
      if (messageId) {
        await safeEditMenu(chatId, messageId, buildMenuPayload(linked, '', { isAdmin: true }));
      }
      return;
    }

    const participant = await store.getParticipantByTelegramChatId(chatId);
    if (!participant) {
      await safeAnswerCallback(query.id, 'Профиль не привязан. Подключи бота через сайт.');
      return;
    }

    if (data === 'tg_toggle') {
      const updated = await store.updateTelegramPreferences({
        participantId: participant.id,
        enabled: !participant.telegramEnabled
      });
      if (!updated) {
        await safeAnswerCallback(query.id, 'Профиль не привязан. Подключи бота через сайт.');
        return;
      }
      await safeAnswerCallback(
        query.id,
        updated.telegramEnabled ? 'Уведомления включены' : 'Уведомления выключены'
      );
      if (messageId) {
        await safeEditMenu(chatId, messageId, buildMenuPayload(updated, '', { isAdmin: adminActor }));
      }
      return;
    }

    if (data.startsWith('tg_style:')) {
      const rawStyle = data.slice('tg_style:'.length);
      const parsed = validateTelegramStyle(rawStyle);
      if (!parsed.ok) {
        await safeAnswerCallback(query.id, 'Неизвестный стиль.');
        return;
      }
      const updated = await store.updateTelegramPreferences({
        participantId: participant.id,
        style: parsed.value
      });
      if (!updated) {
        await safeAnswerCallback(query.id, 'Профиль не привязан. Подключи бота через сайт.');
        return;
      }
      const styleObj = getNotificationStyle(updated.telegramStyle);
      await safeAnswerCallback(query.id, `Выбран стиль: ${styleObj.label}`);
      if (messageId) {
        await safeEditMenu(chatId, messageId, buildMenuPayload(updated, '', { isAdmin: adminActor }));
      }
      return;
    }

    if (data === 'tg_test') {
      const styleObj = getNotificationStyle(participant.telegramStyle);
      await safeAnswerCallback(query.id, 'Отправлено');
      await safeSendMessage(chatId, styleObj.message);
      return;
    }

    if (data === 'tg_unlink') {
      await safeAnswerCallback(query.id);
      if (messageId) {
        await safeEditMenu(chatId, messageId, buildUnlinkConfirmPayload());
      }
      return;
    }

    if (data === 'tg_unlink_cancel') {
      await safeAnswerCallback(query.id, 'Отменено');
      if (messageId) {
        await safeEditMenu(chatId, messageId, buildMenuPayload(participant, '', { isAdmin: adminActor }));
      }
      return;
    }

    if (data === 'tg_unlink_confirm') {
      await store.unlinkTelegram(participant.id);
      await safeAnswerCallback(query.id, 'Отвязано');
      if (messageId) {
        await safeEditMenu(chatId, messageId, {
          text: '🔌 Telegram отвязан.'
        });
      }
      await notifyAdminParticipantUnlinked(participant);
      return;
    }

    await safeAnswerCallback(query.id);
  }

  async function handleUpdate(update) {
    if (!update || typeof update !== 'object') return;
    if (update.message) {
      await handleMessage(update.message);
    } else if (update.callback_query) {
      await handleCallbackQuery(update.callback_query);
    }
  }

  /**
   * Notify the Secret Santa assigned to `recipientParticipantId` when a new item is added.
   * Never exposes the recipient's name or the item's title.
   * @param {string} recipientParticipantId
   */
  function notifyRecipientWishlistAdded(recipientParticipantId) {
    if (!client || !recipientParticipantId) return Promise.resolve();

    const task = (async () => {
      try {
        const settings = await store.getSettings();
        if (!settings.drawnAt) return;

        const santa = await store.findSantaForRecipient(recipientParticipantId);
        if (!santa || santa.id === recipientParticipantId) return;
        if (!santa.telegramChatId || !santa.telegramEnabled) return;

        const style = getNotificationStyle(santa.telegramStyle);
        await safeSendMessage(santa.telegramChatId, style.message);
      } catch (err) {
        logger.warn('[Telegram] Не удалось обработать уведомление:', err.message);
      }
    })();

    pendingNotifications.add(task);
    task.finally(() => pendingNotifications.delete(task));
    return task;
  }

  function getWebhookSecret() {
    const explicit = String(config?.telegramWebhookSecret || '').trim();
    if (explicit) return explicit;
    if (!token) return '';
    return crypto
      .createHmac('sha256', token)
      .update('tayny-santa-tg-webhook-v1')
      .digest('hex')
      .slice(0, 48);
  }

  async function setupWebhook({ url, secretToken = getWebhookSecret(), dropPendingUpdates = false } = {}) {
    if (!client || !url) {
      return { ok: false, reason: 'not_configured' };
    }
    await client.setWebhook({ url, secretToken, dropPendingUpdates });
    await client.setMyCommands(BOT_COMMANDS);
    const resolvedName = await ensureBotUsername();
    return { ok: true, botUsername: resolvedName, webhookUrl: url };
  }

  async function whenIdle() {
    while (pendingNotifications.size > 0) {
      await Promise.allSettled([...pendingNotifications]);
    }
  }

  async function start() {
    if (!client || pollingLoopPromise) return;
    stopController = new AbortController();
    const signal = stopController.signal;

    const resolvedName = await ensureBotUsername();
    const forcePolling = process.env.TELEGRAM_FORCE_POLLING === '1';
    try {
      if (typeof client.getWebhookInfo === 'function' && !forcePolling) {
        const info = await client.getWebhookInfo({ signal });
        if (info?.url) {
          logger.warn(
            `[Telegram] Обнаружен активный webhook (${info.url}). Локальный polling пропущен; для локальной отладки задайте TELEGRAM_FORCE_POLLING=1.`
          );
          stopController = null;
          return;
        }
      }
      await client.deleteWebhook({ signal });
      await client.setMyCommands(BOT_COMMANDS, { signal });
    } catch (err) {
      if (!signal.aborted) {
        logger.warn('[Telegram] Предупреждение инициализации:', err.message);
      }
    }

    if (resolvedName) {
      logger.log(`Telegram-бот активен: @${resolvedName}`);
    }

    pollingLoopPromise = (async () => {
      let offset = Number(await store.getSettingValue('telegram_update_offset').catch(() => 0)) || 0;
      while (!signal.aborted) {
        try {
          const updates = await client.getUpdates({ offset, timeout: 20, signal });
          for (const update of updates) {
            try {
              await handleUpdate(update);
            } catch (err) {
              logger.warn('[Telegram] Ошибка обработки update:', err.message);
            }
            if (typeof update.update_id === 'number' && update.update_id >= offset) {
              offset = update.update_id + 1;
              await store.setSettingValue('telegram_update_offset', String(offset)).catch(() => {});
            }
          }
        } catch (err) {
          if (signal.aborted || err?.name === 'AbortError') break;
          if (err?.status === 409) {
            logger.warn('[Telegram] Конфликт polling (409): запущен другой экземпляр бота. Повтор через 10 сек.');
            await abortableSleep(10000, signal);
          } else {
            logger.warn('[Telegram] Ошибка polling:', err.message);
            await abortableSleep(2500, signal);
          }
        }
      }
    })();
  }

  async function stop() {
    if (stopController) {
      stopController.abort();
      stopController = null;
    }
    if (pollingLoopPromise) {
      await Promise.allSettled([pollingLoopPromise]);
      pollingLoopPromise = null;
    }
    await whenIdle();
  }

  return {
    isEnabled: () => enabled,
    getBotUsername: () => botUsername,
    getWebhookSecret,
    setupWebhook,
    ensureBotUsername,
    handleUpdate,
    notifyRecipientWishlistAdded,
    notifyAdminParticipantUnlinked,
    whenIdle,
    start,
    stop
  };
}

module.exports = {
  NOTIFICATION_STYLES,
  getNotificationStyle,
  TelegramApiError,
  makeTelegramHttpClient,
  createTelegramService
};
