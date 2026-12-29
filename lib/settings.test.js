const testRunner = require('node:test');
const assertUpdates = require('node:assert/strict');
const SettingsForUpdates = require('./settings');
testRunner('wheelZoom is on by default unless explicitly turned off', () => {
  assertUpdates.equal(SettingsForUpdates.defaults().wheelZoom, true);
  assertUpdates.equal(SettingsForUpdates.merge({}).wheelZoom, true);
  assertUpdates.equal(SettingsForUpdates.merge({ wheelZoom: false }).wheelZoom, false);
  assertUpdates.equal(SettingsForUpdates.merge({ wheelZoom: 'no' }).wheelZoom, true); // only a real false turns it off
});
testRunner('specialBookmarkBtn is on by default unless explicitly turned off', () => {
  assertUpdates.equal(SettingsForUpdates.defaults().specialBookmarkBtn, true);
  assertUpdates.equal(SettingsForUpdates.merge({}).specialBookmarkBtn, true);
  assertUpdates.equal(SettingsForUpdates.merge({ specialBookmarkBtn: false }).specialBookmarkBtn, false);
  assertUpdates.equal(SettingsForUpdates.merge({ specialBookmarkBtn: 'no' }).specialBookmarkBtn, true);
});
testRunner('hoverPlay is off unless it was explicitly turned on', () => {
  assertUpdates.equal(SettingsForUpdates.defaults().hoverPlay, false);
  assertUpdates.equal(SettingsForUpdates.merge({}).hoverPlay, false);
  assertUpdates.equal(SettingsForUpdates.merge({ hoverPlay: true }).hoverPlay, true);
  assertUpdates.equal(SettingsForUpdates.merge({ hoverPlay: 'yes' }).hoverPlay, false); // only a real true counts
});
testRunner('updates settings default on, and survive a round trip', () => {
  assertUpdates.deepEqual(SettingsForUpdates.defaults().updates, { auto: true, includePrerelease: true });
  assertUpdates.deepEqual(SettingsForUpdates.merge({}).updates, { auto: true, includePrerelease: true });
  assertUpdates.deepEqual(SettingsForUpdates.merge({ updates: { auto: false, includePrerelease: false } }).updates, { auto: false, includePrerelease: false });
  // anything else stays on, so a partial file doesn't silently disable checks
  assertUpdates.deepEqual(SettingsForUpdates.merge({ updates: { auto: 'yes' } }).updates, { auto: true, includePrerelease: true });
});

const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('./settings');

test('merge fills defaults and keeps known keys', () => {
  const m = S.merge({ sidebar: { width: 300 }, sources: { folders: [{ path: 'C:\\x', pinned: true }] } });
  assert.equal(m.sidebar.open, false);
  assert.equal(m.sidebar.tab, 'local');
  assert.equal(m.sidebar.width, 300);
  assert.deepEqual(m.sources.folders, [{ path: 'C:\\x', pinned: true, recent: false }]);
  assert.deepEqual(m.sources.playlists, []);
});
test('upsertRecentFolder keeps one recent row and never duplicates a pinned one', () => {
  let s = S.defaults();
  s = S.upsertRecentFolder(s, 'C:\\a');
  s = S.upsertRecentFolder(s, 'C:\\b');
  assert.deepEqual(s.sources.folders, [{ path: 'C:\\b', pinned: false, recent: true }]);
  s = S.pinFolder(s, 'C:\\b', true);
  s = S.upsertRecentFolder(s, 'C:\\b');
  assert.deepEqual(s.sources.folders, [{ path: 'C:\\b', pinned: true, recent: false }]);
});
test('removeFolder', () => {
  let s = S.pinFolder(S.defaults(), 'C:\\a', true);
  assert.equal(S.removeFolder(s, 'C:\\a').sources.folders.length, 0);
});
test('pauseOffscreen is on unless explicitly false', () => {
  assert.equal(S.merge({}).pauseOffscreen, true);
  assert.equal(S.merge({ pauseOffscreen: false }).pauseOffscreen, false);
});
test('cache settings: folder null by default, cap has a floor', () => {
  const m = S.merge({});
  assert.equal(m.cacheDir, null); assert.equal(m.cacheCapMB, 20480);
  assert.equal(S.merge({ cacheDir: 'D:\ozycache', cacheCapMB: 100 }).cacheDir, 'D:\ozycache');
  assert.equal(S.merge({ cacheCapMB: 100 }).cacheCapMB, 512);
  assert.equal(S.defaults().cacheCapMB, 20480);
});

