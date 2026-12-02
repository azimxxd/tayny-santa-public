import { api } from '../api.js';
import { avatarBadge, clear, el, showToast, svgIcon } from '../dom.js';

function renderLegacyAuthView(container, { settings, participantCount, onLoggedIn }) {
  let showRecover = false;

  const nameInput = el('input', {
    className: 'input',
    type: 'text',
    required: true,
    maxLength: 50,
    placeholder: 'Твоё имя'
  });

  const submitBtn = el(
    'button',
    { type: 'submit', className: 'btn btn-primary btn-lg btn-full' },
    'Продолжить'
  );

  const registerForm = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        submitBtn.disabled = true;
        try {
          const res = await api.post('/api/auth/register', { name: nameInput.value, confirmed: true });
          onLoggedIn({ newAccessCode: res.accessCode });
        } catch (err) {
          showToast(err.message, true);
        } finally {
          submitBtn.disabled = false;
        }
      }
    },
    el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Твоё имя'), nameInput),
    submitBtn
  );

  const recoverName = el('input', {
    className: 'input',
    type: 'text',
    required: true,
    maxLength: 50,
    placeholder: 'Имя, как при регистрации'
  });
  const recoverCode = el('input', {
    className: 'input mono',
    type: 'text',
    required: true,
    maxLength: 32,
    autocapitalize: 'none',
    autocorrect: 'off',
    placeholder: 'Код доступа (например X7K9M2)'
  });
  recoverCode.spellcheck = false;
  const recoverBtn = el('button', { type: 'submit', className: 'btn btn-secondary btn-full' }, 'Войти по коду');

  const recoverForm = el(
    'form',
    {
      className: 'form-stack mt-3 hidden',
      onSubmit: async (e) => {
        e.preventDefault();
        recoverBtn.disabled = true;
        try {
          await api.post('/api/auth/login', {
            name: recoverName.value,
            accessCode: recoverCode.value
          });
          onLoggedIn({});
        } catch (err) {
          showToast(err.message, true);
        } finally {
          recoverBtn.disabled = false;
        }
      }
    },
    recoverName,
    recoverCode,
    recoverBtn
  );

  const toggleBtn = el(
    'button',
    {
      type: 'button',
      className: 'text-link-btn',
      onClick: () => {
        showRecover = !showRecover;
        recoverForm.classList.toggle('hidden', !showRecover);
        toggleBtn.textContent = showRecover ? 'Скрыть вход по коду' : 'Уже заходил с другого телефона? Войти по коду';
      }
    },
    'Уже заходил с другого телефона? Войти по коду'
  );

  const metaParts = [];
  if (settings.budget) metaParts.push(`Бюджет: ${settings.budget}`);
  if (settings.eventDate) metaParts.push(settings.eventDate);
  if (participantCount > 0) metaParts.push(`Участников: ${participantCount}`);

  container.appendChild(
    el(
      'section',
      { className: 'entry-wrap' },
      el(
        'div',
        { className: 'entry-card' },
        el(
          'div',
          { className: 'entry-head' },
          metaParts.length > 0 ? el('div', { className: 'entry-badge nums' }, metaParts.join(' · ')) : null,
          el('h1', { className: 'entry-title' }, settings.title || 'Тайный Санта'),
          el(
            'p',
            { className: 'entry-lead' },
            settings.description ||
              'Выбери себя и заполни вишлист — список увидят одноклассники и твой Санта.'
          )
        ),
        settings.drawnAt || !settings.allowRegistration
          ? el(
              'div',
              { className: 'notice notice-amber mb-3' },
              'Жеребьёвка уже проведена — новые участники не добавляются. Если вы уже в списке, войдите по своему коду.'
            )
          : registerForm,
        el('div', { className: 'entry-alt' }, toggleBtn, recoverForm)
      )
    )
  );
}

