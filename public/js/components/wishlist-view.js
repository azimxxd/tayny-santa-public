import { api } from '../api.js';
import {
  avatarBadge,
  confirmDialog,
  copyText,
  el,
  openSheet,
  pluralWishes,
  showToast,
  svgIcon
} from '../dom.js';
import { openAvatarEditorSheet } from './avatar-editor.js';
import { buildWishForm, renderWishGrid } from './wish-card.js';

function openWishSheet({ initial = null, onReload }) {
  const isEdit = Boolean(initial);
  const { close } = openSheet({
    title: isEdit ? 'Изменить желание' : 'Новое желание',
    buildBody: ({ close: closeSelf, onCleanup }) =>
      buildWishForm({
        initial,
        submitLabel: isEdit ? 'Сохранить' : 'Добавить в вишлист',
        onCleanup,
        onSubmit: async (payload) => {
          try {
            if (isEdit) {
              await api.patch(`/api/wishlist/${initial.id}`, payload);
              showToast('Изменения сохранены');
            } else {
              await api.post('/api/wishlist', payload);
              showToast('Добавлено в вишлист');
            }
            closeSelf();
            await onReload({});
          } catch (err) {
            showToast(err.message, true);
          }
        }
      })
  });
  return close;
}

function openAboutSheet({ currentAbout, onReload }) {
  const aboutInput = el('textarea', {
    className: 'textarea',
    rows: 3,
    maxLength: 600,
    value: currentAbout || '',
    placeholder: 'Например: размер одежды M, носки 41, без сладкого и кружек'
  });
  const saveBtn = el('button', { type: 'submit', className: 'btn btn-primary' }, 'Сохранить');

  openSheet({
    title: 'Заметка для Санты',
    buildBody: ({ close }) =>
      el(
        'form',
        {
          className: 'form-stack',
          onSubmit: async (e) => {
            e.preventDefault();
            saveBtn.disabled = true;
            try {
              await api.patch('/api/me/about', { about: aboutInput.value });
              showToast('Заметка сохранена');
              close();
              await onReload({});
            } catch (err) {
              showToast(err.message, true);
              saveBtn.disabled = false;
            }
          }
        },
        el(
          'label',
          { className: 'field' },
          el('span', { className: 'field-label' }, 'Размер, любимые цвета, аллергии или что точно не дарить'),
          aboutInput
        ),
        el(
          'div',
          { className: 'form-actions' },
          el('button', { type: 'button', className: 'btn btn-soft', onClick: close }, 'Отмена'),
          saveBtn
        )
      )
  });
}

function openAccessCodeSheet({ freshAccessCode, isOrganizer = false, onReload }) {
  openSheet({
    title: 'Вход с другого телефона',
    buildBody: ({ close }) => {
      const codeBox = el('div', { className: 'mt-2' });

      function showIssuedCode(code) {
        while (codeBox.firstChild) codeBox.removeChild(codeBox.firstChild);
        codeBox.appendChild(
          el(
            'div',
            { className: 'code-banner' },
            el('div', {}, 'Твой код: ', el('strong', { className: 'mono temp-code-value' }, code)),
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-secondary btn-sm',
                onClick: async () => {
                  await copyText(code);
                  showToast('Код скопирован');
                }
              },
              svgIcon('copy', 14),
              'Копировать'
            )
          )
        );
      }

      if (freshAccessCode) {
        showIssuedCode(freshAccessCode);
      }

      const genBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-full',
          onClick: async () => {
            genBtn.disabled = true;
            try {
              const res = await api.post('/api/me/access-code', {});
              await copyText(res.accessCode).catch(() => {});
              showIssuedCode(res.accessCode);
              showToast(`Новый код: ${res.accessCode}`);
              await onReload({ freshAccessCode: res.accessCode });
            } catch (err) {
              showToast(err.message, true);
            } finally {
              genBtn.disabled = false;
            }
          }
        },
        freshAccessCode ? 'Выпустить новый код' : 'Показать новый код входа'
      );

      return el(
        'div',
        { className: 'form-stack' },
        el(
          'p',
          { className: 'section-sub' },
          'На текущем телефоне вход сохраняется автоматически. Если захочешь зайти с другого устройства, понадобится имя и 6-значный код.'
        ),
        isOrganizer
          ? el(
              'p',
              { className: 'notice notice-amber' },
              'Для аккаунта организатора также всегда работает постоянный код входа, даже после выпуска нового 6-значного кода.'
            )
          : null,
        codeBox,
        genBtn,
        el('button', { type: 'button', className: 'btn btn-soft btn-full', onClick: close }, 'Закрыть')
      );
    }
  });
}

