import { Badge, Button, Checkbox, Dialog, InfiniteScroll, Input, SegmentedControl, Tabs, type BadgeTone } from '@chrislincp/air-ui';
import { memo, type ReactNode, type RefObject, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Brush,
  ChevronDown,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Lock,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Unlock,
} from 'lucide-react';
import { SetBonusTiers } from './SetBonusTiers';
import { effectDisplayName } from '../storage/setNames';
import {
  ARMOR_PARTS, defaultWarehouseFilters, scrollSevenLabel, scrollSevenStatus,
  templateFilters, visibleStarCount, warehouseMatcher, wornOnlyLabel,
  type LockFilterMode, type ScrollUnlockFilterMode, type StarFilterMode, type WarehouseFilters, type WarehouseTemplate,
} from './warehouseFilters';
import { ItemEffectLink } from './EffectInfo';
import {
  buildEnhancedArtOptions,
  EnhancedArtSelect,
  pruneEnhancedArts,
  WeaponMarkSelect,
  WeaponTraitRow,
} from './WeaponMark';
import { ItemSummary, talismanLinks } from './ItemSummary';
import { soulReferenceNote } from '../storage/soulCores';
import { CompareDialog } from './CompareDialog';
import { ScrollId } from './ScrollId';
import { ScrollPlannerDialog } from './ScrollPlannerDialog';
import { SoulCorePlannerDialog } from './SoulCorePlannerDialog';
import { EquipmentPlannerDialog } from './EquipmentPlannerDialog';
import { defaultItemSearch, ItemSearchFields, useItemSearchOptions } from './ItemSearchFields';
import { SaveTemplateDialog } from './SaveTemplateDialog';
import { MultiSelectCombobox, Select, type SelectOption } from './Select';
import { inventoryComparator, isWorn, inventorySortConfig, weaponCategories } from './inventorySort';
import { weightLabel } from '../data/armorWeights';
import { armorToughnessLabel } from '../storage/growth';
import { useEquipmentStyle } from './useEquipmentStyle';
import type {
  CodexPayload,
  InventoryItem,
  LockLedger,
  NativeEquipmentSet,
  SetBonusDef,
  SnapshotStats,
  StagedLock,
  TemplateScope,
  TransferDirection,
} from '../types';

const BACKPACK_CAPACITY_LIMIT = 2000;
const STOREHOUSE_CAPACITY_LIMIT = 4000;
const WAREHOUSE_PAGE_SIZE = 60;
const wornOnlyHint = '查看武士或忍者当前穿戴的装备，不含仅在战斗准备中使用的装备。';

interface WarehouseViewProps {
  writable: boolean;
  canTransfer: boolean;
  canPlan: (kind: InventoryItem['kind']) => boolean;
  planDisabledReason?: (kind: InventoryItem['kind']) => string | undefined;
  items: InventoryItem[];
  stats: SnapshotStats;
  nativeSets: NativeEquipmentSet[];
  codex: CodexPayload | null;
  templates: WarehouseTemplate[];
  onTemplatesChange: (next: WarehouseTemplate[]) => boolean;
  scope: TemplateScope;
  onScopeChange: (s: TemplateScope) => void;
  ledger: LockLedger | null;
  stagedUidSet: ReadonlySet<number>;
  stagedLocks: Record<number, StagedLock>;
  onQuickCleanup?: () => void;
  onQuickCleanupNext: () => void;
  externalGraceFilter?: { name: string; token: number } | null;
  externalEnhancedArtFilter?: {
    weaponCategory: string;
    style: 'samurai' | 'ninja';
    artName: string;
    token: number;
  } | null;
  onStageLocks: (targets: InventoryItem[], setLocked: boolean, bulk?: boolean) => void;
  onStageTransfers: (targets: InventoryItem[], direction: TransferDirection) => void;
}

function usageReasons(item: InventoryItem) {
  const reasons: string[] = [];
  if (item.equipped_samurai_slot) reasons.push(`武士穿戴中（${item.equipped_samurai_slot}）`);
  if (item.equipped_ninja_slot) reasons.push(`忍者穿戴中（${item.equipped_ninja_slot}）`);
  if (item.equipped_onmyo_seat) reasons.push(`阴阳箱激活中（${item.equipped_onmyo_seat}）`);
  for (const name of item.referenced_by_sets) reasons.push(`战斗准备占用（${name}）`);
  return reasons;
}

function stableKey(it: Pick<InventoryItem, 'location' | 'slot_index' | 'uid'>): string {
  return it.location === 'scrolls' ? `scrolls:${it.slot_index}:${it.uid}` : `uid:${it.uid}`;
}

function isScrollUnrevealed(it: InventoryItem): boolean {
  return it.kind === 'scroll' && it.scroll_unlocked === false;
}

function seventhAffixHint(item: InventoryItem) {
  const rounds = item.scroll_seventh_affix_round;
  if (!rounds) return '';
  const locked = isScrollUnrevealed(item);
  const need = rounds + Number(locked);
  const missing = need - (item.scroll_remaining_attempts ?? need);
  const refill = missing > 0 ? `还需补充 ${missing} 次挑战机会。` : '';
  const start = locked && item.affix_slot_count === 5
    ? '预计首通后增至 6 条，'
    : locked ? '需先解锁，预计' : '预计';
  return `${start}重洗第 ${rounds} 轮添画至 7 条。${refill}`;
}

function isTransferableEquipment(it: InventoryItem): boolean {
  if (it.kind === 'soul_core' || it.kind === 'scroll') return false;
  if (isWorn(it) || it.equipped_onmyo_seat) return false;
  return it.location === 'backpack' || it.location === 'storehouse';
}

