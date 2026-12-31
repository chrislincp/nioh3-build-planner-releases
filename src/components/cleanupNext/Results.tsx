import { Badge, Button, Checkbox, InfiniteScroll, SegmentedControl } from '@chrislincp/air-ui';
import { ChevronRight, ShieldCheck, TriangleAlert } from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import {
  canMergeCleanupGrace, cleanupKind, type CleanupGroup, type CleanupRow, type CleanupRules,
} from '../../storage/cleanup';
import { willLockKeeper, type CleanupBatch } from '../../storage/cleanupStage';
import type { InventoryItem, StagedLock } from '../../types';
import { styleNames } from '../baseOptions';
import { ItemEffectLink } from '../EffectInfo';
import { CrucibleTag } from '../WeaponMark';
import './results.css';

export const defaultView = { keep: false, changes: false };

interface ResultsProps {
  filter: typeof defaultView;
  deferred: typeof defaultView;
  setFilter: (next: typeof defaultView) => void;
  planned: CleanupBatch['range'];
  update: boolean;
  children: ReactNode;
  groups: CleanupGroup[];
  visible: ReadonlySet<number>;
  staged: ReadonlySet<number>;
  locks: Record<number, StagedLock>;
  pinned: ReadonlySet<number>;
  excluded: ReadonlySet<number>;
  rules: CleanupRules;
  onFlip: (row: CleanupRow) => void;
  disabled: boolean;
  viewKey: string;
  canUnlock: boolean;
  canLock: boolean;
}

const pageSize = 60;
const location = (item: InventoryItem) => (item.location === 'backpack' ? '背包' : '仓库') + ' #' + (item.slot_index + 1);
const lockLabel = (item: InventoryItem, op?: StagedLock) => op
  ? op.locked ? '清单中锁定' : '清单中解锁'
  : item.locked ? '已锁定' : '未锁定';

const Level = ({ item }: { item: InventoryItem }) => (
  <span className={'r-text-' + Math.min(5, item.rarity)}>
    {item.rarity_name} Lv.{item.level}{item.plus_value > 0 && ' +' + item.plus_value}
  </span>
);

const Traits = ({ item, showArt = true }: { item: InventoryItem; showArt?: boolean }) => (
  <span className="cng-traits">
    {(showArt || item.is_crucible) && <CrucibleTag item={item} />}
    {showArt && cleanupKind(item) === '武器' && !item.enhanced_martial_art_name && <small>无强化武技</small>}
    {item.effects.filter(e => e.is_star).map(e => <span className="cng-star" key={e.slot}>★ {e.name} {e.formatted_value}</span>)}
    {!item.star_count && <small>无星号词条</small>}
  </span>
);

export const reasonFor = (row: CleanupRow, rules: CleanupRules, kept?: CleanupRow) => {
  switch (row.reason) {
    case '无强化武技':
    case '未命中指定强化武技':
      return rules.combination === 'either' && rules.starMode === 'include' && rules.stars.length
        ? '武技和指定星号都不符' : row.reason;
    case '同星号重复': return row.artHit && !row.hits
      ? rules.byArt ? '相同强化武技重复' : '同组已保留强化武技' : '同组星号重复';
    case '同组已有更优或同等物品': return kept ? '同组保留' + location(kept.item) : row.reason;
    case '同组已保留星号': return '同组已留带星号的物品';
    case '低于最低保留品质': return rules.minRarity === 5 ? '品质低于神宝' : rules.minRarity === 4 ? '品质低于神器' : row.reason;
    case '未同时命中指定星号': return '武技符合，指定星号不符';
    case '未命中指定星号': return '不符合指定星号要求';
    case '未命中保留条件': return '不符合保留条件';
    case '含排除星号': return row.item.effects.some(e => e.is_star && !rules.excludedStars.includes(e.name))
      ? '带有所选排除星号，其他星号也会一并清理' : '带有所选排除星号';
    case '仅含排除星号': return '星号全部被忽略';
    case '保留有效星号': return rules.keepOneIfAllExcluded || rules.excludeStrict ? '有未被排除的星号' : '有未被忽略的星号';
    case '组内择优保底': return '同组择优留一件';
    case '超出星号保留上限': return '超出旧规则的保留件数';
    case '已有暂存操作': return '已有其他待处理操作';
    default: return row.reason;
  }
};