export function renderWishlistView(
  container,
  {
    participant,
    myWishlist,
    allowWishlistEdits = true,
    freshAccessCode,
    onClearFreshCode,
    onReload
  }
) {
  const canEditWishlist = allowWishlistEdits !== false;
  const root = el('div');

  if (freshAccessCode) {
    root.appendChild(
      el(
        'div',
        { className: 'code-banner' },
        el(
          'div',
          {},
          'Твой личный код для повторного входа: ',
          el('strong', { className: 'mono temp-code-value' }, freshAccessCode)
        ),
        el(
          'div',
          { className: 'code-banner-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'btn btn-soft btn-sm',
              onClick: async () => {
                await copyText(freshAccessCode);
                showToast('Код скопирован');
              }
            },
            svgIcon('copy', 14),
            'Копировать'
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'icon-btn',
              ariaLabel: 'Скрыть',
              onClick: onClearFreshCode
            },
            svgIcon('close', 15)
          )
        )
      )
    );
  }

  const profileCard = el(
    'div',
    { className: 'profile-card' },
    el(
      'div',
      { className: 'profile-top' },
      el(
        'div',
        { className: 'profile-ident' },
        avatarBadge({ name: participant.name, avatarUrl: participant.avatarUrl, size: 'lg', zoomable: true }),
        el(
          'div',
          {},
          el('h1', { className: 'profile-name' }, participant.name),
          el('p', { className: 'profile-sub nums' }, pluralWishes(myWishlist.length))
        )
      ),
      el(
        'div',
        { className: 'profile-tools' },
        participant.canEditAvatar === true
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-soft btn-sm',
                onClick: () =>
                  openAvatarEditorSheet({
                    name: participant.name,
                    existing: participant.avatar || null,
                    uploadUrl: '/api/me/avatar-media',
                    saveUrl: '/api/me/avatar',
                    deleteUrl: '/api/me/avatar',
                    saveBodyBuilder: (payload) => payload,
                    onSaved: () => onReload({})
                  })
              },
              svgIcon('image', 14),
              'Поменять аву'
            )
          : null,
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft btn-sm',
            onClick: () =>
              openAccessCodeSheet({
                freshAccessCode,
                isOrganizer: Boolean(participant.isOrganizer),
                onReload
              })
          },
          svgIcon('key', 14),
          'Код входа'
        )
      )
    ),
    participant.about
      ? el(
          'div',
          { className: 'note-strip' },
          el(
            'div',
            {},
            el('div', { className: 'note-strip-label' }, 'Заметка для Санты'),
            el('div', { className: 'pre-wrap' }, participant.about)
          ),
          canEditWishlist
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'icon-btn',
                  ariaLabel: 'Изменить заметку',
                  title: 'Изменить заметку',
                  onClick: () => openAboutSheet({ currentAbout: participant.about, onReload })
                },
                svgIcon('edit', 15)
              )
            : null
        )
      : canEditWishlist
        ? el(
            'button',
            {
              type: 'button',
              className: 'note-add-btn',
              onClick: () => openAboutSheet({ currentAbout: '', onReload })
            },
            '+ Добавить заметку (размер, цвет, что не дарить)'
          )
        : null
  );

  root.appendChild(profileCard);

  if (!canEditWishlist) {
    root.appendChild(
      el(
        'div',
        { className: 'notice notice-amber mb-3' },
        'Редактирование вишлистов закрыто организатором — добавлять, менять и удалять карточки больше нельзя.'
      )
    );
  }

  if (myWishlist.length === 0) {
    root.appendChild(
      el(
        'div',
        { className: 'empty-state' },
        el('div', { className: 'section-title' }, 'Вишлист пока пуст'),
        el(
          'p',
          { className: canEditWishlist ? 'section-sub mt-1 mb-4' : 'section-sub mt-1' },
          canEditWishlist
            ? 'Добавь подарки с фото, ссылкой или описанием — список увидят одноклассники и твой Санта.'
            : 'Приём желаний завершён организатором.'
        ),
        canEditWishlist
          ? el(
              'button',
              {
                type: 'button',
                className: 'btn btn-primary btn-lg',
                onClick: () => openWishSheet({ onReload })
              },
              svgIcon('plus', 17),
              'Добавить желание'
            )
          : null
      )
    );
  } else {
    root.appendChild(el('h2', { className: 'section-title mb-3' }, 'Мои желания'));

    root.appendChild(
      renderWishGrid(myWishlist, {
        editable: canEditWishlist,
        onQuickAdd: canEditWishlist ? () => openWishSheet({ onReload }) : null,
        onSaveEdit: async (target, payload) => {
          try {
            const res = await api.patch(`/api/wishlist/${target.id}`, payload);
            showToast('Изменения сохранены');
            await onReload({});
            return res.item;
          } catch (err) {
            showToast(err.message, true);
            throw err;
          }
        },
        onDelete: async (target) => {
          const ok = await confirmDialog({
            title: 'Удалить из вишлиста?',
            body: `«${target.title}» будет удалён из вашего списка.`,
            confirmLabel: 'Удалить',
            danger: true
          });
          if (!ok) return false;
          try {
            await api.del(`/api/wishlist/${target.id}`);
            showToast('Удалено');
            await onReload({});
            return true;
          } catch (err) {
            showToast(err.message, true);
            return false;
          }
        }
      })
    );
  }

  container.appendChild(root);
}
