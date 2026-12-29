// Ozy Multi Media Player - main process.
// Local files never leave the machine. The UI is served from a loopback-only
// http server (YouTube and Twitch embeds need a real http origin), and every
// other network request is cancelled unless it goes to a YouTube/Twitch host.

// Node does all file reads on a pool of 4 threads by default. Every playing video streams through
// that pool, so with a big board on a busy PC a simple "does this file exist?" waited in line for
// seconds. More threads; must be set before the pool is first used.
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '16';

const { app, BrowserWindow, ipcMain, dialog, protocol, session, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const { Readable } = require('stream');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ---- logging ----
// There was no way to find out why a packaged build misbehaved on Mark's machine, so every run now
// writes a real log file: app.getPath('logs') (on Windows userData\logs, which the portable exe has
// too), 2 MB per file, 5 kept. How a line looks lives in lib/logfmt.js, where it is tested.
const LogFmt = require('./lib/logfmt');
const elog = require('electron-log');
const LOG_MAX = 2 * 1024 * 1024;
const logsDir = () => path.join(app.getPath('logs'));
function setupLogging() {
  elog.transports.file.maxSize = LOG_MAX;
  elog.transports.file.resolvePathFn = () => path.join(logsDir(), 'main.log');
  // Our own format, so main.log and the renderer's forwarded lines read the same. It must return an
  // ARRAY: electron-log runs the result through more transforms, which reduce over it.
  elog.transports.file.format = ({ message }) => [message.data[0]];
  elog.transports.console.format = ({ message }) => [message.data[0]];
  if (app.isPackaged) elog.transports.console.level = false; // no console to print to
  // electron-log keeps main.old.log; ask for 5 files' worth of history
  elog.transports.file.archiveLogFn = (file) => {
    const f = file.path !== undefined ? file.path : String(file);
    const dir = path.dirname(f), ext = path.extname(f), base = path.basename(f, ext);
    try {
      for (let i = 4; i >= 1; i--) {
        const from = path.join(dir, `${base}.${i}${ext}`);
        if (fs.existsSync(from)) fs.renameSync(from, path.join(dir, `${base}.${i + 1}${ext}`));
      }
      fs.renameSync(f, path.join(dir, `${base}.1${ext}`));
    } catch {}
  };
}
// One way in for everything, main and renderer alike.
const log = (level, msg, data, scope = 'main') => {
  try { elog[LogFmt.level(level)](LogFmt.line({ level, scope, msg, data })); } catch {}
};
const logError = (msg, err, data, scope = 'main') => {
  try { elog.error(LogFmt.errorLine({ scope, msg, err, data })); } catch {}
};
// A failed tool run is the most common real-world failure: keep the command and what it said.
const logTool = (name, args, err, stderr) => {
  logError(`${name} failed`, err, {
    args: Array.isArray(args) ? args.join(' ').slice(0, 300) : String(args || ''),
    code: err && (err.code !== undefined ? err.code : err.exitCode),
    stderr: String(stderr || '').trim().split('\n').slice(-4).join(' ⏎ ').slice(0, 600),
  });
};

// Crashes and swallowed rejections: log, and keep running where it is safe to.
process.on('uncaughtException', (err) => logError('uncaught exception', err));
process.on('unhandledRejection', (reason) => logError('unhandled rejection', reason instanceof Error ? reason : { message: LogFmt.data(reason) }));
app.on('render-process-gone', (_e, _wc, details) => log('error', 'render process gone', details));
app.on('child-process-gone', (_e, details) => log('error', 'child process gone', details));
app.on('will-quit', () => log('info', 'app quit'));

// Every ipcMain.handle in this file gets wrapped once, here: a handler that throws used to reject
// in the renderer with no trace of why on this side.
const rawHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => rawHandle(channel, async (event, ...args) => {
  try { return await fn(event, ...args); }
  catch (err) { logError(`ipc ${channel}`, err); throw err; }
});

// Custom scheme that streams local files with HTTP range support (needed for
// scrubbing) while keeping Chromium's normal web security enabled.
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'localvideo',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true },
  },
]);

// content types and Range handling: lib/mediahttp.js (shared with the media server process)
const MediaHttp = require('./lib/mediahttp');

// Where ffmpeg.exe / ffprobe.exe / yt-dlp.exe live: bundled next to the app when packaged,
// straight out of node_modules (ffmpeg, ffprobe) or bin/ (yt-dlp) in development.
// yt-dlp prefers a self-updated copy in userData/bin (the install folder may not be writable).
const EXE = process.platform === 'win32' ? '.exe' : ''; // bundled tools are bin/ffmpeg.exe on Windows, bin/ffmpeg on macOS
const bundledYtdlp = () => (app.isPackaged ? path.join(process.resourcesPath, 'bin', 'yt-dlp' + EXE) : path.join(__dirname, 'bin', 'yt-dlp' + EXE));
const userYtdlp = () => path.join(app.getPath('userData'), 'bin', 'yt-dlp' + EXE);
function binPath(name) {
  if (name === 'yt-dlp') return fs.existsSync(userYtdlp()) ? userYtdlp() : bundledYtdlp();
  // QuickJS-NG, the JavaScript runtime yt-dlp uses to solve YouTube's player challenge. It is the
  // one tool that is optional at runtime - yt-dlp still runs without it, just badly - so a missing
  // binary answers '' rather than a path that does not exist.
  if (name === 'qjs') {
    const p = app.isPackaged
      ? path.join(process.resourcesPath, 'bin', 'qjs' + EXE)
      : (process.platform === 'darwin' ? path.join(__dirname, 'bin', 'darwin-' + process.arch, 'qjs') : path.join(__dirname, 'bin', 'qjs' + EXE));
    try { return fs.existsSync(p) ? p : ''; } catch { return ''; }
  }
  if (app.isPackaged) return path.join(process.resourcesPath, 'bin', name + EXE);
  if (name === 'ffmpeg') return require('ffmpeg-static');
  return require('ffprobe-static').path;
}
const qjs = () => binPath('qjs');

function urlToFilePath(url) {
  // localvideo://v/<base64url of absolute path>
  const u = new URL(url);
  const seg = u.pathname.replace(/^\/+/, '');
  return Buffer.from(seg, 'base64url').toString('utf8');
}

// Serves localvideo:// — the fallback way the windows get videos, pictures and cached frames, used
// only if the media server process (below) could not start. It runs on the main process, so a
// tile whose file sits on a share that no longer answers must not be able to block it: the stat is
// guarded like every other user-supplied path, and an unreachable file simply 404s.
// when each cached video copy was last asked for: the cache trim leaves alone what a tile is reading
const proxyServedAt = new Map();
async function handleVideoRequest(request) {
  let filePath;
  try { filePath = urlToFilePath(request.url); } catch { return new Response('Bad URL', { status: 400 }); }
  if (MediaHttp.PROXY_FILE.test(filePath)) proxyServedAt.set(path.normalize(filePath).toLowerCase(), Date.now());

  const stat = await guardedStat(filePath);
  if (!stat) return new Response('Not found', { status: 404 });
  if (!stat.isFile()) return new Response('Not a file', { status: 404 });

  const size = stat.size;
  const baseHeaders = { 'Content-Type': MediaHttp.typeOf(path.extname(filePath)), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (size === 0) return new Response(null, { status: 200, headers: { ...baseHeaders, 'Content-Length': '0' } });

  const r = MediaHttp.range(request.headers.get('range'), size);
  if (r.status === 416) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const headers = { ...baseHeaders, 'Content-Length': String(r.end - r.start + 1) };
  if (r.status === 206) headers['Content-Range'] = `bytes ${r.start}-${r.end}/${size}`;
  if (request.method === 'HEAD') return new Response(null, { status: r.status, headers });

  const stream = fs.createReadStream(filePath, { start: r.start, end: r.end });
  return new Response(Readable.toWeb(stream), { status: r.status, headers });
}

// ---- media server process ----
// Every video, picture and cached frame is served by lib/mediaserver.js in its own background
// process, so the bytes of a big board playing never pass through this one (see that file). The
// windows build their media URLs from mediaBase, which they ask for once as they load (preload.js):
// http://127.0.0.1:<port>/m/<token>/. Empty means the server isn't there and they use localvideo://.
const crypto = require('crypto');
const mediaToken = crypto.randomBytes(16).toString('hex');
let mediaProc = null;
let mediaPort = 0;
let mediaBase = '';
let mediaRestarts = 0;
let quitting = false;
function startMediaServer() {
  return new Promise((resolve) => {
    const { utilityProcess } = require('electron');
    let settled = false;
    const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
    let proc;
    try {
      proc = utilityProcess.fork(path.join(__dirname, 'lib', 'mediaserver.js'), [], {
        serviceName: 'Ozy media server',
        stdio: 'ignore',
        env: { ...process.env, UV_THREADPOOL_SIZE: '16' }, // many videos read at once: more file threads
      });
    } catch (e) { log('error', 'media server could not start; serving from the main process', { error: String(e && e.message) }); return done(false); }
    mediaProc = proc;
    const timer = setTimeout(() => { log('warn', 'media server did not answer in time; serving from the main process'); done(false); }, 8000);
    proc.on('message', (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.type === 'ready') {
        clearTimeout(timer);
        const restarted = !!mediaBase;
        mediaPort = m.port;
        mediaBase = `http://127.0.0.1:${mediaPort}/m/${mediaToken}/`;
        log('info', restarted ? 'media server restarted' : 'media server ready', { port: mediaPort });
        if (fsGuard.networkDrives.size) proc.postMessage({ type: 'network-drives', list: [...fsGuard.networkDrives] });
        if (restarted) for (const w of ozyWindows()) { w.webContents.send('media-base', mediaBase); w.webContents.send('paths-recovered'); }
        done(true);
      } else if (m.type === 'failed') {
        // the old port was taken by something else after a restart: take any free one
        if (mediaPort) { mediaPort = 0; proc.postMessage({ type: 'init', port: 0, token: mediaToken, uiOrigin: `http://127.0.0.1:${uiPort}` }); }
        else { clearTimeout(timer); done(false); }
      } else if (m.type === 'served-proxy') {
        proxyServedAt.set(path.normalize(String(m.path)).toLowerCase(), Date.now());
      } else if (m.type === 'recovered') {
        announceRecovered();
      } else if (m.type === 'log') {
        log(m.level || 'info', '[media] ' + m.msg, m.data);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      if (mediaProc === proc) mediaProc = null;
      if (quitting) return;
      log('warn', 'media server stopped', { code });
      done(false);
      // bring it back on the same port, so the windows' URLs keep working; give up after a few tries
      if (mediaBase && mediaRestarts++ < 5) setTimeout(() => { if (!quitting) startMediaServer(); }, 500);
      else if (mediaBase) { mediaBase = ''; for (const w of ozyWindows()) w.webContents.send('media-base', ''); }
    });
    proc.postMessage({ type: 'init', port: mediaPort, token: mediaToken, uiOrigin: `http://127.0.0.1:${uiPort}` });
  });
}
app.on('will-quit', () => { quitting = true; if (mediaProc) mediaProc.kill(); });
ipcMain.on('media-base', (e) => { e.returnValue = mediaBase; });

let win = null;

// ---- UI origin: loopback static server ----
// Embeds refuse file:// and custom-scheme pages (Twitch frame-ancestors, YouTube
// error 153), so the UI loads from http://127.0.0.1:<random port>. It only
// serves files under the app folder and is never reachable from the network.
const http = require('http');
const APP_ROOT = __dirname;
const STATIC_MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml' };
let uiServer = null;
let uiPort = 0;
function startUiServer() {
  return new Promise((resolve) => {
    uiServer = http.createServer((req, res) => {
      let urlPath;
      try { urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname); } catch { res.writeHead(400); return res.end(); }
      const file = path.normalize(path.join(APP_ROOT, urlPath === '/' ? 'index.html' : urlPath));
      if (!file.startsWith(APP_ROOT + path.sep) || file.includes(`${path.sep}node_modules${path.sep}`) || file.includes(`${path.sep}.git${path.sep}`)) { res.writeHead(403); return res.end(); }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': STATIC_MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
        res.end(data);
      });
    });
    uiServer.listen(0, '127.0.0.1', () => { uiPort = uiServer.address().port; resolve(uiPort); });
  });
}
// Shown in the window title. Release builds get the tag's 4-part version written into
// package.json's top-level buildVersion by the release workflow; running from source says -dev.
ipcMain.handle('app-version', () => {
  const v = require('./package.json').buildVersion || app.getVersion();
  return app.isPackaged ? v : v + '-dev';
});
const TWITCH_PARENT = '127.0.0.1';
ipcMain.handle('twitch-parent', () => TWITCH_PARENT);
app.on('will-quit', () => { if (uiServer) uiServer.close(); });

// Only YouTube / Twitch hosts (and our own loopback page) may be reached.
const ALLOWED = ['youtube.com', 'youtube-nocookie.com', 'ytimg.com', 'googlevideo.com', 'google.com', 'gstatic.com', 'googleapis.com', 'ggpht.com',
  'twitch.tv', 'jtvnw.net', 'ttvnw.net', 'twitchcdn.net', 'live-video.net',
  'd1ndex63qxojbr.cloudfront.net', // Twitch clip video files (exact host, not all of cloudfront.net)
  'api.github.com', 'objects.githubusercontent.com']; // the update check, and the file electron-updater downloads
const allowedHost = (h) => ALLOWED.some((d) => h === d || h.endsWith('.' + d));

function sessionFileFromArgv(argv) {
  return argv.slice(1).find((a) => a.toLowerCase().endsWith('.mvp') && fs.existsSync(a)) || null;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500,
    height: 950,
    minWidth: 700,
    minHeight: 450,
    backgroundColor: '#0f0f10',
    autoHideMenuBar: true,
    title: 'Ozy Multi Media Player',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webSecurity: true,
      webviewTag: true,
    },
  });

  attachGoogleDocsWebviewGuard(win.webContents);

  win.loadURL(`http://127.0.0.1:${uiPort}/index.html`);

  win.webContents.on('did-finish-load', () => {
    const initial = pendingOpen || sessionFileFromArgv(process.argv);
    pendingOpen = null;
    if (initial) win.webContents.send('open-session', initial);
    // one check, 10 s after the window is up, and only if the user hasn't turned it off
    setTimeout(() => {
      if (!readSettings().updates.auto) return;
      const up = getUpdater();
      if (up) { up.allowPrerelease = allowPrerelease(readSettings()); up.checkForUpdates().catch(() => {}); }
      else noticeCheck(false);
    }, 10000);
  });

  // the views are cameras on this window's board: they go when it goes
  win.on('closed', () => {
    win = null;
    for (const v of views.values()) if (!v.isDestroyed()) v.close();
    if (typeof rmWin !== 'undefined' && rmWin && !rmWin.isDestroyed()) rmWin.close();
    if (typeof gdocsAuthWin !== 'undefined' && gdocsAuthWin && !gdocsAuthWin.isDestroyed()) gdocsAuthWin.close();
  });
}

// ---- extra views ----
// Up to two more windows on the same board (index.html?view=N): own pan and zoom, playback
// mirrored, no editing. The renderers talk over the bus below; the main window is the authority
// for the layout and answers a new view's snapshot-request with the whole board.
const views = new Map(); // n -> BrowserWindow
const ozyWindows = () => [win, ...views.values()].filter((w) => w && !w.isDestroyed());
function openView(n, bounds) {
  if (n !== 1 && n !== 2) return false;
  const open = views.get(n);
  if (open && !open.isDestroyed()) { if (open.isMinimized()) open.restore(); open.focus(); return true; }
  const b = bounds && typeof bounds === 'object' ? { ...bounds } : {};
  const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : undefined);
  // a saved place on a monitor that is not there any more: let the system place the window
  if (num(b.x) !== undefined && num(b.y) !== undefined) {
    const { screen } = require('electron');
    const r = { x: num(b.x), y: num(b.y), width: num(b.w) || 1100, height: num(b.h) || 700 };
    const onScreen = screen.getAllDisplays().some((d) => { const a = d.workArea; return r.x < a.x + a.width - 40 && r.x + r.width > a.x + 40 && r.y < a.y + a.height - 40 && r.y + r.height > a.y; });
    if (!onScreen) { delete b.x; delete b.y; }
  }
  const v = new BrowserWindow({
    width: num(b.w) > 300 ? num(b.w) : 1100,
    height: num(b.h) > 200 ? num(b.h) : 700,
    x: num(b.x), y: num(b.y),
    minWidth: 500, minHeight: 320,
    backgroundColor: '#0f0f10',
    autoHideMenuBar: true,
    title: `Ozy view ${n}`,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      webSecurity: true,
      // A view is silent (the main window has the sound), and Chromium pauses a silent video in a
      // window it thinks is hidden - a view behind the main window, or on a monitor it thinks is
      // covered. A view has to keep playing in step whatever is in front of it.
      backgroundThrottling: false,
    },
  });
  v.loadURL(`http://127.0.0.1:${uiPort}/index.html?view=${n}`);
  views.set(n, v);
  v.on('closed', () => {
    if (views.get(n) === v) views.delete(n);
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) win.webContents.send('bus', { type: 'view-closed', n });
  });
  return true;
}
ipcMain.handle('open-view', (_e, n, bounds) => openView(Number(n), bounds));
ipcMain.handle('view-bounds', (e) => { const w = BrowserWindow.fromWebContents(e.sender); return w && !w.isDestroyed() ? w.getBounds() : null; });
// The bus: whatever one Ozy window sends goes to every other one, untouched. A new view's
// snapshot-request goes to the main window only. A window that is closing is skipped.
ipcMain.on('bus', (e, msg) => {
  if (!msg || typeof msg !== 'object') return;
  const targets = msg.type === 'snapshot-request' ? [win] : ozyWindows();
  for (const w of targets) {
    if (!w || w.isDestroyed() || w.webContents.isDestroyed() || w.webContents === e.sender) continue;
    try { w.webContents.send('bus', msg); } catch {}
  }
});

