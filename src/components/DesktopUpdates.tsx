import { Button, Dialog, Progress, Spinner } from '@chrislincp/air-ui';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Channel, invoke } from '@tauri-apps/api/core';
import {
  AlertCircle, ArrowUpCircle, ArrowUpRight, Check, CloudDownload, CloudOff,
  Download, PauseCircle, RefreshCw, WifiOff,
} from 'lucide-react';
import { version } from '../../package.json';
import { isTauriRuntime } from '../api';
import './desktopUpdates.css';

interface Offer {
  version: string;
  notes: string;
  token: string;
}

type Transfer =
  | { phase: 'preparing' | 'verifying' | 'installing' }
  | { phase: 'connecting'; seconds: number }
  | { phase: 'downloading'; downloaded: number; total: number | null; seconds: number };

type Phase = Transfer | { phase: 'starting' | 'cancelling' | 'opening' };
interface Failure {
  kind: keyof typeof failures;
  message?: string;
}

const failures = {
  timeout: ['无法连接 GitHub', '10 秒内未能连接，已停止下载。'],
  stalled: ['下载已中断', '连续 15 秒没有收到新数据，已停止下载。'],
  network: ['下载失败', '无法从 GitHub 下载安装包，请检查网络后重试。'],
  invalid: ['安装包校验失败', '安装包不完整或签名与版本不符，已停止安装。'],
  changed: ['更新信息已变化', '请重新检查更新，确认版本和更新说明。'],
  browser: ['无法打开浏览器', '请手动访问 https://lincp94.com/'],
  other: ['更新未完成', '请稍后重试。'],
};

interface Attempt {
  id: number;
  cancel?: 'close' | 'website';
}

interface UpdateDialogProps {
  offer: Offer;
  progress: Phase | null;
  failure: Failure | null;
  onDismiss: () => void;
  onInstall: () => void;
  onWebsite: () => void;
  onCancel: (action: 'close' | 'website') => void;
}

const megabytes = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MB';

