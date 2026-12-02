import { api } from '../api.js';
import {
  avatarBadge,
  clear,
  el,
  formatChatTime,
  pluralRu,
  showToast,
  svgIcon
} from '../dom.js';

const ACTIVE_POLL_MS = 1400;
const POLL_BACKOFF_STEPS = [1400, 1400, 2800, 5500, 11000];
const MAX_CHAT_LENGTH = 800;

function pluralMessages(count) {
  return pluralRu(count, 'сообщение', 'сообщения', 'сообщений');
}

function buildMessageBubble(msg, { onReply, onJumpToMessage, fresh = false, pending = false }) {
  const isMine = Boolean(msg.isMine);
  const isAnon = Boolean(msg.anonymous);
  const classes = ['chat-msg'];
  if (isMine) classes.push('chat-msg--mine');
  if (isAnon) classes.push('chat-msg--anon');
  if (fresh) classes.push('chat-msg--fresh');
  if (pending) classes.push('chat-msg--pending');

  const senderAvatar = isAnon
    ? el(
        'span',
        { className: 'chat-anon-avatar', 'aria-hidden': 'true' },
        svgIcon('eyeOff', 15)
      )
    : avatarBadge({
        name: msg.authorName,
        avatarUrl: msg.avatarUrl || '',
        size: 'sm',
        zoomable: Boolean(msg.avatarUrl)
      });

  let senderLabel = msg.authorName;
  if (isMine && isAnon) senderLabel = 'Вы · Анонимно';
  else if (isMine) senderLabel = `${msg.authorName} (вы)`;

  const headerRow = el(
    'div',
    { className: 'chat-msg-head' },
    el(
      'div',
      { className: 'chat-msg-author' },
      el(
        'span',
        { className: isAnon ? 'chat-msg-name chat-msg-name--anon' : 'chat-msg-name' },
        senderLabel
      ),
      isAnon ? el('span', { className: 'chat-anon-tag' }, 'инкогнито') : null
    ),
    el(
      'span',
      { className: 'chat-msg-time nums' },
      pending ? 'Отправка…' : formatChatTime(msg.createdAt)
    )
  );

  const replyBlock = msg.replyTo
    ? el(
        'button',
        {
          type: 'button',
          className: 'chat-reply-quote',
          onClick: () => onJumpToMessage(msg.replyTo.id)
        },
        el(
          'div',
          { className: 'chat-reply-author' },
          `Ответ · ${msg.replyTo.anonymous ? 'Аноним' : msg.replyTo.authorName}`
        ),
        el('div', { className: 'chat-reply-snippet' }, msg.replyTo.bodySnippet)
      )
    : null;

  const replyBtn = el(
    'button',
    {
      type: 'button',
      className: 'chat-reply-btn',
      onClick: () => onReply(msg)
    },
    svgIcon('reply', 13),
    'Ответить'
  );

  const bubble = el(
    'div',
    { className: 'chat-bubble' },
    headerRow,
    replyBlock,
    el('div', { className: 'chat-msg-body pre-wrap' }, msg.body),
    !pending ? el('div', { className: 'chat-msg-foot' }, replyBtn) : null
  );

  return el('article', { className: classes.join(' '), 'data-msg-id': msg.id }, isMine ? null : senderAvatar, bubble);
}

