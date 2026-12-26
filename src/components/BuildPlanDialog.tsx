import { useLayoutEffect, useRef, useState } from 'react';
import { MAX_BUILD_NAME_LEN, clampBuildName } from '../storage/builds';
import { Dialog } from './Dialog';

interface BuildPlanDialogProps {
  mode: 'restore' | 'saveAs';
  originalName: string;
  defaultName: string;
  failed: boolean;
  onConfirm: (name: string) => void;
  onClose: () => void;
}

export const BuildPlanDialog = ({ mode, originalName, defaultName, failed, onConfirm, onClose }: BuildPlanDialogProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const restore = mode === 'restore';
  const original = originalName || '未命名方案';
  const [name, setName] = useState(() => clampBuildName(defaultName));

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <Dialog ref={dialog} className="panel" aria-labelledby="plan-title" onDismiss={onClose}>
      <h2 id="plan-title">{restore ? '恢复原方案' : '另存为新方案'}</h2>
      <form className="template-form" onSubmit={(event) => {
        event.preventDefault();
        const clean = name.trim();
        if (restore) {
          onConfirm('');
        } else if (clean && clean.length <= MAX_BUILD_NAME_LEN) {
          onConfirm(clean);
        }
      }}>
        {!restore && (
          <label className="field">
            <span>新方案名称（{name.length}/{MAX_BUILD_NAME_LEN}）</span>
            <input
              value={name}
              maxLength={MAX_BUILD_NAME_LEN}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setName(clampBuildName(event.target.value))}
            />
          </label>
        )}
        <div className="template-summary">
          {restore
            ? `将恢复到「${original}」上次保存的版本，当前未保存的修改会丢失。`
            : `当前配置将保存为新方案。「${original}」保留上次保存的版本。`}
        </div>
        {failed && <div role="alert" className="danger-box">本地保存失败，请检查存储空间后重试。</div>}
        <div className="template-actions">
          <button type="button" onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={!restore && (!name.trim() || name.trim().length > MAX_BUILD_NAME_LEN)}>
            {restore ? '确认恢复' : '保存新方案'}
          </button>
        </div>
      </form>
    </Dialog>
  );
};
