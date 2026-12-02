import { api } from '../api.js';
import {
  avatarBadge,
  clear,
  el,
  normalizeNameKey,
  openSheet,
  pluralWishes,
  showToast,
  svgIcon
} from '../dom.js';

export function resolveEntryWishlistAllowed({
  key,
  allowWishlistEdits = true,
  wishlistEditPermissions = {}
}) {
  if (key && wishlistEditPermissions && typeof wishlistEditPermissions[key] === 'boolean') {
    return wishlistEditPermissions[key];
  }
  return allowWishlistEdits !== false;
}

export function summarizeWishlistAccess({
  rosterEntries = [],
  allowWishlistEdits = true,
  wishlistEditPermissions = {}
}) {
  const total = rosterEntries.length;
  const enabledCount = rosterEntries.filter((entry) =>
    resolveEntryWishlistAllowed({
      key: entry.key,
      allowWishlistEdits,
      wishlistEditPermissions
    })
  ).length;
  const disabledCount = total - enabledCount;
  const allEnabled = total > 0 ? disabledCount === 0 : allowWishlistEdits !== false;
  const allDisabled = total > 0 ? enabledCount === 0 : allowWishlistEdits === false;

  let tone = 'amber';
  let label = `Открыто ${enabledCount} из ${total}`;
  if (allEnabled) {
    tone = 'pine';
    label = total > 0 ? `Открыто всем · ${total} из ${total}` : 'Открыто всем';
  } else if (allDisabled) {
    tone = 'muted';
    label = total > 0 ? `Закрыто всем · 0 из ${total}` : 'Закрыто всем';
  }

  return {
    total,
    enabledCount,
    disabledCount,
    allEnabled,
    allDisabled,
    tone,
    label
  };
}

