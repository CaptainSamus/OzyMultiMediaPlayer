const test = require('node:test');
const assert = require('node:assert/strict');
const Calendar = require('./calendar.js');

test('daysInMonth handles 28, 29, 30, 31 and leap-year century rules', () => {
  assert.equal(Calendar.daysInMonth(2026, 2), 28);
  assert.equal(Calendar.daysInMonth(2024, 2), 29);
  assert.equal(Calendar.daysInMonth(2028, 2), 29);
  assert.equal(Calendar.daysInMonth(2000, 2), 29); // divisible by 400
  assert.equal(Calendar.daysInMonth(1900, 2), 28); // century not divisible by 400
  assert.equal(Calendar.daysInMonth(2100, 2), 28);
  assert.equal(Calendar.daysInMonth(2026, 11), 30);
  assert.equal(Calendar.daysInMonth(2026, 12), 31);
});

test('monthGrid produces accurate 4, 5, and 6-week shapes (Sun-Sat)', () => {
  // Feb 2026: Feb 1 is Sunday, 28 days -> exactly 4 rows!
  const feb26 = Calendar.monthGrid(2026, 2, 0);
  assert.equal(feb26.firstWeekday, 0);
  assert.equal(feb26.daysInMonth, 28);
  assert.equal(feb26.weeks, 4);
  assert.equal(feb26.cells.length, 28);
  assert.equal(feb26.cells[0].day, 1);
  assert.equal(feb26.cells[27].day, 28);

  // Nov 2026: Nov 1 is Sunday, 30 days -> 5 rows
  const nov26 = Calendar.monthGrid(2026, 11, 0);
  assert.equal(nov26.firstWeekday, 0);
  assert.equal(nov26.weeks, 5);
  assert.equal(nov26.cells[29].day, 30);
  assert.equal(nov26.cells[30].day, null);

  // Aug 2026: Aug 1 is Saturday (col 6), 31 days -> 6 rows!
  const aug26 = Calendar.monthGrid(2026, 8, 0);
  assert.equal(aug26.firstWeekday, 6);
  assert.equal(aug26.weeks, 6);
  assert.equal(aug26.cells[0].day, null);
  assert.equal(aug26.cells[6].day, 1);
  assert.equal(aug26.cells[36].day, 31);
  assert.equal(aug26.cells[41].day, null);
});

