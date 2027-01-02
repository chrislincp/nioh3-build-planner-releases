import { Badge, Button, Table } from '@chrislincp/air-ui';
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
    <Table compact>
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
                <Badge title={`原索引 ${r.inv_index}，当前索引 ${r.resolved_inv_index}。复制方案时使用当前索引。`}>已找回</Badge>
              )}
              {r.present_in ? (
                <Badge tone="success">
                  <CheckCircle2 size={10} />{' '}
                  {r.present_in === 'backpack' ? '背包' : r.present_in === 'storehouse' ? '仓库' : '绘卷'}
                </Badge>
              ) : (
                <Badge tone="danger">
                  <AlertTriangle size={10} /> 缺失
                </Badge>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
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
                <Badge tone="danger" style={{ marginLeft: 8 }}>
                  已标记待删除
                </Badge>
              )}
            </h2>
            <span style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>
              槽位 #{nativeSet.index + 1}
              {nativeSet.attributes && ` · Lv.${computeCharacterLevel(defaultAttributes(nativeSet.attributes))}`}
              {nativeSet.shortcuts && ` · 快捷键 ${nativeSet.shortcuts.flat().filter(Boolean).length}/16`}
            </span>
            {(nativeSet.write_issue || !nativeSet.attributes || !nativeSet.shortcuts) && (
              <div className="page-desc">
                {nativeSet.write_issue === 'references' && '物品引用无法核对，原槽位只读。复制后请检查装备和魂核。'}
                {nativeSet.write_issue === 'attributes' && (nativeWritable ? '加点无法核对，原槽位仅可重命名。' : '加点无法核对。')}
                {!nativeSet.attributes && '复制时加点使用初始值。'}
                {!nativeSet.shortcuts && '快捷键无法核对，复制时留空。'}
                {nativeSet.write_issue && <div>请在游戏中重新保存这套战斗准备，再刷新存档。</div>}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button
              size="sm"
              variant="primary"
              title="复制为可编辑本地方案"
              onClick={() => onCopyToDraft(nativeSet)}
            >
              <Copy size={12} /> 复制为可编辑方案
            </Button>
            <Button size="sm" disabled={!nativeWritable || reserved || nativeSet.write_issue === 'references'} onClick={onRename}>
              重命名
            </Button>
            <Button
              size="sm"
              variant={markedDelete ? 'secondary' : 'danger-soft'}
              disabled={!nativeWritable || edited || !!nativeSet.write_issue}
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
            </Button>
          </div>
        </div>
      </section>

      <div className="dual-style-grid">
        <section className="panel">
          <h3>
            武士风格（{samuraiItems.length} 件）
            {samGs && (
              <Badge tone="accent" style={{ marginLeft: 8 }}>
                守护灵：{samGs.name} Lv.{samGs.level}
              </Badge>
            )}
          </h3>
          <NativeSlotTable list={samuraiItems} />
        </section>
        <section className="panel">
          <h3>
            忍者风格（{ninjaItems.length} 件）
            {ninGs && (
              <Badge tone="accent" style={{ marginLeft: 8 }}>
                守护灵：{ninGs.name} Lv.{ninGs.level}
              </Badge>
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