export function openWishlistAccessSheet({
  rosterEntries = [],
  allowWishlistEdits = true,
  wishlistEditPermissions = {},
  adminApiBase,
  onStateChange
}) {
  let defaultAllowed = allowWishlistEdits !== false;
  let permissions = {
    ...(wishlistEditPermissions && typeof wishlistEditPermissions === 'object'
      ? wishlistEditPermissions
      : {})
  };
  let bulkBusy = false;
  let searchQuery = '';
  const pendingKeys = new Set();

  openSheet({
    title: 'Редактирование вишлистов',
    variant: 'default',
    buildBody: ({ close }) => {
      const root = el('div', { className: 'wishlist-access-sheet' });
      const summaryDot = el('span', { className: 'wishlist-access-dot', 'aria-hidden': 'true' });
      const summaryText = el('span', { className: 'wishlist-access-summary-text nums' }, '');
      const summaryPill = el('div', { className: 'wishlist-access-summary' }, summaryDot, summaryText);

      const bulkBtn = el('button', {
        type: 'button',
        className: 'btn btn-sm wishlist-bulk-btn',
        onClick: () => {
          void handleBulkToggle();
        }
      });

      const toolbar = el(
        'div',
        { className: 'wishlist-access-toolbar' },
        summaryPill,
        bulkBtn
      );

      let searchInput = null;
      if (rosterEntries.length > 6) {
        searchInput = el('input', {
          type: 'search',
          className: 'input wishlist-access-search',
          placeholder: 'Поиск ученика…',
          ariaLabel: 'Поиск ученика в списке доступа к вишлистам',
          onInput: (e) => {
            searchQuery = e.target.value;
            renderRows();
          }
        });
      }

      const listEl = el('div', { className: 'wishlist-access-list' });
      const rowControllers = new Map();

      function getSummary() {
        return summarizeWishlistAccess({
          rosterEntries,
          allowWishlistEdits: defaultAllowed,
          wishlistEditPermissions: permissions
        });
      }

      function syncHeaderAndBulk() {
        const summary = getSummary();
        summaryPill.className = `wishlist-access-summary wishlist-access-summary--${summary.tone}`;
        summaryText.textContent = summary.label;

        const targetAllowAll = !summary.allEnabled;
        bulkBtn.className = targetAllowAll
          ? 'btn btn-sm wishlist-bulk-btn wishlist-bulk-btn--enable'
          : 'btn btn-sm wishlist-bulk-btn wishlist-bulk-btn--disable';
        bulkBtn.disabled = bulkBusy || pendingKeys.size > 0;
        clear(bulkBtn);
        bulkBtn.append(
          svgIcon(targetAllowAll ? 'unlock' : 'lock', 14),
          el('span', {}, bulkBusy ? 'Сохранение…' : targetAllowAll ? 'Включить всем' : 'Выключить всем')
        );
      }

      function syncAllRowSwitches() {
        for (const [key, ctrl] of rowControllers.entries()) {
          ctrl.sync();
        }
      }

      function syncAllUi() {
        syncHeaderAndBulk();
        syncAllRowSwitches();
      }

      function notifyParent() {
        if (typeof onStateChange === 'function') {
          onStateChange({
            allowWishlistEdits: defaultAllowed,
            wishlistEditPermissions: { ...permissions }
          });
        }
      }

      async function handleBulkToggle() {
        if (bulkBusy || pendingKeys.size > 0) return;
        const summary = getSummary();
        const nextAllowAll = !summary.allEnabled;
        bulkBusy = true;
        syncAllUi();
        try {
          const res = await api.put(`${adminApiBase}/wishlist-access`, {
            allowWishlistEdits: nextAllowAll
          });
          defaultAllowed = res?.allowWishlistEdits !== false;
          permissions = {
            ...(res?.wishlistEditPermissions && typeof res.wishlistEditPermissions === 'object'
              ? res.wishlistEditPermissions
              : {})
          };
          notifyParent();
          showToast(
            defaultAllowed
              ? 'Редактирование вишлистов открыто всем'
              : 'Редактирование вишлистов закрыто всем'
          );
        } catch (err) {
          showToast(err.message || 'Не удалось обновить доступ к вишлистам.', true);
        } finally {
          bulkBusy = false;
          syncAllUi();
        }
      }

      async function handleSingleToggle(entry) {
        if (bulkBusy || pendingKeys.has(entry.key)) return;
        const currentAllowed = resolveEntryWishlistAllowed({
          key: entry.key,
          allowWishlistEdits: defaultAllowed,
          wishlistEditPermissions: permissions
        });
        const nextAllowed = !currentAllowed;
        pendingKeys.add(entry.key);
        syncAllUi();
        try {
          const res = await api.put(`${adminApiBase}/wishlist-access`, {
            name: entry.name,
            allowed: nextAllowed
          });
          defaultAllowed = res?.allowWishlistEdits !== false;
          permissions = {
            ...(res?.wishlistEditPermissions && typeof res.wishlistEditPermissions === 'object'
              ? res.wishlistEditPermissions
              : {})
          };
          notifyParent();
          showToast(
            nextAllowed
              ? `«${entry.name}»: редактирование открыто`
              : `«${entry.name}»: редактирование закрыто`
          );
        } catch (err) {
          showToast(err.message || 'Не удалось обновить доступ ученика.', true);
        } finally {
          pendingKeys.delete(entry.key);
          syncAllUi();
        }
      }

      function buildRow(entry) {
        const metaText = entry.claimed
          ? pluralWishes(entry.wishCount || 0)
          : 'Ещё не вошёл';

        const stateLabel = el('span', { className: 'wishlist-switch-text' }, '');
        const thumbIconSlot = el('span', { className: 'wishlist-switch-thumb' });
        const switchBtn = el(
          'button',
          {
            type: 'button',
            role: 'switch',
            className: 'wishlist-perm-switch',
            onClick: () => {
              void handleSingleToggle(entry);
            }
          },
          el('span', { className: 'wishlist-switch-track', 'aria-hidden': 'true' }, thumbIconSlot),
          stateLabel
        );

        const rowEl = el(
          'div',
          { className: 'wishlist-access-row' },
          el(
            'div',
            { className: 'wishlist-access-person' },
            avatarBadge({ name: entry.name, avatarUrl: entry.avatarUrl || '', size: 'sm' }),
            el(
              'div',
              { className: 'wishlist-access-person-info' },
              el('div', { className: 'wishlist-access-person-name' }, entry.name),
              el('div', { className: 'wishlist-access-person-meta nums' }, metaText)
            )
          ),
          switchBtn
        );

        function sync() {
          const allowed = resolveEntryWishlistAllowed({
            key: entry.key,
            allowWishlistEdits: defaultAllowed,
            wishlistEditPermissions: permissions
          });
          const rowBusy = bulkBusy || pendingKeys.has(entry.key);
          rowEl.classList.toggle('is-allowed', allowed);
          switchBtn.classList.toggle('is-allowed', allowed);
          switchBtn.disabled = rowBusy;
          switchBtn.setAttribute('aria-checked', allowed ? 'true' : 'false');
          switchBtn.setAttribute(
            'aria-label',
            allowed
              ? `${entry.name}: редактирование вишлиста включено`
              : `${entry.name}: редактирование вишлиста выключено`
          );
          clear(thumbIconSlot);
          if (allowed) {
            thumbIconSlot.appendChild(svgIcon('check', 9));
          }
          stateLabel.textContent = allowed ? 'Вкл' : 'Выкл';
        }

        sync();
        rowControllers.set(entry.key, { sync });
        return rowEl;
      }

      function renderRows() {
        clear(listEl);
        rowControllers.clear();

        const needle = normalizeNameKey(searchQuery);
        const visible = needle
          ? rosterEntries.filter((entry) => entry.key.includes(needle))
          : rosterEntries;

        if (visible.length === 0) {
          listEl.appendChild(
            el('div', { className: 'wishlist-access-empty' }, 'Никого не найдено.')
          );
          return;
        }

        for (const entry of visible) {
          listEl.appendChild(buildRow(entry));
        }
      }

      renderRows();
      syncHeaderAndBulk();

      root.append(
        el(
          'p',
          { className: 'section-sub wishlist-access-desc' },
          'Включай или выключай добавление, изменение и удаление желаний для каждого ученика отдельно или сразу для всего класса.'
        ),
        toolbar,
        searchInput,
        listEl,
        el(
          'div',
          { className: 'wishlist-access-footer' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-soft btn-sm',
              onClick: close
            },
            'Готово'
          )
        )
      );

      return root;
    }
  });
}
