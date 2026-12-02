const test = require('node:test');
const assert = require('node:assert/strict');

class FakeNode {
  constructor(tag) {
    this.tag = tag;
    this.className = '';
    this.children = [];
    this.attrs = {};
  }

  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }

  addEventListener() {}

  appendChild(child) {
    this.children.push(child);
    return child;
  }

  get text() {
    return this.children
      .map((child) => (typeof child === 'string' ? child : child.text ?? child.textContent ?? ''))
      .join('');
  }
}

function installDomGlobals(t) {
  const prevNode = globalThis.Node;
  const prevDocument = globalThis.document;
  globalThis.Node = FakeNode;
  globalThis.document = {
    createElement: (tag) => new FakeNode(tag),
    createElementNS: (_ns, tag) => new FakeNode(tag),
    createTextNode: (value) => String(value)
  };
  t.after(() => {
    if (prevNode === undefined) delete globalThis.Node;
    else globalThis.Node = prevNode;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  });
}

test('detectStoreMeta returns noname for unreserved domains and preserves reserved stores', async () => {
  const { detectStoreMeta, safeHostname } = await import('../public/js/dom.js');

  const known = detectStoreMeta(safeHostname('https://kaspi.kz/shop/p/item-123'), 'Gift');
  assert.equal(known.known, true);
  assert.equal(known.label, 'Kaspi');

  const unknown = detectStoreMeta(safeHostname('https://m.unknown-shop.example/product/9'), 'Gift');
  assert.equal(unknown.known, false);
  assert.equal(unknown.tone, 'neutral');
  assert.equal(unknown.label, 'noname');

  const noLink = detectStoreMeta(safeHostname(''), 'Подарок');
  assert.equal(noLink.known, false);
  assert.equal(noLink.shortHost, null);
  assert.equal(noLink.label, 'Идея подарка');
});

test('buildStorePill and buildStoreCta render noname instead of exposing raw unreserved hosts', async (t) => {
  installDomGlobals(t);
  const { detectStoreMeta, safeHostname } = await import('../public/js/dom.js');
  const { buildStorePill, buildStoreCta } = await import('../public/js/components/wish-modal.js');

  const obscureUrl = 'https://obscure-service.xyz/item/42?ref=1';
  const obscureMeta = detectStoreMeta(safeHostname(obscureUrl), 'Gift');
  assert.equal(buildStorePill(obscureUrl, obscureMeta).text, 'noname');
  assert.equal(buildStorePill(obscureUrl, obscureMeta, 'Желание').text, 'noname');
  assert.equal(buildStoreCta(obscureUrl, obscureMeta, { stopCardClick: true }).text, 'Открыть · noname');
  assert.equal(buildStoreCta(obscureUrl, obscureMeta, { stopCardClick: false }).text, 'Открыть · noname');

  const reservedUrl = 'https://www.ozon.ru/product/123';
  const reservedMeta = detectStoreMeta(safeHostname(reservedUrl), 'Gift');
  assert.equal(buildStorePill(reservedUrl, reservedMeta).text, 'Ozon');
  assert.equal(buildStoreCta(reservedUrl, reservedMeta).text, 'Открыть на Ozon');

  const emptyMeta = detectStoreMeta(null, 'Идея');
  assert.equal(buildStorePill('', emptyMeta), null);
  assert.equal(buildStorePill('', emptyMeta, 'Желание').text, 'Желание');
  assert.equal(buildStoreCta('', emptyMeta), null);
});
