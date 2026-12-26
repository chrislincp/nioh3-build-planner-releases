import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import { Download, RefreshCw } from 'lucide-react';
import { version } from '../../package.json';
import { isTauriRuntime } from '../api';
import { Dialog } from './Dialog';

type Offer = { version: string; notes: string; token: string };
type Progress =
  | { phase: 'preparing' | 'installing' }
  | { phase: 'downloading'; downloaded: number; total: number | null };

function UpdateProgress({ progress }: { progress: Progress }) {
  if (progress.phase !== 'downloading') {
    return <p role="status">{progress.phase === 'preparing' ? '正在复核更新信息…' : '即将关闭工坊，安装完成后自动重新启动。'}</p>;
  }
  const { downloaded, total } = progress;
  const percent = total && total > 0 ? Math.min(100, Math.floor(downloaded * 100 / total)) : undefined;
  return (
    <div role="status">
      <p>{percent === 100 ? '正在校验安装包…' : '正在下载 ' + (percent == null ? (downloaded / 1048576).toFixed(1) + ' MB' : percent + '%')}</p>
      <progress aria-label="下载进度" max={100} value={percent} />
    </div>
  );
}

export function DesktopUpdates({ busy, blockedReason }: { busy: boolean; blockedReason: string }) {
  const startupChecked = useRef(false);
  const inFlight = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [checking, setChecking] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [prompt, setPrompt] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [status, setStatus] = useState('');
  const [failed, setFailed] = useState(false);

  const check = useCallback(async (manual: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    setStatus('');
    setFailed(false);
    try {
      const next = await invoke<Offer | null>('check_desktop_update');
      setOffer(next);
      setPrompt(!!next);
      if (!next && manual) setStatus('已是最新版本');
    } catch (error) {
      if (manual) {
        setFailed(true);
        setStatus(typeof error === 'string' ? error : '检查更新失败，请稍后重试。');
      }
    } finally {
      inFlight.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!isTauriRuntime() || busy || startupChecked.current) return;
    startupChecked.current = true;
    void check(false);
  }, [busy, check]);

  // Wait for independently managed dialogs (item picker, scroll planner, etc.) to close.
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el || !offer || progress) return;
    if (!prompt || busy || blockedReason || checking) {
      if (el.open) el.close();
      return;
    }
    const show = () => {
      if (!el.open && !document.querySelector('dialog[open]')) el.showModal();
    };
    const observer = new MutationObserver(show);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    const frame = requestAnimationFrame(show);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [prompt, busy, blockedReason, offer, progress, checking]);

  async function install() {
    if (!offer || busy || blockedReason || inFlight.current || !dialog.current?.open) return;
    inFlight.current = true;
    setProgress({ phase: 'preparing' });
    const onProgress = new Channel<Progress>();
    onProgress.onmessage = setProgress;
    try {
      await invoke('install_desktop_update', { token: offer.token, onProgress });
      setStatus('更新已安装。');
    } catch (error) {
      setFailed(true);
      setStatus(typeof error === 'string' ? error : '更新失败，请重新检查。');
    } finally {
      inFlight.current = false;
      setPrompt(false);
      setOffer(null);
      setProgress(null);
    }
  }

  return (
    <>
      <div className="update-controls">
        <span className="rail-meta">v{version}</span>
        {isTauriRuntime() && (
          <button className="quiet sm" type="button" disabled={busy || checking || !!progress}
            onClick={() => void check(true)}>
            <RefreshCw size={12} />{checking ? '检查中…' : '检查更新'}
          </button>
        )}
      </div>
      {status && <span role="status" className={failed ? 'update-failure' : undefined}>{status}</span>}
      {offer && (
        <>
          <button type="button" className="sm" disabled={busy || !!blockedReason || checking || !!progress}
            onClick={() => setPrompt(true)}>
            <Download size={13} />查看更新 v{offer.version}
          </button>
          {blockedReason && <span role="status">{blockedReason}</span>}
          <Dialog ref={dialog} className="panel update-dialog" aria-labelledby="update-title"
            onDismiss={() => { if (!inFlight.current) setPrompt(false); }}>
            <h2 id="update-title">{progress ? '正在更新' : '发现新版本'} v{offer.version}</h2>
            <p>仁王 3 · 配装工坊　当前版本 v{version}</p>
            {progress ? <UpdateProgress progress={progress} /> : (
              <>
                <div className="update-notes" tabIndex={0}>{offer.notes.trim() || '本次发布未提供更新说明。'}</div>
                <p>安装时工坊将关闭，完成后自动重新启动。</p>
                <div className="update-actions">
                  <button type="button" autoFocus onClick={() => setPrompt(false)}>稍后</button>
                  <button type="button" className="primary" disabled={busy || !!blockedReason} onClick={() => void install()}>
                    <Download size={14} />立即更新
                  </button>
                </div>
              </>
            )}
          </Dialog>
        </>
      )}
    </>
  );
}