// 以已测量的整页高度占位。行高随词条和窗口变化，不能用固定行高推算滚动位置。
const WarehousePage = ({ viewport, selected, children }: {
  viewport: RefObject<HTMLDivElement | null>;
  selected: boolean;
  children: () => ReactNode;
}) => {
  const page = useRef<HTMLDivElement>(null);
  const [spacer, setSpacer] = useState(0);
  useEffect(() => {
    const el = page.current!;
    const observer = new IntersectionObserver(entries => {
      const entry = entries[entries.length - 1];
      setSpacer(entry.isIntersecting ? 0 : entry.boundingClientRect.height);
    }, { root: viewport.current, rootMargin: '800px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [viewport]);
  // 方向键可以跳回远在视口外的选中页。
  return spacer && !selected ? <div ref={page} style={{ height: spacer }} />
    : <div ref={page}>{children()}</div>;
};

export const WarehouseView = memo(function WarehouseView({
  items,
  stats,
  nativeSets,
  codex,
  templates,
  onTemplatesChange,
  scope,
  onScopeChange,
  ledger,
  writable,
  canTransfer, canPlan, planDisabledReason,
  stagedUidSet,
  stagedLocks,
  onQuickCleanup,
  onQuickCleanupNext,
  externalGraceFilter,
  externalEnhancedArtFilter,
  onStageLocks,
  onStageTransfers,
}: WarehouseViewProps) {
  const [currentFilters, setCurrentFilters] = useState(defaultWarehouseFilters);
  const {
    search, categoryFilter, weaponMark, styleFilter, minRarity, minPlus,
    starFilter, lockFilter, wornOnly, scrollUnlockFilter, scrollSevenFilter, locationTab,
  } = currentFilters;
  const enhancedArtMode = currentFilters.enhancedArtMode ?? 'any';
  const enhancedArts = currentFilters.enhancedArts ?? [];
  const showLocationTabs = scope === 'equipment' || scope === 'soul_cores';
  const canPredictScroll = scope === 'scrolls' && canPlan('scroll');
  const sevenHint = canPredictScroll
    ? '包含已有和预计可达 7 词条的绘卷。'
    : '当前无法观星，仅能确认已有 7 词条的绘卷。';
  const [compactFiltersOpen, setCompactFiltersOpen] = useState(false);
  const { sortBy, options: sortOptions, hint: sortHint } = inventorySortConfig(scope === 'equipment', currentFilters.sortBy);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [expandedSetName, setExpandedSetName] = useState<string | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [plannerItem, setPlannerItem] = useState<InventoryItem | null>(null);
  const [compareKeys, setCompareKeys] = useState<string[]>([]);
  const [checkedKeys, setCheckedKeys] = useState<string[]>([]);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const templateDetails = useRef<HTMLDetailsElement>(null);
  const [revealAllScrolls, setRevealAllScrolls] = useState(false);
  const [scrollRevealOverrides, setScrollRevealOverrides] = useState<Record<string, boolean>>({});

  // Capacity overflow alert dialog (only shown when transfer exceeds limit)
  const [capacityAlert, setCapacityAlert] = useState<{
    targetLabel: string;
    targetUsed: number;
    targetLimit: number;
    requested: number;
    overflow: number;
  } | null>(null);

  // Infinite-scroll pagination state (avoids per-pixel re-renders & heavy DOM mounts on filter change)
  const listViewportRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState(WAREHOUSE_PAGE_SIZE);

  useEffect(() => {
    setCheckedKeys([]);
  }, [scope, locationTab]);

  useEffect(() => {
    setVisibleCount(WAREHOUSE_PAGE_SIZE);
    if (listViewportRef.current) {
      listViewportRef.current.scrollTop = 0;
    }
  }, [scope, currentFilters]);

  useEffect(() => {
    setExpandedSetName(null);
  }, [selectedKey]);

  const appliedGraceTokenRef = useRef<number | null>(null);
  useEffect(() => {
    if (!externalGraceFilter || externalGraceFilter.token === appliedGraceTokenRef.current) return;
    appliedGraceTokenRef.current = externalGraceFilter.token;
    const graceName = externalGraceFilter.name;
    const hasBag = items.some((it) => it.kind !== 'soul_core' && it.kind !== 'scroll' && it.location === 'backpack' &&
      (it.grace_name === graceName || it.set_name === graceName));
    const hasStore = items.some((it) => it.kind !== 'soul_core' && it.kind !== 'scroll' && it.location === 'storehouse' &&
      (it.grace_name === graceName || it.set_name === graceName));
    setSelectedTemplateId(null);
    setCheckedKeys([]);
    setSelectedKey(null);
    setCurrentFilters({
      ...defaultWarehouseFilters,
      locationTab: !hasBag && hasStore ? 'storehouse' : 'backpack',
      search: { ...defaultItemSearch, selectedGraces: [graceName] },
    });
  }, [externalGraceFilter, items]);

  const appliedEnhArtTokenRef = useRef<number | null>(null);
  useEffect(() => {
    if (!externalEnhancedArtFilter || externalEnhancedArtFilter.token === appliedEnhArtTokenRef.current) return;
    appliedEnhArtTokenRef.current = externalEnhancedArtFilter.token;
    const { weaponCategory, style: artStyle, artName } = externalEnhancedArtFilter;
    const matchesTarget = (it: InventoryItem) =>
      it.kind === 'melee_weapon' &&
      it.category === weaponCategory &&
      it.enhanced_martial_art_name === artName &&
      (!it.style_hint || it.style_hint === 'shared' || it.style_hint === artStyle);
    const hasBag = items.some((it) => it.location === 'backpack' && matchesTarget(it));
    const hasStore = items.some((it) => it.location === 'storehouse' && matchesTarget(it));
    setSelectedTemplateId(null);
    setCheckedKeys([]);
    setSelectedKey(null);
    setCurrentFilters({
      ...defaultWarehouseFilters,
      categoryFilter: weaponCategory,
      styleFilter: artStyle,
      enhancedArtMode: 'has',
      enhancedArts: [artName],
      locationTab: !hasBag && hasStore ? 'storehouse' : 'backpack',
    });
  }, [externalEnhancedArtFilter, items]);

  const getLedgerEntry = (uid: number) => ledger?.entries?.[String(uid)] ?? null;

  const setDefByName = useMemo(() => {
    const map = new Map<string, SetBonusDef>();
    for (const s of codex?.sets ?? []) {
      if (s.name) map.set(s.name, s);
    }
    return map;
  }, [codex?.sets]);

  const isScrollEffectsVisible = useCallback((it: InventoryItem): boolean => {
    if (!isScrollUnrevealed(it)) return true;
    const key = stableKey(it);
    if (key in scrollRevealOverrides) return scrollRevealOverrides[key];
    return revealAllScrolls;
  }, [scrollRevealOverrides, revealAllScrolls]);

  const toggleScrollReveal = (it: InventoryItem) => {
    const key = stableKey(it);
    const currentlyVisible = isScrollEffectsVisible(it);
    setScrollRevealOverrides((prev) => ({ ...prev, [key]: !currentlyVisible }));
  };

  const getVisibleStarCount = useCallback(
    (item: InventoryItem) => visibleStarCount(item, isScrollEffectsVisible(item)),
    [isScrollEffectsVisible],
  );

  const scopeCounts = useMemo(() => {
    let equipment = 0;
    let soul_cores = 0;
    let scrolls = 0;
    let unrevealed_scrolls = 0;
    for (const it of items) {
      if (it.kind === 'soul_core') soul_cores++;
      else if (it.kind === 'scroll') {
        scrolls++;
        if (it.scroll_unlocked === false) unrevealed_scrolls++;
      } else equipment++;
    }
    return { equipment, soul_cores, scrolls, unrevealed_scrolls };
  }, [items]);

  const scopedItems = useMemo(() => {
    return items.filter((it) => {
      if (scope === 'equipment') return it.kind !== 'soul_core' && it.kind !== 'scroll';
      if (scope === 'soul_cores') return it.kind === 'soul_core';
      if (scope === 'scrolls') return it.kind === 'scroll';
      return true;
    });
  }, [items, scope]);

  const searchOptions = useItemSearchOptions(scopedItems, codex, isScrollEffectsVisible, search.effectStarOnly);
  const categoryOptions = useMemo<SelectOption<string>[]>(() => {
    const all = { value: 'all', label: '全部部位' };
    const categories = new Set(scopedItems.map((it) => it.category));
    const option = (label: string) => ({ value: label, label });
    if (scope !== 'equipment') return [all, ...Array.from(categories, option)];

    const melee = weaponCategories(scopedItems.filter((it) => it.kind === 'melee_weapon'));
    const ranged = weaponCategories(scopedItems.filter((it) => it.kind === 'ranged_weapon'));
    const ordered = new Set([...melee, ...ranged, ...ARMOR_PARTS]);
    const other = [...categories].filter((name) => !ordered.has(name)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    return [
      all,
      { value: 'melee_weapon', label: '近战武器' },
      { value: 'ranged_weapon', label: '远程武器' },
      { value: 'armor', label: '防具' },
      ...[...melee, ...ranged, ...other, ...ARMOR_PARTS.filter((name) => categories.has(name))].map(option),
    ];
  }, [scope, scopedItems]);

  const acceptsWeaponMark = (part: string) =>
    part === 'all' || part === 'melee_weapon' || part === 'ranged_weapon' ||
    scopedItems.some((item) => item.category === part && (item.kind === 'melee_weapon' || item.kind === 'ranged_weapon'));

  const acceptsEnhancedArt = (part: string) =>
    part === 'all' || part === 'melee_weapon' ||
    scopedItems.some((item) => item.category === part && item.kind === 'melee_weapon') ||
    (codex?.enhanced_martial_arts ?? []).some((a) => a.weapon_category === part);

  const warehouseEnhancedArtOptions = useMemo(
    () =>
      scope === 'equipment' && acceptsEnhancedArt(categoryFilter)
        ? buildEnhancedArtOptions(scopedItems, codex?.enhanced_martial_arts, {
            style: styleFilter,
            weaponCategory: categoryFilter,
          })
        : [],
    [scope, scopedItems, codex?.enhanced_martial_arts, styleFilter, categoryFilter],
  );

  const getItemStyle = useEquipmentStyle(items, nativeSets);

  const maxVisibleStars = useMemo(
    () => scopedItems.reduce((mx, it) => Math.max(mx, getVisibleStarCount(it)), 0),
    [scopedItems, getVisibleStarCount],
  );
  const starFilterOptions = useMemo<SelectOption<StarFilterMode>[]>(() => {
    const opts: SelectOption<StarFilterMode>[] = [
      { value: 'any', label: '不限' },
      { value: '1', label: '有星号 (★)' },
    ];
    const cap = Math.max(maxVisibleStars, Number(starFilter) || 0);
    for (let n = 2; n <= Math.min(cap, 6); n++) {
      opts.push({ value: `${n}` as StarFilterMode, label: `≥ ${n} ★` });
    }
    opts.push({ value: 'none', label: '无星号' });
    return opts;
  }, [maxVisibleStars, starFilter]);

  const scopeTemplates = templates.filter((t) => t.scope === scope || t.scope === 'all');

  const hasCriteria = Boolean(
    currentFilters.search.nameSearch.trim() ||
    currentFilters.search.selectedGraces.length ||
    currentFilters.search.selectedEffects.length ||
    categoryFilter !== 'all' || styleFilter !== 'all' || weaponMark !== 'all' ||
    enhancedArtMode !== 'any' || enhancedArts.length > 0 ||
    minRarity > 0 || minPlus > 0 || starFilter !== 'any' || lockFilter !== 'all' || wornOnly ||
    scrollUnlockFilter !== 'all' || scrollSevenFilter === 'both',
  );
  const hasActiveFilters = selectedTemplateId || hasCriteria || sortBy !== 'rarity' ||
    search.effectStarOnly !== defaultItemSearch.effectStarOnly ||
    search.matchAnyEffect !== defaultItemSearch.matchAnyEffect;

  // Defer heavy filter + sort work so inputs/selects repaint immediately on large inventories.
  const deferredFilters = useDeferredValue(currentFilters);
  const isFiltering = deferredFilters !== currentFilters;

  // Filter items BEFORE splitting by 背包 / 仓库 (independent of locationTab so tab switching is instant)
  const filteredBeforeLocation = useMemo(() => {
    const matches = warehouseMatcher(deferredFilters, getItemStyle, isScrollEffectsVisible);
    const res = scopedItems.filter(matches);
    res.sort(inventoryComparator(deferredFilters.sortBy, getVisibleStarCount));
    return res;
  }, [
    scopedItems,
    deferredFilters.search,
    deferredFilters.categoryFilter,
    deferredFilters.weaponMark,
    deferredFilters.enhancedArtMode,
    deferredFilters.enhancedArts,
    deferredFilters.styleFilter,
    deferredFilters.minRarity,
    deferredFilters.minPlus,
    deferredFilters.starFilter,
    deferredFilters.lockFilter,
    deferredFilters.wornOnly,
    deferredFilters.scrollUnlockFilter,
    deferredFilters.scrollSevenFilter,
    deferredFilters.sortBy,
    getItemStyle,
    isScrollEffectsVisible,
    getVisibleStarCount,
  ]);

  const tabCounts = useMemo(() => {
    let backpack = 0;
    let storehouse = 0;
    for (const it of filteredBeforeLocation) {
      if (it.location === 'backpack') backpack++;
      else if (it.location === 'storehouse') storehouse++;
    }
    return { backpack, storehouse };
  }, [filteredBeforeLocation]);

  const filtered = useMemo(() => {
    if (!showLocationTabs) return filteredBeforeLocation;
    return filteredBeforeLocation.filter((it) => it.location === deferredFilters.locationTab);
  }, [filteredBeforeLocation, showLocationTabs, deferredFilters.locationTab]);

  const pages = useMemo(() => {
    const pages = [];
    for (let start = 0; start < Math.min(filtered.length, visibleCount); start += WAREHOUSE_PAGE_SIZE) {
      pages.push(filtered.slice(start, start + WAREHOUSE_PAGE_SIZE));
    }
    return pages;
  }, [filtered, visibleCount]);
  const hasMoreItems = visibleCount < filtered.length;

  // Selection across ALL filtered items in current tab (simplified 全选!)
  const checkedSet = useMemo(() => new Set(checkedKeys), [checkedKeys]);
  const selectable = !isFiltering && (writable || (canTransfer && scope === 'equipment'));
  const allSelectableKeys = useMemo(
    () => (scope === 'scrolls' || !selectable ? [] : filtered.filter(it => !it.has_unknown_fields).map(stableKey)),
    [filtered, scope, selectable],
  );
  const checkedItems = useMemo(() => {
    if (checkedKeys.length === 0) return [];
    const byKey = new Map(filtered.map((it) => [stableKey(it), it]));
    const out: InventoryItem[] = [];
    for (const k of checkedKeys) {
      const it = byKey.get(k);
      if (it && !it.has_unknown_fields) out.push(it);
    }
    return out;
  }, [filtered, checkedKeys]);

  const allChecked =
    allSelectableKeys.length > 0 && checkedItems.length === allSelectableKeys.length;
  const someChecked = checkedItems.length > 0 && !allChecked;

  // Smart lock/unlock batch action: if ALL checked are already locked -> unlock all; otherwise lock all
  const allCheckedLocked = checkedItems.length > 0 && checkedItems.every((it) => it.locked);
  const checkedTransferable = useMemo(
    () => checkedItems.filter(isTransferableEquipment),
    [checkedItems],
  );

  // Live capacity math (includes staged transfers!)
  const totalBagUsed = stats.backpack_equipment + stats.backpack_soul_cores;
  const totalStorehouseUsed = stats.storehouse_equipment;
  const transferDirection: TransferDirection =
    locationTab === 'backpack' ? 'to_storehouse' : 'to_backpack';
  const transferTargetLabel = locationTab === 'backpack' ? '仓库' : '背包';
  const transferTargetUsed = locationTab === 'backpack' ? totalStorehouseUsed : totalBagUsed;
  const transferTargetLimit =
    locationTab === 'backpack' ? STOREHOUSE_CAPACITY_LIMIT : BACKPACK_CAPACITY_LIMIT;
  const transferTargetRemaining = Math.max(0, transferTargetLimit - transferTargetUsed);
  const transferOverflow =
    checkedTransferable.length > 0
      ? Math.max(0, transferTargetUsed + checkedTransferable.length - transferTargetLimit)
      : 0;

  const toggleCheckKey = (key: string) => {
    setCheckedKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const toggleSelectAll = () => {
    if (allChecked) {
      setCheckedKeys([]);
    } else {
      setCheckedKeys(allSelectableKeys);
    }
  };

  const handleBatchToggleLock = () => {
    if (!writable || isFiltering || checkedItems.length === 0) return;
    onStageLocks(checkedItems, !allCheckedLocked, true);
  };

  const handleBatchTransfer = (targets: InventoryItem[] = checkedTransferable, clearSelection = true) => {
    if (!canTransfer || isFiltering || targets.length === 0) return;
    const overflow = Math.max(0, transferTargetUsed + targets.length - transferTargetLimit);
    if (overflow > 0) {
      setCapacityAlert({
        targetLabel: transferTargetLabel,
        targetUsed: transferTargetUsed,
        targetLimit: transferTargetLimit,
        requested: targets.length,
        overflow,
      });
      return;
    }
    onStageTransfers(targets, transferDirection);
    if (clearSelection) setCheckedKeys([]);
  };

  const selectedItem = useMemo(() => {
    if (selectedKey) {
      const found = filtered.find((it) => stableKey(it) === selectedKey);
      if (found) return found;
    }
    return filtered[0] ?? null;
  }, [filtered, selectedKey]);

  // 按当前槽数显示已有七条。隐藏词条的绘卷仅在主动筛选时展示预测。
  const showSevenPrediction = (item: InventoryItem) =>
    deferredFilters.scrollSevenFilter === 'both' || isScrollEffectsVisible(item);

  const selectedSeven = selectedItem && scrollSevenStatus(selectedItem);

  const sameNameCount = useMemo(() => {
    if (!selectedItem) return 0;
    return scopedItems.filter((it) => it.name === selectedItem.name).length;
  }, [scopedItems, selectedItem]);

  const compareItems = useMemo(() => {
    if (compareKeys.length === 0) return [];
    const byKey = new Map(items.map((it) => [stableKey(it), it]));
    return compareKeys.flatMap((key) => byKey.get(key) ?? []);
  }, [items, compareKeys]);

  const toggleCompare = (key: string) => {
    if (compareKeys.includes(key)) {
      setCompareKeys(compareKeys.filter((k) => k !== key));
      if (compareKeys.length === 1) setCompareOpen(false);
      return;
    }
    setCompareKeys([...compareKeys.slice(-11), key]);
  };

  const compareAllSameName = () => {
    if (!selectedItem) return;
    const matches = scopedItems
      .filter((it) => it !== selectedItem && it.name === selectedItem.name)
      .sort((a, b) => getVisibleStarCount(b) - getVisibleStarCount(a) || b.plus_value - a.plus_value)
      .slice(0, 11);
    setCompareKeys([selectedItem, ...matches].map(stableKey));
    setCompareOpen(true);
  };

  const moveSelection = (delta: number) => {
    if (filtered.length === 0) return;
    const curIdx = selectedItem ? filtered.findIndex((i) => stableKey(i) === stableKey(selectedItem)) : -1;
    const nextIdx = Math.max(0, Math.min(filtered.length - 1, (curIdx === -1 ? 0 : curIdx) + delta));
    const nextKey = stableKey(filtered[nextIdx]);
    if (nextIdx >= visibleCount) {
      setVisibleCount(Math.min(filtered.length, nextIdx + WAREHOUSE_PAGE_SIZE));
    }
    setSelectedKey(nextKey);
    requestAnimationFrame(() => {
      const container = listViewportRef.current;
      const target = container?.querySelector<HTMLElement>(`[data-item-key="${CSS.escape(nextKey)}"]`);
      target?.scrollIntoView({ block: 'nearest' });
    });
  };

  const updateFilters = (patch: Partial<WarehouseFilters>) => {
    setSelectedTemplateId(null);
    setCurrentFilters((prev) => ({ ...prev, ...patch }));
  };

  const selectTemplate = (template?: WarehouseTemplate) => {
    setSelectedTemplateId(template?.id ?? null);
    setCurrentFilters(template ? templateFilters(template, searchOptions) : { ...defaultWarehouseFilters, locationTab });
    setCheckedKeys([]);
    setSelectedKey(null);
  };

  const handleDeleteTemplate = (id: string) => {
    if (!onTemplatesChange(templates.filter((t) => t.id !== id))) return;
    if (selectedTemplateId === id) selectTemplate();
  };

  const saveTemplate = (template: WarehouseTemplate) => {
    const next = templates.some((t) => t.id === template.id)
      ? templates.map((t) => t.id === template.id ? template : t)
      : [...templates, template];
    if (!onTemplatesChange(next)) return false;
    setSelectedTemplateId(template.id);
    setShowSaveTemplate(false);
    if (templateDetails.current) templateDetails.current.open = true;
    return true;
  };

  const changeScope = (next: TemplateScope) => {
    if (next === scope) return;
    onScopeChange(next);
    setSelectedTemplateId(null);
    setCurrentFilters(defaultWarehouseFilters);
    setSelectedKey(null);
  };

  const selectedUsage = selectedItem ? usageReasons(selectedItem) : [];
  const selectedLedger = selectedItem ? getLedgerEntry(selectedItem.uid) : null;

  const lockSummaryBadge = useMemo<{label: string; tone: BadgeTone} | null>(() => {
    if (!selectedItem) return null;
    const pending = stagedLocks[selectedItem.uid];
    if (pending && selectedItem.location !== 'scrolls') {
      return {
        label: pending.cleanup ? `快速清理 · 待${pending.locked ? '锁定' : '解锁'}` : pending.workshop ? `待写入 · 工坊「${pending.workshop}」锁定` : pending.locked ? '待写入 · 锁定' : '待写入 · 解锁',
        tone: 'accent',
      };
    }
    if (!selectedItem.locked) return { label: '未锁定', tone: 'neutral' };
    const origins = selectedLedger?.origins ?? [];
    const workshop = origins.find(o => o.kind === 'workshop');
    if (workshop) return { label: `已锁 · 工坊「${workshop.name}」`, tone: 'accent' };
    if (!origins.length || origins.some(o => o.kind === 'unknown')) {
      return { label: '已锁定', tone: 'gold' };
    }
    if (origins.some(o => o.kind === 'rule' && o.templates.includes('快速清理'))) {
      return { label: '已锁 · 快速清理', tone: 'success' };
    }
    if (origins.some((o) => o.kind === 'rule') && !origins.some((o) => o.kind === 'manual')) {
      return { label: '已锁 · 规则', tone: 'success' };
    }
    return { label: '已锁 · 手动', tone: 'gold' };
  }, [selectedItem, selectedLedger, stagedLocks]);

  return (
    <div>
      {/* Compact Page Header */}
      <div className="page-header" style={{ marginBottom: '0.65rem' }}>
        <div className="cleanup-entry">
          <h1 style={{ margin: 0 }}>仓库清理</h1>
          <Button size="sm" onClick={onQuickCleanupNext}>
            <Brush size={13} /> 快速清理
          </Button>
          {onQuickCleanup && <Button size="sm" onClick={onQuickCleanup}>快速清理（旧版）</Button>}
          <Button
            size="sm"
            variant={compactFiltersOpen || hasCriteria ? 'primary' : 'secondary'}
            className="warehouse-filter-toggle"
            aria-expanded={compactFiltersOpen}
            onClick={() => setCompactFiltersOpen(v => !v)}
          >
            <SlidersHorizontal size={12} />
            {compactFiltersOpen ? '收起筛选' : hasCriteria ? '筛选条件 · 已启用' : '筛选条件'}
          </Button>
        </div>

        <SegmentedControl
          size="sm"
          ariaLabel="物品大类"
          value={scope}
          onChange={changeScope}
          options={[
            { value: 'equipment', label: '装备 (' + scopeCounts.equipment + ')' },
            { value: 'soul_cores', label: '魂核 (' + scopeCounts.soul_cores + ')' },
            { value: 'scrolls', label: '绘卷 (' + scopeCounts.scrolls + ')' },
          ]}
        />
      </div>

      {/* 3-Column Layout */}
      <div className="inventory-grid" data-filters-open={compactFiltersOpen ? 'true' : undefined}>
        {/* Column 1: Filter Panel (Saved Templates at top for instant switching) */}
        <aside className="panel sticky-col warehouse-filter-col">
          {scopeTemplates.length > 0 && (
            <details className="quiet-details template-list template-list-top" ref={templateDetails} open>
              <summary>
                <span>筛选模板（{scopeTemplates.length}）</span>
                <ChevronDown size={13} />
              </summary>
              {scopeTemplates.map((tpl) => {
                const selected = tpl.id === selectedTemplateId;
                return (
                  <div key={tpl.id} className="template-row" data-selected={selected}>
                    <span title={tpl.name}>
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
                      aria-label={`删除模板 ${tpl.name}`}
                    >
                      <Trash2 size={13} />
                    </Button>
                  </div>
                );
              })}
            </details>
          )}

          <div className="filter-form">
            <div className="section-head" style={{ marginBottom: 0 }}>
              <span>筛选条件</span>
              <div className="filter-actions">
                <Button size="sm" onClick={() => setShowSaveTemplate(true)}>存为模板</Button>
                {hasActiveFilters && (
                  <Button size="sm" variant="ghost" onClick={() => selectTemplate()}>
                    重置
                  </Button>
                )}
              </div>
            </div>

            <ItemSearchFields
              search={search}
              setSearch={(search) => updateFilters({ search })}
              scope={scope}
              options={searchOptions}
              nameSearchAction={scope === 'equipment' ? (
                <span title={wornOnlyHint}>
                  <Checkbox
                    size="sm"
                    label={wornOnlyLabel}
                    aria-description={wornOnlyHint}
                    checked={wornOnly}
                    onChange={checked => updateFilters({ wornOnly: checked, locationTab: checked ? 'backpack' : locationTab })}
                  />
                </span>
              ) : scope === 'scrolls' && (
                <>
                  <span title={sevenHint}>
                    <Checkbox
                      size="sm"
                      label={scrollSevenLabel}
                      aria-description={sevenHint}
                      checked={scrollSevenFilter === 'both'}
                      onChange={checked => updateFilters({ scrollSevenFilter: checked ? 'both' : 'all' })}
                    />
                  </span>
                  {!canPredictScroll && <span className="combobox-logic-hint">{sevenHint}</span>}
                </>
              )}
            />

            <div className="filter-grid-2">
              {scope === 'equipment' && (
                <Select
                  label="职业"
                  value={styleFilter}
                  options={[
                    { value: 'all', label: '全部' },
                    { value: 'samurai', label: '武士' },
                    { value: 'ninja', label: '忍者' },
                  ]}
                  onChange={(nextStyle) => {
                    const nextOpts = buildEnhancedArtOptions(scopedItems, codex?.enhanced_martial_arts, {
                      style: nextStyle,
                      weaponCategory: categoryFilter,
                    });
                    updateFilters({
                      styleFilter: nextStyle,
                      enhancedArts: pruneEnhancedArts(enhancedArts, nextOpts),
                    });
                  }}
                />
              )}
              <Select
                label="部位"
                value={categoryFilter}
                options={categoryOptions}
                searchable
                searchPlaceholder="筛选部位…"
                onChange={(nextCat) => {
                  const canEnh = acceptsEnhancedArt(nextCat);
                  const nextOpts = canEnh
                    ? buildEnhancedArtOptions(scopedItems, codex?.enhanced_martial_arts, {
                        style: styleFilter,
                        weaponCategory: nextCat,
                      })
                    : [];
                  updateFilters({
                    categoryFilter: nextCat,
                    weaponMark: acceptsWeaponMark(nextCat) ? weaponMark : 'all',
                    enhancedArtMode: canEnh ? enhancedArtMode : 'any',
                    enhancedArts: canEnh ? pruneEnhancedArts(enhancedArts, nextOpts) : [],
                  });
                }}
              />

              {scope === 'equipment' && (
                <WeaponMarkSelect
                  value={weaponMark}
                  disabled={!acceptsWeaponMark(categoryFilter)}
                  onChange={(weaponMark) => updateFilters({ weaponMark })}
                />
              )}
              {scope === 'equipment' && (
                <EnhancedArtSelect
                  value={enhancedArtMode}
                  disabled={!acceptsEnhancedArt(categoryFilter)}
                  onChange={(nextMode) => updateFilters({
                    enhancedArtMode: nextMode,
                    enhancedArts: nextMode === 'none' ? [] : enhancedArts,
                  })}
                />
              )}
              {scope === 'equipment' && acceptsEnhancedArt(categoryFilter) && enhancedArtMode !== 'none' && (
                <div style={{ gridColumn: '1 / -1' }}>
                  <MultiSelectCombobox
                    label="指定强化武技"
                    options={warehouseEnhancedArtOptions}
                    selected={enhancedArts}
                    placeholder="搜索神宝强化武技…"
                    emptyLabel="当前武器无匹配强化武技"
                    onSelectedChange={(nextArts) => updateFilters({ enhancedArts: nextArts })}
                  />
                </div>
              )}
              <Select
                label="最低品质"
                value={minRarity}
                options={[
                  { value: 0, label: '不限' },
                  { value: 4, label: '神器+' },
                  { value: 5, label: '仅神宝' },
                ]}
                onChange={(minRarity) => updateFilters({ minRarity })}
              />

              <Select<StarFilterMode>
                label="星号筛选"
                value={starFilter}
                options={starFilterOptions}
                onChange={(starFilter) => updateFilters({ starFilter })}
              />

              <label className="air-field">
                <span className="air-field__label">最低 ＋值</span>
                <Input
                  size="sm"
                  type="number"
                  min={0}
                  max={120}
                  value={minPlus}
                  onChange={e => updateFilters({ minPlus: Math.max(0, Number(e.target.value) || 0) })}
                />
              </label>

              {scope !== 'scrolls' ? (
                <Select<LockFilterMode>
                  label="锁定状态"
                  value={lockFilter}
                  options={[
                    { value: 'all', label: '不限' },
                    { value: 'locked', label: '仅已锁定' },
                    { value: 'unlocked', label: '仅未锁定' },
                  ]}
                  onChange={(lockFilter) => updateFilters({ lockFilter })}
                />
              ) : (
                <Select<ScrollUnlockFilterMode>
                  label="解锁状态"
                  value={scrollUnlockFilter}
                  options={[
                    { value: 'all', label: '全部' },
                    { value: 'unlocked', label: '仅已解锁' },
                    { value: 'unrevealed', label: '仅未解锁' },
                  ]}
                  onChange={(scrollUnlockFilter) => updateFilters({ scrollUnlockFilter })}
                />
              )}

              <Select label="排序" value={sortBy} options={sortOptions} onChange={(sortBy) => updateFilters({ sortBy })} />
            </div>
          </div>

          {sortHint && <p className="combobox-logic-hint" style={{ margin: '0.6rem 0 0' }}>{sortHint}</p>}
          {scope === 'equipment' && styleFilter !== 'all' && (
            <p className="combobox-logic-hint" style={{ margin: '0.6rem 0 0' }}>
              包含通用装备。职业未识别的物品仅在「全部」中显示。
            </p>
          )}
        </aside>

        {/* Column 2: Results List with 背包 / 仓库 Tabs, On-Demand Batch Bar & Adaptive Virtual Scroll */}
        <section
          className="panel list-panel"
          tabIndex={0}
          aria-label="筛选结果列表（方向键切换，L 键快速锁定或解锁）"
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              moveSelection(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              moveSelection(-1);
            } else if (
              (e.key === 'l' || e.key === 'L') &&
              !e.repeat && !isFiltering && !e.metaKey && !e.ctrlKey && !e.altKey &&
              e.target === e.currentTarget &&
              selectedItem && scope !== 'scrolls' && writable && !selectedItem.has_unknown_fields
            ) {
              e.preventDefault();
              onStageLocks([selectedItem], !selectedItem.locked);
            }
          }}
        >
          {/* Top Tabs: 背包 vs 仓库 + Inline Select-All */}
          <div className="list-top-controls">
            {showLocationTabs ? (
              <Tabs
                size="sm"
                ariaLabel="存放位置"
                value={locationTab}
                onChange={locationTab => setCurrentFilters({ ...currentFilters, locationTab })}
                items={[
                  {
                    value: 'backpack',
                    label: `背包 ${tabCounts.backpack}`,
                    badge: <span className="location-cap-pill">{totalBagUsed}/{BACKPACK_CAPACITY_LIMIT}</span>,
                  },
                  {
                    value: 'storehouse',
                    label: `仓库 ${tabCounts.storehouse}`,
                    badge: <span className="location-cap-pill">{totalStorehouseUsed}/{STOREHOUSE_CAPACITY_LIMIT}</span>,
                  },
                ]}
              />
            ) : (
              <strong>绘卷 {filtered.length}</strong>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              {scope !== 'scrolls' && (
                <Checkbox
                  size="sm"
                  checked={allChecked}
                  indeterminate={someChecked}
                  disabled={allSelectableKeys.length === 0}
                  onChange={toggleSelectAll}
                  label={
                    checkedItems.length > 0
                      ? `已选 ${checkedItems.length}/${allSelectableKeys.length}`
                      : `全选 (${allSelectableKeys.length})`
                  }
                />
              )}
              {scope === 'scrolls' && scopeCounts.unrevealed_scrolls > 0 && (
                <Button
                  size="sm"
                  variant={revealAllScrolls ? 'primary' : 'ghost'}
                  aria-pressed={revealAllScrolls}
                  title={revealAllScrolls ? '点击隐藏所有未解锁绘卷的词条' : '点击显示所有未解锁绘卷的词条'}
                  onClick={() => {
                    setRevealAllScrolls(prev => !prev);
                    setScrollRevealOverrides({});
                  }}
                >
                  {revealAllScrolls ? <EyeOff size={12} /> : <Eye size={12} />}
                  {revealAllScrolls ? '隐藏未解锁词条' : `显示未解锁词条 (${scopeCounts.unrevealed_scrolls})`}
                </Button>
              )}
              {compareKeys.length > 0 && (
                <Button size="sm" onClick={() => setCompareOpen(true)}>
                  查看对比 ({compareKeys.length})
                </Button>
              )}
            </div>
          </div>

          {/* On-Demand Batch Action Bar (appears only when >=1 item is checked) */}
          {scope !== 'scrolls' && checkedItems.length > 0 && (
            <div className="batch-action-bar batch-action-bar-active">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong>已勾选 {checkedItems.length} 件</strong>
                <Button size="sm" variant="ghost" onClick={() => setCheckedKeys([])}>
                  取消选择
                </Button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {scope === 'equipment' && transferOverflow > 0 && (
                  <Badge tone="danger">
                    <AlertTriangle size={11} />
                    {transferTargetLabel}超出上限 {transferOverflow} 件（余 {transferTargetRemaining}）
                  </Badge>
                )}
                <Button size="sm" disabled={!writable || isFiltering} onClick={handleBatchToggleLock}>
                  {allCheckedLocked ? <Unlock size={12} /> : <Lock size={12} />}
                  {allCheckedLocked
                    ? `全部解锁 (${checkedItems.length})`
                    : `全部锁定 (${checkedItems.length})`}
                </Button>

                {scope === 'equipment' && (
                  <Button
                    size="sm"
                    variant={checkedTransferable.length > 0 && transferOverflow === 0 ? 'primary' : 'secondary'}
                    disabled={!canTransfer || isFiltering || checkedTransferable.length === 0}
                    onClick={() => handleBatchTransfer()}
                    title={
                      checkedTransferable.length === 0
                        ? '请勾选可转移的未穿戴装备'
                        : locationTab === 'backpack'
                          ? `暂存移入仓库（当前 ${totalStorehouseUsed}/${STOREHOUSE_CAPACITY_LIMIT}）`
                          : `暂存移入背包（当前 ${totalBagUsed}/${BACKPACK_CAPACITY_LIMIT}）`
                    }
                  >
                    <ArrowRightLeft size={12} />
                    {locationTab === 'backpack'
                      ? `移入仓库 (${checkedTransferable.length})`
                      : `移入背包 (${checkedTransferable.length})`}
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Infinite-Scroll Paginated List */}
          <div
            ref={listViewportRef}
            className="item-list item-list-fixed"
            role="listbox"
            style={isFiltering ? { opacity: 0.72 } : undefined}
          >
            {filtered.length === 0 ? (() => {
              const otherTab = locationTab === 'backpack' ? 'storehouse' : 'backpack';
              const otherLabel = otherTab === 'storehouse' ? '仓库' : '背包';
              const otherCount = tabCounts[otherTab];
              return (
                <div className="warehouse-empty">
                  <div>
                    {showLocationTabs
                      ? `「${locationTab === 'backpack' ? '背包' : '仓库'}」当前无匹配${scope === 'soul_cores' ? '魂核' : '装备'}`
                      : '当前筛选条件下无匹配物品'}
                  </div>
                  <div className="warehouse-empty-actions">
                    {showLocationTabs && otherCount > 0 && (
                      <Button
                        size="sm"
                        variant="primary"
                        onClick={() => setCurrentFilters({ ...currentFilters, locationTab: otherTab })}
                      >
                        {otherLabel}中有 {otherCount} 件匹配 → 切换查看
                      </Button>
                    )}
                    {hasActiveFilters && (
                      <Button size="sm" onClick={() => selectTemplate()}>
                        重置筛选条件
                      </Button>
                    )}
                  </div>
                </div>
              );
            })() : (
              <div>
                {pages.map((page, index) => <WarehousePage key={index} viewport={listViewportRef}
                  selected={!!selectedKey && page.some(it => stableKey(it) === selectedKey)}>
                  {() => page.map((it) => {
                    const key = stableKey(it);
                    const isSel = selectedItem ? stableKey(selectedItem) === key : false;
                    const isCmp = compareKeys.includes(key);
                    const isChk = checkedSet.has(key);
                    const isStaged = stagedUidSet.has(it.uid);
                    const unrevealedScroll = isScrollUnrevealed(it);
                    const scrollVisible = isScrollEffectsVisible(it);
                    const seven = scrollSevenStatus(it);

                    return (
                      <div
                        key={key}
                        data-item-key={key}
                        role="option"
                        aria-selected={isSel}
                        className={`item-row r-${Math.min(5, it.rarity)}`}
                        onClick={() => setSelectedKey(key)}
                      >
                        <div className={scope === 'scrolls' ? 'scroll-item-row' : 'item-row-with-check'}>
                          {scope !== 'scrolls' && (
                            <div className="row-check-wrap" onClick={(e) => e.stopPropagation()}>
                              <Checkbox
                                size="sm"
                                disabled={!selectable || it.has_unknown_fields}
                                checked={isChk && !it.has_unknown_fields}
                                aria-label={`选择 ${it.name}`}
                                onChange={() => toggleCheckKey(key)}
                              />
                            </div>
                          )}

                          <div style={{ minWidth: 0, display: 'grid', gap: '0.24rem' }}>
                            <div className="item-row-top">
                              <div className="item-name-group">
                                {scope !== 'scrolls' ? (
                                  <Button
                                    size="xs"
                                    variant="ghost"
                                    iconOnly
                                    disabled={!writable || isFiltering || it.has_unknown_fields}
                                    aria-label={it.locked ? `解锁 ${it.name}` : `锁定 ${it.name}`}
                                    title={
                                      !writable
                                        ? '锁定不可用，请查看顶部兼容状态'
                                        : it.has_unknown_fields
                                          ? '含未识别字段，不可变更锁定'
                                          : it.locked
                                            ? '点击暂存解锁'
                                            : '点击暂存锁定'
                                    }
                                    onClick={e => {
                                      e.stopPropagation();
                                      onStageLocks([it], !it.locked);
                                    }}
                                  >
                                    {it.locked ? <Lock size={13} color="var(--gold)" /> : <Unlock size={13} />}
                                  </Button>
                                ) : (
                                  it.locked ? (
                                    <Lock size={13} style={{ color: 'var(--gold)' }} />
                                  ) : (
                                    <Unlock size={13} style={{ color: 'var(--subtle)' }} />
                                  )
                                )}
                                <span className={`item-name r-text-${Math.min(5, it.rarity)}`}>{it.name}</span>
                                {unrevealedScroll && (
                                  <Button
                                    className="item-toggle"
                                    size="xs"
                                    variant={scrollVisible ? 'subtle' : 'ghost'}
                                    iconOnly
                                    aria-pressed={scrollVisible}
                                    aria-label={scrollVisible ? '隐藏未解锁词条' : '显示未解锁词条'}
                                    title={scrollVisible ? '点击隐藏未解锁词条' : '点击显示具体词条'}
                                    onClick={e => {
                                      e.stopPropagation();
                                      toggleScrollReveal(it);
                                    }}
                                  >
                                    {scrollVisible ? <EyeOff size={13} /> : <Eye size={13} />}
                                  </Button>
                                )}
                                <span style={{ fontSize: '0.76rem', color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                                  Lv.{it.level}
                                  {it.plus_value > 0 ? ` (+${it.plus_value})` : ''}
                                </span>
                                {sortBy === 'weight' && (it.kind === 'armor' || it.kind === 'accessory') && (
                                  <Badge tone="neutral">
                                    {weightLabel(it)}
                                  </Badge>
                                )}
                                {it.kind === 'armor' && armorToughnessLabel(it) && (
                                  <Badge tone="neutral">
                                    {armorToughnessLabel(it)}
                                  </Badge>
                                )}
                                {scope === 'scrolls' && (
                                  <span className="scroll-row-status">
                                    {seven === 'owned' && <Badge tone="gold">已有 7 条</Badge>}
                                    {seven === 'potential' && showSevenPrediction(it) && (
                                      <Badge tone="accent" title={seventhAffixHint(it)}>可达 7 条</Badge>
                                    )}
                                    {unrevealedScroll && <Badge tone="neutral">未解锁</Badge>}
                                    {it.scroll_remaining_attempts != null && (
                                      <Badge tone={it.scroll_remaining_attempts === 0 ? 'warning' : 'neutral'}>
                                        余 {it.scroll_remaining_attempts} 次
                                      </Badge>
                                    )}
                                  </span>
                                )}
                              </div>

                              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                                {isStaged && (
                                  <Badge tone="accent">
                                    待写入
                                  </Badge>
                                )}
                                {isWorn(it) && (
                                  <Badge tone="accent">
                                    穿戴中
                                  </Badge>
                                )}
                                {it.equipped_onmyo_seat && (
                                  <Badge tone="accent">
                                    {it.equipped_onmyo_seat}
                                  </Badge>
                                )}
                                {!isWorn(it) &&
                                  !it.equipped_onmyo_seat &&
                                  it.referenced_by_sets.length > 0 && (
                                    <Badge tone="warning">
                                      配装中
                                    </Badge>
                                  )}
                                <Button
                                  className="row-compare"
                                  size="xs"
                                  variant={isCmp ? 'primary' : 'ghost'}
                                  aria-pressed={isCmp}
                                  onClick={e => {
                                    e.stopPropagation();
                                    toggleCompare(key);
                                  }}
                                >
                                  {isCmp ? '已加入' : '对比'}
                                </Button>
                              </div>
                            </div>

                            <ItemSummary variant="warehouse" item={it} visible={scrollVisible} styleKind={getItemStyle(it)} />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </WarehousePage>)}
                <InfiniteScroll
                  root={listViewportRef}
                  rootMargin="260px 0px"
                  hasMore={hasMoreItems}
                  count={visibleCount}
                  label={`加载更多 · 已显示 ${Math.min(visibleCount, filtered.length)} / ${filtered.length} 件`}
                  onLoadMore={() => setVisibleCount(prev => Math.min(filtered.length, prev + WAREHOUSE_PAGE_SIZE))}
                />
                {!hasMoreItems && filtered.length > WAREHOUSE_PAGE_SIZE && (
                  <div className="list-load-more list-load-end">
                    已显示全部 {filtered.length} 件
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Column 3: Clean Detail Inspector with Inline Expandable Grace/Set */}
        <aside className="panel sticky-col">
          {!selectedItem ? (
            <div style={{ color: 'var(--muted)', padding: '1rem 0' }}>选择一件物品查看属性</div>
          ) : (
            <div>
              <div style={{ marginBottom: '0.85rem', paddingBottom: '0.8rem', borderBottom: '1px solid var(--line)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <div className={`r-text-${Math.min(5, selectedItem.rarity)}`} style={{ fontSize: '1.08rem', fontWeight: 700 }}>
                    {selectedItem.name}
                  </div>
                  <WeaponTraitRow item={selectedItem} />
                  {isScrollUnrevealed(selectedItem) && (() => {
                    const vis = isScrollEffectsVisible(selectedItem);
                    return (
                      <Button
                        className="item-toggle"
                        size="xs"
                        variant={vis ? 'subtle' : 'ghost'}
                        iconOnly
                        aria-pressed={vis}
                        aria-label={vis ? '隐藏未解锁词条' : '显示未解锁词条'}
                        title={vis ? '点击隐藏未解锁词条' : '点击显示具体词条'}
                        onClick={() => toggleScrollReveal(selectedItem)}
                      >
                        {vis ? <EyeOff size={15} /> : <Eye size={15} />}
                      </Button>
                    );
                  })()}
                </div>
                {selectedItem.kind === 'scroll' && selectedItem.scroll_seed != null && (
                  <ScrollId key={selectedItem.scroll_seed} id={selectedItem.scroll_seed} />
                )}
                <div className="inspector-meta-row">
                  <span>
                    {selectedItem.rarity_name} · {selectedItem.category} · Lv.{selectedItem.level}
                    {selectedItem.plus_value > 0 ? ` (+${selectedItem.plus_value})` : ''} ·{' '}
                    {selectedItem.location === 'backpack' ? '背包' : selectedItem.location === 'storehouse' ? '仓库' : '绘卷'}
                    {selectedItem.kind === 'armor' && selectedItem.base_toughness != null && (
                      <> · 基础坚忍 {selectedItem.base_toughness}</>
                    )}
                    {selectedItem.scroll_unlocked != null && (
                      <> · {selectedItem.scroll_unlocked ? '已解锁' : '未解锁'}</>
                    )}
                    {selectedItem.scroll_remaining_attempts != null && (
                      <> · 剩余 {selectedItem.scroll_remaining_attempts} 次</>
                    )}
                    {selectedItem.scroll_painted && <> · 已添画</>}
                  </span>
                  {lockSummaryBadge && (
                    <Badge tone={lockSummaryBadge.tone}>
                      {lockSummaryBadge.label}
                    </Badge>
                  )}
                </div>

                {selectedSeven === 'owned' && isScrollUnrevealed(selectedItem) && (
                  <div className="combobox-logic-hint">已有 7 条，通关解锁后即可装备。</div>
                )}
                {isScrollUnrevealed(selectedItem) && selectedSeven !== 'owned' && !showSevenPrediction(selectedItem) && canPlan('scroll') && (
                  <div className="combobox-logic-hint">未解锁绘卷默认隐藏预测，可勾选「{scrollSevenLabel}」查看。</div>
                )}
                {selectedSeven === 'potential' && showSevenPrediction(selectedItem) && (
                  <div className="combobox-logic-hint">
                    {seventhAffixHint(selectedItem)}
                  </div>
                )}

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 10 }}>
                  {selectedItem.location !== 'scrolls' && (
                    <Button
                      size="sm"
                      variant={selectedItem.locked ? 'secondary' : 'primary'}
                      disabled={!writable || isFiltering || selectedItem.has_unknown_fields}
                      onClick={() => onStageLocks([selectedItem], !selectedItem.locked)}
                    >
                      {selectedItem.locked ? <Unlock size={11} /> : <Lock size={11} />}
                      {selectedItem.locked ? '解锁' : '锁定'}
                    </Button>
                  )}
                  {isTransferableEquipment(selectedItem) && (
                    <Button
                      size="sm"
                      disabled={!canTransfer || isFiltering || selectedItem.has_unknown_fields}
                      title={
                        selectedItem.location === 'backpack'
                          ? `暂存移入仓库（当前 ${totalStorehouseUsed}/${STOREHOUSE_CAPACITY_LIMIT}）`
                          : `暂存移入背包（当前 ${totalBagUsed}/${BACKPACK_CAPACITY_LIMIT}）`
                      }
                      onClick={() => handleBatchTransfer([selectedItem], false)}
                    >
                      <ArrowRightLeft size={11} />
                      {selectedItem.location === 'backpack' ? '移入仓库' : '移入背包'}
                    </Button>
                  )}
                  {(selectedItem.kind === 'scroll' ||
                    selectedItem.kind === 'soul_core' ||
                    selectedItem.kind === 'melee_weapon' ||
                    selectedItem.kind === 'ranged_weapon' ||
                    selectedItem.kind === 'armor' ||
                    selectedItem.kind === 'accessory') && (
                    <Button
                      size="sm"
                      variant={selectedItem.location === 'scrolls' ? 'primary' : 'secondary'}
                      disabled={!canPlan(selectedItem.kind)}
                      title={planDisabledReason?.(selectedItem.kind)}
                      onClick={() => setPlannerItem(selectedItem)}
                    >
                      <Sparkles size={11} />{' '}
                      {selectedItem.kind === 'scroll'
                        ? '洗词条规划'
                        : selectedItem.kind === 'soul_core'
                          ? '魂核洗词条'
                          : selectedItem.grace_name && selectedItem.kind !== 'accessory'
                            ? '洗恩宠 / 加工'
                            : '锻造铺加工池'}
                    </Button>
                  )}
                  {sameNameCount > 1 && (
                    <Button size="sm" onClick={compareAllSameName}>
                      <Copy size={11} /> 同名对比 ({sameNameCount > 12 ? `12/${sameNameCount}` : sameNameCount})
                    </Button>
                  )}
                </div>
              </div>

              {selectedUsage.length > 0 && (
                <div className="protect-box">
                  <div style={{ fontWeight: 650, color: 'var(--accent)', marginBottom: 4 }}>
                    <Shield size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                    使用中保护
                  </div>
                  {selectedUsage.map((r, idx) => (
                    <div key={idx}>• {r}</div>
                  ))}
                </div>
              )}

              {selectedItem.has_unknown_fields && (
                <div className="danger-box">
                  <AlertTriangle size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                  含未识别字段，已排除在锁定、解锁和转仓操作之外。
                </div>
              )}

              {selectedItem.kind === 'soul_core' && (
                <div>
                  <div className="equipment-summary soul-talismans">{talismanLinks(selectedItem)}</div>
                  <p className="page-desc">{soulReferenceNote}</p>
                </div>
              )}
              <div className="section-head">
                <span>特殊效果（{selectedItem.affix_slot_count} 槽）</span>
              </div>

              <div className="affix-list">
                {selectedItem.effects.map((e) => {
                  const scrollVisible = isScrollEffectsVisible(selectedItem);
                  if (!scrollVisible && !e.is_fixed) {
                    return (
                      <div key={e.slot} className="affix-row" data-masked="true">
                        <div className="affix-masked" style={{ fontSize: '0.83rem' }}>
                          ？？？
                        </div>
                        <div className="affix-masked" style={{ fontSize: '0.73rem' }}>
                          未解锁
                        </div>
                      </div>
                    );
                  }

                  const isGraceOrSet = e.is_grace || e.is_set_bonus;
                  const setDef = isGraceOrSet ? setDefByName.get(e.name) : undefined;
                  const isExpanded = isGraceOrSet && expandedSetName === e.name;

                  if (isGraceOrSet && setDef) {
                    return (
                      <div key={e.slot} className="affix-set-expandable">
                        <button
                          type="button"
                          className="affix-set-trigger"
                          aria-expanded={isExpanded}
                          onClick={() => setExpandedSetName(isExpanded ? null : e.name)}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                            <span className={e.is_grace ? 'affix-grace' : 'affix-set'} style={{ fontSize: '0.84rem' }}>
                              {effectDisplayName(e, selectedItem.rarity)}
                            </span>
                          </div>
                          <span style={{ fontSize: '0.73rem', color: 'var(--muted)', flexShrink: 0 }}>
                            {isExpanded ? '收起效果' : '查看套装效果'}
                          </span>
                        </button>
                        {isExpanded && <SetBonusTiers set={setDef} showEthereal={selectedItem.rarity === 5} />}
                      </div>
                    );
                  }

                  return (
                    <div key={e.slot} className="affix-row" data-star={e.is_star ? 'true' : undefined}>
                      <div
                        className={
                          !e.recognized
                            ? 'affix-unknown'
                            : e.is_grace
                              ? 'affix-grace'
                              : e.is_set_bonus
                                ? 'affix-set'
                                : e.is_star
                                  ? 'affix-star'
                                  : undefined
                        }
                        style={{ fontSize: '0.83rem' }}
                      >
                        {e.is_star ? '★ ' : ''}
                        <ItemEffectLink effect={e}>{effectDisplayName(e, selectedItem.rarity)}</ItemEffectLink>
                      </div>
                      <div
                        style={{
                          fontWeight: 650,
                          fontVariantNumeric: 'tabular-nums',
                          color: e.is_star ? 'var(--gold-bright)' : 'var(--text-strong)',
                        }}
                      >
                        {e.formatted_value}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>
      </div>

      {compareOpen && compareItems.length > 0 && (
        <CompareDialog
          writable={writable}
          items={compareItems}
          stagedUidSet={stagedUidSet}
          isVisible={isScrollEffectsVisible}
          onReveal={toggleScrollReveal}
          onStageLocks={onStageLocks}
          onRemove={(it) => toggleCompare(stableKey(it))}
          onClear={() => {
            setCompareKeys([]);
            setCompareOpen(false);
          }}
          onClose={() => setCompareOpen(false)}
        />
      )}

      {showSaveTemplate && (
        <SaveTemplateDialog
          templates={scopeTemplates}
          scope={scope}
          filters={currentFilters}
          onSave={saveTemplate}
          onClose={() => setShowSaveTemplate(false)}
        />
      )}

      {plannerItem?.kind === 'scroll' && canPlan('scroll') && (
        <ScrollPlannerDialog
          item={plannerItem}
          onClose={() => setPlannerItem(null)}
        />
      )}
      {plannerItem?.kind === 'soul_core' && canPlan('soul_core') && (
        <SoulCorePlannerDialog
          item={plannerItem}
          onClose={() => setPlannerItem(null)}
        />
      )}
      {plannerItem && canPlan(plannerItem.kind) &&
        (plannerItem.kind === 'melee_weapon' ||
          plannerItem.kind === 'ranged_weapon' ||
          plannerItem.kind === 'armor' ||
          plannerItem.kind === 'accessory') && (
          <EquipmentPlannerDialog
            item={plannerItem}
            onClose={() => setPlannerItem(null)}
          />
        )}

      {/* Capacity Overflow Alert Dialog */}
      <Dialog
        open={!!capacityAlert}
        hideCloseButton
        ariaLabel="容量提示"
        className="panel"
        onClose={() => setCapacityAlert(null)}
      >
        {capacityAlert && (
          <>
            <h2>{capacityAlert.targetLabel}空间不足</h2>
            <div className="danger-box">
              <AlertTriangle size={13} style={{ verticalAlign: -2, marginRight: 5 }} />
              <strong>{capacityAlert.targetLabel}容量超出上限，无法移入！</strong>
              <div style={{ marginTop: 4 }}>
                当前 {capacityAlert.targetLabel} 已有{' '}
                <strong>
                  {capacityAlert.targetUsed} / {capacityAlert.targetLimit}
                </strong>{' '}
                件（剩余空位{' '}
                <strong>{Math.max(0, capacityAlert.targetLimit - capacityAlert.targetUsed)}</strong>{' '}
                件），本次勾选了 <strong>{capacityAlert.requested}</strong> 件可转移装备，超出上限{' '}
                <strong>{capacityAlert.overflow}</strong> 件。请减少勾选数量或先清理目标空间。
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <Button variant="primary" onClick={() => setCapacityAlert(null)}>
                我知道了
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
});