// macOS: double-clicking a .mvp in Finder (or dropping it on the dock icon) arrives as open-file,
// often before the window exists; keep it until the page has loaded.
let pendingOpen = null;
app.on('open-file', (e, p) => {
  e.preventDefault();
  if (!p.toLowerCase().endsWith('.mvp')) return;
  if (win && !win.webContents.isLoading()) win.webContents.send('open-session', p);
  else pendingOpen = p;
});

// Windows groups a taskbar button with its pin by app ID. The installer tags the Start menu, desktop
// and pinned shortcuts with build.appId, but the app itself never said it, so it had that ID only
// when started from one of those shortcuts. Opened from a .mvp file, restarted after an update or
// started from Explorer, it got a different ID and showed up as a second icon beside the pin
// (Mark, 2026-11-22). Saying the same ID here keeps it on its pin however it starts. Dev runs keep
// Electron's own ID so they don't land on the installed app's pin.
if (process.platform === 'win32' && app.isPackaged) app.setAppUserModelId('com.ozy.multimediaplayer'); // = package.json build.appId

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
    const f = sessionFileFromArgv(argv);
    if (f) win.webContents.send('open-session', f);
  });
  app.whenReady().then(async () => {
    setupLogging();
    elog.info(startupHeader()); // the block every run starts with
    detectDriveTypes(); // which drive letters are network drives (see guardedFs)
    protocol.handle('localvideo', handleVideoRequest);
    await startUiServer();
    await startMediaServer(); // before the window: its first URLs already go there

    // Network allowlist: our loopback page, plus YouTube / Twitch hosts. Everything else is cancelled.
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*', 'ftp://*/*'] },
      (details, callback) => {
        let u = null;
        try { u = new URL(details.url); } catch {}
        const own = !!u && u.protocol === 'http:' && u.hostname === '127.0.0.1' && (Number(u.port) === uiPort || (mediaPort > 0 && Number(u.port) === mediaPort));
        callback({ cancel: !(own || (u && allowedHost(u.hostname))) });
      },
    );

    // macOS needs an application menu for Cmd+Q / Cmd+H and Cmd+C / V / A in text fields.
    if (process.platform === 'darwin') {
      const { Menu } = require('electron');
      Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
    }

    createWindow();

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---- IPC ----

const VIDEO_EXTS = ['mp4', 'm4v', 'webm', 'mkv', 'mov', 'ogv', 'ogg', 'avi', 'mp3', 'wav', 'm4a', 'flac'];
const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'];
const FRAME_EXTS = ['exr', 'tif', 'tiff', 'dpx'];

ipcMain.handle('pick-videos', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Add videos',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Video / audio / images / sequences', extensions: [...VIDEO_EXTS, ...IMAGE_EXTS, ...FRAME_EXTS] },
      { name: 'Images', extensions: IMAGE_EXTS },
      { name: 'Image sequences (pick any frame)', extensions: ['exr', 'png', 'tif', 'tiff', 'jpg', 'jpeg', 'webp', 'dpx'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  return r.canceled ? [] : r.filePaths;
});

const DEFAULT_SAVES_DIR = 'G:\\Ozy Saves';
function defaultSessionDir() {
  try { if (fs.existsSync(DEFAULT_SAVES_DIR)) return DEFAULT_SAVES_DIR; } catch {}
  return '';
}

const BoardLock = require('./lib/boardlock');
ipcMain.handle('save-session-as', async (_e, data, password) => {
  const dir = defaultSessionDir();
  const r = await dialog.showSaveDialog(win, {
    title: 'Save session',
    defaultPath: dir ? path.join(dir, 'session.mvp') : 'session.mvp',
    filters: [{ name: 'Ozy Multi Media Player session', extensions: ['mvp'] }],
  });
  if (r.canceled || !r.filePath) return null;
  const payload = password ? BoardLock.encryptSession(data, password) : data;
  fs.writeFileSync(r.filePath, JSON.stringify(payload, null, password ? 0 : 2), 'utf8');
  return r.filePath;
});

ipcMain.handle('save-session-to', async (_e, filePath, data, password) => {
  const payload = password ? BoardLock.encryptSession(data, password) : data;
  fs.writeFileSync(filePath, JSON.stringify(payload, null, password ? 0 : 2), 'utf8');
  return filePath;
});

ipcMain.handle('unlock-session', (_e, envelope, password) => {
  return BoardLock.decryptSession(envelope, password);
});

ipcMain.handle('load-session', async (_e, filePath) => {
  if (!filePath) {
    const dir = defaultSessionDir();
    const r = await dialog.showOpenDialog(win, {
      title: 'Open session',
      defaultPath: dir || undefined,
      properties: ['openFile'],
      filters: [{ name: 'Ozy Multi Media Player session', extensions: ['mvp'] }, { name: 'All files', extensions: ['*'] }],
    });
    if (r.canceled || r.filePaths.length === 0) return null;
    filePath = r.filePaths[0];
  }
  // Strip a UTF-8 BOM in case the file was edited in Notepad or written by PowerShell.
  // The .mvp itself can be on a share that no longer answers, so this is guarded too.
  const raw = await guardedReadFile(filePath, 'utf8');
  if (raw === null) throw new Error(`Could not read ${filePath}`);
  const data = JSON.parse(String(raw).replace(/^\uFEFF/, ''));
  if (BoardLock.isEncrypted(data)) {
    log('info', 'encrypted session read', { bytes: String(raw).length });
    return { filePath, encrypted: true, envelope: data };
  }
  log('info', 'session read', { path: filePath, version: data && data.version, videos: Array.isArray(data && data.videos) ? data.videos.length : 0, bytes: String(raw).length });
  return { filePath, data };
});

// Does this file exist? A session can name files on a share or drive that no longer answers, so
// every call on a user-supplied path is guarded: see lib/fsguard.js (where the "every video goes
// red when the PC is busy" bug was, and is tested).
const FsGuard = require('./lib/fsguard');
// A slow call finally answered: every window is told (once a second at most) so tiles that failed
// meanwhile load again.
let recoverTimer = null;
function announceRecovered() {
  if (recoverTimer) return;
  recoverTimer = setTimeout(() => {
    recoverTimer = null;
    for (const w of ozyWindows()) w.webContents.send('paths-recovered');
  }, 1000);
}
const fsGuard = FsGuard.create({ onRevive: announceRecovered, log: (level, msg, data) => log(level, msg, data) });
const guardedFs = (p, work, fallback) => fsGuard.run(p, work, fallback);
// Which drive letters are mapped network drives (the only drive letters that may hang like a
// share). Asked once, in the background, at startup; until the answer is back every drive letter
// counts as local, which at worst means one slow load from a dead mapped drive, never a false "missing".
function detectDriveTypes() {
  if (process.platform !== 'win32') return;
  const ps = 'Get-CimInstance Win32_LogicalDisk | ForEach-Object { "$($_.DeviceID) $($_.DriveType)" }';
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000 }, (err, stdout) => {
    if (err) { log('warn', 'could not list drive types; every drive letter counts as local', { error: String(err.message || err) }); return; }
    for (const d of FsGuard.networkDrivesFrom(stdout)) fsGuard.networkDrives.add(d);
    if (mediaProc && fsGuard.networkDrives.size) mediaProc.postMessage({ type: 'network-drives', list: [...fsGuard.networkDrives] });
    log('info', 'drive types', { network: [...fsGuard.networkDrives] });
  });
}
const fileExists = (p) => guardedFs(p, () => fs.promises.access(p, fs.constants.F_OK).then(() => true), false);
const guardedStat = (p) => guardedFs(p, () => fs.promises.stat(p), null);
const guardedReaddir = (p, opts) => guardedFs(p, () => fs.promises.readdir(p, opts), null);
const guardedReadFile = (p, enc) => guardedFs(p, () => fs.promises.readFile(p, enc), null);
// the first bytes of a file, for the EXR header
const guardedReadHead = (p, bytes) => guardedFs(p, async () => {
  const fh = await fs.promises.open(p, 'r');
  try { const buf = Buffer.alloc(bytes); const { bytesRead } = await fh.read(buf, 0, bytes, 0); return buf.subarray(0, bytesRead); }
  finally { await fh.close().catch(() => {}); }
}, null);
ipcMain.handle('file-exists', (_e, p) => fileExists(p));
// a new session load gets a fresh chance at a share that may be back
ipcMain.on('forget-dead-paths', () => { fsGuard.forget(); if (mediaProc) mediaProc.postMessage({ type: 'forget' }); });

// ---- logging: what the renderer sends, and the two App ▾ items ----
// The renderer forwards window.onerror, unhandledrejection and console.error here, plus a few
// info-level user actions. Paths are fine in a log; file contents are never sent.
ipcMain.on('log', (_e, level, msg, data) => log(level, msg, data, 'ui'));
ipcMain.handle('open-logs', async () => {
  const dir = logsDir();
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  log('info', 'open logs folder', { dir });
  const err = await require('electron').shell.openPath(dir);
  if (err) { logError('open logs folder', { message: err }, { dir }); return { ok: false, error: err, dir }; }
  return { ok: true, dir };
});
// Everything Mark needs in one paste: the start-up header, what's on the board, and the log tail.
ipcMain.handle('copy-diagnostics', async (_e, session) => {
  const file = path.join(logsDir(), 'main.log');
  const text = LogFmt.diagnostics({
    header: startupHeader(),
    session: LogFmt.sessionSummary(session || {}),
    log: (await guardedReadFile(file, 'utf8')) || '',
  });
  require('electron').clipboard.writeText(text);
  log('info', 'diagnostics copied', { lines: LogFmt.tail(text, 1e9).length });
  return { ok: true, lines: LogFmt.tail(text, 1e9).length };
});

// ---- ffprobe / ffmpeg proxies ----

const { execFile, spawn } = require('child_process');
const Codecs = require('./lib/codecs');
const ProxyCache = require('./lib/proxy');
const Sequence = require('./lib/sequence');
const ExrHeader = require('./lib/exrheader');

/* DISABLED (2026-10-07): the cache folder can be moved (Optimize ▾ → Change folder…)
const proxyDir = () => path.join(app.getPath('userData'), 'proxies');
*/
// settings.cacheDir (null = the app's own data folder); always a `proxies` folder inside it, so
// clearing the cache can never remove anything else from a folder the user picked
const proxyDir = () => { const s = readSettings(); return s.cacheDir ? path.join(s.cacheDir, 'proxies') : path.join(app.getPath('userData'), 'proxies'); };
function proxyPathFor(filePath, stat, tier = 'full') {
  return path.join(proxyDir(), ProxyCache.name(filePath, stat.size, stat.mtimeMs, tier));
}
let toolsAvailable = null;
function checkTools() {
  if (toolsAvailable === null) {
    try { toolsAvailable = fs.existsSync(binPath('ffmpeg')) && fs.existsSync(binPath('ffprobe')); }
    catch { toolsAvailable = false; }
  }
  return toolsAvailable;
}

ipcMain.handle('probe', async (_e, filePath) => {
  const base = { codec: null, width: null, height: null, fps: null, duration: null, mime: null, proxy: null, tiers: { half: null, quarter: null }, available: checkTools() };
  const stat = await guardedStat(filePath); // may be on a share that no longer answers
  if (!stat) return base;
  const proxy = proxyPathFor(filePath, stat);
  if (fs.existsSync(proxy)) base.proxy = proxy; // the proxy cache is ours, always local
  // smaller copies already made for the playback tiers (Optimize menu / a tile's own quality)
  for (const tier of ['half', 'quarter']) { const p = proxyPathFor(filePath, stat, tier); if (fs.existsSync(p)) base.tiers[tier] = p; }
  if (!base.available) return base;
  const json = await new Promise((resolve) => {
    execFile(binPath('ffprobe'), [
      '-v', 'error', '-show_entries',
      'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate:format=duration',
      '-of', 'json', filePath,
    ], { windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
    });
  });
  if (!json) return base;
  return { ...base, ...Codecs.parseProbe(json, path.extname(filePath).toLowerCase()) };
});

// A stretch of a video's sound for lining up by sound (lib/audiosync.js): mono 16-bit PCM at 8 kHz,
// at most ten minutes (the stretch between two sync points, when finding where two cuts part), as bytes. null when the file is gone, has no sound, or ffmpeg fails.
ipcMain.handle('audio-pcm', async (_e, filePath, start, dur) => {
  if (typeof filePath !== 'string' || !checkTools()) return null;
  const s = Math.max(0, Number(start) || 0), d = Math.min(600, Math.max(0, Number(dur) || 0));
  if (!d || !(await guardedStat(filePath))) return null;
  return new Promise((resolve) => {
    execFile(binPath('ffmpeg'), ['-v', 'error', '-ss', s.toFixed(3), '-t', d.toFixed(3), '-i', filePath, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', 'pipe:1'],
      { windowsHide: true, encoding: 'buffer', maxBuffer: 12 * 1024 * 1024, timeout: 60000 }, (err, stdout) => {
        if (err || !stdout || !stdout.length) { if (err) log('warn', 'audio-pcm failed', { error: String(err.message || err).slice(0, 300) }); return resolve(null); }
        resolve(new Uint8Array(stdout.buffer, stdout.byteOffset, stdout.length));
      });
  });
});

// Where the picture cuts in a short stretch of a video (at most 5 s): the times, in the video's own
// time. Used to put a cut found by sound exactly on the frame where the shot changes.
ipcMain.handle('scene-cuts', async (_e, filePath, start, dur) => {
  if (typeof filePath !== 'string' || !checkTools()) return [];
  const s = Math.max(0, Number(start) || 0), d = Math.min(5, Math.max(0, Number(dur) || 0));
  if (!d || !(await guardedStat(filePath))) return [];
  return new Promise((resolve) => {
    execFile(binPath('ffmpeg'), ['-hide_banner', '-ss', s.toFixed(3), '-t', d.toFixed(3), '-i', filePath, '-an', '-vf', "select='gt(scene,0.2)',showinfo", '-f', 'null', '-'],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024, timeout: 30000 }, (err, _out, stderr) => {
        if (err) return resolve([]);
        resolve([...String(stderr).matchAll(/pts_time:([0-9.]+)/g)].map((m) => s + Number(m[1])).filter(isFinite));
      });
  });
});

// How much each frame of a stretch (at most 30 s) changes from the one before, for lining two videos
// up by picture (lib/picsync.js): [{ t, v }], t in the video's own time, v the mean grey-level change
// of 32x24 frames. [] when it cannot be read.
ipcMain.handle('frame-activity', async (_e, filePath, start, dur) => {
  if (typeof filePath !== 'string' || !checkTools()) return [];
  const s = Math.max(0, Number(start) || 0), d = Math.min(30, Math.max(0, Number(dur) || 0));
  if (!d || !(await guardedStat(filePath))) return [];
  const W = 32, H = 24, N = W * H;
  return new Promise((resolve) => {
    const child = spawn(binPath('ffmpeg'), ['-hide_banner', '-ss', s.toFixed(3), '-t', d.toFixed(3), '-i', filePath, '-an', '-vf', `scale=${W}:${H},format=gray,showinfo`, '-f', 'rawvideo', 'pipe:1'], { windowsHide: true });
    const chunks = []; let err = '';
    const timer = setTimeout(() => child.kill(), 60000);
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => { err += c; if (err.length > 4e6) err = err.slice(-2e6); });
    child.on('error', () => { clearTimeout(timer); resolve([]); });
    child.on('close', () => {
      clearTimeout(timer);
      const buf = Buffer.concat(chunks);
      const times = [...err.matchAll(/pts_time:([0-9.]+)/g)].map((m) => s + Number(m[1]));
      const n = Math.min(times.length, Math.floor(buf.length / N)), out = [];
      for (let i = 1; i < n; i++) { let v = 0; for (let k = 0; k < N; k++) v += Math.abs(buf[i * N + k] - buf[(i - 1) * N + k]); out.push({ t: times[i], v: v / N }); }
      resolve(out);
    });
  });
});

// One ffmpeg at a time; others wait their turn. A job is one file at one tier ('full' is the
// playable copy; 'half' / 'quarter' the smaller playback copies).
const proxyJobs = new Map(); // `${filePath}|${tier}` -> { child, reject }: the one that is running
const proxyPending = new Map(); // same key -> its promise, waiting or running; asking again joins it
const proxyCancelled = new Set(); // keys cancelled while still waiting their turn
let proxyQueue = Promise.resolve();

ipcMain.handle('make-proxy', (e, filePath, tier = 'full') => {
  tier = ProxyCache.divisor(tier) === 1 ? 'full' : tier;
  const key = ProxyCache.jobKey(filePath, tier);
  const what = tier === 'full' ? 'playable copy' : `${tier}-resolution copy`;
  proxyCancelled.delete(key); // wanted again before its turn came
  const send = (...args) => { if (!e.sender.isDestroyed()) e.sender.send('proxy-progress', ...args); };
  // The checks run before the promise is made: an async executor would swallow a throw (mkdirSync
  // can fail) and the job would never settle, wedging the queue behind it.
  const run = async () => {
    if (proxyCancelled.delete(key)) throw new Error('Cancelled');
    if (!checkTools()) throw new Error('ffmpeg not found');
    const stat = await guardedStat(filePath);
    if (!stat) throw new Error('File not found');
    fs.mkdirSync(proxyDir(), { recursive: true });
    const out = proxyPathFor(filePath, stat, tier);
    if (fs.existsSync(out)) return { proxy: out };
    const tmp = out + '.part.mp4';
    return new Promise((resolve, reject) => {
      const child = spawn(binPath('ffmpeg'), ProxyCache.args(filePath, tmp, tier), { windowsHide: true });
      proxyJobs.set(key, { child, reject });
      let duration = 0, tail = '';
      child.stderr.on('data', (buf) => {
        const s = buf.toString();
        tail = (tail + s).slice(-2000);
        if (!duration) { const m = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(s); if (m) duration = +m[1] * 3600 + +m[2] * 60 + +m[3]; }
        const t = ProxyCache.parseTime(s);
        if (t !== null && duration) send(filePath, Math.min(0.99, t / duration), tier);
      });
      child.on('close', (code) => {
        proxyJobs.delete(key);
        if (code === 0) {
          try { fs.renameSync(tmp, out); } catch (err) { logError('proxy rename', err, { tmp, out }); return reject(new Error(`Could not save ${what}: ` + err.message)); }
          send(filePath, 1, tier);
          log('info', `${what} made`, { path: filePath, tier, out });
          resolve({ proxy: out });
          trimProxyCache(out);
        } else {
          try { fs.unlinkSync(tmp); } catch {}
          if (code !== null) logTool(`ffmpeg (${what})`, ProxyCache.args(filePath, tmp, tier), { code }, tail);
          else log('info', `${what} cancelled`, { path: filePath, tier });
          reject(new Error(code === null ? 'Cancelled' : 'ffmpeg failed:\n' + tail.split('\n').slice(-4).join('\n')));
        }
      });
    });
  };
  // asked again while this file and tier is waiting or encoding: the same job, never a second ffmpeg
  return ProxyCache.once(proxyPending, key, () => {
    const p = proxyQueue.then(run, run);
    proxyQueue = p.catch(() => {});
    return p;
  });
});

