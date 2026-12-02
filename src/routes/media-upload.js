const express = require('express');
const { detectImageMimeType } = require('../validation');

const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

/**
 * Shared raw image upload handler for participant wishlist items and admin character avatars.
 * Validates magic bytes and max size before persisting to storage.
 */
function createImageUploadHandlers({ store, config, getParticipantId }) {
  const rawParser = express.raw({ type: ALLOWED_IMAGE_MIMES, limit: '3mb' });

  async function handleUpload(req, res) {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ error: 'Выберите файл изображения (JPG, PNG, WebP или GIF).' });
    }
    if (req.body.length > config.maxImageBytes) {
      return res.status(413).json({ error: 'Фото слишком большое (максимум 3 МБ).' });
    }

    const mimeType = detectImageMimeType(req.body);
    if (!mimeType) {
      return res.status(400).json({
        error: 'Неподдерживаемый формат файла. Загрузите обычное фото (JPG, PNG, WebP или GIF).'
      });
    }

    const participantId = typeof getParticipantId === 'function' ? getParticipantId(req) : null;
    const saved = await store.saveMedia({
      participantId: participantId || null,
      mimeType,
      buffer: req.body
    });
    return res.status(201).json({
      id: saved.id,
      url: `/api/media/${saved.id}`
    });
  }

  return [rawParser, handleUpload];
}

module.exports = { createImageUploadHandlers };
