/**
 * Safe DOM builders, modal sheet, confirm dialog, lightbox, and formatters.
 */

export function clear(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
  return node;
}

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'className') {
      node.className = value;
    } else if (key.startsWith('on') && typeof value === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key in node && key !== 'list') {
      node[key] = value;
    } else {
      node.setAttribute(key, String(value));
    }
  }

  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.appendChild(
      child instanceof Node ? child : document.createTextNode(String(child))
    );
  }
  return node;
}

const SVG_PATHS = {
  gift: ['M3 8h18v4H3z', 'M12 8v13', 'M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7', 'M12 8a3 3 0 1 1 3-3', 'M12 8a3 3 0 1 0-3-3'],
  bookmark: ['M6 4h12a1 1 0 0 1 1 1v16l-7-4-7 4V5a1 1 0 0 1 1-1z'],
  users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', 'M9 7a4 4 0 1 0 0 .01', 'M22 21v-2a4 4 0 0 0-3-3.87', 'M16 3.13a4 4 0 0 1 0 7.75'],
  sliders: ['M4 21v-7', 'M4 10V3', 'M12 21v-9', 'M12 8V3', 'M20 21v-5', 'M20 12V3', 'M1 14h6', 'M9 8h6', 'M17 16h6'],
  logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'M16 17l5-5-5-5', 'M21 12H9'],
  edit: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'],
  trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6'],
  chevronRight: ['M9 18l6-6-6-6'],
  chevronLeft: ['M15 18l-6-6 6-6'],
  key: ['M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4'],
  copy: ['M8 8h11v12H8z', 'M5 16H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h11a1 1 0 0 1 1 1v1'],
  eye: ['M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'],
  eyeOff: ['M17.94 17.94A10.1 10.1 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94', 'M9.9 4.24A9.1 9.1 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19', 'M2 2l20 20'],
  external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
  refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
  plus: ['M12 5v14', 'M5 12h14'],
  minus: ['M5 12h14'],
  image: ['M3 5h18v14H3z', 'M3 15l5-5 4 4 3-3 6 6'],
  bag: ['M6 8h12l1 12H5L6 8z', 'M9 8V6a3 3 0 0 1 6 0v2'],
  zoom: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'M21 21l-4.35-4.35', 'M11 8v6', 'M8 11h6'],
  arrowLeft: ['M19 12H5', 'M12 19l-7-7 7-7'],
  close: ['M18 6L6 18', 'M6 6l12 12'],
  send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'],
  bell: ['M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9', 'M13.73 21a2 2 0 0 1-3.46 0'],
  check: ['M20 6L9 17l-5-5'],
  lock: [
    'M7 11V7a5 5 0 0 1 10 0v4',
    'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z'
  ],
  unlock: [
    'M7 11V7a5 5 0 0 1 9.9-1',
    'M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z'
  ],
  chat: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  reply: ['M9 17 4 12l5-5', 'M4 12h11a4 4 0 0 1 4 4v2']
};

export function svgIcon(name, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  for (const d of SVG_PATHS[name] || []) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

export function brandLogoSvg(size = 30) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  function addNode(tag, attrs) {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    svg.appendChild(node);
  }

  // Deep-crimson under-fold shadow behind drooping tail
  addNode('path', {
    d: 'M18.5 11.8 C21.8 11.4 24.4 13.5 25.4 16.5 L21.4 17.5 C20.7 15.6 19.8 14.5 18.5 14 Z',
    fill: '#b91c1c'
  });

  // Main crimson Santa cap hood
  addNode('path', {
    d: 'M6 21 C6.6 11.2 12.4 5.5 19.2 6 C24.1 6.4 26.6 10.6 25.5 16.6 L21.5 16 C21.4 12.8 20.1 11.4 18.4 11.6 C19.5 14 20.1 17.2 20.1 21 Z',
    fill: '#dc2626',
    stroke: '#18181b',
    'stroke-width': '1.8',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round'
  });

  // Inner fold crease
  addNode('path', {
    d: 'M18.4 11.6 C17.1 11.8 16 12.4 15.1 13.3',
    stroke: '#18181b',
    'stroke-width': '1.7',
    'stroke-linecap': 'round'
  });

  // Cuffed white brim
  addNode('rect', {
    x: '4.5',
    y: '20.5',
    width: '17',
    height: '5.5',
    rx: '2.75',
    fill: '#ffffff',
    stroke: '#18181b',
    'stroke-width': '1.8'
  });

  // Pom-pom
  addNode('circle', {
    cx: '25.2',
    cy: '17.6',
    r: '3.2',
    fill: '#ffffff',
    stroke: '#18181b',
    'stroke-width': '1.8'
  });

  return svg;
}