// After every finished copy: back under settings.cacheCapMB, least recently used first (rules in
// lib/cachepolicy.js). The copy just made and anything a tile asked for in the last ten minutes
// are left alone; so is whatever can't be deleted. Windows updates a file's access time lazily, so
// "used" is the newest of access time, modified time and when we last served it.
const CachePolicy = require('./lib/cachepolicy');
const PROXY_BUSY_MS = 10 * 60 * 1000;
function trimProxyCache(justMade) {
  try {
    const dir = proxyDir();
    const now = Date.now();
    const keep = justMade ? path.normalize(justMade).toLowerCase() : null;
    const files = [];
    for (const n of fs.readdirSync(dir)) {
      if (!n.endsWith('.mp4') || n.endsWith('.part.mp4')) continue;
      const p = path.join(dir, n);
      let st; try { st = fs.statSync(p); } catch { continue; }
      const k = path.normalize(p).toLowerCase();
      const served = proxyServedAt.get(k) || 0;
      files.push({ path: p, size: st.size, atimeMs: Math.max(st.atimeMs, st.mtimeMs, served), busy: k === keep || now - served < PROXY_BUSY_MS });
    }
    const cap = readSettings().cacheCapMB * 1048576;
    for (const p of CachePolicy.evict(files, cap)) {
      try { fs.unlinkSync(p); proxyServedAt.delete(path.normalize(p).toLowerCase()); log('info', 'cache trimmed', { path: p }); } catch {} // in use: next time
    }
  } catch (err) { logError('cache trim', err); }
}

ipcMain.on('cancel-proxy', (_e, filePath, tier = 'full') => {
  const key = ProxyCache.jobKey(filePath, tier);
  const job = proxyJobs.get(key);
  if (job) job.child.kill();
  else if (proxyPending.has(key)) proxyCancelled.add(key); // still waiting its turn: dropped when it gets there
});

// Cache = playable copies + thumbnails + decoded sequence frames (frames/ has a folder per sequence look).
function dirUsage(dir) {
  let bytes = 0, files = 0;
  try {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { const u = dirUsage(p); bytes += u.bytes; files += u.files; }
      else { try { bytes += fs.statSync(p).size; files++; } catch {} }
    }
  } catch {}
  return { bytes, files };
}
ipcMain.handle('cache-info', () => {
  let bytes = 0, files = 0;
  for (const dir of [proxyDir(), thumbDir(), framesDir()]) { const u = dirUsage(dir); bytes += u.bytes; files += u.files; }
  // the cap covers the video copies only (thumbnails and decoded sequence frames are not trimmed)
  return { bytes, files, proxyBytes: dirUsage(proxyDir()).bytes, capMB: readSettings().cacheCapMB, dir: proxyDir() };
});
// ---- load viewer ----
// Totals only: Ozy's own processes from app.getAppMetrics(), the machine from os. No per-program detail.
const os = require('os');
const LoadStats = require('./lib/loadstats');
let lastCpus = null;
// GPU: whole-machine busy % and video memory from the driver's own tool when it exists (NVIDIA
// only; a read-only query, nothing is ever set). Windows gives no per-process video memory, so
// Ozy's share is the GPU-process working set shown beside it. The tool runs on its own, at most
// once a second and never two at a time; the load tick only ever reads the last good sample, so
// a slow or hung nvidia-smi (killed after 400 ms) cannot hold the tick up.
const nvidiaSmi = (() => {
  const cands = process.platform === 'win32' ? [path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe')] : ['/usr/bin/nvidia-smi'];
  return cands.find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null;
})();
let gpuLast = null, gpuAt = 0, gpuBusy = false, gpuAsked = 0;
function sampleGpu() {
  const now = Date.now();
  if (!nvidiaSmi || gpuBusy || now - gpuAsked < 900) return;
  gpuBusy = true; gpuAsked = now;
  try {
    execFile(nvidiaSmi, ['--query-gpu=utilization.gpu,memory.used,memory.total', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 400 }, (err, stdout) => {
      gpuBusy = false;
      if (!err) { const g = LoadStats.parseNvidiaSmi(stdout); if (g) { gpuLast = g; gpuAt = Date.now(); } }
    });
  } catch { gpuBusy = false; }
}
ipcMain.handle('load-stats', () => {
  sampleGpu(); // fills gpuLast for a later tick
  const cpus = os.cpus();
  const sysCpu = LoadStats.cpuPercent(lastCpus, cpus);
  lastCpus = cpus;
  let appCpu = 0, appMemMB = 0, gpuMemMB = 0;
  for (const m of app.getAppMetrics()) {
    const mb = (m.memory && m.memory.workingSetSize ? m.memory.workingSetSize : 0) / 1024;
    appCpu += m.cpu ? m.cpu.percentCPUUsage : 0;
    if (m.type === 'GPU') gpuMemMB += mb; else appMemMB += mb;
  }
  // percentCPUUsage is already a share of the whole machine (Electron divides by the core count),
  // so the processes just add up. One decimal: on a many-core machine a few videos are 1-2 %.
  appCpu = Math.round(appCpu * 10) / 10;
  const totalMemMB = os.totalmem() / 1048576, usedMemMB = (os.totalmem() - os.freemem()) / 1048576;
  return { appCpu, appMemMB: Math.round(appMemMB + gpuMemMB), gpuMemMB: Math.round(gpuMemMB), sysCpu, usedMemMB: Math.round(usedMemMB), totalMemMB: Math.round(totalMemMB), gpu: LoadStats.freshGpu(gpuLast, gpuAt, Date.now()) };
});

ipcMain.handle('pick-cache-folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Cache folder', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
});
ipcMain.handle('clear-cache', () => {
  for (const job of proxyJobs.values()) job.child.kill();
  for (const key of proxyPending.keys()) if (!proxyJobs.has(key)) proxyCancelled.add(key); // and the ones still waiting
  cancelAllFrames();
  for (const dir of [proxyDir(), thumbDir(), framesDir()]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
});

// ---- YouTube thumbnails for web tiles ----
// Fetched once from i.ytimg.com (through the same allowlisted session) and kept in
// userData/thumbs, so a tile that can't load still looks like its video.
const thumbDir = () => path.join(app.getPath('userData'), 'thumbs');
ipcMain.handle('web-thumb', async (_e, id) => {
  if (!/^[A-Za-z0-9_-]{11}$/.test(String(id))) return null;
  const file = path.join(thumbDir(), `yt-${id}.jpg`);
  if (fs.existsSync(file)) return file;
  try {
    const { net } = require('electron');
    const res = await net.fetch(`https://i.ytimg.com/vi/${id}/hqdefault.jpg`);
    if (!res.ok) return null;
    fs.mkdirSync(thumbDir(), { recursive: true });
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    return file;
  } catch { return null; }
});

// ---- global settings (Sources sidebar) ----
const Settings = require('./lib/settings');
const Sources = require('./lib/sources');
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
function peekSessionEncrypted(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(128);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, n).toString('utf8').replace(/^\uFEFF/, '').trimStart().startsWith('{"ozyEncrypted":true');
  } catch { return false; }
  finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}
function readSettings() {
  try {
    const s = Settings.merge(JSON.parse(fs.readFileSync(settingsPath(), 'utf8').replace(/^\uFEFF/, '')));
    // Auto-detect encrypted recent boards on startup so their folder paths never flash even if saved before locked tracking existed
    if (Array.isArray(s.recentSessions)) {
      for (const e of s.recentSessions) {
        if (e && !e.locked && e.path && peekSessionEncrypted(e.path)) e.locked = true;
      }
    }
    return s;
  }
  catch { return Settings.defaults(); }
}
ipcMain.handle('get-settings', () => readSettings());
ipcMain.handle('save-settings', (_e, s) => { fs.writeFileSync(settingsPath(), JSON.stringify(Settings.merge(s), null, 2), 'utf8'); });

// Right-click on a local row / tile name: open Explorer with the file selected.
// Right-click on a web row / tile name: copy its URL.
ipcMain.handle('show-in-explorer', (_e, p) => {
  try { if (fs.existsSync(p)) { require('electron').shell.showItemInFolder(path.normalize(p)); return true; } } catch {}
  return false;
});
ipcMain.handle('copy-text', (_e, t) => { require('electron').clipboard.writeText(String(t)); });