test('ezPlay defaults off and only true turns it on', () => {
  assert.equal(S.merge({}).ezPlay, false);
  assert.equal(S.merge({ ezPlay: 'yes' }).ezPlay, false);
  assert.equal(S.merge({ ezPlay: true }).ezPlay, true);
});

test('load strip: off by default, height clamped', () => {
  assert.equal(S.merge({}).loadStrip, false);
  assert.equal(S.merge({}).loadStripH, 120);
  assert.equal(S.merge({ loadStripH: 10 }).loadStripH, 56);
  assert.equal(S.merge({ loadStripH: 9000 }).loadStripH, 400);
  assert.equal(S.merge({ loadStrip: true }).loadStrip, true);
});

test('tidySlack: default 0.25, 0 allowed, clamped to 0.5', () => {
  assert.equal(S.merge({}).tidySlack, 0.25);
  assert.equal(S.merge({ tidySlack: 0 }).tidySlack, 0);
  assert.equal(S.merge({ tidySlack: 2 }).tidySlack, 0.5);
  assert.equal(S.merge({ tidySlack: -1 }).tidySlack, 0);
  assert.equal(S.merge({ tidySlack: null }).tidySlack, 0.25);
  assert.equal(S.merge({ tidySlack: 'lots' }).tidySlack, 0.25);
});

test('viewLiveCap: 12 by default, kept between 4 and 100 (Scott, 2026-10-20: the ceiling is his call)', () => {
  assert.equal(S.merge({}).viewLiveCap, 12);
  assert.equal(S.merge({ viewLiveCap: 2 }).viewLiveCap, 4);
  assert.equal(S.merge({ viewLiveCap: 500 }).viewLiveCap, 100);
  assert.equal(S.merge({ viewLiveCap: 100 }).viewLiveCap, 100);
  assert.equal(S.merge({ viewLiveCap: 20 }).viewLiveCap, 20);
  assert.equal(S.merge({ viewLiveCap: 'many' }).viewLiveCap, 12);
  assert.equal(S.merge({ viewLiveCap: 9.6 }).viewLiveCap, 10);
});

test('recentSessions: default empty, junk dropped, capped at 10', () => {
  assert.deepEqual(S.merge({}).recentSessions, []);
  assert.deepEqual(S.defaults().recentSessions, []);
  const m = S.merge({ recentSessions: [{ path: 'a', openedAt: 'x' }, { nope: 1 }, 'str', ...Array.from({ length: 12 }, (_, i) => ({ path: String(i), openedAt: i }))] });
  assert.equal(m.recentSessions.length, 10);
  assert.deepEqual(m.recentSessions[0], { path: 'a', openedAt: 0 });
});
test('the sidebar remembers the Favorites tab; an unknown tab falls back to Local', () => {
  assert.equal(S.merge({ sidebar: { tab: 'fav' } }).sidebar.tab, 'fav');
  assert.equal(S.merge({ sidebar: { tab: 'web' } }).sidebar.tab, 'web');
  assert.equal(S.merge({ sidebar: { tab: 'nonsense' } }).sidebar.tab, 'local');
});

test('favorites keep playing out of view: on by default at 3 %, level clamped', () => {
  assert.equal(S.merge({}).favKeepPlaying, true);
  assert.equal(S.merge({}).favQuiet, 0.03);
  assert.equal(S.merge({ favKeepPlaying: false }).favKeepPlaying, false);
  assert.equal(S.merge({ favQuiet: 0.1 }).favQuiet, 0.1);
  assert.equal(S.merge({ favQuiet: 5 }).favQuiet, 0.25);
  assert.equal(S.merge({ favQuiet: -1 }).favQuiet, 0);
  assert.equal(S.merge({ favQuiet: 'x' }).favQuiet, 0.03);
});

testRunner('Push neighbours is off unless it was explicitly turned on (2026-11-19)', () => {
  assertUpdates.equal(SettingsForUpdates.defaults().pushNeighbours, false);
  assertUpdates.equal(SettingsForUpdates.merge({}).pushNeighbours, false);
  assertUpdates.equal(SettingsForUpdates.merge({ pushNeighbours: true }).pushNeighbours, true);
  assertUpdates.equal(SettingsForUpdates.merge({ pushNeighbours: 'yes' }).pushNeighbours, false);
});
