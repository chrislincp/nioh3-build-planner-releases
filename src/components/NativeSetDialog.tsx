import { useLayoutEffect, useRef, useState } from 'react';
import { MAX_BUILD_NAME_LEN, clampBuildName } from '../storage/builds';
import type { NativeEdit, NativeEquipmentSet, NativeLoadout } from '../types';
import { Dialog } from './Dialog';
import { Select } from './Select';

type Props = {
  sets: NativeEquipmentSet[];
  available: number | undefined;
  reserved: ReadonlySet<number>;
  onStage: (edit: NativeEdit) => void;
  onClose: () => void;
} & (
  | { mode: 'rename'; target: NativeEquipmentSet }
  | { mode: 'save'; draftName: string; build: () => NativeLoadout }
);

export function NativeSetDialog(props: Props) {
  const { sets, available, reserved, onClose, onStage } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const reused = sets.find((s) => s.index === available);
  const targets = sets.filter((s) => !reserved.has(s.index));
  const rename = props.mode === 'rename';
  const [target, setTarget] = useState(rename ? String(props.target.index) : '');
  const [base, setBase] = useState(String(sets[0]?.index ?? ''));
  const [name, setName] = useState(rename ? props.target.name : props.draftName);
  const [error, setError] = useState('');
  const creating = !rename && target === '';
  const label = rename ? '重命名' : creating ? '新增' : '覆盖';
  const options = sets.map((s) => ({ value: String(s.index), label: `#${s.index + 1} · ${s.name}` }));

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const submit = () => {
    const clean = name.trim();
    if (!clean || clean.length > MAX_BUILD_NAME_LEN || /\p{Cc}/u.test(clean)) {
      setError(`请输入 1–${MAX_BUILD_NAME_LEN} 个字，不能包含控制字符。`);
      return;
    }
    if (props.mode === 'rename') {
      onStage({ action: 'rename', index: props.target.index, name: clean });
    } else {
      try {
        const loadout = props.build();
        if (creating) {
          if (available == null || !base) return;
          onStage({ action: 'create', index: available, base_index: Number(base), name: clean, loadout });
        } else {
          onStage({ action: 'overwrite', index: Number(target), name: clean, loadout });
        }
      } catch (e) {
        setError(String(e instanceof Error ? e.message : e));
        return;
      }
    }
    onClose();
  };

  return (
    <Dialog ref={dialog} className="panel" aria-labelledby="native-title" onDismiss={onClose}>
      <h2 id="native-title">{rename ? `重命名战斗准备 #${Number(target) + 1}` : '暂存为游戏战斗准备'}</h2>
      <form className="template-form" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        {!rename && (
          <Select
            label="保存到"
            value={target}
            options={[
              { value: '', label: available == null ? '新增（无可用空槽）' : `新增到${reused ? '待删除槽位' : '空槽'} #${available + 1}` },
              ...targets.map((s) => ({ value: String(s.index), label: `覆盖 #${s.index + 1} · ${s.name}` })),
            ]}
            onChange={(value) => {
              setTarget(value);
              setError('');
              setName(sets.find((s) => String(s.index) === value)?.name ?? props.draftName);
            }}
          />
        )}
        <label className="field">
          <span>战斗准备名称（{name.length}/{MAX_BUILD_NAME_LEN}）</span>
          <input
            value={name}
            maxLength={MAX_BUILD_NAME_LEN}
            onChange={(e) => {
              setName(clampBuildName(e.target.value));
              setError('');
            }}
          />
        </label>
        {creating && options.length > 0 && (
          <Select label="继承未编辑的设置" options={options} value={base} onChange={setBase} />
        )}
        <div className="template-summary">
          {rename ? '仅修改名称，保留全部配置。' : !sets.length ? '请先在游戏中保存一套战斗准备作为底版，再刷新存档。' :
            creating && available == null ? '无可用槽位（游戏最多 20 套）。可覆盖已有战斗准备，或先暂存删除、撤销新增。' : (
              <>
                {creating && reused && <div>写入时先删除「{reused.name}」，再将新方案放入该槽位。</div>}
                <div>暂存当前双风格装备、绘卷、守护灵、魂核、加点与快捷键，空位也会同步。</div>
                <div>武技分配、被动技能、忍术、称号恩惠与外观等未编辑字段沿用{creating ? '所选底版' : '目标槽'}（未选守护灵时也沿用底版）。</div>
              </>
            )}
          <div>点击顶部「写入存档」并确认后才会修改文件。</div>
        </div>
        {error && <div role="alert" className="danger-box">{error}</div>}
        <div className="template-actions">
          <button type="button" onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={!name.trim() || (rename && name.trim() === props.target.name) || (creating && (available == null || !sets.length))}>
            暂存{label}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
