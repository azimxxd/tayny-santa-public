import { api } from '../api.js';
import {
  avatarBadge,
  clear,
  confirmDialog,
  copyText,
  el,
  normalizeNameKey,
  pluralWishes,
  showToast,
  svgIcon
} from '../dom.js';
import { openAvatarEditorSheet } from './avatar-editor.js';
import {
  openWishlistAccessSheet,
  summarizeWishlistAccess
} from './wishlist-access-sheet.js';

// A freshly issued access code survives the panel re-render that follows adding someone.
let pendingCodeBanner = null;

function buildCodeBanner({ name, accessCode, lead = 'Код входа для ' }) {
  const loginUrl = `${window.location.origin}/`;
  const shareText = `Тайный Санта: ${loginUrl}\nИмя: ${name}\nКод: ${accessCode}`;
  return el(
    'div',
    { className: 'notice notice-pine temp-code-banner' },
    el(
      'div',
      {},
      lead,
      el('strong', {}, name),
      ': ',
      el('span', { className: 'mono temp-code-value' }, accessCode)
    ),
    el(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        onClick: async () => {
          await copyText(shareText);
          showToast('Ссылка, имя и код скопированы');
        }
      },
      svgIcon('copy', 14),
      'Скопировать для отправки'
    )
  );
}

function buildPairsPanel({ cur, participants, adminApiBase, onReload }) {
  const byId = new Map(participants.map((p) => [p.id, p]));
  const holderOf = new Map();
  for (const p of participants) {
    if (p.recipientId) holderOf.set(p.recipientId, p.id);
  }
  const assigned = participants.filter((p) => p.recipientId && byId.has(p.recipientId)).length;

  const nameInput = el('input', {
    className: 'input',
    type: 'text',
    required: true,
    maxLength: 60,
    placeholder: 'Имя и фамилия участника'
  });
  const addBtn = el('button', { type: 'submit', className: 'btn btn-primary btn-sm' }, 'Добавить');
  const addForm = el(
    'form',
    {
      className: 'pairs-add-form',
      onSubmit: async (e) => {
        e.preventDefault();
        const name = nameInput.value.trim();
        if (!name) return;
        addBtn.disabled = true;
        try {
          const res = await api.post(`${adminApiBase}/participants`, { name });
          pendingCodeBanner = { name: res.name, accessCode: res.accessCode };
          showToast(`«${res.name}» добавлен`);
          await onReload({});
        } catch (err) {
          showToast(err.message, true);
          addBtn.disabled = false;
        }
      }
    },
    nameInput,
    addBtn
  );

  const rows = participants.map((p) => {
    const select = el(
      'select',
      {
        className: 'select',
        ariaLabel: `Кому дарит ${p.name}`,
        onChange: async (e) => {
          select.disabled = true;
          try {
            await api.put(`${adminApiBase}/participants/${p.id}/recipient`, {
              recipientId: e.target.value || null
            });
            showToast(e.target.value ? 'Пара сохранена' : 'Пара снята');
            await onReload({});
          } catch (err) {
            showToast(err.message, true);
            select.value = p.recipientId || '';
            select.disabled = false;
          }
        }
      },
      el('option', { value: '', selected: !p.recipientId }, '— не назначено —'),
      participants
        .filter((r) => r.id !== p.id)
        .map((r) => {
          const takenBy = holderOf.get(r.id);
          const takenByOther = takenBy && takenBy !== p.id;
          return el(
            'option',
            {
              value: r.id,
              selected: p.recipientId === r.id,
              disabled: Boolean(takenByOther)
            },
            takenByOther ? `${r.name} (уже от ${byId.get(takenBy)?.name || '…'})` : r.name
          );
        })
    );
    return el(
      'div',
      { className: 'pairs-row' },
      el('strong', { className: 'pairs-giver' }, p.name),
      el('span', { className: 'pairs-arrow', ariaHidden: 'true' }, '→'),
      select
    );
  });

  const unassignedReceivers = participants.filter((p) => !holderOf.has(p.id)).map((p) => p.name);

  return el(
    'div',
    { className: 'panel' },
    el(
      'details',
      { open: true },
      el(
        'summary',
        { className: 'details-summary' },
        `Ручные пары: кто кому дарит (${assigned}/${participants.length})`
      ),
      el(
        'div',
        { className: 'form-stack mt-3' },
        el(
          'p',
          { className: 'section-sub' },
          'Добавьте участников по имени и выберите, кому каждый дарит. Код входа появится сверху — отправьте его человеку. ' +
            (cur.drawnAt
              ? 'Пары уже открыты участникам: изменения видны им сразу.'
              : 'Когда всё готово, нажмите «Открыть пары участникам» в блоке выше.')
        ),
        addForm,
        participants.length > 0
          ? el('div', { className: 'pairs-list' }, rows)
          : el('div', { className: 'empty-state' }, 'Добавьте первого участника.'),
        participants.length > 0 && unassignedReceivers.length > 0
          ? el(
              'div',
              { className: 'notice notice-amber' },
              `Пока никто не дарит: ${unassignedReceivers.join(', ')}`
            )
          : null
      )
    )
  );
}

