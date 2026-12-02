import {
  clear,
  detectStoreMeta,
  el,
  openLightbox,
  openSheet,
  safeHostname,
  safeImageSrc,
  svgIcon
} from '../dom.js';

/**
 * Returns deduplicated, safe image URLs for a wishlist item.
 */
export function getItemImages(item) {
  if (!item) return [];
  const candidates = Array.isArray(item.images) ? [...item.images] : [];
  if (item.imageUrl) candidates.push(item.imageUrl);

  const list = [];
  const seen = new Set();
  for (const raw of candidates) {
    const safe = safeImageSrc(raw);
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    list.push(safe);
  }
  return list;
}

export function buildStorePill(url, meta, fallbackLabel = '') {
  const host = safeHostname(url);
  if (!host && !fallbackLabel) return null;
  const label = host ? (meta?.label || 'noname') : fallbackLabel;
  return el(
    'span',
    { className: 'store-pill' },
    el('span', { className: `store-dot store-dot--${meta.tone}` }),
    label
  );
}

export function buildStoreCta(url, meta, { stopCardClick = false, primary = false } = {}) {
  const host = safeHostname(url);
  if (!host) return null;
  const label = meta?.label || 'noname';
  const text = meta?.known ? `Открыть на ${label}` : `Открыть · ${label}`;

  if (!stopCardClick) {
    return el(
      'a',
      {
        className: primary ? 'btn btn-primary btn-full' : 'btn btn-secondary btn-full',
        href: url,
        target: '_blank',
        rel: 'noopener noreferrer'
      },
      el('span', {}, text),
      svgIcon('external', 15)
    );
  }

  return el(
    'a',
    {
      className: 'wish-store-cta',
      href: url,
      target: '_blank',
      rel: 'noopener noreferrer',
      onClick: (e) => e.stopPropagation(),
      onKeydown: (e) => e.stopPropagation()
    },
    el(
      'span',
      { className: 'wish-store-cta-left' },
      el('span', { className: `store-dot store-dot--${meta.tone}` }),
      el('span', { className: 'wish-store-cta-host' }, text)
    ),
    svgIcon('external', 15)
  );
}

function buildPhotoSlider(images, title, registerCleanup) {
  let index = 0;
  let touchStartX = null;

  const mainImg = el('img', {
    className: 'slider-img',
    src: images[0],
    alt: title
  });

  const counter = el('span', {
    className: 'slider-counter',
    textContent: `1 / ${images.length}`
  });

  const thumbButtons = images.map((src, idx) =>
    el(
      'button',
      {
        type: 'button',
        className: idx === 0 ? 'slider-thumb slider-thumb--active' : 'slider-thumb',
        ariaLabel: `Фото ${idx + 1}`,
        onClick: () => setSlide(idx)
      },
      el('img', {
        className: 'slider-thumb-img',
        src,
        alt: `${title} — фото ${idx + 1}`,
        loading: 'lazy'
      })
    )
  );

  function setSlide(nextIdx) {
    index = ((nextIdx % images.length) + images.length) % images.length;
    mainImg.src = images[index];
    counter.textContent = `${index + 1} / ${images.length}`;
    thumbButtons.forEach((btn, i) => {
      btn.classList.toggle('slider-thumb--active', i === index);
    });
    if (thumbButtons[index]) {
      thumbButtons[index].scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
    }
  }

  const stage = el(
    'div',
    {
      className: 'slider-stage',
      onTouchstart: (e) => {
        if (e.touches && e.touches.length === 1) {
          touchStartX = e.touches[0].clientX;
        }
      },
      onTouchend: (e) => {
        if (touchStartX === null || images.length <= 1) return;
        const endX = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : touchStartX;
        const delta = endX - touchStartX;
        touchStartX = null;
        if (Math.abs(delta) > 36) {
          setSlide(delta < 0 ? index + 1 : index - 1);
        }
      }
    },
    el(
      'button',
      {
        type: 'button',
        className: 'slider-img-btn',
        ariaLabel: 'Открыть фото на весь экран',
        onClick: () => openLightbox(images, title, index)
      },
      mainImg
    )
  );

  if (images.length > 1) {
    stage.append(
      el(
        'button',
        {
          type: 'button',
          className: 'slider-nav slider-nav--prev',
          ariaLabel: 'Предыдущее фото',
          onClick: () => setSlide(index - 1)
        },
        svgIcon('chevronLeft', 18)
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'slider-nav slider-nav--next',
          ariaLabel: 'Следующее фото',
          onClick: () => setSlide(index + 1)
        },
        svgIcon('chevronRight', 18)
      ),
      counter
    );

    const onKey = (e) => {
      const lightbox = document.getElementById('lightbox-backdrop');
      if (lightbox && !lightbox.classList.contains('hidden')) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setSlide(index - 1);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setSlide(index + 1);
      }
    };
    document.addEventListener('keydown', onKey);
    registerCleanup(() => document.removeEventListener('keydown', onKey));
  }

  const media = el('div', { className: 'wish-modal-media' }, stage);
  if (images.length > 1) {
    media.appendChild(el('div', { className: 'slider-thumbs' }, ...thumbButtons));
  }
  return media;
}

