import { api, isImageFileCandidate } from '../api.js';
import {
  clear,
  detectStoreMeta,
  el,
  safeHostname,
  showToast,
  svgIcon
} from '../dom.js';
import {
  buildStoreCta,
  buildStorePill,
  getItemImages,
  openWishModal
} from './wish-modal.js';

const MAX_WISH_IMAGES = 8;

function renderCardDescription(text) {
  const clean = (text || '').trim();
  if (!clean) return null;
  return el('p', { className: 'wish-card-desc wish-card-desc--clamped' }, clean);
}

/**
 * Renders a crisp bento wishlist card that opens the detail modal on click.
 */
export function renderWishCard(item, { editable = false, onSaveEdit, onDelete } = {}) {
  const images = getItemImages(item);
  const coverUrl = images[0] || '';
  const host = safeHostname(item.url);
  const meta = detectStoreMeta(host, item.title);
  const storeCta = buildStoreCta(item.url, meta, { stopCardClick: true });
  const openModal = () =>
    openWishModal(item, {
      editable,
      renderEditForm: buildWishForm,
      onSaveEdit,
      onDelete
    });

  const cardProps = {
    className: 'wish-card',
    tabIndex: 0,
    role: 'button',
    ariaLabel: `Открыть желание: ${item.title}`,
    onClick: openModal,
    onKeydown: (e) => {
      if (e.target && e.target.closest('a, button')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openModal();
      }
    }
  };

  if (coverUrl) {
    const frame = el('div', { className: 'wish-photo-frame' });
    const img = el('img', {
      className: 'wish-photo-img',
      src: coverUrl,
      alt: item.title,
      loading: 'lazy'
    });
    img.addEventListener('error', () => {
      clear(frame);
      frame.appendChild(el('div', { className: 'wish-thumb-fallback' }, svgIcon('image', 24)));
    });
    frame.appendChild(img);

    const storePill = buildStorePill(item.url, meta);
    const photoWrap = el('div', { className: 'wish-photo-wrap' }, frame);
    if (storePill) {
      photoWrap.appendChild(el('div', { className: 'wish-photo-overlay' }, storePill));
    }
    if (images.length > 1) {
      photoWrap.appendChild(
        el('span', { className: 'wish-photo-count' }, `${images.length} фото`)
      );
    }

    const bodyParts = [el('h3', { className: 'wish-card-title' }, item.title)];
    const descNode = renderCardDescription(item.description);
    if (descNode) bodyParts.push(descNode);
    if (storeCta) bodyParts.push(el('div', { className: 'wish-card-foot' }, storeCta));

    return el('article', cardProps, photoWrap, el('div', { className: 'wish-card-body' }, ...bodyParts));
  }

  const tagTopChildren = [];
  const pill = buildStorePill(item.url, meta);
  if (pill) {
    tagTopChildren.push(pill);
  } else {
    tagTopChildren.push(el('span', { className: 'muted' }, svgIcon('gift', 18)));
  }

  const tagHero = el(
    'div',
    { className: `wish-tag-hero wish-tone--${meta.tone}` },
    el('div', { className: 'wish-tag-watermark' }, svgIcon(meta.known ? 'bag' : 'gift', 62)),
    el('div', { className: 'wish-tag-top' }, ...tagTopChildren),
    el('h3', { className: 'wish-tag-title' }, item.title)
  );

  const descNode = renderCardDescription(item.description);
  const bodyChildren = [];
  if (descNode) bodyChildren.push(descNode);
  if (storeCta) bodyChildren.push(el('div', { className: 'wish-card-foot' }, storeCta));
  if (bodyChildren.length === 0) {
    bodyChildren.push(el('p', { className: 'wish-tag-empty-hint' }, 'Без описания и ссылки'));
  }

  return el('article', cardProps, tagHero, el('div', { className: 'wish-card-body' }, ...bodyChildren));
}

export function renderWishGrid(items, { onQuickAdd, ...opts } = {}) {
  const totalSlots = items.length + (onQuickAdd ? 1 : 0);
  const grid = el(
    'div',
    {
      className: totalSlots === 1 ? 'wish-grid wish-grid--single' : 'wish-grid'
    },
    items.map((item) => renderWishCard(item, opts))
  );

  if (onQuickAdd) {
    grid.appendChild(
      el(
        'button',
        {
          type: 'button',
          className: 'wish-add-slot',
          onClick: onQuickAdd
        },
        el('span', { className: 'wish-add-slot-icon' }, svgIcon('plus', 20)),
        el('span', {}, 'Добавить ещё желание')
      )
    );
  }

  return grid;
}