function buildAvatarRoster(cur, participants) {
  const claimedKeys = new Set(participants.map((p) => normalizeNameKey(p.name)));
  const seen = new Set();
  const list = [];

  const pushName = (rawName) => {
    const name = String(typeof rawName === 'string' ? rawName : rawName?.name || '').trim();
    const key = normalizeNameKey(name);
    if (!key || seen.has(key)) return;
    seen.add(key);
    list.push({ name, key, claimed: claimedKeys.has(key) });
  };

  const roster = Array.isArray(cur.roster) ? cur.roster : [];
  roster.forEach(pushName);
  participants.forEach((p) => pushName(p.name));
  return list;
}

function createAvatarRosterCard({
  entry,
  avatar,
  allowed,
  canManageAvatarPermissions,
  adminApiBase,
  onPermissionChange,
  onReload
}) {
  const hasAvatar = Boolean(avatar?.url);
  const statusText = [
    hasAvatar ? 'Фото задано' : 'Без авы',
    entry.claimed ? 'в игре' : 'не вошёл'
  ].join(' · ');

  let currentAllowed = Boolean(allowed);
  let savingPerm = false;

  const mainBtn = el(
    'button',
    {
      type: 'button',
      className: 'avatar-roster-main',
      ariaLabel: `Настроить аватар для ${entry.name}`,
      onClick: () => {
        openAvatarEditorSheet({
          name: entry.name,
          existing: avatar || null,
          adminApiBase,
          onSaved: () => onReload({})
        });
      }
    },
    avatarBadge({ name: entry.name, avatarUrl: avatar?.url || '', size: 'md' }),
    el(
      'div',
      { className: 'avatar-roster-info' },
      el('div', { className: 'avatar-roster-name' }, entry.name),
      el('div', { className: 'avatar-roster-meta' }, statusText)
    )
  );

  const permLabel = el('span', { className: 'avatar-perm-label' }, '');
  const permSwitch = el(
    'button',
    {
      type: 'button',
      role: 'switch',
      className: 'avatar-perm-toggle',
      disabled: !canManageAvatarPermissions,
      title: canManageAvatarPermissions
        ? `Разрешить или запретить «${entry.name}» менять свой аватар`
        : 'Управлять доступом к смене авы может только организатор',
      onClick: async () => {
        if (!canManageAvatarPermissions || savingPerm) return;
        const nextAllowed = !currentAllowed;
        savingPerm = true;
        permSwitch.disabled = true;
        try {
          const res = await api.put(`${adminApiBase}/avatar-permissions`, {
            name: entry.name,
            allowed: nextAllowed
          });
          const nextPermissions = res?.avatarPermissions || res?.settings?.avatarPermissions;
          if (nextPermissions) {
            onPermissionChange(nextPermissions);
            currentAllowed = Boolean(nextPermissions[entry.key]);
          } else {
            currentAllowed = nextAllowed;
          }
          syncPermUi();
          showToast(
            currentAllowed
              ? `Доступ к смене авы для «${entry.name}» открыт`
              : `Доступ к смене авы для «${entry.name}» закрыт`
          );
        } catch (err) {
          showToast(err.message || 'Не удалось обновить доступ к аве.', true);
        } finally {
          savingPerm = false;
          permSwitch.disabled = !canManageAvatarPermissions;
        }
      }
    },
    el(
      'span',
      { className: 'avatar-perm-track', 'aria-hidden': 'true' },
      el('span', { className: 'avatar-perm-thumb' })
    ),
    permLabel
  );

  function syncPermUi() {
    permSwitch.setAttribute('aria-checked', currentAllowed ? 'true' : 'false');
    permSwitch.setAttribute(
      'aria-label',
      currentAllowed
        ? `${entry.name}: доступ к смене своей авы включён`
        : `${entry.name}: доступ к смене своей авы выключен`
    );
    permSwitch.classList.toggle('is-allowed', currentAllowed);
    permLabel.textContent = currentAllowed ? 'Своя ава: вкл' : 'Своя ава: выкл';
  }
  syncPermUi();

  return el(
    'div',
    {
      className: hasAvatar
        ? 'avatar-roster-card avatar-roster-card--has-avatar'
        : 'avatar-roster-card'
    },
    mainBtn,
    permSwitch
  );
}

