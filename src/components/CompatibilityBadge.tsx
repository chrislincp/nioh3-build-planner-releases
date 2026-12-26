import { useRef } from 'react';
import { AlertTriangle, Check, ChevronDown, RefreshCw, X } from 'lucide-react';
import type { CompatibilityReport, Feature } from '../types';
import { Dialog } from './Dialog';

const labels = {
  compatible: '兼容模式',
  verified: '已适配',
  read_only: '仅可浏览',
};
const sources = { bundled: '安装包内置', cache: '本地缓存', remote: 'GitHub' };
const features: Record<Feature, string> = {
  locks: '锁定与解锁',
  transfer: '背包与仓库转移',
  native: '战斗准备写入',
  rollback: '备份回滚',
  equipment: '装备洗词条',
  soul_core: '魂核洗词条',
  scroll: '绘卷洗词条',
};
const writeFeatures: Feature[] = ['locks', 'transfer', 'native', 'rollback'];

interface CompatibilityBadgeProps {
  report: CompatibilityReport;
  checking: boolean;
  message: string;
  onRefresh: () => void;
}

export const CompatibilityBadge = ({ report, checking, message, onRefresh }: CompatibilityBadgeProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const { build, verified, latest_verified, mode, disabled, reason } = report;
  const close = () => dialog.current?.close();
  const allWritesDisabled = writeFeatures.every(f => disabled[f]);
  const note = reason ?? (verified
    ? mode === 'verified'
      ? '此版本已完成实机验证，当前存档通过了各项检查。'
      : '此版本已完成实机验证。部分功能受兼容配置或当前存档限制。'
    : allWritesDisabled
      ? '当前版本尚未实机验证，已停用存档写入和回滚。可使用下方通过自动校验的只读规划，预测结果请在游戏中核对。'
      : '当前版本尚未实机验证。可用功能已通过自动校验，写入前建议另存一份备份。');

  return (
    <>
      <button type="button" className="compat-badge sm" data-mode={mode}
        aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}
        title={build ? '游戏 Build ' + build + ' · 查看兼容详情' : '查看兼容详情'}>
        <span aria-hidden="true" />{labels[mode]}<ChevronDown size={12} />
      </button>
      <Dialog ref={dialog} className="panel compat-dialog" aria-labelledby="compat-title" onDismiss={close}>
        <header>
          <h2 id="compat-title">游戏版本兼容性</h2>
          <button type="button" className="quiet sm" aria-label="关闭" onClick={close}><X size={16} /></button>
        </header>
        <p>当前 Build <strong>{build ?? '未检测到'}</strong> · 最近验证 Build {latest_verified ?? '暂无'}</p>
        <p className="compat-note">{note}</p>
        <dl>
          <div><dt>存档读取</dt><dd className="compat-neutral">已读取</dd></div>
          {(Object.keys(features) as Feature[]).map(feature => (
            <div key={feature}>
              <dt>{features[feature]}</dt>
              {disabled[feature]
                ? <dd className="compat-off">{reason && reason === disabled[feature] ? '已停用' : disabled[feature]}</dd>
                : verified
                  ? <dd><Check size={14} />已适配</dd>
                  : <dd className="compat-unverified"><AlertTriangle size={13} />自动校验通过（未实机验证）</dd>}
            </div>
          ))}
        </dl>
        <footer>
          <span role="status">{sources[report.source]} · 修订 {report.revision}
            <small>{checking ? '正在核对兼容配置…' : message}</small>
          </span>
          <button className="sm" type="button" disabled={checking} onClick={onRefresh}>
            <RefreshCw size={12} />刷新配置
          </button>
        </footer>
      </Dialog>
    </>
  );
};
