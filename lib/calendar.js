// Wiki-style monthly calendar frames on the infinite board: exact Gregorian weekday alignment
// (4, 5, or 6 week rows per month), cell geometry for hit-testing, and Neat Stack layout inside
// day cells. Pure, no DOM — covered by lib/calendar.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Calendar = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const MONTH_NAMES = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  const DAY_NAMES_SUN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const DAY_NAMES_MON = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  // Vertical proportions in "day-cell height" units so CSS and hit-testing match identically
  // at every zoom level and resize, and 4/5/6-week months share the same cell height.
  const HEADER_UNITS = 0.42;
  const DOW_UNITS = 0.26;
  const DAY_NUM_FRAC = 0.22; // top strip inside each day cell reserved for the day number

  const MIN_YEAR = 1900;
  const MAX_YEAR = 2100;
  const DEFAULT_CELL_W = 180;
  const DEFAULT_CELL_H = 150;
  const THEMES = ['auto', 'dark', 'light', 'custom'];
  const DEFAULT_CUSTOM_COLORS = {
    bg: '#ffffff',
    head: '#e8eef7',
    text: '#161b22',
    border: '#64748b',
    accent: '#2563eb',
  };

  function cleanHex(v, fallback) {
    if (typeof v !== 'string') return fallback;
    const s = v.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
    if (/^#[0-9a-fA-F]{3}$/.test(s)) {
      return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
    }
    return fallback;
  }

  function hexToRgb(hex) {
    const h = cleanHex(hex, '#000000');
    return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  }

  function mixHex(a, b, t) {
    const ra = hexToRgb(a), rb = hexToRgb(b);
    const k = Math.max(0, Math.min(1, Number(t) || 0));
    const ch = (i) => Math.round(ra[i] + (rb[i] - ra[i]) * k).toString(16).padStart(2, '0');
    return `#${ch(0)}${ch(1)}${ch(2)}`;
  }

  function hexAlpha(hex, a) {
    const [r, g, b] = hexToRgb(hex);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  function normalizeColors(raw) {
    const c = raw && typeof raw === 'object' ? raw : {};
    return {
      bg: cleanHex(c.bg, DEFAULT_CUSTOM_COLORS.bg),
      head: cleanHex(c.head, DEFAULT_CUSTOM_COLORS.head),
      text: cleanHex(c.text, DEFAULT_CUSTOM_COLORS.text),
      border: cleanHex(c.border, DEFAULT_CUSTOM_COLORS.border),
      accent: cleanHex(c.accent, DEFAULT_CUSTOM_COLORS.accent),
    };
  }

  function customPalette(rawColors) {
    const c = normalizeColors(rawColors);
    const [r, g, b] = hexToRgb(c.bg);
    const isLightBg = (0.299 * r + 0.587 * g + 0.114 * b) > 140;
    const shade = isLightBg ? '#000000' : '#ffffff';
    return {
      '--cal-bg': c.bg,
      '--cal-head-bg': c.head,
      '--cal-dow-bg': mixHex(c.head, c.bg, 0.45),
      '--cal-weekend-bg': mixHex(c.bg, shade, isLightBg ? 0.035 : 0.045),
      '--cal-empty-bg': mixHex(c.bg, shade, isLightBg ? 0.075 : 0.08),
      '--cal-border': c.border,
      '--cal-outer-border': mixHex(c.border, c.text, 0.35),
      '--cal-text': c.text,
      '--cal-muted': mixHex(c.text, c.bg, 0.36),
      '--cal-today-num': c.accent,
      '--cal-today-bg': hexAlpha(c.accent, isLightBg ? 0.12 : 0.18),
      '--cal-btn-bg': hexAlpha(c.text, 0.09),
      '--cal-btn-hover': hexAlpha(c.text, 0.18),
      '--cal-mode-on': hexAlpha(c.accent, 0.24),
    };
  }

  function clampInt(v, lo, hi, fallback) {
    const n = Math.trunc(Number(v));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  function normalize(raw, now = new Date()) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const defYear = now instanceof Date && isFinite(now.getTime()) ? now.getFullYear() : 2026;
    const defMonth = now instanceof Date && isFinite(now.getTime()) ? now.getMonth() + 1 : 1;
    const year = clampInt(r.year, MIN_YEAR, MAX_YEAR, defYear);
    const month = clampInt(r.month, 1, 12, defMonth);
    const weekStart = r.weekStart === 1 ? 1 : 0;
    const stackMode = r.stackMode === 'stack' ? 'stack' : 'free';
    const gridResist = r.gridResist !== false;
    const showSubscriptions = r.showSubscriptions !== false;
    const theme = THEMES.includes(r.theme) ? r.theme : 'auto';
    const customColors = (r.customColors && typeof r.customColors === 'object') || theme === 'custom'
      ? normalizeColors(r.customColors)
      : null;
    return { year, month, weekStart, stackMode, gridResist, showSubscriptions, theme, customColors };
  }

  function clone(cal) {
    return {
      year: cal.year,
      month: cal.month,
      weekStart: cal.weekStart,
      stackMode: cal.stackMode,
      gridResist: cal.gridResist !== false,
      showSubscriptions: cal.showSubscriptions !== false,
      theme: THEMES.includes(cal.theme) ? cal.theme : 'auto',
      customColors: cal.customColors ? normalizeColors(cal.customColors) : null,
    };
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  // 0..6 column index of day 1, relative to weekStart (0 = Sun, 1 = Mon)
  function firstWeekday(year, month, weekStart = 0) {
    const dow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return (dow - (weekStart === 1 ? 1 : 0) + 7) % 7;
  }

  function stepMonth(year, month, delta) {
    const total = (year * 12 + (month - 1)) + Math.trunc(Number(delta) || 0);
    const y = Math.floor(total / 12);
    const m = ((total % 12) + 12) % 12 + 1;
    return { year: clampInt(y, MIN_YEAR, MAX_YEAR, year), month: m };
  }

  function monthGrid(year, month, weekStart = 0) {
    const ws = weekStart === 1 ? 1 : 0;
    const first = firstWeekday(year, month, ws);
    const count = daysInMonth(year, month);
    const weeks = Math.ceil((first + count) / 7);
    const cells = [];
    for (let i = 0; i < weeks * 7; i++) {
      const row = Math.floor(i / 7);
      const col = i % 7;
      const dayNum = i - first + 1;
      const day = dayNum >= 1 && dayNum <= count ? dayNum : null;
      const realDow = (col + ws) % 7; // 0 = Sun, 6 = Sat
      cells.push({ row, col, day, isWeekend: realDow === 0 || realDow === 6 });
    }
    return {
      year,
      month,
      weekStart: ws,
      monthName: MONTH_NAMES[month - 1] || '',
      dayNames: ws === 1 ? DAY_NAMES_MON : DAY_NAMES_SUN,
      firstWeekday: first,
      daysInMonth: count,
      weeks,
      cells,
    };
  }

  function defaultSize(year, month, weekStart = 0, cellW = DEFAULT_CELL_W, cellH = DEFAULT_CELL_H) {
    const weeks = monthGrid(year, month, weekStart).weeks;
    return {
      w: Math.round(7 * cellW),
      h: Math.round((HEADER_UNITS + DOW_UNITS + weeks) * cellH),
    };
  }

  function metrics(cal, board) {
    const grid = monthGrid(cal.year, cal.month, cal.weekStart);
    const totalUnits = HEADER_UNITS + DOW_UNITS + grid.weeks;
    const unitH = board.h / totalUnits;
    const headerH = HEADER_UNITS * unitH;
    const dowH = DOW_UNITS * unitH;
    const gridX = board.x;
    const gridY = board.y + headerH + dowH;
    const gridW = board.w;
    const gridH = board.h - headerH - dowH;
    return {
      weeks: grid.weeks,
      totalUnits,
      unitH,
      headerH,
      dowH,
      headerPct: (HEADER_UNITS / totalUnits) * 100,
      dowPct: (DOW_UNITS / totalUnits) * 100,
      gridPct: (grid.weeks / totalUnits) * 100,
      gridX,
      gridY,
      gridW,
      gridH,
      cellW: gridW / 7,
      cellH: gridH / grid.weeks,
    };
  }

  function cellRect(cal, board, day) {
    const grid = monthGrid(cal.year, cal.month, cal.weekStart);
    if (!Number.isInteger(day) || day < 1 || day > grid.daysInMonth) return null;
    const m = metrics(cal, board);
    const idx = grid.firstWeekday + (day - 1);
    const row = Math.floor(idx / 7);
    const col = idx % 7;
    const x = m.gridX + col * m.cellW;
    const y = m.gridY + row * m.cellH;
    const bodyY = y + m.cellH * DAY_NUM_FRAC;
    return {
      day,
      row,
      col,
      x,
      y,
      w: m.cellW,
      h: m.cellH,
      bodyY,
      bodyH: m.cellH * (1 - DAY_NUM_FRAC),
    };
  }

  function cellAt(cal, board, px, py) {
    const m = metrics(cal, board);
    if (px < m.gridX || px >= m.gridX + m.gridW || py < m.gridY || py >= m.gridY + m.gridH) return null;
    const col = Math.min(6, Math.max(0, Math.floor((px - m.gridX) / m.cellW)));
    const row = Math.min(m.weeks - 1, Math.max(0, Math.floor((py - m.gridY) / m.cellH)));
    const grid = monthGrid(cal.year, cal.month, cal.weekStart);
    const cell = grid.cells[row * 7 + col];
    if (!cell || cell.day === null) return null;
    return cellRect(cal, board, cell.day);
  }

  // Neat Stack layout: place a day's tiles top-to-bottom inside the cell's body area.
  // items: [{ id, w, h, y, aspect, freeAspect }]
  function stackLayout(cell, items) {
    if (!cell || !Array.isArray(items) || !items.length) return [];
    const padX = Math.max(4, cell.w * 0.05);
    const padY = Math.max(3, cell.h * 0.03);
    const gap = Math.max(4, cell.h * 0.04);
    const innerW = Math.max(24, cell.w - padX * 2);
    const maxMediaH = Math.max(32, cell.bodyH * 0.65);

    const ordered = items.slice().sort((a, b) => (a.y - b.y));
    let curY = cell.bodyY + padY;
    const out = [];
    for (const it of ordered) {
      let w = innerW;
      let h = Number(it.h) > 0 ? Number(it.h) : 40;
      if (!it.freeAspect && Number(it.aspect) > 0) {
        h = w / it.aspect;
        if (h > maxMediaH) {
          h = maxMediaH;
          w = h * it.aspect;
        }
      }
      const x = cell.x + (cell.w - w) / 2;
      out.push({ id: it.id, x, y: curY, w, h });
      curY += h + gap;
    }
    return out;
  }

  // Slight tactile resistance against a calendar's day-cell grid lines while dragging a tile.
  // Catches left/right edges on vertical day dividers and top/bottom edges on week dividers
  // (plus top edge just below the day number) when within `threshold` canvas units.
  function gridResistRect(cal, board, rect, threshold) {
    if (!cal || cal.gridResist === false || !board || !rect || !(threshold > 0)) {
      return { x: rect.x, y: rect.y, snapX: null, snapY: null };
    }
    const m = metrics(cal, board);
    const gx0 = m.gridX, gx1 = m.gridX + m.gridW;
    const gy0 = m.gridY, gy1 = m.gridY + m.gridH;
    // Only resist while the dragged box overlaps (or touches within threshold of) the day grid
    if (rect.x + rect.w < gx0 - threshold || rect.x > gx1 + threshold ||
        rect.y + rect.h < gy0 - threshold || rect.y > gy1 + threshold) {
      return { x: rect.x, y: rect.y, snapX: null, snapY: null };
    }
    const tx = Math.min(threshold, m.cellW * 0.22);
    const ty = Math.min(threshold, m.cellH * 0.22);

    let bestDx = Infinity, outX = rect.x, snapX = null;
    for (let c = 0; c <= 7; c++) {
      const lx = gx0 + c * m.cellW;
      const dL = Math.abs(rect.x - lx);
      if (dL <= tx && dL < bestDx) { bestDx = dL; outX = lx; snapX = lx; }
      const dR = Math.abs((rect.x + rect.w) - lx);
      if (dR <= tx && dR < bestDx) { bestDx = dR; outX = lx - rect.w; snapX = lx; }
    }

    let bestDy = Infinity, outY = rect.y, snapY = null;
    for (let r = 0; r <= m.weeks; r++) {
      const ly = gy0 + r * m.cellH;
      const dT = Math.abs(rect.y - ly);
      if (dT <= ty && dT < bestDy) { bestDy = dT; outY = ly; snapY = ly; }
      const dB = Math.abs((rect.y + rect.h) - ly);
      if (dB <= ty && dB < bestDy) { bestDy = dB; outY = ly - rect.h; snapY = ly; }
      // DISABLED (Mark, 2026-12-04): invisible mid-cell day-number line made dragging sticky notes inside day boxes feel trippy
      // if (r < m.weeks) {
      //   const bodyY = ly + m.cellH * DAY_NUM_FRAC;
      //   const dBody = Math.abs(rect.y - bodyY);
      //   if (dBody <= ty * 0.8 && dBody < bestDy) { bestDy = dBody; outY = bodyY; snapY = bodyY; }
      // }
    }

    return { x: outX, y: outY, snapX, snapY };
  }

  function title(cal) {
    const name = MONTH_NAMES[(cal.month || 1) - 1] || 'Month';
    return `${name} ${cal.year}`;
  }

  function summary(cal) {
    return `${title(cal)} (Calendar)`;
  }

  return {
    MONTH_NAMES,
    DAY_NAMES_SUN,
    DAY_NAMES_MON,
    HEADER_UNITS,
    DOW_UNITS,
    DAY_NUM_FRAC,
    DEFAULT_CELL_W,
    DEFAULT_CELL_H,
    THEMES,
    DEFAULT_CUSTOM_COLORS,
    normalizeColors,
    customPalette,
    normalize,
    clone,
    daysInMonth,
    firstWeekday,
    stepMonth,
    monthGrid,
    defaultSize,
    metrics,
    cellRect,
    cellAt,
    stackLayout,
    gridResistRect,
    title,
    summary,
  };
});
