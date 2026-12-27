import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check, ChevronDown, ChevronRight, Lock, RotateCcw, Save, ShieldCheck, Trash2, Unlock, X,
} from 'lucide-react';
import {
  bulkUnlockProtection, cleanupKind, cleanupKinds, cleanupReferences, defaultCleanupRules,
  deleteCleanupTemplate, describeCleanupRules, loadCleanupTemplates, normalizeCleanupRules,
  planCleanup, saveCleanupTemplates, upsertCleanupTemplate,
  type CleanupGroup, type CleanupKind, type CleanupRow, type CleanupRules, type CleanupTemplate,
} from '../storage/cleanup';
import type { CodexPayload, InventoryItem, NativeEdit, NativeEquipmentSet } from '../types';
import { Dialog } from './Dialog';
import { MultiSelectCombobox, Select } from './Select';
import { StarPriorityList } from './StarPriorityList';
import { matchesStyle, useEquipmentStyle } from './useEquipmentStyle';
import { buildEnhancedArtOptions, matchesEnhancedArt, type EnhancedArtMode } from './WeaponMark';
import { weaponCategories } from './inventorySort';
import './quickCleanup.css';

interface QuickCleanupProps {
  items: InventoryItem[];
  codex?: CodexPayload | null;
  scope: string;
  startKind: CleanupKind;
  nativeSets: NativeEquipmentSet[];
  nativeEdits: NativeEdit[];
  staged: ReadonlySet<number>;
  pendingTotal: number;
  writable: boolean;
  bulkEnabled: boolean;
  stagedUnlocks: ReadonlySet<number>;
  onStage: (lock: InventoryItem[], unlock: InventoryItem[]) => void;
  onOpenCommit: () => void;
  onClose: () => void;
}

const EMPTY_UID_SET: ReadonlySet<number> = new Set();

const styleNames = { samurai: '武士', ninja: '忍者', shared: '通用', unknown: '风格待核对' };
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