// Only the backend terminates a request. This clock describes the last byte seen.
const useIdleSeconds = (progress: Phase | null) => {
  const [elapsed, setElapsed] = useState(0);
  useLayoutEffect(() => {
    setElapsed(0);
    if (progress?.phase !== 'connecting' && progress?.phase !== 'downloading') return;
    const start = performance.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((performance.now() - start) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [progress]);

  return elapsed;
};

const TransferView = ({ progress, onCancel, elapsed, stalled }: {
  progress: Phase;
  onCancel: UpdateDialogProps['onCancel'];
  elapsed: number;
  stalled: boolean;
}) => {
  if (progress.phase === 'installing') return <p>工坊将关闭，安装完成后自动重启。</p>;
  if (progress.phase === 'verifying') return <p>下载完成，正在确认安装包签名与版本。</p>;
  if (progress.phase === 'starting' || progress.phase === 'cancelling' || progress.phase === 'opening') return null;

  const transfer = progress.phase === 'downloading' ? progress : null;
  const percent = transfer?.total ? Math.min(100, Math.floor(100 * transfer.downloaded / transfer.total)) : null;
  const left = 'seconds' in progress ? Math.max(1, progress.seconds - elapsed) : 0;
  return (
    <>
      {progress.phase === 'connecting' && (
        <div className="update-numbers"><span>等待下载响应…</span><b>{left} 秒后超时</b></div>
      )}
      {transfer && (
        <div className="update-meter" data-stalled={stalled}>
          <div className="update-numbers">
            <span>{megabytes(transfer.downloaded)}{transfer.total ? ' / ' + megabytes(transfer.total) : ''}</span>
            {percent !== null && <b>{percent}%</b>}
          </div>
          <Progress aria-label="下载进度" max={100} value={percent ?? undefined} />
          <p role="status">{stalled
            ? '若下载未恢复，' + left + ' 秒后停止下载。'
            : '下载完成后将自动校验并安装。'}</p>
        </div>
      )}
      <div className="update-actions">
        {stalled && (
          <Button variant="ghost" rightIcon={<ArrowUpRight size={15} />} onClick={() => onCancel('website')}>
            停止并前往官网
          </Button>
        )}
        <Button onClick={() => onCancel('close')}>取消下载</Button>
      </div>
    </>
  );
};

const titles = {
  opening: '正在打开工坊官网',
  starting: '正在复核更新信息',
  preparing: '正在复核更新信息',
  connecting: '正在连接 GitHub',
  downloading: '正在下载安装包',
  cancelling: '正在取消下载',
  verifying: '正在校验安装包',
  installing: '即将安装更新',
};

const UpdateDialog = ({ offer, progress, failure, onDismiss, onInstall, onWebsite, onCancel }: UpdateDialogProps) => {
  const elapsed = useIdleSeconds(progress);
  const stalled = progress?.phase === 'downloading' && elapsed >= 3;
  const changed = failure?.kind === 'changed';
  const browser = failure?.kind === 'browser';
  const title = stalled ? '正在等待网络恢复'
    : progress ? titles[progress.phase]
    : failure ? failures[failure.kind][0] : '发现新版本';
  const Icon = stalled ? PauseCircle
    : progress?.phase === 'downloading' ? CloudDownload
    : progress?.phase === 'installing' ? Check
    : progress ? null
    : failure?.kind === 'timeout' ? WifiOff
    : failure?.kind === 'stalled' ? CloudOff
    : failure ? AlertCircle : ArrowUpCircle;
  const website = (
    <Button variant={failure ? 'primary' : 'ghost'} rightIcon={<ArrowUpRight size={15} />} onClick={onWebsite}>
      {browser ? '重试打开官网' : '前往官网下载'}
    </Button>
  );
  return (
    <Dialog
      open hideCloseButton dismissible={!progress} initialFocus="[data-later]" ariaLabel="客户端更新"
      className={'panel update-dialog' + (failure || stalled ? ' update-warning' : '')} onClose={onDismiss}
    >
      <div className="update-heading">
        <div className="update-symbol" aria-hidden="true">
          {Icon ? <Icon size={24} strokeWidth={1.85} /> : <Spinner size={22} />}
        </div>
        <div>
          <h2 aria-live="polite">{title}</h2>
          <div className="update-version">仁王3 · 配装工坊　v{version}{!changed && ' → v' + offer.version}</div>
        </div>
      </div>
      {progress ? <TransferView progress={progress} onCancel={onCancel} elapsed={elapsed} stalled={stalled} /> : failure ? (
        <>
          <p className="update-reason">
            {failure.message || failures[failure.kind][1]}
            {!changed && !browser && <><br />建议前往工坊官网，选择<strong>夸克网盘</strong>下载安装包。</>}
          </p>
          <div className="update-actions">
            <Button variant="ghost" onClick={onDismiss}>关闭</Button>
            {!browser && (
              <Button variant={changed ? 'primary' : 'secondary'} leftIcon={<RefreshCw size={14} />} onClick={onInstall}>
                {changed ? '重新检查' : '重试'}
              </Button>
            )}
            {!changed && website}
          </div>
        </>
      ) : (
        <>
          <div className="update-notes" tabIndex={0}><strong>本次更新</strong>{offer.notes.trim() || '本次发布未提供更新说明。'}</div>
          <p>将从 GitHub 下载安装包，安装完成后自动重启工坊。</p>
          <div className="update-actions">
            {website}
            <Button data-later onClick={onDismiss}>稍后</Button>
            <Button variant="primary" onClick={onInstall} leftIcon={<Download size={15} />}>立即更新</Button>
          </div>
        </>
      )}
    </Dialog>
  );
};

export function DesktopUpdates({ busy, blockedReason }: { busy: boolean; blockedReason: string }) {
  const startupChecked = useRef(false);
  const inFlight = useRef(false);
  const attempt = useRef<Attempt | null>(null);
  const [visible, setVisible] = useState(false);
  const [checking, setChecking] = useState(false);
  const [offer, setOffer] = useState<Offer | null>(null);
  const [prompt, setPrompt] = useState(false);
  const [progress, setProgress] = useState<Phase | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [status, setStatus] = useState('');
  const [failed, setFailed] = useState(false);

  const check = useCallback(async (manual: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setChecking(true);
    setStatus('');
    setFailed(false);
    setFailure(null);
    setPrompt(false);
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
    if (progress) return;
    if (!offer || !prompt || busy || blockedReason || checking) {
      setVisible(false);
      return;
    }
    const show = () => {
      if (!document.querySelector('dialog[open]')) setVisible(true);
    };
    const observer = new MutationObserver(show);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    const frame = requestAnimationFrame(show);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [prompt, busy, blockedReason, offer, progress, checking]);

  const dismiss = () => {
    if (inFlight.current) return;
    setPrompt(false);
    if (failure?.kind === 'changed') setOffer(null);
    setFailure(null);
  };

  const openWebsite = async () => {
    setProgress({ phase: 'opening' });
    try {
      await invoke('open_desktop_downloads');
      setPrompt(false);
      setFailure(null);
      setStatus('');
    } catch (error) {
      setFailure({ kind: 'browser', message: typeof error === 'string' ? error : undefined });
    } finally {
      setProgress(null);
    }
  };

  const cancel = async (action: 'close' | 'website') => {
    const current = attempt.current;
    if (!current || current.cancel) return;
    current.cancel = action;
    setProgress({ phase: 'cancelling' });
    try {
      await invoke('cancel_desktop_update', { channelId: current.id });
    } catch {
      if (attempt.current === current) {
        current.cancel = undefined;
        setProgress(progress);
      }
    }
  };

  const install = async () => {
    if (!offer || busy || blockedReason || inFlight.current || !visible) return;
    if (failure?.kind === 'changed') {
      setOffer(null);
      return check(true);
    }
    inFlight.current = true;
    setProgress({ phase: 'starting' });
    setFailure(null);
    setStatus('');
    setFailed(false);
    const onProgress = new Channel<Transfer>();
    const current: Attempt = { id: onProgress.id };
    attempt.current = current;
    onProgress.onmessage = next => {
      if (attempt.current !== current) return;
      if (!current.cancel || next.phase === 'verifying' || next.phase === 'installing') setProgress(next);
    };
    try {
      await invoke('install_desktop_update', { token: offer.token, onProgress });
      setStatus('更新已安装。');
      setOffer(null);
      setPrompt(false);
    } catch (error) {
      const reason = error as Failure | { kind: 'cancelled' };
      if (reason?.kind === 'cancelled') {
        if (current.cancel === 'website') await openWebsite();
        else {
          setPrompt(false);
          setStatus('已取消下载。');
        }
      } else {
        setFailure(reason?.kind && Object.hasOwn(failures, reason.kind)
          ? reason
          : { kind: 'other', message: typeof error === 'string' ? error : undefined });
      }
    } finally {
      attempt.current = null;
      inFlight.current = false;
      setProgress(null);
    }
  };

  return (
    <>
      <div className="update-controls">
        <span className="rail-meta">v{version}</span>
        {isTauriRuntime() && (
          <Button size="sm" variant="ghost" disabled={busy || checking || !!progress} onClick={() => void check(true)}>
            <RefreshCw size={12} />{checking ? '检查中…' : '检查更新'}
          </Button>
        )}
      </div>
      {status && <span role="status" className={failed ? 'update-failure' : undefined}>{status}</span>}
      {offer && (
        <>
          <Button
            size="sm"
            disabled={busy || !!blockedReason || checking || !!progress}
            onClick={() => { setStatus(''); setPrompt(true); }}
          >
            <Download size={13} />查看更新 v{offer.version}
          </Button>
          {blockedReason && <span role="status">{blockedReason}</span>}
          {visible && (
            <UpdateDialog
              offer={offer} progress={progress} failure={failure}
              onDismiss={dismiss} onInstall={install} onWebsite={openWebsite} onCancel={cancel}
            />
          )}
        </>
      )}
    </>
  );
}
