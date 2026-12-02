const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validateParticipantName,
  validateAccessCode,
  validateAdminPasscode,
  validateAdminSlug,
  validateTelegramUsername,
  validateTelegramStyle,
  validateWishlistItem,
  sanitizeHttpUrl,
  sanitizeImageUrl,
  detectImageMimeType
} = require('../src/validation');

test('validates participant names', () => {
  assert.equal(validateParticipantName('  Алина   Ким  ').value, 'Алина Ким');
  assert.equal(validateParticipantName('А').ok, false);
});

test('validates access codes', () => {
  assert.equal(validateAccessCode(' xk4m9p ').value, 'XK4M9P');
  assert.equal(validateAccessCode('bad!').ok, false);
});

test('enforces strong admin passcodes and rejects weak ones', () => {
  assert.equal(validateAdminPasscode('1234').ok, false);
  assert.equal(validateAdminPasscode('santa2026').ok, false);
  assert.equal(validateAdminPasscode('NoSymbol123').ok, false);
  assert.equal(validateAdminPasscode('NoDigit!Aa').ok, false);
  assert.equal(validateAdminPasscode('With Space1!').ok, false);
  assert.equal(validateAdminPasscode('onlylowercase!1').ok, false);

  const valid = validateAdminPasscode('Santa#Group2026!');
  assert.equal(valid.ok, true);
  assert.equal(valid.value, 'Santa#Group2026!');
});

test('rejects predictable admin slugs and accepts high-entropy slugs', () => {
  assert.equal(validateAdminSlug('admin').ok, false);
  assert.equal(validateAdminSlug('admin-panel-2026').ok, false);
  assert.equal(validateAdminSlug('administrator99').ok, false);
  assert.equal(validateAdminSlug('short_slug').ok, false);
  assert.equal(validateAdminSlug('bad/slash/slug1234').ok, false);

  const valid = validateAdminSlug('adm_9xK2mP8qR4vT');
  assert.equal(valid.ok, true);
  assert.equal(valid.value, 'adm_9xK2mP8qR4vT');
});

test('validates Telegram usernames and notification style variations', () => {
  assert.equal(validateTelegramUsername('@Santa_User').value, 'santa_user');
  assert.equal(validateTelegramUsername('santa_user').value, 'santa_user');
  assert.equal(validateTelegramUsername('  Santa_User  ').value, 'santa_user');
  assert.equal(validateTelegramUsername('https://t.me/Maria_Test?start=abc').value, 'maria_test');
  assert.equal(validateTelegramUsername('telegram.me/Olga07').value, 'olga07');
  assert.equal(validateTelegramUsername('').ok, false);
  assert.equal(validateTelegramUsername('+77011234567').ok, false);
  assert.equal(validateTelegramUsername('abc').ok, false);
  assert.equal(validateTelegramUsername('bad space').ok, false);

  assert.equal(validateTelegramStyle('CLASSIC').value, 'classic');
  assert.equal(validateTelegramStyle('intrigue').value, 'intrigue');
  assert.equal(validateTelegramStyle('short').value, 'short');
  assert.equal(validateTelegramStyle('festive').value, 'festive');
  assert.equal(validateTelegramStyle('unknown').ok, false);
});

test('sanitizes product and image URLs while blocking javascript/data schemes', () => {
  assert.equal(sanitizeHttpUrl('').value, '');
  assert.equal(sanitizeHttpUrl('ozon.ru/product/123').value, 'https://ozon.ru/product/123');
  assert.equal(sanitizeHttpUrl('javascript:alert(1)').ok, false);
  assert.equal(sanitizeImageUrl('/api/media/550e8400-e29b-41d4-a716-446655440000').ok, true);
  assert.equal(sanitizeImageUrl('data:text/html,<script>').ok, false);
});

test('validates wishlist item with title, imageUrl, url, and description', () => {
  const res = validateWishlistItem({
    title: 'Наушники Sony',
    url: 'wildberries.ru/catalog/123',
    imageUrl: '/api/media/550e8400-e29b-41d4-a716-446655440000',
    description: 'Чёрного цвета, можно похожие'
  });
  assert.equal(res.ok, true);
  assert.equal(res.value.url, 'https://wildberries.ru/catalog/123');
  assert.equal(res.value.description, 'Чёрного цвета, можно похожие');
});

test('detects image magic bytes and rejects non-image payloads', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]);
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8');

  assert.equal(detectImageMimeType(png), 'image/png');
  assert.equal(detectImageMimeType(jpg), 'image/jpeg');
  assert.equal(detectImageMimeType(svg), null);
});

test('validates multiple deduplicated wishlist images and enforces limit of 8', () => {
  const multi = validateWishlistItem({
    title: 'Кроссовки New Balance',
    imageUrl: 'https://cdn.example.com/1.jpg',
    images: [
      'https://cdn.example.com/1.jpg',
      'cdn.example.com/2.jpg',
      '/api/media/550e8400-e29b-41d4-a716-446655440000'
    ]
  });
  assert.equal(multi.ok, true);
  assert.deepEqual(multi.value.images, [
    'https://cdn.example.com/1.jpg',
    'https://cdn.example.com/2.jpg',
    '/api/media/550e8400-e29b-41d4-a716-446655440000'
  ]);
  assert.equal(multi.value.imageUrl, 'https://cdn.example.com/1.jpg');

  const badScheme = validateWishlistItem({
    title: 'Плохое фото',
    images: ['javascript:alert(1)']
  });
  assert.equal(badScheme.ok, false);

  const tooMany = validateWishlistItem({
    title: 'Много фото',
    images: Array.from({ length: 9 }, (_, i) => `https://cdn.example.com/${i}.jpg`)
  });
  assert.equal(tooMany.ok, false);
});
