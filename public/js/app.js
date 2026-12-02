import { api } from './api.js';
import { brandLogoSvg, clear, closeSheet, el, svgIcon } from './dom.js';
import { renderAuthView } from './components/auth-view.js';
import { renderWishlistView } from './components/wishlist-view.js';
import { renderRosterView } from './components/roster-view.js';
import { renderTargetView } from './components/target-view.js';
import { renderChatView } from './components/chat-view.js';
import { renderAdminView } from './components/admin-view.js';

const topbarEl = document.getElementById('topbar');
const bottomNavEl = document.getElementById('bottom-nav');
const appEl = document.getElementById('app');

function getCandidateAdminSlug() {
  const cleaned = window.location.pathname.replace(/^\/+|\/+$/g, '');
  if (!cleaned || cleaned.includes('/')) return '';
  return cleaned;
}

const VALID_TABS = new Set(['wishlist', 'students', 'chat', 'santa']);

function buildLastTabKey(participantId) {
  return participantId ? `santa_last_tab:${participantId}` : 'santa_last_tab';
}

function readLastTab(participantId) {
  try {
    const saved = window.localStorage.getItem(buildLastTabKey(participantId));
    if (saved && VALID_TABS.has(saved)) return saved;
  } catch {
    // Ignore storage read errors in restricted browsing modes.
  }
  return 'wishlist';
}

function writeLastTab(participantId, tabId) {
  if (!VALID_TABS.has(tabId)) return;
  try {
    window.localStorage.setItem(buildLastTabKey(participantId), tabId);
  } catch {
    // Ignore storage write errors in restricted browsing modes.
  }
}

const state = {
  tab: null, // 'wishlist' | 'students' | 'chat' | 'santa'
  participantId: null,
  selectedStudentId: null,
  freshAccessCode: ''
};
let activeViewCleanup = null;
let renderSeq = 0;

function disposeActiveView() {
  if (typeof activeViewCleanup === 'function') {
    activeViewCleanup();
    activeViewCleanup = null;
  }
}

function selectTab(tabId) {
  state.tab = tabId;
  writeLastTab(state.participantId, tabId);
  if (tabId !== 'students') state.selectedStudentId = null;
  if (getCandidateAdminSlug()) {
    window.history.pushState(null, '', '/');
  }
  render();
}

function getTabs({ settings, meData }) {
  const unrevealedReady = Boolean(settings.drawnAt && !meData.participant.revealedAt);
  return [
    {
      id: 'wishlist',
      desktopLabel: 'Мой вишлист',
      mobileLabel: 'Вишлист',
      icon: 'bookmark',
      count: meData.myWishlist.length
    },
    {
      id: 'students',
      desktopLabel: 'Ученики',
      mobileLabel: 'Ученики',
      icon: 'users'
    },
    {
      id: 'chat',
      desktopLabel: 'Чат',
      mobileLabel: 'Чат',
      icon: 'chat'
    },
    {
      id: 'santa',
      desktopLabel: 'Кому дарю',
      mobileLabel: 'Кому дарю',
      icon: 'gift',
      alert: unrevealedReady
    }
  ];
}

function renderTopbar({ settings, session, meData, isAdminRoute = false }) {
  clear(topbarEl);

  const metaParts = [];
  if (settings.budget) metaParts.push(settings.budget);
  if (settings.eventDate) metaParts.push(settings.eventDate);
  const showBrandMeta = !session.isParticipant && metaParts.length > 0;

  const rawTitle = (settings.title || 'Тайный Санта').trim();
  const titleNode =
    rawTitle === 'Тайный Санта'
      ? el(
          'span',
          { className: 'brand-name' },
          el('span', { className: 'brand-word-main' }, 'Тайный'),
          ' ',
          el('span', { className: 'brand-word-accent' }, 'Санта')
        )
      : el('span', { className: 'brand-name' }, rawTitle);

  const brand = el(
    'a',
    {
      href: '/',
      className: 'brand',
      onClick: (e) => {
        e.preventDefault();
        state.selectedStudentId = null;
        if (getCandidateAdminSlug()) {
          window.history.replaceState(null, '', '/');
        }
        if (session.isParticipant) {
          state.tab = 'wishlist';
          writeLastTab(state.participantId, 'wishlist');
        } else {
          state.tab = null;
        }
        render();
      }
    },
    el('span', { className: 'brand-emblem' }, brandLogoSvg(30)),
    el(
      'div',
      { className: 'brand-text' },
      titleNode,
      showBrandMeta ? el('span', { className: 'brand-meta' }, metaParts.join(' · ')) : null
    )
  );

  let desktopTabs = null;
  if (session.isParticipant && meData) {
    const tabs = getTabs({ settings, meData });
    desktopTabs = el(
      'nav',
      { className: 'desktop-tabs', 'aria-label': 'Разделы' },
      tabs.map((t) =>
        el(
          'button',
          {
            type: 'button',
            className: !isAdminRoute && state.tab === t.id ? 'tab-btn active' : 'tab-btn',
            onClick: () => selectTab(t.id)
          },
          t.desktopLabel,
          t.count !== undefined ? el('span', { className: 'tab-count nums' }, String(t.count)) : null,
          t.alert ? el('span', { className: 'tab-dot' }) : null
        )
      )
    );
  }

  let adminBtn = null;
  if (typeof session.adminPath === 'string' && session.adminPath.length > 0 && !isAdminRoute) {
    adminBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-soft btn-sm topbar-admin-btn',
        onClick: () => {
          state.selectedStudentId = null;
          window.history.pushState(null, '', `/${encodeURIComponent(session.adminPath)}`);
          render();
        }
      },
      svgIcon('sliders', 14),
      el('span', {}, 'Админ-панель')
    );
  }

  const rightControls =
    desktopTabs || adminBtn ? el('div', { className: 'topbar-right' }, desktopTabs, adminBtn) : null;

  topbarEl.appendChild(el('div', { className: 'container topbar-inner' }, brand, rightControls));
}

