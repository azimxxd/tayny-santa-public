import { api } from '../api.js';
import { clear, confirmDialog, el, openSheet, showToast, svgIcon } from '../dom.js';

export function openTelegramSettingsSheet({ telegram: initialTelegram, onTelegramChange }) {
  let current = { ...(initialTelegram || {}) };
  let linkPayload = null;
  let busy = false;
  let pollTimer = null;

  openSheet({
    title: 'Telegram',
    variant: 'default',
    buildBody: ({ close, onCleanup }) => {
      const root = el('div', { className: 'stack-md' });

      function stopPolling() {
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
      }

      onCleanup(stopPolling);

      async function checkLinkStatus({ manual = false } = {}) {
        try {
          const me = await api.get('/api/me');
          if (me?.telegram) {
            current = me.telegram;
            if (current.linked) {
              stopPolling();
              linkPayload = null;
              showToast(`@${current.username} подключён`);
              if (onTelegramChange) onTelegramChange(current);
              paint();
              return;
            }
          }
          if (manual) {
            showToast('Нажми Start в боте', true);
          }
        } catch (err) {
          if (manual) showToast(err.message, true);
        }
      }

      function startPolling() {
        stopPolling();
        pollTimer = setInterval(() => {
          void checkLinkStatus({ manual: false });
        }, 2500);
      }

      function paintUnlinked() {
        if (!linkPayload) {
          const usernameInput = el('input', {
            type: 'text',
            className: 'input',
            placeholder: 'username или @username',
            autocomplete: 'off',
            value: current.pendingUsername ? `@${current.pendingUsername}` : ''
          });

          const sendBtn = el(
            'button',
            {
              type: 'submit',
              className: 'btn btn-primary btn-full',
              disabled: busy
            },
            svgIcon('send', 15),
            busy ? 'Отправка…' : 'Отправить код боту'
          );

          const form = el(
            'form',
            {
              className: 'stack-md',
              onSubmit: async (e) => {
                e.preventDefault();
                if (busy) return;
                busy = true;
                paint();
                try {
                  const res = await api.post('/api/me/telegram/link', {
                    username: usernameInput.value
                  });
                  linkPayload = res;
                  current = { ...current, pendingUsername: res.username, botUsername: res.botUsername };
                  startPolling();
                } catch (err) {
                  showToast(err.message, true);
                } finally {
                  busy = false;
                  paint();
                }
              }
            },
            el(
              'div',
              { className: 'field' },
              el('label', { className: 'field-label' }, 'Username в Telegram'),
              usernameInput
            ),
            sendBtn
          );

          root.appendChild(form);
          return;
        }

        const openBotLink = el(
          'a',
          {
            href: linkPayload.deepLink,
            target: '_blank',
            rel: 'noopener noreferrer',
            className: 'btn btn-accent btn-full tg-open-bot-btn'
          },
          svgIcon('external', 15),
          'Открыть бота'
        );

        const changeBtn = el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            onClick: () => {
              stopPolling();
              linkPayload = null;
              paint();
            }
          },
          'Изменить'
        );

        const checkBtn = el(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-sm',
            onClick: () => void checkLinkStatus({ manual: true })
          },
          svgIcon('refresh', 13),
          'Проверить'
        );

        root.appendChild(
          el(
            'div',
            { className: 'stack-sm' },
            el(
              'div',
              { className: 'tg-link-head' },
              el('span', { className: 'tg-linked-handle' }, `@${linkPayload.username}`),
              changeBtn
            ),
            openBotLink,
            el(
              'div',
              { className: 'tg-link-subrow' },
              el('span', { className: 'tg-hint-line' }, 'Нажми Start в боте'),
              checkBtn
            )
          )
        );
      }

      function paintLinked() {
        const isEnabled = Boolean(current.enabled);

        const toggleBtn = el(
          'button',
          {
            type: 'button',
            className: isEnabled ? 'btn btn-primary btn-sm' : 'btn btn-soft btn-sm',
            disabled: busy,
            onClick: async () => {
              busy = true;
              paint();
              try {
                const res = await api.patch('/api/me/telegram', { enabled: !isEnabled });
                current = res.telegram;
                showToast(current.enabled ? 'Включено' : 'На паузе');
                if (onTelegramChange) onTelegramChange(current);
              } catch (err) {
                showToast(err.message, true);
              } finally {
                busy = false;
                paint();
              }
            }
          },
          svgIcon('bell', 14),
          isEnabled ? 'Вкл' : 'Выкл'
        );

        root.appendChild(
          el(
            'div',
            { className: 'tg-status-card' },
            el(
              'div',
              { className: 'tg-status-info' },
              el('span', { className: isEnabled ? 'pill pill-pine' : 'pill' }, isEnabled ? 'Активно' : 'Пауза'),
              el('span', { className: 'tg-linked-handle' }, `@${current.username}`)
            ),
            toggleBtn
          )
        );

        root.appendChild(
          el('p', { className: 'tg-hint-line' }, 'Стиль уведомлений — в боте')
        );

        root.appendChild(
          el(
            'div',
            { className: 'tg-sheet-footer' },
            current.botUsername
              ? el(
                  'a',
                  {
                    href: `https://t.me/${current.botUsername}`,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    className: 'btn btn-soft btn-sm'
                  },
                  svgIcon('external', 14),
                  'Открыть бота'
                )
              : null,
            el(
              'button',
              {
                type: 'button',
                className: 'btn btn-danger-ghost btn-sm',
                disabled: busy,
                onClick: async () => {
                  const ok = await confirmDialog({
                    title: 'Отвязать Telegram?',
                    body: 'Уведомления остановятся.',
                    confirmLabel: 'Отвязать',
                    danger: true
                  });
                  if (!ok) return;
                  busy = true;
                  paint();
                  try {
                    const res = await api.del('/api/me/telegram');
                    current = res.telegram;
                    showToast('Отвязано');
                    if (onTelegramChange) onTelegramChange(current);
                    close();
                  } catch (err) {
                    showToast(err.message, true);
                    busy = false;
                    paint();
                  }
                }
              },
              'Отвязать'
            )
          )
        );
      }

      function paint() {
        clear(root);
        if (!current.available) {
          root.appendChild(el('div', { className: 'notice' }, 'Бот отключён.'));
          return;
        }
        if (current.linked) {
          paintLinked();
        } else {
          paintUnlinked();
        }
      }

      paint();
      return root;
    }
  });
}
