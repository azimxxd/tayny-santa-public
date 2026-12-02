import { api, compressImageIfNeeded, decodeToCanvas, isImageFileCandidate, uploadBlob } from '../api.js';
import {
  avatarBadge,
  clear,
  confirmDialog,
  el,
  openSheet,
  safeImageSrc,
  showToast,
  svgIcon
} from '../dom.js';

const PREVIEW_CSS_SIZE = 280;
const EXPORT_SIZE = 512;
const MAX_ZOOM = 12;

function getRotatedBounds(source, rotation) {
  const rawW = source.width || source.naturalWidth || 1;
  const rawH = source.height || source.naturalHeight || 1;
  const swap = rotation === 90 || rotation === 270;
  return {
    width: swap ? rawH : rawW,
    height: swap ? rawW : rawH,
    rawW,
    rawH
  };
}

function clampCropState(source, { zoom, offsetX, offsetY, rotation }) {
  const safeZoom = Math.min(MAX_ZOOM, Math.max(1, Number(zoom) || 1));
  const safeRot = rotation === 90 || rotation === 180 || rotation === 270 ? rotation : 0;
  if (!source) {
    return { zoom: safeZoom, offsetX: 0, offsetY: 0, rotation: safeRot };
  }
  const { width, height } = getRotatedBounds(source, safeRot);
  const baseScale = Math.max(1 / width, 1 / height);
  const normW = width * baseScale * safeZoom;
  const normH = height * baseScale * safeZoom;
  const maxX = Math.max(0, (normW - 1) / 2);
  const maxY = Math.max(0, (normH - 1) / 2);
  return {
    zoom: safeZoom,
    offsetX: Math.min(maxX, Math.max(-maxX, Number(offsetX) || 0)),
    offsetY: Math.min(maxY, Math.max(-maxY, Number(offsetY) || 0)),
    rotation: safeRot
  };
}

function renderAvatarFrame(canvas, source, cropState) {
  const ctx = canvas.getContext('2d');
  const size = canvas.width;
  ctx.clearRect(0, 0, size, size);
  if (!source) return;

  const clamped = clampCropState(source, cropState);
  const { width, height, rawW, rawH } = getRotatedBounds(source, clamped.rotation);
  const baseScale = Math.max(size / width, size / height);
  const scale = baseScale * clamped.zoom;
  const rad = (clamped.rotation * Math.PI) / 180;

  ctx.save();
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(size / 2 + clamped.offsetX * size, size / 2 + clamped.offsetY * size);
  ctx.rotate(rad);
  ctx.drawImage(source, (-rawW * scale) / 2, (-rawH * scale) / 2, rawW * scale, rawH * scale);
  ctx.restore();
}

async function loadImageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Не удалось загрузить изображение.'));
    img.src = url;
  });
}

async function canvasToAvatarBlob(canvas) {
  const webp = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9));
  if (webp && webp.type === 'image/webp' && webp.size > 0 && webp.size <= 1.2 * 1024 * 1024) {
    return { blob: webp, mimeType: 'image/webp' };
  }
  const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!jpeg) {
    throw new Error('Не удалось подготовить аватар к сохранению.');
  }
  return { blob: jpeg, mimeType: 'image/jpeg' };
}

function getTwoPointerMetrics(pointers) {
  const pts = Array.from(pointers.values());
  const dx = pts[1].x - pts[0].x;
  const dy = pts[1].y - pts[0].y;
  return {
    distance: Math.hypot(dx, dy) || 1,
    midX: (pts[0].x + pts[1].x) / 2,
    midY: (pts[0].y + pts[1].y) / 2
  };
}

