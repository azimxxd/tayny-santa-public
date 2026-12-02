import { api } from '../api.js';
import {
  avatarBadge,
  clear,
  el,
  formatUpdatedTime,
  pluralWishes,
  safeImageSrc,
  showToast,
  svgIcon
} from '../dom.js';
import { renderWishGrid } from './wish-card.js';

export async function renderRosterView(container, { currentUserId, selectedStudentId, onSelectStudent }) {
  let participants = [];
  try {
    const res = await api.get('/api/participants');
    participants = res.participants;
  } catch (err) {
    container.appendChild(el('div', { className: 'empty-state' }, err.message));
    return;
  }

  if (selectedStudentId) {
    await renderStudentProfile(container, {
      studentId: selectedStudentId,
      onBack: () => onSelectStudent(null)
    });
    return;
  }

  let searchQuery = '';
  const listEl = el('div', { className: 'students-list' });

  function renderList() {
    clear(listEl);
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? participants.filter((p) => p.name.toLowerCase().includes(q))
      : participants;

    if (filtered.length === 0) {
      listEl.appendChild(el('div', { className: 'empty-state' }, 'Никого не найдено.'));
      return;
    }

    for (const student of filtered) {
      const thumbs = (student.previewImages || []).map(safeImageSrc).filter(Boolean).slice(0, 3);
      const previewStrip =
        thumbs.length > 0
          ? el(
              'div',
              { className: 'student-preview' },
              thumbs.map((src) =>
                el('img', {
                  className: 'student-mini-thumb',
                  src,
                  alt: '',
                  loading: 'lazy'
                })
              )
            )
          : null;

      listEl.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: 'student-row',
            onClick: () => onSelectStudent(student.id)
          },
          avatarBadge({ name: student.name, avatarUrl: student.avatarUrl, size: 'md' }),
          el(
            'div',
            { className: 'student-info' },
            el(
              'div',
              { className: 'student-name-row' },
              el('span', { className: 'student-name' }, student.name),
              student.id === currentUserId ? el('span', { className: 'pill' }, 'Вы') : null
            ),
            el(
              'div',
              { className: 'student-sub nums' },
              student.wishCount > 0 ? pluralWishes(student.wishCount) : 'Вишлист пока пуст'
            )
          ),
          previewStrip,
          el('span', { className: 'student-chevron' }, svgIcon('chevronRight', 18))
        )
      );
    }
  }

  const searchInput = el('input', {
    className: 'input search-bar',
    type: 'search',
    placeholder: 'Найти одноклассника...',
    onInput: (e) => {
      searchQuery = e.target.value;
      renderList();
    }
  });

  renderList();

  container.appendChild(
    el(
      'div',
      {},
      el(
        'div',
        { className: 'roster-head' },
        el(
          'div',
          {},
          el('h1', { className: 'page-heading' }, `Список учеников (${participants.length})`),
          el('p', { className: 'section-sub' }, 'Нажми на человека, чтобы открыть его вишлист')
        ),
        participants.length >= 4 ? searchInput : null
      ),
      listEl
    )
  );
}

async function renderStudentProfile(container, { studentId, onBack }) {
  let profile;
  try {
    profile = await api.get(`/api/participants/${studentId}`);
  } catch (err) {
    showToast(err.message, true);
    onBack();
    return;
  }

  const { participant, wishlist } = profile;
  const updated = formatUpdatedTime(participant.wishlistUpdatedAt);
  const subParts = [pluralWishes(wishlist.length)];
  if (updated) subParts.push(updated);

  container.appendChild(
    el(
      'div',
      {},
      el(
        'div',
        { className: 'mb-3' },
        el(
          'button',
          { type: 'button', className: 'btn btn-soft btn-sm', onClick: onBack },
          svgIcon('arrowLeft', 15),
          'Все ученики'
        )
      ),
      el(
        'div',
        { className: 'profile-card' },
        el(
          'div',
          { className: 'profile-ident' },
          avatarBadge({ name: participant.name, avatarUrl: participant.avatarUrl, size: 'lg', zoomable: true }),
          el(
            'div',
            {},
            el('h1', { className: 'profile-name' }, participant.name),
            el('p', { className: 'profile-sub nums' }, subParts.join(' · '))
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
              )
            )
          : null
      ),
      wishlist.length > 0
        ? renderWishGrid(wishlist)
        : el('div', { className: 'empty-state' }, `${participant.name} пока ничего не добавил(а) в вишлист.`)
    )
  );
}