function buildAvatarsPanel({
  cur,
  participants,
  canManageAvatarPermissions,
  adminApiBase,
  onReload
}) {
  const avatars = cur.avatars && typeof cur.avatars === 'object' ? cur.avatars : {};
  let permissions = {
    ...(cur.avatarPermissions && typeof cur.avatarPermissions === 'object'
      ? cur.avatarPermissions
      : {})
  };
  const rosterEntries = buildAvatarRoster(cur, participants);
  const withAvatarCount = rosterEntries.filter((item) => Boolean(avatars[item.key]?.url)).length;
  const gridEl = el('div', { className: 'avatar-roster-grid mt-3' });
  const permPill = el('span', { className: 'pill nums' }, '');

  const syncPermPill = () => {
    const allowedCount = rosterEntries.filter((item) => Boolean(permissions[item.key])).length;
    permPill.textContent = `${allowedCount} могут менять сами`;
  };
  syncPermPill();

  const renderGrid = (query) => {
    clear(gridEl);
    const needle = normalizeNameKey(query);
    const visible = needle
      ? rosterEntries.filter((entry) => entry.key.includes(needle))
      : rosterEntries;

    if (!visible.length) {
      gridEl.appendChild(el('p', { className: 'muted text-sm' }, 'Никого не найдено.'));
      return;
    }

    visible.forEach((entry) => {
      gridEl.appendChild(
        createAvatarRosterCard({
          entry,
          avatar: avatars[entry.key] || null,
          allowed: Boolean(permissions[entry.key]),
          canManageAvatarPermissions,
          adminApiBase,
          onPermissionChange: (nextPermissions) => {
            permissions = { ...nextPermissions };
            syncPermPill();
          },
          onReload
        })
      );
    });
  };

  let searchInput = null;
  if (rosterEntries.length > 6) {
    searchInput = el('input', {
      type: 'search',
      className: 'input mt-3',
      placeholder: 'Быстрый поиск по имени…',
      ariaLabel: 'Поиск участника для аватара'
    });
    searchInput.addEventListener('input', () => renderGrid(searchInput.value));
  }

  renderGrid('');

  return el(
    'section',
    { className: 'card mt-4' },
    el(
      'div',
      { className: 'section-head' },
      el('h2', {}, 'Аватары класса'),
      el(
        'div',
        { className: 'avatar-panel-badges' },
        el('span', { className: 'pill nums' }, `${withAvatarCount} / ${rosterEntries.length} с авой`),
        permPill
      )
    ),
    el(
      'p',
      { className: 'muted text-sm mt-1' },
      'Нажми на ученика, чтобы поставить или обрезать аву. Переключатель справа открывает доступ самому человеку менять только свой аватар.'
    ),
    !canManageAvatarPermissions
      ? el(
          'p',
          { className: 'notice notice-amber mt-3' },
          'Выдавать и забирать доступ к смене собственной аватары может только аккаунт организатора (указанный в ORGANIZER_NAME).'
        )
      : null,
    searchInput,
    gridEl
  );
}

function buildBackBar(onBack) {
  if (!onBack) return null;
  return el(
    'div',
    { className: 'mb-3' },
    el(
      'button',
      { type: 'button', className: 'btn btn-soft btn-sm', onClick: onBack },
      svgIcon('arrowLeft', 15),
      'Назад'
    )
  );
}