interface ComparisonProps {
  group: CleanupGroup;
  current: InventoryItem;
  context: ResultsProps;
}

const Comparison = ({ group, current, context }: ComparisonProps) => {
  const { visible, locks, rules } = context;
  const [limit, setLimit] = useState(pageSize);
  const peers = useMemo(() => group.rows.filter(r => r.item.uid !== current.uid)
    .sort((a, b) => Number(b.keep) - Number(a.keep)), [group, current.uid]);
  const kept = group.rows.find(r => r.keep);
  return <div className="cng-detail">
    <div className="cng-effects">
      <strong>{current.category} · 物品 ID {current.item_id}</strong>
      {current.effects.map(e => <span key={e.slot} className={e.is_star ? 'cng-star' : undefined}>
        {e.is_star ? '★ ' : e.is_fixed ? '固有 · ' : ''}
        <ItemEffectLink effect={e}>{e.name}</ItemEffectLink> {e.formatted_value}
      </span>)}
    </div>
    {peers.length > 0 && <>
      <strong>同组其他物品 ({peers.length})</strong>
      {peers.slice(0, limit).map(row => {
        const { item } = row;
        return <div className="cng-peer" key={item.uid}>
          <span className={row.keep ? 'cng-keep' : 'cng-warn'}>{row.keep ? '保留' : '待清理'}</span>
          <span><Level item={item} />
            <small>{location(item)} · {lockLabel(item, locks[item.uid])}
              {!visible.has(item.uid) && <b> · 范围外</b>}</small>
          </span>
          <span>{item.grace_name || item.set_name}<Traits item={item} /></span>
          <span>{reasonFor(row, rules, kept)}</span>
        </div>;
      })}
      {peers.length > limit && <Button size="sm" onClick={() => setLimit(n => n + pageSize)}>加载更多同组物品</Button>}
    </>}
  </div>;
};

interface DisplayGroup {
  group: CleanupGroup;
  rows: CleanupRow[];
  kept: CleanupRow[];
}

interface ResultGroupProps extends DisplayGroup {
  context: ResultsProps;
  collapsed: boolean;
  onToggle: () => void;
  changed: ReadonlySet<number>;
}

