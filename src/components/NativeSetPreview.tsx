import { AlertTriangle, CheckCircle2, Copy, Trash2, Undo2 } from 'lucide-react';
import { computeCharacterLevel, defaultAttributes } from '../storage/builds';
import { setDisplayName } from '../storage/setNames';
import { CrucibleTag } from './WeaponMark';
import type { GuardianSpiritState, NativeEquipmentSet, NativeSetItemRef } from '../types';

interface NativeSetPreviewProps {
  nativeSet: NativeEquipmentSet;
  guardianSpirits?: GuardianSpiritState[];
  markedDelete: boolean;
  nativeWritable: boolean;
  reserved: boolean;
  edited: boolean;
  onCopyToDraft: (ns: NativeEquipmentSet) => void;
  onRename: () => void;
  onToggleDelete: (index: number) => void;
}

function NativeSlotTable({ list }: { list: NativeSetItemRef[] }) {
  return (
    <table className="slot-table">
      <tbody>
        {list.map((r) => (
          <tr key={`${r.set_slot}-${r.inv_index}`}>
            <td style={{ width: 72, color: 'var(--muted)' }}>{r.slot_label}</td>
            <td>
              <span className={`r-text-${Math.min(5, r.rarity)}`} style={{ fontWeight: 600 }}>
                {r.name}
              </span>{' '}
              <CrucibleTag item={r} />{' '}
              <span style={{ color: 'var(--subtle)', fontSize: '0.75rem', fontVariantNumeric: 'tabular-nums' }}>
                Lv.{r.level}
                {r.plus_value > 0 ? ` (+${r.plus_value})` : ''}
              </span>
            </td>
            <td style={{ color: 'var(--success-ink)', fontSize: '0.77rem' }}>
              {setDisplayName(r.grace_or_set ?? '', r.rarity === 5)}
            </td>
            <td style={{ width: 88, textAlign: 'right' }}>
              {r.resolved_inv_index != null && r.resolved_inv_index !== r.inv_index && (
                <span className="tag" title={`原索引 ${r.inv_index}，当前索引 ${r.resolved_inv_index}。复制方案时使用当前索引。`}>已找回</span>
              )}
              {r.present_in ? (
                <span className="tag" data-tone="success">
                  <CheckCircle2 size={10} />{' '}
                  {r.present_in === 'backpack' ? '背包' : r.present_in === 'storehouse' ? '仓库' : '绘卷'}
                </span>
              ) : (
                <span className="tag" data-tone="danger">
                  <AlertTriangle size={10} /> 缺失
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function NativeSetPreview({
  nativeSet,
  guardianSpirits,
  markedDelete,
  nativeWritable,
  reserved,
  edited,
  onCopyToDraft,
  onRename,
  onToggleDelete,
}: NativeSetPreviewProps) {
  const samuraiItems = nativeSet.items.filter((i) => i.style === 'samurai');
  const ninjaItems = nativeSet.items.filter((i) => i.style === 'ninja');
  const findGs = (id?: number | null) =>
    id != null ? guardianSpirits?.find((g) => g.save_id === id) ?? null : null;
  const samGs = findGs(nativeSet.samurai_guardian_spirit_id);
  const ninGs = findGs(nativeSet.ninja_guardian_spirit_id);

  return (
    <div className="native-build-preview">
      <section className="panel">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h2 style={{ margin: 0 }}>
              {nativeSet.name}（游戏原生战斗准备）
              {markedDelete && (
                <span className="tag" data-tone="danger" style={{ marginLeft: 8 }}>
                  已标记待删除
                </span>
              )}
            </h2>
            <span style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>
              槽位 #{nativeSet.index + 1}
              {nativeSet.attributes && ` · Lv.${computeCharacterLevel(defaultAttributes(nativeSet.attributes))}`}
              {nativeSet.shortcuts && ` · 快捷键 ${nativeSet.shortcuts.flat().filter(Boolean).length}/16`}
            </span>
            {(!nativeSet.attributes || !nativeSet.shortcuts) && (
              <div className="page-desc">
                {!nativeSet.attributes && '未能确认原方案加点，复制时使用初始值。'}
                {!nativeSet.shortcuts && '未能确认原方案快捷键，复制时留空。'}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="primary sm"
              title="复制为可编辑本地方案"
              onClick={() => onCopyToDraft(nativeSet)}
            >
              <Copy size={12} /> 复制为可编辑方案
            </button>
            <button
              type="button"
              className="sm"
              disabled={!nativeWritable || reserved}
              onClick={onRename}
            >
              重命名
            </button>
            <button
              type="button"
              className={`sm ${markedDelete ? '' : 'danger-quiet'}`}
              disabled={!nativeWritable || edited}
              onClick={() => onToggleDelete(nativeSet.index)}
            >
              {markedDelete ? (
                <>
                  <Undo2 size={12} /> {edited ? '请先撤销该槽新增' : '撤销删除'}
                </>
              ) : (
                <>
                  <Trash2 size={12} /> 暂存删除
                </>
              )}
            </button>
          </div>
        </div>
      </section>

      <div className="dual-style-grid">
        <section className="panel">
          <h3>
            武士风格（{samuraiItems.length} 件）
            {samGs && (
              <span className="tag" data-tone="accent" style={{ marginLeft: 8, fontWeight: 500 }}>
                守护灵：{samGs.name} Lv.{samGs.level}
              </span>
            )}
          </h3>
          <NativeSlotTable list={samuraiItems} />
        </section>
        <section className="panel">
          <h3>
            忍者风格（{ninjaItems.length} 件）
            {ninGs && (
              <span className="tag" data-tone="accent" style={{ marginLeft: 8, fontWeight: 500 }}>
                守护灵：{ninGs.name} Lv.{ninGs.level}
              </span>
            )}
          </h3>
          <NativeSlotTable list={ninjaItems} />
        </section>
      </div>

      <section className="panel">
        <h3>阴阳箱魂核（{nativeSet.soul_cores.length} 槽）</h3>
        <NativeSlotTable list={nativeSet.soul_cores} />
      </section>
    </div>
  );
}
