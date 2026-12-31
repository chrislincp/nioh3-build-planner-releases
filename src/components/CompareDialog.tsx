import { Button, Dialog, Table } from '@chrislincp/air-ui';
import { Eye, EyeOff, Lock, Unlock, X } from 'lucide-react';
import { effectDisplayName } from '../storage/setNames';
import { soulTalismanLabels } from '../storage/soulCores';
import { CrucibleTag } from './WeaponMark';
import { EffectLink, ItemEffectLink } from './EffectInfo';
import type { InventoryItem, ItemEffect, SoulTalisman } from '../types';

interface CompareDialogProps {
  writable: boolean;
  items: InventoryItem[];
  stagedUidSet: ReadonlySet<number>;
  isVisible: (item: InventoryItem) => boolean;
  onReveal: (item: InventoryItem) => void;
  onStageLocks: (items: InventoryItem[], locked: boolean) => void;
  onRemove: (item: InventoryItem) => void;
  onClear: () => void;
  onClose: () => void;
}

interface ComparisonRow {
  label: string;
  values: string[];
  best?: number[];
  effects?: (ItemEffect | undefined)[];
  talismans?: (SoulTalisman | undefined)[];
}

function bestValues(effects: (ItemEffect | undefined)[]) {
  if (new Set(effects.flatMap((e) => e ? [e.name] : [])).size !== 1) return;
  const values = effects.map((e) => e?.formatted_value ?? '');
  const present = values.filter(Boolean);
  if (present.length < 2 || new Set(present).size === 1) return;
  // Only rank comparable signed bonuses. Grades and ambiguous penalties stay unranked.
  const first = present[0];
  const reduction = effects.some((e) => e?.name.includes('降低'));
  if (first.startsWith('-') && !reduction) return;
  if (!present.every((s) => /^[+-]\d+(\.\d+)?%?$/.test(s) &&
    s[0] === first[0] && s.endsWith('%') === first.endsWith('%'))) return;
  const scores = values.map((s) => s ? Math.abs(parseFloat(s)) : -1);
  const max = Math.max(...scores);
  return scores.flatMap((score, i) => score === max ? [i] : []);
}

function comparisonRows(items: InventoryItem[], isVisible: CompareDialogProps['isVisible']) {
  const columns = items.map((item) => item.effects.filter((e) => isVisible(item) || e.is_fixed));
  const rows: ComparisonRow[] = [
    { label: '等级 / ＋值', values: items.map((it) => `Lv.${it.level} (+${it.plus_value})`) },
    { label: '品质', values: items.map((it) => it.rarity_name) },
    { label: '星号词条', values: columns.map((effects) => `★ ${effects.filter((e) => e.is_star).length}`) },
  ];
  if (items.some((it) => it.kind === 'scroll')) {
    rows.push({ label: '剩余次数', values: items.map((it) => String(it.scroll_remaining_attempts ?? '—')) });
  }
  if (items.some((it) => it.kind === 'soul_core')) {
    const charms = items.map((it) => soulTalismanLabels(it));
    for (const [i, seat] of ['阳之座', '阴之座'].entries()) {
      rows.push({
        label: seat + ' · 参考装备量',
        values: charms.map((pair) => pair[i]?.label ?? '—'),
        talismans: charms.map(pair => pair[i]?.charm),
      });
    }
  }

  const slots = new Set(columns.flatMap((effects) => effects.map((e) => e.slot)));
  for (const slot of [...slots].sort((a, b) => a - b)) {
    const effects = columns.map((column) => column.find((e) => e.slot === slot));
    const values = effects.map((e, i) => {
      if (!e) return '—';
      return [e.is_star && '★', effectDisplayName(e, items[i].rarity), e.formatted_value]
        .filter(Boolean).join(' ');
    });
    rows.push({ label: `词条${slot + 1}`, values, effects, best: bestValues(effects) });
  }
  return rows;
}

export const CompareDialog = ({
  writable, items, stagedUidSet, isVisible, onReveal, onStageLocks, onRemove, onClear, onClose,
}: CompareDialogProps) => {

  return (
    <Dialog open hideCloseButton className="panel compare-dialog" ariaLabel="装备对比" onClose={onClose}>
      <div className="compare-head">
        <h2 id="compare-title">物品对比 · {items.length} 件</h2>
        <Button size="sm" variant="ghost" onClick={onClear}>清空对比</Button>
        <Button size="sm" variant="ghost" aria-label="关闭对比" onClick={onClose}><X size={16} /></Button>
      </div>
      <div className="compare-scroll">
        <Table compact>
          <thead>
            <tr>
              <th scope="col">对比项</th>
              {items.map((it, i) => (
                <th scope="col" key={i}>
                  <div className="compare-actions">
                    <span className={`r-text-${Math.min(5, it.rarity)}`}>{it.name} <CrucibleTag item={it} /></span>
                    <Button size="sm" variant="ghost" aria-label="移出对比" onClick={() => onRemove(it)}><X size={13} /></Button>
                  </div>
                  <div className="compare-actions">
                    <span>
                      {it.location === 'storehouse' ? '仓库' : it.location === 'scrolls' ? '绘卷' : '背包'}
                      {' · '}{it.slot_index + 1}
                    </span>
                    {it.kind !== 'scroll' ? (
                      <Button
                        size="sm"
                        disabled={!writable || it.has_unknown_fields}
                        onClick={() => onStageLocks([it], !it.locked)}
                      >
                        {it.locked ? <Unlock size={12} /> : <Lock size={12} />}
                        {it.locked ? '解锁' : '锁定'}
                      </Button>
                    ) : it.scroll_unlocked === false && (
                      <Button size="sm" onClick={() => onReveal(it)}>
                        {isVisible(it) ? <EyeOff size={12} /> : <Eye size={12} />}
                        {isVisible(it) ? '隐藏词条' : '显示词条'}
                      </Button>
                    )}
                  </div>
                  <div className="compare-state">
                    {it.kind === 'scroll' ? (!isVisible(it) ? '未解锁 · 部分词条已隐藏' : '') : (
                      <>
                        {it.locked ? '已锁定' : '未锁定'}
                        {stagedUidSet.has(it.uid) && <strong> · 待写入</strong>}
                        {(it.equipped_samurai_slot || it.equipped_ninja_slot || it.equipped_onmyo_seat)
                          ? ' · 使用中' : it.referenced_by_sets.length > 0 ? ' · 配装中' : ''}
                      </>
                    )}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {comparisonRows(items, isVisible).map(({ label, values, best, effects, talismans }) => (
              <tr key={label} data-diff={new Set(values).size > 1}>
                <th scope="row">{label}</th>
                {values.map((value, i) => (
                  <td key={i} data-empty={value === '—'} data-best={best?.includes(i)}>
                    {talismans
                      ? <EffectLink talisman={talismans[i]}>{value}</EffectLink>
                      : <ItemEffectLink effect={effects?.[i]}>{value}</ItemEffectLink>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      <footer className="compare-foot">
        <span>底色标记差异，<strong>绿色</strong>标记同词条较优数值。</span>
        {items.some((it) => it.kind !== 'scroll') && <span>锁定操作仅暂存，统一写入后生效。</span>}
      </footer>
    </Dialog>
  );
};
