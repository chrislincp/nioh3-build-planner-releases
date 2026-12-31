import { Button, Dialog } from '@chrislincp/air-ui';
import { useState } from 'react';
import { AlertTriangle, Check, ChevronDown, RefreshCw, X } from 'lucide-react';
import type { CompatibilityReport, Feature } from '../types';

const labels = {
  compatible: '兼容模式',
  verified: '已适配',
  read_only: '仅可浏览',
};
const sources = { bundled: '安装包内置', cache: '本地缓存', remote: '在线配置' };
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
  const [open, setOpen] = useState(false);
  const { build, verified, latest_verified, mode, disabled, planner_warnings, reason } = report;
  const close = () => setOpen(false);
  const allWritesDisabled = writeFeatures.every(f => disabled[f]);
  const note = reason ?? (allWritesDisabled
    ? '存档写入和回滚已停用。使用下方开放的只读观星时，请先在游戏中核对首轮候选词条。'
    : mode === 'verified'
      ? '此版本已完成实机验证，当前存档通过了各项检查。'
      : verified
        ? '此版本已完成实机验证。请查看下方各项功能的可用状态。'
        : '当前版本尚未实机验证。写入前建议另存一份备份。');

  return (
    <>
      <Button
        size="sm"
        className="compat-badge"
        data-mode={mode}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        title={build ? '游戏 Build ' + build + ' · 查看兼容详情' : '查看兼容详情'}
      >
        <span aria-hidden="true" />{labels[mode]}<ChevronDown size={12} />
      </Button>
      <Dialog open={open} hideCloseButton className="panel compat-dialog" ariaLabel="游戏版本兼容性" onClose={close}>
        <header>
          <h2 id="compat-title">游戏版本兼容性</h2>
          <Button size="sm" variant="ghost" aria-label="关闭" onClick={close}><X size={16} /></Button>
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
                : planner_warnings[feature]
                  ? <dd className="compat-unverified"><AlertTriangle size={13} />可用 · {planner_warnings[feature]}</dd>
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
          <Button size="sm" disabled={checking} onClick={onRefresh}>
            <RefreshCw size={12} />刷新配置
          </Button>
        </footer>
      </Dialog>
    </>
  );
};
