// Rocket Money recurring subscriptions model, month projection, sync merge, and payload/DOM
// extraction for Ozy's calendar frames. Pure JS, no DOM or Node-only APIs — covered by
// lib/rocketmoney.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RocketMoney = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const CADENCES = ['monthly', 'weekly', 'biweekly', 'quarterly', 'yearly', 'once'];

  const BADGE_PALETTE = [
    '#e5534b', '#e0823d', '#c69026', '#57ab5a', '#2da44e',
    '#39c5cf', '#539bf5', '#6e76ff', '#986ee2', '#e275ad',
  ];

  // Built-in payment card visual styles so calendar badges & popovers distinguish cards at a glance.
  const PAYMENT_CARDS = [
    {
      id: 'discover',
      label: 'Discover',
      shortLabel: 'Discover',
      accent: '#f97316',
      bg: '#ffffff',
      text: '#c2410c',
      ringInner: '#ffffff',
      ringOuter: '#f97316',
    },
    {
      id: 'debit',
      label: 'Debit card',
      shortLabel: 'Debit',
      accent: '#6d28d9',
      bg: '#3b0764',
      text: '#e9d5ff',
      ringInner: '#2e1065',
      ringOuter: '#7c3aed',
    },
  ];

  const PAYMENT_CARD_BY_ID = new Map(PAYMENT_CARDS.map((c) => [c.id, c]));

  function normalizePaymentCard(raw, allowNone = false) {
    const s = String(raw || '').trim().toLowerCase();
    if (!s) return '';
    if (allowNone && s === 'none') return 'none';
    if (PAYMENT_CARD_BY_ID.has(s)) return s;
    if (s.includes('discover')) return 'discover';
    if (s.includes('debit') || s.includes('checking')) return 'debit';
    return '';
  }

  function cardMeta(raw) {
    const id = normalizePaymentCard(raw, false);
    return id ? PAYMENT_CARD_BY_ID.get(id) : null;
  }

  function inferPaymentCard(accountName = '', accountType = '', fallbackText = '') {
    const clean = (s) => String(s || '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    const acc = clean(accountName);
    const typ = clean(accountType);
    const fb = clean(fallbackText);
    const combinedAcc = `${acc} ${typ}`.trim();
    if (/\bdiscover\b/i.test(combinedAcc)) return 'discover';
    if (/\b(debit|checking|depository|bank|cash management|money market|savings|ach|direct debit|dda)\b/i.test(combinedAcc)) return 'debit';
    if (/\bdiscover\b/i.test(fb)) return 'discover';
    if (/\bdebit\b/i.test(fb)) return 'debit';
    return '';
  }

  const MONTH_LOOKUP = {
    jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
    apr: 4, april: 4, may: 5, jun: 6, june: 6,
    jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
    oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
  };

  function pad2(n) {
    return String(Math.trunc(Number(n) || 0)).padStart(2, '0');
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function formatIsoDate(year, month, day) {
    const y = Math.trunc(Number(year));
    const m = Math.trunc(Number(month));
    const d = Math.trunc(Number(day));
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return '';
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
  }

  function addUtcDays(refDate, deltaDays) {
    const base = refDate instanceof Date && Number.isFinite(refDate.getTime()) ? refDate : new Date();
    const ms = Date.UTC(base.getFullYear(), base.getMonth(), base.getDate()) + deltaDays * 86400000;
    const d = new Date(ms);
    return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
  }

  function parseIsoDate(raw, refDate = new Date()) {
    if (!raw) return null;
    if (raw instanceof Date && Number.isFinite(raw.getTime())) {
      return { year: raw.getUTCFullYear(), month: raw.getUTCMonth() + 1, day: raw.getUTCDate() };
    }
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      if (raw < 1e8) return null; // avoid mistaking small integers/amounts for 1970 timestamps
      const ms = raw > 1e11 ? raw : raw * 1000;
      const d = new Date(ms);
      if (Number.isFinite(d.getTime()) && d.getUTCFullYear() >= 2000 && d.getUTCFullYear() <= 2100) {
        return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
      }
      return null;
    }
    const s = String(raw).trim();
    if (!s) return null;

    // YYYY-MM-DD (optionally followed by T... or space)
    let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:$|[\sT])/.exec(s);
    if (m) {
      const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)) {
        return { year, month, day };
      }
      return null;
    }

    // MM/DD/YYYY, M/D/YY, or M/D
    m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(s);
    if (m) {
      const month = Number(m[1]), day = Number(m[2]);
      const ref = refDate instanceof Date && Number.isFinite(refDate.getTime()) ? refDate : new Date();
      let year = ref.getFullYear();
      if (m[3]) {
        const yr = Number(m[3]);
        year = yr < 100 ? 2000 + yr : yr;
      }
      if (month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)) {
        return { year, month, day };
      }
      return null;
    }

    // Optional weekday prefix like "Thu, Dec 5" or "Monday, December 5, 2026"
    const stripped = s.replace(/^(?:sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)[a-z]*,?\s+/i, '').trim();

    // "Dec 5, 2026", "December 5th", "Dec 5"
    m = /^([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?$/i.exec(stripped);
    if (m) {
      const month = MONTH_LOOKUP[m[1].toLowerCase()];
      const day = Number(m[2]);
      const ref = refDate instanceof Date && Number.isFinite(refDate.getTime()) ? refDate : new Date();
      const year = m[3] ? Number(m[3]) : ref.getFullYear();
      if (month && day >= 1 && day <= daysInMonth(year, month)) {
        return { year, month, day };
      }
    }

    // Relative labels from Rocket Money Upcoming tab: "Today", "Tomorrow", "In 3 days", "In 2 weeks"
    const low = stripped.toLowerCase();
    if (/^(?:due\s+)?today\b/.test(low)) return addUtcDays(refDate, 0);
    if (/^(?:due\s+)?tomorrow\b/.test(low)) return addUtcDays(refDate, 1);
    if (/^yesterday\b/.test(low)) return addUtcDays(refDate, -1);
    m = /^(?:due\s+)?in\s+(\d{1,3})\s+days?\b/.exec(low);
    if (m) return addUtcDays(refDate, Number(m[1]));
    m = /^(\d{1,3})\s+days?\s+ago\b/.exec(low);
    if (m) return addUtcDays(refDate, -Number(m[1]));
    m = /^(?:due\s+)?in\s+(\d{1,2})\s+weeks?\b/.exec(low);
    if (m) return addUtcDays(refDate, Number(m[1]) * 7);

    return null;
  }

  function toIsoDate(raw, refDate = new Date()) {
    const p = parseIsoDate(raw, refDate);
    return p ? formatIsoDate(p.year, p.month, p.day) : '';
  }

  function cleanMerchantName(raw) {
    return String(raw || '')
      .replace(/\s+(?:logo|icon|avatar|brandmark|emblem)$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseAmount(raw, isCents = false) {
    if (raw === null || raw === undefined || raw === '') return null;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) return null;
      const val = isCents ? Math.abs(raw) / 100 : Math.abs(raw);
      return Math.round(val * 100) / 100;
    }
    if (typeof raw === 'object') {
      if (raw.cents !== undefined && Number.isFinite(Number(raw.cents))) {
        return Math.round(Math.abs(Number(raw.cents))) / 100;
      }
      if (raw.amountInCents !== undefined && Number.isFinite(Number(raw.amountInCents))) {
        return Math.round(Math.abs(Number(raw.amountInCents))) / 100;
      }
      if (raw.amount_cents !== undefined && Number.isFinite(Number(raw.amount_cents))) {
        return Math.round(Math.abs(Number(raw.amount_cents))) / 100;
      }
      if (raw.amount !== undefined) return parseAmount(raw.amount);
      if (raw.value !== undefined) return parseAmount(raw.value);
      return null;
    }
    const cleaned = String(raw).replace(/[^0-9.\-]/g, '');
    if (!cleaned || cleaned === '-' || cleaned === '.') return null;
    const n = Number(cleaned);
    if (!Number.isFinite(n)) return null;
    const val = isCents ? Math.abs(n) / 100 : Math.abs(n);
    return Math.round(val * 100) / 100;
  }

  function formatAmount(val) {
    const n = parseAmount(val);
    if (n === null) return '';
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function parseExplicitCadence(raw, { isDays = false } = {}) {
    if (raw === null || raw === undefined || raw === '') return '';
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      const n = Math.round(Math.abs(raw));
      if (isDays) {
        if (n >= 330 && n <= 400) return 'yearly';
        if (n >= 80 && n <= 105) return 'quarterly';
        if (n >= 25 && n <= 35) return 'monthly';
        if (n >= 12 && n <= 16) return 'biweekly';
        if (n >= 6 && n <= 8) return 'weekly';
        return '';
      }
      // Bare numeric frequency (e.g. Rocket Money's Subscription.frequency) is occurrences per year:
      // 12 = monthly, 1 = yearly, 4 = quarterly, 24/26 = biweekly, 52 = weekly.
      if (n === 12) return 'monthly';
      if (n === 1) return 'yearly';
      if (n === 4) return 'quarterly';
      if (n === 24 || n === 26) return 'biweekly';
      if (n === 52) return 'weekly';
      return '';
    }
    const s = String(raw).trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (!s) return '';
    if (s === 'p1y' || s.includes('year') || s.includes('annual')) return 'yearly';
    if (s === 'p3m' || s.includes('quarter') || s.includes('every3month') || s.includes('threemonth')) return 'quarterly';
    if (s === 'p2w' || s.includes('biweek') || s.includes('every2week') || s.includes('twoweek') || s === 'fortnight' || s === 'semimonth' || s === 'twiceamonth') {
      return 'biweekly';
    }
    if (s === 'p1w' || s.includes('week')) return 'weekly';
    if (s === 'p1m' || s.includes('month')) return 'monthly';
    if (s.includes('once') || s.includes('onetime') || s === 'single') return 'once';
    return '';
  }

  function normalizeCadence(raw) {
    return parseExplicitCadence(raw) || 'monthly';
  }

  function cadenceLabel(cadence) {
    switch (normalizeCadence(cadence)) {
      case 'weekly': return 'Weekly';
      case 'biweekly': return 'Every 2 weeks';
      case 'quarterly': return 'Quarterly';
      case 'yearly': return 'Yearly';
      case 'once': return 'One-time';
      default: return 'Monthly';
    }
  }

  function hashString(str) {
    let h = 2166136261;
    const s = String(str || '');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function colorForName(name) {
    return BADGE_PALETTE[hashString(String(name || '').trim().toLowerCase()) % BADGE_PALETTE.length];
  }

  function initials(name) {
    const clean = String(name || '').trim().replace(/[^A-Za-z0-9\s&+]/g, ' ').trim();
    if (!clean) return '?';
    const words = clean.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return (words[0][0] + words[1][0]).toUpperCase();
    }
    const w = words[0];
    return (w.length >= 2 && /[A-Z]/.test(w[1]) ? w.slice(0, 2) : w[0]).toUpperCase();
  }

  function slugify(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item';
  }

  function cleanIconUrl(u) {
    if (typeof u !== 'string') return '';
    const s = u.trim();
    if (/^https?:\/\//i.test(s)) return s;
    return '';
  }

  function cleanDataUrl(u) {
    if (typeof u !== 'string') return '';
    const s = u.trim();
    if (/^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i.test(s) && s.length <= 200000) return s;
    return '';
  }

  function uniqueSortedDates(list) {
    if (!Array.isArray(list)) return [];
    const set = new Set();
    for (const d of list) {
      const iso = toIsoDate(d);
      if (iso) set.add(iso);
    }
    return [...set].sort();
  }

  function clampDay(v, fallback = 1) {
    const n = Math.trunc(Number(v));
    if (!Number.isFinite(n) || n < 1) return fallback;
    return Math.min(31, n);
  }

  function normalizeSub(raw, fallbackIdPrefix = 'manual') {
    if (!raw || typeof raw !== 'object') return null;
    const name = cleanMerchantName(raw.name);
    if (!name) return null;
    const source = raw.source === 'rocketmoney' ? 'rocketmoney' : 'manual';
    const cadence = normalizeCadence(raw.cadence);
    const occurrences = uniqueSortedDates(raw.occurrences);
    const anchorDate = toIsoDate(raw.anchorDate) || occurrences[occurrences.length - 1] || '';
    const parsedAnchor = parseIsoDate(anchorDate);
    const dayOfMonth = clampDay(raw.dayOfMonth, parsedAnchor ? parsedAnchor.day : 1);
    const amount = parseAmount(raw.amount);
    const id = String(raw.id || '').trim() || `${fallbackIdPrefix}-${slugify(name)}-${dayOfMonth}`;
    const customDay = raw.customDayOfMonth !== null && raw.customDayOfMonth !== undefined && raw.customDayOfMonth !== ''
      ? clampDay(raw.customDayOfMonth, null)
      : null;
    const customAmount = raw.customAmount !== null && raw.customAmount !== undefined && raw.customAmount !== ''
      ? parseAmount(raw.customAmount)
      : null;
    const customCadence = raw.customCadence ? normalizeCadence(raw.customCadence) : '';
    const accountName = typeof raw.accountName === 'string' ? raw.accountName.trim().slice(0, 80) : '';
    const paymentCard = normalizePaymentCard(raw.paymentCard, false) || inferPaymentCard(accountName, '', name);
    const customPaymentCard = normalizePaymentCard(raw.customPaymentCard, true);
    return {
      id,
      source,
      name,
      amount,
      cadence,
      dayOfMonth,
      anchorDate,
      occurrences,
      iconUrl: cleanIconUrl(raw.iconUrl),
      iconDataUrl: cleanDataUrl(raw.iconDataUrl),
      color: typeof raw.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.color) ? raw.color : colorForName(name),
      hidden: !!raw.hidden,
      customName: typeof raw.customName === 'string' ? raw.customName.trim() : '',
      customAmount,
      customDayOfMonth: customDay,
      customCadence,
      accountName,
      paymentCard,
      customPaymentCard,
      isTrial: !!raw.isTrial,
      endDate: toIsoDate(raw.endDate),
      note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 240) : '',
    };
  }

  function normalizeTransaction(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = cleanMerchantName(raw.name);
    const date = toIsoDate(raw.date);
    if (!name || !date) return null;
    const amount = parseAmount(raw.amount);
    const id = String(raw.id || '').trim() || `tx-${date}-${slugify(name)}-${amount === null ? 'na' : Math.round(amount * 100)}`;
    const accountName = typeof raw.accountName === 'string' ? raw.accountName.trim().slice(0, 80) : '';
    const paymentCard = normalizePaymentCard(raw.paymentCard, false) || inferPaymentCard(accountName, '', name);
    return {
      id,
      name,
      amount,
      date,
      iconUrl: cleanIconUrl(raw.iconUrl),
      iconDataUrl: cleanDataUrl(raw.iconDataUrl),
      category: typeof raw.category === 'string' ? raw.category.trim().slice(0, 60) : '',
      accountName,
      paymentCard,
    };
  }

  function mergeTransactions(existingTxs, incomingTxs, cap = 1000) {
    const byId = new Map();
    const byKey = new Map();
    const add = (raw, preferNew) => {
      const tx = normalizeTransaction(raw);
      if (!tx) return;
      const key = `${tx.date}|${slugify(tx.name)}|${tx.amount === null ? 'na' : Math.round(tx.amount * 100)}`;
      const prev = byId.get(tx.id) || byKey.get(key);
      if (!prev) {
        byId.set(tx.id, tx);
        byKey.set(key, tx);
      } else if (preferNew) {
        const merged = {
          ...prev,
          ...tx,
          iconUrl: tx.iconUrl || prev.iconUrl,
          iconDataUrl: tx.iconDataUrl || (tx.iconUrl && tx.iconUrl === prev.iconUrl ? prev.iconDataUrl : (tx.iconUrl ? '' : prev.iconDataUrl)),
          category: tx.category || prev.category,
          accountName: tx.accountName || prev.accountName,
          paymentCard: tx.paymentCard || prev.paymentCard,
        };
        byId.delete(prev.id);
        byId.set(merged.id, merged);
        byKey.set(key, merged);
      }
    };
    for (const t of (Array.isArray(existingTxs) ? existingTxs : [])) add(t, false);
    for (const t of (Array.isArray(incomingTxs) ? incomingTxs : [])) add(t, true);
    return [...byId.values()]
      .sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name))
      .slice(0, cap);
  }

  const STORE_VERSION = 3;

  function normalizeStore(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const prevVersion = Number(r.version) || 1;
    const subs = [];
    const seen = new Set();
    if (Array.isArray(r.subscriptions)) {
      for (const item of r.subscriptions) {
        const sub = normalizeSub(item);
        if (!sub || seen.has(sub.id)) continue;
        seen.add(sub.id);
        subs.push(sub);
      }
    }
    // Migrate v1 caches where Rocket Money Relay GraphQL subscriptions were saved in integer cents
    if (prevVersion < 2) {
      const rmRelay = subs.filter((s) => s.source === 'rocketmoney' && /^rm-(?:U3Vic2NyaXB0aW9u|UmVjdXJyaW5n|QmlsbDo|QmlsbA)/.test(s.id));
      const allInt = rmRelay.length > 0 && rmRelay.every((s) => s.amount === null || Number.isInteger(s.amount));
      const hasCentsLook = rmRelay.some((s) => s.amount !== null && s.amount >= 100 && (s.amount % 100) !== 0);
      if (allInt && hasCentsLook) {
        for (const s of rmRelay) {
          if (s.amount !== null && Number.isInteger(s.amount)) {
            s.amount = Math.round(s.amount) / 100;
          }
        }
      }
    }
    // Migrate v2 caches where Rocket Money numeric frequency=12 (12/yr monthly) was misread as 12 days (biweekly)
    if (prevVersion < 3) {
      for (const s of subs) {
        if (s.source !== 'rocketmoney' || s.cadence !== 'biweekly') continue;
        const inferred = inferCadenceFromDates({ primary: s.anchorDate, occurrences: s.occurrences });
        if (inferred && inferred !== 'biweekly') s.cadence = inferred;
      }
    }
    const transactions = mergeTransactions([], r.transactions, 1000);
    return {
      version: STORE_VERSION,
      lastSyncedAt: typeof r.lastSyncedAt === 'string' && r.lastSyncedAt ? r.lastSyncedAt : null,
      subscriptions: subs,
      transactions,
    };
  }

  function effectiveSub(sub) {
    if (!sub) return null;
    const name = sub.customName || sub.name;
    const amount = sub.customAmount !== null && sub.customAmount !== undefined ? sub.customAmount : sub.amount;
    const cadence = sub.customCadence || sub.cadence;
    const dayOfMonth = sub.customDayOfMonth || sub.dayOfMonth;
    const hasDateOverride = !!(sub.customDayOfMonth || sub.customCadence);
    const displayCard = sub.customPaymentCard === 'none'
      ? ''
      : (normalizePaymentCard(sub.customPaymentCard, false) || normalizePaymentCard(sub.paymentCard, false));
    const displayCardInfo = cardMeta(displayCard);
    return {
      ...sub,
      displayName: name,
      displayAmount: amount,
      displayCadence: cadence,
      displayDay: dayOfMonth,
      displayCard,
      displayCardInfo,
      hasDateOverride,
    };
  }

  // Returns an array of day numbers (1..31) on which `sub` occurs in `(year, month)`.
  function daysInMonthForSub(sub, year, month) {
    const eff = effectiveSub(sub);
    if (!eff || eff.hidden) return [];
    const maxDay = daysInMonth(year, month);
    const ymPrefix = `${String(year).padStart(4, '0')}-${pad2(month)}-`;

    const applyBounds = (days) => {
      let list = Array.isArray(days) ? days.slice() : [];
      if (eff.endDate) {
        list = list.filter((d) => formatIsoDate(year, month, d) <= eff.endDate);
        if (eff.isTrial && eff.endDate.startsWith(ymPrefix)) {
          const ep = parseIsoDate(eff.endDate);
          if (ep && ep.day >= 1 && ep.day <= maxDay && !list.includes(ep.day)) list.push(ep.day);
        }
      }
      return [...new Set(list)].sort((a, b) => a - b);
    };

    // If Rocket Money gave exact dates for this month and the user didn't override the schedule, use them.
    if (!eff.hasDateOverride && Array.isArray(eff.occurrences) && eff.occurrences.length) {
      const exact = [];
      for (const iso of eff.occurrences) {
        if (iso.startsWith(ymPrefix)) {
          const p = parseIsoDate(iso);
          if (p && p.day >= 1 && p.day <= maxDay && !exact.includes(p.day)) exact.push(p.day);
        }
      }
      if (exact.length) return applyBounds(exact);
    }

    const cadence = eff.displayCadence;
    const anchor = parseIsoDate(eff.anchorDate);

    if (cadence === 'once') {
      const out = [];
      if (anchor && anchor.year === year && anchor.month === month) {
        out.push(Math.min(eff.displayDay || anchor.day, maxDay));
      }
      return applyBounds(out);
    }

    if (cadence === 'monthly') {
      return applyBounds([Math.min(eff.displayDay || (anchor ? anchor.day : 1), maxDay)]);
    }

    if (cadence === 'yearly') {
      if (!anchor) return applyBounds([]);
      if (anchor.month !== month) return applyBounds([]);
      return applyBounds([Math.min(eff.displayDay || anchor.day, maxDay)]);
    }

    if (cadence === 'quarterly') {
      if (!anchor) return applyBounds([Math.min(eff.displayDay || 1, maxDay)]);
      const diff = (year * 12 + (month - 1)) - (anchor.year * 12 + (anchor.month - 1));
      if (((diff % 3) + 3) % 3 !== 0) return applyBounds([]);
      return applyBounds([Math.min(eff.displayDay || anchor.day, maxDay)]);
    }

    if (cadence === 'weekly' || cadence === 'biweekly') {
      const stepDays = cadence === 'weekly' ? 7 : 14;
      const baseAnchor = anchor || { year, month, day: Math.min(eff.displayDay || 1, maxDay) };
      const anchorUtc = Date.UTC(baseAnchor.year, baseAnchor.month - 1, baseAnchor.day);
      const startUtc = Date.UTC(year, month - 1, 1);
      const endUtc = Date.UTC(year, month - 1, maxDay);
      const dayMs = 86400000;
      const diffDays = Math.floor((startUtc - anchorUtc) / dayMs);
      let k = Math.ceil(diffDays / stepDays);
      let curUtc = anchorUtc + k * stepDays * dayMs;
      while (curUtc < startUtc) curUtc += stepDays * dayMs;
      const out = [];
      while (curUtc <= endUtc) {
        const d = new Date(curUtc).getUTCDate();
        out.push(d);
        curUtc += stepDays * dayMs;
      }
      return applyBounds(out);
    }

    return applyBounds([Math.min(eff.displayDay || 1, maxDay)]);
  }

  function occurrencesForMonth(subscriptions, year, month) {
    const byDay = {};
    let totalAmount = 0;
    let count = 0;
    if (!Array.isArray(subscriptions)) return { byDay, totalAmount, count };

    for (const rawSub of subscriptions) {
      const sub = rawSub && rawSub.id ? rawSub : normalizeSub(rawSub);
      if (!sub || sub.hidden) continue;
      const eff = effectiveSub(sub);
      const days = daysInMonthForSub(sub, year, month);
      for (const day of days) {
        if (!byDay[day]) byDay[day] = [];
        const dayIso = formatIsoDate(year, month, day);
        const isTrialEnd = !!(eff.isTrial && eff.endDate && eff.endDate === dayIso);
        byDay[day].push({ ...eff, isTrialEnd });
        if (eff.displayAmount !== null) totalAmount += eff.displayAmount;
        count++;
      }
    }

    for (const day of Object.keys(byDay)) {
      byDay[day].sort((a, b) => {
        const amtA = a.displayAmount ?? -1;
        const amtB = b.displayAmount ?? -1;
        if (amtA !== amtB) return amtB - amtA;
        return a.displayName.localeCompare(b.displayName);
      });
    }

    return {
      byDay,
      totalAmount: Math.round(totalAmount * 100) / 100,
      count,
    };
  }

  function mergeSync(existingRaw, incomingRaw, syncedAt = new Date().toISOString()) {
    const existing = normalizeStore(existingRaw);
    const manual = existing.subscriptions.filter((s) => s.source !== 'rocketmoney');
    const prevRm = existing.subscriptions.filter((s) => s.source === 'rocketmoney');
    const prevById = new Map(prevRm.map((s) => [s.id, s]));
    const prevByKey = new Map(prevRm.map((s) => [`${slugify(s.name)}|${s.cadence}`, s]));

    const mergedRm = [];
    const seenIds = new Set();

    for (const raw of (Array.isArray(incomingRaw) ? incomingRaw : [])) {
      const inc = normalizeSub({ ...raw, source: 'rocketmoney' }, 'rm');
      if (!inc || seenIds.has(inc.id)) continue;
      seenIds.add(inc.id);

      const prev = prevById.get(inc.id) || prevByKey.get(`${slugify(inc.name)}|${inc.cadence}`) || prevByKey.get(`${slugify(inc.name)}|monthly`);
      if (prev) {
        const incDates = uniqueSortedDates(inc.occurrences || []);
        const incMonths = new Set(incDates.map((d) => d.slice(0, 7)));
        const incMin = incDates.length >= 2 ? incDates[0] : '';
        // Preserve historical prev dates from earlier months not covered by the fresh sync,
        // while letting authoritative fresh occurrences replace stale/polluted dates in covered months/spans.
        const keptPrev = (prev.occurrences || []).filter((d) => {
          if (!incDates.length) return true;
          if (incMonths.has(d.slice(0, 7))) return false;
          if (incMin && d >= incMin) return false;
          return true;
        });
        const mergedDates = uniqueSortedDates([...keptPrev, ...incDates]).slice(-36);
        mergedRm.push({
          ...inc,
          occurrences: mergedDates,
          iconDataUrl: inc.iconDataUrl || (prev.iconUrl && prev.iconUrl === inc.iconUrl ? prev.iconDataUrl : (inc.iconUrl ? '' : prev.iconDataUrl)),
          hidden: prev.hidden,
          customName: prev.customName,
          customAmount: prev.customAmount,
          customDayOfMonth: prev.customDayOfMonth,
          customCadence: prev.customCadence,
          accountName: inc.accountName || prev.accountName || '',
          paymentCard: inc.paymentCard || prev.paymentCard || '',
          customPaymentCard: prev.customPaymentCard || '',
          isTrial: prev.isTrial,
          endDate: prev.endDate,
          note: prev.note,
        });
      } else {
        mergedRm.push(inc);
      }
    }

    return {
      version: STORE_VERSION,
      lastSyncedAt: syncedAt,
      subscriptions: [...mergedRm, ...manual],
      transactions: existing.transactions || [],
    };
  }

  // ---- Rocket Money payload & DOM extraction ----

  function firstString(obj, keys) {
    if (!obj || typeof obj !== 'object') return '';
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
    return '';
  }

  function firstPresent(obj, keys) {
    if (!obj || typeof obj !== 'object') return undefined;
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
    }
    return undefined;
  }

  function isInactiveRecord(obj) {
    if (!obj || typeof obj !== 'object') return false;
    if (obj.isCanceled === true || obj.isCancelled === true || obj.canceled === true || obj.cancelled === true || obj.is_canceled === true || obj.is_cancelled === true) return true;
    if (obj.isDeleted === true || obj.deleted === true || obj.is_deleted === true || obj.archived === true || obj.isArchived === true || obj.is_archived === true) return true;
    if (obj.isActive === false || obj.active === false || obj.is_active === false || obj.isHidden === true || obj.is_hidden === true || obj.isIgnored === true || obj.ignored === true || obj.is_ignored === true) return true;
    const st = String(obj.status || obj.state || obj.subscriptionStatus || obj.subscription_status || obj.recurringStatus || obj.recurring_status || '').trim().toUpperCase();
    if (['INACTIVE', 'CANCELED', 'CANCELLED', 'DELETED', 'ARCHIVED', 'IGNORED', 'ENDED', 'EXPIRED', 'DISABLED', 'PAUSED'].includes(st)) {
      return true;
    }
    return false;
  }

  const NAME_KEYS = [
    'displayName', 'display_name', 'merchantName', 'merchant_name', 'name', 'title',
    'billName', 'bill_name', 'subscriptionName', 'subscription_name',
    'vendorName', 'vendor_name', 'payeeName', 'payee_name', 'label', 'customName', 'custom_name',
  ];
  const PRIMARY_DATE_KEYS = [
    'nextDate', 'next_date', 'nextPaymentDate', 'next_payment_date', 'nextDueDate', 'next_due_date',
    'nextBillDate', 'next_bill_date', 'nextChargeDate', 'next_charge_date', 'nextBillingDate', 'next_billing_date',
    'nextExpectedDate', 'next_expected_date', 'expectedNextDate', 'expected_next_date',
    'predictedNextDate', 'predicted_next_date', 'nextOccurrenceDate', 'next_occurrence_date',
    'expectedPaymentDate', 'expected_payment_date', 'nextScheduledDate', 'next_scheduled_date',
    'nextDue', 'next_due', 'dueDate', 'due_date', 'expectedDate', 'expected_date',
    'billingDate', 'billing_date', 'scheduledDate', 'scheduled_date', 'predictedDate', 'predicted_date',
    'chargeDate', 'charge_date', 'paymentDate', 'payment_date', 'billDate', 'bill_date',
    'transactionDate', 'transaction_date', 'date',
  ];
  const DATE_KEYS = [
    ...PRIMARY_DATE_KEYS,
    'lastDate', 'last_date', 'lastPaymentDate', 'last_payment_date', 'lastChargeDate', 'last_charge_date',
    'lastBillDate', 'last_bill_date', 'lastTransactionDate', 'last_transaction_date', 'startDate', 'start_date',
  ];
  const DAY_KEYS = [
    'dayOfMonth', 'day_of_month', 'dueDay', 'due_day', 'billingDay', 'billing_day',
    'chargeDay', 'charge_day', 'paymentDay', 'payment_day', 'dateOfMonth', 'date_of_month',
  ];
  const CADENCE_KEYS = [
    'frequency', 'cadence', 'interval', 'recurrence', 'billingCycle', 'billing_cycle',
    'period', 'periodicity', 'periodType', 'period_type', 'billingPeriod', 'billing_period',
    'billPeriod', 'bill_period', 'recurringPeriod', 'recurring_period',
    'recurringFrequency', 'recurring_frequency', 'frequencyUnit', 'frequency_unit', 'cycle',
    'schedule', 'repeatInterval', 'repeat_interval', 'recursEvery', 'recurs_every',
    'recurrenceType', 'recurrence_type', 'frequencyType', 'frequency_type', 'billFrequency', 'bill_frequency',
    'frequencyDays', 'frequency_days', 'intervalDays', 'interval_days', 'periodDays', 'period_days',
    'daysBetween', 'days_between',
  ];
  const AMOUNT_KEYS = [
    'expectedAmount', 'expected_amount', 'nextAmount', 'next_amount', 'amount',
    'averageAmount', 'average_amount', 'avgAmount', 'avg_amount', 'lastAmount', 'last_amount',
    'price', 'cost', 'monthlyAmount', 'monthly_amount', 'estimatedAmount', 'estimated_amount', 'value',
  ];
  const AMOUNT_CENTS_KEYS = [
    'expectedAmountCents', 'expected_amount_cents', 'nextAmountCents', 'next_amount_cents',
    'amountCents', 'amount_cents', 'amountInCents', 'amount_in_cents',
    'averageAmountCents', 'average_amount_cents', 'lastAmountCents', 'last_amount_cents',
  ];
  const ICON_KEYS = [
    'logoUrl', 'logo_url', 'iconUrl', 'icon_url', 'merchantLogoUrl', 'merchant_logo_url',
    'merchantIconUrl', 'merchant_icon_url', 'imageUrl', 'image_url', 'logo', 'icon',
    'avatarUrl', 'avatar_url', 'thumbnailUrl', 'thumbnail_url', 'brandLogoUrl', 'brand_logo_url',
    'squareLogoUrl', 'square_logo_url', 'logoUri', 'logo_uri',
  ];
  const ID_KEYS = [
    'recurringId', 'recurring_id', 'subscriptionId', 'subscription_id', 'billId', 'bill_id',
    'recurringTransactionId', 'recurring_transaction_id', 'recurringItemId', 'recurring_item_id',
    'id', '_id', 'uuid',
  ];
  const RECURRING_HINT_KEYS = [
    ...CADENCE_KEYS,
    ...DAY_KEYS,
    'nextDate', 'next_date', 'nextPaymentDate', 'next_payment_date', 'nextDueDate', 'next_due_date',
    'nextBillDate', 'next_bill_date', 'nextChargeDate', 'next_charge_date', 'nextBillingDate', 'next_billing_date',
    'dueDate', 'due_date', 'expectedDate', 'expected_date',
    'recurringId', 'recurring_id', 'subscriptionId', 'subscription_id', 'billId', 'bill_id',
    'recurringTransactionId', 'recurring_transaction_id',
    'isRecurring', 'is_recurring', 'isSubscription', 'is_subscription', 'isBill', 'is_bill',
    'billType', 'bill_type', 'recurringType', 'recurring_type', 'subscriptionStatus', 'subscription_status',
    'nextCharge', 'next_charge', 'nextBill', 'next_bill', 'nextPayment', 'next_payment', 'nextOccurrence', 'next_occurrence',
  ];
  const NESTED_DATE_CONTAINERS = [
    'nextCharge', 'next_charge', 'nextBill', 'next_bill', 'nextPayment', 'next_payment',
    'nextTransaction', 'next_transaction', 'nextOccurrence', 'next_occurrence',
    'upcomingTransaction', 'upcoming_transaction', 'schedule', 'recurrence', 'rule',
    'lastTransaction', 'last_transaction', 'lastCharge', 'last_charge', 'lastPayment', 'last_payment',
  ];

  function extractIconFromObj(obj) {
    if (!obj || typeof obj !== 'object') return '';
    const direct = firstString(obj, ICON_KEYS);
    if (cleanIconUrl(direct)) return cleanIconUrl(direct);
    for (const nestedKey of ['merchant', 'vendor', 'brand', 'company', 'logo', 'icon', 'image', 'service']) {
      const sub = obj[nestedKey];
      if (typeof sub === 'string' && cleanIconUrl(sub)) return cleanIconUrl(sub);
      if (sub && typeof sub === 'object') {
        const u = firstString(sub, [...ICON_KEYS, 'url', 'src', 'href']);
        if (cleanIconUrl(u)) return cleanIconUrl(u);
      }
    }
    return '';
  }

  function extractNameFromObj(obj) {
    const direct = cleanMerchantName(firstString(obj, NAME_KEYS));
    if (direct) return direct;
    for (const nestedKey of ['merchant', 'vendor', 'brand', 'company', 'payee', 'subscription', 'bill', 'service']) {
      const sub = obj[nestedKey];
      if (sub && typeof sub === 'object') {
        const n = cleanMerchantName(firstString(sub, NAME_KEYS));
        if (n) return n;
      }
    }
    return '';
  }

  function extractDatesFromObj(obj, inheritedDate = '') {
    const dates = [];
    let primary = '';
    let explicitDay = null;

    const addDate = (val, isPrimary) => {
      const iso = toIsoDate(val);
      if (!iso) return;
      dates.push(iso);
      if (isPrimary && !primary) primary = iso;
    };

    if (inheritedDate) addDate(inheritedDate, true);

    for (const k of PRIMARY_DATE_KEYS) {
      if (obj[k] !== undefined && obj[k] !== null) addDate(obj[k], true);
    }
    for (const k of DATE_KEYS) {
      if (obj[k] !== undefined && obj[k] !== null) addDate(obj[k], false);
    }
    for (const k of DAY_KEYS) {
      const n = Math.trunc(Number(obj[k]));
      if (Number.isFinite(n) && n >= 1 && n <= 31) { explicitDay = n; break; }
    }

    for (const nk of NESTED_DATE_CONTAINERS) {
      const sub = obj[nk];
      if (!sub || typeof sub !== 'object') continue;
      const isPrimaryBox = /^next|^upcoming|^schedule|^recurrence/i.test(nk);
      for (const k of DATE_KEYS) {
        if (sub[k] !== undefined && sub[k] !== null) addDate(sub[k], isPrimaryBox);
      }
      if (explicitDay === null) {
        for (const k of DAY_KEYS) {
          const n = Math.trunc(Number(sub[k]));
          if (Number.isFinite(n) && n >= 1 && n <= 31) { explicitDay = n; break; }
        }
      }
    }

    for (const arrKey of [
      'upcomingDates', 'upcoming_dates', 'dates', 'occurrences', 'scheduledDates', 'scheduled_dates',
      'billDates', 'bill_dates', 'paymentDates', 'payment_dates', 'upcomingCharges', 'upcoming_charges',
      'upcomingTransactions', 'upcoming_transactions', 'transactions', 'charges', 'bills',
    ]) {
      const rawArr = obj[arrKey];
      let arr = Array.isArray(rawArr) ? rawArr : null;
      if (!arr && rawArr && typeof rawArr === 'object' && arrKey !== 'bills') {
        if (Array.isArray(rawArr.nodes)) arr = rawArr.nodes;
        else if (Array.isArray(rawArr.edges)) arr = rawArr.edges.map((e) => (e && typeof e === 'object' ? (e.node || e) : null)).filter(Boolean);
      }
      if (!arr) continue;
      for (const item of arr) {
        if (item && typeof item === 'object') {
          addDate(firstPresent(item, DATE_KEYS), /^upcoming|^scheduled/i.test(arrKey));
        } else {
          addDate(item, /^upcoming|^scheduled/i.test(arrKey));
        }
      }
    }

    const occurrences = uniqueSortedDates(dates);
    if (!primary && occurrences.length) primary = occurrences[occurrences.length - 1];
    return { primary, occurrences, explicitDay };
  }

  // Rocket Money's Relay GraphQL API uses base64 node IDs like "U3Vic2NyaXB0aW9uOj..."
  // ("Subscription:...", "Recurring...", "Bill:...") and returns monetary amounts in integer cents.
  function isRelayCentsObject(obj) {
    if (!obj || typeof obj !== 'object') return false;
    const rawId = String(firstPresent(obj, ID_KEYS) || '').trim();
    if (/^(?:U3Vic2NyaXB0aW9u|UmVjdXJyaW5n|QmlsbDo|QmlsbA)/.test(rawId)) return true;
    const tn = String(obj.__typename || '');
    if (/^(?:Subscription|RecurringTransaction|RecurringBill|RecurringItem|RecurringCharge|RecurringPayment|Bill|UpcomingBill)$/i.test(tn)) return true;
    return false;
  }

  function extractAmountFromObj(obj) {
    const relayCents = isRelayCentsObject(obj);
    const tryRaw = (raw, forceCents) => {
      if (raw === undefined || raw === null || raw === '') return null;
      const isIntNumber = typeof raw === 'number' && Number.isInteger(raw);
      const isIntString = typeof raw === 'string' && /^-?\d+$/.test(raw.trim());
      const useCents = forceCents || (relayCents && (isIntNumber || isIntString));
      return parseAmount(raw, useCents);
    };

    const rawCents = firstPresent(obj, AMOUNT_CENTS_KEYS);
    if (rawCents !== undefined) {
      const p = tryRaw(rawCents, true);
      if (p !== null) return { amount: p, rawInt: false };
    }
    const rawAmt = firstPresent(obj, AMOUNT_KEYS);
    if (rawAmt !== undefined) {
      const isInt = (typeof rawAmt === 'number' && Number.isInteger(rawAmt))
        || (typeof rawAmt === 'string' && /^-?\d+$/.test(rawAmt.trim()));
      const p = tryRaw(rawAmt, false);
      if (p !== null) return { amount: p, rawInt: isInt && !relayCents };
    }
    for (const nk of NESTED_DATE_CONTAINERS) {
      const sub = obj[nk];
      if (!sub || typeof sub !== 'object') continue;
      const r2 = firstPresent(sub, AMOUNT_CENTS_KEYS);
      if (r2 !== undefined) { const p = tryRaw(r2, true); if (p !== null) return { amount: p, rawInt: false }; }
      const r1 = firstPresent(sub, AMOUNT_KEYS);
      if (r1 !== undefined) {
        const isInt = (typeof r1 === 'number' && Number.isInteger(r1))
          || (typeof r1 === 'string' && /^-?\d+$/.test(r1.trim()));
        const p = tryRaw(r1, false);
        if (p !== null) return { amount: p, rawInt: isInt && !relayCents };
      }
    }
    return { amount: null, rawInt: false };
  }

  function inferCadenceFromDates(dateInfo) {
    if (!dateInfo || !dateInfo.primary || !Array.isArray(dateInfo.occurrences) || dateInfo.occurrences.length < 2) return '';
    const prevDates = dateInfo.occurrences.filter((d) => d < dateInfo.primary);
    if (!prevDates.length) return '';
    const last = parseIsoDate(prevDates[prevDates.length - 1]);
    const next = parseIsoDate(dateInfo.primary);
    if (!last || !next) return '';
    const diffDays = Math.round((Date.UTC(next.year, next.month - 1, next.day) - Date.UTC(last.year, last.month - 1, last.day)) / 86400000);
    if (diffDays >= 330 && diffDays <= 400) return 'yearly';
    if (diffDays >= 80 && diffDays <= 105) return 'quarterly';
    if (diffDays >= 25 && diffDays <= 35) return 'monthly';
    if (diffDays >= 12 && diffDays <= 16) return 'biweekly';
    if (diffDays >= 6 && diffDays <= 8) return 'weekly';
    return '';
  }

  const DAY_INTERVAL_KEYS = ['frequencyDays', 'frequency_days', 'intervalDays', 'interval_days', 'periodDays', 'period_days', 'daysBetween', 'days_between'];

  function extractCadenceFromObj(obj, dateInfo = null) {
    // 1) Explicit string cadence fields (e.g. "MONTHLY", "YEARLY", "BIWEEKLY")
    for (const k of CADENCE_KEYS) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) {
        const parsed = parseExplicitCadence(v);
        if (parsed) return parsed;
      } else if (v && typeof v === 'object') {
        const nestedStr = firstString(v, ['frequency', 'cadence', 'interval', 'period', 'type', 'unit']);
        const parsedStr = parseExplicitCadence(nestedStr);
        if (parsedStr) return parsedStr;
        const nestedDays = firstPresent(v, ['days', 'intervalDays', 'periodDays']);
        if (typeof nestedDays === 'number') {
          const parsedDays = parseExplicitCadence(nestedDays, { isDays: true });
          if (parsedDays) return parsedDays;
        }
      }
    }
    for (const nk of ['schedule', 'recurrence', 'rule']) {
      const sub = obj[nk];
      if (sub && typeof sub === 'object') {
        const nestedStr = firstString(sub, [...CADENCE_KEYS, 'type', 'unit']);
        const parsedStr = parseExplicitCadence(nestedStr);
        if (parsedStr) return parsedStr;
      }
    }
    // 2) Explicit day-interval numeric fields (e.g. intervalDays: 30)
    const rawDays = firstPresent(obj, DAY_INTERVAL_KEYS);
    if (typeof rawDays === 'number' || (typeof rawDays === 'string' && /^\d+$/.test(rawDays.trim()))) {
      const parsedDays = parseExplicitCadence(Number(rawDays), { isDays: true });
      if (parsedDays) return parsedDays;
    }
    // 3) Ground-truth date gap between last charge and next charge (e.g. Nov 21 -> Dec 21 = monthly, Nov 30 -> Nov 30+1yr = yearly)
    const inferred = inferCadenceFromDates(dateInfo);
    if (inferred) return inferred;
    // 4) Bare numeric frequency (e.g. Rocket Money Subscription.frequency: 12 = monthly, 1 = yearly, 4 = quarterly)
    const direct = firstPresent(obj, CADENCE_KEYS);
    if (typeof direct === 'number') {
      const parsedNum = parseExplicitCadence(direct, { isDays: false });
      if (parsedNum) return parsedNum;
    }
    return 'monthly';
  }

  function classifyRecurringCandidate(obj, parentKey = '', inheritedDate = '') {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, reason: 'not_object' };
    const isRelayRecurring = isRelayCentsObject(obj);
    const parentLooksRecurring = /recurring|subscrip|bill|upcoming|calendar|scheduled|charge/i.test(parentKey);
    const hasRecurringId = !!(obj.recurringId || obj.recurring_id || obj.subscriptionId || obj.subscription_id || obj.billId || obj.bill_id);
    const looksEntity = isRelayRecurring || hasRecurringId || parentLooksRecurring;

    if (isInactiveRecord(obj)) return { ok: false, reason: 'inactive', looksEntity };
    const name = extractNameFromObj(obj);
    if (!name || name.length > 100) return { ok: false, reason: 'no_name', looksEntity };
    // Skip non-subscription entities (accounts, users, categories, banks, and plain one-off transactions)
    const typeStr = String(obj.__typename || obj.type || obj.kind || '').toLowerCase();
    if (/^(account|bankaccount|institution|user|profile|category|budget|goal|networth|notification|card|creditcard|transaction|banktransaction|postedtransaction|pendingtransaction|plaidtransaction)$/.test(typeStr)) {
      return { ok: false, reason: 'filtered_type', looksEntity: false };
    }
    const rawId = String(firstPresent(obj, ID_KEYS) || '').trim();
    if (/^VHJhbnNhY3Rpb24/.test(rawId)) return { ok: false, reason: 'filtered_tx_id', looksEntity: false }; // Relay base64 "Transaction..."
    if (/account|institution|bank|card/i.test(parentKey) && !/recurring|subscrip|bill/i.test(parentKey)) {
      return { ok: false, reason: 'filtered_parent', looksEntity: false };
    }
    if (/^transactions?$/i.test(parentKey) && obj.isRecurring !== true && obj.is_recurring !== true && !firstPresent(obj, CADENCE_KEYS)) {
      return { ok: false, reason: 'plain_transaction', looksEntity: false };
    }

    const dateInfo = extractDatesFromObj(obj, inheritedDate);
    const hasDate = !!dateInfo.primary || dateInfo.explicitDay !== null;
    if (!hasDate) return { ok: false, reason: 'no_date', looksEntity };

    const hasRecurringHint = isRelayRecurring || RECURRING_HINT_KEYS.some((k) => {
      const v = obj[k];
      if (v === undefined || v === null || v === '' || v === false) return false;
      return true;
    });
    const hasAmount = extractAmountFromObj(obj).amount !== null;

    if (hasRecurringHint) return { ok: true, reason: 'matched_hint', looksEntity: true };
    if (parentLooksRecurring && (hasAmount || !!extractIconFromObj(obj))) return { ok: true, reason: 'matched_parent', looksEntity: true };
    return { ok: false, reason: 'no_hint', looksEntity };
  }

  function looksLikeRecurringRecord(obj, parentKey = '', inheritedDate = '') {
    return classifyRecurringCandidate(obj, parentKey, inheritedDate).ok;
  }

  const ACCOUNT_NAME_KEYS = [
    'accountName', 'account_name', 'paymentAccountName', 'payment_account_name',
    'institutionName', 'institution_name', 'cardName', 'card_name',
    'bankName', 'bank_name', 'sourceAccountName', 'source_account_name',
    'fundingAccountName', 'funding_account_name', 'officialName', 'official_name',
    'cardBrand', 'card_brand', 'cardNetwork', 'card_network', 'paymentMethodName', 'payment_method_name',
  ];
  const ACCOUNT_TYPE_KEYS = ['accountType', 'account_type', 'accountSubtype', 'account_subtype', 'subtype', 'type', 'kind', 'cardType', 'card_type', 'brand', 'network'];
  const ACCOUNT_ID_REF_KEYS = [
    'accountId', 'account_id', 'bankAccountId', 'bank_account_id',
    'paymentAccountId', 'payment_account_id', 'financialAccountId', 'financial_account_id',
    'liabilityAccountId', 'liability_account_id', 'linkedAccountId', 'linked_account_id',
    'institutionId', 'institution_id', 'cardId', 'card_id', 'plaidAccountId', 'plaid_account_id',
  ];
  const ACCOUNT_MASK_KEYS = ['accountMask', 'account_mask', 'mask', 'last4', 'lastFour', 'last_four', 'cardLast4', 'card_last4'];
  const ACCOUNT_LOGO_KEYS = ['institutionLogoUrl', 'institution_logo_url', 'accountLogoUrl', 'account_logo_url', 'bankLogoUrl', 'bank_logo_url'];
  const ACCOUNT_OBJECT_KEYS = [
    'account', 'bankAccount', 'bank_account', 'paymentAccount', 'payment_account',
    'financialAccount', 'financial_account', 'fundingAccount', 'funding_account',
    'sourceAccount', 'source_account', 'liabilityAccount', 'liability_account',
    'linkedAccount', 'linked_account', 'checkingAccount', 'checking_account',
    'debitAccount', 'debit_account', 'creditAccount', 'credit_account',
    'institution', 'card', 'paymentMethod', 'payment_method',
  ];

  function tryDecodeBase64(str) {
    try {
      const s = String(str || '').trim();
      if (!s || s.length < 8 || !/^[A-Za-z0-9+/=]+$/.test(s)) return '';
      if (typeof atob === 'function') return atob(s);
      if (typeof Buffer !== 'undefined') return Buffer.from(s, 'base64').toString('utf8');
    } catch {}
    return '';
  }

  function normLogoKey(url) {
    const u = cleanIconUrl(url);
    return u ? u.split('?')[0].toLowerCase() : '';
  }

  function extractLast4FromText(txt) {
    const m = /(?:ending\s+in|x{2,4}|\*{2,4}|•{2,4}|\.{3,4}|#)\s*(\d{4})\b/i.exec(String(txt || ''));
    return m ? m[1] : '';
  }

  function buildAccountMap(payloads) {
    const byId = new Map();
    const byName = new Map();
    const byMask = new Map();
    const byLogo = new Map();
    const visited = new WeakSet();

    const register = (rawId, info, mask, logoUrls) => {
      if (rawId) {
        byId.set(rawId, info);
        const decoded = tryDecodeBase64(rawId);
        if (decoded && decoded.includes(':')) {
          const tail = decoded.split(':').slice(1).join(':').trim();
          if (tail && !byId.has(tail)) byId.set(tail, info);
        }
      }
      if (info.accountName) {
        const nk = info.accountName.toLowerCase();
        if (!byName.has(nk) || (!byName.get(nk).paymentCard && info.paymentCard)) {
          byName.set(nk, info);
        }
      }
      if (mask && /^\d{4}$/.test(mask)) {
        if (!byMask.has(mask)) byMask.set(mask, info);
        else if (byMask.get(mask) && byMask.get(mask).paymentCard !== info.paymentCard) byMask.set(mask, null);
      }
      for (const lu of logoUrls) {
        const lk = normLogoKey(lu);
        if (!lk) continue;
        if (!byLogo.has(lk)) byLogo.set(lk, info);
        else if (byLogo.get(lk) && byLogo.get(lk).paymentCard !== info.paymentCard) byLogo.set(lk, null);
      }
    };

    function walk(node, parentKey, depth) {
      if (!node || typeof node !== 'object' || depth > 16) return;
      if (visited.has(node)) return;
      visited.add(node);
      if (Array.isArray(node)) {
        for (const item of node) walk(item, parentKey, depth + 1);
        return;
      }
      const tn = String(node.__typename || '').toLowerCase();
      const rawId = String(firstPresent(node, ['id', 'accountId', 'account_id', 'plaidAccountId', 'plaid_account_id', '_id']) || '').trim();
      const isAccType = /^(account|bankaccount|financialaccount|paymentaccount|creditcard|debitcard|card|institution)$/.test(tn)
        || /^QWNjb3VudA|^QmFua0FjY291bnQ|^SW5zdGl0dXRpb24/.test(rawId)
        || /^(accounts?|bankAccounts?|paymentAccounts?|financialAccounts?|cards?|institutions?)$/i.test(parentKey);
      if (isAccType) {
        const instObj = node.institution && typeof node.institution === 'object' ? node.institution : null;
        const inst = instObj
          ? firstString(instObj, ['name', 'displayName', 'title'])
          : firstString(node, ['institutionName', 'institution_name', 'bankName', 'bank_name']);
        const accName = firstString(node, ['displayName', 'display_name', 'name', 'officialName', 'official_name', 'nickname', 'title']);
        const fullName = inst && accName && !accName.toLowerCase().includes(inst.toLowerCase())
          ? `${inst} ${accName}`
          : (accName || inst);
        const typeBits = [
          firstString(node, ACCOUNT_TYPE_KEYS),
          firstString(node, ['subtype', 'accountSubtype', 'account_subtype']),
          node.isDebit === true || node.is_debit === true ? 'debit' : '',
        ].filter(Boolean);
        const typeStr = typeBits.join(' ');
        const mask = String(firstPresent(node, ACCOUNT_MASK_KEYS) || '').trim().replace(/\D/g, '').slice(-4);
        const logoUrls = [
          firstString(node, [...ACCOUNT_LOGO_KEYS, ...ICON_KEYS]),
          instObj ? firstString(instObj, [...ICON_KEYS, 'url']) : '',
        ].filter(Boolean);
        const logoHint = logoUrls.join(' ');
        const paymentCard = inferPaymentCard(fullName, typeStr, logoHint);
        if (fullName || typeStr || paymentCard) {
          register(rawId, { accountName: fullName.slice(0, 80), accountType: typeStr, paymentCard }, mask, logoUrls);
        }
      }
      for (const [k, v] of Object.entries(node)) {
        if (!v || typeof v !== 'object') continue;
        const nextParent = PASSTHROUGH_WRAPPER_KEYS.has(k) && parentKey ? parentKey : k;
        walk(v, nextParent, depth + 1);
      }
    }
    for (const p of (Array.isArray(payloads) ? payloads : [payloads])) {
      const data = p && typeof p === 'object' && 'body' in p ? p.body : p;
      walk(data, '', 0);
    }
    return { byId, byName, byMask, byLogo, size: byId.size };
  }

  function extractAccountInfoFromObj(obj, accountMap = null, fallbackText = '') {
    if (!obj || typeof obj !== 'object') return { accountName: '', paymentCard: inferPaymentCard('', '', fallbackText) };
    let accountName = firstString(obj, ACCOUNT_NAME_KEYS);
    let accountType = firstString(obj, ['accountType', 'account_type', 'accountSubtype', 'account_subtype', 'cardType', 'card_type', 'cardBrand', 'card_brand']);
    let logoHint = firstString(obj, ACCOUNT_LOGO_KEYS);
    let mask = String(firstPresent(obj, ACCOUNT_MASK_KEYS) || '').trim().replace(/\D/g, '').slice(-4);
    let resolvedCard = '';

    const applyHit = (hit) => {
      if (!hit) return;
      if (!accountName && hit.accountName) accountName = hit.accountName;
      if (!accountType && hit.accountType) accountType = hit.accountType;
      if (!resolvedCard && hit.paymentCard) resolvedCard = hit.paymentCard;
    };

    const readAccObj = (sub) => {
      if (!sub || typeof sub !== 'object') return;
      const instObj = sub.institution && typeof sub.institution === 'object' ? sub.institution : null;
      const inst = instObj
        ? firstString(instObj, ['name', 'displayName', 'title'])
        : firstString(sub, ['institutionName', 'institution_name', 'bankName', 'bank_name']);
      const nm = firstString(sub, ['displayName', 'display_name', 'name', 'officialName', 'official_name', 'nickname', 'title', ...ACCOUNT_NAME_KEYS]);
      const combined = inst && nm && !nm.toLowerCase().includes(inst.toLowerCase()) ? `${inst} ${nm}` : (nm || inst);
      if (!accountName && combined) accountName = combined;
      const tp = [
        firstString(sub, ACCOUNT_TYPE_KEYS),
        firstString(sub, ['subtype', 'accountSubtype', 'account_subtype']),
        sub.isDebit === true || sub.is_debit === true ? 'debit' : '',
      ].filter(Boolean).join(' ');
      if (!accountType && tp) accountType = tp;
      if (!mask) mask = String(firstPresent(sub, ACCOUNT_MASK_KEYS) || '').trim().replace(/\D/g, '').slice(-4);
      const subLogo = firstString(sub, [...ACCOUNT_LOGO_KEYS, ...ICON_KEYS]) || (instObj ? firstString(instObj, [...ICON_KEYS, 'url']) : '');
      if (!logoHint && subLogo) logoHint = subLogo;
      if (accountMap) {
        const sid = String(firstPresent(sub, ['id', ...ACCOUNT_ID_REF_KEYS]) || '').trim();
        if (sid && accountMap.byId.has(sid)) applyHit(accountMap.byId.get(sid));
        if (subLogo && accountMap.byLogo.has(normLogoKey(subLogo))) applyHit(accountMap.byLogo.get(normLogoKey(subLogo)));
      }
    };

    const inspectContainer = (target) => {
      if (!target || typeof target !== 'object') return;
      for (const k of ACCOUNT_OBJECT_KEYS) {
        if (target[k] && typeof target[k] === 'object') readAccObj(target[k]);
      }
      if (!accountName) {
        const directName = firstString(target, ACCOUNT_NAME_KEYS);
        if (directName) accountName = directName;
      }
      if (!accountType) {
        const directType = firstString(target, ['accountType', 'account_type', 'accountSubtype', 'account_subtype', 'cardType', 'card_type']);
        if (directType) accountType = directType;
      }
      if (!mask) mask = String(firstPresent(target, ACCOUNT_MASK_KEYS) || '').trim().replace(/\D/g, '').slice(-4);
      if (!logoHint) logoHint = firstString(target, ACCOUNT_LOGO_KEYS);
      if (accountMap) {
        const refId = String(firstPresent(target, ACCOUNT_ID_REF_KEYS) || '').trim();
        if (refId && accountMap.byId.has(refId)) applyHit(accountMap.byId.get(refId));
      }
    };

    inspectContainer(obj);

    // Also inspect attached recent/next transaction objects or Relay transactions connection on the subscription
    if (!resolvedCard && !accountName) {
      for (const nk of ['lastTransaction', 'last_transaction', 'latestTransaction', 'latest_transaction', 'recentTransaction', 'recent_transaction', 'nextTransaction', 'next_transaction', 'nextCharge', 'next_charge', 'lastCharge', 'last_charge']) {
        if (obj[nk] && typeof obj[nk] === 'object') inspectContainer(obj[nk]);
      }
      const txBox = obj.transactions || obj.recentTransactions || obj.charges;
      let txList = Array.isArray(txBox) ? txBox : null;
      if (!txList && txBox && typeof txBox === 'object') {
        if (Array.isArray(txBox.nodes)) txList = txBox.nodes;
        else if (Array.isArray(txBox.edges)) txList = txBox.edges.map((e) => (e && typeof e === 'object' ? (e.node || e) : null)).filter(Boolean);
      }
      if (txList && txList.length) {
        for (const t of txList.slice(0, 5)) {
          inspectContainer(t);
          if (accountName || resolvedCard) break;
        }
      }
    }

    if (accountMap) {
      if (accountName && accountMap.byName.has(accountName.toLowerCase())) {
        applyHit(accountMap.byName.get(accountName.toLowerCase()));
      }
      if (logoHint && accountMap.byLogo.has(normLogoKey(logoHint))) {
        applyHit(accountMap.byLogo.get(normLogoKey(logoHint)));
      }
      const textMask = mask || extractLast4FromText(accountName) || extractLast4FromText(fallbackText);
      if (textMask && accountMap.byMask.has(textMask)) {
        applyHit(accountMap.byMask.get(textMask));
      }
    }

    accountName = String(accountName || '').trim().slice(0, 80);
    const paymentCard = resolvedCard || inferPaymentCard(accountName, accountType, `${logoHint} ${fallbackText}`);
    return { accountName, paymentCard };
  }

  function recordToSub(obj, inheritedDate = '', accountMap = null) {
    const name = extractNameFromObj(obj);
    if (!name) return null;
    const rawId = firstPresent(obj, ID_KEYS);
    const dateInfo = extractDatesFromObj(obj, inheritedDate);
    const cadence = extractCadenceFromObj(obj, dateInfo);
    const amtInfo = extractAmountFromObj(obj);
    const iconUrl = extractIconFromObj(obj);
    const accInfo = extractAccountInfoFromObj(obj, accountMap, name);
    const { primary, occurrences, explicitDay } = dateInfo;
    const parsedPrimary = parseIsoDate(primary);
    const dayOfMonth = clampDay(explicitDay, parsedPrimary ? parsedPrimary.day : 1);
    const id = rawId ? `rm-${String(rawId).trim()}` : `rm-${slugify(name)}-${cadence}`;

    const sub = normalizeSub({
      id,
      source: 'rocketmoney',
      name,
      amount: amtInfo.amount,
      cadence,
      dayOfMonth,
      anchorDate: primary,
      occurrences,
      iconUrl,
      accountName: accInfo.accountName,
      paymentCard: accInfo.paymentCard,
    }, 'rm');
    if (sub && amtInfo.rawInt) sub._rawIntAmt = true;
    return sub;
  }

  function dedupeAndCombineSubs(subs) {
    const map = new Map();
    for (const s of subs) {
      if (!s) continue;
      const key = `${slugify(s.name)}|${s.cadence}`;
      const existing = map.get(key);
      if (!existing) {
        map.set(key, { ...s, occurrences: uniqueSortedDates(s.occurrences) });
      } else {
        existing.occurrences = uniqueSortedDates([...existing.occurrences, ...(s.occurrences || [])]);
        if (!existing.iconUrl && s.iconUrl) existing.iconUrl = s.iconUrl;
        if (!existing.iconDataUrl && s.iconDataUrl) existing.iconDataUrl = s.iconDataUrl;
        if (existing.amount === null && s.amount !== null) existing.amount = s.amount;
        if (!existing.accountName && s.accountName) existing.accountName = s.accountName;
        if (!existing.paymentCard && s.paymentCard) existing.paymentCard = s.paymentCard;
        if (!existing.anchorDate && s.anchorDate) {
          existing.anchorDate = s.anchorDate;
          const p = parseIsoDate(s.anchorDate);
          if (p) existing.dayOfMonth = p.day;
        }
      }
    }
    return [...map.values()];
  }

  const PASSTHROUGH_WRAPPER_KEYS = new Set(['edges', 'node', 'nodes', 'items', 'list', 'results', 'records', 'data']);

  function extractFromJsonPayloads(payloads) {
    const found = [];
    const visited = new WeakSet();
    const accountMap = buildAccountMap(payloads);

    function walk(node, parentKey, depth, inheritedDate) {
      if (!node || typeof node !== 'object' || depth > 16) return;
      if (visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        for (const item of node) walk(item, parentKey, depth + 1, inheritedDate);
        return;
      }

      // If this container itself is a date bucket (e.g. { date: "2026-12-05", bills: [...] }), propagate its date
      let nextInherited = inheritedDate;
      if (!nextInherited && typeof node.date === 'string' && parseIsoDate(node.date)) {
        const hasChildList = Object.values(node).some((v) => Array.isArray(v));
        if (hasChildList) nextInherited = toIsoDate(node.date);
      }

      if (looksLikeRecurringRecord(node, parentKey, inheritedDate)) {
        const sub = recordToSub(node, inheritedDate, accountMap);
        if (sub) found.push(sub);
      }

      for (const [k, v] of Object.entries(node)) {
        if (!v || typeof v !== 'object') continue;
        // If the object key itself is an ISO date (e.g. { "2026-12-05": [...] }), pass it down!
        const keyDate = /^\d{4}-\d{2}-\d{2}$/.test(k) ? k : '';
        const nextParent = keyDate
          ? (parentKey || 'calendar')
          : (PASSTHROUGH_WRAPPER_KEYS.has(k) && parentKey ? parentKey : k);
        walk(v, nextParent, depth + 1, keyDate || nextInherited);
      }
    }

    for (const p of (Array.isArray(payloads) ? payloads : [payloads])) {
      const data = p && typeof p === 'object' && 'body' in p ? p.body : p;
      walk(data, '', 0, '');
    }

    const deduped = dedupeAndCombineSubs(found);
    // Fallback heuristic: if an unknown API returned ALL amounts as integers and multiple look like
    // integer cents (e.g. 999, 1096, 7681), normalize the batch from cents to dollars.
    const withAmt = deduped.filter((s) => s.amount !== null);
    const allRawInt = withAmt.length >= 2 && withAmt.every((s) => s._rawIntAmt && Number.isInteger(s.amount));
    const centsLikeCount = withAmt.filter((s) => s.amount >= 100 && (s.amount % 100) !== 0).length;
    if (allRawInt && centsLikeCount >= 2) {
      for (const s of deduped) {
        if (s.amount !== null) s.amount = Math.round(s.amount) / 100;
      }
    }
    for (const s of deduped) delete s._rawIntAmt;
    return deduped;
  }

  function extractFromDomItems(domItems, refDate = new Date(), payloads = null) {
    const accountMap = payloads ? buildAccountMap(payloads) : null;
    const out = [];
    for (const raw of (Array.isArray(domItems) ? domItems : [])) {
      if (!raw || typeof raw !== 'object') continue;
      const name = cleanMerchantName(raw.name);
      if (!name) continue;
      const iso = toIsoDate(raw.date, refDate);
      const parsed = parseIsoDate(iso, refDate);
      const day = clampDay(raw.day, parsed ? parsed.day : null);
      // Do not silently force unknown-date DOM scraps onto day 1 if they lack both date and day
      if (!iso && !day) continue;
      const finalDay = day || (parsed ? parsed.day : 1);
      let accountName = String(raw.accountName || '').trim().slice(0, 80);
      let paymentCard = normalizePaymentCard(raw.paymentCard, false) || inferPaymentCard(accountName, '', `${raw.accountIconUrl || ''} ${name}`);
      if (accountMap) {
        if (!paymentCard && raw.accountIconUrl && accountMap.byLogo.has(normLogoKey(raw.accountIconUrl))) {
          const hit = accountMap.byLogo.get(normLogoKey(raw.accountIconUrl));
          if (hit) {
            if (!accountName) accountName = hit.accountName;
            paymentCard = hit.paymentCard || paymentCard;
          }
        }
        if (!paymentCard && accountName && accountMap.byName.has(accountName.toLowerCase())) {
          const hit = accountMap.byName.get(accountName.toLowerCase());
          if (hit && hit.paymentCard) paymentCard = hit.paymentCard;
        }
        const m4 = extractLast4FromText(accountName) || extractLast4FromText(raw.accountHint || '') || extractLast4FromText(name);
        if (!paymentCard && m4 && accountMap.byMask.has(m4)) {
          const hit = accountMap.byMask.get(m4);
          if (hit) {
            if (!accountName) accountName = hit.accountName;
            paymentCard = hit.paymentCard || paymentCard;
          }
        }
      }
      const sub = normalizeSub({
        id: `rm-dom-${slugify(name)}`,
        source: 'rocketmoney',
        name,
        amount: parseAmount(raw.amount),
        cadence: normalizeCadence(raw.cadence),
        dayOfMonth: finalDay,
        anchorDate: iso,
        occurrences: iso ? [iso] : [],
        iconUrl: cleanIconUrl(raw.iconUrl),
        iconDataUrl: cleanDataUrl(raw.iconDataUrl),
        accountName,
        paymentCard,
      }, 'rm');
      if (sub) out.push(sub);
    }
    return dedupeAndCombineSubs(out);
  }

  function combineExtracted(jsonSubs, domSubs) {
    const jList = Array.isArray(jsonSubs) ? jsonSubs.filter(Boolean) : [];
    const dList = Array.isArray(domSubs) ? domSubs.filter(Boolean) : [];

    // When JSON extraction succeeded, trust JSON as the authoritative subscription list and only
    // borrow missing icons/card/dates from DOM matches (so bank logos in the DOM never pollute the calendar).
    if (jList.length > 0) {
      const byName = new Map();
      for (const s of jList) byName.set(slugify(s.name), { ...s });
      // Also cross-check DOM formatted dollar amounts: if JSON amounts are 100x DOM amounts (cents), fix the whole batch
      let centsMatches = 0;
      for (const d of dList) {
        const cur = byName.get(slugify(d.name));
        if (!cur) continue;
        if (cur.amount !== null && d.amount !== null && Number.isInteger(cur.amount) && Math.abs(cur.amount / 100 - d.amount) < 0.02) {
          centsMatches++;
        }
      }
      if (centsMatches > 0) {
        for (const cur of byName.values()) {
          if (cur.amount !== null && Number.isInteger(cur.amount) && cur.amount >= 100) {
            cur.amount = Math.round(cur.amount) / 100;
          }
        }
      }
      for (const d of dList) {
        const cur = byName.get(slugify(d.name));
        if (!cur) continue;
        if (!cur.iconUrl && d.iconUrl) cur.iconUrl = d.iconUrl;
        if (!cur.iconDataUrl && d.iconDataUrl) cur.iconDataUrl = d.iconDataUrl;
        if (cur.amount === null && d.amount !== null) cur.amount = d.amount;
        if (!cur.accountName && d.accountName) cur.accountName = d.accountName;
        if (!cur.paymentCard && d.paymentCard) cur.paymentCard = d.paymentCard;
        // Only borrow fuzzy DOM dates if JSON provided no dates at all; never pollute authoritative JSON occurrences.
        if (!cur.anchorDate && !(cur.occurrences && cur.occurrences.length) && d.occurrences && d.occurrences.length) {
          cur.occurrences = uniqueSortedDates(d.occurrences);
          cur.anchorDate = cur.occurrences[cur.occurrences.length - 1] || '';
          const p = parseIsoDate(cur.anchorDate);
          if (p) cur.dayOfMonth = p.day;
        }
      }
      return [...byName.values()];
    }

    return dList;
  }

  function enrichSubsFromTransactions(subs, transactions) {
    const list = Array.isArray(subs) ? subs : [];
    const txs = Array.isArray(transactions) ? transactions : [];
    if (!list.length || !txs.length) return list;
    const txBySlug = new Map();
    const sorted = txs.slice().sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    for (const t of sorted) {
      if (!t || (!t.paymentCard && !t.accountName)) continue;
      const slug = slugify(t.name);
      if (!txBySlug.has(slug)) txBySlug.set(slug, t);
    }
    return list.map((s) => {
      if (!s || (s.paymentCard && s.accountName)) return s;
      const hit = txBySlug.get(slugify(s.name));
      if (!hit) return s;
      return {
        ...s,
        accountName: s.accountName || hit.accountName || '',
        paymentCard: s.paymentCard || hit.paymentCard || '',
      };
    });
  }

  // ---- Rocket Money Transactions (Charges) extraction ----
  const TX_DATE_KEYS = ['date', 'postedDate', 'posted_date', 'transactionDate', 'transaction_date', 'authorizedDate', 'authorized_date', 'pendingDate', 'pending_date', 'createdAt', 'created_at'];
  const TX_NAME_KEYS = [...NAME_KEYS, 'originalDescription', 'original_description', 'description', 'rawDescription', 'raw_description'];

  function looksLikeTransactionRecord(obj, parentKey = '') {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (obj.isDeleted === true || obj.deleted === true) return false;
    const typeStr = String(obj.__typename || obj.type || obj.kind || '').toLowerCase();
    if (/^(subscription|recurringtransaction|recurringbill|recurringitem|account|bankaccount|institution|user|profile|category|budget|goal|networth|notification|card|creditcard)$/.test(typeStr)) return false;
    const rawId = String(firstPresent(obj, ID_KEYS) || '').trim();
    if (/^(?:U3Vic2NyaXB0aW9u|UmVjdXJyaW5n)/.test(rawId)) return false; // Subscription / Recurring node

    const isTxType = /transaction/i.test(typeStr) || /^VHJhbnNhY3Rpb24/.test(rawId);
    const inTxParent = /transaction|charge|activity|spending|history|ledger|edge|node/i.test(parentKey);
    if (!isTxType && !inTxParent) return false;

    const name = cleanMerchantName(firstString(obj, TX_NAME_KEYS) || extractNameFromObj(obj));
    if (!name || name.length > 140) return false;
    const rawDate = firstPresent(obj, TX_DATE_KEYS);
    if (!toIsoDate(rawDate)) return false;
    const rawAmt = firstPresent(obj, [...AMOUNT_CENTS_KEYS, ...AMOUNT_KEYS]);
    if (rawAmt === undefined) return false;
    return true;
  }

  function extractTransactionsFromJsonPayloads(payloads) {
    const found = [];
    const visited = new WeakSet();
    const accountMap = buildAccountMap(payloads);

    function walk(node, parentKey, depth) {
      if (!node || typeof node !== 'object' || depth > 16) return;
      if (visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        for (const item of node) walk(item, parentKey, depth + 1);
        return;
      }

      if (looksLikeTransactionRecord(node, parentKey)) {
        const name = cleanMerchantName(firstString(node, TX_NAME_KEYS) || extractNameFromObj(node));
        const date = toIsoDate(firstPresent(node, TX_DATE_KEYS));
        const rawCents = firstPresent(node, AMOUNT_CENTS_KEYS);
        const rawAmt = firstPresent(node, AMOUNT_KEYS);
        let amount = null;
        let rawInt = false;
        if (rawCents !== undefined) {
          amount = parseAmount(rawCents, true);
        } else if (rawAmt !== undefined) {
          const isInt = (typeof rawAmt === 'number' && Number.isInteger(rawAmt))
            || (typeof rawAmt === 'string' && /^-?\d+$/.test(rawAmt.trim()));
          amount = parseAmount(rawAmt, false);
          rawInt = isInt;
        }
        const rawId = firstPresent(node, ID_KEYS);
        const isRelayTx = /^VHJhbnNhY3Rpb24/.test(String(rawId || '')) || /^Transaction$/i.test(String(node.__typename || ''));
        const cat = typeof node.category === 'string'
          ? node.category
          : (node.category && typeof node.category === 'object' ? firstString(node.category, ['name', 'displayName', 'title']) : '');
        const accInfo = extractAccountInfoFromObj(node, accountMap, name);
        const tx = normalizeTransaction({
          id: rawId ? `tx-${String(rawId).trim()}` : '',
          name,
          amount,
          date,
          iconUrl: extractIconFromObj(node),
          category: cat,
          accountName: accInfo.accountName,
          paymentCard: accInfo.paymentCard,
        });
        if (tx) {
          tx._rawInt = rawInt;
          tx._isRelayTx = isRelayTx;
          found.push(tx);
        }
      }

      for (const [k, v] of Object.entries(node)) {
        if (v && typeof v === 'object') walk(v, k, depth + 1);
      }
    }

    for (const p of (Array.isArray(payloads) ? payloads : [payloads])) {
      const data = p && typeof p === 'object' && 'body' in p ? p.body : p;
      walk(data, '', 0);
    }

    // If all Relay/API transaction amounts are integers and multiple look like integer cents (e.g. 999, 1096), divide by 100
    const withAmt = found.filter((t) => t.amount !== null);
    const allRawInt = withAmt.length > 0 && withAmt.every((t) => t._rawInt && Number.isInteger(t.amount));
    const centsLook = withAmt.filter((t) => t.amount >= 100 && (t.amount % 100) !== 0).length;
    const anyRelay = withAmt.some((t) => t._isRelayTx);
    if (allRawInt && (centsLook >= 2 || (anyRelay && centsLook >= 1))) {
      for (const t of found) {
        if (t.amount !== null) t.amount = Math.round(t.amount) / 100;
      }
    }
    for (const t of found) { delete t._rawInt; delete t._isRelayTx; }
    return mergeTransactions([], found, 300);
  }

  function extractTransactionsFromDom(domItems, refDate = new Date(), payloads = null) {
    const accountMap = payloads ? buildAccountMap(payloads) : null;
    const out = [];
    for (const raw of (Array.isArray(domItems) ? domItems : [])) {
      if (!raw || typeof raw !== 'object') continue;
      const date = toIsoDate(raw.date, refDate);
      if (!date) continue;
      let accountName = String(raw.accountName || '').trim().slice(0, 80);
      let paymentCard = normalizePaymentCard(raw.paymentCard, false) || inferPaymentCard(accountName, '', `${raw.accountIconUrl || ''} ${raw.name || ''}`);
      if (accountMap) {
        if (!paymentCard && raw.accountIconUrl && accountMap.byLogo.has(normLogoKey(raw.accountIconUrl))) {
          const hit = accountMap.byLogo.get(normLogoKey(raw.accountIconUrl));
          if (hit) {
            if (!accountName) accountName = hit.accountName;
            paymentCard = hit.paymentCard || paymentCard;
          }
        }
        if (!paymentCard && accountName && accountMap.byName.has(accountName.toLowerCase())) {
          const hit = accountMap.byName.get(accountName.toLowerCase());
          if (hit && hit.paymentCard) paymentCard = hit.paymentCard;
        }
        const m4 = extractLast4FromText(accountName) || extractLast4FromText(raw.accountHint || '') || extractLast4FromText(raw.name || '');
        if (!paymentCard && m4 && accountMap.byMask.has(m4)) {
          const hit = accountMap.byMask.get(m4);
          if (hit) {
            if (!accountName) accountName = hit.accountName;
            paymentCard = hit.paymentCard || paymentCard;
          }
        }
      }
      const tx = normalizeTransaction({
        name: raw.name,
        amount: raw.amount,
        date,
        iconUrl: raw.iconUrl,
        iconDataUrl: raw.iconDataUrl,
        category: raw.category,
        accountName,
        paymentCard,
      });
      if (tx) out.push(tx);
    }
    return mergeTransactions([], out, 300);
  }

  function combineTransactions(jsonTxs, domTxs) {
    const jList = Array.isArray(jsonTxs) ? jsonTxs.filter(Boolean) : [];
    const dList = Array.isArray(domTxs) ? domTxs.filter(Boolean) : [];
    if (!jList.length) return dList;
    // Cross-check integer cents against DOM dollar amounts if needed
    const domByNameDate = new Map(dList.map((d) => [`${d.date}|${slugify(d.name)}`, d]));
    let centsMatches = 0;
    for (const j of jList) {
      const m = domByNameDate.get(`${j.date}|${slugify(j.name)}`);
      if (m && j.amount !== null && m.amount !== null && Number.isInteger(j.amount) && Math.abs(j.amount / 100 - m.amount) < 0.02) {
        centsMatches++;
      }
    }
    const fixed = jList.map((j) => {
      const m = domByNameDate.get(`${j.date}|${slugify(j.name)}`);
      const amt = (centsMatches > 0 && j.amount !== null && Number.isInteger(j.amount) && j.amount >= 100)
        ? Math.round(j.amount) / 100
        : j.amount;
      return {
        ...j,
        amount: amt,
        iconUrl: j.iconUrl || (m ? m.iconUrl : ''),
        iconDataUrl: j.iconDataUrl || (m ? m.iconDataUrl : ''),
        accountName: j.accountName || (m ? m.accountName : ''),
        paymentCard: j.paymentCard || (m ? m.paymentCard : ''),
      };
    });
    return mergeTransactions([], fixed, 300);
  }

  // RFC 4180 CSV parser (handles BOM, CRLF/LF, quoted commas, escaped "" quotes, and multiline quoted fields)
  function parseCsvRows(text) {
    const src = String(text || '').replace(/^\uFEFF/, '');
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (src[i + 1] === '\n') i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
    if (field.length || row.length) {
      row.push(field);
      rows.push(row);
    }
    return rows.filter((r) => r.some((c) => String(c || '').trim() !== ''));
  }

  // Parses official Rocket Money Transactions CSV exports and free bank/card CSV exports (e.g. Discover, Chase, Checking).
  function parseRocketMoneyCsv(text, { fileName = '' } = {}) {
    const rows = parseCsvRows(text);
    if (rows.length < 2) return { transactions: [], rowCount: 0 };

    const normHdr = (h) => String(h || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
    const headers = rows[0].map(normHdr);
    const colOf = (...names) => {
      for (const n of names) {
        const idx = headers.indexOf(n);
        if (idx >= 0) return idx;
      }
      return -1;
    };

    const iDate = colOf('date', 'transactiondate', 'transdate', 'posteddate', 'postdate', 'postingdate', 'originaldate');
    const iOrigDate = colOf('originaldate', 'posteddate', 'postdate', 'postingdate');
    const iCustomName = colOf('customname', 'displayname');
    const iName = colOf('name', 'merchant', 'merchantname', 'payee', 'title');
    const iDesc = colOf('description', 'originaldescription', 'memo', 'details');
    const iAmount = colOf('amount', 'debit', 'charge', 'value');
    const iAccName = colOf('accountname', 'account', 'card', 'cardname', 'paymentaccount');
    const iInstName = colOf('institutionname', 'institution', 'bank', 'bankname');
    const iAccType = colOf('accounttype', 'type', 'cardtype');
    const iCategory = colOf('category', 'categories');

    if (iDate < 0 || iAmount < 0 || (iCustomName < 0 && iName < 0 && iDesc < 0)) {
      return { transactions: [], rowCount: 0 };
    }

    const fileCardHint = inferPaymentCard(fileName, '', fileName);
    const found = [];
    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r];
      const cell = (idx) => (idx >= 0 && idx < cols.length ? String(cols[idx] || '').trim() : '');
      const date = toIsoDate(cell(iDate)) || toIsoDate(cell(iOrigDate));
      if (!date) continue;

      const rawName = cell(iCustomName) || cell(iName) || cell(iDesc);
      const name = cleanMerchantName(rawName);
      if (!name) continue;

      const amount = parseAmount(cell(iAmount), false);
      if (amount === null) continue;

      const inst = cell(iInstName);
      const acc = cell(iAccName);
      const accType = cell(iAccType);
      const fullAcc = inst && acc && !acc.toLowerCase().includes(inst.toLowerCase())
        ? `${inst} ${acc}`
        : (acc || inst);
      const desc = cell(iDesc);
      const paymentCard = inferPaymentCard(fullAcc, accType, `${name} ${desc}`) || fileCardHint;
      const category = cell(iCategory);

      const tx = normalizeTransaction({
        name,
        amount,
        date,
        category,
        accountName: fullAcc,
        paymentCard,
      });
      if (tx) found.push(tx);
    }

    return {
      transactions: mergeTransactions([], found, 1000),
      rowCount: rows.length - 1,
    };
  }

  // Sanitized recurring extraction diagnostics (reasons, typenames, statuses, and key names only — zero PII/values)
  function inspectRecurringDiagnostics(payloads) {
    const visited = new WeakSet();
    const matchedKeySets = new Set();
    const nestedKeyShapes = {};
    const skippedGroups = new Map();
    const accountMap = buildAccountMap(payloads);
    const cardCounts = { discover: 0, debit: 0, unset: 0 };
    let matchedCount = 0;
    let skippedCount = 0;

    function walk(node, parentKey, depth, inheritedDate) {
      if (!node || typeof node !== 'object' || depth > 16) return;
      if (visited.has(node)) return;
      visited.add(node);

      if (Array.isArray(node)) {
        for (const item of node) walk(item, parentKey, depth + 1, inheritedDate);
        return;
      }

      let nextInherited = inheritedDate;
      if (!nextInherited && typeof node.date === 'string' && parseIsoDate(node.date)) {
        const hasChildList = Object.values(node).some((v) => Array.isArray(v));
        if (hasChildList) nextInherited = toIsoDate(node.date);
      }

      const cls = classifyRecurringCandidate(node, parentKey, inheritedDate);
      if (cls.ok) {
        matchedCount++;
        const acc = extractAccountInfoFromObj(node, accountMap, extractNameFromObj(node));
        if (acc.paymentCard === 'discover') cardCounts.discover++;
        else if (acc.paymentCard === 'debit') cardCounts.debit++;
        else cardCounts.unset++;
        if (matchedKeySets.size < 4) {
          matchedKeySets.add(Object.keys(node).slice(0, 24).sort().join(','));
        }
        for (const nk of ['liabilityAccount', 'account', 'bankAccount', 'paymentAccount', 'service', 'lastTransaction']) {
          if (node[nk] && typeof node[nk] === 'object' && !nestedKeyShapes[nk]) {
            nestedKeyShapes[nk] = Object.keys(node[nk]).slice(0, 20).sort();
          }
        }
      } else if (cls.looksEntity) {
        // Ignore pure wrapper objects (e.g. { edges: [...], pageInfo: {...} }) that have no name/id/amount/status
        const hasScalarShape = !!(extractNameFromObj(node) || isRelayCentsObject(node) || node.status !== undefined || node.isActive !== undefined || node.active !== undefined);
        if (hasScalarShape) {
          skippedCount++;
          const tn = String(node.__typename || '');
          const st = String(node.status || node.state || node.subscriptionStatus || node.subscription_status || node.recurringStatus || '').toUpperCase();
          const activeFlag = node.isActive !== undefined ? String(node.isActive) : (node.active !== undefined ? String(node.active) : '');
          const groupKey = `${cls.reason}|${tn}|${st}|${activeFlag}`;
          const prev = skippedGroups.get(groupKey);
          if (prev) {
            prev.count++;
          } else if (skippedGroups.size < 12) {
            skippedGroups.set(groupKey, {
              reason: cls.reason,
              typename: tn,
              status: st,
              isActive: activeFlag,
              count: 1,
              keys: Object.keys(node).slice(0, 20),
            });
          }
        }
      }

      for (const [k, v] of Object.entries(node)) {
        if (!v || typeof v !== 'object') continue;
        const keyDate = /^\d{4}-\d{2}-\d{2}$/.test(k) ? k : '';
        const nextParent = keyDate
          ? (parentKey || 'calendar')
          : (PASSTHROUGH_WRAPPER_KEYS.has(k) && parentKey ? parentKey : k);
        walk(v, nextParent, depth + 1, keyDate || nextInherited);
      }
    }

    for (const p of (Array.isArray(payloads) ? payloads : [payloads])) {
      const data = p && typeof p === 'object' && 'body' in p ? p.body : p;
      walk(data, '', 0, '');
    }

    return {
      matchedCount,
      skippedCount,
      accountMapSize: accountMap.size,
      cardCounts,
      matchedSchemas: [...matchedKeySets],
      nestedKeyShapes,
      skipped: [...skippedGroups.values()],
    };
  }

  // Sanitized structure summary (keys & array lengths only, never raw values/tokens/PII)
  function summarizePayloadShapes(payloads) {
    function describe(v, depth) {
      if (v === null) return 'null';
      if (Array.isArray(v)) {
        return v.length ? `[${v.length}x ${describe(v[0], depth + 1)}]` : '[]';
      }
      if (typeof v === 'object') {
        if (depth >= 3) return `{${Object.keys(v).length} keys}`;
        const keys = Object.keys(v).slice(0, 12);
        return `{${keys.map((k) => `${k}:${describe(v[k], depth + 1)}`).join(',')}${Object.keys(v).length > 12 ? ',...' : ''}}`;
      }
      return typeof v;
    }
    return (Array.isArray(payloads) ? payloads : []).slice(0, 25).map((p) => ({
      url: p && p.url ? String(p.url).split('?')[0] : '',
      shape: describe(p && 'body' in p ? p.body : p, 0),
    }));
  }

  return {
    CADENCES,
    BADGE_PALETTE,
    PAYMENT_CARDS,
    normalizePaymentCard,
    cardMeta,
    inferPaymentCard,
    daysInMonth,
    formatIsoDate,
    parseIsoDate,
    toIsoDate,
    cleanMerchantName,
    parseAmount,
    formatAmount,
    normalizeCadence,
    cadenceLabel,
    colorForName,
    initials,
    slugify,
    normalizeSub,
    normalizeTransaction,
    mergeTransactions,
    normalizeStore,
    effectiveSub,
    daysInMonthForSub,
    occurrencesForMonth,
    mergeSync,
    extractFromJsonPayloads,
    extractFromDomItems,
    combineExtracted,
    enrichSubsFromTransactions,
    extractTransactionsFromJsonPayloads,
    extractTransactionsFromDom,
    combineTransactions,
    parseCsvRows,
    parseRocketMoneyCsv,
    inspectRecurringDiagnostics,
    summarizePayloadShapes,
  };
});