function readRules(key: string): CleanupRules {
  try {
    return normalizeCleanupRules(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch { /* 读取失败时使用保守默认值。 */ }
  return defaultCleanupRules;
}

const ItemLevel = ({ item }: { item: InventoryItem }) => (
  <span className={`r-text-${Math.min(5, item.rarity)}`}>
    {item.rarity_name} Lv.{item.level}{item.plus_value > 0 && ` +${item.plus_value}`}
  </span>
);

const starText = (item: InventoryItem) => item.effects.filter(e => e.is_star)
  .map(e => `★ ${e.name} ${e.formatted_value}`.trim()).join('　');

const willChangeLock = (row: CleanupRow, staged: ReadonlySet<number>) =>
  row.keep
    ? !row.item.locked && !row.item.has_unknown_fields && !staged.has(row.item.uid)
    : row.item.locked && !row.item.has_unknown_fields;

interface GroupProps {
  group: CleanupGroup;
  rows: CleanupRow[];
  keepTab: boolean;
  staged: ReadonlySet<number>;
  collapsed: boolean;
  onToggleCollapse: () => void;
  pinned: ReadonlySet<number>;
  excluded: ReadonlySet<number>;
  onFlipRow: (row: CleanupRow) => void;
}

const PreviewGroup = ({
  group, rows, keepTab, staged, collapsed, onToggleCollapse, pinned, excluded, onFlipRow,
}: GroupProps) => {
  const { item: first } = group.rows[0];
  const keepCount = group.rows.filter(r => r.keep).length;
  const changeCount = rows.filter(r => willChangeLock(r, staged)).length;
  const [open, setOpen] = useState<number>();
  const tag = first.grace_name || first.set_name;
  return (
    <div className="qc-group">
      <button type="button" className="qc-group-title" aria-expanded={!collapsed}
        onClick={onToggleCollapse}>
        <b>{first.name}{first.is_crucible && ' · 地狱'}{tag && ` · ${tag}`}</b>
        {first.kind !== 'soul_core' && <span className="tag">{styleNames[group.style ?? 'unknown']}</span>}
        {changeCount > 0 && (
          <span className="tag" data-tone={keepTab ? 'accent' : 'warning'}>
            {keepTab ? `将锁定 ${changeCount}` : `将解锁 ${changeCount}`}
          </span>
        )}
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
                    {changes ? (
                      <span className="qc-change-badge" data-action={keep ? 'lock' : 'unlock'}>
                        {keep ? '将锁定' : '将解锁'}
                      </span>
                    ) : (
                      <span>· {item.locked ? '已锁定' : '未锁定'}</span>
                    )}
                  </small>
                </span>
                <span className="qc-stars">
                  {item.enhanced_martial_art_name && (
                    <span className="tag" data-tone="ethereal" style={{ marginRight: 6 }}>
                      强化·{item.enhanced_martial_art_name}
                    </span>
                  )}
                  {starText(item) || (!item.enhanced_martial_art_name && <small>无星号词条</small>)}
                </span>
                <span className={keep ? 'qc-keep' : item.star_count ? 'qc-warn' : ''}>
                  {guarded && <ShieldCheck size={13} />} {reason}
                </span>
                <ChevronRight size={14} />
              </button>
              {!guarded && (
                <button
                  type="button"
                  className={`sm qc-flip ${isPinned || isExcluded ? '' : 'quiet'}`}
                  title={isPinned ? '恢复自动判定' : isExcluded ? '恢复自动判定' : keep ? '移入待清理' : '移入待保留'}
                  onClick={() => onFlipRow(row)}
                >
                  {flipLabel}
                </button>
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
                      {e.is_star ? '★ ' : e.is_fixed ? '固有 · ' : ''}{e.name} {e.formatted_value}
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
                        <span>{r.reason}　<span className="qc-stars">{starText(r.item)}</span></span>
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

export const QuickCleanupDialog = ({
  items, codex, scope, startKind, nativeSets, nativeEdits, staged, pendingTotal,
  writable, bulkEnabled, stagedUnlocks, onStage, onOpenCommit, onClose,
}: QuickCleanupProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const [kind, setKind] = useState(startKind);
  const keyFor = (k: CleanupKind) => `nioh3_cleanup_v1:${scope}:${k}`;
  const [rules, setRules] = useState(() => readRules(keyFor(startKind)));
  const [templates, setTemplates] = useState<CleanupTemplate[]>(loadCleanupTemplates);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [saveTargetId, setSaveTargetId] = useState<string>('');
  const [saveTplName, setSaveTplName] = useState('');
  const templateDetailsRef = useRef<HTMLDetailsElement>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [style, setStyle] = useState<'samurai' | 'ninja' | 'unknown' | ''>('');
  const [part, setPart] = useState('');
  const [location, setLocation] = useState('');
  const [enhancedArtFilter, setEnhancedArtFilter] = useState<EnhancedArtMode>('any');
  const [search, setSearch] = useState('');
  const [keepTab, setKeepTab] = useState(false);
  const [changesOnly, setChangesOnly] = useState(false);
  const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set());
  const [pinned, setPinned] = useState<Set<number>>(() => new Set());
  const [excluded, setExcluded] = useState<Set<number>>(() => new Set());
  const [stagedKinds, setStagedKinds] = useState<Set<CleanupKind>>(() => new Set());
  const [stageFeedback, setStageFeedback] = useState('');
  const getStyle = useEquipmentStyle(items, nativeSets);
  const references = useMemo(() => cleanupReferences(scope, nativeEdits), [scope, nativeEdits]);

  const persistRules = (next: CleanupRules) => {
    setRules(next);
    try {
      localStorage.setItem(keyFor(kind), JSON.stringify(next));
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  };

  const update = (patch: Partial<CleanupRules>) => {
    setSelectedTemplateId(null);
    persistRules({ ...rules, ...patch });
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
    setTemplates(list);
    setSelectedTemplateId(saved.id);
    setShowSaveTemplate(false);
    if (templateDetailsRef.current) templateDetailsRef.current.open = true;
  };

  const selectTemplate = (tpl?: CleanupTemplate) => {
    if (!tpl) {
      setSelectedTemplateId(null);
      persistRules(defaultCleanupRules);
      return;
    }
    setSelectedTemplateId(tpl.id);
    persistRules(normalizeCleanupRules(tpl.rules));
  };

  const handleDeleteTemplate = (id: string) => {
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
    setRules(readRules(keyFor(next)));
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
    const uid = row.item.uid;
    if (pinned.has(uid)) {
      const next = new Set(pinned);
      next.delete(uid);
      setPinned(next);
      return;
    }
    if (excluded.has(uid)) {
      const next = new Set(excluded);
      next.delete(uid);
      setExcluded(next);
      return;
    }
    if (row.keep) {
      const next = new Set(excluded);
      next.add(uid);
      setExcluded(next);
    } else {
      const next = new Set(pinned);
      next.add(uid);
      setPinned(next);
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

  // Defer heavy re-planning & preview filtering so radio/select clicks repaint immediately
  const deferredRules = useDeferredValue(rules);
  const deferredSearch = useDeferredValue(search);
  const deferredEnhancedArtFilter = useDeferredValue(enhancedArtFilter);
  const isUpdatingPreview =
    deferredRules !== rules ||
    deferredSearch !== search ||
    deferredEnhancedArtFilter !== enhancedArtFilter;

  const baseGroups = useMemo(() => planCleanup(inventory, deferredRules, {
    getStyle, references: references ?? new Map(), staged, pinned: EMPTY_UID_SET, excluded: EMPTY_UID_SET,
  }), [inventory, deferredRules, getStyle, references, staged]);

  const groups = useMemo(() => {
    if (pinned.size === 0 && excluded.size === 0) return baseGroups;
    return planCleanup(inventory, deferredRules, {
      getStyle, references: references ?? new Map(), staged, pinned, excluded,
    });
  }, [baseGroups, inventory, deferredRules, getStyle, references, staged, pinned, excluded]);

  const filterGroups = (source: CleanupGroup[]) => {
    const terms = deferredSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return source.flatMap(group => {
      if (style === 'unknown' && group.style !== null) return [];
      if ((style === 'samurai' || style === 'ninja') && !matchesStyle(group.style, style)) return [];
      const rows = group.rows.filter(({ item }) => {
        if (part && item.category !== part) return false;
        if (location && item.location !== location) return false;
        if (kind === '武器' && !matchesEnhancedArt(item, deferredEnhancedArtFilter)) return false;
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
  // clicking「改为保留」or「改为清理」never reshuffles groups under the user's cursor.
  const stableGroupRank = useMemo(() => {
    const basePreview = filterGroups(baseGroups);
    const ranked = basePreview
      .map(({ group, rows }) => ({
        group,
        rows: rows.filter(r => r.keep === keepTab && (!changesOnly || willChangeLock(r, staged))),
      }))
      .sort((a, b) => {
        if (!keepTab) {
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
  }, [baseGroups, style, deferredSearch, part, location, deferredEnhancedArtFilter, keepTab, changesOnly, staged]);

  const preview = useMemo(() => filterGroups(groups), [groups, style, deferredSearch, part, location, deferredEnhancedArtFilter]);

  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [kind, deferredRules, style, deferredSearch, part, location, deferredEnhancedArtFilter, keepTab, changesOnly]);

  const visible = preview.flatMap(g => g.rows);
  const keep = visible.filter(r => r.keep);
  const clear = visible.filter(r => !r.keep);
  const lock = keep.map(r => r.item).filter(i => !i.locked && !i.has_unknown_fields && !staged.has(i.uid));
  const locked = clear.map(r => r.item).filter(i => i.locked && !i.has_unknown_fields);
  const unlockBlocked = !bulkEnabled || !references || items.some(item =>
    item.location !== 'scrolls' && stagedUnlocks.has(item.uid) && bulkUnlockProtection(item, references));
  const unlock = unlockBlocked ? [] : locked;
  const risky = clear.filter(r => r.item.star_count || r.item.rarity === 5).length;

  const shown = useMemo(() => {
    const listGroups = preview
      .map(({ group, rows }) => ({
        group,
        rows: rows.filter(r => r.keep === keepTab && (!changesOnly || willChangeLock(r, staged))),
      }))
      .filter(g => g.rows.length > 0);
    return listGroups.sort((a, b) => {
      const ra = stableGroupRank.get(a.group.key) ?? Number.MAX_SAFE_INTEGER;
      const rb = stableGroupRank.get(b.group.key) ?? Number.MAX_SAFE_INTEGER;
      if (ra !== rb) return ra - rb;
      return b.group.rows.length - a.group.rows.length || a.group.key.localeCompare(b.group.key);
    });
  }, [preview, keepTab, changesOnly, staged, stableGroupRank]);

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

  const hasRangeFilter = Boolean(style || part || location || enhancedArtFilter !== 'any' || search.trim());
  const resetRange = () => {
    setStyle('');
    setPart('');
    setLocation('');
    setEnhancedArtFilter('any');
    setSearch('');
  };

  const manualCount = pinned.size + excluded.size;
  const activeChangeCount = keepTab ? lock.length : locked.length;
  const blocked = !writable || !references;
  const stage = (add: boolean, remove: boolean) => {
    if (blocked || (remove && unlockBlocked)) return;
    const toLock = add ? lock : [];
    const toUnlock = remove ? unlock : [];
    if (!toLock.length && !toUnlock.length) return;
    onStage(toLock, toUnlock);
    setStagedKinds(prev => new Set(prev).add(kind));
    setStageFeedback(`已暂存${kind}：锁定 ${toLock.length} 件、解锁 ${toUnlock.length} 件，可继续切换其他分类。`);
  };

  return (
    <Dialog ref={dialog} className="panel quick-cleanup" onDismiss={onClose} aria-labelledby="cleanup-title">
      <header className="qc-line">
        <h2 id="cleanup-title">快速清理</h2>
        <div className="segmented" role="group" aria-label="快速清理分类">
          {cleanupKinds.map(k => (
            <button key={k} type="button" aria-pressed={k === kind} onClick={() => changeKind(k)}>
              {stagedKinds.has(k) && <Check size={12} className="qc-kind-done" aria-label="已暂存" />}
              {k} ({kindCounts[k]})
            </button>
          ))}
        </div>
        <button type="button" className="quiet sm" aria-label="关闭快速清理" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="qc-body">
        <aside className="qc-rules">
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
                    <label title={`${tpl.name}：${describeCleanupRules(tpl.rules)}`}>
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => selectTemplate(selected ? undefined : tpl)}
                      />
                      <span>{tpl.name}</span>
                    </label>
                    <button
                      type="button"
                      className="quiet danger-quiet sm"
                      onClick={() => handleDeleteTemplate(tpl.id)}
                      aria-label={`删除规则模板 ${tpl.name}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </details>
          )}
          <div className="qc-line">
            <strong>保留规则</strong>
            <div className="qc-rules-head-actions">
              <button type="button" className="sm" onClick={openSaveTemplate}>
                存为模板
              </button>
              <button type="button" className="sm quiet" onClick={() => selectTemplate()}>
                <RotateCcw size={12} /> 恢复默认
              </button>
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
              <label className="field">
                <span>模板名称（{kind}）</span>
                <input
                  type="text"
                  autoFocus
                  placeholder="如：仅神宝 · 核心武技星号"
                  value={saveTplName}
                  onChange={(e) => setSaveTplName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveTemplate();
                    if (e.key === 'Escape') setShowSaveTemplate(false);
                  }}
                />
              </label>
              <small>{describeCleanupRules(rules)}</small>
              <div className="qc-save-tpl-actions">
                <button type="button" className="sm quiet" onClick={() => setShowSaveTemplate(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="sm primary"
                  disabled={!saveTplName.trim()}
                  onClick={handleSaveTemplate}
                >
                  {saveTargetId ? '确认覆盖' : '保存模板'}
                </button>
              </div>
            </div>
          )}
          <small>{kind === '饰品' ? '按职业、物品 ID 和恩宠分组，每组保底 1 件。' :
            kind === '魂核' ? '同种魂核为一组，每组保底 1 件。' :
            '按职业、型号、恩宠/套装分组（地狱武器单算），每组保底 1 件。'}</small>
          <Select<number> label="最低保留品质" value={rules.minRarity}
            options={minRarities} onChange={minRarity => update({ minRarity })} />
          {kind === '武器' && (
            <>
              <div className="qc-star-mode">
                <strong>神宝强化武技</strong>
                <label>
                  <input
                    type="radio"
                    name="enhancedArtMode"
                    checked={(rules.enhancedArtMode ?? 'any') === 'any'}
                    onChange={() => update({ enhancedArtMode: 'any' })}
                  />
                  不限（含无强化武技武器）
                </label>
                <label>
                  <input
                    type="radio"
                    name="enhancedArtMode"
                    checked={rules.enhancedArtMode === 'has'}
                    onChange={() => update({ enhancedArtMode: 'has' })}
                  />
                  仅保留有强化武技的武器
                </label>
                <label>
                  <input
                    type="radio"
                    name="enhancedArtMode"
                    checked={rules.enhancedArtMode === 'include'}
                    onChange={() => update({ enhancedArtMode: 'include' })}
                  />
                  仅保留指定强化武技
                </label>
              </div>
              {rules.enhancedArtMode === 'include' && (
                <>
                  <MultiSelectCombobox
                    label="保留强化武技白名单"
                    options={enhancedArtOptions}
                    selected={rules.enhancedArts ?? []}
                    placeholder="搜索要保留的强化武技（如 瑞云、拔即斩…）"
                    emptyLabel="当前库存武器无强化武技"
                    onSelectedChange={(enhancedArts) => update({ enhancedArts })}
                  />
                  {(rules.enhancedArts?.length ?? 0) === 0 && (
                    <small>未选武技，暂不按强化武技过滤。</small>
                  )}
                </>
              )}
            </>
          )}
          <div className="qc-star-mode">
            <strong>星号词条</strong>
            <label><input type="radio" name="stars" checked={rules.starMode === 'any'}
              onChange={() => update({ starMode: 'any' })} />匹配任意星号词条</label>
            <label><input type="radio" name="stars" checked={rules.starMode === 'include'}
              onChange={() => update({ starMode: 'include' })} />指定要保留的星号词条</label>
            <label><input type="radio" name="stars" checked={rules.starMode === 'exclude'}
              onChange={() => update({ starMode: 'exclude' })} />指定不保留的星号词条</label>
          </div>
          {rules.starMode === 'include' && (
            <>
              <MultiSelectCombobox label="保留星号白名单" options={starOptions} selected={rules.stars}
                placeholder="搜索要保留的星号词条" onSelectedChange={stars => update({ stars })} />
              {rules.stars.length === 0 ? <small>未选词条，暂按任意星号匹配。</small> : (
                <>
                  <StarPriorityList
                    items={rules.stars}
                    onChange={stars => update({ stars })}
                    ariaLabel="星号词条优先级顺序"
                    rankStyle="dot"
                  />
                  <small>
                    命中任一所选星号即保留{rules.stars.length > 1 ? '，可拖拽调整顺位' : ''}。{rules.limit === 0 && rules.stars.length > 1 ? '设保留上限时按此顺位优先。' : ''}
                  </small>
                </>
              )}
            </>
          )}
          {rules.starMode === 'exclude' && (
            <>
              <MultiSelectCombobox label="不保留星号列表" options={starOptions} selected={rules.excludedStars}
                placeholder="搜索不保留的星号词条" onSelectedChange={excludedStars => update({ excludedStars })} />
              {rules.excludedStars.length === 0 ? <small>未选词条，暂按任意星号匹配。</small> : (
                <>
                  <div className="qc-priority-list" aria-label="不保留的星号词条">
                    {rules.excludedStars.map((name) => (
                      <div key={name} className="qc-priority-item">
                        <span className="qc-priority-name" title={name}>{name}</span>
                        <button type="button" className="quiet sm" aria-label={`移除 ${name}`}
                          onClick={() => update({ excludedStars: rules.excludedStars.filter(s => s !== name) })}>
                          <X size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                  <small>仅含所选星号时列入待清理；若同时有其他星号仍保留。</small>
                </>
              )}
            </>
          )}
          <Select<number> label="每组星号保留上限" value={rules.limit}
            options={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => ({ value: n, label: n ? `${n} 件` : '不限' }))}
            onChange={limit => update({ limit })} />
          <Select<CleanupRules['preference']> label="星号与高品质冲突时" value={rules.preference}
            options={preferences} onChange={preference => update({ preference })} />
          <small>{preferenceHints[rules.preference]}同星号词条仅保留数值更高的一件。</small>
          <small><ShieldCheck size={13} /> 自动保护穿戴、阴阳箱、战斗准备、本地配装、已暂存与待核对物品，且不占上限名额。</small>
          {saveFailed && <small role="alert">规则未能保存，关闭后可能丢失。</small>}
        </aside>

        <section className="qc-results">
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
            {kind === '武器' && (
              <Select<EnhancedArtMode>
                label=""
                placeholder="强化武技"
                value={enhancedArtFilter}
                onChange={setEnhancedArtFilter}
                options={[
                  { value: 'any', label: '全部强化武技' },
                  { value: 'has', label: '有强化武技' },
                  { value: 'none', label: '无强化武技' },
                ]}
              />
            )}
            <Select<string> label="" placeholder="物品位置" value={location} onChange={setLocation}
              options={[{ value: '', label: '背包和仓库' }, { value: 'backpack', label: '背包' },
                { value: 'storehouse', label: '仓库' }]} />
            <input type="search" aria-label="搜索清理范围"
              placeholder={kind === '魂核' ? '搜索魂核或星号词条' : kind === '武器' ? '名称、恩宠、强化武技或星号' : '名称、恩宠、套装或星号词条'}
              value={search} onChange={e => setSearch(e.target.value)} />
            {hasRangeFilter && (
              <button type="button" className="quiet sm" onClick={resetRange}>
                重置
              </button>
            )}
          </div>
          <div className="qc-line">
            <div className="segmented">
              <button type="button" aria-pressed={!keepTab} onClick={() => setKeepTab(false)}>
                待清理 ({clear.length})
              </button>
              <button type="button" aria-pressed={keepTab} onClick={() => setKeepTab(true)}>
                待保留 ({keep.length})
              </button>
            </div>
            <div className="qc-toolbar-right">
              <label className="qc-check">
                <input type="checkbox" checked={changesOnly}
                  onChange={e => setChangesOnly(e.target.checked)} />
                <span>仅看需变更 ({activeChangeCount})</span>
              </label>
              {shown.length > 0 && (
                <button type="button" className="sm quiet" onClick={toggleAllCollapse}>
                  {allCollapsed ? '全部展开' : '全部折叠'}
                </button>
              )}
              {manualCount > 0 && (
                <button type="button" className="sm quiet" onClick={() => {
                  setPinned(new Set());
                  setExcluded(new Set());
                }}>
                  重置微调 ({manualCount})
                </button>
              )}
            </div>
          </div>
          <div ref={list} className="qc-list" style={isUpdatingPreview ? { opacity: 0.72 } : undefined}>
            {shown.map(({ group, rows }) => (
              <PreviewGroup
                key={group.key}
                group={group}
                rows={rows}
                keepTab={keepTab}
                staged={staged}
                collapsed={collapsedKeys.has(group.key)}
                onToggleCollapse={() => toggleGroupCollapse(group.key)}
                pinned={pinned}
                excluded={excluded}
                onFlipRow={flipRow}
              />
            ))}
            {!shown.length && <p className="qc-empty">{!visible.length ? '当前范围内没有物品' :
              changesOnly ? (keepTab ? '当前范围内没有需要新锁定的物品。' : '当前范围内没有需要解锁的物品。') :
              keepTab ? '保留物品在当前范围外，展开同组对照查看。' : '当前范围内没有需要清理的重复物品。'}</p>}
          </div>
          <small role="status">
            跨背包和仓库比较，仅暂存范围内物品。
            {categoryItems.length > inventory.length && <> 本分类已暂存解锁 {categoryItems.length - inventory.length} 件，不参与比较。</>}
            {' '}待清理中有 {clear.length - locked.length} 件本就未锁定。
            {risky > 0 && <span className="qc-warn"> 含星号或神宝 {risky} 件（高风险需解锁分组已置顶）。</span>}
          </small>
        </section>
      </div>
      <footer className="qc-line">
        <div>
          <strong>当前范围 {visible.length} 件</strong>
          <small>{!writable ? '存档只读或已更新，请刷新后重新预览。'
            : !references ? '无法核对本地配装，已暂停操作。'
            : !bulkEnabled ? '当前存档不可批量解锁。'
            : unlockBlocked ? '已有受保护物品单独解锁待确认，请先处理该操作。'
            : stageFeedback || '仅暂存锁定状态，确认写入后生效。不会出售、分解或供养。'}</small>
        </div>
        <div className="qc-actions">
          <button type="button" disabled={blocked || !unlock.length} onClick={() => stage(false, true)}>
            <Unlock size={13} /> 一键解锁 ({unlock.length})
          </button>
          <button type="button" className={unlock.length || pendingTotal ? '' : 'primary'}
            disabled={blocked || !lock.length} onClick={() => stage(true, false)}>
            <Lock size={13} /> 一键锁定 ({lock.length})
          </button>
          {!!lock.length && !!unlock.length && (
            <button type="button" className="primary" disabled={blocked} onClick={() => stage(true, true)}>
              暂存全部调整
            </button>
          )}
          {pendingTotal > 0 && writable && (
            <button type="button" className={!lock.length && !unlock.length ? 'primary' : ''}
              onClick={onOpenCommit}>
              <Save size={13} /> 写入存档 ({pendingTotal})
            </button>
          )}
        </div>
      </footer>
    </Dialog>
  );
};