function collectPastedImages(clipboardData) {
  const candidates = [];
  if (clipboardData?.files?.length) {
    candidates.push(...Array.from(clipboardData.files));
  }
  if (clipboardData?.items?.length) {
    for (const entry of clipboardData.items) {
      if (entry.kind === 'file') {
        const file = entry.getAsFile();
        if (file) candidates.push(file);
      }
    }
  }
  const unique = [];
  const seen = new Set();
  for (const file of candidates) {
    if (!isImageFileCandidate(file)) continue;
    const key = `${file.name}:${file.size}:${file.type}:${file.lastModified}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(file);
  }
  return unique;
}

function buildPhotoUploadControl(initialImages, { onCleanup, onBusyChange }) {
  let images = [...initialImages];
  const fileInput = el('input', {
    type: 'file',
    accept: 'image/*',
    multiple: true,
    className: 'file-input-hidden'
  });
  const triggerBtn = el(
    'button',
    {
      type: 'button',
      className: 'upload-trigger',
      onClick: () => fileInput.click()
    },
    svgIcon('plus', 17),
    el('span', {}, 'Добавить фото')
  );
  const gallery = el('div', { className: 'upload-gallery hidden' });

  function setCover(idx) {
    if (idx <= 0 || idx >= images.length) return;
    const chosen = images[idx];
    images = [chosen, ...images.filter((_, i) => i !== idx)];
    renderGallery();
  }

  function renderGallery() {
    clear(gallery);
    if (images.length === 0) {
      gallery.classList.add('hidden');
      triggerBtn.classList.remove('hidden');
      triggerBtn.lastChild.textContent = 'Добавить фото';
      return;
    }

    gallery.classList.remove('hidden');
    triggerBtn.classList.toggle('hidden', images.length >= MAX_WISH_IMAGES);
    triggerBtn.lastChild.textContent = 'Добавить ещё фото';

    images.forEach((src, idx) => {
      const isCover = idx === 0;
      const thumbImg = el('img', {
        className: 'upload-thumb-img',
        src,
        alt: `Фото ${idx + 1}`
      });
      const removeBtn = el(
        'button',
        {
          type: 'button',
          className: 'upload-thumb-remove',
          ariaLabel: `Убрать фото ${idx + 1}`,
          onClick: (e) => {
            e.stopPropagation();
            images = images.filter((_, i) => i !== idx);
            renderGallery();
          }
        },
        svgIcon('close', 13)
      );
      const badge = el(
        'span',
        {
          className: isCover
            ? 'upload-thumb-badge upload-thumb-badge--cover'
            : 'upload-thumb-badge'
        },
        isCover ? 'Обложка' : 'На обложку'
      );

      const card = el(
        'div',
        {
          className: isCover ? 'upload-thumb-card upload-thumb-card--cover' : 'upload-thumb-card',
          role: isCover ? undefined : 'button',
          tabIndex: isCover ? undefined : 0,
          ariaLabel: isCover ? 'Обложка карточки' : `Сделать фото ${idx + 1} обложкой`,
          onClick: () => {
            if (!isCover) setCover(idx);
          },
          onKeydown: (e) => {
            if (!isCover && (e.key === 'Enter' || e.key === ' ')) {
              e.preventDefault();
              setCover(idx);
            }
          }
        },
        thumbImg,
        removeBtn,
        badge
      );
      gallery.appendChild(card);
    });
  }

  async function handleFiles(fileList) {
    const files = Array.from(fileList || []).filter((f) => isImageFileCandidate(f));
    if (files.length === 0) return;

    const remaining = MAX_WISH_IMAGES - images.length;
    if (remaining <= 0) {
      showToast(`Максимум ${MAX_WISH_IMAGES} фото в одном желании.`, true);
      return;
    }

    const batch = files.slice(0, remaining);
    if (files.length > remaining) {
      showToast(`Добавится ${remaining} фото (лимит ${MAX_WISH_IMAGES}).`);
    }

    onBusyChange?.(true);
    triggerBtn.disabled = true;
    triggerBtn.classList.remove('hidden');

    let lastError = '';
    try {
      for (let i = 0; i < batch.length; i += 1) {
        triggerBtn.lastChild.textContent =
          batch.length > 1 ? `Загрузка ${i + 1} из ${batch.length}…` : 'Загружаем…';
        try {
          const res = await api.uploadImage(batch[i]);
          if (res?.url && !images.includes(res.url)) {
            images = [...images, res.url];
            renderGallery();
            if (i < batch.length - 1 && images.length < MAX_WISH_IMAGES) {
              triggerBtn.classList.remove('hidden');
            }
          }
        } catch (err) {
          lastError = err.message;
        }
      }
      if (lastError) showToast(lastError, true);
    } finally {
      triggerBtn.disabled = false;
      fileInput.value = '';
      onBusyChange?.(false);
      renderGallery();
    }
  }

  fileInput.onchange = () => handleFiles(fileInput.files);

  triggerBtn.addEventListener('dragover', (e) => {
    e.preventDefault();
    triggerBtn.classList.add('upload-trigger--drag');
  });
  triggerBtn.addEventListener('dragleave', () => {
    triggerBtn.classList.remove('upload-trigger--drag');
  });
  triggerBtn.addEventListener('drop', (e) => {
    e.preventDefault();
    triggerBtn.classList.remove('upload-trigger--drag');
    if (e.dataTransfer?.files?.length) {
      handleFiles(e.dataTransfer.files);
    }
  });

  const onPaste = (e) => {
    const pastedFiles = collectPastedImages(e.clipboardData);
    if (pastedFiles.length > 0) {
      e.preventDefault();
      handleFiles(pastedFiles);
    }
  };

  window.addEventListener('paste', onPaste);
  if (typeof onCleanup === 'function') {
    onCleanup(() => window.removeEventListener('paste', onPaste));
  }

  renderGallery();

  return {
    node: el('div', { className: 'upload-box' }, gallery, fileInput, triggerBtn),
    getImages: () => images
  };
}

/**
 * Shared add/edit form supporting multi-photo upload, paste, and cover selection.
 */
export function buildWishForm({ initial = null, submitLabel, onSubmit, onCancel, onCleanup }) {
  let uploading = false;

  const titleInput = el('input', {
    className: 'input',
    name: 'title',
    maxLength: 140,
    placeholder: 'Например, беспроводные наушники или эспандер',
    value: initial ? initial.title : '',
    required: true
  });

  const urlInput = el('input', {
    className: 'input',
    name: 'url',
    type: 'text',
    inputMode: 'url',
    maxLength: 500,
    placeholder: 'kaspi.kz/..., ozon.ru/..., wildberries.ru/...',
    value: initial ? initial.url : ''
  });

  const descInput = el('textarea', {
    className: 'textarea',
    name: 'description',
    maxLength: 800,
    rows: 4,
    placeholder: 'Цвет, размер, комплектация, модель...',
    value: initial ? initial.description : ''
  });

  const submitBtn = el(
    'button',
    { className: 'btn btn-primary btn-full', type: 'submit' },
    submitLabel
  );

  const photoControl = buildPhotoUploadControl(getItemImages(initial), {
    onCleanup,
    onBusyChange: (busy) => {
      uploading = busy;
      submitBtn.disabled = busy;
    }
  });

  const form = el(
    'form',
    {
      className: 'form-stack',
      onSubmit: async (e) => {
        e.preventDefault();
        if (uploading) return;
        const images = photoControl.getImages();
        submitBtn.disabled = true;
        try {
          await onSubmit({
            title: titleInput.value.trim(),
            url: urlInput.value.trim(),
            imageUrl: images[0] || '',
            images,
            description: descInput.value.trim()
          });
        } finally {
          submitBtn.disabled = false;
        }
      }
    },
    el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Название *'), titleInput),
    el('div', { className: 'field' }, el('span', { className: 'field-label' }, 'Фотографии'), photoControl.node),
    el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Ссылка на товар'), urlInput),
    el('label', { className: 'field' }, el('span', { className: 'field-label' }, 'Описание и детали'), descInput),
    onCancel
      ? el(
          'div',
          { className: 'dialog-actions mt-1' },
          el('button', { className: 'btn btn-secondary', type: 'button', onClick: onCancel }, 'Отмена'),
          submitBtn
        )
      : el('div', { className: 'mt-1' }, submitBtn)
  );

  return form;
}
