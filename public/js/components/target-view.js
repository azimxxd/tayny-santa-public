import { api } from '../api.js';
import {
  avatarBadge,
  clear,
  el,
  formatUpdatedTime,
  pluralWishes,
  showToast,
  svgIcon
} from '../dom.js';
import { renderWishGrid } from './wish-card.js';
import { openTelegramSettingsSheet } from './telegram-sheet.js';

const TARGET_MASK_FALLBACK = new Map();

function buildTargetMaskStorageKey(participantId, drawnAt) {
  return `santa_target_masked:${participantId || 'anon'}:${drawnAt || 'none'}`;
}

function readTargetMasked(participantId, drawnAt) {
  const key = buildTargetMaskStorageKey(participantId, drawnAt);
  try {
    const stored = window.localStorage.getItem(key);
    if (stored === '1') return true;
    if (stored === '0') return false;
  } catch {
    // Ignore restricted storage access and use memory fallback.
  }
  return Boolean(TARGET_MASK_FALLBACK.get(key));
}

function writeTargetMasked(participantId, drawnAt, isMasked) {
  const key = buildTargetMaskStorageKey(participantId, drawnAt);
  const val = Boolean(isMasked);
  TARGET_MASK_FALLBACK.set(key, val);
  try {
    window.localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // Ignore storage write errors in private browsing mode.
  }
}

