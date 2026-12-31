import { Badge, Button, Dialog, InfiniteScroll, SearchInput, SegmentedControl } from '@chrislincp/air-ui';
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { InventoryItem, NativeEquipmentSet } from '../types';
import { undoChanges, type ChangeKey, type StagedChanges } from '../storage/stagedChanges';

interface Props {
  changes: StagedChanges;
  originals: ReadonlyMap<number, InventoryItem>;
  nativeSets: NativeEquipmentSet[];
  busy: boolean;
  onChange: (next: StagedChanges) => void;
}
const categories = ['全部', '锁定', '解锁', '转仓', '战斗准备'] as const;
type Category = typeof categories[number];
interface Row extends ChangeKey {
  category: Category;
  name: string;
  detail: string;
  action: string;
  rarity?: number;
}

function previewRows({changes, originals, nativeSets}: Pick<Props, 'changes' | 'originals' | 'nativeSets'>) {
  const rows: Row[] = [];
  const gear = (item: InventoryItem) => ({
    name: item.name, id: item.uid, rarity: item.rarity,
    detail: [item.location === 'backpack' ? '背包' : '仓库', '#' + (item.slot_index + 1),
      'Lv.' + item.level, item.plus_value && '+' + item.plus_value, item.category,
      item.grace_name || item.set_name, item.enhanced_martial_art_name,
      ...item.effects.filter(e => e.is_star).map(e => '★' + e.name + (e.formatted_value || ''))].filter(Boolean).join(' · '),
  });
  for (const [uid, op] of Object.entries(changes.locks)) {
    const item = originals.get(+uid);
    if (!item || item.locked === op.locked) continue;
    const category = op.locked ? '锁定' : '解锁';
    rows.push({...gear(item), kind: op.locked ? 'lock' : 'unlock', category,
      action: (op.cleanup ? '清理 · ' : op.workshop != null ? '工坊 · ' : '') + category});
  }
  for (const [uid, direction] of Object.entries(changes.transfers)) {
    const item = originals.get(+uid);
    if (!item || item.location !== (direction === 'to_storehouse' ? 'backpack' : 'storehouse')) continue;
    rows.push({...gear(item), kind: 'transfer', category: '转仓',
      action: direction === 'to_storehouse' ? '移入仓库' : '移入背包'});
  }
  for (const edit of changes.edits) {
    const old = nativeSets.find(s => s.index === edit.index);
    const name = old && edit.action !== 'create' && old.name !== edit.name ? old.name + ' → ' + edit.name : edit.name;
    const parts = ['槽位 #' + (edit.index + 1)];
    if (edit.action !== 'rename') {
      parts.push('装备 ' + [...edit.loadout.samurai, ...edit.loadout.ninja].filter(Boolean).length,
        '魂核 ' + edit.loadout.soul_cores.filter(Boolean).length, '快捷键 ' + edit.loadout.shortcuts.flat().filter(Boolean).length);
      if (edit.action === 'create') parts.push('底版 #' + (edit.base_index + 1));
    }
    rows.push({kind:'edit', id:edit.index, category:'战斗准备', name, detail:parts.join(' · '),
      action: {create:'新增', overwrite:'覆盖', rename:'重命名'}[edit.action] + '战斗准备'});
  }
  for (const index of changes.deletions) {
    const set = nativeSets.find(s => s.index === index);
    if (set) rows.push({kind:'delete', id:index, category:'战斗准备', name:set.name,
      detail:'槽位 #' + (index + 1), action:'删除战斗准备'});
  }
  return rows;
}

