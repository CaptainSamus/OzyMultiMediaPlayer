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

  function normalizeCadence(raw) {
    if (!raw) return 'monthly';
    const s = String(raw).trim().toLowerCase().replace(/[\s_-]+/g, '');
    if (!s) return 'monthly';
    if (s.includes('biweek') || s.includes('every2week') || s.includes('twoweek') || s === 'fortnight' || s === 'semimonth' || s === 'twiceamonth') {
      return 'biweekly';
    }
    if (s.includes('week')) return 'weekly';
    if (s.includes('quarter') || s.includes('every3month') || s.includes('threemonth')) return 'quarterly';
    if (s.includes('year') || s.includes('annual')) return 'yearly';
    if (s.includes('once') || s.includes('onetime') || s === 'single') return 'once';
    return 'monthly';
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
    return {
      id,
      name,
      amount,
      date,
      iconUrl: cleanIconUrl(raw.iconUrl),
      iconDataUrl: cleanDataUrl(raw.iconDataUrl),
      category: typeof raw.category === 'string' ? raw.category.trim().slice(0, 60) : '',
    };
  }

  function mergeTransactions(existingTxs, incomingTxs, cap = 300) {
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

  const STORE_VERSION = 2;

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
    const transactions = mergeTransactions([], r.transactions, 300);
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
    return {
      ...sub,
      displayName: name,
      displayAmount: amount,
      displayCadence: cadence,
      displayDay: dayOfMonth,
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

      const prev = prevById.get(inc.id) || prevByKey.get(`${slugify(inc.name)}|${inc.cadence}`);
      if (prev) {
        const mergedDates = uniqueSortedDates([...(prev.occurrences || []), ...(inc.occurrences || [])]).slice(-36);
        mergedRm.push({
          ...inc,
          occurrences: mergedDates,
          iconDataUrl: inc.iconDataUrl || (prev.iconUrl && prev.iconUrl === inc.iconUrl ? prev.iconDataUrl : (inc.iconUrl ? '' : prev.iconDataUrl)),
          hidden: prev.hidden,
          customName: prev.customName,
          customAmount: prev.customAmount,
          customDayOfMonth: prev.customDayOfMonth,
          customCadence: prev.customCadence,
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
    'nextExpectedDate', 'next_expected_date', 'dueDate', 'due_date', 'expectedDate', 'expected_date',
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
    'period', 'periodicity', 'schedule', 'repeatInterval', 'repeat_interval',
    'recurrenceType', 'recurrence_type', 'frequencyType', 'frequency_type', 'billFrequency', 'bill_frequency',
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
      const arr = obj[arrKey];
      if (!Array.isArray(arr)) continue;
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
    if (/^(?:Subscription|RecurringTransaction|RecurringBill|RecurringItem|Bill|UpcomingBill)$/i.test(tn)) return true;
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

  function extractCadenceFromObj(obj) {
    const direct = firstPresent(obj, CADENCE_KEYS);
    if (typeof direct === 'string' && direct.trim()) return normalizeCadence(direct);
    if (direct && typeof direct === 'object') {
      const nested = firstString(direct, ['frequency', 'cadence', 'interval', 'period', 'type', 'unit']);
      if (nested) return normalizeCadence(nested);
    }
    for (const nk of ['schedule', 'recurrence', 'rule']) {
      const sub = obj[nk];
      if (sub && typeof sub === 'object') {
        const nested = firstString(sub, [...CADENCE_KEYS, 'type', 'unit']);
        if (nested) return normalizeCadence(nested);
      }
    }
    return 'monthly';
  }

  function looksLikeRecurringRecord(obj, parentKey = '', inheritedDate = '') {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (isInactiveRecord(obj)) return false;
    const name = extractNameFromObj(obj);
    if (!name || name.length > 100) return false;
    // Skip non-subscription entities (accounts, users, categories, banks, and plain one-off transactions)
    const typeStr = String(obj.__typename || obj.type || obj.kind || '').toLowerCase();
    if (/^(account|bankaccount|institution|user|profile|category|budget|goal|networth|notification|card|creditcard|transaction|banktransaction|postedtransaction|pendingtransaction|plaidtransaction)$/.test(typeStr)) return false;
    const rawId = String(firstPresent(obj, ID_KEYS) || '').trim();
    if (/^VHJhbnNhY3Rpb24/.test(rawId)) return false; // Relay base64 "Transaction..."
    if (/account|institution|bank|card/i.test(parentKey) && !/recurring|subscrip|bill/i.test(parentKey)) return false;
    if (/^transactions?$/i.test(parentKey) && obj.isRecurring !== true && obj.is_recurring !== true && !firstPresent(obj, CADENCE_KEYS)) return false;

    const dateInfo = extractDatesFromObj(obj, inheritedDate);
    const hasDate = !!dateInfo.primary || dateInfo.explicitDay !== null;
    if (!hasDate) return false;

    const hasRecurringHint = RECURRING_HINT_KEYS.some((k) => {
      const v = obj[k];
      if (v === undefined || v === null || v === '' || v === false) return false;
      return true;
    });
    const parentLooksRecurring = /recurring|subscrip|bill|upcoming|calendar|scheduled|charge/i.test(parentKey);
    const hasAmount = extractAmountFromObj(obj).amount !== null;

    if (hasRecurringHint) return true;
    if (parentLooksRecurring && (hasAmount || !!extractIconFromObj(obj))) return true;
    return false;
  }

  function recordToSub(obj, inheritedDate = '') {
    const name = extractNameFromObj(obj);
    if (!name) return null;
    const rawId = firstPresent(obj, ID_KEYS);
    const cadence = extractCadenceFromObj(obj);
    const amtInfo = extractAmountFromObj(obj);
    const iconUrl = extractIconFromObj(obj);
    const { primary, occurrences, explicitDay } = extractDatesFromObj(obj, inheritedDate);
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
        if (!existing.anchorDate && s.anchorDate) {
          existing.anchorDate = s.anchorDate;
          const p = parseIsoDate(s.anchorDate);
          if (p) existing.dayOfMonth = p.day;
        }
      }
    }
    return [...map.values()];
  }

  function extractFromJsonPayloads(payloads) {
    const found = [];
    const visited = new WeakSet();

    function walk(node, parentKey, depth, inheritedDate) {
      if (!node || typeof node !== 'object' || depth > 12) return;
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
        const sub = recordToSub(node, inheritedDate);
        if (sub) found.push(sub);
      }

      for (const [k, v] of Object.entries(node)) {
        if (!v || typeof v !== 'object') continue;
        // If the object key itself is an ISO date (e.g. { "2026-12-05": [...] }), pass it down!
        const keyDate = /^\d{4}-\d{2}-\d{2}$/.test(k) ? k : '';
        walk(v, keyDate ? (parentKey || 'calendar') : k, depth + 1, keyDate || nextInherited);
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

  function extractFromDomItems(domItems, refDate = new Date()) {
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
      }, 'rm');
      if (sub) out.push(sub);
    }
    return dedupeAndCombineSubs(out);
  }

  function combineExtracted(jsonSubs, domSubs) {
    const jList = Array.isArray(jsonSubs) ? jsonSubs.filter(Boolean) : [];
    const dList = Array.isArray(domSubs) ? domSubs.filter(Boolean) : [];

    // When JSON extraction succeeded, trust JSON as the authoritative subscription list and only
    // borrow missing icons/dates from DOM matches (so bank logos in the DOM never pollute the calendar).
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
        if (d.occurrences && d.occurrences.length) {
          cur.occurrences = uniqueSortedDates([...(cur.occurrences || []), ...d.occurrences]);
        }
      }
      return [...byName.values()];
    }

    return dList;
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

    function walk(node, parentKey, depth) {
      if (!node || typeof node !== 'object' || depth > 12) return;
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
        const tx = normalizeTransaction({
          id: rawId ? `tx-${String(rawId).trim()}` : '',
          name,
          amount,
          date,
          iconUrl: extractIconFromObj(node),
          category: cat,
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

  function extractTransactionsFromDom(domItems, refDate = new Date()) {
    const out = [];
    for (const raw of (Array.isArray(domItems) ? domItems : [])) {
      if (!raw || typeof raw !== 'object') continue;
      const date = toIsoDate(raw.date, refDate);
      if (!date) continue;
      const tx = normalizeTransaction({
        name: raw.name,
        amount: raw.amount,
        date,
        iconUrl: raw.iconUrl,
        iconDataUrl: raw.iconDataUrl,
        category: raw.category,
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
      };
    });
    return mergeTransactions([], fixed, 300);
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
    extractTransactionsFromJsonPayloads,
    extractTransactionsFromDom,
    combineTransactions,
    summarizePayloadShapes,
  };
});