test('monthGrid respects Monday weekStart and still marks Sat/Sun as weekends', () => {
  // Feb 2026: Feb 1 is Sunday -> in Mon-Sun view, Sunday is col 6, so Feb 2026 takes 5 rows!
  const feb26Mon = Calendar.monthGrid(2026, 2, 1);
  assert.equal(feb26Mon.firstWeekday, 6);
  assert.equal(feb26Mon.weeks, 5);
  assert.deepEqual(feb26Mon.dayNames, ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
  assert.equal(feb26Mon.cells[5].isWeekend, true); // Sat
  assert.equal(feb26Mon.cells[6].isWeekend, true); // Sun (Feb 1)
  assert.equal(feb26Mon.cells[0].isWeekend, false); // Mon
});

test('stepMonth wraps cleanly across year boundaries', () => {
  assert.deepEqual(Calendar.stepMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(Calendar.stepMonth(2026, 1, -1), { year: 2025, month: 12 });
  assert.deepEqual(Calendar.stepMonth(2026, 11, 3), { year: 2027, month: 2 });
});

test('defaultSize keeps cell height consistent across 4, 5, and 6-week months', () => {
  const s4 = Calendar.defaultSize(2026, 2, 0, 180, 150);
  const s5 = Calendar.defaultSize(2026, 11, 0, 180, 150);
  const s6 = Calendar.defaultSize(2026, 8, 0, 180, 150);
  assert.equal(s4.w, s5.w);
  assert.equal(s5.w, s6.w);
  assert.equal(s5.h - s4.h, 150);
  assert.equal(s6.h - s5.h, 150);
});

test('cellAt and cellRect agree and ignore header and out-of-month cells', () => {
  const cal = Calendar.normalize({ year: 2026, month: 8, weekStart: 0 }); // Aug 1 is Sat (col 6)
  const size = Calendar.defaultSize(2026, 8, 0, 180, 150);
  const board = { x: 100, y: 200, w: size.w, h: size.h };

  // Point in header -> null
  assert.equal(Calendar.cellAt(cal, board, 150, 210), null);

  // Top-left cell (row 0, col 0) is empty in Aug 2026 -> null
  const m = Calendar.metrics(cal, board);
  assert.equal(Calendar.cellAt(cal, board, m.gridX + 20, m.gridY + 20), null);

  // Day 1 is row 0, col 6
  const r1 = Calendar.cellRect(cal, board, 1);
  assert.equal(r1.row, 0);
  assert.equal(r1.col, 6);
  const hit1 = Calendar.cellAt(cal, board, r1.x + r1.w / 2, r1.y + r1.h / 2);
  assert.equal(hit1.day, 1);

  // Day 31 is row 5, col 1
  const r31 = Calendar.cellRect(cal, board, 31);
  assert.equal(r31.row, 5);
  assert.equal(r31.col, 1);
  const hit31 = Calendar.cellAt(cal, board, r31.x + 10, r31.y + 10);
  assert.equal(hit31.day, 31);
});

test('stackLayout stacks tiles top-to-bottom below the day number and preserves media aspect', () => {
  const cal = Calendar.normalize({ year: 2026, month: 11, weekStart: 0 });
  const size = Calendar.defaultSize(2026, 11, 0, 200, 160);
  const board = { x: 0, y: 0, w: size.w, h: size.h };
  const cell = Calendar.cellRect(cal, board, 15);

  const placed = Calendar.stackLayout(cell, [
    { id: 'b', w: 100, h: 40, y: 500, aspect: null, freeAspect: true },
    { id: 'a', w: 120, h: 30, y: 100, aspect: null, freeAspect: true },
    { id: 'img', w: 400, h: 200, y: 900, aspect: 2, freeAspect: false },
  ]);

  assert.deepEqual(placed.map((p) => p.id), ['a', 'b', 'img']);
  assert.ok(placed[0].y >= cell.bodyY);
  assert.ok(placed[1].y > placed[0].y + placed[0].h);
  assert.ok(placed[2].y > placed[1].y + placed[1].h);
  assert.ok(Math.abs(placed[2].w / placed[2].h - 2) < 0.01);
});

test('normalize clamps bad values and defaults cleanly', () => {
  const n = Calendar.normalize({ year: 'nope', month: 99, weekStart: 5, stackMode: 'weird', theme: 'bogus' }, new Date(2026, 10, 30));
  assert.deepEqual(n, { year: 2026, month: 12, weekStart: 0, stackMode: 'free', gridResist: true, showSubscriptions: true, theme: 'auto', customColors: null });
  assert.equal(Calendar.normalize({ gridResist: false }).gridResist, false);
  assert.equal(Calendar.normalize({ showSubscriptions: false }).showSubscriptions, false);
  assert.equal(Calendar.normalize({ theme: 'light' }).theme, 'light');
  const cust = Calendar.normalize({ theme: 'custom', customColors: { bg: '#fff', head: '#112233' } });
  assert.equal(cust.theme, 'custom');
  assert.equal(cust.customColors.bg, '#ffffff');
  assert.equal(cust.customColors.head, '#112233');
  const pal = Calendar.customPalette(cust.customColors);
  assert.equal(pal['--cal-bg'], '#ffffff');
  assert.equal(pal['--cal-head-bg'], '#112233');
});

test('gridResistRect catches edges near day dividers and releases past threshold', () => {
  const cal = Calendar.normalize({ year: 2026, month: 11, weekStart: 0, gridResist: true });
  const size = Calendar.defaultSize(2026, 11, 0, 200, 160);
  const board = { x: 0, y: 0, w: size.w, h: size.h };
  const m = Calendar.metrics(cal, board);

  // Tile left edge 8px past column 2 divider (x = 400) -> catches at 400
  const caught = Calendar.gridResistRect(cal, board, { x: 408, y: m.gridY + 50, w: 120, h: 60 }, 16);
  assert.equal(caught.x, 400);
  assert.equal(caught.snapX, 400);

  // Tile left edge 30px past column 2 divider -> breaks free
  const free = Calendar.gridResistRect(cal, board, { x: 430, y: m.gridY + 50, w: 120, h: 60 }, 16);
  assert.equal(free.x, 430);
  assert.equal(free.snapX, null);

  // Disabled gridResist -> passes straight through
  const off = Calendar.gridResistRect({ ...cal, gridResist: false }, board, { x: 408, y: m.gridY + 50, w: 120, h: 60 }, 16);
  assert.equal(off.x, 408);
  assert.equal(off.snapX, null);
});