export function StagedPreview({ changes, originals, nativeSets, busy, onChange }: Props) {
  const [category, setCategory] = useState<Category>('全部');
  const [query, setQuery] = useState('');
  const search = useDeferredValue(query.trim().toLowerCase());
  const [count, setCount] = useState(60);
  const [confirm, setConfirm] = useState<Row[] | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => previewRows({ changes, originals, nativeSets }), [changes, originals, nativeSets]);
  const matches = useMemo(() => rows.filter(r => (category === '全部' || category === r.category)
    && [r.name, r.detail, r.action].join(' ').toLowerCase().includes(search)), [rows, category, search]);
  useLayoutEffect(() => {
    setCount(60);
    if (list.current) list.current.scrollTop = 0;
  }, [category, search]);
  const leavesDeletion = (selected: Row[]) => selected.length === 1 && selected[0].kind === 'edit'
    && changes.deletions.includes(selected[0].id);
  const undo = (selected: Row[]) => {
    const {next, linked} = undoChanges(changes, selected);
    if (linked.length || selected.length > 1 || leavesDeletion(selected)) setConfirm(selected);
    else onChange(next);
  };
  const pending = confirm && undoChanges(changes, confirm);
  const linked = pending?.linked.slice(0, 6).map(key =>
    rows.find(row => row.kind === key.kind && row.id === key.id));
  const disabled = busy || search !== query.trim().toLowerCase();
  return <>
    <SegmentedControl
      ariaLabel="暂存分类"
      size="sm"
      value={category}
      onChange={setCategory}
      options={categories.map(value => {
        const total = value === '全部' ? rows.length : rows.filter(row => row.category === value).length;
        return { value, label: `${value} ${total}` };
      })}
    />
    <div className="staged-filters">
      <SearchInput
        size="sm"
        type="search"
        aria-label="搜索暂存操作"
        placeholder="搜索暂存操作…"
        title="可搜装备、恩宠、星号词条或战斗准备"
        value={query}
        onChange={e => setQuery(e.target.value)}
      />
      {category !== '全部' && !query && matches.length > 0 &&
        <Button size="sm" disabled={disabled} onClick={() => undo(matches)}>撤销此类（{matches.length}）</Button>}
    </div>
    <p className="page-desc">匹配 {matches.length} 项 · 筛选只影响显示，确认时写入全部剩余项。</p>
    <div className="write-preview-list" ref={list}>
      {matches.slice(0, count).map(row => (
        <div key={row.kind + row.id} className="write-preview-row">
          <div style={{minWidth:0, flex:1, overflowWrap:'anywhere'}}>
            <strong className={row.rarity == null ? undefined : 'r-text-' + Math.min(5,row.rarity)}>{row.name}</strong>
            <small>{row.detail}</small>
          </div>
          <Badge
            tone={
              row.kind === 'delete' ? 'danger' : row.kind === 'unlock' || row.action.startsWith('覆盖') ? 'warning' : 'accent'
            }
          >{row.action}</Badge>
          <Button
            size="sm"
            disabled={disabled}
            aria-label={`撤销${row.action} ${row.name}`}
            onClick={() => undo([row])}
          >撤销</Button>
        </div>
      ))}
      {!matches.length && <small>当前筛选下没有暂存操作。</small>}
      <InfiniteScroll root={list} count={count} hasMore={matches.length > count} label="加载更多变更"
        onLoadMore={() => setCount(n => n + 60)} />
    </div>
    {confirm && pending && (
      <Dialog className="panel staged-undo" open hideCloseButton onClose={() => setConfirm(null)} ariaLabel="确认撤销">
        <h2 id="undo-title">撤销{confirm.length === 1 ? '「' + confirm[0].name + '」的' + confirm[0].action : '此类 ' + confirm.length + ' 项暂存'}？</h2>
        {leavesDeletion(confirm) && <p className="warning-box">
          槽位 #{confirm[0].id + 1} 原有战斗准备仍将被删除。若要保留原记录，请取消并撤销该槽位的删除。
        </p>}
        {pending.linked.length > 0 && <div className="warning-box">
          {confirm[0].kind === 'lock' ? '依赖补锁的解锁' : '复用已删除槽位的新增战斗准备'}也会一起撤销，共关联 {pending.linked.length} 项。
          {linked?.map(row => row && <div key={row.kind + row.id}>{row.action} · {row.name} · {row.detail}</div>)}
          {pending.linked.length > 6 && <div>以及另外 {pending.linked.length - 6} 项</div>}
        </div>}
        <div className="template-actions" data-air-density="default">
          <Button onClick={() => setConfirm(null)}>取消</Button>
          <Button disabled={busy} onClick={() => { setConfirm(null); onChange(pending.next); }}>
            确认撤销 {confirm.length + pending.linked.length} 项
          </Button>
        </div>
      </Dialog>
    )}
  </>;
}
