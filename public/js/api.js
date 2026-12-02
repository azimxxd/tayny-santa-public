/**
 * JSON and binary image upload API client.
 */

async function request(method, path, body) {
  const options = {
    method,
    credentials: 'same-origin',
    headers: {}
  };

  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('Нет связи с сервером. Проверьте интернет.');
  }

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const message = data && data.error ? data.error : `Ошибка сервера (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }

  return data;
}

const DIRECT_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const IMAGE_NAME_RE = /\.(jpe?g|png|webp|gif|avif|bmp|heic|heif|jfif|tiff?)$/i;

export function isImageFileCandidate(file) {
  if (!file) return false;
  if (file.type && file.type.startsWith('image/')) return true;
  return Boolean(file.name && IMAGE_NAME_RE.test(file.name));
}

async function decodeToCanvas(file, maxDim = 1280) {
  let width = 0;
  let height = 0;
  let drawSource = null;
  let release = () => {};

  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      drawSource = bitmap;
      release = () => bitmap.close();
    } catch {
      drawSource = null;
    }
  }

  if (!drawSource) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const elImg = new Image();
        elImg.onload = () => resolve(elImg);
        elImg.onerror = reject;
        elImg.src = url;
      });
      width = img.naturalWidth;
      height = img.naturalHeight;
      drawSource = img;
    } finally {
      release = () => URL.revokeObjectURL(url);
    }
  }

  try {
    const scale = Math.min(1, maxDim / Math.max(width || 1, height || 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(drawSource, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally {
    release();
  }
}

export async function compressImageIfNeeded(file) {
  if (!isImageFileCandidate(file)) {
    throw new Error('Выберите изображение или скриншот.');
  }

  const direct = DIRECT_MIME_TYPES.has(file.type);
  if (file.type === 'image/gif' && file.size <= 3 * 1024 * 1024) {
    return { blob: file, mimeType: file.type };
  }
  if (direct && file.size <= 750 * 1024) {
    return { blob: file, mimeType: file.type };
  }

  try {
    const canvas = await decodeToCanvas(file, 1280);
    const preferPng = file.type === 'image/png';
    if (preferPng) {
      const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (pngBlob && pngBlob.size <= 1.8 * 1024 * 1024 && (pngBlob.size < file.size || !direct)) {
        return { blob: pngBlob, mimeType: 'image/png' };
      }
    }
    const jpegBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (jpegBlob && (!direct || jpegBlob.size < file.size || file.size > 2.5 * 1024 * 1024)) {
      return { blob: jpegBlob, mimeType: 'image/jpeg' };
    }
  } catch {
    if (!direct) {
      throw new Error('Не удалось прочитать формат этого фото. Сохраните его как JPG или PNG.');
    }
  }

  return { blob: file, mimeType: file.type || 'image/jpeg' };
}

export async function uploadBlob(path, blob, mimeType) {
  if (!blob || blob.size > 3 * 1024 * 1024) {
    throw new Error('Фото слишком большое (максимум 3 МБ).');
  }

  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': mimeType || blob.type || 'image/jpeg' },
    body: blob
  });

  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data && data.error ? data.error : 'Не удалось загрузить фото.');
  }
  return data;
}

async function uploadImageTo(path, file) {
  const { blob, mimeType } = await compressImageIfNeeded(file);
  return uploadBlob(path, blob, mimeType);
}

export { decodeToCanvas };

export const api = {
  get: (path) => request('GET', path),
  post: (path, body) => request('POST', path, body),
  put: (path, body) => request('PUT', path, body),
  patch: (path, body) => request('PATCH', path, body),
  del: (path) => request('DELETE', path),
  uploadImage: (file) => uploadImageTo('/api/media', file),
  uploadImageTo
};