export function renderTargetView(
  container,
  { settings, participant, target, telegram, onTelegramUpdated, onReload, onGoWishlist }
) {
  if (!settings.drawnAt) {
    container.appendChild(
      el(
        'div',
        { className: 'santa-wait-card' },
        el('div', { className: 'santa-icon-circle' }, svgIcon('gift', 22)),
        el('h1', { className: 'section-title' }, 'Жеребьёвка ещё не проведена'),
        el(
          'p',
          { className: 'section-sub' },
          'Когда весь класс добавит желания, организатор запустит жеребьёвку, и здесь появится человек, которому ты даришь подарок.'
        ),
        el(
          'div',
          { className: 'mt-2' },
          el(
            'button',
            { type: 'button', className: 'btn btn-primary', onClick: onGoWishlist },
            'Перейти в мой вишлист'
          )
        )
      )
    );
    return;
  }

  if (!target) {
    container.appendChild(
      el('div', { className: 'empty-state' }, 'Для вашего профиля пока нет пары. Обратитесь к организатору.')
    );
    return;
  }

  if (!participant.revealedAt) {
    const openBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-lg',
        onClick: async () => {
          openBtn.disabled = true;
          try {
            await api.post('/api/reveal', {});
            await onReload({});
          } catch (err) {
            showToast(err.message, true);
            openBtn.disabled = false;
          }
        }
      },
      'Узнать, кому я дарю'
    );

    container.appendChild(
      el(
        'div',
        { className: 'santa-reveal-prompt' },
        el('div', { className: 'santa-icon-circle' }, svgIcon('gift', 22)),
        el('h1', { className: 'section-title' }, 'Жеребьёвка проведена!'),
        el('p', { className: 'section-sub' }, 'Убедись, что в экран никто не подглядывает, и открой карточку.'),
        el('div', { className: 'mt-2' }, openBtn)
      )
    );
    return;
  }

  let masked = readTargetMasked(participant.id, settings.drawnAt);
  let currentTelegram = telegram;
  const slot = el('div');

  function setMasked(nextMasked) {
    masked = Boolean(nextMasked);
    writeTargetMasked(participant.id, settings.drawnAt, masked);
    paint();
  }

  function updateTelegramState(nextTelegram) {
    currentTelegram = nextTelegram;
    if (onTelegramUpdated) onTelegramUpdated(nextTelegram);
    paint();
  }

  function paint() {
    clear(slot);

    if (masked) {
      slot.appendChild(
        el(
          'div',
          { className: 'santa-card' },
          el(
            'div',
            { className: 'santa-card-top' },
            el(
              'div',
              {},
              el('span', { className: 'pill' }, 'Скрыто от чужих глаз'),
              el('p', { className: 'section-sub mt-2' }, 'Имя и вишлист временно скрыты.')
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary btn-sm',
                onClick: () => setMasked(false)
              },
              svgIcon('eye', 15),
              'Показать'
            )
          ),
          el('div', { className: 'masked-box' }, 'Нажми «Показать», когда рядом никого нет')
        )
      );
      return;
    }

    const rawUpdated = formatUpdatedTime(target.wishlistUpdatedAt);
    const updatedLabel = rawUpdated
      ? rawUpdated.charAt(0).toUpperCase() + rawUpdated.slice(1)
      : '';
    const tgAvailable = Boolean(currentTelegram && currentTelegram.available);
    const tgLinked = Boolean(currentTelegram && currentTelegram.linked);
    const tgEnabled = Boolean(currentTelegram && currentTelegram.enabled);

    let tgBtnLabel = 'Уведомлять в ТГ';
    let tgBtnClass = 'btn btn-soft btn-sm';
    if (tgLinked && tgEnabled) {
      tgBtnLabel = 'ТГ · вкл';
      tgBtnClass = 'btn btn-soft btn-sm tg-btn-active';
    } else if (tgLinked) {
      tgBtnLabel = 'ТГ · выкл';
    }

    const tgBtn = tgAvailable
      ? el(
          'button',
          {
            type: 'button',
            className: tgBtnClass,
            onClick: () =>
              openTelegramSettingsSheet({
                telegram: currentTelegram,
                onTelegramChange: updateTelegramState
              })
          },
          tgLinked && tgEnabled ? el('span', { className: 'tg-status-dot' }) : svgIcon('send', 14),
          tgBtnLabel
        )
      : null;

    const refreshBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-soft btn-sm',
        onClick: async () => {
          refreshBtn.disabled = true;
          try {
            await onReload({});
            showToast('Обновлено');
          } finally {
            refreshBtn.disabled = false;
          }
        }
      },
      svgIcon('refresh', 14),
      'Обновить'
    );

    slot.appendChild(
      el(
        'div',
        {},
        el(
          'div',
          { className: 'santa-card' },
          el(
            'div',
            { className: 'santa-card-top' },
            el(
              'div',
              { className: 'santa-target-head' },
              avatarBadge({ name: target.name, avatarUrl: target.avatarUrl, size: 'lg', zoomable: true }),
              el(
                'div',
                {},
                el('span', { className: 'pill pill-pine' }, 'Ты даришь подарок'),
                el('h1', { className: 'santa-name' }, target.name)
              )
            ),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-soft btn-sm',
                onClick: () => setMasked(true)
              },
              svgIcon('eyeOff', 15),
              'Скрыть'
            )
          ),
          target.about
            ? el(
                'div',
                { className: 'note-strip' },
                el(
                  'div',
                  {},
                  el('div', { className: 'note-strip-label' }, 'Заметка для Санты'),
                  el('div', { className: 'pre-wrap' }, target.about)
                )
              )
            : null
        ),
        el(
          'div',
          { className: 'toolbar-row' },
          el(
            'div',
            {},
            el('h2', { className: 'section-title' }, `Вишлист: ${pluralWishes(target.wishlist.length)}`),
            el(
              'p',
              { className: 'section-sub' },
              updatedLabel || 'Если человек добавит желания позже, они появятся здесь'
            )
          ),
          el('div', { className: 'toolbar-actions' }, tgBtn, refreshBtn)
        ),
        target.wishlist.length > 0
          ? renderWishGrid(target.wishlist)
          : el('div', { className: 'empty-state' }, `${target.name} пока ничего не добавил(а) в вишлист. Загляни позже.`)
      )
    );
  }

  paint();
  container.appendChild(slot);
}