function buildModalActions({ item, editable, close, onEnterEdit, onDelete }) {
  const host = safeHostname(item.url);
  const meta = detectStoreMeta(host, item.title);
  const storeCta = buildStoreCta(item.url, meta, {
    stopCardClick: false,
    primary: !editable
  });

  const nodes = [];
  if (storeCta) nodes.push(storeCta);

  if (editable) {
    const deleteBtn = el(
      'button',
      {
        type: 'button',
        className: 'btn btn-danger',
        onClick: async () => {
          if (!onDelete) return;
          deleteBtn.disabled = true;
          try {
            const removed = await onDelete(item);
            if (removed) close();
          } finally {
            deleteBtn.disabled = false;
          }
        }
      },
      svgIcon('trash', 16),
      el('span', {}, 'Удалить')
    );

    nodes.push(
      el(
        'div',
        { className: 'wish-modal-owner-row' },
        el(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            onClick: onEnterEdit
          },
          svgIcon('edit', 16),
          el('span', {}, 'Изменить')
        ),
        deleteBtn
      )
    );
  }

  if (nodes.length === 0) return null;
  return el('div', { className: 'wish-modal-actions' }, ...nodes);
}

function buildModalViewNode({ item, editable, close, registerCleanup, onEnterEdit, onDelete }) {
  const images = getItemImages(item);
  const host = safeHostname(item.url);
  const meta = detectStoreMeta(host, item.title);
  const storePill = buildStorePill(item.url, meta);
  const desc = item.description ? item.description.trim() : '';

  const closeBtn = el(
    'button',
    {
      type: 'button',
      className: 'icon-btn wish-modal-floating-close',
      ariaLabel: 'Закрыть',
      onClick: close
    },
    svgIcon('close', 18)
  );

  const infoChildren = [];
  if (images.length > 0) {
    if (storePill) {
      infoChildren.push(el('div', { className: 'wish-modal-top' }, storePill));
    }
    infoChildren.push(el('h2', { className: 'wish-modal-title' }, item.title));
  }

  if (desc) {
    infoChildren.push(
      el('div', { className: 'wish-modal-desc-box' }, el('p', { className: 'wish-modal-desc' }, desc))
    );
  } else if (images.length === 0 && !item.url) {
    infoChildren.push(
      el('p', { className: 'wish-modal-empty' }, 'Автор не добавил описание или ссылку.')
    );
  }

  const actions = buildModalActions({ item, editable, close, onEnterEdit, onDelete });
  if (actions) infoChildren.push(actions);

  const infoPanel = el('div', { className: 'wish-modal-info' }, ...infoChildren);

  if (images.length > 0) {
    return el(
      'div',
      { className: 'wish-modal' },
      closeBtn,
      el(
        'div',
        { className: 'wish-modal-layout' },
        buildPhotoSlider(images, item.title, registerCleanup),
        infoPanel
      )
    );
  }

  const tagPill = buildStorePill(item.url, meta, 'Желание');
  return el(
    'div',
    { className: 'wish-modal' },
    closeBtn,
    el(
      'div',
      { className: `wish-modal-tag-hero wish-tone--${meta.tone}` },
      el('div', { className: 'wish-tag-watermark' }, svgIcon(meta.known ? 'bag' : 'gift', 68)),
      el('div', { className: 'wish-modal-tag-top' }, tagPill || el('span', {})),
      el('h2', { className: 'wish-modal-tag-title' }, item.title)
    ),
    infoPanel
  );
}

/**
 * Opens the unified product detail modal (read-only for viewers, view+edit for owners).
 */
export function openWishModal(item, { editable = false, renderEditForm, onSaveEdit, onDelete } = {}) {
  let currentItem = item;
  const initialHasPhotos = getItemImages(item).length > 0;

  openSheet({
    variant: initialHasPhotos ? 'wide' : 'modal',
    hideHeader: true,
    buildBody: ({ close, onCleanup, setVariant }) => {
      const container = el('div', {});
      let modeCleanups = [];

      const clearModeCleanups = () => {
        while (modeCleanups.length > 0) {
          try {
            modeCleanups.pop()();
          } catch {
            // ignore cleanup failure
          }
        }
      };

      const registerModeCleanup = (fn) => {
        if (typeof fn === 'function') modeCleanups.push(fn);
      };

      onCleanup(clearModeCleanups);

      const renderViewMode = () => {
        clearModeCleanups();
        clear(container);
        const hasPhotos = getItemImages(currentItem).length > 0;
        setVariant(hasPhotos ? 'wide' : 'modal');
        container.appendChild(
          buildModalViewNode({
            item: currentItem,
            editable,
            close,
            registerCleanup: registerModeCleanup,
            onEnterEdit: renderEditMode,
            onDelete
          })
        );
      };

      const renderEditMode = () => {
        if (typeof renderEditForm !== 'function') return;
        clearModeCleanups();
        clear(container);
        setVariant('modal');

        const header = el(
          'div',
          { className: 'wish-modal-edit-head' },
          el(
            'div',
            { className: 'wish-modal-edit-title-group' },
            el(
              'button',
              {
                type: 'button',
                className: 'icon-btn',
                ariaLabel: 'Назад',
                onClick: renderViewMode
              },
              svgIcon('chevronLeft', 18)
            ),
            el('h2', { className: 'sheet-title' }, 'Редактировать')
          ),
          el(
            'button',
            {
              type: 'button',
              className: 'icon-btn',
              ariaLabel: 'Закрыть',
              onClick: close
            },
            svgIcon('close', 18)
          )
        );

        const bodyWrap = el(
          'div',
          { className: 'wish-modal-edit-body' },
          renderEditForm({
            initial: currentItem,
            submitLabel: 'Сохранить',
            onCleanup: registerModeCleanup,
            onSubmit: async (payload) => {
              if (!onSaveEdit) return;
              const updated = await onSaveEdit(currentItem, payload);
              if (updated) currentItem = updated;
              renderViewMode();
            }
          })
        );

        container.append(header, bodyWrap);
      };

      renderViewMode();
      return container;
    }
  });
}