export function renderAuthView(container, { settings, roster = [], participantCount, onLoggedIn }) {
  if (!settings.rosterMode || roster.length === 0) {
    renderLegacyAuthView(container, { settings, participantCount, onLoggedIn });
    return;
  }

  let selectedMember = null;

  const metaParts = [];
  if (settings.budget) metaParts.push(`Бюджет: ${settings.budget}`);
  if (settings.eventDate) metaParts.push(settings.eventDate);

  const wrap = el('section', { className: 'entry-wrap entry-wrap--picker' });
  const card = el('div', { className: 'entry-card' });
  wrap.appendChild(card);
  container.appendChild(wrap);

  function renderPickStep() {
    wrap.classList.add('entry-wrap--picker');
    clear(card);

    card.appendChild(
      el(
        'div',
        { className: 'entry-head' },
        metaParts.length > 0 ? el('div', { className: 'entry-badge nums' }, metaParts.join(' · ')) : null,
        el('h1', { className: 'entry-title' }, 'Выбери своё имя'),
        el(
          'p',
          { className: 'entry-lead' },
          settings.description ||
            'Нажми на себя в списке класса, чтобы открыть вишлист и посмотреть желания остальных.'
        )
      )
    );

    const grid = el(
      'div',
      { className: 'roster-picker-grid', role: 'list' },
      roster.map((member) => {
        const isWide = member.name.length > 16;
        return el(
          'button',
          {
            type: 'button',
            role: 'listitem',
            className: isWide ? 'roster-pick-btn roster-pick-btn--wide' : 'roster-pick-btn',
            onClick: () => {
              selectedMember = { ...member };
              renderStep();
            }
          },
          avatarBadge({ name: member.name, avatarUrl: member.avatarUrl, size: 'sm' }),
          el('span', { className: 'roster-pick-name' }, member.name),
          el('span', { className: 'roster-pick-chevron' }, svgIcon('chevronRight', 16))
        );
      })
    );

    card.appendChild(grid);
  }

  function renderConfirmStep() {
    wrap.classList.remove('entry-wrap--picker');
    clear(card);

    const personRow = el(
      'div',
      { className: 'confirm-person' },
      avatarBadge({
        name: selectedMember.name,
        avatarUrl: selectedMember.avatarUrl,
        size: 'md',
        zoomable: true
      }),
      el(
        'div',
        { className: 'confirm-person-text' },
        el('div', { className: 'confirm-kicker' }, 'Подтверждение'),
        el('h1', { className: 'entry-title' }, `Это точно ты — ${selectedMember.name}?`)
      )
    );

    const backBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-soft btn-full',
        onClick: () => {
          selectedMember = null;
          renderStep();
        }
      },
      svgIcon('arrowLeft', 15),
      'Выбрать другое имя'
    );

    if (selectedMember.claimed) {
      const codeInput = el('input', {
        className: 'input mono auth-code-input',
        type: 'text',
        required: true,
        maxLength: 32,
        autocomplete: 'one-time-code',
        autocapitalize: 'none',
        autocorrect: 'off',
        placeholder: 'Например: X7K9M2'
      });
      codeInput.spellcheck = false;

      const loginBtn = el(
        'button',
        { type: 'submit', className: 'btn btn-primary btn-lg btn-full' },
        'Подтвердить и войти'
      );

      card.appendChild(personRow);
      card.appendChild(
        el(
          'p',
          { className: 'entry-lead mb-3' },
          'Под этим именем уже входили раньше. Чтобы никто из класса не нахулиганил, введи личный код, который выдавался при первом входе.'
        )
      );
      card.appendChild(
        el(
          'form',
          {
            className: 'form-stack',
            onSubmit: async (e) => {
              e.preventDefault();
              loginBtn.disabled = true;
              try {
                await api.post('/api/auth/login', {
                  name: selectedMember.name,
                  accessCode: codeInput.value
                });
                onLoggedIn({});
              } catch (err) {
                showToast(err.message, true);
                codeInput.focus();
                codeInput.select();
              } finally {
                loginBtn.disabled = false;
              }
            }
          },
          el(
            'label',
            { className: 'field' },
            el('span', { className: 'field-label' }, 'Личный код доступа'),
            codeInput
          ),
          el('div', { className: 'confirm-actions' }, loginBtn, backBtn)
        )
      );
      card.appendChild(
        el(
          'p',
          { className: 'auth-code-help' },
          'Потерял код? Напиши организатору — он сможет выдать новый.'
        )
      );

      queueMicrotask(() => codeInput.focus());
      return;
    }

    card.appendChild(personRow);

    if (settings.drawnAt || !settings.allowRegistration) {
      card.appendChild(
        el(
          'div',
          { className: 'notice notice-amber mb-3' },
          'Жеребьёвка уже проведена — новые профили сейчас не открываются.'
        )
      );
      card.appendChild(el('div', { className: 'confirm-actions' }, backBtn));
      return;
    }

    card.appendChild(
      el(
        'p',
        { className: 'entry-lead mb-3' },
        'Профиль привяжется к тебе, а после входа появится личный код. Запомни или заскринь его — если зайдёшь под своим именем второй раз, нужно будет ввести этот код.'
      )
    );
    card.appendChild(
      el(
        'div',
        { className: 'confirm-note mb-3' },
        'Выбирай только своё имя — выходить из профиля потом нельзя.'
      )
    );

    const enterBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-primary btn-lg btn-full',
        onClick: async () => {
          enterBtn.disabled = true;
          backBtn.disabled = true;
          try {
            const res = await api.post('/api/auth/register', {
              name: selectedMember.name,
              confirmed: true
            });
            onLoggedIn({ newAccessCode: res.accessCode });
          } catch (err) {
            if (err.status === 409) {
              selectedMember = { ...selectedMember, claimed: true };
              showToast('Под этим именем уже входили — введите личный код', true);
              renderStep();
              return;
            }
            showToast(err.message, true);
            enterBtn.disabled = false;
            backBtn.disabled = false;
          }
        }
      },
      'Да, это я — войти'
    );

    card.appendChild(el('div', { className: 'confirm-actions' }, enterBtn, backBtn));
  }

  function renderStep() {
    if (!selectedMember) renderPickStep();
    else renderConfirmStep();
  }

  renderStep();
}