export function showToast(message, isError = false) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const toast = el('div', { className: isError ? 'toast toast-error' : 'toast' }, message);
  region.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

let activeSheetCleanup = null;

export function closeSheet() {
  if (typeof activeSheetCleanup === 'function') {
    activeSheetCleanup();
  }
}

export function openSheet({ title = '', variant = 'default', hideHeader = false, buildBody }) {
  closeSheet();

  const backdrop = document.getElementById('sheet-backdrop');
  const panel = document.getElementById('sheet-panel');
  if (!backdrop || !panel) return { close: () => {} };

  const cleanups = [];
  function onCleanup(fn) {
    if (typeof fn === 'function') cleanups.push(fn);
  }

  function applyVariant(nextVariant = 'default') {
    panel.classList.remove('sheet-panel--modal', 'sheet-panel--wide');
    if (nextVariant === 'modal') panel.classList.add('sheet-panel--modal');
    if (nextVariant === 'wide') panel.classList.add('sheet-panel--wide');
  }

  function close() {
    while (cleanups.length > 0) {
      try {
        cleanups.pop()();
      } catch {
        // ignore cleanup error
      }
    }
    panel.classList.remove('sheet-panel--modal', 'sheet-panel--wide');
    backdrop.classList.add('hidden');
    clear(panel);
    document.removeEventListener('keydown', onKey);
    backdrop.onclick = null;
    if (activeSheetCleanup === close) {
      activeSheetCleanup = null;
    }
  }

  function onKey(e) {
    if (e.key !== 'Escape') return;
    const lightbox = document.getElementById('lightbox-backdrop');
    if (lightbox && !lightbox.classList.contains('hidden')) return;
    close();
  }

  activeSheetCleanup = close;
  clear(panel);
  applyVariant(variant);

  panel.appendChild(el('div', { className: 'sheet-handle' }));

  if (!hideHeader) {
    const header = el(
      'div',
      { className: 'sheet-header' },
      el('h2', { className: 'sheet-title' }, title),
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
    panel.appendChild(header);
  }

  panel.appendChild(buildBody({ close, onCleanup, setVariant: applyVariant, panel }));

  document.addEventListener('keydown', onKey);
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };
  backdrop.classList.remove('hidden');

  return { close };
}

export function confirmDialog({ title, body, confirmLabel = 'Подтвердить', danger = false }) {
  return new Promise((resolve) => {
    const backdrop = document.getElementById('dialog-backdrop');
    const panel = document.getElementById('dialog-panel');
    clear(panel);

    function close(result) {
      backdrop.classList.add('hidden');
      clear(panel);
      document.removeEventListener('keydown', onKey);
      backdrop.onclick = null;
      resolve(result);
    }

    function onKey(e) {
      if (e.key === 'Escape') close(false);
    }

    document.addEventListener('keydown', onKey);
    backdrop.onclick = (e) => {
      if (e.target === backdrop) close(false);
    };

    panel.appendChild(
      el(
        'div',
        {},
        el('h3', { className: 'section-title' }, title),
        body ? el('p', { className: 'dialog-body' }, body) : null,
        el(
          'div',
          { className: 'dialog-actions' },
          el('button', { type: 'button', className: 'btn btn-soft btn-sm', onClick: () => close(false) }, 'Отмена'),
          el(
            'button',
            {
              type: 'button',
              className: danger ? 'btn btn-danger btn-sm' : 'btn btn-primary btn-sm',
              onClick: () => close(true)
            },
            confirmLabel
          )
        )
      )
    );

    backdrop.classList.remove('hidden');
  });
}

