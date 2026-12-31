import { Badge, Button, Checkbox, Dialog, InfiniteScroll, Input, Radio, SearchInput, SegmentedControl } from '@chrislincp/air-ui';
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronDown, ChevronRight, Lock, RotateCcw, Save, ShieldCheck, Trash2, Unlock, X,
} from 'lucide-react';
import {
  bulkUnlockProtection, canMergeCleanupGrace, cleanupKind, cleanupKinds, cleanupRuleChanges, cleanupReferences, cleanupTargets, initialRules,
  deleteCleanupTemplate, describeCleanupRules, loadCleanupTemplates, normalizeCleanupRules,
  planCleanup, saveCleanupTemplates, upsertCleanupTemplate,
  type CleanupGroup, type CleanupKind, type CleanupRow, type CleanupRules, type CleanupTemplate,
} from '../storage/cleanup';
import {
  cleanupInput, outdatedCleanupKinds, readRules, rulesKey, type CleanupBatch, type CleanupRequest,
} from '../storage/cleanupStage';
import type { StagedLock, TransferDirection, CodexPayload, InventoryItem, NativeEdit, NativeEquipmentSet } from '../types';
import { baseOptions, styleNames } from './baseOptions';
import { ItemEffectLink } from './EffectInfo';
import { MultiSelectCombobox, Select } from './Select';
import { StarPriorityList } from './StarPriorityList';
import { matchesStyle, useEquipmentStyle } from './useEquipmentStyle';
import { buildEnhancedArtOptions, CrucibleTag } from './WeaponMark';
import { weaponCategories } from './inventorySort';
import './quickCleanup.css';

interface QuickCleanupProps {
  session?: import('../storage/builds').BuildLibrary | null;
  items: InventoryItem[];
  codex?: CodexPayload | null;
  scope: string;
  startKind: CleanupKind;
  nativeSets: NativeEquipmentSet[];
  nativeEdits: NativeEdit[];
  locks: Record<number, StagedLock>;
  transfers: Record<number, TransferDirection>;
  pendingTotal: number;
  writable: boolean;
  bulkEnabled: boolean;
  onStage: (request: CleanupRequest) => { lock: number; unlock: number; batch: CleanupBatch } | undefined;
  onOpenCommit: () => void;
  onClose: () => void;
}

const EMPTY_UID_SET: ReadonlySet<number> = new Set();
const QC_PAGE_SIZE = 60;

const minRarities = [
  { value: 0, label: '不限' },
  { value: 4, label: '神器及以上（推荐）' },
  { value: 5, label: '仅神宝' },
] as const;
const preferences = [
  { value: 'both', label: '两者都留（推荐）' },
  { value: 'stars', label: '星号优先' },
  { value: 'quality', label: '品质优先' },
] as const;
const preferenceHints = {
  both: '若命中星号的装备没有最高品质，额外保留最高品质 1 件。',
  stars: '有命中时只留命中的物品，可能清出无星号的神宝。',
  quality: '先选最高品质，再在其中保留命中项。可能清出低品质星号。',
};

function loadRules(scope: string, kind: CleanupKind) {
  try { return readRules(scope, kind); } catch { return initialRules(kind); }
}

const ItemLevel = ({ item }: { item: InventoryItem }) => (
  <span className={`r-text-${Math.min(5, item.rarity)}`}>
    {item.rarity_name} Lv.{item.level}{item.plus_value > 0 && ` +${item.plus_value}`}
  </span>
);

const starText = (item: InventoryItem) => item.effects.filter(e => e.is_star)
  .map(e => `★ ${e.name} ${e.formatted_value}`.trim()).join('　');

const WeaponArts = ({ item }: { item: InventoryItem }) => (
  <span className="qc-weapon-arts">
    <CrucibleTag item={item} />
    {!item.enhanced_martial_art_name && <small>无强化武技</small>}
  </span>
);

const willChangeLock = (row: CleanupRow, staged: ReadonlySet<number>) =>
  row.keep
    ? !row.item.locked && !row.item.has_unknown_fields && !staged.has(row.item.uid)
    : row.item.locked && !row.item.has_unknown_fields;

interface GroupProps {
  locks: Record<number, StagedLock>;
  updating: boolean;
  group: CleanupGroup;
  rows: CleanupRow[];
  keepTab: boolean;
  mergedGraces: boolean;
  byArt: boolean;
  staged: ReadonlySet<number>;
  collapsed: boolean;
  onToggleCollapse: () => void;
  pinned: ReadonlySet<number>;
  excluded: ReadonlySet<number>;
  onFlipRow: (row: CleanupRow) => void;
}

