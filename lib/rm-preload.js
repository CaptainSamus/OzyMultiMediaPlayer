// Preload for the isolated Rocket Money sign-in / sync BrowserWindow.
// Mounts a small Shadow-DOM status pill so the user can sign in, visit Recurring or Transactions,
// and sync subscriptions + recent charges to Ozy.
const { ipcRenderer } = require('electron');

let hudState = { count: 0, txCount: 0, message: 'Open Recurring or Transactions, then click Sync to Ozy', busy: false };
let pillEl = null;
let msgEl = null;
let syncBtn = null;
let recBtn = null;
let txBtn = null;

function renderHud() {
  if (!msgEl || !syncBtn) return;
  msgEl.textContent = hudState.message;
  syncBtn.disabled = !!hudState.busy;
  const parts = [];
  if (hudState.count > 0) parts.push(`${hudState.count} sub${hudState.count === 1 ? '' : 's'}`);
  if (hudState.txCount > 0) parts.push(`${hudState.txCount} charge${hudState.txCount === 1 ? '' : 's'}`);
  syncBtn.textContent = hudState.busy
    ? 'Syncing…'
    : (parts.length ? `Sync ${parts.join(' + ')}` : 'Sync to Ozy');
  syncBtn.classList.toggle('ready', (hudState.count > 0 || hudState.txCount > 0) && !hudState.busy);
  if (recBtn) recBtn.hidden = /\/recurring/i.test(location.pathname || '');
  if (txBtn) txBtn.hidden = /\/transactions/i.test(location.pathname || '');
}

const isRmApp = () => /(^|\.)app\.rocketmoney\.com$/i.test(location.hostname || '');

function ensureHud() {
  if (!isRmApp()) return;
  if (pillEl && document.documentElement && document.documentElement.contains(pillEl)) return;
  if (!document.body) return;
  const host = document.createElement('div');
  host.id = 'ozy-rm-hud-host';
  host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483647;font-family:"Segoe UI",system-ui,sans-serif;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `
    <style>
      .pill {
        display: flex; align-items: center; gap: 8px;
        background: rgba(20, 22, 28, 0.94); color: #eef0f4;
        border: 1px solid rgba(255,255,255,0.16); border-radius: 12px;
        padding: 10px 14px; box-shadow: 0 10px 30px rgba(0,0,0,0.45);
        backdrop-filter: blur(10px); font-size: 13px; max-width: 560px;
      }
      .dot { width: 8px; height: 8px; border-radius: 50%; background: #4f8cff; flex: none; }
      .msg { line-height: 1.3; flex: 1 1 auto; }
      button {
        border: 1px solid rgba(255,255,255,0.18); border-radius: 8px;
        padding: 6px 10px; font: inherit; font-weight: 600; cursor: pointer;
        background: rgba(255,255,255,0.1); color: #fff; white-space: nowrap;
      }
      button:hover:not(:disabled) { background: rgba(255,255,255,0.2); }
      button:disabled { opacity: 0.55; cursor: default; }
      button.primary { background: #3b82f6; border-color: #60a5fa; }
      button.primary:hover:not(:disabled) { background: #2563eb; }
      button.primary.ready { background: #16a34a; border-color: #4ade80; }
      button.primary.ready:hover:not(:disabled) { background: #15803d; }
    </style>
    <div class="pill">
      <span class="dot"></span>
      <span class="msg"></span>
      <button type="button" class="rec">Recurring</button>
      <button type="button" class="tx">Transactions</button>
      <button type="button" class="primary sync">Sync to Ozy</button>
    </div>
  `;
  msgEl = shadow.querySelector('.msg');
  syncBtn = shadow.querySelector('.sync');
  recBtn = shadow.querySelector('.rec');
  txBtn = shadow.querySelector('.tx');

  recBtn.addEventListener('click', () => {
    location.href = 'https://app.rocketmoney.com/recurring';
  });
  txBtn.addEventListener('click', () => {
    location.href = 'https://app.rocketmoney.com/transactions';
  });

  syncBtn.addEventListener('click', async () => {
    hudState = { ...hudState, busy: true, message: 'Reading Rocket Money data & icons…' };
    renderHud();
    try {
      const res = await ipcRenderer.invoke('rm-window-commit');
      if (res && res.ok) {
        const parts = [];
        if (res.count > 0) parts.push(`${res.count} subscription${res.count === 1 ? '' : 's'}`);
        if (res.txCount > 0) parts.push(`${res.txCount} charge${res.txCount === 1 ? '' : 's'}`);
        hudState = {
          ...hudState,
          busy: false,
          count: res.count || 0,
          txCount: res.txCount || 0,
          message: `Synced ${parts.join(' & ') || 'data'} to Ozy!`,
        };
      } else {
        hudState = { ...hudState, busy: false, message: (res && res.error) || 'Nothing detected yet — open Recurring or Transactions first.' };
      }
    } catch {
      hudState = { ...hudState, busy: false, message: 'Sync failed — try opening Recurring or Transactions and clicking again.' };
    }
    renderHud();
  });

  document.body.appendChild(host);
  pillEl = host;
  renderHud();
}

ipcRenderer.on('rm-hud-status', (_e, next) => {
  hudState = { ...hudState, ...(next || {}) };
  ensureHud();
  renderHud();
});

window.addEventListener('DOMContentLoaded', () => {
  if (!isRmApp()) return;
  ensureHud();
  setInterval(ensureHud, 1200);
});