function renderBottomNav({ settings, session, meData, isAdminRoute = false }) {
  clear(bottomNavEl);
  if (!session.isParticipant || !meData) {
    bottomNavEl.classList.add('hidden');
    return;
  }

  bottomNavEl.classList.remove('hidden');
  const tabs = getTabs({ settings, meData });
  for (const t of tabs) {
    bottomNavEl.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: !isAdminRoute && state.tab === t.id ? 'bottom-tab active' : 'bottom-tab',
          onClick: () => selectTab(t.id)
        },
        el(
          'span',
          { className: 'bottom-tab-icon' },
          svgIcon(t.icon, 20),
          t.count !== undefined && t.count > 0
            ? el('span', { className: 'bottom-tab-badge nums' }, String(t.count))
            : null,
          t.alert ? el('span', { className: 'bottom-tab-dot' }) : null
        ),
        el('span', {}, t.mobileLabel)
      )
    );
  }
}

async function render(opts = {}) {
  const seq = ++renderSeq;
  disposeActiveView();
  closeSheet();

  if (opts.newAccessCode !== undefined) {
    state.freshAccessCode = opts.newAccessCode;
  }
  if (opts.freshAccessCode !== undefined) {
    state.freshAccessCode = opts.freshAccessCode;
  }

  const candidateSlug = getCandidateAdminSlug();
  const adminApiBase = candidateSlug ? `/api/${encodeURIComponent(candidateSlug)}` : '';

  let appState;
  let adminSession = null;
  try {
    [appState, adminSession] = await Promise.all([
      api.get('/api/state'),
      adminApiBase ? api.get(`${adminApiBase}/session`) : Promise.resolve(null)
    ]);
  } catch (err) {
    if (seq !== renderSeq) return;
    appEl.classList.remove('main-container--chat');
    clear(appEl);
    appEl.appendChild(el('div', { className: 'empty-state' }, err.message));
    return;
  }
  if (seq !== renderSeq) return;

  const { settings, roster = [], participantCount, session } = appState;
  let meData = null;
  if (session.isParticipant) {
    try {
      meData = await api.get('/api/me');
    } catch {
      meData = null;
    }
  }
  if (seq !== renderSeq) return;

  if (session.isParticipant && meData) {
    state.participantId = meData.participant.id;
    if (!state.tab) {
      state.tab = readLastTab(meData.participant.id);
    }
  } else {
    state.participantId = null;
  }

  const isAdminRoute = Boolean(adminSession && adminApiBase);
  const isChatRoute = !isAdminRoute && Boolean(session.isParticipant && meData && state.tab === 'chat');
  appEl.classList.toggle('main-container--chat', isChatRoute);
  renderTopbar({ settings, session, meData, isAdminRoute });
  renderBottomNav({ settings, session, meData, isAdminRoute });
  clear(appEl);

  if (isAdminRoute) {
    await renderAdminView(appEl, {
      settings: {
        ...settings,
        hasAdminPasscode: Boolean(adminSession.hasAdminPasscode)
      },
      isAdmin: Boolean(adminSession.isAdmin),
      adminApiBase,
      onBack: () => {
        window.history.replaceState(null, '', '/');
        state.tab = session.isParticipant ? readLastTab(state.participantId) : null;
        render();
      },
      onReload: (nextOpts) => render(nextOpts)
    });
    return;
  }

  if (!session.isParticipant || !meData) {
    renderAuthView(appEl, {
      settings,
      roster,
      participantCount,
      onLoggedIn: (nextOpts) => {
        state.tab = 'wishlist';
        render(nextOpts);
      }
    });
    return;
  }

  if (state.tab === 'wishlist') {
    renderWishlistView(appEl, {
      participant: meData.participant,
      myWishlist: meData.myWishlist,
      allowWishlistEdits:
        meData.participant.canEditWishlist !== undefined
          ? meData.participant.canEditWishlist !== false
          : settings.allowWishlistEdits !== false,
      freshAccessCode: state.freshAccessCode,
      onClearFreshCode: () => {
        state.freshAccessCode = '';
        render();
      },
      onReload: (nextOpts) => render(nextOpts)
    });
    return;
  }

  if (state.tab === 'students') {
    await renderRosterView(appEl, {
      currentUserId: meData.participant.id,
      selectedStudentId: state.selectedStudentId,
      onSelectStudent: (id) => {
        state.selectedStudentId = id;
        render();
      }
    });
    return;
  }

  if (state.tab === 'chat') {
    const viewHandle = await renderChatView(appEl, {
      participant: meData.participant,
      isCancelled: () => seq !== renderSeq
    });
    if (seq !== renderSeq) {
      viewHandle?.cleanup?.();
      return;
    }
    if (viewHandle && typeof viewHandle.cleanup === 'function') {
      activeViewCleanup = viewHandle.cleanup;
    }
    return;
  }

  renderTargetView(appEl, {
    settings,
    participant: meData.participant,
    target: meData.target,
    telegram: meData.telegram,
    onTelegramUpdated: (nextTelegram) => {
      if (meData) meData.telegram = nextTelegram;
    },
    onReload: (nextOpts) => render(nextOpts),
    onGoWishlist: () => {
      selectTab('wishlist');
    }
  });
}

window.addEventListener('popstate', () => {
  render();
});

render();