const PreviewGroup = ({
  group, rows, keepTab, mergedGraces, byArt, staged, locks, updating, collapsed, onToggleCollapse, pinned, excluded, onFlipRow,
}: GroupProps) => {
  const { item: first } = group.rows[0];
  const isWeapon = cleanupKind(first) === '武器';
  const keepCount = group.rows.filter(r => r.keep).length;
  const changeCount = rows.filter(r => willChangeLock(r, staged)).length;
  const [open, setOpen] = useState<number>();
  const isMergedGraceGroup = mergedGraces && canMergeCleanupGrace(first);
  const distinctGraces = isMergedGraceGroup
    ? new Set(group.rows.map(r => r.item.grace_name).filter(Boolean)).size
    : 0;
  const tag = isMergedGraceGroup
    ? (distinctGraces > 1 ? `可洗恩宠 · ${distinctGraces}种合并` : `${first.grace_name}（可洗）`)
    : (first.grace_name || first.set_name);
  return (
    <div className="qc-group">
      <button type="button" className="qc-group-title" aria-expanded={!collapsed}
        onClick={onToggleCollapse}>
        <span className="qc-group-heading">
          <b>{first.name}{first.is_crucible && ' · 地狱'}</b>
          {isWeapon && byArt && (first.enhanced_martial_art_name
            ? <Badge tone="gold">强化·{first.enhanced_martial_art_name}</Badge>
            : <small>无强化武技</small>)}
          {tag && <b>· {tag}</b>}
          {first.kind !== 'soul_core' && <Badge>{styleNames[group.style ?? 'unknown']}</Badge>}
          {changeCount > 0 && (
            <Badge tone={keepTab ? 'accent' : 'warning'}>
              {keepTab ? `将锁定 ${changeCount}` : `将解锁 ${changeCount}`}
            </Badge>
          )}
        </span>
        <small>整组留 {keepCount} / 清 {group.rows.length - keepCount}</small>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      {!collapsed && rows.map((row) => {
        const { item, keep, reason, protected: guarded } = row;
        const expanded = open === item.uid;
        const isPinned = pinned.has(item.uid);
        const isExcluded = excluded.has(item.uid);
        const changes = willChangeLock(row, staged);
        const flipLabel = isPinned || isExcluded ? '恢复自动' : keep ? '移至清理' : '移至保留';
        return (
          <div key={item.uid} className="qc-item">
            <div className="qc-row" data-expanded={expanded || undefined} data-unchanged={!changes || undefined}>
              <button type="button" className="qc-summary" aria-expanded={expanded}
                onClick={() => setOpen(expanded ? undefined : item.uid)}>
                <span>
                  <ItemLevel item={item} />
                  <small className="qc-item-meta">
                    <span>{item.location === 'backpack' ? '背包' : '仓库'} #{item.slot_index + 1}</span>
                    {isMergedGraceGroup && item.grace_name && (
                      <span className="affix-grace">{item.grace_name.replace(/的恩宠$/, '')}</span>
                    )}
                    {changes ? (
                      <span className="qc-change-badge" data-action={keep ? 'lock' : 'unlock'}>
                        {keep ? '将锁定' : '将解锁'}
                      </span>
                    ) : locks[item.uid]?.cleanup ? (
                      <span>· {item.locked ? '已暂存锁定' : '已暂存解锁'}</span>
                    ) : (
                      <span>· {item.locked ? '已锁定' : '未锁定'}</span>
                    )}
                  </small>
                </span>
                <span className={isWeapon ? 'qc-weapon-traits' : undefined}>
                  {isWeapon && <WeaponArts item={item} />}
                  <span className="qc-stars">{starText(item) || <small>无星号词条</small>}</span>
                </span>
                <span className={keep ? 'qc-keep' : item.star_count ? 'qc-warn' : ''}>
                  {guarded && <ShieldCheck size={13} />} {reason}
                </span>
                <ChevronRight size={14} />
              </button>
              {!guarded && (
                <Button
                  size="sm"
                  variant={isPinned || isExcluded ? 'secondary' : 'ghost'}
                  className="qc-flip"
                  disabled={updating}
                  title={isPinned ? '恢复自动判定' : isExcluded ? '恢复自动判定' : keep ? '移入待清理' : '移入待保留'}
                  onClick={() => onFlipRow(row)}
                >
                  {flipLabel}
                </Button>
              )}
            </div>
            {expanded && (
              <div className="qc-detail">
                <div className="qc-line">
                  <strong>物品 ID {item.item_id} · {item.category}</strong>
                </div>
                <div className="qc-effects">
                  {item.effects.map(e => (
                    <span key={e.slot} className={e.is_star ? 'qc-stars' : ''}>
                      {e.is_star ? '★ ' : e.is_fixed ? '固有 · ' : ''}
                      <ItemEffectLink effect={e}>{e.name}</ItemEffectLink> {e.formatted_value}
                    </span>
                  ))}
                </div>
                {group.rows.length > 1 && (
                  <>
                    <strong>同组对照 · 含范围外物品</strong>
                    {group.rows.map(r => (
                      <div className="qc-peer" key={r.item.uid} data-current={r.item === item}>
                        <span className={r.keep ? 'qc-keep' : 'qc-warn'}>{r.keep ? '留' : '清'}</span>
                        <span>
                          {r.item.location === 'backpack' ? '背包' : '仓库'} #{r.item.slot_index + 1}
                          {' · '}{r.item.locked ? '已锁' : '未锁'}
                        </span>
                        <ItemLevel item={r.item} />
                        <span>
                          {isWeapon && <WeaponArts item={r.item} />}
                          {r.reason}　<span className="qc-stars">{starText(r.item)}</span>
                        </span>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};

function RuleChanges({added, dropped}: ReturnType<typeof cleanupRuleChanges>) {
  const [count, setCount] = useState(QC_PAGE_SIZE);
  const details = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    setCount(QC_PAGE_SIZE);
    if (details.current) details.current.open = false;
  }, [added, dropped]);
  const total = added.length + dropped.length;
  if (!total) return <span>本分类去留不变</span>;
  return <details ref={details} className="qc-diff">
    <summary>本分类新增保留 {added.length} 件，转入待清理 {dropped.length} 件</summary>
    <div>
      {[...dropped, ...added].slice(0, count).map(({ item, keep, reason }) => (
        <div key={item.uid}>
          <span className={keep ? 'qc-keep' : 'qc-warn'}>{keep ? '新增保留' : '转待清理'}</span>
          {' · '}{item.name} <ItemLevel item={item} /> · {item.location === 'backpack' ? '背包' : '仓库'} #{item.slot_index + 1} · {reason}
        </div>
      ))}
      {count < total && <Button size="sm" onClick={() => setCount(count + QC_PAGE_SIZE)}>加载更多变化</Button>}
    </div>
  </details>;
}

interface TemplateReview extends ReturnType<typeof cleanupRuleChanges> {
  template?: CleanupTemplate;
  rules: CleanupRules;
}

const TemplatePreview = ({ template, added, dropped, locks }: TemplateReview & Pick<QuickCleanupProps, 'locks'>) => {
  const [tab, setTab] = useState(dropped.length ? 'dropped' : 'added');
  const [search, setSearch] = useState('');
  const query = useDeferredValue(search.trim().toLowerCase());
  const [limit, setLimit] = useState(QC_PAGE_SIZE);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const source = tab === 'dropped' ? dropped : added;
    if (!query) return source;
    const terms = query.split(/\s+/);
    return source.filter(({ item, reason }) => {
      const text = [item.name, item.grace_name, item.set_name, item.enhanced_martial_art_name,
        item.crucible_martial_art_name, starText(item), reason].join(' ').toLowerCase();
      return terms.every(term => text.includes(term));
    });
  }, [tab, added, dropped, query]);

  useLayoutEffect(() => {
    setLimit(QC_PAGE_SIZE);
    if (list.current) list.current.scrollTop = 0;
  }, [tab, query]);

  return (
    <section className="qc-results qc-review" aria-label="模板变更预览">
      <strong className="qc-review-title">{template ? `切换到「${template.name}」` : '恢复默认规则'}</strong>
      <div className="qc-line">
        <SegmentedControl
          size="sm"
          ariaLabel="去留变化"
          value={tab}
          onChange={setTab}
          options={[
            { value: 'dropped', label: `转入待清理 (${dropped.length})` },
            { value: 'added', label: `新增保留 (${added.length})` },
          ]}
        />
        <SearchInput size="sm" type="search" autoFocus aria-label="搜索变化装备" placeholder="搜索装备、词条或原因…"
          onKeyDown={e => {
            if (e.key === 'Escape' && search && !e.nativeEvent.isComposing) {
              e.preventDefault();
              setSearch('');
            }
          }}
          value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      <div className="qc-list" ref={list}>
        {rows.slice(0, limit).map(({ item, reason, keep }) => {
          const op = locks[item.uid];
          const stars = starText(item);
          return (
            <div key={item.uid} className="qc-review-row">
              <span className="qc-review-name"><strong>{item.name}</strong> <ItemLevel item={item} /></span>
              <span className="qc-review-location">
                {item.location === 'backpack' ? '背包' : '仓库'} #{item.slot_index + 1} · {op?.cleanup
                  ? (op.locked ? '已暂存锁定' : '已暂存解锁')
                  : (item.locked ? '已锁定' : '未锁定')}
              </span>
              <span className={keep ? 'qc-keep' : 'qc-warn'}>{reason}</span>
              {(item.grace_name || item.set_name || item.is_crucible || item.enhanced_martial_art_name || stars) && (
                <small className="qc-review-traits">
                  {item.grace_name && <span className="affix-grace">{item.grace_name}</span>}
                  {item.set_name && <span>{item.set_name}</span>}
                  <CrucibleTag item={item} />
                  {stars && <span className="qc-stars">{stars}</span>}
                </small>
              )}
            </div>
          );
        })}
        <InfiniteScroll root={list} count={Math.min(limit, rows.length)} hasMore={limit < rows.length}
          rootMargin="240px 0px" onLoadMore={() => setLimit(n => n + QC_PAGE_SIZE)}
          label={`加载更多（已显示 ${limit} / ${rows.length} 件）`} />
        {!rows.length && <p className="qc-empty">{query ? '没有匹配的装备' : '此项没有变化'}</p>}
      </div>
      <small>显示本分类全部去留变化，搜索只影响列表。变化件数与实际锁定、解锁件数可能不同。</small>
    </section>
  );
};

export const QuickCleanupDialog = ({
  items: originals, codex, scope, startKind, nativeSets, nativeEdits, session, locks = {}, transfers = {}, pendingTotal,
  writable, bulkEnabled, onStage, onOpenCommit, onClose,
}: QuickCleanupProps) => {
  const list = useRef<HTMLDivElement>(null);

  const { items, staged, stagedUnlocks, batches, counts } = useMemo(
    () => cleanupInput(originals, locks, transfers), [originals, locks, transfers],
  );
  const [kind, setKind] = useState(startKind);
  const [rules, setRules] = useState(() => loadRules(scope, startKind));
  const [templates, setTemplates] = useState<CleanupTemplate[]>(loadCleanupTemplates);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [review, setReview] = useState<TemplateReview>();
  const [previous, setPrevious] = useState<{rules: CleanupRules; templateId: string | null; groups: CleanupGroup[]}>();
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [saveTargetId, setSaveTargetId] = useState<string>('');
  const [saveTplName, setSaveTplName] = useState('');
  const templateDetailsRef = useRef<HTMLDetailsElement>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [style, setStyle] = useState<'samurai' | 'ninja' | 'unknown' | ''>('');
  const [part, setPart] = useState('');
  const [location, setLocation] = useState('');
  const [search, setSearch] = useState('');
  const [keepTab, setKeepTab] = useState(false);
  const [riskOnly, setRiskOnly] = useState(false);
  const [changesOnly, setChangesOnly] = useState(false);
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());
  const [visibleRowBudget, setVisibleRowBudget] = useState(QC_PAGE_SIZE);
  const [pinned, setPinned] = useState(() => new Set([...batches.values()].flatMap(b => [...b.pinned])));
  const [excluded, setExcluded] = useState(() => new Set([...batches.values()].flatMap(b => [...b.excluded])));
  const [stageFeedback, setStageFeedback] = useState('');
  const getStyle = useEquipmentStyle(items, nativeSets);
  const references = useMemo(() => cleanupReferences(scope, nativeEdits, session, items), [scope, nativeEdits, session, items]);

  // 本次弹窗内改规则可能令暂存归零，仍要支持撤回调整。关闭弹窗后不保留空范围。
  const emptyBatches = useRef(new Map<CleanupKind, CleanupBatch>());
  const activeBatch = counts.has(kind) || emptyBatches.current.has(kind);
  const outdated = useMemo(() => references
    ? outdatedCleanupKinds(scope, originals, locks, transfers, { references, getStyle })
    : new Set(counts.keys()), [scope, originals, locks, transfers, references, getStyle, counts]);
  const needsUpdate = outdated.has(kind);
  const syncBatch = (next: CleanupRules, keepIds = pinned, clearIds = excluded, stage?: CleanupRequest['stage']) => {
    if (!stage && !activeBatch) return true;
    const result = writable && onStage({
      kind, rules: next, pinned: keepIds, excluded: clearIds, stage, emptyBatch: emptyBatches.current.get(kind),
    });
    if (!result) {
      setStageFeedback('未更新暂存，请核对存档与配装引用。');
      return false;
    }
    if (result.lock || result.unlock) emptyBatches.current.delete(kind);
    else emptyBatches.current.set(kind, result.batch);
    setStageFeedback(`${kind}已更新暂存，锁定 ${result.lock} 件、解锁 ${result.unlock} 件。确认写入后生效。`);
    return true;
  };

  const persistRules = (next: CleanupRules) => {
    if (!syncBatch(next)) return false;
    setPrevious(undefined);
    setReview(undefined);
    setRules(next);
    try {
      localStorage.setItem(rulesKey(scope, kind), JSON.stringify(next));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
    return true;
  };

  const update = (patch: Partial<CleanupRules>) => {
    const next = normalizeCleanupRules({ ...rules, ...patch });
    if (JSON.stringify(next) === JSON.stringify(rules)) return;
    applyRules(next, null);
  };

  const applyRules = (next: CleanupRules, templateId: string | null) => {
    if (!persistRules(next)) return;
    setSelectedTemplateId(templateId);
    setPrevious({rules, templateId: selectedTemplateId, groups: currentGroups()});
  };

  const kindTemplates = useMemo(
    () => templates.filter(t => t.kind === kind),
    [templates, kind],
  );

  const openSaveTemplate = () => {
    const active = kindTemplates.find(t => t.id === selectedTemplateId);
    setSaveTargetId(active ? active.id : '');
    setSaveTplName(active ? active.name : '');
    setShowSaveTemplate(true);
  };

  const handleSaveTemplate = () => {
    const clean = saveTplName.trim();
    if (!clean) return;
    const { list, saved } = upsertCleanupTemplate(templates, {
      id: saveTargetId || undefined,
      name: clean,
      kind,
      rules,
    });
    if (!saveCleanupTemplates(list)) {
      setSaveFailed(true);
      return;
    }
    setSaveFailed(false);
    setPrevious(undefined);
    setTemplates(list);
    setSelectedTemplateId(saved.id);
    setShowSaveTemplate(false);
    if (templateDetailsRef.current) templateDetailsRef.current.open = true;
  };

  const selectTemplate = (template?: CleanupTemplate) => {
    const next = template ? template.rules : initialRules(kind);
    setShowSaveTemplate(false);
    if (activeBatch) {
      const { added, dropped } = cleanupRuleChanges(currentGroups(), planCleanup(inventory, next, {
        getStyle, references: references ?? new Map(), staged, pinned, excluded,
      }));
      if (added.length || dropped.length) {
        setStageFeedback('');
        setReview({ template, rules: next, added, dropped });
        return;
      }
    }
    applyRules(next, template?.id ?? null);
  };

  const handleDeleteTemplate = (id: string) => {
    setPrevious(undefined);
    setReview(undefined);
    const next = deleteCleanupTemplate(templates, id);
    if (!saveCleanupTemplates(next)) {
      setSaveFailed(true);
      return;
    }
    setSaveFailed(false);
    setTemplates(next);
    if (selectedTemplateId === id) setSelectedTemplateId(null);
    if (saveTargetId === id) setSaveTargetId('');
  };

  const changeKind = (next: CleanupKind) => {
    if (kind === next) return;
    setKind(next);
    setStageFeedback('');
    setPrevious(undefined);
    setReview(undefined);
    setRiskOnly(false);
    setRules(loadRules(scope, next));
    setSelectedTemplateId(null);
    setShowSaveTemplate(false);
    setPart('');
    setStyle('');
    setLocation('');
    setSearch('');
    setKeepTab(false);
    setCollapsedKeys(new Set());
  };

  const flipRow = (row: CleanupRow) => {
    if (row.protected) return;
    setPrevious(undefined);
    setReview(undefined);
    const uid = row.item.uid;
    const keepIds = new Set(pinned);
    const clearIds = new Set(excluded);
    if (!keepIds.delete(uid) && !clearIds.delete(uid)) {
      (row.keep ? clearIds : keepIds).add(uid);
    }
    if (syncBatch(rules, keepIds, clearIds)) {
      setPinned(keepIds);
      setExcluded(clearIds);
    }
  };

  const kindCounts = useMemo(() => {
    const counts: Record<CleanupKind, number> = { 饰品: 0, 防具: 0, 武器: 0, 魂核: 0 };
    for (const item of items) {
      const k = cleanupKind(item);
      if (k) counts[k]++;
    }
    return counts;
  }, [items]);

  const categoryItems = useMemo(() => items.filter(i => cleanupKind(i) === kind), [items, kind]);
  const inventory = useMemo(() => categoryItems.filter(i => !stagedUnlocks.has(i.uid)), [categoryItems, stagedUnlocks]);
  const bases = useMemo(() => baseOptions(inventory, getStyle), [inventory, getStyle]);
  const parts = useMemo(() => kind === '防具'
    ? ['头盔', '胸甲', '护手', '腿甲', '足具'].filter(p => inventory.some(i => i.category === p))
    : weaponCategories(inventory), [kind, inventory]);
  const starOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of inventory) {
      const seen = new Set<string>();
      for (const e of item.effects) {
        if (e.is_star) seen.add(e.name);
      }
      for (const name of seen) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({ value: name, label: name, hint: `${n} 件` }));
  }, [inventory]);

  const enhancedArtOptions = useMemo(
    () =>
      kind === '武器'
        ? buildEnhancedArtOptions(inventory, codex?.enhanced_martial_arts, {
            style: style === 'unknown' ? '' : style,
            weaponCategory: part,
          })
        : [],
    [inventory, kind, codex?.enhanced_martial_arts, style, part],
  );

  // Defer heavy re-planning & preview filtering so radio/select/tab clicks repaint immediately
  const deferredRules = useDeferredValue(rules);
  const deferredSearch = useDeferredValue(search);
  const deferredStyle = useDeferredValue(style);
  const deferredPart = useDeferredValue(part);
  const deferredLocation = useDeferredValue(location);
  const deferredKeepTab = useDeferredValue(keepTab);
  const deferredChangesOnly = useDeferredValue(changesOnly);
  const deferredRiskOnly = useDeferredValue(riskOnly);
  const isUpdatingPreview =
    deferredRules !== rules ||
    deferredSearch !== search ||
    deferredStyle !== style ||
    deferredPart !== part ||
    deferredLocation !== location ||
    deferredKeepTab !== keepTab ||
    deferredChangesOnly !== changesOnly ||
    deferredRiskOnly !== riskOnly;

  // 排序和去重使用原锁态，列表与操作数显示已暂存后的锁态。
  const displayGroups = (source: CleanupGroup[]) => source.map(group => ({
    ...group,
    rows: group.rows.map(row => {
      const op = locks[row.item.uid];
      return op?.cleanup ? { ...row, item: { ...row.item, locked: op.locked } } : row;
    }),
  }));
  const baseGroups = useMemo(() => displayGroups(planCleanup(inventory, deferredRules, {
    getStyle, references: references ?? new Map(), staged, pinned: EMPTY_UID_SET, excluded: EMPTY_UID_SET,
  })), [inventory, deferredRules, getStyle, references, staged, locks]);

  const groups = useMemo(() => {
    if (pinned.size === 0 && excluded.size === 0) return baseGroups;
    return displayGroups(planCleanup(inventory, deferredRules, {
      getStyle, references: references ?? new Map(), staged, pinned, excluded,
    }));
  }, [baseGroups, inventory, deferredRules, getStyle, references, staged, pinned, excluded, locks]);

  const currentGroups = () => deferredRules === rules ? groups : planCleanup(inventory, rules, {
    getStyle, references: references ?? new Map(), staged, pinned, excluded,
  });
  const changes = useMemo(() => previous && deferredRules === rules
    ? cleanupRuleChanges(previous.groups, groups) : null, [previous, deferredRules, rules, groups]);

  const filterGroups = (source: CleanupGroup[]) => {
    const terms = deferredSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return source.flatMap(group => {
      if (deferredStyle === 'unknown' && group.style !== null) return [];
      if ((deferredStyle === 'samurai' || deferredStyle === 'ninja') && !matchesStyle(group.style, deferredStyle)) return [];
      const rows = group.rows.filter(({ item }) => {
        if (deferredPart && item.category !== deferredPart) return false;
        if (deferredLocation && item.location !== deferredLocation) return false;
        if (!terms.length) return true;
        const fields = [
          item.name,
          item.grace_name ?? '',
          item.set_name ?? '',
          item.enhanced_martial_art_name ?? '',
          item.crucible_martial_art_name ?? '',
          ...item.effects.filter(e => e.is_star).map(e => e.name),
        ].join(' ').toLowerCase();
        return terms.every(term => fields.includes(term));
      });
      return rows.length ? [{ group, rows }] : [];
    });
  };

  // Compute group order from the base plan (without manual pin/exclude flips) so
  // clicking「移至保留」or「移至清理」never reshuffles groups under the user's cursor.
  const stableGroupRank = useMemo(() => {
    const basePreview = filterGroups(baseGroups);
    const ranked = basePreview
      .map(({ group, rows }) => ({
        group,
        rows: rows.filter(r => r.keep === deferredKeepTab && (!deferredChangesOnly || willChangeLock(r, staged))),
      }))
      .sort((a, b) => {
        if (!deferredKeepTab) {
          const aRiskyUnlock = a.rows.filter(r => r.item.locked && (r.item.star_count > 0 || r.item.rarity === 5)).length;
          const bRiskyUnlock = b.rows.filter(r => r.item.locked && (r.item.star_count > 0 || r.item.rarity === 5)).length;
          if (bRiskyUnlock !== aRiskyUnlock) return bRiskyUnlock - aRiskyUnlock;
          const aUnlock = a.rows.filter(r => r.item.locked).length;
          const bUnlock = b.rows.filter(r => r.item.locked).length;
          if (bUnlock !== aUnlock) return bUnlock - aUnlock;
        } else {
          const aLock = a.rows.filter(r => willChangeLock(r, staged)).length;
          const bLock = b.rows.filter(r => willChangeLock(r, staged)).length;
          if (bLock !== aLock) return bLock - aLock;
        }
        return b.group.rows.length - a.group.rows.length || a.group.key.localeCompare(b.group.key);
      });
    return new Map(ranked.map((entry, idx) => [entry.group.key, idx]));
  }, [baseGroups, deferredStyle, deferredSearch, deferredPart, deferredLocation, deferredKeepTab, deferredChangesOnly, staged]);

  const preview = useMemo(
    () => filterGroups(groups),
    [groups, deferredStyle, deferredSearch, deferredPart, deferredLocation],
  );

  useLayoutEffect(() => {
    setVisibleRowBudget(QC_PAGE_SIZE);
    if (list.current) list.current.scrollTop = 0;
  }, [kind, deferredRules, deferredStyle, deferredSearch, deferredPart, deferredLocation, deferredKeepTab, deferredChangesOnly, deferredRiskOnly]);

  const { risk, unguarded } = useMemo(() => {
    const nextRisk = new Set<number>();
    const nextUnguarded = new Map<number, InventoryItem | undefined>();
    for (const { group, rows } of preview) {
      const kept = group.rows.filter(r => r.keep);
      const hasLocked = kept.find(r => r.item.locked)?.item;
      const replacementItem = rows.find(r => r.keep && !r.item.has_unknown_fields && !staged.has(r.item.uid))?.item;
      for (const r of rows) {
        if (r.keep) continue;
        const i = r.item;
        if (!hasLocked || i.rarity === 5 || i.star_count || i.enhanced_martial_art_name || i.plus_value >= 40) nextRisk.add(i.uid);
        if (!hasLocked && kept.length && i.locked) nextUnguarded.set(i.uid, replacementItem);
      }
    }
    return { risk: nextRisk, unguarded: nextUnguarded };
  }, [preview, staged]);

  // 风险筛选仅作视图查看，不缩小底部批量执行的范围。
  const visible = useMemo(() => preview.flatMap(g => g.rows), [preview]);
  const keep = useMemo(() => visible.filter(r => r.keep), [visible]);
  const clear = useMemo(() => visible.filter(r => !r.keep), [visible]);
  const lock = useMemo(
    () => keep.map(r => r.item).filter(i => !i.locked && !i.has_unknown_fields && !staged.has(i.uid)),
    [keep, staged],
  );
  const locked = useMemo(
    () => clear.map(r => r.item).filter(i => i.locked && !i.has_unknown_fields),
    [clear],
  );
  const unlockBlocked = !bulkEnabled || !references || items.some(item =>
    item.location !== 'scrolls' && stagedUnlocks.has(item.uid) && bulkUnlockProtection(item, references));
  const unlock = unlockBlocked ? [] : locked;
  const risky = useMemo(() => clear.filter(r => risk.has(r.item.uid)).length, [clear, risk]);
  const pendingPairs = useMemo(() => locked.filter(i => unguarded.has(i.uid)), [locked, unguarded]);
  const inRangeLockUids = useMemo(() => new Set(lock.map(i => i.uid)), [lock]);
  const safeAllUnlockTargets = useMemo(
    () => unlock.filter(i => {
      if (!unguarded.has(i.uid)) return true;
      const replacementItem = unguarded.get(i.uid);
      return Boolean(replacementItem && inRangeLockUids.has(replacementItem.uid));
    }),
    [unlock, unguarded, inRangeLockUids],
  );
  const outOfRangeSkippedCount = useMemo(
    () => unlock.length - safeAllUnlockTargets.length,
    [unlock.length, safeAllUnlockTargets.length],
  );

  useEffect(() => {
    if (riskOnly && risky === 0) setRiskOnly(false);
  }, [riskOnly, risky]);

  const shown = useMemo(() => {
    const listGroups = preview
      .map(({ group, rows }) => ({
        group,
        rows: rows.filter(
          r =>
            r.keep === deferredKeepTab &&
            (!deferredRiskOnly || deferredKeepTab || risk.has(r.item.uid)) &&
            (!deferredChangesOnly || willChangeLock(r, staged)),
        ),
      }))
      .filter(g => g.rows.length > 0);
    return listGroups.sort((a, b) => {
      const ra = stableGroupRank.get(a.group.key) ?? Number.MAX_SAFE_INTEGER;
      const rb = stableGroupRank.get(b.group.key) ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return b.group.rows.length - a.group.rows.length || a.group.key.localeCompare(b.group.key);
    });
  }, [preview, deferredKeepTab, deferredRiskOnly, risk, deferredChangesOnly, staged, stableGroupRank]);

  const totalShownRows = useMemo(() => shown.reduce((sum, g) => sum + g.rows.length, 0), [shown]);

  const { pagedGroups, displayedRows, hasMoreRows } = useMemo(() => {
    const result: { group: CleanupGroup; rows: CleanupRow[]; truncatedCount: number }[] = [];
    let usedUnits = 0;
    let shownItemRows = 0;
    for (const entry of shown) {
      if (usedUnits >= visibleRowBudget) break;
      const collapsed = collapsedKeys.has(entry.group.key);
      if (collapsed) {
        result.push({ group: entry.group, rows: entry.rows, truncatedCount: 0 });
        usedUnits += 1;
        shownItemRows += entry.rows.length;
        continue;
      }
      const remaining = Math.max(1, visibleRowBudget - usedUnits);
      const sliced = entry.rows.slice(0, remaining);
      result.push({
        group: entry.group,
        rows: sliced,
        truncatedCount: entry.rows.length - sliced.length,
      });
      usedUnits += sliced.length;
      shownItemRows += sliced.length;
    }
    return {
      pagedGroups: result,
      displayedRows: shownItemRows,
      hasMoreRows: shownItemRows < totalShownRows,
    };
  }, [shown, visibleRowBudget, collapsedKeys, totalShownRows]);

  const allCollapsed = shown.length > 0 && shown.every(({ group }) => collapsedKeys.has(group.key));
  const toggleAllCollapse = () => {
    setCollapsedKeys(allCollapsed ? new Set() : new Set(shown.map(({ group }) => group.key)));
  };
  const toggleGroupCollapse = (key: string) => {
    setCollapsedKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const hasRangeFilter = Boolean(changesOnly || riskOnly || style || part || location || search.trim());
  const resetRange = () => {
    setChangesOnly(false);
    setRiskOnly(false);
    setStyle('');
    setPart('');
    setLocation('');
    setSearch('');
  };

  const { canSkipFallback, skipFallback: skipFallbackActive, enhancedArtFilterActive, includeStars } = cleanupTargets(rules);
  const filterByArt = kind === '武器' && enhancedArtFilterActive;

  const advancedSummary = useMemo(() => {
    const parts: string[] = [];
    if (rules.limit > 0) parts.push(`每组≤${rules.limit}件`);
    if (rules.preference === 'stars') parts.push('星号优先');
    else if (rules.preference === 'quality') parts.push('品质优先');
    if (rules.keepPlus) parts.push(`＋值≥${rules.keepPlus}`);
    if (rules.keepBases?.length) parts.push(`指定基底 ${rules.keepBases.length}`);
    if (kind === '武器' && rules.byArt) parts.push('按武技分留');
    if (rules.starMode === 'exclude' && rules.excludedStars.length && rules.excludeStrict) parts.push('含忽略星号整件清理');
    if (rules.keepTradeoffs === false) parts.push('单一排序去重');
    return parts.length ? parts.join(' · ') : '默认';
  }, [rules, kind]);

  const manualCount = categoryItems.filter(i => pinned.has(i.uid) || excluded.has(i.uid)).length;
  const activeChangeCount = keepTab ? lock.length : locked.length;
  const blocked = !!review || isUpdatingPreview || !writable || !references;
  const canLock = lock.length > 0;
  const canUnlock = safeAllUnlockTargets.length > 0;
  const hasStageAction = canLock || canUnlock;
  const viewFiltered = riskOnly || changesOnly;
  const stage = (mode: 'all' | 'lock') => {
    if (blocked) return;
    if (syncBatch(rules, pinned, excluded, { uids: visible.map(r => r.item.uid), mode })) {
      setPrevious(undefined);
    }
  };

  return (
    <Dialog open hideCloseButton className="panel quick-cleanup" onClose={review ? () => setReview(undefined) : onClose} ariaLabel="快速清理">
      <header className="qc-line">
        <h2 id="cleanup-title">快速清理</h2>
        <SegmentedControl
          size="sm"
          ariaLabel="快速清理分类"
          value={kind}
          onChange={changeKind}
          options={cleanupKinds.map(value => ({
            value,
            disabled: !!review && value !== kind,
            icon: counts.has(value) && !outdated.has(value) && <Check size={12} className="qc-kind-done" aria-label="已暂存" />,
            label: value + ' (' + kindCounts[value] + ')' + (outdated.has(value) ? ' 待更新' : ''),
          }))}
        />
        <Button size="sm" variant="ghost" aria-label="关闭快速清理" onClick={onClose}><X size={16} /></Button>
      </header>
      <div className="qc-body">
        <aside className="qc-rules" inert={!!review}>
          {kindTemplates.length > 0 && (
            <details className="quiet-details template-list qc-template-list" ref={templateDetailsRef} open>
              <summary>
                <span>规则模板（{kindTemplates.length}）</span>
                <ChevronDown size={13} />
              </summary>
              {kindTemplates.map((tpl) => {
                const selected = tpl.id === selectedTemplateId;
                return (
                  <div key={tpl.id} className="template-row" data-selected={selected}>
                    <span title={`${tpl.name}：${describeCleanupRules(tpl.rules)}`}>
                      <Checkbox
                        size="sm"
                        checked={selected}
                        onChange={() => selectTemplate(selected ? undefined : tpl)}
                        label={tpl.name}
                      />
                    </span>
                    <Button
                      iconOnly
                      size="xs"
                      variant="danger-ghost"
                      onClick={() => handleDeleteTemplate(tpl.id)}
                      aria-label={`删除规则模板 ${tpl.name}`}
                    >
                      <Trash2 size={13} />
                    </Button>
                  </div>
                );
              })}
            </details>
          )}
          <div className="qc-line">
            <strong>保留规则</strong>
            <div className="qc-rules-head-actions">
              <Button size="sm" onClick={openSaveTemplate}>
                存为模板
              </Button>
              <Button size="sm" variant="ghost" onClick={() => selectTemplate()}>
                <RotateCcw size={12} /> 恢复默认
              </Button>
            </div>
          </div>
          {showSaveTemplate && (
            <div className="qc-save-tpl-box">
              {kindTemplates.length > 0 && (
                <Select<string>
                  label="保存到"
                  value={saveTargetId}
                  options={[
                    { value: '', label: '另存为新模板' },
                    ...kindTemplates.map(t => ({ value: t.id, label: `覆盖：${t.name}` })),
                  ]}
                  onChange={(id) => {
                    setSaveTargetId(id);
                    const found = kindTemplates.find(t => t.id === id);
                    if (found) setSaveTplName(found.name);
                  }}
                />
              )}
              <label className="air-field">
                <span className="air-field__label">模板名称（{kind}）</span>
                <Input
                  size="sm"
                  type="text"
                  autoFocus
                  placeholder="如：日常清理"
                  value={saveTplName}
                  onChange={e => setSaveTplName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') handleSaveTemplate();
                    if (e.key === 'Escape') setShowSaveTemplate(false);
                  }}
                />
              </label>
              <small>{describeCleanupRules(rules)}</small>
              <div className="qc-save-tpl-actions">
                <Button size="sm" variant="ghost" onClick={() => setShowSaveTemplate(false)}>
                  取消
                </Button>
                <Button size="sm" variant="primary" disabled={!saveTplName.trim()} onClick={handleSaveTemplate}>
                  {saveTargetId ? '确认覆盖' : '保存模板'}
                </Button>
              </div>
            </div>
          )}
          <small>
            {kind === '饰品' ? '按职业、物品 ID 和恩宠分组。'
              : kind === '魂核' ? '同种魂核为一组。'
              : rules.mergeTemperableGraces
                ? '32 种已知可洗恩宠按同型号合并去重，固定套装、不可洗或待核对恩宠与地狱武器单算。'
                : '按职业、型号、恩宠或套装分组，地狱武器单算。'}
            {skipFallbackActive ? '整组都没有指定星号时，可以一件不留。' : '每组从通过筛选的物品中至少保留 1 件。'}
          </small>
          <Select<number> label="最低保留品质" value={rules.minRarity}
            options={minRarities} onChange={minRarity => update({ minRarity })} />
          {(kind === '武器' || kind === '防具') && (
            <span title="武器/防具上的 32 种已知可洗恩宠可去锻造铺洗换，勾选后合并按同型号去重；固定套装、不可洗及待核对恩宠仍单独分组">
              <Checkbox
                size="sm"
                checked={Boolean(rules.mergeTemperableGraces)}
                onChange={checked => update({ mergeTemperableGraces: checked })}
                label="合并可洗恩宠（按同型号去重）"
              />
            </span>
          )}
          {kind === '武器' && (
            <>
              <div className="qc-star-mode">
                <strong>神宝强化武技</strong>
                <Radio
                  size="sm"
                  name="enhancedArtMode"
                  checked={(rules.enhancedArtMode ?? 'any') === 'any'}
                  onChange={() => update({ enhancedArtMode: 'any' })}
                  label="不限（含无强化武技武器）"
                />
                <Radio
                  size="sm"
                  name="enhancedArtMode"
                  checked={rules.enhancedArtMode === 'has'}
                  onChange={() => update({ enhancedArtMode: 'has' })}
                  label="有强化武技的武器"
                />
                <Radio
                  size="sm"
                  name="enhancedArtMode"
                  checked={rules.enhancedArtMode === 'include'}
                  onChange={() => update({ enhancedArtMode: 'include' })}
                  label="指定强化武技"
                />
              </div>
              {rules.enhancedArtMode === 'include' && (
                <>
                  <MultiSelectCombobox
                    label="保留强化武技白名单"
                    options={enhancedArtOptions}
                    selected={rules.enhancedArts ?? []}
                    placeholder="搜索强化武技…"
                    emptyLabel="当前库存武器无强化武技"
                    onSelectedChange={(enhancedArts) => update({ enhancedArts })}
                  />
                  {(rules.enhancedArts?.length ?? 0) === 0 && (
                    <small>未选武技，暂不按强化武技过滤。</small>
                  )}
                </>
              )}
              {filterByArt && !includeStars.length && (
                <small>不符合武技要求的武器即使有独特星号，也会列入待清理。受保护或另行指定保留的除外。</small>
              )}
            </>
          )}
          <div className="qc-star-mode">
            <strong>星号词条</strong>
            <Radio
              size="sm"
              name="stars"
              checked={rules.starMode === 'any'}
              onChange={() => update({ starMode: 'any' })}
              label="匹配任意星号词条"
            />
            <Radio
              size="sm"
              name="stars"
              checked={rules.starMode === 'include'}
              onChange={() => update({ starMode: 'include' })}
              label="指定要保留的星号词条"
            />
            <Radio
              size="sm"
              name="stars"
              checked={rules.starMode === 'exclude'}
              onChange={() => update({ starMode: 'exclude' })}
              label="忽略这些星号"
            />
          </div>
          {rules.starMode === 'include' && (
            <>
              <MultiSelectCombobox label="保留星号白名单" options={starOptions} selected={rules.stars}
                placeholder="搜索星号词条…" onSelectedChange={stars => update({ stars })} />
              {rules.stars.length === 0 ? <small>未选词条，暂按任意星号匹配。</small> : (
                <>
                  <StarPriorityList
                    items={rules.stars}
                    onChange={stars => update({ stars })}
                    ariaLabel="星号词条优先级顺序"
                    rankStyle="dot"
                  />
                  <small>
                    含任一所选星号即可参与留样{rules.stars.length > 1 ? '，可拖拽调整顺位' : ''}。{rules.limit === 0 && rules.stars.length > 1 ? '设保留上限时按此顺位优先。' : ''}
                  </small>
                </>
              )}
            </>
          )}
          {rules.starMode === 'exclude' && (
            <>
              <MultiSelectCombobox label="忽略的星号列表" options={starOptions} selected={rules.excludedStars}
                placeholder="搜索星号词条…" onSelectedChange={excludedStars => update({ excludedStars })} />
              {rules.excludedStars.length === 0 ? <small>未选词条，暂按任意星号匹配。</small> : (
                <>
                  <div className="qc-priority-list" aria-label="忽略的星号词条">
                    {rules.excludedStars.map((name) => (
                      <div key={name} className="qc-priority-item">
                        <span className="qc-priority-name" title={name}>{name}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          aria-label={`移除 ${name}`}
                          onClick={() => update({ excludedStars: rules.excludedStars.filter(s => s !== name) })}
                        >
                          <X size={11} />
                        </Button>
                      </div>
                    ))}
                  </div>
                  <small>{rules.excludeStrict
                    ? '含任一忽略星号的物品会整件列入待清理，即使还有其他星号。'
                    : '只跳过这些星号。其他星号仍会参与留样，物品也可按组保留。'}</small>
                </>
              )}
            </>
          )}
          {filterByArt && includeStars.length > 0 && (
            <div className="qc-star-mode">
              <strong>武技与指定星号关系</strong>
              <SegmentedControl
                size="sm"
                ariaLabel="武技与指定星号关系"
                value={rules.combination}
                onChange={combination => update({ combination })}
                options={[
                  { value: 'filter', label: '先筛武技' },
                  { value: 'either', label: '满足任一' },
                  { value: 'both', label: '同时满足' },
                ]}
              />
              <small>{rules.combination === 'either'
                ? '符合武技要求，或含任一指定星号，都可以参与留样。'
                : rules.combination === 'both'
                  ? '必须符合武技要求，并且含至少一个指定星号。'
                  : '先排除不符合武技要求的武器，再从剩下的武器中优先保留带指定星号的。'}</small>
            </div>
          )}
          {canSkipFallback && (
            <div>
              <Checkbox
                size="sm"
                checked={skipFallbackActive}
                onChange={checked => update({ skipFallback: checked })}
                label="只留带指定星号的物品"
              />
              <small>勾选后，没有指定星号的物品即使是组内唯一一件或品质最高，也不会额外保留。</small>
            </div>
          )}
          <details className="quiet-details qc-advanced">
            <summary>
              <span>高级规则</span>
              <span className="qc-advanced-summary" title={advancedSummary}>{advancedSummary}</span>
              <ChevronDown size={13} className="disclosure-chevron" aria-hidden="true" />
            </summary>
            <div className="qc-advanced-body">
              <Select<number> label="每组星号保留上限" value={rules.limit}
                options={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => ({ value: n, label: n ? `${n} 件` : '不限' }))}
                onChange={limit => update({ limit })} />
              <Select<CleanupRules['preference']> label="星号与高品质冲突时" value={rules.preference}
                options={preferences} onChange={preference => update({ preference })} />
              <small>
                {preferenceHints[rules.preference]}
                {skipFallbackActive && rules.preference === 'both' ? '（已选「只留带指定星号的物品」，不额外保留没有指定星号的高品质物品。）' : ''}
              </small>
              <label className="qc-inline-number">
                <span>高＋值素材保底：＋值 ≥</span>
                <Input
                  size="sm"
                  type="number"
                  min="1"
                  placeholder="不限"
                  value={rules.keepPlus ?? ''}
                  onChange={e => update({ keepPlus: Math.max(0, Math.trunc(+e.target.value)) || undefined })}
                />
              </label>
              <MultiSelectCombobox label="保留指定基底" missingLabel="暂无此基底" options={bases} selected={rules.keepBases ?? []}
                onSelectedChange={keepBases => update({ keepBases })}
                placeholder="匹配的装备全部保留" emptyLabel="无匹配基底" />
              {kind === '武器' && (
                <Checkbox
                  size="sm"
                  checked={!!rules.byArt}
                  onChange={checked => update({ byArt: checked })}
                  label="不同强化武技分别留样"
                />
              )}
              {rules.starMode === 'exclude' && rules.excludedStars.length > 0 && (
                <Checkbox
                  size="sm"
                  checked={rules.excludeStrict}
                  onChange={checked => update({ excludeStrict: checked })}
                  label="带忽略星号的整件列入待清理"
                />
              )}
              {rules.keepTradeoffs === false && (
                <Checkbox
                  size="sm"
                  checked={false}
                  onChange={() => update({ keepTradeoffs: true })}
                  label="同星号各有优势时都留（旧模板已关闭，勾选恢复默认）"
                />
              )}
            </div>
          </details>
          <small><ShieldCheck size={13} /> 自动保护穿戴、阴阳箱、战斗准备、本地配装、备料、已暂存与待核对物品。手动保留、高＋值和指定基底保留仍有效。</small>
          {saveFailed && <small role="alert">规则未能保存，关闭后可能丢失。</small>}
        </aside>

        {review && <TemplatePreview {...review} locks={locks} />}
        <section className="qc-results" hidden={!!review}>
          {previous && changes && <div className="qc-line qc-rule-change">
            <span>上次调整</span>
            <RuleChanges {...changes} />
            <Button
              size="sm"
              onClick={() => {
                if (persistRules(previous.rules)) setSelectedTemplateId(previous.templateId);
              }}
            ><RotateCcw size={12} /> 撤回调整</Button>
          </div>}
          <div className="qc-range">
            {kind !== '魂核' && (
              <Select<typeof style> label="" placeholder="职业" value={style} onChange={setStyle}
                options={[{ value: '', label: '全部职业' }, { value: 'samurai', label: '武士' },
                  { value: 'ninja', label: '忍者' }, { value: 'unknown', label: '风格待核对' }]} />
            )}
            {(kind === '武器' || kind === '防具') && (
              <Select<string> label="" placeholder="装备类型" value={part} onChange={setPart}
                options={[{ value: '', label: kind === '武器' ? '全部武器' : '全部部位' },
                  ...parts.map(value => ({ value, label: value }))]} />
            )}
            <Select<string> label="" placeholder="物品位置" value={location} onChange={setLocation}
              options={[{ value: '', label: '背包和仓库' }, { value: 'backpack', label: '背包' },
                { value: 'storehouse', label: '仓库' }]} />
            <SearchInput
              size="sm"
              type="search"
              aria-label="搜索清理范围"
              placeholder={`搜索${kind}…`}
              title={
                kind === '魂核'
                  ? '可搜魂核或星号词条'
                  : kind === '武器'
                    ? '可搜名称、恩宠、强化武技或星号词条'
                    : '可搜名称、恩宠、套装或星号词条'
              }
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
            {hasRangeFilter && (
              <Button size="sm" variant="ghost" onClick={resetRange}>
                重置
              </Button>
            )}
          </div>
          <div className="qc-line">
            <SegmentedControl
              size="sm"
              ariaLabel="去留分类"
              value={keepTab ? 'keep' : 'clear'}
              onChange={value => {
                if (value === 'keep') setRiskOnly(false);
                setKeepTab(value === 'keep');
              }}
              options={[
                { value: 'clear', label: '待清理 (' + clear.length + ')' },
                { value: 'keep', label: '待保留 (' + keep.length + ')' },
              ]}
            />
            <div className="qc-toolbar-right">
              <Checkbox
                size="sm"
                checked={changesOnly}
                onChange={setChangesOnly}
                label={<span>仅看需变更 ({activeChangeCount})</span>}
              />
              {!keepTab && (risky > 0 || riskOnly) && (
                <span title="仅用于筛选查看神宝、星号、强化武技或高＋值等高价值物品，不改变底部暂存范围">
                  <Checkbox
                    size="sm"
                    checked={riskOnly}
                    onChange={setRiskOnly}
                    label={<span>仅看需核对 ({risky})</span>}
                  />
                </span>
              )}
              {shown.length > 0 && (
                <Button size="sm" variant="ghost" onClick={toggleAllCollapse}>
                  {allCollapsed ? '全部展开' : '全部折叠'}
                </Button>
              )}
              {manualCount > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setPrevious(undefined);
                    setReview(undefined);
                    const keepIds = new Set(pinned);
                    const clearIds = new Set(excluded);
                    for (const item of categoryItems) {
                      keepIds.delete(item.uid);
                      clearIds.delete(item.uid);
                    }
                    if (syncBatch(rules, keepIds, clearIds)) {
                      setPinned(keepIds);
                      setExcluded(clearIds);
                    }
                  }}
                >
                  重置微调 ({manualCount})
                </Button>
              )}
            </div>
          </div>
          <div ref={list} className="qc-list" style={isUpdatingPreview ? { opacity: 0.72 } : undefined}>
            {pagedGroups.map(({ group, rows, truncatedCount }) => (
              <div key={group.key}>
                <PreviewGroup
                  locks={locks}
                  updating={isUpdatingPreview || !!review}
                  group={group}
                  rows={rows}
                  keepTab={deferredKeepTab}
                  mergedGraces={Boolean(deferredRules.mergeTemperableGraces)}
                  byArt={!!deferredRules.byArt}
                  staged={staged}
                  collapsed={collapsedKeys.has(group.key)}
                  onToggleCollapse={() => toggleGroupCollapse(group.key)}
                  pinned={pinned}
                  excluded={excluded}
                  onFlipRow={flipRow}
                />
                {truncatedCount > 0 && (
                  <div className="qc-group-more">
                    该组还有 {truncatedCount} 件，继续向下滚动自动加载
                  </div>
                )}
              </div>
            ))}
            <InfiniteScroll root={list} count={displayedRows} hasMore={hasMoreRows} rootMargin="240px 0px"
              label={`加载更多（已显示 ${displayedRows} / ${totalShownRows} 件）`}
              onLoadMore={() => setVisibleRowBudget(prev => prev + QC_PAGE_SIZE)} />
            {!hasMoreRows && totalShownRows > QC_PAGE_SIZE && (
              <div className="list-load-more list-load-end">
                已显示全部 {totalShownRows} 件
              </div>
            )}
            {!shown.length && <p className="qc-empty">{!visible.length ? '当前范围内没有物品' :
              changesOnly ? (keepTab ? '当前范围内没有需要新锁定的物品。' : '当前范围内没有需要解锁的物品。') :
              keepTab ? '保留物品在当前范围外，展开同组对照查看。' : '当前范围内没有需要清理的重复物品。'}</p>}
          </div>
          <small role="status">
            跨背包和仓库比较。新增暂存仅限当前范围。
            {activeBatch ? <> 本分类已暂存 {counts.get(kind) ?? 0} 件，改规则会同步更新原暂存范围。</>
              : <> 待清理中 {clear.length - locked.length} 件本就未锁定。</>}
            {needsUpdate && <span className="qc-warn"> 规则或装备引用已变化，请更新暂存。</span>}
            {categoryItems.length > inventory.length && <> 其他操作已暂存解锁 {categoryItems.length - inventory.length} 件。</>}
            {!unlockBlocked && outOfRangeSkippedCount > 0 ? (
              <span className="qc-warn"> 已跳过 {outOfRangeSkippedCount} 件替代品在当前筛选范围外的解锁（放宽范围筛选或切回「背包和仓库」即可一并补锁解锁）。</span>
            ) : !unlockBlocked && pendingPairs.length > 0 ? (
              <span className="qc-warn"> 其中 {pendingPairs.length} 件的替代品未锁，暂存本次清理时将自动同步补锁范围内的替代品。</span>
            ) : null}
          </small>
        </section>
      </div>
      {review ? (
        <footer className="qc-line">
          <div role="status">
            <strong>仅更新{kind}原暂存范围，不会写入存档。</strong>
            {!writable || !references || stageFeedback ? (
              <small className="qc-warn">{!writable ? '存档只读或已更新，请刷新后重新预览。'
                : !references ? '无法核对本地配装，已暂停操作。' : stageFeedback}</small>
            ) : null}
          </div>
          <div className="qc-actions">
            <Button onClick={() => setReview(undefined)}>取消</Button>
            <Button variant="primary" disabled={!writable || !references || isUpdatingPreview}
              onClick={() => applyRules(review.rules, review.template?.id ?? null)}>
              {review.template ? '切换并更新暂存' : '恢复默认并更新暂存'}
            </Button>
          </div>
        </footer>
      ) : (
      <footer className="qc-line">
        <div>
          <strong>
            {isUpdatingPreview ? '正在更新预览…' : `当前范围 ${visible.length} 件`}
          </strong>
          {viewFiltered && !isUpdatingPreview && (
            <small className="qc-warn">
              当前列表 {totalShownRows} 件。「仅看」只筛选显示，暂存仍按整个范围执行。
            </small>
          )}
          <small>{!writable ? '存档只读或已更新，请刷新后重新预览。'
            : !references ? '无法核对本地配装，已暂停操作。'
            : !bulkEnabled ? (canLock ? '当前存档不可批量解锁，仅可暂存锁定保留项。' : '当前存档不可批量解锁。')
            : unlockBlocked ? (canLock ? '已有受保护物品单独解锁待确认，暂不可批量解锁；仍可先暂存锁定保留项。' : '已有受保护物品单独解锁待确认，请先处理该操作。')
            : stageFeedback || '暂存后需确认写入才会生效，不会出售或分解物品。'}</small>
        </div>
        <div className="qc-actions">
          {needsUpdate && (
            <Button disabled={blocked} title="按当前规则重新核对本分类原暂存范围" onClick={() => persistRules(rules)}>更新暂存</Button>
          )}
          {canLock && canUnlock && !needsUpdate && (
            <Button
              size="sm"
              variant="ghost"
              disabled={blocked}
              title="仅把待保留列表中未锁定的物品加入锁定暂存，不解锁待清理列表"
              onClick={() => stage('lock')}
            >
              仅锁定保留项 ({lock.length})
            </Button>
          )}
          {hasStageAction && !needsUpdate && (
            <Button variant="primary" disabled={blocked} onClick={() => stage(canUnlock ? 'all' : 'lock')}>
              {canLock && canUnlock ? (
                <>暂存本次清理（锁 {lock.length} · 解锁 {safeAllUnlockTargets.length}）</>
              ) : canUnlock ? (
                <><Unlock size={13} /> 暂存解锁 ({safeAllUnlockTargets.length})</>
              ) : (
                <><Lock size={13} /> 暂存锁定 ({lock.length})</>
              )}
            </Button>
          )}
          {pendingTotal > 0 && writable && (
            <Button
              variant={!hasStageAction ? 'primary' : 'secondary'}
              title="核对所有分类的暂存操作，再确认写入"
              disabled={isUpdatingPreview || outdated.size > 0 || !!review}
              onClick={onOpenCommit}
            >
              <Save size={13} /> 写入存档 ({pendingTotal})
            </Button>
          )}
        </div>
      </footer>
      )}
    </Dialog>
  );
};