const ResultGroup = ({ group, rows, kept, collapsed, onToggle, changed, context }: ResultGroupProps) => {
  const { rules, pinned, excluded, disabled, onFlip, locks, canLock, canUnlock } = context;
  const [open, setOpen] = useState<number>();
  const first = group.rows[0].item;
  const outside = kept.filter(r => !context.visible.has(r.item.uid)).length;
  const lacksBackup = kept.length > 0 && !kept.some(({ item }) =>
    item.locked || willLockKeeper(item, context.planned, context.staged));
  const byArt = rules.byArt && cleanupKind(first) === '武器';
  const merged = rules.mergeTemperableGraces && canMergeCleanupGrace(first);
  const graces = merged && new Set(group.rows.map(r => r.item.grace_name)).size;
  return <div className="cng-group">
    <button type="button" className="cng-heading" aria-expanded={!collapsed} onClick={onToggle}>
      <span>
        <strong>{first.name}{first.is_crucible && ' · 地狱'}</strong>
        {first.kind !== 'soul_core' && <Badge>{styleNames[group.style ?? 'unknown']}</Badge>}
        {byArt && !first.enhanced_martial_art_name && <small>无强化武技</small>}
        {byArt && first.enhanced_martial_art_name && <Badge tone="gold">强化·{first.enhanced_martial_art_name}</Badge>}
        {graces && graces > 1 ? '合并 ' + graces + ' 种可洗恩宠' : first.grace_name || first.set_name}
      </span>
      <small className={kept.length ? undefined : 'cng-danger'}>
        {!kept.length && <strong><TriangleAlert size={14} aria-hidden="true" />整组待清理</strong>}
        留 {kept.length} / 清 {group.rows.length - kept.length}
        {outside > 0 && <span className="cng-outside">其中 {outside} 件保留品在范围外</span>}
      </small>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
    {!collapsed && rows.map(row => {
      const { item, keep } = row;
      const uid = item.uid;
      const manual = pinned.has(uid) || excluded.has(uid);
      const expanded = uid === open;
      const revert = locks[uid]?.cleanup && keep === item.locked;
      const skipped = !keep && item.locked && lacksBackup && context.planned.get(uid) === 'all';
      const restricted = !revert && (keep ? !canLock : !canUnlock);
      return <div key={uid} className="cng-item">
        <div className="cng-row" data-expanded={expanded}>
          <button type="button" className="cng-summary" aria-expanded={expanded}
            onClick={() => setOpen(expanded ? undefined : uid)}>
            <span>
              <Level item={item} />
              <small>{location(item)} · {lockLabel(item, locks[uid])}</small>
              {merged && graces && graces > 1 && <span className="affix-grace">{item.grace_name}</span>}
            </span>
            <Traits item={item} showArt={!byArt} />
            <span className={keep ? 'cng-keep' : row.reason === '含排除星号' && item.star_count > 1 ? 'cng-warn' : undefined}>
              {row.protected && <ShieldCheck size={14} aria-label="受保护" />} {reasonFor(row, rules, kept[0])}
              {changed.has(uid) && <small className={restricted || !keep ? 'cng-warn' : 'cng-keep'}>
                {skipped && canUnlock ? '将跳过解锁，需一并锁定同组保留件' : revert ? (keep ? '取消解锁' : '取消锁定') :
                  restricted ? (keep ? '锁定受限' : '解锁受限') : (keep ? '建议锁定' : '建议解锁')}
              </small>}
            </span>
            <ChevronRight size={14} aria-hidden="true" />
          </button>
          {!row.protected && <Button size="sm" variant={manual ? 'secondary' : 'ghost'} disabled={disabled}
            title={item.name + ' · ' + location(item)} onClick={() => onFlip(row)}>
            {manual ? '恢复自动' : keep ? '移至清理' : '移至保留'}
          </Button>}
        </div>
        {expanded && <Comparison group={group} current={item} context={context} />}
      </div>;
    })}
  </div>;
};

interface PagedListProps {
  shown: DisplayGroup[];
  context: ResultsProps;
  changed: ReadonlySet<number>;
  expanded: ReadonlySet<string>;
  onToggle: (key: string) => void;
}

const PagedList = ({ shown, context, changed, expanded, onToggle }: PagedListProps) => {
  const list = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(pageSize);
  // 折叠组只占一个标题，超大组按物品截断，避免单组渲染整个仓库。
  const page = [];
  let count = 0;
  let more = false;
  for (const { group, rows, kept } of shown) {
    if (count >= limit) {
      more = true;
      break;
    }
    const folded = !expanded.has(group.key);
    const part = folded ? [] : rows.slice(0, limit - count);
    page.push(<ResultGroup key={group.key} group={group} kept={kept} rows={part} context={context} changed={changed}
      collapsed={folded} onToggle={() => onToggle(group.key)} />);
    count += folded ? 1 : part.length;
    if (!folded && part.length < rows.length) more = true;
  }
  return <div className="cng-list" ref={list} inert={context.disabled}>
    {page}
    <InfiniteScroll root={list} count={count} hasMore={more} rootMargin="240px 0px"
      onLoadMore={() => setLimit(n => n + pageSize)} label="加载更多物品" />
  </div>;
};