function renderAdminSetup(container, { settings, adminApiBase, onBack, onReload }) {
  const titleInput = el('input', {
    className: 'input',
    type: 'text',
    required: true,
    maxLength: 80,
    value: settings.title || 'Тайный Санта'
  });
  const budgetInput = el('input', {
    className: 'input',
    type: 'text',
    maxLength: 60,
    value: settings.budget || '',
    placeholder: 'Необязательно, например: до 5000 ₸'
  });
  const dateInput = el('input', {
    className: 'input',
    type: 'text',
    maxLength: 60,
    value: settings.eventDate || '',
    placeholder: 'Необязательно, например: 28 декабря'
  });
  const passInput = el('input', {
    className: 'input',
    type: 'password',
    required: true,
    minLength: 10,
    maxLength: 128,
    autocomplete: 'new-password',
    placeholder: 'Минимум 10 символов'
  });
  const passConfirmInput = el('input', {
    className: 'input',
    type: 'password',
    required: true,
    minLength: 10,
    maxLength: 128,
    autocomplete: 'new-password',
    placeholder: 'Повторите сложный пароль'
  });
  const btn = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Сохранить и открыть управление');

  container.appendChild(
    el(
      'div',
      {},
      buildBackBar(onBack),
      el(
        'div',
        { className: 'panel' },
        el(
          'div',
          { className: 'panel-head mb-3' },
          el(
            'div',
            {},
            el('h1', { className: 'section-title' }, 'Первая настройка организатора'),
            el(
              'p',
              { className: 'section-sub' },
              'Задайте надёжный пароль организатора, чтобы запускать жеребьёвку и управлять классом.'
            )
          )
        ),
        el(
          'form',
          {
            className: 'form-stack',
            onSubmit: async (e) => {
              e.preventDefault();
              if (passInput.value.trim() !== passConfirmInput.value.trim()) {
                showToast('Пароли не совпадают.', true);
                return;
              }
              btn.disabled = true;
              try {
                await api.post(`${adminApiBase}/setup`, {
                  title: titleInput.value,
                  budget: budgetInput.value,
                  eventDate: dateInput.value,
                  passcode: passInput.value
                });
                showToast('Панель организатора настроена');
                await onReload({});
              } catch (err) {
                showToast(err.message, true);
                btn.disabled = false;
              }
            }
          },
          el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Название события'), titleInput),
          el(
            'div',
            { className: 'form-grid-2' },
            el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Бюджет'), budgetInput),
            el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Дата вручения'), dateInput)
          ),
          el(
            'label',
            { className: 'field' },
            el('span', { className: 'field-label' }, 'Сложный пароль организатора'),
            passInput,
            el(
              'span',
              { className: 'field-help' },
              'От 10 символов: заглавные и строчные буквы, цифры и спецсимвол (например, !@#$_-).'
            )
          ),
          el(
            'label',
            { className: 'field' },
            el('span', { className: 'field-label' }, 'Повторите пароль'),
            passConfirmInput
          ),
          el('div', {}, btn)
        )
      )
    )
  );
}

function renderAdminLogin(container, { adminApiBase, onBack, onReload }) {
  const passInput = el('input', {
    className: 'input',
    type: 'password',
    required: true,
    autocomplete: 'current-password',
    placeholder: 'Сложный пароль организатора'
  });
  const btn = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Войти в управление');

  // One-click link: https://site/<ADMIN_PATH>#key=<ADMIN_PASSCODE>. The fragment never reaches the server logs.
  const hashKey = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('key');
  if (hashKey) {
    history.replaceState(null, '', window.location.pathname + window.location.search);
    queueMicrotask(async () => {
      btn.disabled = true;
      try {
        await api.post(`${adminApiBase}/login`, { passcode: hashKey });
        showToast('Вход выполнен');
        await onReload({});
      } catch (err) {
        showToast(err.message, true);
        btn.disabled = false;
      }
    });
  }

  container.appendChild(
    el(
      'div',
      {},
      buildBackBar(onBack),
      el(
        'div',
        { className: 'panel' },
        el(
          'div',
          { className: 'panel-head mb-3' },
          el(
            'div',
            {},
            el('h1', { className: 'section-title' }, 'Панель организатора'),
            el(
              'p',
              { className: 'section-sub' },
              'Защищённый вход. После 3 неверных попыток срабатывает временная блокировка.'
            )
          )
        ),
        el(
          'form',
          {
            className: 'form-stack',
            onSubmit: async (e) => {
              e.preventDefault();
              btn.disabled = true;
              try {
                await api.post(`${adminApiBase}/login`, { passcode: passInput.value });
                showToast('Вход выполнен');
                await onReload({});
              } catch (err) {
                showToast(err.message, true);
                btn.disabled = false;
              }
            }
          },
          passInput,
          el('div', {}, btn)
        )
      )
    )
  );
}

