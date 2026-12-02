const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { createStore } = require('../src/db');
const { hashSecret } = require('../src/crypto');

async function withTempStore(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'santa-store-'));
  const dbPath = path.join(dir, 'test.db');
  const store = await createStore({ sqlitePath: dbPath });
  try {
    await fn(store);
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('creates participants, stores wishlist items + media previews, and executes draw', async () => {
  await withTempStore(async (store) => {
    const anya = await store.createParticipant({
      name: 'Аня',
      nameNorm: 'аня',
      accessCodeHash: hashSecret('AAAAAA')
    });
    const bob = await store.createParticipant({
      name: 'Боб',
      nameNorm: 'боб',
      accessCodeHash: hashSecret('BBBBBB')
    });
    const kate = await store.createParticipant({
      name: 'Катя',
      nameNorm: 'катя',
      accessCodeHash: hashSecret('CCCCCC')
    });

    const media = await store.saveMedia({
      participantId: bob.id,
      mimeType: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
    });
    const loadedMedia = await store.getMedia(media.id);
    assert.equal(loadedMedia.mimeType, 'image/png');

    const item = await store.addWishlistItem({
      participantId: bob.id,
      title: 'Термос',
      description: 'чёрный, 500 мл',
      url: 'https://ozon.ru/item/1',
      imageUrl: `/api/media/${media.id}`
    });
    assert.equal(item.title, 'Термос');

    const publicList = await store.listParticipantsPublic();
    const bobPub = publicList.find((p) => p.id === bob.id);
    assert.equal(bobPub.wishCount, 1);
    assert.deepEqual(bobPub.previewImages, [`/api/media/${media.id}`]);

    await store.saveDrawResults(
      [
        { giverId: anya.id, receiverId: bob.id },
        { giverId: bob.id, receiverId: kate.id },
        { giverId: kate.id, receiverId: anya.id }
      ],
      '2026-12-01T10:00:00.000Z'
    );

    const anyaFull = await store.getParticipantById(anya.id);
    assert.equal(anyaFull.recipientId, bob.id);

    const adminList = await store.listParticipantsAdmin();
    assert.ok(adminList.every((p) => typeof p.recipientId === 'string'));

    await store.setRecipient(anya.id, null);
    assert.equal((await store.getParticipantById(anya.id)).recipientId, null);

    await store.resetDraw();
    const settings = await store.getSettings();
    assert.equal(settings.drawnAt, null);
  });
});