export const Results = (props: ResultsProps) => {
  const { visible, groups, locks, staged, viewKey } = props;
  const { filter, setFilter, deferred, planned, update } = props;
  const [expanded, setExpanded] = useState(new Set<string>());
  const { shown, clear, keep, changed, total, emptyGroups } = useMemo(() => {
    const shown: DisplayGroup[] = [];
    const changed = new Set<number>();
    let clear = 0, keep = 0, total = 0, emptyGroups = 0;
    const locked = (item: InventoryItem) => locks[item.uid]?.locked ?? item.locked;
    for (const group of groups) {
      // 保留数始终跨背包与仓库计算，搜索和「仅看」不改变整组去留。
      const kept = group.rows.filter(row => row.keep);
      if (!deferred.keep && !kept.length && group.rows.some(r => visible.has(r.item.uid))) emptyGroups++;
      const rows = [];
      for (const row of group.rows) {
        const i = row.item;
        if (!visible.has(i.uid)) continue;
        if (row.keep) keep++;
        else clear++;
        if (row.keep !== deferred.keep) continue;
        const change = row.keep !== locked(i) && !i.has_unknown_fields && !staged.has(i.uid);
        if (change) changed.add(i.uid);
        if (deferred.changes && !change) continue;
        rows.push(row);
      }
      if (rows.length) shown.push({ group, rows, kept });
      total += rows.length;
    }
    if (!deferred.keep) shown.sort((a, b) => a.kept.length - b.kept.length);
    return { shown, clear, keep, changed, total, emptyGroups };
  }, [visible, groups, locks, staged, deferred]);
  const allCollapsed = shown.every(({ group }) => !expanded.has(group.key));
  const toggle = (key: string) => setExpanded(prev => {
    const next = new Set(prev);
    if (prev.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  return <section className="cng-results" aria-label="去留建议" aria-busy={filter !== deferred}>
    <div className="cng-toolbar">
      <SegmentedControl size="sm" ariaLabel="去留分类" value={filter.keep ? 'keep' : 'clear'}
        onChange={v => setFilter({ ...filter, keep: v === 'keep' })}
        options={[{ value: 'clear', label: '待清理 (' + clear + ')' }, { value: 'keep', label: '保留 (' + keep + ')' }]} />
      <span title="建议与当前锁定状态或清单不一致的物品，包含受限操作">
        <Checkbox size="sm" checked={filter.changes} onChange={changes => setFilter({ ...filter, changes })}
          label={'仅看锁态变化 (' + changed.size + ')'} />
      </span>
      {!!shown.length && <Button variant="ghost" size="sm"
        onClick={() => setExpanded(allCollapsed ? new Set(shown.map(({ group }) => group.key)) : new Set())}>
        {allCollapsed ? '全部展开' : '全部折叠'}
      </Button>}
    </div>
    {emptyGroups > 0 && <div className="cng-danger cng-alert" role="status">
      <TriangleAlert size={15} aria-hidden="true" />
      按当前规则，范围内有 {emptyGroups} 组一件不留
    </div>}
    {filter.changes && <div className="cng-filter">
      仅看不改变核对范围
      <Button size="sm" variant="ghost" onClick={() => setFilter({ ...filter, changes: false })}>取消仅看</Button>
    </div>}
    {shown.length ? <PagedList key={[viewKey, deferred.keep, deferred.changes].join('/')}
      shown={shown} expanded={expanded} onToggle={toggle} changed={changed}
      context={props} />
      : <p className="cng-empty">{filter.changes ? '没有锁态变化的物品' : !visible.size
        ? '当前范围没有物品，请放宽筛选条件' : filter.keep ? '当前范围没有建议保留的物品' : '当前范围没有待清理物品'}</p>}
    <div className="cn-line">
      <small>当前显示 {total} 件 · {update ? '核对原范围 ' + planned.size : '本次范围 ' + visible.size} 件 · 跨背包和仓库比较</small>
      {props.children}
    </div>
  </section>;
};
