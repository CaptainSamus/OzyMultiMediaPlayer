// Instagram Reels Phone-to-Ozy inbox model, URL parser, and ntfy message parser.
// Pure JS, no DOM or Node-only APIs — covered by lib/reels.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Reels = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_RELAY = 'https://ntfy.sh';

  function hashStr(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function cleanRelayUrl(raw) {
    const s = String(raw || '').trim().replace(/\/+$/, '');
    if (/^https?:\/\/[^/\s]+/i.test(s)) return s;
    return DEFAULT_RELAY;
  }

  function sanitizeTopic(raw) {
    const s = String(raw || '').trim().replace(/[^A-Za-z0-9_-]/g, '');
    return s.length >= 12 ? s.slice(0, 64) : '';
  }

  function makeTopic(randomHex) {
    const hex = String(randomHex || '').replace(/[^a-f0-9]/gi, '').toLowerCase();
    if (hex.length >= 16) return `ozy-reels-${hex.slice(0, 24)}`;
    let fallback = '';
    for (let i = 0; i < 24; i++) fallback += Math.floor(Math.random() * 16).toString(16);
    return `ozy-reels-${fallback}`;
  }

  function endpointUrl(topic, relayUrl = DEFAULT_RELAY) {
    const t = sanitizeTopic(topic);
    if (!t) return '';
    return `${cleanRelayUrl(relayUrl)}/${t}`;
  }

  function normalizeReelUrl(raw) {
    if (!raw) return '';
    let s = String(raw).trim().replace(/^[<("'`]+|[>)"'`,.;!?]+$/g, '');
    if (!s) return '';
    if (!/^https?:\/\//i.test(s) && /^(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\//i.test(s)) {
      s = 'https://' + s;
    }
    let u;
    try { u = new URL(s); } catch { return ''; }
    const host = u.hostname.toLowerCase().replace(/^(?:www\.|m\.)/, '');
    if (host !== 'instagram.com' && host !== 'instagr.am') return '';

    const parts = u.pathname.split('/').filter(Boolean);
    if (!parts.length) return '';

    // Instagram share links must keep /share/... intact (their IDs are share tokens, not raw /reel/ shortcodes)
    if (parts[0].toLowerCase() === 'share' && parts.length >= 2) {
      return `https://www.instagram.com/${parts.join('/')}/`;
    }

    // Standard: /reel/<code>, /reels/<code>, /p/<code>, /tv/<code>, or /<user>/reel/<code>
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i].toLowerCase();
      if (seg === 'reel' || seg === 'reels' || seg === 'p' || seg === 'tv') {
        const code = parts[i + 1];
        if (code && /^[A-Za-z0-9_-]{4,64}$/.test(code)) {
          const kind = seg === 'reels' ? 'reel' : seg;
          return `https://www.instagram.com/${kind}/${code}/`;
        }
      }
    }

    return '';
  }

  function extractReelUrls(text) {
    const src = String(text || '');
    if (!src.trim()) return [];
    const rx = /(?:https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/[^\s<>"'`]+/gi;
    const out = [];
    const seen = new Set();
    let m;
    while ((m = rx.exec(src)) !== null) {
      const norm = normalizeReelUrl(m[0]);
      if (norm && !seen.has(norm)) {
        seen.add(norm);
        out.push(norm);
      }
    }
    return out;
  }

  function reelIdFromUrl(url) {
    const norm = normalizeReelUrl(url);
    if (!norm) return '';
    const m = /\/(?:reel|p|tv|share\/reel|share)\/([A-Za-z0-9_-]{4,64})\/?$/i.exec(norm);
    if (m) return `ig-${m[1]}`;
    return `ig-${hashStr(norm)}`;
  }

  function normalizeReel(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const url = normalizeReelUrl(raw.url);
    if (!url) return null;
    const id = String(raw.id || '').trim() || reelIdFromUrl(url);
    const st = String(raw.status || '').trim().toLowerCase();
    const status = ['queued', 'downloading', 'ready', 'error'].includes(st) ? st : 'queued';
    const dur = Number(raw.duration);
    const thumb = typeof raw.thumbDataUrl === 'string' && /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(raw.thumbDataUrl) && raw.thumbDataUrl.length <= 200000
      ? raw.thumbDataUrl
      : '';
    return {
      id,
      url,
      title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 180) : '',
      creator: typeof raw.creator === 'string' ? raw.creator.trim().slice(0, 80) : '',
      duration: Number.isFinite(dur) && dur > 0 ? Math.round(dur * 10) / 10 : 0,
      addedAt: typeof raw.addedAt === 'string' && raw.addedAt ? raw.addedAt : new Date().toISOString(),
      status,
      error: typeof raw.error === 'string' ? raw.error.trim().slice(0, 200) : '',
      mediaType: raw.mediaType === 'image' ? 'image' : 'video',
      filePath: typeof raw.filePath === 'string' ? raw.filePath.trim() : '',
      filePaths: Array.isArray(raw.filePaths) ? raw.filePaths.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()).slice(0, 40) : [],
      thumbDataUrl: thumb,
    };
  }

  function normalizeStore(raw, defaultTopic = '') {
    const r = raw && typeof raw === 'object' ? raw : {};
    const topic = sanitizeTopic(r.topic) || sanitizeTopic(defaultTopic) || makeTopic();
    const relayUrl = cleanRelayUrl(r.relayUrl);
    const lastMessageId = typeof r.lastMessageId === 'string' ? r.lastMessageId.trim().slice(0, 64) : '';
    const reels = [];
    const seen = new Set();
    if (Array.isArray(r.reels)) {
      for (const item of r.reels) {
        const n = normalizeReel(item);
        if (!n || seen.has(n.id)) continue;
        seen.add(n.id);
        reels.push(n);
      }
    }
    reels.sort((a, b) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
    return {
      version: 1,
      topic,
      relayUrl,
      lastMessageId,
      reels: reels.slice(0, 500),
    };
  }

  function upsertReel(storeRaw, itemRaw) {
    const store = normalizeStore(storeRaw);
    const incoming = normalizeReel(itemRaw);
    if (!incoming) return { store, reel: null, added: false };
    const idx = store.reels.findIndex((x) => x.id === incoming.id || x.url === incoming.url);
    if (idx >= 0) {
      const prev = store.reels[idx];
      const merged = normalizeReel({
        ...prev,
        ...incoming,
        title: incoming.title || prev.title,
        creator: incoming.creator || prev.creator,
        duration: incoming.duration || prev.duration,
        mediaType: incoming.mediaType || prev.mediaType,
        filePath: incoming.filePath || prev.filePath,
        filePaths: (incoming.filePaths && incoming.filePaths.length) ? incoming.filePaths : prev.filePaths,
        thumbDataUrl: incoming.thumbDataUrl || prev.thumbDataUrl,
        addedAt: prev.addedAt || incoming.addedAt,
      });
      const nextReels = store.reels.slice();
      nextReels[idx] = merged;
      return { store: { ...store, reels: nextReels }, reel: merged, added: false };
    }
    return {
      store: { ...store, reels: [incoming, ...store.reels].slice(0, 500) },
      reel: incoming,
      added: true,
    };
  }

  function removeReel(storeRaw, id) {
    const store = normalizeStore(storeRaw);
    const target = store.reels.find((x) => x.id === id) || null;
    return {
      store: { ...store, reels: store.reels.filter((x) => x.id !== id) },
      removed: target,
    };
  }

  function filterReels(reels, query) {
    const list = Array.isArray(reels) ? reels : [];
    const q = String(query || '').trim().toLowerCase();
    if (!q) return list;
    return list.filter((r) =>
      String(r.title || '').toLowerCase().includes(q)
      || String(r.creator || '').toLowerCase().includes(q)
      || String(r.url || '').toLowerCase().includes(q));
  }

  function extractReelUrlFromHtml(html) {
    const s = String(html || '');
    if (!s) return '';
    const canon = s.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']|<link[^>]+href=["']([^"']+)["'][^>]+rel=["']canonical["']/i);
    if (canon) {
      const u = normalizeReelUrl(canon[1] || canon[2]);
      if (u) return u;
    }
    const og = s.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']|<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:url["']/i);
    if (og) {
      const u = normalizeReelUrl(og[1] || og[2]);
      if (u) return u;
    }
    // Instagram SPA shell HTML often omits canonical/og:url and embeds the route in JSON with escaped slashes
    // e.g. "url":"\/reel\/DdDYECFNzyw\/?avpt=..."
    const jsonRoute = s.match(/"(?:url|canonical|permalink|routePath)"\s*:\s*"((?:\\\/|\/)(?:reel|reels|p|tv|share)(?:\\\/|\/)[^"]+)"/i);
    if (jsonRoute) {
      const pathOnly = jsonRoute[1].replace(/\\\//g, '/').replace(/\\u0025/gi, '%').replace(/\\u0026/gi, '&');
      const u = normalizeReelUrl(`https://www.instagram.com${pathOnly}`);
      if (u) return u;
    }
    const jsonFull = s.match(/"(?:url|canonical|permalink)"\s*:\s*"(https?:(?:\\\/|\/){2}(?:www\.|m\.)?(?:instagram\.com|instagr\.am)(?:\\\/|\/)(?:reel|reels|p|tv|share)(?:\\\/|\/)[^"]+)"/i);
    if (jsonFull) {
      const decoded = jsonFull[1].replace(/\\\//g, '/').replace(/\\u0025/gi, '%').replace(/\\u0026/gi, '&');
      const u = normalizeReelUrl(decoded);
      if (u) return u;
    }
    const all = extractReelUrls(s);
    return all[0] || '';
  }

  function parseNtfyLine(line) {
    const s = String(line || '').trim();
    if (!s || !s.startsWith('{')) return null;
    let obj;
    try { obj = JSON.parse(s); } catch { return null; }
    if (!obj || obj.event !== 'message') return null;
    const msgId = typeof obj.id === 'string' ? obj.id.trim() : '';
    const blob = [obj.message, obj.title, obj.click].filter(Boolean).join('\n');
    const urls = extractReelUrls(blob);
    let attachmentUrl = '';
    if (!urls.length && obj.attachment && typeof obj.attachment === 'object') {
      const au = String(obj.attachment.url || '').trim();
      const at = String(obj.attachment.type || '').toLowerCase();
      const sz = Number(obj.attachment.size) || 0;
      if (/^https?:\/\//i.test(au) && (!at || /html|text|json|plain/i.test(at)) && sz <= 2 * 1024 * 1024) {
        attachmentUrl = au;
      }
    }
    return { msgId, urls, attachmentUrl, rawMessage: String(obj.message || '').trim() };
  }

  return {
    DEFAULT_RELAY,
    cleanRelayUrl,
    sanitizeTopic,
    makeTopic,
    endpointUrl,
    normalizeReelUrl,
    extractReelUrls,
    extractReelUrlFromHtml,
    reelIdFromUrl,
    normalizeReel,
    normalizeStore,
    upsertReel,
    removeReel,
    filterReels,
    parseNtfyLine,
  };
});