export function openLightbox(sourceOrList, alt = '', startIndex = 0, options = {}) {
  const backdrop = document.getElementById('lightbox-backdrop');
  const img = document.getElementById('lightbox-img');
  const closeBtn = document.getElementById('lightbox-close');
  const sources = (Array.isArray(sourceOrList) ? sourceOrList : [sourceOrList])
    .map((entry) => safeImageSrc(entry))
    .filter(Boolean);
  if (!backdrop || !img || sources.length === 0) return;

  const isAvatarMode = Boolean(options && options.avatar);
  backdrop.querySelectorAll('.lightbox-extra').forEach((node) => node.remove());
  img.classList.toggle('lightbox-img--avatar', isAvatarMode);

  let index = Math.max(0, Math.min(startIndex, sources.length - 1));
  const counter = el('span', {
    className: 'lightbox-counter lightbox-extra',
    textContent: `${index + 1} / ${sources.length}`
  });

  const syncSlide = () => {
    img.src = sources[index];
    counter.textContent = `${index + 1} / ${sources.length}`;
  };

  const stepSlide = (delta) => {
    index = (index + delta + sources.length) % sources.length;
    syncSlide();
  };

  img.src = sources[index];
  img.alt = alt;

  if (sources.length > 1) {
    backdrop.append(
      el(
        'button',
        {
          type: 'button',
          className: 'lightbox-nav lightbox-nav--prev lightbox-extra',
          ariaLabel: 'Предыдущее фото',
          onClick: () => stepSlide(-1)
        },
        svgIcon('chevronLeft', 20)
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'lightbox-nav lightbox-nav--next lightbox-extra',
          ariaLabel: 'Следующее фото',
          onClick: () => stepSlide(1)
        },
        svgIcon('chevronRight', 20)
      ),
      counter
    );
  }

  backdrop.classList.remove('hidden');

  function close() {
    backdrop.classList.add('hidden');
    img.classList.remove('lightbox-img--avatar');
    img.src = '';
    backdrop.querySelectorAll('.lightbox-extra').forEach((node) => node.remove());
    document.removeEventListener('keydown', onKey);
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      close();
    } else if (sources.length > 1 && e.key === 'ArrowLeft') {
      e.preventDefault();
      stepSlide(-1);
    } else if (sources.length > 1 && e.key === 'ArrowRight') {
      e.preventDefault();
      stepSlide(1);
    }
  }

  closeBtn.onclick = close;
  backdrop.onclick = (e) => {
    if (e.target === backdrop) close();
  };
  document.addEventListener('keydown', onKey);
}