export async function renderAdminView(container, { settings, isAdmin, adminApiBase, onBack, onReload }) {
  if (!settings.hasAdminPasscode) {
    renderAdminSetup(container, { settings, adminApiBase, onBack, onReload });
    return;
  }

  if (!isAdmin) {
    renderAdminLogin(container, { adminApiBase, onBack, onReload });
    return;
  }

  let state;
  try {
    state = await api.get(`${adminApiBase}/state`);
  } catch (err) {
    if (err.status === 401) {
      renderAdminLogin(container, { adminApiBase, onBack, onReload });
      return;
    }
    container.appendChild(el('div', { className: 'empty-state' }, err.message));
    return;
  }

  const { settings: cur, participants, exclusions, canManageAvatarPermissions } = state;
  const avatars = cur.avatars && typeof cur.avatars === 'object' ? cur.avatars : {};
  const total = participants.length;
  const withWishes = participants.filter((p) => p.wishCount > 0).length;
  const revealedCount = participants.filter((p) => Boolean(p.revealedAt)).length;

  const root = el('div');
  const backNode = buildBackBar(onBack);
  if (backNode) root.appendChild(backNode);
  const tempCodeSlot = el('div');
  root.appendChild(tempCodeSlot);
  if (pendingCodeBanner) {
    tempCodeSlot.appendChild(buildCodeBanner({ ...pendingCodeBanner, lead: 'Добавлен. Код входа для ' }));
    pendingCodeBanner = null;
  }

  // 1. Draw control
  const drawControls = [];
  if (!cur.drawnAt) {
    if (total < 3) {
      drawControls.push(el('div', { className: 'notice notice-amber' }, 'Для жеребьёвки нужно минимум 3 ученика.'));
    }
    const drawBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary mt-3',
        disabled: total < 3,
        onClick: async () => {
          const ok = await confirmDialog({
            title: 'Провести жеребьёвку сейчас?',
            body: `Будут распределены ${total} чел. Новая регистрация закроется, пока вы не сбросите жеребьёвку.`,
            confirmLabel: 'Запустить жеребьёвку'
          });
          if (!ok) return;
          drawBtn.disabled = true;
          try {
            await api.post(`${adminApiBase}/draw`, {});
            showToast('Жеребьёвка проведена');
            await onReload({});
          } catch (err) {
            showToast(err.message, true);
            drawBtn.disabled = false;
          }
        }
      },
      'Провести жеребьёвку'
    );
    const assignedCount = participants.filter((p) => p.recipientId).length;
    const publishBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-secondary mt-3',
        disabled: assignedCount === 0,
        title: assignedCount === 0 ? 'Сначала назначьте пары в блоке «Ручные пары»' : '',
        onClick: async () => {
          const ok = await confirmDialog({
            title: 'Открыть пары участникам?',
            body: `Назначено пар: ${assignedCount} из ${total}. Участники увидят, кому дарят. Пары можно менять и после этого.`,
            confirmLabel: 'Открыть пары'
          });
          if (!ok) return;
          publishBtn.disabled = true;
          try {
            await api.post(`${adminApiBase}/draw/publish`, {});
            showToast('Пары открыты участникам');
            await onReload({});
          } catch (err) {
            showToast(err.message, true);
            publishBtn.disabled = false;
          }
        }
      },
      `Открыть пары участникам (${assignedCount}/${total})`
    );
    drawControls.push(el('div', { className: 'admin-draw-actions' }, drawBtn, publishBtn));
  } else {
    drawControls.push(
      el('div', { className: 'notice notice-pine' }, `Жеребьёвка проведена. Открыли результат: ${revealedCount} из ${total} чел.`)
    );
    const resetBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-danger btn-sm mt-3',
        onClick: async () => {
          const ok = await confirmDialog({
            title: 'Сбросить жеребьёвку?',
            body:
              revealedCount > 0
                ? `Внимание: ${revealedCount} человек уже открыли своих получателей. После сброса старые пары сотрутся.`
                : 'Все текущие пары (включая назначенные вручную) будут удалены.',
            confirmLabel: 'Сбросить',
            danger: true
          });
          if (!ok) return;
          resetBtn.disabled = true;
          try {
            await api.post(`${adminApiBase}/draw/reset`, {});
            showToast('Жеребьёвка сброшена');
            await onReload({});
          } catch (err) {
            showToast(err.message, true);
            resetBtn.disabled = false;
          }
        }
      },
      'Сбросить жеребьёвку'
    );
    drawControls.push(el('div', {}, resetBtn));
  }

  let wishlistEditsAllowed = cur.allowWishlistEdits !== false;
  let wishlistEditPermissions = {
    ...(cur.wishlistEditPermissions && typeof cur.wishlistEditPermissions === 'object'
      ? cur.wishlistEditPermissions
      : {})
  };
  const participantByKey = new Map(
    participants.map((p) => [normalizeNameKey(p.name), p])
  );
  const wishlistRosterEntries = buildAvatarRoster(cur, participants).map((entry) => {
    const matched = participantByKey.get(entry.key);
    return {
      ...entry,
      avatarUrl: matched?.avatarUrl || avatars[entry.key]?.url || '',
      wishCount: matched?.wishCount || 0
    };
  });

  const wishlistStatusPill = el('span', { className: 'pill nums' }, '');
  const wishlistAccessTriggerBtn = el(
    'button',
    {
      type: 'button',
      className: 'btn btn-secondary btn-sm wishlist-access-trigger',
      onClick: () => {
        openWishlistAccessSheet({
          rosterEntries: wishlistRosterEntries,
          allowWishlistEdits: wishlistEditsAllowed,
          wishlistEditPermissions,
          adminApiBase,
          onStateChange: (nextState) => {
            wishlistEditsAllowed = nextState.allowWishlistEdits !== false;
            wishlistEditPermissions = { ...(nextState.wishlistEditPermissions || {}) };
            syncWishlistLockUi();
          }
        });
      }
    },
    svgIcon('sliders', 14),
    el('span', {}, 'Настроить доступ'),
    svgIcon('chevronRight', 14)
  );

  function syncWishlistLockUi() {
    const summary = summarizeWishlistAccess({
      rosterEntries: wishlistRosterEntries,
      allowWishlistEdits: wishlistEditsAllowed,
      wishlistEditPermissions
    });
    wishlistStatusPill.textContent = summary.label;
    wishlistStatusPill.className =
      summary.tone === 'pine'
        ? 'pill pill-pine nums'
        : summary.tone === 'amber'
          ? 'pill pill-amber nums'
          : 'pill nums';
  }
  syncWishlistLockUi();

  const wishlistLockRow = el(
    'div',
    { className: 'admin-wishlist-lock-row mt-3' },
    el(
      'div',
      { className: 'admin-wishlist-lock-info' },
      el(
        'div',
        { className: 'admin-wishlist-lock-head' },
        el('div', { className: 'admin-wishlist-lock-title' }, 'Редактирование вишлистов'),
        wishlistStatusPill
      ),
      el(
        'div',
        { className: 'section-sub' },
        'Индивидуальный доступ для каждого ученика: добавление, изменение и удаление желаний'
      )
    ),
    wishlistAccessTriggerBtn
  );

  root.appendChild(
    el(
      'div',
      { className: 'panel' },
      el(
        'div',
        { className: 'panel-head' },
        el(
          'div',
          {},
          el('h1', { className: 'section-title' }, 'Жеребьёвка'),
          el('p', { className: 'section-sub' }, 'Все пары держатся в секрете — организатор тоже может участвовать.')
        ),
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            onClick: async () => {
              await api.post(`${adminApiBase}/logout`, {});
              await onReload({});
            }
          },
          'Выйти из панели'
        )
      ),
      el(
        'div',
        { className: 'admin-stats' },
        el('div', { className: 'stat-card' }, el('div', { className: 'stat-num nums' }, String(total)), el('div', { className: 'stat-label' }, 'Учеников')),
        el('div', { className: 'stat-card' }, el('div', { className: 'stat-num nums' }, String(withWishes)), el('div', { className: 'stat-label' }, 'С вишлистом')),
        el(
          'div',
          { className: 'stat-card' },
          el('div', { className: 'stat-num nums' }, cur.drawnAt ? `${revealedCount}/${total}` : 'Ожидание'),
          el('div', { className: 'stat-label' }, cur.drawnAt ? 'Открыли билет' : 'Статус')
        )
      ),
      wishlistLockRow,
      drawControls
    )
  );

  // 1b. Class avatars management
  root.appendChild(
    buildAvatarsPanel({
      cur,
      participants,
      canManageAvatarPermissions: Boolean(canManageAvatarPermissions),
      adminApiBase,
      onReload
    })
  );

  // 1c. Manual pairs
  root.appendChild(buildPairsPanel({ cur, participants, adminApiBase, onReload }));

  // 2. Participants management
  let query = '';
  const listEl = el('div', { className: 'admin-list' });

  function renderList() {
    clear(listEl);
    const q = query.trim().toLowerCase();
    const filtered = q ? participants.filter((p) => p.name.toLowerCase().includes(q)) : participants;

    if (filtered.length === 0) {
      listEl.appendChild(el('div', { className: 'empty-state' }, 'Учеников пока нет.'));
      return;
    }

    for (const p of filtered) {
      const codeBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          onClick: async () => {
            const ok = await confirmDialog({
              title: `Выдать новый код входа для «${p.name}»?`,
              body: 'Старый код и старая сессия завершатся, а новый код вы сможете передать ученику.',
              confirmLabel: 'Выдать код'
            });
            if (!ok) return;
            try {
              const res = await api.post(`${adminApiBase}/participants/${p.id}/reset-code`, {});
              clear(tempCodeSlot);
              tempCodeSlot.appendChild(buildCodeBanner({ name: res.name, accessCode: res.accessCode, lead: 'Новый код для ' }));
              tempCodeSlot.scrollIntoView({ behavior: 'smooth', block: 'center' });
            } catch (err) {
              showToast(err.message, true);
            }
          }
        },
        'Код входа'
      );

      const delBtn = el(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger-ghost btn-sm',
              onClick: async () => {
                const ok = await confirmDialog({
                  title: `Удалить «${p.name}»?`,
                  body: 'Профиль, вишлист и пары с этим человеком будут удалены.',
                  confirmLabel: 'Удалить',
                  danger: true
                });
                if (!ok) return;
                try {
                  await api.del(`${adminApiBase}/participants/${p.id}`);
                  showToast('Удалено');
                  await onReload({});
                } catch (err) {
                  showToast(err.message, true);
                }
              }
            },
            'Удалить'
          );

      const avatarUrl = p.avatarUrl || avatars[normalizeNameKey(p.name)]?.url || '';
      listEl.appendChild(
        el(
          'div',
          { className: 'admin-row' },
          el(
            'div',
            { className: 'admin-person-ident' },
            avatarBadge({ name: p.name, avatarUrl, size: 'sm' }),
            el(
              'div',
              {},
              el('strong', {}, p.name),
              el(
                'div',
                { className: 'admin-row-meta mt-1' },
                el('span', { className: 'pill nums' }, pluralWishes(p.wishCount)),
                cur.drawnAt
                  ? el(
                      'span',
                      { className: p.revealedAt ? 'pill pill-pine' : 'pill' },
                      p.revealedAt ? 'Открыл пару' : 'Не открывал'
                    )
                  : null
              )
            )
          ),
          el('div', { className: 'admin-row-meta' }, codeBtn, delBtn)
        )
      );
    }
  }

  renderList();

  const usersPanel = el(
    'div',
    { className: 'panel' },
    el('div', { className: 'panel-head mb-3' }, el('h2', { className: 'section-title' }, `Участники (${total})`))
  );
  if (participants.length > 5) {
    usersPanel.appendChild(
      el('input', {
        className: 'input mb-3',
        type: 'search',
        placeholder: 'Поиск...',
        onInput: (e) => {
          query = e.target.value;
          renderList();
        }
      })
    );
  }
  usersPanel.appendChild(listEl);
  root.appendChild(usersPanel);

  // 3. Exclusions (before draw)
  if (!cur.drawnAt && participants.length >= 2) {
    const giverSelect = el(
      'select',
      { className: 'select' },
      participants.map((p) => el('option', { value: p.id }, p.name))
    );
    const receiverSelect = el(
      'select',
      { className: 'select' },
      participants.map((p, idx) => el('option', { value: p.id, selected: idx === 1 }, p.name))
    );
    const mutual = el('input', { type: 'checkbox', checked: true });
    const addExclBtn = el('button', { type: 'submit', className: 'btn btn-secondary btn-sm' }, 'Добавить правило');

    root.appendChild(
      el(
        'div',
        { className: 'panel' },
        el(
          'details',
          { open: exclusions.length > 0 },
          el('summary', { className: 'details-summary' }, `Исключения при жеребьёвке (${exclusions.length})`),
          el(
            'div',
            { className: 'form-stack mt-3' },
            el('p', { className: 'section-sub' }, 'Можно запретить отдельным парам выпадать друг другу.'),
            el(
              'form',
              {
                className: 'form-stack',
                onSubmit: async (e) => {
                  e.preventDefault();
                  addExclBtn.disabled = true;
                  try {
                    await api.post(`${adminApiBase}/exclusions`, {
                      giverId: giverSelect.value,
                      receiverId: receiverSelect.value,
                      mutual: mutual.checked
                    });
                    showToast('Правило добавлено');
                    await onReload({});
                  } catch (err) {
                    showToast(err.message, true);
                  } finally {
                    addExclBtn.disabled = false;
                  }
                }
              },
              el('div', { className: 'form-grid-2' }, giverSelect, receiverSelect),
              el('label', { className: 'checkbox-row' }, mutual, el('span', {}, 'В обе стороны')),
              el('div', {}, addExclBtn)
            ),
            exclusions.length > 0
              ? el(
                  'div',
                  { className: 'admin-list' },
                  exclusions.map((ex) =>
                    el(
                      'div',
                      { className: 'admin-row' },
                      el('span', {}, `${ex.giverName} → не дарит → ${ex.receiverName}`),
                      el(
                        'button',
                        {
                          type: 'button',
                          className: 'btn btn-danger-ghost btn-sm',
                          onClick: async () => {
                            await api.del(`${adminApiBase}/exclusions/${ex.id}`);
                            await onReload({});
                          }
                        },
                        'Удалить'
                      )
                    )
                  )
                )
              : null
          )
        )
      )
    );
  }

  // 4. Site settings
  const sTitle = el('input', { className: 'input', type: 'text', required: true, maxLength: 80, value: cur.title });
  const sBudget = el('input', { className: 'input', type: 'text', maxLength: 60, value: cur.budget });
  const sDate = el('input', { className: 'input', type: 'text', maxLength: 60, value: cur.eventDate });
  const sDesc = el('textarea', { className: 'textarea', rows: 2, maxLength: 600, value: cur.description });
  const sRoster = el('textarea', {
    className: 'textarea',
    rows: 5,
    value: Array.isArray(cur.roster) ? cur.roster.join('\n') : ''
  });
  const sReg = el('input', { type: 'checkbox', checked: cur.allowRegistration, disabled: Boolean(cur.drawnAt) });
  const saveBtn = el('button', { type: 'submit', className: 'btn btn-secondary btn-sm' }, 'Сохранить');
  const secretAdminUrl = cur.adminPath ? `${window.location.origin}/${cur.adminPath}` : '';

  root.appendChild(
    el(
      'div',
      { className: 'panel' },
      el(
        'details',
        {},
        el('summary', { className: 'details-summary' }, 'Настройки класса и безопасности'),
        secretAdminUrl
          ? el(
              'div',
              { className: 'notice notice-pine temp-code-banner mt-3' },
              el(
                'div',
                {},
                'Секретный адрес панели: ',
                el('span', { className: 'mono' }, `/${cur.adminPath}`)
              ),
              el(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-secondary btn-sm',
                  onClick: async () => {
                    await copyText(secretAdminUrl);
                    showToast('Секретная ссылка скопирована');
                  }
                },
                svgIcon('copy', 14),
                'Скопировать'
              )
            )
          : null,
        el(
          'form',
          {
            className: 'form-stack mt-3',
            onSubmit: async (e) => {
              e.preventDefault();
              saveBtn.disabled = true;
              try {
                await api.patch(`${adminApiBase}/settings`, {
                  title: sTitle.value,
                  budget: sBudget.value,
                  eventDate: sDate.value,
                  description: sDesc.value,
                  roster: sRoster.value,
                  allowRegistration: sReg.checked
                });
                showToast('Настройки сохранены');
                await onReload({});
              } catch (err) {
                showToast(err.message, true);
              } finally {
                saveBtn.disabled = false;
              }
            }
          },
          el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Название'), sTitle),
          el('div', { className: 'form-grid-2' },
            el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Бюджет'), sBudget),
            el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Дата вручения'), sDate)
          ),
          el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Описание'), sDesc),
          el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Список класса (по одному имени в строке)'), sRoster),
          el('label', { className: 'checkbox-row' }, sReg, el('span', {}, 'Открыта регистрация новых участников')),
          el('div', {}, saveBtn)
        )
      )
    )
  );

  container.appendChild(root);
}