export async function renderChatView(container, { participant, isCancelled = () => false }) {
  let messages = [];
  const seenIds = new Set();
  let anonymousMode = false;
  let replyTo = null;
  let sending = false;
  let destroyed = false;
  let pollTimer = null;
  let highlightTimer = null;
  let pollStepIndex = 0;
  let inFlightPoll = null;
  let tempSeq = 0;

  try {
    const res = await api.get('/api/chat');
    if (destroyed || isCancelled()) {
      return { cleanup: () => {} };
    }
    for (const msg of res.messages || []) {
      if (!seenIds.has(msg.id)) {
        seenIds.add(msg.id);
        messages.push(msg);
      }
    }
  } catch (err) {
    if (destroyed || isCancelled()) {
      return { cleanup: () => {} };
    }
    container.appendChild(el('div', { className: 'empty-state' }, err.message));
    return { cleanup: () => {} };
  }

  if (destroyed || isCancelled()) {
    return { cleanup: () => {} };
  }

  const countPill = el('span', { className: 'pill nums' }, pluralMessages(messages.length));
  const feedEl = el('div', { className: 'chat-feed', role: 'log', 'aria-live': 'polite' });
  const replySlot = el('div');
  const modeHint = el('div', { className: 'chat-mode-hint' }, '');
  const charCountEl = el('span', { className: 'chat-char-count nums hidden' }, '');

  const textarea = el('textarea', {
    className: 'input chat-textarea',
    rows: 1,
    maxLength: MAX_CHAT_LENGTH,
    placeholder: 'Сообщение…'
  });

  const sendBtn = el(
    'button',
    {
      type: 'submit',
      className: 'btn btn-primary chat-send-btn',
      disabled: true
    },
    svgIcon('send', 15),
    el('span', { className: 'chat-send-label' }, 'Отправить')
  );

  const openModeBtn = el(
    'button',
    {
      type: 'button',
      className: 'chat-mode-btn',
      onClick: () => setAnonymousMode(false)
    },
    el('span', { className: 'chat-mode-dot chat-mode-dot--open', 'aria-hidden': 'true' }),
    `От имени ${participant.name}`
  );

  const anonModeBtn = el(
    'button',
    {
      type: 'button',
      className: 'chat-mode-btn',
      onClick: () => setAnonymousMode(true)
    },
    svgIcon('eyeOff', 14),
    'Анонимно'
  );

  function syncComposerControls() {
    openModeBtn.classList.toggle('is-active', !anonymousMode);
    openModeBtn.setAttribute('aria-pressed', anonymousMode ? 'false' : 'true');
    anonModeBtn.classList.toggle('is-active', anonymousMode);
    anonModeBtn.classList.toggle('is-anon-active', anonymousMode);
    anonModeBtn.setAttribute('aria-pressed', anonymousMode ? 'true' : 'false');

    modeHint.classList.toggle('chat-mode-hint--anon', anonymousMode);
    modeHint.textContent = anonymousMode
      ? 'Режим инкогнито: никто в классе не узнает, кто отправил это сообщение.'
      : `Сообщение увидят от твоего имени — ${participant.name}.`;

    const len = textarea.value.trim().length;
    const rawLen = textarea.value.length;
    sendBtn.disabled = sending || len === 0;
    if (rawLen >= 600) {
      charCountEl.classList.remove('hidden');
      charCountEl.textContent = `${rawLen} / ${MAX_CHAT_LENGTH}`;
    } else {
      charCountEl.classList.add('hidden');
      charCountEl.textContent = '';
    }
  }

  function setAnonymousMode(nextAnon) {
    anonymousMode = Boolean(nextAnon);
    syncComposerControls();
  }

  function renderReplyBanner() {
    clear(replySlot);
    if (!replyTo) return;
    const targetName = replyTo.anonymous ? 'Аноним' : replyTo.authorName;
    replySlot.appendChild(
      el(
        'div',
        { className: 'chat-reply-banner' },
        el(
          'div',
          { className: 'chat-reply-banner-info' },
          el('div', { className: 'chat-reply-author' }, `Ответ для ${targetName}`),
          el('div', { className: 'chat-reply-snippet' }, replyTo.body)
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'icon-btn chat-reply-clear',
            ariaLabel: 'Отменить ответ',
            onClick: () => {
              replyTo = null;
              renderReplyBanner();
            }
          },
          svgIcon('close', 14)
        )
      )
    );
  }

  function jumpToMessage(targetId) {
    if (!targetId) return;
    let targetEl = null;
    for (const child of feedEl.children) {
      if (child instanceof HTMLElement && child.dataset.msgId === targetId) {
        targetEl = child;
        break;
      }
    }
    if (!targetEl) {
      showToast('Исходное сообщение не найдено в ленте.', true);
      return;
    }

    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    for (const child of feedEl.children) {
      if (child instanceof HTMLElement) child.classList.remove('chat-msg--highlight');
    }
    void targetEl.offsetWidth;
    targetEl.classList.add('chat-msg--highlight');
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => {
      if (!destroyed) targetEl.classList.remove('chat-msg--highlight');
    }, 1700);
  }

  function appendNewMessages(newItems, { forceScroll = false, animate = false } = {}) {
    if (!newItems || newItems.length === 0) return;
    const nearBottom =
      forceScroll ||
      feedEl.scrollHeight <= feedEl.clientHeight + 8 ||
      feedEl.scrollHeight - feedEl.scrollTop - feedEl.clientHeight < 90;

    const emptyNode = feedEl.querySelector('.chat-empty');
    if (emptyNode) emptyNode.remove();

    for (const msg of newItems) {
      feedEl.appendChild(
        buildMessageBubble(msg, {
          fresh: animate,
          onReply: (target) => {
            replyTo = target;
            renderReplyBanner();
            textarea.focus();
          },
          onJumpToMessage: jumpToMessage
        })
      );
    }
    countPill.textContent = pluralMessages(messages.length);

    if (nearBottom) {
      requestAnimationFrame(() => {
        if (!destroyed) feedEl.scrollTop = feedEl.scrollHeight;
      });
    }
  }

  function renderFeed({ scrollToBottom = false } = {}) {
    clear(feedEl);
    countPill.textContent = pluralMessages(messages.length);

    if (messages.length === 0) {
      feedEl.appendChild(
        el(
          'div',
          { className: 'chat-empty' },
          el('p', { className: 'chat-empty-title' }, 'Общий чат пока пуст'),
          el(
            'p',
            { className: 'section-sub' },
            'Спроси что-нибудь у получателя анонимно или напиши классу от своего имени. Переписка сохраняется для всех.'
          )
        )
      );
      return;
    }

    appendNewMessages(messages, { forceScroll: scrollToBottom, animate: false });
  }

  function scheduleNextPoll() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (destroyed || isCancelled() || document.visibilityState !== 'visible') return;
    const delay = POLL_BACKOFF_STEPS[Math.min(pollStepIndex, POLL_BACKOFF_STEPS.length - 1)] || ACTIVE_POLL_MS;
    pollTimer = setTimeout(() => {
      void refreshNewMessages({ fromPoll: true });
    }, delay);
  }

  function boostPollPace() {
    pollStepIndex = 0;
    scheduleNextPoll();
  }

  async function refreshNewMessages({ showError = false, fromPoll = false } = {}) {
    if (destroyed || isCancelled()) return;
    if (inFlightPoll) return inFlightPoll;

    const task = (async () => {
      try {
        const last = messages[messages.length - 1];
        let url = '/api/chat';
        if (last?.createdAt && last?.id) {
          url = `/api/chat?after=${encodeURIComponent(last.createdAt)}&afterId=${encodeURIComponent(last.id)}`;
        } else if (last?.createdAt) {
          url = `/api/chat?after=${encodeURIComponent(last.createdAt)}`;
        }
        const res = await api.get(url);
        if (destroyed || isCancelled()) return;
        const added = [];
        for (const msg of res.messages || []) {
          if (!seenIds.has(msg.id)) {
            seenIds.add(msg.id);
            messages.push(msg);
            added.push(msg);
          }
        }
        if (added.length > 0) {
          pollStepIndex = 0;
          appendNewMessages(added, { forceScroll: false, animate: true });
        } else if (fromPoll) {
          pollStepIndex = Math.min(pollStepIndex + 1, POLL_BACKOFF_STEPS.length - 1);
        }
      } catch (err) {
        if (showError) showToast(err.message, true);
      } finally {
        inFlightPoll = null;
        if (!destroyed && !isCancelled()) {
          scheduleNextPoll();
        }
      }
    })();

    inFlightPoll = task;
    return task;
  }

  async function submitMessage() {
    const text = textarea.value.trim();
    if (!text || sending) return;

    const useAnon = anonymousMode;
    const activeReply = replyTo;
    const tempId = `temp-${++tempSeq}`;

    const optimisticMsg = {
      id: tempId,
      body: text,
      anonymous: useAnon,
      authorName: useAnon ? 'Аноним' : participant.name,
      avatarUrl: useAnon ? '' : participant.avatarUrl || '',
      isMine: true,
      createdAt: new Date().toISOString(),
      replyTo: activeReply
        ? {
            id: activeReply.id,
            anonymous: Boolean(activeReply.anonymous),
            authorName: activeReply.anonymous ? 'Аноним' : activeReply.authorName,
            bodySnippet: activeReply.body
          }
        : null
    };

    const emptyNode = feedEl.querySelector('.chat-empty');
    if (emptyNode) emptyNode.remove();

    const tempBubble = buildMessageBubble(optimisticMsg, {
      fresh: true,
      pending: true,
      onReply: (target) => {
        replyTo = target;
        renderReplyBanner();
        textarea.focus();
      },
      onJumpToMessage: jumpToMessage
    });
    feedEl.appendChild(tempBubble);
    requestAnimationFrame(() => {
      if (!destroyed) feedEl.scrollTop = feedEl.scrollHeight;
    });

    textarea.value = '';
    replyTo = null;
    renderReplyBanner();
    sending = true;
    syncComposerControls();
    boostPollPace();

    try {
      const res = await api.post('/api/chat', {
        body: text,
        anonymous: useAnon,
        replyToId: activeReply ? activeReply.id : ''
      });
      const saved = res?.message;
      if (saved && !seenIds.has(saved.id)) {
        seenIds.add(saved.id);
        messages.push(saved);
        const realBubble = buildMessageBubble(saved, {
          fresh: false,
          pending: false,
          onReply: (target) => {
            replyTo = target;
            renderReplyBanner();
            textarea.focus();
          },
          onJumpToMessage: jumpToMessage
        });
        if (tempBubble.parentNode === feedEl) {
          tempBubble.replaceWith(realBubble);
        } else if (!destroyed) {
          feedEl.appendChild(realBubble);
        }
        countPill.textContent = pluralMessages(messages.length);
      } else {
        tempBubble.remove();
      }
      void refreshNewMessages();
    } catch (err) {
      tempBubble.remove();
      if (!textarea.value) {
        textarea.value = text;
      }
      if (activeReply && !replyTo) {
        replyTo = activeReply;
        renderReplyBanner();
      }
      renderFeed({ scrollToBottom: false });
      showToast(err.message || 'Не удалось отправить сообщение.', true);
      textarea.focus();
    } finally {
      sending = false;
      syncComposerControls();
    }
  }

  textarea.addEventListener('input', () => {
    syncComposerControls();
    if (pollStepIndex > 0) boostPollPace();
  });
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void submitMessage();
    }
  });

  const refreshBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-soft btn-sm',
      onClick: async () => {
        refreshBtn.disabled = true;
        try {
          await refreshNewMessages({ showError: true });
        } finally {
          refreshBtn.disabled = false;
        }
      }
    },
    svgIcon('refresh', 14),
    'Обновить'
  );

  const form = el(
    'form',
    {
      className: 'chat-composer',
      onSubmit: (e) => {
        e.preventDefault();
        void submitMessage();
      }
    },
    el(
      'div',
      { className: 'chat-mode-row', role: 'group', 'aria-label': 'От кого отправить сообщение' },
      openModeBtn,
      anonModeBtn
    ),
    modeHint,
    replySlot,
    el(
      'div',
      { className: 'chat-input-row' },
      textarea,
      sendBtn
    ),
    charCountEl
  );

  syncComposerControls();
  renderFeed({ scrollToBottom: true });

  container.appendChild(
    el(
      'div',
      { className: 'chat-shell' },
      el(
        'div',
        { className: 'chat-head' },
        el(
          'div',
          {},
          el('h1', { className: 'page-heading' }, 'Общий чат класса'),
          el(
            'p',
            { className: 'section-sub' },
            'Можно писать от себя или полностью анонимно — история сохраняется'
          )
        ),
        el('div', { className: 'chat-head-actions' }, countPill, refreshBtn)
      ),
      el('div', { className: 'card chat-card' }, feedEl, form)
    )
  );

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      pollStepIndex = 0;
      void refreshNewMessages();
    } else if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  };
  const onWindowFocus = () => {
    if (document.visibilityState === 'visible') {
      pollStepIndex = 0;
      void refreshNewMessages();
    }
  };
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onWindowFocus);
  scheduleNextPoll();

  return {
    cleanup: () => {
      destroyed = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (highlightTimer) {
        clearTimeout(highlightTimer);
        highlightTimer = null;
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('focus', onWindowFocus);
    }
  };
}