export function safeHostname(url) {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

export function safeImageSrc(url) {
  if (!url || typeof url !== 'string') return '';
  if (/^\/api\/media\/[0-9a-f-]{36}$/i.test(url)) return url;
  if (/^https?:\/\//i.test(url)) return url;
  return '';
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function hashSeed(text) {
  let h = 0;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function avatarToneClass(name) {
  return `avatar--${hashSeed(name) % 6}`;
}

export function normalizeNameKey(name) {
  return String(name ?? '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/ё/g, 'е');
}

export function avatarBadge({
  name,
  avatarUrl = '',
  size = 'md',
  extraClass = '',
  zoomable = false
}) {
  const sizeClass =
    size === 'sm' ? 'avatar-circle-sm' : size === 'lg' ? 'avatar-circle-lg' : '';
  const safeUrl = safeImageSrc(avatarUrl);
  if (safeUrl) {
    const imgEl = el('img', {
      className: 'avatar-img',
      src: safeUrl,
      alt: '',
      loading: 'lazy'
    });
    if (zoomable) {
      return el(
        'button',
        {
          type: 'button',
          className: [
            'avatar-circle',
            sizeClass,
            'avatar-circle--has-photo',
            'avatar-circle--clickable',
            extraClass
          ]
            .filter(Boolean)
            .join(' '),
          ariaLabel: `Увеличить аватар ${name || ''}`.trim(),
          onClick: (e) => {
            e.stopPropagation();
            openLightbox(safeUrl, '', 0, { avatar: true });
          }
        },
        imgEl
      );
    }
    return el(
      'div',
      {
        className: ['avatar-circle', sizeClass, 'avatar-circle--has-photo', extraClass]
          .filter(Boolean)
          .join(' ')
      },
      imgEl
    );
  }
  return el(
    'div',
    {
      className: ['avatar-circle', sizeClass, avatarToneClass(name), extraClass]
        .filter(Boolean)
        .join(' ')
    },
    initials(name)
  );
}

const STORE_PATTERNS = [
  { match: /(yangkeduo|pinduoduo)\./i, label: 'Pinduoduo', tone: 'coral' },
  { match: /kaspi\./i, label: 'Kaspi', tone: 'coral' },
  { match: /ozon\./i, label: 'Ozon', tone: 'blue' },
  { match: /(wildberries|wb)\./i, label: 'Wildberries', tone: 'violet' },
  { match: /temu\./i, label: 'Temu', tone: 'amber' },
  { match: /(taobao|tmall)\.|(^|\.)tb\.cn$/i, label: 'Taobao', tone: 'coral' },
  { match: /(^|\.)1688\./i, label: '1688', tone: 'amber' },
  { match: /teez\./i, label: 'Teez', tone: 'green' },
  { match: /aliexpress\./i, label: 'AliExpress', tone: 'coral' },
  { match: /(poizon|dewu)\./i, label: 'Poizon', tone: 'neutral' },
  { match: /shein\./i, label: 'Shein', tone: 'neutral' },
  { match: /market\.yandex\./i, label: 'Яндекс Маркет', tone: 'amber' },
  { match: /(megamarket|sbermegamarket)\./i, label: 'Мегамаркет', tone: 'green' },
  { match: /avito\./i, label: 'Avito', tone: 'blue' },
  { match: /olx\./i, label: 'OLX', tone: 'green' },
  { match: /flip\./i, label: 'Flip', tone: 'blue' },
  { match: /forte\./i, label: 'ForteMarket', tone: 'violet' },
  { match: /jmart\./i, label: 'Jusan Магазин', tone: 'amber' },
  { match: /halykmarket\./i, label: 'Halyk Market', tone: 'green' },
  { match: /satu\./i, label: 'Satu', tone: 'violet' },
  { match: /goldapple\./i, label: 'Золотое Яблоко', tone: 'green' },
  { match: /letu\./i, label: 'ЛЭТУАЛЬ', tone: 'blue' },
  { match: /rivegauche\./i, label: 'Рив Гош', tone: 'neutral' },
  { match: /monamie\./i, label: 'Mon Amie', tone: 'violet' },
  { match: /beautymania\./i, label: 'BeautyMania', tone: 'coral' },
  { match: /lamoda\./i, label: 'Lamoda', tone: 'neutral' },
  { match: /zara\./i, label: 'Zara', tone: 'neutral' },
  { match: /(^|\.)hm\./i, label: 'H&M', tone: 'coral' },
  { match: /bershka\./i, label: 'Bershka', tone: 'neutral' },
  { match: /pullandbear\./i, label: 'Pull&Bear', tone: 'neutral' },
  { match: /stradivarius\./i, label: 'Stradivarius', tone: 'neutral' },
  { match: /massimodutti\./i, label: 'Massimo Dutti', tone: 'neutral' },
  { match: /uniqlo\./i, label: 'Uniqlo', tone: 'coral' },
  { match: /mango\./i, label: 'Mango', tone: 'neutral' },
  { match: /asos\./i, label: 'ASOS', tone: 'neutral' },
  { match: /farfetch\./i, label: 'Farfetch', tone: 'neutral' },
  { match: /nike\./i, label: 'Nike', tone: 'neutral' },
  { match: /adidas\./i, label: 'Adidas', tone: 'neutral' },
  { match: /newbalance\./i, label: 'New Balance', tone: 'coral' },
  { match: /puma\./i, label: 'Puma', tone: 'neutral' },
  { match: /stockx\./i, label: 'StockX', tone: 'green' },
  { match: /sportmaster\./i, label: 'Спортмастер', tone: 'blue' },
  { match: /intertop\./i, label: 'Intertop', tone: 'green' },
  { match: /technodom\./i, label: 'Technodom', tone: 'coral' },
  { match: /sulpak\./i, label: 'Sulpak', tone: 'coral' },
  { match: /mechta\./i, label: 'Mechta', tone: 'violet' },
  { match: /(^|\.)shop\.kz$/i, label: 'Белый Ветер', tone: 'blue' },
  { match: /dns-shop\./i, label: 'DNS', tone: 'amber' },
  { match: /mvideo\./i, label: 'М.Видео', tone: 'coral' },
  { match: /eldorado\./i, label: 'Эльдорадо', tone: 'coral' },
  { match: /citilink\./i, label: 'Ситилинк', tone: 'amber' },
  { match: /(meloman|marwin)\./i, label: 'Meloman', tone: 'violet' },
  { match: /chitai-gorod\./i, label: 'Читай-город', tone: 'blue' },
  { match: /litres\./i, label: 'Литрес', tone: 'amber' },
  { match: /apple\./i, label: 'Apple', tone: 'neutral' },
  { match: /samsung\./i, label: 'Samsung', tone: 'blue' },
  { match: /(steampowered|steamcommunity)\./i, label: 'Steam', tone: 'blue' },
  { match: /playstation\./i, label: 'PlayStation', tone: 'blue' },
  { match: /amazon\./i, label: 'Amazon', tone: 'amber' },
  { match: /ebay\./i, label: 'eBay', tone: 'blue' },
  { match: /etsy\./i, label: 'Etsy', tone: 'coral' },
  { match: /ikea\./i, label: 'IKEA', tone: 'blue' }
];

export function detectStoreMeta(host, fallbackTitle = '') {
  if (host) {
    const shortHost = host.replace(/^(mobile|m|world|item|detail|share|global)\./i, '');
    for (const entry of STORE_PATTERNS) {
      if (entry.match.test(host)) {
        return { label: entry.label, shortHost, tone: entry.tone, known: true };
      }
    }
    return { label: 'noname', shortHost, tone: 'neutral', known: false };
  }
  const tones = ['blue', 'violet', 'coral', 'amber', 'green', 'neutral'];
  return {
    label: 'Идея подарка',
    shortHost: null,
    tone: tones[hashSeed(fallbackTitle) % tones.length],
    known: false
  };
}

export function pluralRu(count, one, few, many) {
  const n = Math.abs(Number(count) || 0) % 100;
  const n1 = n % 10;
  if (n > 10 && n < 20) return `${count} ${many}`;
  if (n1 > 1 && n1 < 5) return `${count} ${few}`;
  if (n1 === 1) return `${count} ${one}`;
  return `${count} ${many}`;
}

export function pluralWishes(count) {
  return pluralRu(count, 'желание', 'желания', 'желаний');
}

export function formatUpdatedTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const diffMin = Math.floor((Date.now() - date.getTime()) / 60000);
  if (diffMin < 1) return 'обновлено только что';
  if (diffMin < 60) return `обновлено ${diffMin} мин назад`;
  return `обновлено ${date.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  })}`;
}

export function formatChatTime(isoString) {
  if (!isoString) return '';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }
  return date.toLocaleString('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const ta = el('textarea', { value: text, className: 'file-input-hidden' });
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}
