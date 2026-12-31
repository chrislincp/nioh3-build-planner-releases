import '@chrislincp/air-ui/styles.css';
import '../../src/styles.css';
import { createRoot } from 'react-dom/client';
import { mockIPC } from '@tauri-apps/api/mocks';
import { DesktopUpdates } from '../../src/components/DesktopUpdates';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') || 'light';
const scenario = params.get('case') || 'timeout';
const offer = { version: '1.2.3', token: 'confirmed', notes: '优化大库存搜索速度。\n修复切换方案时筛选条件丢失的问题。'.repeat(12) };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const events = window.events = [];
let pending;
let attempts = 0;

mockIPC(async (command, args) => {
  events.push(command);
  if (command === 'check_desktop_update') return attempts && scenario === 'changed' ? { ...offer, version: '1.2.4' } : offer;
  if (command === 'open_desktop_downloads') {
    if (scenario === 'browser') throw '无法打开浏览器，请手动访问 https://lincp94.com/';
    return;
  }
  if (command === 'cancel_desktop_update') {
    if (!pending || args.channelId !== pending.id) return false;
    pending.cancel();
    return true;
  }
  if (command !== 'install_desktop_update' || args.token !== offer.token) throw Error('unexpected IPC');
  const channel = args.onProgress;
  const send = event => channel.onmessage(event);
  const mode = attempts++ ? 'ok' : scenario;
  const cancelled = new Promise((_, reject) => {
    pending = { id: channel.id, cancel: () => reject({ kind: 'cancelled' }) };
  });
  const download = async () => {
    send({ phase: 'preparing' });
    await wait(150);
    if (mode === 'changed') throw { kind: 'changed' };
    send({ phase: 'connecting', seconds: 10 });
    await wait(mode === 'timeout' ? 10000 : 400);
    if (mode === 'timeout') throw { kind: 'timeout' };
    const total = mode === 'unknown' ? null : 8000000;
    send({ phase: 'downloading', downloaded: 3600000, total, seconds: 15 });
    if (mode === 'stall' || mode === 'recover') await wait(mode === 'stall' ? 15000 : 5400);
    if (mode === 'stall') throw { kind: 'stalled' };
    await wait(650);
    send({ phase: 'downloading', downloaded: 6200000, total, seconds: 15 });
    await wait(800);
    send({ phase: 'verifying' });
    await wait(500);
    if (mode === 'invalid') throw { kind: 'invalid' };
    send({ phase: 'installing' });
    await wait(800);
  };
  try {
    await Promise.race([download(), cancelled]);
  } finally {
    pending = null;
  }
});

const root = createRoot(document.getElementById('root'));
window.render = (blockedReason = '', busy = false) => root.render(
  <aside className="rail-footer" style={{ width: 210 }}>
    <DesktopUpdates busy={busy} blockedReason={blockedReason} />
  </aside>,
);
window.render(scenario === 'blocked' ? '请先写入或撤销暂存操作。' : '');