export function openAvatarEditorSheet({
  name,
  existing = null,
  adminApiBase = '',
  uploadUrl = '',
  saveUrl = '',
  deleteUrl = '',
  saveBodyBuilder = null,
  onSaved
}) {
  const resolvedUploadUrl = uploadUrl || (adminApiBase ? `${adminApiBase}/avatar-media` : '');
  const resolvedSaveUrl = saveUrl || (adminApiBase ? `${adminApiBase}/avatars` : '');
  const resolvedDeleteUrl =
    deleteUrl || (adminApiBase ? `${adminApiBase}/avatars?name=${encodeURIComponent(name)}` : '');
  const hasSavedAvatar = Boolean(existing && safeImageSrc(existing.url));
  const initialSourceUrl = existing ? safeImageSrc(existing.sourceUrl || existing.url) : '';
  const restoreSavedCrop = Boolean(existing && safeImageSrc(existing.sourceUrl));

  let closed = false;
  let saving = false;
  let sourceDrawable = null;
  let pendingFile = null;

  let cropState = restoreSavedCrop
    ? {
        zoom: existing.zoom || 1,
        offsetX: existing.offsetX || 0,
        offsetY: existing.offsetY || 0,
        rotation: existing.rotation || 0
      }
    : { zoom: 1, offsetX: 0, offsetY: 0, rotation: 0 };

  openSheet({
    title: `Аватар · ${name}`,
    variant: 'default',
    buildBody: ({ close, onCleanup }) => {
      onCleanup(() => {
        closed = true;
      });

      const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      const previewCanvas = el('canvas', {
        className: 'avatar-crop-canvas',
        width: Math.round(PREVIEW_CSS_SIZE * dpr),
        height: Math.round(PREVIEW_CSS_SIZE * dpr)
      });

      const fileInput = el('input', {
        type: 'file',
        accept: 'image/*',
        className: 'file-input-hidden'
      });

      const stageWrap = el(
        'div',
        { className: 'avatar-crop-stage' },
        previewCanvas,
        el('div', { className: 'avatar-crop-mask', ariaHidden: 'true' })
      );

      const zoomReadout = el('span', { className: 'pill nums avatar-zoom-pill' }, '1.00×');
      const zoomSlider = el('input', {
        type: 'range',
        className: 'avatar-zoom-slider',
        min: '1',
        max: String(MAX_ZOOM),
        step: '0.02',
        value: String(cropState.zoom),
        ariaLabel: 'Масштаб'
      });

      const zoomOutBtn = el(
        'button',
        {
          type: 'button',
          className: 'icon-btn avatar-zoom-step',
          ariaLabel: 'Уменьшить',
          onClick: () => applyCropPatch({ zoom: cropState.zoom / 1.25 })
        },
        svgIcon('minus', 15)
      );

      const zoomInBtn = el(
        'button',
        {
          type: 'button',
          className: 'icon-btn avatar-zoom-step',
          ariaLabel: 'Увеличить',
          onClick: () => applyCropPatch({ zoom: cropState.zoom * 1.25 })
        },
        svgIcon('plus', 15)
      );

      const rotateBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft btn-sm',
          onClick: () => applyCropPatch({ rotation: (cropState.rotation + 90) % 360 })
        },
        svgIcon('refresh', 14),
        'Повернуть'
      );

      const centerBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft btn-sm',
          onClick: () => applyCropPatch({ zoom: 1, offsetX: 0, offsetY: 0 })
        },
        'По центру'
      );

      const pickPhotoBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft btn-sm',
          onClick: () => fileInput.click()
        },
        svgIcon('image', 14),
        'Другое фото'
      );

      const emptyBox = el(
        'button',
        {
          type: 'button',
          className: 'avatar-crop-empty',
          onClick: () => fileInput.click()
        },
        avatarBadge({ name, size: 'lg' }),
        el('div', { className: 'avatar-crop-empty-title' }, 'Выбрать фото'),
        el('div', { className: 'avatar-crop-empty-sub' }, 'Нажми, перетащи сюда или вставь из буфера')
      );

      const loadingBox = el('div', { className: 'avatar-crop-loading hidden' }, 'Загрузка фото...');

      const editorControls = el(
        'div',
        { className: 'stack-sm' },
        el(
          'div',
          { className: 'avatar-zoom-row' },
          zoomOutBtn,
          zoomSlider,
          zoomInBtn,
          zoomReadout
        ),
        el('div', { className: 'avatar-crop-tools' }, rotateBtn, centerBtn, pickPhotoBtn),
        el(
          'p',
          { className: 'avatar-crop-hint' },
          'Двигай фото пальцем или мышкой; масштаб — ползунком, щипком или колесом.'
        )
      );

      const saveBtn = el(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          disabled: true,
          onClick: handleSave
        },
        'Сохранить аву'
      );

      const deleteBtn = hasSavedAvatar
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-danger-ghost btn-sm',
              onClick: handleDelete
            },
            svgIcon('trash', 14),
            'Удалить аву'
          )
        : null;

      const stageArea = el('div', { className: 'avatar-crop-frame' }, emptyBox, stageWrap, loadingBox);

      function syncControlsUi() {
        const hasImage = Boolean(sourceDrawable);
        emptyBox.classList.toggle('hidden', hasImage);
        stageWrap.classList.toggle('hidden', !hasImage);
        editorControls.classList.toggle('hidden', !hasImage);
        saveBtn.disabled = saving || !hasImage;
        zoomOutBtn.disabled = saving || !hasImage || cropState.zoom <= 1.001;
        zoomInBtn.disabled = saving || !hasImage || cropState.zoom >= MAX_ZOOM - 0.001;
        zoomSlider.value = String(cropState.zoom.toFixed(2));
        zoomReadout.textContent = `${cropState.zoom.toFixed(cropState.zoom >= 10 ? 1 : 2)}×`;
      }

      function applyCropPatch(patch) {
        const next = { ...cropState, ...patch };
        if (
          patch.zoom !== undefined &&
          patch.offsetX === undefined &&
          patch.offsetY === undefined &&
          cropState.zoom > 0
        ) {
          const safeNextZoom = Math.min(MAX_ZOOM, Math.max(1, Number(patch.zoom) || 1));
          const scaleRatio = safeNextZoom / cropState.zoom;
          next.offsetX = cropState.offsetX * scaleRatio;
          next.offsetY = cropState.offsetY * scaleRatio;
        }
        cropState = clampCropState(sourceDrawable, next);
        renderAvatarFrame(previewCanvas, sourceDrawable, cropState);
        syncControlsUi();
      }

      async function handleFileSelect(file) {
        if (!file || closed || saving) return;
        if (!isImageFileCandidate(file)) {
          showToast('Выберите изображение (JPG, PNG, WebP или GIF).', true);
          return;
        }
        loadingBox.classList.remove('hidden');
        try {
          const decoded = await decodeToCanvas(file, 2048);
          if (closed) return;
          pendingFile = file;
          sourceDrawable = decoded;
          cropState = clampCropState(sourceDrawable, { zoom: 1, offsetX: 0, offsetY: 0, rotation: 0 });
          renderAvatarFrame(previewCanvas, sourceDrawable, cropState);
          syncControlsUi();
        } catch (err) {
          if (!closed) {
            showToast(err.message || 'Не удалось открыть фото.', true);
          }
        } finally {
          if (!closed) loadingBox.classList.add('hidden');
        }
      }

      fileInput.addEventListener('change', () => {
        const chosen = fileInput.files && fileInput.files[0];
        fileInput.value = '';
        if (chosen) void handleFileSelect(chosen);
      });

      zoomSlider.addEventListener('input', () => {
        applyCropPatch({ zoom: Number(zoomSlider.value) });
      });

      // Drag, pinch-zoom, and wheel controls
      const pointers = new Map();
      let prevSingle = null;
      let prevPinch = null;

      previewCanvas.addEventListener('pointerdown', (e) => {
        if (!sourceDrawable || saving) return;
        e.preventDefault();
        if (typeof previewCanvas.setPointerCapture === 'function') {
          previewCanvas.setPointerCapture(e.pointerId);
        }
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        stageWrap.classList.add('is-dragging');
        if (pointers.size === 1) {
          prevSingle = { x: e.clientX, y: e.clientY };
          prevPinch = null;
        } else if (pointers.size === 2) {
          prevSingle = null;
          prevPinch = getTwoPointerMetrics(pointers);
        }
      });

      previewCanvas.addEventListener('pointermove', (e) => {
        if (!pointers.has(e.pointerId) || !sourceDrawable || saving) return;
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const stageRect = previewCanvas.getBoundingClientRect();
        const stageCss = stageRect.width || PREVIEW_CSS_SIZE;

        if (pointers.size === 2 && prevPinch) {
          const next = getTwoPointerMetrics(pointers);
          const ratio = next.distance / prevPinch.distance;
          const nextZoom = Math.min(MAX_ZOOM, Math.max(1, cropState.zoom * ratio));
          const actualRatio = cropState.zoom > 0 ? nextZoom / cropState.zoom : 1;
          const dx = (next.midX - prevPinch.midX) / stageCss;
          const dy = (next.midY - prevPinch.midY) / stageCss;
          prevPinch = next;
          applyCropPatch({
            zoom: nextZoom,
            offsetX: cropState.offsetX * actualRatio + dx,
            offsetY: cropState.offsetY * actualRatio + dy
          });
          return;
        }

        if (pointers.size === 1 && prevSingle) {
          const dx = (e.clientX - prevSingle.x) / stageCss;
          const dy = (e.clientY - prevSingle.y) / stageCss;
          prevSingle = { x: e.clientX, y: e.clientY };
          applyCropPatch({
            offsetX: cropState.offsetX + dx,
            offsetY: cropState.offsetY + dy
          });
        }
      });

      function endPointer(e) {
        pointers.delete(e.pointerId);
        if (pointers.size === 1) {
          const remaining = Array.from(pointers.values())[0];
          prevSingle = { x: remaining.x, y: remaining.y };
          prevPinch = null;
        } else if (pointers.size === 0) {
          prevSingle = null;
          prevPinch = null;
          stageWrap.classList.remove('is-dragging');
        }
      }

      previewCanvas.addEventListener('pointerup', endPointer);
      previewCanvas.addEventListener('pointercancel', endPointer);

      previewCanvas.addEventListener(
        'wheel',
        (e) => {
          if (!sourceDrawable || saving) return;
          e.preventDefault();
          const factor = e.deltaY < 0 ? 1.08 : 0.92;
          applyCropPatch({ zoom: cropState.zoom * factor });
        },
        { passive: false }
      );

      // Drag & drop + clipboard paste support
      stageArea.addEventListener('dragover', (e) => {
        e.preventDefault();
        stageArea.classList.add('upload-trigger--drag');
      });
      stageArea.addEventListener('dragleave', () => {
        stageArea.classList.remove('upload-trigger--drag');
      });
      stageArea.addEventListener('drop', (e) => {
        e.preventDefault();
        stageArea.classList.remove('upload-trigger--drag');
        const dropped = e.dataTransfer?.files?.[0];
        if (dropped) void handleFileSelect(dropped);
      });

      function onPaste(e) {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of items) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const pasted = item.getAsFile();
            if (pasted) {
              e.preventDefault();
              void handleFileSelect(pasted);
              return;
            }
          }
        }
      }
      document.addEventListener('paste', onPaste);
      onCleanup(() => document.removeEventListener('paste', onPaste));

      async function handleSave() {
        if (!sourceDrawable || saving) return;
        saving = true;
        saveBtn.disabled = true;
        saveBtn.textContent = 'Сохранение...';
        try {
          const exportCanvas = document.createElement('canvas');
          exportCanvas.width = EXPORT_SIZE;
          exportCanvas.height = EXPORT_SIZE;
          renderAvatarFrame(exportCanvas, sourceDrawable, cropState);
          const { blob: cropBlob, mimeType: cropMime } = await canvasToAvatarBlob(exportCanvas);

          let finalSourceUrl = existing?.sourceUrl || existing?.url || '';
          if (pendingFile) {
            const compressed = await compressImageIfNeeded(pendingFile);
            const srcUploaded = await uploadBlob(
              resolvedUploadUrl,
              compressed.blob,
              compressed.mimeType
            );
            finalSourceUrl = srcUploaded.url;
          }

          const cropUploaded = await uploadBlob(resolvedUploadUrl, cropBlob, cropMime);
          const payload = {
            url: cropUploaded.url,
            sourceUrl: finalSourceUrl,
            zoom: cropState.zoom,
            offsetX: cropState.offsetX,
            offsetY: cropState.offsetY,
            rotation: cropState.rotation
          };
          const saveBody =
            typeof saveBodyBuilder === 'function' ? saveBodyBuilder(payload) : { name, ...payload };
          await api.put(resolvedSaveUrl, saveBody);

          showToast(`Аватар для «${name}» сохранён`);
          close();
          if (typeof onSaved === 'function') await onSaved();
        } catch (err) {
          showToast(err.message || 'Не удалось сохранить аватар.', true);
          saving = false;
          saveBtn.textContent = 'Сохранить аву';
          syncControlsUi();
        }
      }

      async function handleDelete() {
        if (saving) return;
        const ok = await confirmDialog({
          title: `Удалить аватар для «${name}»?`,
          body: 'Вместо фото снова будут показываться инициалы.',
          confirmLabel: 'Удалить',
          danger: true
        });
        if (!ok || closed) return;
        saving = true;
        saveBtn.disabled = true;
        try {
          await api.del(resolvedDeleteUrl);
          showToast('Аватар удалён');
          close();
          if (typeof onSaved === 'function') await onSaved();
        } catch (err) {
          showToast(err.message || 'Не удалось удалить аватар.', true);
          saving = false;
          syncControlsUi();
        }
      }

      syncControlsUi();

      if (initialSourceUrl) {
        loadingBox.classList.remove('hidden');
        loadImageFromUrl(initialSourceUrl)
          .then((img) => {
            if (closed || pendingFile) return;
            sourceDrawable = img;
            cropState = clampCropState(sourceDrawable, cropState);
            renderAvatarFrame(previewCanvas, sourceDrawable, cropState);
            syncControlsUi();
          })
          .catch(() => {
            if (!closed) {
              showToast('Не удалось загрузить текущий аватар.', true);
            }
          })
          .finally(() => {
            if (!closed) loadingBox.classList.add('hidden');
          });
      }

      return el(
        'div',
        { className: 'stack-md avatar-editor-body' },
        fileInput,
        stageArea,
        editorControls,
        el(
          'div',
          { className: 'avatar-editor-footer' },
          deleteBtn || el('span', {}),
          el(
            'div',
            { className: 'avatar-editor-actions' },
            el('button', { type: 'button', className: 'btn btn-soft', onClick: close }, 'Отмена'),
            saveBtn
          )
        )
      );
    }
  });
}
