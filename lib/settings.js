// Shape and pure updates for userData/settings.json (global, not per session).
const Settings = {
  defaults() { return { sidebar: { open: false, width: 300, tab: 'local' }, sources: { folders: [], playlists: [] }, updates: { auto: true, includePrerelease: true }, wheelZoom: true, specialBookmarkBtn: true, hoverPlay: false, ezPlay: false,
    pauseOffscreen: true,
    favKeepPlaying: true,
    favQuiet: 0.03,
    cacheDir: null,
    cacheCapMB: 20480,
    loadStrip: false,
    loadStripH: 120,
    tidySlack: 0.25,
    viewLiveCap: 12,
    recentSessions: [],
    pushNeighbours: false,
  }; },
  merge(saved) {
    const d = Settings.defaults();
    const s = saved && typeof saved === 'object' ? saved : {};
    const sb = s.sidebar || {};
    const src = s.sources || {};
    const up = s.updates || {};
    return {
      // the update check is the only network call the app makes on its own; both can be turned off
      updates: { auto: up.auto !== false, includePrerelease: up.includePrerelease !== false },
      // wheel zooms instead of scrolling / panning (on by default: standard for infinite board; right-click the board or App menu to toggle)
      wheelZoom: s.wheelZoom !== false,
      // dedicated special glowing bookmark button on video overlays (on by default; App menu toggles it off)
      specialBookmarkBtn: s.specialBookmarkBtn !== false,
      // moving or resizing pushes the neighbours aside (off by default, 2026-11-19: what you move
      // stops against what it meets and nothing else moves)
      pushNeighbours: s.pushNeighbours === true,
      // videos play only while the cursor rests on them (off by default: it changes playback)
      hoverPlay: s.hoverPlay === true,
      // a video scrolled or panned out of view stops decoding until it is back (on by default)
      pauseOffscreen: s.pauseOffscreen !== false,
      // a playing favorite keeps playing out of sight, turned down to favQuiet (Mark, 2026-11-05: on
      // by default; favQuiet is a share of full volume, 0 to 0.25, 3 % unless set)
      favKeepPlaying: s.favKeepPlaying !== false,
      favQuiet: typeof s.favQuiet === 'number' && Number.isFinite(s.favQuiet) ? Math.min(0.25, Math.max(0, s.favQuiet)) : d.favQuiet,
      // where playable and smaller copies are kept (null = the app's own data folder), and how big that may grow
      cacheDir: typeof s.cacheDir === 'string' && s.cacheDir ? s.cacheDir : null,
      cacheCapMB: Math.max(512, Number(s.cacheCapMB) || d.cacheCapMB),
      // a click anywhere on a tile that is not a control plays or pauses it (off by default)
      ezPlay: s.ezPlay === true,
      // how many local videos an extra view window may decode at once; the rest show a still of
      // their frame. The main window has no cap (Scott, 2026-10-20), only stills for tiny tiles.
      viewLiveCap: Number.isFinite(Number(s.viewLiveCap)) && s.viewLiveCap !== null && s.viewLiveCap !== '' ? Math.min(100, Math.max(4, Math.round(Number(s.viewLiveCap)))) : d.viewLiveCap,
      // the docked load strip (live memory and CPU bars) and the height it was dragged to
      loadStrip: s.loadStrip === true,
      loadStripH: Math.min(400, Math.max(56, Number(s.loadStripH) || d.loadStripH)),
      // how much Tidy's Pack and Justify may resize a video, as a share of its size (0 = not at all)
      tidySlack: typeof s.tidySlack === 'number' && Number.isFinite(s.tidySlack) ? Math.min(0.5, Math.max(0, s.tidySlack)) : d.tidySlack,
      // session files opened or saved lately, newest first (lib/recent.js keeps the rules)
      recentSessions: (Array.isArray(s.recentSessions) ? s.recentSessions : []).filter((e) => e && typeof e.path === 'string').map((e) => ({ path: e.path, openedAt: Number(e.openedAt) || 0, ...(e.locked === true ? { locked: true } : {}) })).slice(0, 10),
      sidebar: { open: !!sb.open, width: Math.min(480, Math.max(220, Number(sb.width) || d.sidebar.width)), tab: sb.tab === 'web' || sb.tab === 'fav' || sb.tab === 'reels' || sb.tab === 'tags' ? sb.tab : 'local' },
      sources: {
        folders: (Array.isArray(src.folders) ? src.folders : []).filter((f) => f && typeof f.path === 'string')
          .map((f) => ({ path: f.path, pinned: !!f.pinned, recent: !!f.recent && !f.pinned })),
        playlists: (Array.isArray(src.playlists) ? src.playlists : []).filter((p) => p && typeof p.url === 'string')
          .map((p) => ({ url: p.url, id: p.id || '', title: p.title || p.url, items: Array.isArray(p.items) ? p.items : [], fetchedAt: p.fetchedAt || null })),
      },
    };
  },
  upsertRecentFolder(s, dir) {
    const folders = s.sources.folders.filter((f) => !f.recent);
    if (!folders.some((f) => f.path.toLowerCase() === dir.toLowerCase())) folders.push({ path: dir, pinned: false, recent: true });
    return { ...s, sources: { ...s.sources, folders } };
  },
  pinFolder(s, dir, pinned) {
    const folders = s.sources.folders.map((f) => f.path.toLowerCase() === dir.toLowerCase() ? { path: f.path, pinned, recent: !pinned && f.recent } : f);
    if (!folders.some((f) => f.path.toLowerCase() === dir.toLowerCase())) folders.push({ path: dir, pinned, recent: false });
    return { ...s, sources: { ...s.sources, folders } };
  },
  removeFolder(s, dir) {
    return { ...s, sources: { ...s.sources, folders: s.sources.folders.filter((f) => f.path.toLowerCase() !== dir.toLowerCase()) } };
  },
};
if (typeof module !== 'undefined' && module.exports) module.exports = Settings;
else window.Settings = Settings;