// ---------- Miro import (Mark, 2026-11-06) ----------
// The renderer asks; this process talks to Miro (lib/miroimport.js) and writes the board. The
// token is kept only if the user ticks "remember", encrypted by Windows for this user
// (safeStorage), and it is never handed back to a window.
const MiroImport = require('./lib/miroimport');
const MiroClip = require('./lib/miroclip');
const miroTokenPath = () => path.join(app.getPath('userData'), 'miro-token.bin');
function miroSavedToken() {
  try { const { safeStorage } = require('electron'); if (!safeStorage.isEncryptionAvailable()) return ''; return safeStorage.decryptString(fs.readFileSync(miroTokenPath())); } catch { return ''; }
}
function miroSaveToken(tok) {
  try { const { safeStorage } = require('electron'); if (!safeStorage.isEncryptionAvailable()) return false; fs.writeFileSync(miroTokenPath(), safeStorage.encryptString(tok)); return true; } catch { return false; }
}
// Where imports go unless picked: "Ozy Imports" on the drive the app is installed on, unless
// that is the system drive (then on the first other fixed drive with room, else Documents).
function miroDefaultRoot() {
  const sys = (process.env.SystemDrive || 'C:').toUpperCase();
  const appDrive = path.parse(process.execPath).root.slice(0, 2).toUpperCase(); // 'D:' from 'D:\'
  if (/^[A-Z]:$/.test(appDrive) && appDrive !== sys) return path.join(appDrive + path.sep, 'Ozy Imports');
  for (const d of 'DEFGHIJ') { try { if (d + ':' !== sys && fs.existsSync(d + ':' + path.sep)) return path.join(d + ':' + path.sep, 'Ozy Imports'); } catch {} }
  return path.join(app.getPath('documents'), 'Ozy Imports');
}
// which folder each Miro board was imported into: { boardId: dir } (no token, nothing secret)
const miroBoardsPath = () => path.join(app.getPath('userData'), 'miro-boards.json');
function miroBoards(next) {
  if (next) { try { fs.writeFileSync(miroBoardsPath(), JSON.stringify(next, null, 1)); } catch {} return next; }
  try { const o = JSON.parse(fs.readFileSync(miroBoardsPath(), 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}
// ---------- pasting a picture copied elsewhere (Mark, 2026-11-10) ----------
// Ctrl+V on the board with a picture copied in Chrome (Google Images), Discord or anywhere. The
// clipboard can hold the picture itself and a link to its file; the bigger of the two is kept (the
// linked file on a tie: its own format, and a GIF still moves). Saved in "Ozy Imports\Pasted" on
// the same drive as Miro imports (never C: unless that is all there is); the same picture pasted
// again is the same file, not a new copy (pasted-index.json, by its content's fingerprint).
const PasteImage = require('./lib/pasteimage');
const ImageSizeLib = require('./lib/imagesize');
const PASTE_MAX_BYTES = 150 * 1024 * 1024;
function clipboardNow() {
  const { clipboard } = require('electron');
  const html = clipboard.readHTML() || '';
  const text = clipboard.readText() || '';
  const img = clipboard.readImage();
  return { html, text, img, src: PasteImage.imgSrc(html), url: PasteImage.urlFromText(text) };
}
ipcMain.handle('clipboard-kind', () => {
  const c = clipboardNow();
  return { hasImage: !c.img.isEmpty(), src: !!c.src, url: !!c.url, text: c.text };
});
// a picture's width and height from its bytes, or null
function pictureSize(bytes) {
  const s = ImageSizeLib.fromBuffer(bytes);
  if (s && s.w > 0 && s.h > 0) return s;
  try { const ni = require('electron').nativeImage.createFromBuffer(bytes); if (!ni.isEmpty()) { const z = ni.getSize(); return { w: z.width, h: z.height }; } } catch {}
  return null;
}
// a picture from the web, as bytes (null when it is not a picture, too big, or does not come)
async function fetchPicture(url) {
  // (its own browser session: the windows' session only lets them reach Ozy's own few hosts, a rule
  // that stays as it is; this one fetches only the picture the user just pasted, and keeps nothing)
  const ses = session.fromPartition('ozy-paste-fetch');
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 20000);
  try {
    const res = await ses.fetch(url, { signal: ac.signal, headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' } });
    if (!res.ok) { log('info', 'pasted link not fetched', { status: res.status, host: new URL(url).hostname }); return null; }
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    const ext = PasteImage.extFor(type, url);
    if (!type.startsWith('image/') && !ext) { log('info', 'pasted link is not a picture', { type, host: new URL(url).hostname }); return null; }
    if (Number(res.headers.get('content-length')) > PASTE_MAX_BYTES) { log('info', 'pasted picture too big', { host: new URL(url).hostname }); return null; }
    const chunks = []; let n = 0;
    for await (const ch of res.body) { n += ch.length; if (n > PASTE_MAX_BYTES) return null; chunks.push(Buffer.from(ch)); }
    const bytes = Buffer.concat(chunks);
    if (!type.startsWith('image/') && !pictureSize(bytes)) return null; // a page, not a picture
    return { bytes, type: type.startsWith('image/') ? type : '', ext: ext || '.jpg' };
  } catch (e) { log('info', 'pasted link not fetched', { error: String(e && e.message || e), host: (() => { try { return new URL(url).hostname; } catch { return ''; } })() }); return null; } finally { clearTimeout(timer); }
}
ipcMain.handle('paste-image', async () => {
  const c = clipboardNow();
  const cands = [];
  const link = c.src && /^https?:/i.test(c.src) ? c.src : c.url;
  if (link) {
    const got = await fetchPicture(link);
    if (got) { const z = pictureSize(got.bytes); cands.push({ kind: 'link', bytes: got.bytes, ext: got.ext, url: link, w: z ? z.w : 0, h: z ? z.h : 0 }); }
  }
  if (c.src && /^data:/i.test(c.src)) {
    const d = PasteImage.fromDataUrl(c.src);
    if (d) { const z = pictureSize(d.bytes); cands.push({ kind: 'data', bytes: d.bytes, ext: PasteImage.extFor(d.type, '') || '.png', w: z ? z.w : 0, h: z ? z.h : 0 }); }
  }
  if (!c.img.isEmpty()) { const z = c.img.getSize(); cands.push({ kind: 'bitmap', img: c.img, ext: '.png', w: z.width, h: z.height }); }
  log('info', 'paste: clipboard', { link: link ? new URL(link).hostname : null, data: !!(c.src && /^data:/i.test(c.src)), bitmap: !c.img.isEmpty(), got: cands.map((x) => `${x.kind} ${x.w}x${x.h}`) });
  const pick = PasteImage.best(cands);
  if (!pick) return link ? { notPicture: true, error: 'That link is not a picture (or the site would not hand it over).' } : { notPicture: true };
  const bytes = pick.bytes || pick.img.toPNG();
  // (OZY_PASTE_DIR: a scratch folder for testing, honoured only in a dev run)
  const dir = !app.isPackaged && process.env.OZY_PASTE_DIR ? process.env.OZY_PASTE_DIR : path.join(miroDefaultRoot(), 'Pasted');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return { error: `Could not make ${dir}: ${e.message}` }; }
  // the same picture pasted again: the file it already is
  const sha = require('crypto').createHash('sha1').update(bytes).digest('hex');
  const indexPath = path.join(dir, 'pasted-index.json');
  let index = {};
  try { index = JSON.parse(fs.readFileSync(indexPath, 'utf8')) || {}; } catch {}
  const had = index[sha] && path.join(dir, index[sha]);
  let file = had && fs.existsSync(had) ? had : null;
  if (!file) {
    let name = PasteImage.fileName(pick.url || '', pick.ext);
    for (let n = 2; fs.existsSync(path.join(dir, name)); n++) name = name.replace(/(\.[a-z0-9]+)$/i, ` ${n}$1`);
    file = path.join(dir, name);
    fs.writeFileSync(file, bytes);
    index[sha] = name;
    try { fs.writeFileSync(indexPath, JSON.stringify(index, null, 1)); } catch {}
  }
  const others = cands.filter((x) => x !== pick && x.w).map((x) => `${x.kind} ${x.w}x${x.h}`);
  log('info', 'picture pasted', { from: pick.kind, w: pick.w, h: pick.h, file, alsoOffered: others, reused: file === had });
  return { path: file, w: pick.w, h: pick.h, from: pick.kind, reused: file === had };
});

let miroAbort = null;
ipcMain.handle('miro-defaults', () => ({ root: miroDefaultRoot(), hasToken: !!miroSavedToken() }));
ipcMain.handle('miro-pick-root', async (_e, from) => {
  const r = await dialog.showOpenDialog(win, { title: 'Where to put imported boards', defaultPath: from || undefined, properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
// ---- export (Mark, 2026-11-15) ----
// capture-rect: a part of the asking window (its own CSS pixels) as a PNG data URL.
// save-export: { kind: 'png' | 'pngs' | 'pdf', name, pages: [dataURL], names: [frame names] } saved
// where the user picks; a PDF has one page per picture, each page the picture's own size.
ipcMain.handle('capture-rect', async (e, rect) => {
  const r = rect || {};
  const n = (v) => Math.max(0, Math.round(Number(v) || 0));
  const img = await e.sender.capturePage({ x: n(r.x), y: n(r.y), width: Math.max(1, n(r.w)), height: Math.max(1, n(r.h)) });
  return img.toDataURL();
});
const pngBytes = (url) => Buffer.from(String(url || '').replace(/^data:image\/png;base64,/, ''), 'base64');
const safeFileName = (s) => String(s || 'Frame').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 80) || 'Frame';
// (dev only, like OZY_PASTE_DIR: OZY_EXPORT_DIR answers every save dialog with a path in that folder)
const exportDevDir = () => (!app.isPackaged && process.env.OZY_EXPORT_DIR ? process.env.OZY_EXPORT_DIR : null);
ipcMain.handle('save-export', async (e, job = {}) => {
  const owner = BrowserWindow.fromWebContents(e.sender) || win;
  const dev = exportDevDir();
  if (dev) {
    const realSave = dialog.showSaveDialog, realOpen = dialog.showOpenDialog;
    dialog.showSaveDialog = async (_w, o) => ({ canceled: false, filePath: path.join(dev, path.basename(o.defaultPath || 'export')) });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dev] });
    try { return await saveExportJob(owner, job); } finally { dialog.showSaveDialog = realSave; dialog.showOpenDialog = realOpen; }
  }
  return saveExportJob(owner, job);
});
async function saveExportJob(owner, job) {
  const pages = Array.isArray(job.pages) ? job.pages.filter((p) => typeof p === 'string' && p.startsWith('data:image/png;base64,')) : [];
  if (!pages.length) return null;
  if (job.kind === 'png') {
    const r = await dialog.showSaveDialog(owner, { title: 'Save the picture', defaultPath: safeFileName(String(job.name || 'Ozy').replace(/\.png$/i, '')) + '.png', filters: [{ name: 'PNG picture', extensions: ['png'] }] });
    if (r.canceled || !r.filePath) return null;
    await fs.promises.writeFile(r.filePath, pngBytes(pages[0]));
    return r.filePath;
  }
  if (job.kind === 'pngs') {
    const r = await dialog.showOpenDialog(owner, { title: 'Folder for the frame pictures', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const names = Array.isArray(job.names) ? job.names : [];
    const used = new Set();
    for (const [i, p] of pages.entries()) {
      let base = `${String(i + 1).padStart(2, '0')} ${safeFileName(names[i] || 'Frame')}`, k = 2;
      while (used.has(base.toLowerCase())) base = `${base} (${k++})`;
      used.add(base.toLowerCase());
      await fs.promises.writeFile(path.join(r.filePaths[0], base + '.png'), pngBytes(p));
    }
    return r.filePaths[0];
  }
  if (job.kind === 'pdf') {
    const r = await dialog.showSaveDialog(owner, { title: 'Save the PDF', defaultPath: safeFileName(String(job.name || 'Ozy').replace(/\.pdf$/i, '')) + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (r.canceled || !r.filePath) return null;
    // the pictures in a page each, in a hidden window of its own, printed to PDF
    const dir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'ozy-pdf-'));
    const { nativeImage } = require('electron');
    try {
      // (one page size for all, the largest picture's: Chromium ignores a size per page) each picture
      // centred on a page of its own
      let W = 1, H = 1, body = '';
      for (const [i, p] of pages.entries()) {
        const bytes = pngBytes(p);
        await fs.promises.writeFile(path.join(dir, `${i}.png`), bytes);
        const sz = nativeImage.createFromBuffer(bytes).getSize();
        W = Math.max(W, sz.width); H = Math.max(H, sz.height);
        body += `<div class="pg"><img src="${i}.png"></div>`;
      }
      const css = `@page { size: ${W}px ${H}px; margin: 0 } html, body { margin: 0; padding: 0; background: #fff }
        .pg { width: ${W}px; height: ${H}px; display: flex; align-items: center; justify-content: center; overflow: hidden; break-after: page; }
        .pg:last-child { break-after: auto } .pg img { max-width: 100%; max-height: 100%; display: block }`;
      await fs.promises.writeFile(path.join(dir, 'pages.html'), `<!doctype html><meta charset="utf-8"><style>${css}</style>${body}`);
      const pw = new BrowserWindow({ show: false, webPreferences: { partition: 'ozy-export', javascript: false, sandbox: true } });
      try {
        await pw.loadFile(path.join(dir, 'pages.html'));
        const pdf = await pw.webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, margins: { marginType: 'none' } });
        await fs.promises.writeFile(r.filePath, pdf);
      } finally { pw.destroy(); }
      return r.filePath;
    } finally { fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  }
  return null;
}
ipcMain.handle('miro-forget-token', () => { try { fs.unlinkSync(miroTokenPath()); } catch {} return true; });
ipcMain.handle('miro-cancel', () => { if (miroAbort) miroAbort.abort(); return true; });
ipcMain.handle('miro-import', async (e, opts = {}) => {
  if (miroAbort) return { error: 'An import is already running.' };
  const typed = String(opts.token || '').trim();
  const token = typed || miroSavedToken();
  const root = String(opts.root || '') || miroDefaultRoot();
  miroAbort = new AbortController();
  const send = (p) => { try { if (!e.sender.isDestroyed()) e.sender.send('miro-progress', p); } catch {} };
  try {
    // (OZY_MIRO_API: a pretend Miro for testing, honoured only in a dev run, never in the installed app)
    const apiBase = !app.isPackaged && process.env.OZY_MIRO_API ? process.env.OZY_MIRO_API : undefined;
    const imp = MiroImport.createImporter({ log: (level, msg, data) => log(level, msg, data), ...(apiBase ? { apiBase } : {}) });
    // Miro's own crops: what the user copied in Miro (Ctrl+A, Ctrl+C on the board) is on the
    // clipboard, with every picture's crop in it (lib/miroclip.js). Read only, never changed.
    let miroCopy = null;
    try {
      const decoded = MiroClip.decode(require('electron').clipboard.readHTML());
      if (decoded) miroCopy = MiroClip.info(decoded); // crops, layer order, text heights and styles, frames
      log('info', 'miro copy on the clipboard', decoded ? { board: decoded.boardId, objects: decoded.objects.length, pictureCrops: miroCopy.crops.size } : { none: true });
    } catch (e) { log('warn', 'miro copy could not be read', { error: String(e && e.message || e) }); }
    const r = await imp.run({ boardUrl: opts.boardUrl, token, root, onProgress: send, signal: miroAbort.signal, boardDir: (id) => miroBoards()[id] || null, miroCopy,
      rememberDir: (id, dir) => miroBoards({ ...miroBoards(), [id]: dir }) }); // next time this board continues in the same folder
    if (typed && opts.remember) miroSaveToken(typed);
    return { sessionPath: r.sessionPath, dir: r.dir, summary: r.summary, failed: r.failed, items: r.items };
  } catch (err) {
    const msg = err instanceof MiroImport.ImportError ? err.message : `The import stopped: ${err && err.message ? err.message : err}`;
    log('warn', 'miro import failed', { error: msg });
    return { error: msg };
  } finally { miroAbort = null; }
});

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Add folder', properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
// Non-recursive: media files directly in the folder, sorted by name. Runs of frames come back as
// sequences (their frames are left out of files); a lone exr / tif / dpx frame is a file of kind 'frame'.
function readSequences(dir, names) {
  const frames = names.filter((n) => Sequence.isFrameExt(n));
  const { sequences } = Sequence.detect(frames);
  const members = new Set(sequences.flatMap((s) => s.frames));
  return { sequences: sequences.map(({ frames: _f, ...s }) => ({ ...s, dir })), members }; // the frame list stays here (missing[] says the rest)
}
ipcMain.handle('list-folder', async (_e, dir) => {
  // a folder source can live on a share that has gone away since it was added
  const entries = await guardedReaddir(dir, { withFileTypes: true });
  if (!entries) return { ok: false, files: [], sequences: [] };
  const names = entries.filter((d) => d.isFile()).map((d) => d.name);
  // Spotting sequences is a convenience; listing the folder is not. If detection ever throws on
  // some filename nobody thought of, the folder still lists its plain files.
  let sequences = [], members = new Set();
  try { ({ sequences, members } = readSequences(dir, names)); }
  catch (err) { logError('sequence detect failed', err, { dir, files: names.length }); sequences = []; members = new Set(); }
  const files = [];
  for (const n of Sources.filterMedia(names, { images: true })) {
    if (members.has(n)) continue;
    const p = path.join(dir, n);
    const st = await guardedStat(p); // the folder answered, so these are quick; the guard is for a share dying mid-listing
    if (st) files.push({ path: p, name: n, size: st.size, mtimeMs: st.mtimeMs, kind: Sources.kindOf(n) });
  }
  return { ok: true, files, sequences };
});

// Local-file thumbnails: one JPEG per file (same hash as proxies) from 10 % in,
// made lazily as sidebar rows scroll into view, at most two ffmpeg jobs at once.
let thumbRunning = 0; const thumbWaiting = [];
function nextThumb() { if (thumbRunning < 2 && thumbWaiting.length) thumbWaiting.shift()(); }
ipcMain.handle('thumb', (_e, filePath) => new Promise((resolve) => {
  const job = async () => {
    thumbRunning++;
    const done = (v) => { thumbRunning--; resolve(v); nextThumb(); };
    const stat = await guardedStat(filePath);
    if (!stat) return done(null);
    fs.mkdirSync(thumbDir(), { recursive: true });
    const out = path.join(thumbDir(), ProxyCache.name(filePath, stat.size, stat.mtimeMs).replace(/\.mp4$/, '.jpg'));
    if (fs.existsSync(out)) return done(out);
    if (!checkTools()) return done(null);
    if (Sources.kindOf(filePath) === 'image') { // images: no seek, just scale the first frame
      return execFile(binPath('ffmpeg'), ['-y', '-i', filePath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', out], { windowsHide: true }, (e2) => done(e2 ? null : out));
    }
    if (Sources.kindOf(filePath) === 'frame') { // exr / tif / dpx: the frame player's decode (sRGB, no exposure), scaled
      const vf = 'scale=320:-2,' + Sequence.filter({ seq: { ext: path.extname(filePath).slice(1) }, colour: 'srgb', useZscale: ffmpegHasSync('zscale') });
      return execFile(binPath('ffmpeg'), ['-y', '-i', filePath, '-frames:v', '1', '-vf', vf, '-q:v', '4', out], { windowsHide: true }, (e2) => done(e2 ? null : out));
    }
    execFile(binPath('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', filePath], { windowsHide: true }, (err, stdout) => {
      const dur = err ? 0 : Number(stdout) || 0;
      const ss = (dur * 0.1).toFixed(2);
      execFile(binPath('ffmpeg'), ['-y', '-ss', ss, '-i', filePath, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', out], { windowsHide: true }, (e2) => done(e2 ? null : out));
    });
  };
  thumbWaiting.push(job); nextThumb();
}));

// ---- updates ----
// The installed Windows build updates itself with electron-updater. The portable exe (electron-updater
// doesn't support it) and Mac (the build is unsigned, so it would refuse) just get told that a newer
// release exists, with a link. Dev runs behave like the portable one. This check is the only network
// call the app makes on its own, it runs once at launch, and App ▾ can turn it off.
const REPO = { owner: 'CaptainSamus', repo: 'OzyMultiMediaPlayer' };
const isPortable = () => !!process.env.PORTABLE_EXECUTABLE_DIR;
// The block at the top of every run (and of every diagnostics paste). Answers "what was running?"
function startupHeader() {
  let ytdlp = false;
  try { ytdlp = fs.existsSync(binPath('yt-dlp')); } catch {}
  let hasQjs = false;
  try { hasQjs = !!qjs(); } catch {} // YouTube needs it; the header is where you look first
  return LogFmt.header({
    version: (() => { try { return require('./package.json').buildVersion || app.getVersion(); } catch { return null; } })(),
    build: !app.isPackaged ? 'dev' : isPortable() ? 'portable' : 'installed',
    platform: process.platform,
    arch: process.arch,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    userData: app.getPath('userData'),
    logs: logsDir(),
    tools: { ffmpeg: checkTools(), ffprobe: checkTools(), 'yt-dlp': ytdlp, qjs: hasQjs },
    settings: readSettings(),
  });
}
const canAutoUpdate = () => process.platform === 'win32' && app.isPackaged && !isPortable();
const appVersion = () => require('./package.json').buildVersion || app.getVersion();
let updater = null, updateReady = false;
// A local test build is versioned like 0.2.16-local.29. With pre-releases allowed, electron-updater
// reads that "-local" as a release channel and accepts only release tags on the same channel. Our
// tags (v0.3.0.0) never are one, so every check failed with "No published versions on GitHub" and
// the local build never saw 0.3 (Mark, 2026-11-19). A build like that looks at the newest full
// release instead. Release builds (0.3.0, from the tag) have no "-" part and are unaffected.
const allowPrerelease = (s) => s.updates.includePrerelease && !app.getVersion().includes('-');
// electron-updater's raw errors are not for reading: app-update.yml is missing in a build that
// wasn't produced by an installer, and a network failure shouldn't look like a bug in the app.
function updateErrorText(err) {
  const raw = String((err && err.message) || err || '');
  if (/app-update\.yml|ENOENT/i.test(raw)) return 'This build cannot update itself; download the new version instead';
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|network|getaddrinfo/i.test(raw)) return 'Could not reach GitHub to check for updates';
  return raw.split('\n')[0].slice(0, 160);
}
const toWin = (msg) => { if (win && !win.webContents.isDestroyed()) win.webContents.send('update-event', msg); };

function getUpdater() {
  if (!canAutoUpdate()) return null;
  if (!updater) {
    try {
      ({ autoUpdater: updater } = require('electron-updater'));
      updater.logger = elog; // electron-updater's own diagnostics land in the same file
      updater.autoDownload = false;
      updater.autoInstallOnAppQuit = true;
      updater.allowPrerelease = allowPrerelease(readSettings());
      const displayUpdateVersion = (info) => {
        const candidates = [
          info && info.tag,
          info && info.releaseName,
          info && info.path,
          ...(Array.isArray(info && info.files) ? info.files.map((f) => f && f.url) : []),
        ];
        for (const c of candidates) {
          const m = typeof c === 'string' && c.match(/\bv?(\d+\.\d+\.\d+\.\d+)\b/);
          if (m) return m[1];
        }
        return (info && info.version) || '';
      };
      updater.on('update-available', (info) => { const ver = displayUpdateVersion(info); log('info', 'update available', { version: ver, semver: info.version }); toWin({ kind: 'available', version: ver, notes: typeof info.releaseNotes === 'string' ? info.releaseNotes.slice(0, 500) : '' }); });
      updater.on('update-not-available', () => { log('info', 'update: already newest', { version: appVersion() }); toWin({ kind: 'none', version: appVersion() }); });
      updater.on('download-progress', (p) => toWin({ kind: 'progress', percent: Math.round(p.percent) }));
      updater.on('update-downloaded', (info) => { const ver = displayUpdateVersion(info); updateReady = true; log('info', 'update downloaded, ready to install', { version: ver, semver: info.version }); toWin({ kind: 'ready', version: ver }); });
      updater.on('error', (err) => { logError('update', err); toWin({ kind: 'error', message: String(err && err.message || err).slice(0, 200) }); });
    } catch (e) { logError('electron-updater could not start', e); updater = null; }
  }
  return updater;
}

const Version = require('./lib/version'); // 4-part version comparison, with its own tests
// portable / Mac / dev: ask GitHub what the newest release is and pass the link on
async function noticeCheck(manual) {
  const s = readSettings();
  if (!manual && !s.updates.auto) return { ok: false, skipped: true };
  try {
    const { net } = require('electron');
    const res = await net.fetch(`https://api.github.com/repos/${REPO.owner}/${REPO.repo}/releases?per_page=5`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) return { ok: false, error: 'GitHub said ' + res.status };
    const list = await res.json();
    const releases = (Array.isArray(list) ? list : []).filter((r) => !r.draft && (s.updates.includePrerelease || !r.prerelease));
    const mine = appVersion();
    const newest = releases.find((r) => Version.newer(r.tag_name, mine));
    if (newest) { toWin({ kind: 'notice', version: String(newest.tag_name).replace(/^v/, ''), url: newest.html_url }); return { ok: true, found: true }; }
    toWin({ kind: 'none', version: mine });
    return { ok: true, found: false };
  } catch (e) { return { ok: false, error: String(e.message).slice(0, 160) }; }
}

ipcMain.handle('update-info', () => ({
  version: appVersion(), platform: process.platform, packaged: app.isPackaged,
  portable: isPortable(), canAutoUpdate: canAutoUpdate(), ready: updateReady,
  settings: readSettings().updates,
}));
ipcMain.handle('update-check', async (_e, manual) => {
  const s = readSettings();
  if (!manual && !s.updates.auto) return { ok: false, skipped: true };
  const up = getUpdater();
  if (!up) return noticeCheck(manual); // portable, Mac, or dev
  up.allowPrerelease = allowPrerelease(s);
  try { await up.checkForUpdates(); return { ok: true }; }
  catch (e) { const msg = updateErrorText(e); if (manual) toWin({ kind: 'error', message: msg }); return { ok: false, error: msg }; }
});
ipcMain.handle('update-download', async () => {
  const up = getUpdater();
  if (!up) return { ok: false, error: 'This build installs updates by hand' };
  try { await up.downloadUpdate(); return { ok: true }; }
  catch (e) { const msg = String(e.message).slice(0, 160); toWin({ kind: 'error', message: msg }); return { ok: false, error: msg }; }
});
ipcMain.on('update-install', () => { const up = getUpdater(); if (up && updateReady) up.quitAndInstall(); });
ipcMain.handle('open-external', (_e, url) => {
  const u = String(url);
  if (!/^https:\/\/(github\.com|api\.github\.com)\//.test(u)) return false; // only our own release pages
  require('electron').shell.openExternal(u);
  return true;
});

// ---- bookmark blocks (Mark, 2026-11-16) ----
// A link in a bookmark block opens in the default browser (http / https only). A link pasted into
// one is looked up for its page title, site name and icon. The lookup runs in its own in-memory
// session, apart from the window's: the window's network allowlist above stays as it is, and the
// sites see no cookies. At most ~1 MB of the page is read (its <head> is enough) and a 64 KB icon.
const LinkTable = require('./lib/linktable');
ipcMain.handle('open-link', (_e, url) => {
  const u = LinkTable.cleanUrl(url);
  if (!u) return false;
  require('electron').shell.openExternal(u);
  return true;
});
let linkSession = null;
const linkSes = () => linkSession || (linkSession = session.fromPartition('ozy-link-info'));
async function linkFetch(url, ms, accept) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  try { return { res: await linkSes().fetch(url, { signal: ctl.signal, redirect: 'follow', headers: { Accept: accept, 'Accept-Language': 'en-US,en;q=0.8' } }), ctl, timer }; }
  catch (e) { clearTimeout(timer); throw e; }
}
// the body up to `cap` bytes (stopping early once `until` shows up in the text), then let go of the rest
async function readCapped(res, cap, until) {
  const reader = res.body && res.body.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(Buffer.from(value)); n += value.length;
      if (n >= cap) break;
      if (until && Buffer.from(value).toString('latin1').toLowerCase().includes(until)) break;
    }
  } finally { try { await reader.cancel(); } catch {} }
  return Buffer.concat(parts).subarray(0, cap);
}
async function linkIcon(url) {
  if (!url) return '';
  let f;
  try {
    f = await linkFetch(url, 6000, 'image/*');
    const type = (f.res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!f.res.ok || !/^image\/[a-z0-9.+-]+$/.test(type)) return '';
    const buf = await readCapped(f.res, 64 * 1024 + 1);
    if (!buf.length || buf.length > 64 * 1024) return '';
    return `data:${type === 'image/vnd.microsoft.icon' ? 'image/x-icon' : type};base64,${buf.toString('base64')}`;
  } catch { return ''; }
  finally { if (f) clearTimeout(f.timer); }
}
ipcMain.handle('link-info', async (_e, raw) => {
  const url = LinkTable.cleanUrl(raw);
  if (!url) return { ok: false };
  let title = '', site = '', page = url, iconHref = '';
  // YouTube's page can be a cookie-consent page; its oEmbed answer is the video's own title
  if (LinkTable.isYouTube(url)) {
    let f;
    try {
      f = await linkFetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`, 6000, 'application/json');
      if (f.res.ok) { const j = JSON.parse((await readCapped(f.res, 64 * 1024)).toString('utf8')); title = String(j.title || ''); site = 'YouTube'; }
    } catch {} finally { if (f) clearTimeout(f.timer); }
  }
  if (!title) {
    let f;
    try {
      f = await linkFetch(url, 9000, 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5');
      page = f.res.url || url;
      const type = (f.res.headers.get('content-type') || '').toLowerCase();
      if (!f.res.ok) { try { await f.res.body.cancel(); } catch {} } // an error or a bot check: its title is not the page's
      else if (/html|xml/.test(type)) {
        const buf = await readCapped(f.res, 1024 * 1024, '</head>');
        const cs = (/charset=([\w-]+)/.exec(type) || /<meta[^>]+charset=["']?([\w-]+)/i.exec(buf.toString('latin1')) || [])[1];
        let text;
        try { text = new TextDecoder(cs || 'utf-8').decode(buf); } catch { text = buf.toString('utf8'); }
        const h = LinkTable.parseHead(text, page);
        title = h.title; site = site || h.site; iconHref = h.icon;
      } else {
        try { await f.res.body.cancel(); } catch {}
        // a picture or a PDF: its file name is its name
        const last = decodeURIComponent((new URL(page).pathname.split('/').filter(Boolean).pop()) || '');
        title = last;
      }
    } catch (e) {
      if (!site) return { ok: false, error: String(e && e.message || e).slice(0, 160) };
    } finally { if (f) clearTimeout(f.timer); }
  }
  const icon = await linkIcon(LinkTable.iconUrl(iconHref, page));
  return { ok: true, title, site, icon, url: page };
});

// ---- image sequences: the frame player's decode cache ----
// PNG / JPEG / WebP frames are read by the renderer straight from the originals. EXR / TIFF / DPX
// frames are decoded by ffmpeg into userData/frames/<key>/<frame>.png (8-bit display frames; the
// key includes the EXR look, so a new exposure or colour setting gets its own folder). Batches of up
// to 24 contiguous frames, at most two ffmpeg processes (more don't help: see lib/sequence.js).
const framesDir = () => path.join(app.getPath('userData'), 'frames');
let filterList = null;
function ffmpegHasSync(name) {
  if (filterList === null) {
    try { filterList = require('child_process').execFileSync(binPath('ffmpeg'), ['-hide_banner', '-filters'], { windowsHide: true, encoding: 'utf8' }); }
    catch { filterList = ''; }
  }
  return new RegExp(`\\s${name}\\s`).test(filterList);
}
ipcMain.handle('ffmpeg-has', (_e, name) => checkTools() && ffmpegHasSync(String(name)));
ipcMain.handle('frames-dir', () => framesDir());

// The run a picked or dropped frame belongs to (null if it's alone; the renderer then makes a
// one-frame sequence for exr / tif / dpx).
ipcMain.handle('sequence-for', async (_e, filePath) => {
  const dir = path.dirname(filePath), name = path.basename(filePath);
  const names = await guardedReaddir(dir);
  if (!names) return null;
  return readSequences(dir, names).sequences.find((s) => Sequence.sameRun(s, name)) || null;
});
// First frame's mtime (part of the cache key) and picture size.
ipcMain.handle('seq-info', async (_e, dir, seq) => {
  const first = path.join(dir, Sequence.framePath(seq, seq.start));
  const firstStat = await guardedStat(first);
  if (!firstStat) return { ok: false };
  const firstMtime = firstStat.mtimeMs;
  const size = !checkTools() ? {} : await new Promise((resolve) => {
    execFile(binPath('ffprobe'), ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', first], { windowsHide: true }, (err, out) => {
      if (err) logTool('ffprobe (sequence size)', ['-show_entries', 'stream=width,height', first], err, '');
      try { const s = JSON.parse(out).streams[0]; resolve({ width: s.width, height: s.height }); } catch { resolve({}); }
    });
  });
  return { ok: true, firstMtime, ...size };
});
// The parts / layers of an EXR frame, from the first 64 KB of it (headers live at the front).
ipcMain.handle('exr-layers', async (_e, filePath) => {
  const head = await guardedReadHead(filePath, 65536);
  return head ? ExrHeader.parse(new Uint8Array(head)) : null;
});
ipcMain.handle('frames-on-disk', (_e, key) => {
  if (!/^[0-9a-f]{16}$/.test(String(key))) return [];
  try { return fs.readdirSync(path.join(framesDir(), key)).filter((f) => /^\d+\.png$/.test(f)).map((f) => parseInt(f, 10)).sort((a, b) => a - b); }
  catch { return []; }
});

const MAX_FRAME_PROCS = 2;
const frameKeys = new Map(); // key -> { req, sender, pending: [[a, b]], running: Map(child -> [a, b]) }; last entry = asked most recently
let frameProcs = 0;
// req: { key, dir, seq, exposure, colour, ranges: [[a, b], ...] } in frame numbers, most wanted first.
// A new request for a key replaces what that key still has waiting (the playhead moved).
ipcMain.on('ensure-frames', (e, req) => {
  if (!req || !/^[0-9a-f]{16}$/.test(String(req.key)) || !req.seq || !checkTools()) return;
  const out = path.join(framesDir(), req.key);
  const prev = frameKeys.get(req.key);
  const entry = prev || { running: new Map() };
  entry.req = req; entry.sender = e.sender; entry.cancelled = false;
  const busy = (f) => [...entry.running.values()].some(([a, b]) => f >= a && f <= b);
  const missing = new Set(req.seq.missing || []);
  const want = []; const seen = new Set();
  for (const [a0, b0] of req.ranges || []) {
    const a = Math.max(req.seq.start, a0), b = Math.min(req.seq.end, b0);
    for (let f = a; f <= b; f++) {
      if (seen.has(f) || missing.has(f) || busy(f)) continue;
      seen.add(f);
      if (!fs.existsSync(path.join(out, Sequence.cacheFile(req.seq, f)))) want.push(f);
    }
  }
  // contiguous batches, in the order asked (so the frames around the playhead go first)
  const batches = []; let run = [];
  for (const f of want) { if (run.length && f !== run[run.length - 1] + 1) { batches.push(...Sequence.batches(run)); run = []; } run.push(f); }
  if (run.length) batches.push(...Sequence.batches(run));
  entry.pending = batches;
  frameKeys.delete(req.key); frameKeys.set(req.key, entry);
  framesPump();
});
function framesPump() {
  while (frameProcs < MAX_FRAME_PROCS) {
    const entry = [...frameKeys.values()].reverse().find((k) => k.pending && k.pending.length);
    if (!entry) return;
    const [a, b] = entry.pending.shift();
    runFrameBatch(entry, a, b);
  }
}
function runFrameBatch(entry, a, b) {
  const { req } = entry;
  const out = path.join(framesDir(), req.key);
  const tmp = path.join(out, `.part-${a}-${process.hrtime.bigint()}`); // renamed into place only when ffmpeg succeeds
  const send = (...x) => { if (!entry.sender.isDestroyed()) entry.sender.send(...x); };
  try { fs.mkdirSync(tmp, { recursive: true }); } catch (err) { send('frames-failed', req.key, a, b, err.message); return; }
  const args = Sequence.decodeArgs({ dir: req.dir, seq: req.seq, from: a, to: b, outDir: tmp, exposure: req.exposure, colour: req.colour, useZscale: ffmpegHasSync('zscale'), sep: path.sep });
  frameProcs++;
  const child = spawn(binPath('ffmpeg'), args, { windowsHide: true });
  entry.running.set(child, [a, b]);
  let tail = '';
  child.stderr.on('data', (d) => { tail = (tail + d).slice(-1500); });
  child.on('error', () => {}); // 'close' follows
  child.on('close', (code) => {
    frameProcs--; entry.running.delete(child);
    if (code === 0) { try { for (const f of fs.readdirSync(tmp)) fs.renameSync(path.join(tmp, f), path.join(out, f)); } catch {} }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    if (code === 0) send('frames-ready', req.key, a, b);
    else if (!entry.cancelled) send('frames-failed', req.key, a, b, tail.trim().split('\n').slice(-3).join('\n') || `ffmpeg exited with ${code}`);
    framesPump();
  });
}
function cancelFrames(key) {
  const entry = frameKeys.get(key); if (!entry) return;
  entry.cancelled = true; entry.pending = [];
  for (const child of entry.running.keys()) { try { child.kill(); } catch {} }
  frameKeys.delete(key);
}
function cancelAllFrames() { for (const key of [...frameKeys.keys()]) cancelFrames(key); }
ipcMain.on('cancel-frames', (_e, key) => cancelFrames(key));
app.on('will-quit', cancelAllFrames);

// ---- YouTube / Twitch clips as real video tiles (yt-dlp) ----
// resolve-stream hands the renderer a direct URL a <video> can play (combined audio+video, so 720p
// or less). Those URLs expire, so the answer is cached only until WebStream says it is stale.
// download-video merges the best video+audio into the proxies cache for full quality and offline.
const WebStream = require('./lib/webstream');
// Without the runtime yt-dlp fails on YouTube in ways that read like a yt-dlp bug, so say what is
// actually wrong rather than letting somebody debug the wrong thing for an hour.
// Only when the binary really is absent AND the failure looks like its absence, so a private or
// deleted video is not reported as a missing runtime.
const missingRuntimePrefix = (stderr) => (!qjs() && WebStream.runtimeLikely(stderr) ? 'YouTube needs the bundled JavaScript runtime (qjs), which is missing. ' : '');
const resolved = new Map(); // url -> { url, height, title, resolvedAt }
ipcMain.handle('resolve-stream', (_e, pageUrl) => new Promise((resolve) => {
  const key = String(pageUrl);
  const hit = resolved.get(key);
  if (hit && !WebStream.isExpired(hit.resolvedAt)) return resolve({ ok: true, ...hit });
  if (!fs.existsSync(binPath('yt-dlp'))) return resolve({ ok: false, error: 'yt-dlp not found' });
  // Which YouTube player client yields real formats changes over time, so try them in turn.
  const clients = String(key).includes('youtube') || String(key).includes('youtu.be') ? WebStream.CLIENTS : [''];
  let lastErr = '', lastStderr = '', outdated = false;
  const attempt = (i) => {
    if (i >= clients.length) return resolve({ ok: false, error: missingRuntimePrefix(lastStderr) + (lastErr || 'Could not resolve this video'), outdated });
    const args = WebStream.resolveArgs(key, clients[i], { qjs: qjs() });
    execFile(binPath('yt-dlp'), args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60000 }, (err, stdout, stderr) => {
    if (err) logTool(`yt-dlp resolve (${clients[i]})`, args, err, stderr);
      const info = WebStream.parseResolved(stdout);
      if (!info) {
        lastErr = String(stderr || (err && err.message) || '').trim().split('\n').slice(-1)[0] || lastErr;
        lastStderr += String(stderr || ''); // every client's complaint, for runtimeLikely
        outdated = outdated || Playlist.isOutdatedError(stderr);
        return attempt(i + 1);
      }
      const entry = { ...info, client: clients[i], resolvedAt: Date.now() };
      resolved.set(key, entry);
      resolve({ ok: true, ...entry });
    });
  };
  attempt(0);
}));

const downloadJobs = new Map(); // out path -> { child, reject }
let downloadQueue = Promise.resolve();
ipcMain.handle('download-video', (e, pageUrl, type, id) => {
  const send = (...args) => { if (!e.sender.isDestroyed()) e.sender.send('download-progress', ...args); };
  const run = () => new Promise((resolve, reject) => {
    if (!fs.existsSync(binPath('yt-dlp'))) return reject(new Error('yt-dlp not found'));
    fs.mkdirSync(proxyDir(), { recursive: true });
    const out = path.join(proxyDir(), WebStream.downloadName(type, id));
    if (fs.existsSync(out)) { send(pageUrl, 1); return resolve({ file: out }); } // already downloaded
    const tmp = out + '.part.mp4';
    const binDir = path.dirname(binPath('ffmpeg')); // yt-dlp needs ffmpeg to merge the two streams
    // the client that resolving found works goes first; otherwise try them in order
    const hitClient = (resolved.get(String(pageUrl)) || {}).client;
    const clients = String(pageUrl).includes('youtu') ? [...new Set([hitClient || '', ...WebStream.CLIENTS])] : [''];
    let ci = 0, started = false, tail = '';
    const attempt = () => {
    const args = WebStream.downloadArgs(pageUrl, tmp, binDir, clients[ci], { qjs: qjs() });
    const child = spawn(binPath('yt-dlp'), args, { windowsHide: true });
    downloadJobs.set(out, { child, reject });
    const onText = (buf) => {
      const s = buf.toString();
      tail = (tail + s).slice(-2000);
      const frac = WebStream.parseProgress(s);
      if (frac !== null) { started = true; send(pageUrl, frac); }
    };
    child.stdout.on('data', onText); // yt-dlp prints progress on stdout
    child.stderr.on('data', onText);
    child.on('close', (code) => {
      downloadJobs.delete(out);
      if (code !== 0 && code !== null) logTool(`yt-dlp download (${clients[ci]})`, args, new Error('exit ' + code), tail);
      // no formats for this client and nothing downloaded yet: try the next one
      if (code !== 0 && code !== null && !started && ++ci < clients.length) { tail = ''; return attempt(); }
      if (code === 0) {
        // yt-dlp may add its own extension when merging; take whatever it actually wrote
        const made = fs.existsSync(tmp) ? tmp : ['.mp4', '.mkv', '.webm'].map((x) => tmp + x).find((p) => fs.existsSync(p));
        if (!made) return reject(new Error('yt-dlp finished but wrote no file'));
        try { fs.renameSync(made, out); } catch (err) { return reject(new Error('Could not save the download: ' + err.message)); }
        send(pageUrl, 1);
        resolve({ file: out });
      } else {
        for (const p of [tmp, tmp + '.mp4', tmp + '.mkv', tmp + '.webm']) { try { fs.unlinkSync(p); } catch {} }
        reject(new Error(code === null ? 'Cancelled' : missingRuntimePrefix(tail) + 'yt-dlp failed:\n' + tail.trim().split('\n').slice(-3).join('\n')));
      }
    });
    };
    attempt();
  });
  const p = downloadQueue.then(run, run);
  downloadQueue = p.catch(() => {});
  return p;
});
ipcMain.on('cancel-download', (_e, type, id) => {
  const job = downloadJobs.get(path.join(proxyDir(), WebStream.downloadName(type, id)));
  if (job) job.child.kill();
});
// is a download already in the cache? (download mode is then instant)
ipcMain.handle('downloaded-file', (_e, type, id) => {
  const out = path.join(proxyDir(), WebStream.downloadName(type, id));
  return fs.existsSync(out) ? out : null;
});

// ---- YouTube playlists via the bundled yt-dlp ----
// yt-dlp runs as its own process (it talks to YouTube directly, outside the renderer's allowlist).
const Playlist = require('./lib/playlist');
ipcMain.handle('ytdlp-available', () => fs.existsSync(binPath('yt-dlp')));
ipcMain.handle('list-playlist', (_e, url) => new Promise((resolve) => {
  if (!fs.existsSync(binPath('yt-dlp'))) return resolve({ ok: false, error: 'yt-dlp not found' });
  const args = ['--flat-playlist', '-J', ...WebStream.runtimeArgs(qjs()), String(url)];
  execFile(binPath('yt-dlp'), args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 120000 }, (err, stdout, stderr) => {
    if (err) {
      logTool('yt-dlp playlist', args, err, stderr);
      return resolve({ ok: false, error: missingRuntimePrefix(stderr) + String(stderr || err.message).trim().split('\n').slice(-2).join('\n'), outdated: Playlist.isOutdatedError(stderr) });
    }
    const pl = Playlist.parseFlat(stdout);
    resolve(pl ? { ok: true, playlist: pl } : { ok: false, error: 'Could not read playlist' });
  });
}));
// Self-update (network, only when the user clicks it). Runs on a copy in userData/bin, which
// binPath then prefers, because the install folder usually isn't writable.
ipcMain.handle('update-ytdlp', () => new Promise((resolve) => {
  try {
    if (!fs.existsSync(userYtdlp())) { fs.mkdirSync(path.dirname(userYtdlp()), { recursive: true }); fs.copyFileSync(bundledYtdlp(), userYtdlp()); }
  } catch (e) { return resolve({ ok: false, output: 'Could not copy yt-dlp: ' + e.message }); }
  execFile(userYtdlp(), ['-U'], { windowsHide: true, timeout: 120000 }, (err, stdout, stderr) => resolve({ ok: !err, output: (String(stdout) + String(stderr)).trim().split('\n').slice(-3).join('\n') }));
}));

// ---- Rocket Money calendar subscriptions sync (isolated session) ----
const RocketMoney = require('./lib/rocketmoney');
const RM_PARTITION = 'persist:rocketmoney';
const RM_RECURRING_URL = 'https://app.rocketmoney.com/recurring';
const RM_TRANSACTIONS_URL = 'https://app.rocketmoney.com/transactions';
const rmStorePath = () => path.join(app.getPath('userData'), 'rocketmoney-subs.json');
const rmSession = () => session.fromPartition(RM_PARTITION);

let rmWin = null;
let rmCapturedPayloads = [];
let rmPendingReqs = new Map();
let rmAutoSyncTimer = null;
let rmSilentMode = false;

function rmReadStore() {
  try {
    const raw = JSON.parse(fs.readFileSync(rmStorePath(), 'utf8'));
    const norm = RocketMoney.normalizeStore(raw);
    if ((Number(raw && raw.version) || 1) < norm.version) {
      rmWriteStore(norm);
    }
    return norm;
  } catch {
    return RocketMoney.normalizeStore({});
  }
}

function rmWriteStore(store) {
  const clean = RocketMoney.normalizeStore(store);
  try {
    fs.mkdirSync(path.dirname(rmStorePath()), { recursive: true });
    fs.writeFileSync(rmStorePath(), JSON.stringify(clean, null, 2));
  } catch (e) {
    log('warn', 'rocketmoney store write failed', { err: String(e && e.message || e) });
  }
  return clean;
}

async function rmHasSessionCookies() {
  try {
    const cookies = await rmSession().cookies.get({});
    return cookies.some((c) => /rocketmoney\.com|truebill\.com/i.test(c.domain || ''));
  } catch {
    return false;
  }
}

async function rmBroadcast() {
  const store = rmReadStore();
  const connected = await rmHasSessionCookies();
  const payload = { ...store, connected };
  for (const w of ozyWindows()) {
    try { w.webContents.send('rm-update', payload); } catch {}
  }
  return payload;
}

function sniffImageMime(buf, headerType) {
  if (/^image\/[a-z0-9.+-]+$/.test(headerType)) {
    return headerType === 'image/vnd.microsoft.icon' ? 'image/x-icon' : headerType;
  }
  if (!buf || buf.length < 4) return '';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (buf[0] === 0x00 && buf[1] === 0x00 && buf[2] === 0x01 && buf[3] === 0x00) return 'image/x-icon';
  const head = buf.subarray(0, 256).toString('utf8').trimStart();
  if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  return '';
}

async function rmFetchIconDataUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await rmSession().fetch(url, {
      signal: ctl.signal,
      redirect: 'follow',
      headers: { Accept: 'image/*,*/*;q=0.8' },
    });
    if (!res.ok) return '';
    const headerType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const buf = await readCapped(res, 2 * 1024 * 1024 + 1);
    if (!buf.length || buf.length > 2 * 1024 * 1024) return '';
    const mime = sniffImageMime(buf, headerType);
    if (!mime) return '';
    // Keep small SVG/ICO/PNG as-is; resize larger raster merchant logos cleanly to 96x96 PNG
    if (mime !== 'image/svg+xml' && buf.length > 24 * 1024) {
      try {
        const img = nativeImage.createFromBuffer(buf);
        if (!img.isEmpty()) {
          const sz = img.getSize();
          const resized = (sz.width > 96 || sz.height > 96)
            ? img.resize({ width: 96, height: 96, quality: 'good' })
            : img;
          const png = resized.toPNG();
          if (png && png.length && png.length <= 150 * 1024) {
            return `data:image/png;base64,${png.toString('base64')}`;
          }
        }
      } catch {}
    }
    if (buf.length > 150 * 1024) return '';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

// Scrapes visible recurring / calendar items from the rendered Rocket Money page as a fallback
// and icon enrichment layer alongside passive network JSON capture.
const RM_DOM_SCRAPE_JS = `(() => {
  const items = [];
  const seen = new Set();
  const monthNames = ['january','february','march','april','may','june','july','august','september','october','november','december'];
  const shortMonths = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  const bodyText = (document.body && document.body.innerText) || '';
  const headMatch = bodyText.match(/\\b(January|February|March|April|May|June|July|August|September|October|November|December)\\s+(20\\d{2})\\b/i)
    || bodyText.match(/\\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\\.?\\s+(20\\d{2})\\b/i);
  let pageMonth = new Date().getMonth() + 1;
  let pageYear = new Date().getFullYear();
  if (headMatch) {
    const ml = headMatch[1].toLowerCase().replace(/\\.$/, '');
    const idx = monthNames.indexOf(ml);
    const sidx = shortMonths.indexOf(ml.slice(0, 3));
    pageMonth = idx >= 0 ? idx + 1 : (sidx >= 0 ? sidx + 1 : pageMonth);
    pageYear = Number(headMatch[2]) || pageYear;
  }

  function cleanImgSrc(el) {
    if (!el) return '';
    const src = el.currentSrc || el.getAttribute('src') || '';
    if (/^https?:\\/\\//i.test(src) || /^data:image\\//i.test(src)) return src;
    return '';
  }

  function cleanName(s) {
    return String(s || '').replace(/\\s+(?:logo|icon|avatar|brandmark|emblem)$/i, '').replace(/\\s+/g, ' ').trim();
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  function findDateInText(txt) {
    if (!txt) return { date: '', day: null };
    // Full or short month + day: "Dec 15", "December 15, 2026", "Thu, Dec 15"
    let m = txt.match(/\\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d{2}))?\\b/i);
    if (m) return { date: m[0], day: Number(m[1]) };
    // Numeric M/D or M/D/YYYY
    m = txt.match(/\\b(\\d{1,2})\\/(\\d{1,2})(?:\\/(20\\d{2}|\\d{2}))?\\b/);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12 && Number(m[2]) >= 1 && Number(m[2]) <= 31) {
      return { date: m[0], day: Number(m[2]) };
    }
    // Relative labels on Upcoming tab: "Today", "Tomorrow", "In 5 days", "In 2 weeks"
    m = txt.match(/\\b(?:Due\\s+)?(?:Today|Tomorrow|In\\s+\\d{1,3}\\s+days?|In\\s+\\d{1,2}\\s+weeks?)\\b/i);
    if (m) return { date: m[0], day: null };
    // Ordinal day-of-month: "on the 15th", "every 15th", "15th of"
    m = txt.match(/\\b(?:on\\s+the\\s+|every\\s+|monthly\\s+on\\s+the\\s+)?(\\d{1,2})(?:st|nd|rd|th)\\b/i);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 31) {
      return { date: '', day: Number(m[1]) };
    }
    return { date: '', day: null };
  }

  function findDayFromCalendarCell(el) {
    let cur = el.parentElement;
    for (let depth = 0; depth < 8 && cur && cur !== document.body; depth++) {
      // Explicit data-date / aria-label on calendar cell
      const attrDate = cur.getAttribute('data-date') || cur.getAttribute('data-day') || cur.getAttribute('aria-label') || '';
      if (attrDate) {
        if (/^\\d{4}-\\d{2}-\\d{2}$/.test(attrDate.trim())) return { date: attrDate.trim(), day: Number(attrDate.trim().slice(8, 10)) };
        const parsedAttr = findDateInText(attrDate);
        if (parsedAttr.date || parsedAttr.day) return parsedAttr;
      }
      const rect = cur.getBoundingClientRect();
      // Calendar day cell heuristic: bounded box whose standalone number lines contain exactly ONE day 1..31
      if (rect.width >= 36 && rect.width <= 360 && rect.height >= 36 && rect.height <= 360) {
        const lines = (cur.innerText || '').split(/\\n+/).map((x) => x.trim()).filter(Boolean);
        const dayNums = lines.filter((l) => /^([1-9]|[12]\\d|3[01])$/.test(l)).map(Number);
        if (dayNums.length === 1) {
          const d = dayNums[0];
          return { date: pageYear + '-' + pad2(pageMonth) + '-' + pad2(d), day: d };
        }
      }
      cur = cur.parentElement;
    }
    return { date: '', day: null };
  }

  function findDateFromRowOrSection(el) {
    // Walk up through the row container looking for inline dates
    let rowEl = null;
    let cur = el.parentElement;
    for (let depth = 0; depth < 7 && cur && cur !== document.body; depth++) {
      const txt = (cur.innerText || '').trim();
      if (txt.length > 0 && txt.length <= 360) {
        const hit = findDateInText(txt);
        if (hit.date || hit.day) return { ...hit, rowText: txt };
        if (/\\$\\s*\\d/.test(txt) && !rowEl) rowEl = cur;
      }
      cur = cur.parentElement;
    }
    // If the row itself had no date, check preceding siblings of the row / section wrapper for a date group header
    let probe = rowEl || el.parentElement;
    for (let up = 0; up < 4 && probe && probe !== document.body; up++) {
      let sib = probe.previousElementSibling;
      for (let steps = 0; steps < 6 && sib; steps++) {
        const st = (sib.innerText || '').trim();
        if (st.length > 0 && st.length <= 120) {
          const hit = findDateInText(st);
          if (hit.date || hit.day) return { ...hit, rowText: rowEl ? rowEl.innerText : '' };
        }
        sib = sib.previousElementSibling;
      }
      probe = probe.parentElement;
    }
    return { date: '', day: null, rowText: rowEl ? rowEl.innerText : '' };
  }

  function addItem(raw) {
    const name = cleanName(raw.name);
    if (!name || name.length < 2 || name.length > 80) return;
    if (!raw.date && !raw.day) return;
    const key = name.toLowerCase() + '|' + (raw.date || raw.day || '');
    if (seen.has(key)) return;
    seen.add(key);
    items.push({ ...raw, name });
  }

  const allImgs = Array.from(document.querySelectorAll('img')).filter((img) => {
    const rect = img.getBoundingClientRect();
    if (rect.width < 14 || rect.height < 14 || rect.width > 120 || rect.height > 120) return false;
    return !!cleanImgSrc(img);
  });

  // Prefer Rocket Money merchant logos (logos.rocketmoney.com) and skip payment account/bank icons (e.g. cloudfront bank badges)
  const hasRmLogos = allImgs.some((img) => /logos\\.rocketmoney\\.com/i.test(cleanImgSrc(img)));
  const candidateImgs = hasRmLogos
    ? allImgs.filter((img) => /logos\\.rocketmoney\\.com/i.test(cleanImgSrc(img)))
    : allImgs.filter((img) => !/cloudfront\\.net/i.test(cleanImgSrc(img)));

  for (const img of candidateImgs) {
    const src = cleanImgSrc(img);
    const alt = cleanName(img.getAttribute('alt') || img.getAttribute('title') || '');

    // 1) Try calendar cell first, then list row / section header
    const calHit = findDayFromCalendarCell(img);
    const rowHit = (calHit.date || calHit.day) ? { ...calHit, rowText: '' } : findDateFromRowOrSection(img);
    const dateInfo = (calHit.date || calHit.day) ? calHit : rowHit;
    if (!dateInfo.date && !dateInfo.day) continue;

    let cardEl = null;
    let cardText = rowHit.rowText || '';
    {
      let c = img.parentElement;
      for (let d = 0; d < 6 && c && c !== document.body; d++) {
        const t = (c.innerText || '').trim();
        if (t.length >= 2 && t.length <= 280) {
          cardEl = c;
          if (!cardText) cardText = t;
        }
        if (/\\$\\s*\\d/.test(t)) break;
        c = c.parentElement;
      }
    }

    // Look for a payment account / bank badge image or card label inside the same subscription row
    let accountIconUrl = '';
    let accountName = '';
    if (cardEl) {
      const siblingImgs = Array.from(cardEl.querySelectorAll('img')).filter((other) => other !== img);
      for (const other of siblingImgs) {
        const osrc = cleanImgSrc(other);
        if (!osrc || /logos\\.rocketmoney\\.com/i.test(osrc)) continue;
        accountIconUrl = osrc;
        const oalt = cleanName(other.getAttribute('alt') || other.getAttribute('title') || '');
        if (oalt && !/^(logo|icon|avatar|image)$/i.test(oalt)) accountName = oalt;
        break;
      }
    }
    if (!accountName && cardText) {
      const lines = cardText.split(/\\n+/).map((s) => s.trim()).filter(Boolean);
      const cardLine = lines.find((l) => /\\b(discover|debit|checking|savings|bank|visa|mastercard|amex|ending in \\d{4}|[•*x]{2,4}\\d{4})\\b/i.test(l));
      if (cardLine) accountName = cardLine.slice(0, 80);
    }

    const amtMatch = cardText.match(/\\$\\s*\\d+(?:,\\d{3})*(?:\\.\\d{1,2})?/);
    const cadMatch = cardText.match(/\\b(weekly|bi-?weekly|every 2 weeks|quarterly|yearly|annual(?:ly)?|monthly)\\b/i);
    let name = alt;
    if (!name || /^(logo|icon|avatar|merchant|image|bill)$/i.test(name)) {
      const lines = cardText.split(/\\n+/).map((s) => s.trim()).filter(Boolean);
      name = cleanName(lines.find((l) => !/^\\$?\\d/.test(l) && !/^(monthly|weekly|yearly|due|paid|upcoming|today|tomorrow|in \\d)/i.test(l)) || '');
    }
    if (!name) continue;

    addItem({
      name,
      amount: amtMatch ? amtMatch[0] : null,
      cadence: cadMatch ? cadMatch[1] : undefined,
      date: dateInfo.date || '',
      day: dateInfo.day || undefined,
      iconUrl: /^https?:\\/\\//i.test(src) ? src : '',
      iconDataUrl: /^data:image\\//i.test(src) ? src : '',
      accountName,
      accountIconUrl,
      accountHint: cardText.slice(0, 240),
    });
  }

  // Also grab Next.js hydration payload if present on window
  let hydrated = null;
  try {
    if (window.__NEXT_DATA__ && typeof window.__NEXT_DATA__ === 'object') hydrated = window.__NEXT_DATA__;
  } catch {}
  return { items, hydrated };
})()`;

function rmUpdateHud(status) {
  if (!rmWin || rmWin.isDestroyed()) return;
  try { rmWin.webContents.send('rm-hud-status', status); } catch {}
}

function isRmAppUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return u.protocol === 'https:' && u.hostname === 'app.rocketmoney.com';
  } catch {
    return false;
  }
}

function rmAttachNetworkCapture(targetWin) {
  const wc = targetWin.webContents;
  let listenerBound = false;

  const detachNet = () => {
    if (targetWin.isDestroyed()) return;
    try {
      if (wc.debugger.isAttached()) wc.debugger.detach();
    } catch {}
    rmPendingReqs.clear();
  };

  const ensureNetForApp = (url) => {
    if (targetWin.isDestroyed()) return;
    // Never attach DevTools debugger on auth/login/2FA pages (e.g. auth.rocketaccount.com);
    // only attach once navigation is actually on app.rocketmoney.com.
    if (!isRmAppUrl(url)) {
      detachNet();
      return;
    }
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
      wc.debugger.sendCommand('Network.enable', {
        maxTotalBufferSize: 50 * 1024 * 1024,
        maxResourceBufferSize: 10 * 1024 * 1024,
      }).catch(() => {});
    } catch (e) {
      log('warn', 'rocketmoney debugger attach failed', { err: String(e && e.message || e) });
      return;
    }
    if (listenerBound) return;
    listenerBound = true;
    wc.debugger.on('message', async (_event, method, params) => {
      if (method === 'Network.responseReceived') {
        const resUrl = params && params.response && params.response.url || '';
        const mime = String(params && params.response && params.response.mimeType || '').toLowerCase();
        const status = params && params.response && params.response.status || 0;
        const isRmHost = /rocketmoney\.com|truebill\.com/i.test(resUrl) && !/auth\.rocketaccount\.com/i.test(resUrl);
        const looksJson = /json|graphql/i.test(mime) || /\/graphql|\/api\/|recurring|subscrip|bill|calendar|transaction|account|bank|card|institution/i.test(resUrl);
        if (status >= 200 && status < 300 && isRmHost && looksJson) {
          rmPendingReqs.set(params.requestId, resUrl);
        }
        return;
      }
      if (method === 'Network.loadingFinished' && rmPendingReqs.has(params.requestId)) {
        const resUrl = rmPendingReqs.get(params.requestId);
        rmPendingReqs.delete(params.requestId);
        if (targetWin.isDestroyed()) return;
        try {
          const res = await wc.debugger.sendCommand('Network.getResponseBody', { requestId: params.requestId });
          if (!res || !res.body) return;
          const text = res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body;
          if (!text || text.length > 6 * 1024 * 1024) return;
          const trimmed = text.trim();
          if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return;
          const parsed = JSON.parse(trimmed);
          rmCapturedPayloads.push({ url: resUrl, body: parsed });
          if (rmCapturedPayloads.length > 150) rmCapturedPayloads.shift();

          const detected = RocketMoney.extractFromJsonPayloads(rmCapturedPayloads);
          const detectedTxs = RocketMoney.extractTransactionsFromJsonPayloads(rmCapturedPayloads);
          if (detected.length > 0 || detectedTxs.length > 0) {
            const bits = [];
            if (detected.length > 0) bits.push(`${detected.length} subscription${detected.length === 1 ? '' : 's'}`);
            if (detectedTxs.length > 0) bits.push(`${detectedTxs.length} charge${detectedTxs.length === 1 ? '' : 's'}`);
            rmUpdateHud({
              count: detected.length,
              txCount: detectedTxs.length,
              message: `Found ${bits.join(' · ')} — click to sync`,
            });
            if (rmSilentMode && detected.length > 0 && !rmAutoSyncTimer) {
              rmAutoSyncTimer = setTimeout(() => {
                rmAutoSyncTimer = null;
                rmCommitFromWindow({ closeAfter: true }).catch(() => {});
              }, 1500);
            }
          }
        } catch {}
      }
    });
  };

  wc.on('did-start-navigation', (_e, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace && !isRmAppUrl(url)) detachNet();
  });
  wc.on('did-redirect-navigation', (_e, url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace && !isRmAppUrl(url)) detachNet();
  });
  wc.on('did-navigate', (_e, url) => ensureNetForApp(url));
  wc.on('did-finish-load', () => {
    try {
      if (isRmAppUrl(wc.getURL())) rmSession().cookies.flushStore().catch(() => {});
    } catch {}
  });
}

async function rmCommitFromWindow({ closeAfter = true } = {}) {
  let domRawItems = [];
  let domSubs = [];
  let domTxs = [];
  let hydratedPayloads = [];
  let currentUrl = '';
  if (rmWin && !rmWin.isDestroyed()) {
    try { currentUrl = rmWin.webContents.getURL() || ''; } catch {}
    try {
      const scraped = await rmWin.webContents.executeJavaScript(RM_DOM_SCRAPE_JS, true);
      if (scraped && Array.isArray(scraped.items)) {
        domRawItems = scraped.items;
      }
      if (scraped && scraped.hydrated) {
        hydratedPayloads.push({ url: 'window.__NEXT_DATA__', body: scraped.hydrated });
      }
    } catch {}
  }

  const allPayloads = hydratedPayloads.length ? [...rmCapturedPayloads, ...hydratedPayloads] : rmCapturedPayloads;
  if (domRawItems.length) {
    if (/\/transactions/i.test(currentUrl)) {
      domTxs = RocketMoney.extractTransactionsFromDom(domRawItems, new Date(), allPayloads);
    } else {
      domSubs = RocketMoney.extractFromDomItems(domRawItems, new Date(), allPayloads);
    }
  }
  const existing = rmReadStore();
  const jsonTxs = RocketMoney.extractTransactionsFromJsonPayloads(allPayloads);
  const combinedTxs = RocketMoney.combineTransactions(jsonTxs, domTxs);
  const allKnownTxs = RocketMoney.mergeTransactions(existing.transactions, combinedTxs, 1000);

  const jsonSubs = RocketMoney.extractFromJsonPayloads(allPayloads);
  const combined = RocketMoney.enrichSubsFromTransactions(
    RocketMoney.combineExtracted(jsonSubs, domSubs),
    allKnownTxs
  );

  if (jsonSubs.length === 0 && jsonTxs.length === 0) {
    const shapes = RocketMoney.summarizePayloadShapes(allPayloads);
    log('info', 'rocketmoney capture diagnostics', { payloads: allPayloads.length, jsonCount: 0, domCount: domSubs.length, txDomCount: domTxs.length, shapes });
  }

  if (!combined.length && !combinedTxs.length) {
    return {
      ok: false,
      count: 0,
      txCount: 0,
      error: 'Nothing detected yet — open Recurring or Transactions, wait for items to load, then click Sync.',
    };
  }

  const prevIconByUrl = new Map();
  for (const s of [...existing.subscriptions, ...(existing.transactions || [])]) {
    if (s.iconUrl && s.iconDataUrl) prevIconByUrl.set(s.iconUrl, s.iconDataUrl);
  }

  // Fetch missing merchant logos for subscriptions through the authenticated Rocket Money session
  await Promise.all(combined.map(async (sub) => {
    if (sub.iconDataUrl || !sub.iconUrl) return;
    if (prevIconByUrl.has(sub.iconUrl)) {
      sub.iconDataUrl = prevIconByUrl.get(sub.iconUrl);
      return;
    }
    const dataUrl = await rmFetchIconDataUrl(sub.iconUrl);
    if (dataUrl) sub.iconDataUrl = dataUrl;
  }));

  const nowIso = new Date().toISOString();
  let nextStore = combined.length
    ? RocketMoney.mergeSync(existing, combined, nowIso)
    : { ...existing, lastSyncedAt: nowIso };
  if (combinedTxs.length) {
    nextStore = {
      ...nextStore,
      transactions: RocketMoney.mergeTransactions(nextStore.transactions, combinedTxs, 1000),
    };
  }
  rmWriteStore(nextStore);
  rmSession().cookies.flushStore().catch(() => {});
  const broadcastData = await rmBroadcast();
  const diag = RocketMoney.inspectRecurringDiagnostics(allPayloads);
  log('info', 'rocketmoney synced', {
    incoming: combined.length,
    jsonCount: jsonSubs.length,
    domCount: domSubs.length,
    txCount: combinedTxs.length,
    txJsonCount: jsonTxs.length,
    totalSubs: nextStore.subscriptions.length,
    totalTxs: (nextStore.transactions || []).length,
    accountMapSize: diag.accountMapSize,
    cardCounts: diag.cardCounts,
    skippedCount: diag.skippedCount,
    matchedSchemas: diag.matchedSchemas,
    nestedKeyShapes: diag.nestedKeyShapes,
    skipped: diag.skipped,
  });

  if (closeAfter && rmWin && !rmWin.isDestroyed()) {
    const closing = rmWin;
    setTimeout(() => { if (!closing.isDestroyed()) closing.close(); }, rmSilentMode ? 100 : 750);
  }
  return { ok: true, count: combined.length, txCount: combinedTxs.length, data: broadcastData };
}

async function rmOpenWindow({ silent = false, page = 'recurring' } = {}) {
  rmSilentMode = !!silent;
  if (rmAutoSyncTimer) { clearTimeout(rmAutoSyncTimer); rmAutoSyncTimer = null; }
  const targetUrl = page === 'transactions' ? RM_TRANSACTIONS_URL : RM_RECURRING_URL;

  if (rmWin && !rmWin.isDestroyed()) {
    if (!silent) {
      if (rmWin.isMinimized()) rmWin.restore();
      rmWin.show();
      rmWin.focus();
    }
    try {
      const cur = rmWin.webContents.getURL() || '';
      if (page === 'transactions' && !/\/transactions/i.test(cur)) rmWin.loadURL(targetUrl).catch(() => {});
      else if (page === 'recurring' && !/\/recurring/i.test(cur)) rmWin.loadURL(targetUrl).catch(() => {});
    } catch {}
    return rmWin;
  }

  rmCapturedPayloads = [];
  rmPendingReqs = new Map();

  rmWin = new BrowserWindow({
    width: 1180,
    height: 820,
    show: !silent,
    title: 'Sync Rocket Money — Ozy',
    backgroundColor: '#111318',
    autoHideMenuBar: true,
    webPreferences: {
      partition: RM_PARTITION,
      preload: path.join(__dirname, 'lib', 'rm-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  rmAttachNetworkCapture(rmWin);

  // Allow OAuth/SSO/2FA verification popups inside the same isolated session (without preload/debugger)
  rmWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url || '')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 560,
          height: 700,
          autoHideMenuBar: true,
          webPreferences: {
            partition: RM_PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    return { action: 'deny' };
  });

  rmWin.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (isMainFrame && code !== -3) {
      log('warn', 'rocketmoney load failed', { code, desc, url: String(url || '').split('?')[0] });
    }
  });

  let revealTimer = null;
  if (silent) {
    // If silent refresh redirects to login or hasn't detected items in 9s, show the window so the user can sign in
    rmWin.webContents.on('did-navigate', (_e, url) => {
      if (rmSilentMode && /login|signin|sign-in|auth|verify|mfa/i.test(url || '')) {
        rmSilentMode = false;
        if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
        if (rmWin && !rmWin.isDestroyed()) { rmWin.show(); rmWin.focus(); }
      }
    });
    revealTimer = setTimeout(() => {
      revealTimer = null;
      if (rmSilentMode && rmWin && !rmWin.isDestroyed()) {
        rmSilentMode = false;
        rmWin.show();
        rmWin.focus();
      }
    }, 9000);
  }

  rmWin.on('closed', () => {
    if (revealTimer) { clearTimeout(revealTimer); revealTimer = null; }
    if (rmAutoSyncTimer) { clearTimeout(rmAutoSyncTimer); rmAutoSyncTimer = null; }
    rmWin = null;
    rmSilentMode = false;
  });

  rmWin.loadURL(targetUrl).catch(() => {});
  return rmWin;
}

ipcMain.handle('rm-get-data', async () => {
  const store = rmReadStore();
  const connected = await rmHasSessionCookies();
  // Backfill any missing icons (e.g. older S3 logos served as application/octet-stream) in the background
  const missingIcons = store.subscriptions.filter((s) => s.iconUrl && !s.iconDataUrl);
  if (missingIcons.length) {
    Promise.all(missingIcons.map(async (s) => {
      const dataUrl = await rmFetchIconDataUrl(s.iconUrl);
      if (dataUrl) s.iconDataUrl = dataUrl;
    })).then(() => {
      if (missingIcons.some((s) => s.iconDataUrl)) {
        rmWriteStore(store);
        rmBroadcast().catch(() => {});
      }
    }).catch(() => {});
  }
  return { ...store, connected };
});

ipcMain.handle('rm-open-sync', async (_e, opts) => {
  const page = opts && opts.page === 'transactions' ? 'transactions' : 'recurring';
  await rmOpenWindow({ silent: false, page });
  return { ok: true };
});

ipcMain.handle('rm-quick-refresh', async () => {
  const connected = await rmHasSessionCookies();
  await rmOpenWindow({ silent: connected, page: 'recurring' });
  return { ok: true, silent: connected };
});

ipcMain.handle('rm-window-commit', async () => rmCommitFromWindow({ closeAfter: true }));

ipcMain.handle('rm-save-subscriptions', async (_e, subs) => {
  const cur = rmReadStore();
  const list = Array.isArray(subs) ? subs.map((s) => ({ ...s })) : [];
  // Auto-download any missing logos (e.g. when promoting a Rocket Money charge to a calendar subscription)
  await Promise.all(list.map(async (s) => {
    if (s && s.iconUrl && !s.iconDataUrl) {
      const dataUrl = await rmFetchIconDataUrl(s.iconUrl);
      if (dataUrl) s.iconDataUrl = dataUrl;
    }
  }));
  const next = rmWriteStore({ ...cur, subscriptions: list });
  const data = await rmBroadcast();
  return { ok: true, data: data || next };
});

ipcMain.handle('rm-import-csv', async () => {
  let defaultPath;
  try { defaultPath = app.getPath('downloads'); } catch {}
  const r = await dialog.showOpenDialog(win || undefined, {
    title: 'Import Rocket Money Transactions CSV',
    defaultPath,
    properties: ['openFile'],
    filters: [
      { name: 'CSV files', extensions: ['csv'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
  try {
    const stat = fs.statSync(r.filePaths[0]);
    if (stat.size > 15 * 1024 * 1024) {
      return { ok: false, error: 'CSV file is too large (max 15 MB).' };
    }
    const text = fs.readFileSync(r.filePaths[0], 'utf8');
    const parsed = RocketMoney.parseRocketMoneyCsv(text, { fileName: path.basename(r.filePaths[0]) });
    if (!parsed.transactions.length) {
      return { ok: false, error: 'No transactions found in that CSV. Export your Transactions CSV from Rocket Money and try again.' };
    }
    const cur = rmReadStore();
    const mergedTxs = RocketMoney.mergeTransactions(cur.transactions, parsed.transactions, 1000);
    const enrichedSubs = RocketMoney.enrichSubsFromTransactions(cur.subscriptions, mergedTxs);
    const next = rmWriteStore({
      ...cur,
      subscriptions: enrichedSubs,
      transactions: mergedTxs,
      lastSyncedAt: new Date().toISOString(),
    });
    const data = await rmBroadcast();
    log('info', 'rocketmoney csv imported', {
      rows: parsed.rowCount,
      imported: parsed.transactions.length,
      totalTxs: mergedTxs.length,
    });
    return { ok: true, importedCount: parsed.transactions.length, totalTxs: mergedTxs.length, data: data || next };
  } catch (e) {
    log('warn', 'rocketmoney csv import failed', { err: String(e && e.message || e) });
    return { ok: false, error: 'Could not read that CSV file.' };
  }
});

ipcMain.handle('rm-disconnect', async (_e, opts) => {
  try { await rmSession().clearStorageData(); } catch {}
  if (rmWin && !rmWin.isDestroyed()) rmWin.close();
  if (opts && opts.clearSynced) {
    const cur = rmReadStore();
    const manualOnly = cur.subscriptions.filter((s) => s.source !== 'rocketmoney');
    rmWriteStore({ version: 1, lastSyncedAt: null, subscriptions: manualOnly });
  }
  const data = await rmBroadcast();
  return { ok: true, data };
});

ipcMain.handle('rm-pick-icon', async () => {
  const r = await dialog.showOpenDialog(win || undefined, {
    title: 'Choose subscription icon',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'ico'] }],
  });
  if (r.canceled || !r.filePaths[0]) return { ok: false };
  try {
    const p = r.filePaths[0];
    const buf = fs.readFileSync(p);
    if (!buf.length || buf.length > 150 * 1024) return { ok: false, error: 'Please pick an icon under 150 KB.' };
    const ext = path.extname(p).toLowerCase().slice(1);
    const mime = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : ext === 'ico' ? 'image/x-icon' : 'image/png';
    return { ok: true, iconDataUrl: `data:${mime};base64,${buf.toString('base64')}` };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
});

ipcMain.handle('rm-fetch-icon', async (_e, rawUrl) => {
  const url = LinkTable.cleanUrl(rawUrl);
  if (!url) return { ok: false };
  // Direct image URL first (with magic-byte sniffing for S3 octet-stream logos)
  const rmDirect = await rmFetchIconDataUrl(url);
  if (rmDirect) return { ok: true, iconDataUrl: rmDirect };
  const direct = await linkIcon(url);
  if (direct) return { ok: true, iconDataUrl: direct };
  // Otherwise try website favicon
  try {
    const origin = new URL(url).origin;
    const fav = await linkIcon(`${origin}/favicon.ico`);
    if (fav) return { ok: true, iconDataUrl: fav };
  } catch {}
  return { ok: false };
});

// ---- Phone-to-Ozy Instagram Reels Inbox & Catalogue (ntfy.sh + bundled yt-dlp) ----
const https = require('https');
const Reels = require('./lib/reels');
const reelsStorePath = () => path.join(app.getPath('userData'), 'reels-catalogue.json');
const reelsDirPath = () => path.join(app.getPath('userData'), 'reels');

let reelsStreamReq = null;
let reelsReconnectTimer = null;
let reelsReconnectMs = 4000;
let reelsStreamConnected = false;
let reelsDownloading = false;

function reelsReadStore() {
  try {
    const raw = JSON.parse(fs.readFileSync(reelsStorePath(), 'utf8'));
    const norm = Reels.normalizeStore(raw);
    // Reset any stuck "downloading" state left over from a previous run
    let changed = false;
    for (const r of norm.reels) {
      if (r.status === 'downloading') { r.status = 'queued'; changed = true; }
    }
    if (changed) reelsWriteStore(norm);
    return norm;
  } catch {
    const fresh = Reels.normalizeStore({}, Reels.makeTopic(crypto.randomBytes(12).toString('hex')));
    reelsWriteStore(fresh);
    return fresh;
  }
}

function reelsWriteStore(store) {
  const clean = Reels.normalizeStore(store);
  try {
    fs.mkdirSync(path.dirname(reelsStorePath()), { recursive: true });
    fs.writeFileSync(reelsStorePath(), JSON.stringify(clean, null, 2));
  } catch (e) {
    log('warn', 'reels store write failed', { err: String(e && e.message || e) });
  }
  return clean;
}

function reelsPayload(store = null) {
  const s = store || reelsReadStore();
  return {
    ...s,
    endpointUrl: Reels.endpointUrl(s.topic, s.relayUrl),
    connected: reelsStreamConnected,
  };
}

function reelsBroadcast(store = null) {
  const payload = reelsPayload(store);
  for (const w of ozyWindows()) {
    try { w.webContents.send('reels-update', payload); } catch {}
  }
  return payload;
}

function reelsQueueUrls(urls, lastMsgId = '') {
  let store = reelsReadStore();
  let addedCount = 0;
  let shouldPump = false;
  for (const url of urls) {
    const id = Reels.reelIdFromUrl(url);
    const existing = store.reels.find((x) => x.id === id || x.url === url);
    if (existing && (existing.status === 'ready' || existing.status === 'downloading')) continue;
    const res = Reels.upsertReel(store, { url, status: 'queued', error: '', addedAt: new Date().toISOString() });
    store = res.store;
    if (res.added) addedCount++;
    shouldPump = true;
  }
  if (lastMsgId) store = { ...store, lastMessageId: lastMsgId };
  if (shouldPump || lastMsgId) {
    reelsWriteStore(store);
    reelsBroadcast(store);
  }
  if (shouldPump) reelsPumpDownloads();
  return { store, addedCount };
}

async function reelsHandleNtfyLine(line) {
  const msg = Reels.parseNtfyLine(line);
  if (!msg) return 0;
  let urls = msg.urls || [];
  // Apple Shortcuts with Request Body = File uploads the Instagram page HTML as an attachment;
  // fetch the attachment and extract the canonical Reel URL automatically.
  if (!urls.length && msg.attachmentUrl) {
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 10000);
      try {
        const res = await fetch(msg.attachmentUrl, { signal: ctl.signal });
        if (res.ok) {
          const text = await res.text();
          const fromHtml = Reels.extractReelUrlFromHtml(text);
          if (fromHtml) urls = [fromHtml];
          else urls = Reels.extractReelUrls(text).slice(0, 1);
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      log('warn', 'reels attachment fetch failed', { err: String(e && e.message || e) });
    }
  }
  if (urls.length) {
    const { addedCount } = reelsQueueUrls(urls, msg.msgId);
    if (addedCount > 0) log('info', 'reels received from phone', { added: addedCount });
    return addedCount;
  }
  if (msg.attachmentUrl) {
    log('warn', 'reels attachment had no extractable Instagram URL', { msgId: msg.msgId || '', url: msg.attachmentUrl });
  }
  if (msg.msgId) {
    const store = reelsReadStore();
    if (store.lastMessageId !== msg.msgId) reelsWriteStore({ ...store, lastMessageId: msg.msgId });
  }
  return 0;
}

async function reelsPollInbox({ rescanIfEmpty = false } = {}) {
  const store = reelsReadStore();
  const base = Reels.endpointUrl(store.topic, store.relayUrl);
  if (!base) return { ok: false, addedCount: 0 };
  const useAll = !store.lastMessageId || (rescanIfEmpty && !store.reels.length);
  const since = useAll ? 'all' : encodeURIComponent(store.lastMessageId);
  const url = `${base}/json?poll=1&since=${since}`;
  let addedTotal = 0;
  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 12000);
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/x-ndjson,application/json' } });
      if (!res.ok) return { ok: false, addedCount: 0 };
      const text = await res.text();
      for (const line of text.split(/\r?\n/)) {
        addedTotal += await reelsHandleNtfyLine(line);
      }
    } finally {
      clearTimeout(timer);
    }
    return { ok: true, addedCount: addedTotal };
  } catch (e) {
    log('warn', 'reels poll failed', { err: String(e && e.message || e) });
    return { ok: false, addedCount: addedTotal };
  }
}

function reelsStopStream() {
  if (reelsReconnectTimer) { clearTimeout(reelsReconnectTimer); reelsReconnectTimer = null; }
  if (reelsStreamReq) {
    try { reelsStreamReq.destroy(); } catch {}
    reelsStreamReq = null;
  }
  reelsStreamConnected = false;
}

function reelsStartStream() {
  reelsStopStream();
  if (quitting) return;
  const store = reelsReadStore();
  const base = Reels.endpointUrl(store.topic, store.relayUrl);
  if (!base) return;
  const since = store.lastMessageId ? `?since=${encodeURIComponent(store.lastMessageId)}` : '';
  const streamUrl = `${base}/json${since}`;
  try {
    let buf = '';
    const req = https.get(streamUrl, { headers: { Accept: 'application/x-ndjson' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        scheduleReelsReconnect();
        return;
      }
      reelsStreamConnected = true;
      reelsReconnectMs = 4000;
      reelsBroadcast();
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        buf += chunk;
        let nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          reelsHandleNtfyLine(line).catch(() => {});
        }
      });
      res.on('end', () => {
        reelsStreamConnected = false;
        reelsBroadcast();
        scheduleReelsReconnect();
      });
      res.on('error', () => {
        reelsStreamConnected = false;
        scheduleReelsReconnect();
      });
    });
    req.on('error', () => {
      reelsStreamConnected = false;
      scheduleReelsReconnect();
    });
    reelsStreamReq = req;
  } catch {
    scheduleReelsReconnect();
  }
}

function scheduleReelsReconnect() {
  if (quitting || reelsReconnectTimer) return;
  const wait = reelsReconnectMs;
  reelsReconnectMs = Math.min(60000, Math.round(reelsReconnectMs * 1.6));
  reelsReconnectTimer = setTimeout(() => {
    reelsReconnectTimer = null;
    reelsStartStream();
  }, wait);
}

function pickBestThumbUrl(entry) {
  if (!entry || typeof entry !== 'object') return '';
  if (Array.isArray(entry.thumbnails) && entry.thumbnails.length) {
    const sorted = entry.thumbnails
      .filter((t) => t && typeof t.url === 'string' && /^https?:\/\//i.test(t.url))
      .slice()
      .sort((a, b) => ((Number(b.width) || 0) * (Number(b.height) || 0)) - ((Number(a.width) || 0) * (Number(a.height) || 0)));
    if (sorted.length) return sorted[0].url;
  }
  return typeof entry.thumbnail === 'string' && /^https?:\/\//i.test(entry.thumbnail) ? entry.thumbnail : '';
}

function reelsDownloadPhotosFallback(reel, safeId, dir) {
  return new Promise((resolve) => {
    const ytdlp = binPath('yt-dlp');
    const args = ['--no-warnings', '--ignore-no-formats-error', '--dump-single-json', reel.url];
    let out = '', errTail = '';
    const child = spawn(ytdlp, args, { windowsHide: true });
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { errTail = (errTail + d.toString()).slice(-1200); });
    child.on('error', (err) => resolve({ ok: false, error: String(err && err.message || err) }));
    child.on('close', async () => {
      try {
        const jsonStart = out.indexOf('{');
        if (jsonStart < 0) return resolve({ ok: false, error: 'Could not read Instagram post photos.' });
        const info = JSON.parse(out.slice(jsonStart));
        const entries = Array.isArray(info.entries) && info.entries.length ? info.entries : [info];
        const urls = [];
        const seen = new Set();
        for (const ent of entries) {
          const u = pickBestThumbUrl(ent);
          if (u && !seen.has(u)) { seen.add(u); urls.push(u); }
        }
        if (!urls.length) return resolve({ ok: false, error: 'No photos or videos found in this Instagram post.' });

        const saved = [];
        let thumbDataUrl = reel.thumbDataUrl || '';
        for (let i = 0; i < urls.length; i++) {
          const ctl = new AbortController();
          const timer = setTimeout(() => ctl.abort(), 15000);
          try {
            const res = await fetch(urls[i], { signal: ctl.signal });
            if (!res.ok) continue;
            const buf = Buffer.from(await res.arrayBuffer());
            if (!buf.length) continue;
            const img = nativeImage.createFromBuffer(buf);
            const fname = urls.length === 1 ? `${safeId}.jpg` : `${safeId}_${i + 1}.jpg`;
            const dest = path.join(dir, fname);
            if (!img.isEmpty()) {
              fs.writeFileSync(dest, img.toJPEG(92));
              if (!thumbDataUrl) {
                const sz = img.getSize();
                const resized = sz.width > 160 ? img.resize({ width: 160, quality: 'good' }) : img;
                const jpg = resized.toJPEG(78);
                if (jpg && jpg.length <= 140 * 1024) thumbDataUrl = `data:image/jpeg;base64,${jpg.toString('base64')}`;
              }
            } else {
              fs.writeFileSync(dest, buf);
            }
            saved.push(dest);
          } catch {} finally {
            clearTimeout(timer);
          }
        }
        if (!saved.length) return resolve({ ok: false, error: 'Could not download photos from this Instagram post.' });
        const rawTitle = String(info.title || info.description || '').replace(/\s+/g, ' ').trim();
        const title = rawTitle ? rawTitle.slice(0, 180) : (saved.length > 1 ? `Instagram Carousel (${saved.length} photos)` : 'Instagram Photo');
        const rawUser = String(info.channel || info.uploader || info.uploader_id || '').trim();
        const creator = rawUser ? (rawUser.startsWith('@') ? rawUser : `@${rawUser}`) : (reel.creator || '');
        resolve({ ok: true, mediaType: 'image', filePath: saved[0], filePaths: saved, title, creator, duration: 0, thumbDataUrl });
      } catch (e) {
        logTool('yt-dlp reel photo fallback', args, e, errTail);
        resolve({ ok: false, error: 'Could not download this Instagram post — click Retry to try again.' });
      }
    });
  });
}

function reelsDownloadOne(reel) {
  return new Promise((resolve) => {
    const ytdlp = binPath('yt-dlp');
    if (!fs.existsSync(ytdlp)) {
      return resolve({ ok: false, error: 'yt-dlp not found' });
    }
    const dir = reelsDirPath();
    try { fs.mkdirSync(dir, { recursive: true }); } catch {}
    const safeId = String(reel.id || 'reel').replace(/[^A-Za-z0-9_-]/g, '_');
    const outTpl = path.join(dir, `${safeId}.%(ext)s`);
    const binDir = path.dirname(binPath('ffmpeg'));
    const args = [
      '--no-playlist',
      '--no-warnings',
      '--newline',
      '--ffmpeg-location', binDir,
      '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/b',
      '--merge-output-format', 'mp4',
      '--write-info-json',
      '--write-thumbnail',
      '--convert-thumbnails', 'jpg',
      '-o', outTpl,
      reel.url,
    ];
    let tail = '';
    const child = spawn(ytdlp, args, { windowsHide: true });
    const onText = (d) => { tail = (tail + d.toString()).slice(-1500); };
    child.stdout.on('data', onText);
    child.stderr.on('data', onText);
    child.on('error', (err) => resolve({ ok: false, error: String(err && err.message || err) }));
    child.on('close', (code) => {
      if (code !== 0) {
        // Photo-only Instagram posts and photo carousels have no video formats; download their photos instead!
        if (/No video formats found|There is no video in this post/i.test(tail)) {
          reelsDownloadPhotosFallback(reel, safeId, dir).then(resolve);
          return;
        }
        logTool('yt-dlp reel download', args, new Error('exit ' + code), tail);
        const msg = /login|cookies|private|rate-limit/i.test(tail)
          ? 'Instagram requires login or blocked this Reel (private account or rate limit).'
          : 'Could not download this Reel — click Retry to try again.';
        return resolve({ ok: false, error: msg });
      }
      const mp4Path = path.join(dir, `${safeId}.mp4`);
      let finalPath = fs.existsSync(mp4Path) ? mp4Path : '';
      if (!finalPath) {
        try {
          const hit = fs.readdirSync(dir).find((f) => f.startsWith(`${safeId}.`) && /\.(mp4|webm|mkv|mov)$/i.test(f));
          if (hit) finalPath = path.join(dir, hit);
        } catch {}
      }
      if (!finalPath) return resolve({ ok: false, error: 'Downloaded file not found.' });

      let title = reel.title || '';
      let creator = reel.creator || '';
      let duration = reel.duration || 0;
      const infoPath = path.join(dir, `${safeId}.info.json`);
      if (fs.existsSync(infoPath)) {
        try {
          const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
          const rawTitle = String(info.title || info.description || '').replace(/\s+/g, ' ').trim();
          if (rawTitle) title = rawTitle.slice(0, 180);
          const rawUser = String(info.uploader_id || info.uploader || info.channel || '').trim();
          if (rawUser) creator = rawUser.startsWith('@') ? rawUser : `@${rawUser}`;
          if (Number(info.duration) > 0) duration = Number(info.duration);
        } catch {}
        try { fs.unlinkSync(infoPath); } catch {}
      }

      let thumbDataUrl = reel.thumbDataUrl || '';
      const thumbPath = path.join(dir, `${safeId}.jpg`);
      if (fs.existsSync(thumbPath)) {
        try {
          const img = nativeImage.createFromPath(thumbPath);
          if (!img.isEmpty()) {
            const sz = img.getSize();
            const resized = sz.width > 160 ? img.resize({ width: 160, quality: 'good' }) : img;
            const jpg = resized.toJPEG(78);
            if (jpg && jpg.length <= 140 * 1024) {
              thumbDataUrl = `data:image/jpeg;base64,${jpg.toString('base64')}`;
            }
          }
        } catch {}
        try { fs.unlinkSync(thumbPath); } catch {}
      }
      resolve({ ok: true, filePath: finalPath, title, creator, duration, thumbDataUrl });
    });
  });
}

async function reelsPumpDownloads() {
  if (reelsDownloading || quitting) return;
  reelsDownloading = true;
  try {
    while (!quitting) {
      const store = reelsReadStore();
      const next = store.reels.find((r) => r.status === 'queued');
      if (!next) break;
      let cur = Reels.upsertReel(store, { ...next, status: 'downloading', error: '' }).store;
      reelsWriteStore(cur);
      reelsBroadcast(cur);

      const res = await reelsDownloadOne(next);
      const latest = reelsReadStore();
      if (res.ok) {
        cur = Reels.upsertReel(latest, {
          ...next,
          status: 'ready',
          error: '',
          mediaType: res.mediaType || 'video',
          filePath: res.filePath,
          filePaths: res.filePaths || [],
          title: res.title || next.title,
          creator: res.creator || next.creator,
          duration: res.duration || next.duration,
          thumbDataUrl: res.thumbDataUrl || next.thumbDataUrl,
        }).store;
        log('info', 'reel downloaded', { id: next.id, creator: res.creator || '' });
      } else {
        cur = Reels.upsertReel(latest, { ...next, status: 'error', error: res.error || 'Download failed' }).store;
      }
      reelsWriteStore(cur);
      reelsBroadcast(cur);
    }
  } finally {
    reelsDownloading = false;
  }
}

app.whenReady().then(() => {
  setTimeout(() => {
    reelsPollInbox({ rescanIfEmpty: true }).finally(() => {
      reelsStartStream();
      reelsPumpDownloads();
    });
  }, 2500);
});
app.on('will-quit', reelsStopStream);

ipcMain.handle('reels-get-data', () => reelsPayload());
ipcMain.handle('reels-add-url', (_e, rawText) => {
  const urls = Reels.extractReelUrls(rawText);
  if (!urls.length) return { ok: false, error: 'Paste an Instagram Reel or Post URL (instagram.com/reel/...).' };
  const { store, addedCount } = reelsQueueUrls(urls);
  return { ok: true, addedCount, data: reelsPayload(store) };
});
ipcMain.handle('reels-poll', async () => {
  const r = await reelsPollInbox({ rescanIfEmpty: true });
  reelsPumpDownloads();
  return { ok: r.ok, addedCount: r.addedCount, data: reelsPayload() };
});
ipcMain.handle('reels-retry', (_e, id) => {
  const store = reelsReadStore();
  const target = store.reels.find((r) => r.id === id);
  if (!target) return { ok: false };
  const next = Reels.upsertReel(store, { ...target, status: 'queued', error: '' }).store;
  reelsWriteStore(next);
  const data = reelsBroadcast(next);
  reelsPumpDownloads();
  return { ok: true, data };
});
ipcMain.handle('reels-remove', (_e, id) => {
  const store = reelsReadStore();
  const { store: next, removed } = Reels.removeReel(store, id);
  if (removed) {
    const toDel = new Set([...(Array.isArray(removed.filePaths) ? removed.filePaths : []), ...(removed.filePath ? [removed.filePath] : [])]);
    for (const fp of toDel) {
      try { if (fp && fs.existsSync(fp)) fs.unlinkSync(fp); } catch {}
    }
  }
  reelsWriteStore(next);
  const data = reelsBroadcast(next);
  return { ok: true, data };
});
ipcMain.handle('reels-reset-topic', () => {
  const store = reelsReadStore();
  const next = reelsWriteStore({
    ...store,
    topic: Reels.makeTopic(crypto.randomBytes(12).toString('hex')),
    lastMessageId: '',
  });
  reelsStartStream();
  return { ok: true, data: reelsBroadcast(next) };
});
ipcMain.handle('reels-open-folder', async () => {
  const dir = reelsDirPath();
  try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const err = await require('electron').shell.openPath(dir);
  return { ok: !err, error: err || '' };
});

// ---- Live Google Docs tiles (isolated persistent session) ----
const GoogleDocs = require('./lib/gdocs');
const GDOCS_PARTITION = 'persist:gdocs';
let gdocsAuthWin = null;
let gdocsSessionReady = false;

function gdocsSession() {
  const ses = session.fromPartition(GDOCS_PARTITION);
  gdocsSessionReady = true;
  return ses;
}

function attachGoogleDocsWebviewGuard(parentWebContents) {
  if (!parentWebContents) return;
  parentWebContents.on('will-attach-webview', (event, webPreferences, params) => {
    // Only allow our dedicated Google Docs partition & https Google URLs
    delete webPreferences.preload;
    delete webPreferences.preloadURL;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.webSecurity = true;
    webPreferences.partition = GDOCS_PARTITION;
    if (params.partition !== GDOCS_PARTITION || !GoogleDocs.isAllowedNavUrl(params.src || '')) {
      event.preventDefault();
      return;
    }
    gdocsSession();
  });
}

app.on('web-contents-created', (_event, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => {
    if (GoogleDocs.isAllowedNavUrl(url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 540,
          height: 680,
          autoHideMenuBar: true,
          webPreferences: {
            partition: GDOCS_PARTITION,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    if (/^https?:\/\//i.test(url)) require('electron').shell.openExternal(url);
    return { action: 'deny' };
  });
});

app.on('before-quit', () => {
  if (gdocsSessionReady) {
    try { gdocsSession().cookies.flushStore().catch(() => {}); } catch {}
  }
});

ipcMain.handle('gdocs-sign-in', () => {
  gdocsSession();
  if (gdocsAuthWin && !gdocsAuthWin.isDestroyed()) {
    gdocsAuthWin.focus();
    return { ok: true };
  }
  gdocsAuthWin = new BrowserWindow({
    width: 520,
    height: 680,
    title: 'Sign in to Google (for Ozy Google Docs)',
    autoHideMenuBar: true,
    webPreferences: {
      partition: GDOCS_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  gdocsAuthWin.loadURL('https://docs.google.com/document/u/0/');
  gdocsAuthWin.on('closed', () => {
    gdocsAuthWin = null;
    try { gdocsSession().cookies.flushStore().catch(() => {}); } catch {}
    if (win && !win.isDestroyed()) win.webContents.send('gdocs-auth-updated');
  });
  return { ok: true };
});

ipcMain.handle('gdocs-open-external', (_e, url) => {
  if (!GoogleDocs.isAllowedNavUrl(url)) return false;
  require('electron').shell.openExternal(url);
  return true;
});

