import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  ARMOR_PARTS, defaultWarehouseFilters, templateFilters, visibleStarCount, warehouseMatcher,
  type LockFilterMode, type ScrollUnlockFilterMode, type StarFilterMode, type WarehouseFilters, type WarehouseTemplate,
} from './warehouseFilters';
import { Dialog } from './Dialog';
import {
  buildEnhancedArtOptions,
  EnhancedArtSelect,
  pruneEnhancedArts,
  WeaponMarkSelect,
  WeaponTraitRow,
} from './WeaponMark';
import { ItemSummary } from './ItemSummary';
import { soulReferenceNote, soulTalismanLabels } from '../storage/soulCores';
import { CompareDialog } from './CompareDialog';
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
const VIRTUAL_ROW_HEIGHT = 78;
const VIRTUAL_OVERSCAN = 10;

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
  onQuickCleanup: () => void;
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

function isTransferableEquipment(it: InventoryItem): boolean {
  if (it.kind === 'soul_core' || it.kind === 'scroll') return false;
  if (isWorn(it) || it.equipped_onmyo_seat) return false;
  return it.location === 'backpack' || it.location === 'storehouse';
}

export function WarehouseView({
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
  externalGraceFilter,
  externalEnhancedArtFilter,
  onStageLocks,
  onStageTransfers,
}: WarehouseViewProps) {
  const [currentFilters, setCurrentFilters] = useState(defaultWarehouseFilters);
  const {
    search, categoryFilter, weaponMark, styleFilter, minRarity, minPlus,
    starFilter, lockFilter, scrollUnlockFilter, locationTab,
  } = currentFilters;
  const enhancedArtMode = currentFilters.enhancedArtMode ?? 'any';
  const enhancedArts = currentFilters.enhancedArts ?? [];
  const showLocationTabs = scope === 'equipment' || scope === 'soul_cores';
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

  // Virtual scroll state for fixed-height list (no pagination)
  const listViewportRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);

  const capacityDialogRef = useRef<HTMLDialogElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const dlg = capacityDialogRef.current;
    if (!dlg) return;
    if (capacityAlert && !dlg.open) dlg.showModal();
    if (!capacityAlert && dlg.open) dlg.close();
  }, [capacityAlert]);

  useEffect(() => {
    const el = listViewportRef.current;
    if (!el) return;
    setViewportHeight(el.clientHeight || 560);
    const observer = new ResizeObserver(() => {
      setViewportHeight(el.clientHeight || 560);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setCheckedKeys([]);
  }, [scope, locationTab]);

  useEffect(() => {
    if (listViewportRef.current) {
      listViewportRef.current.scrollTop = 0;
      setScrollTop(0);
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
    minRarity > 0 || minPlus > 0 || starFilter !== 'any' || lockFilter !== 'all' || scrollUnlockFilter !== 'all',
  );
  const hasActiveFilters = selectedTemplateId || hasCriteria || sortBy !== 'rarity' ||
    search.effectStarOnly !== defaultItemSearch.effectStarOnly ||
    search.matchAnyEffect !== defaultItemSearch.matchAnyEffect;

  // Filter items BEFORE splitting by 背包 / 仓库
  const filteredBeforeLocation = useMemo(() => {
    const matches = warehouseMatcher(currentFilters, getItemStyle, isScrollEffectsVisible);
    const res = scopedItems.filter(matches);
    res.sort(inventoryComparator(currentFilters.sortBy, getVisibleStarCount));
    return res;
  }, [scopedItems, currentFilters, getItemStyle, isScrollEffectsVisible, getVisibleStarCount]);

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
    return filteredBeforeLocation.filter((it) => it.location === locationTab);
  }, [filteredBeforeLocation, showLocationTabs, locationTab]);

  // Keep scrollTop valid if filter shrinks list
  useEffect(() => {
    if (listViewportRef.current && scrollTop > filtered.length * VIRTUAL_ROW_HEIGHT) {
      listViewportRef.current.scrollTop = 0;
      setScrollTop(0);
    }
  }, [filtered.length, scrollTop]);

  // Virtual scroll window slice
  const totalListHeight = filtered.length * VIRTUAL_ROW_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / VIRTUAL_ROW_HEIGHT) - VIRTUAL_OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / VIRTUAL_ROW_HEIGHT) + VIRTUAL_OVERSCAN * 2;
  const endIndex = Math.min(filtered.length, startIndex + visibleCount);
  const virtualItems = filtered.slice(startIndex, endIndex);
  const topSpacerHeight = startIndex * VIRTUAL_ROW_HEIGHT;
  const bottomSpacerHeight = Math.max(0, (filtered.length - endIndex) * VIRTUAL_ROW_HEIGHT);

  // Selection across ALL filtered items in current tab (simplified 全选!)
  const checkedSet = useMemo(() => new Set(checkedKeys), [checkedKeys]);
  const selectable = writable || (canTransfer && scope === 'equipment');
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

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someChecked;
    }
  }, [someChecked]);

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
    if (checkedItems.length === 0) return;
    onStageLocks(checkedItems, !allCheckedLocked, true);
  };

  const handleBatchTransfer = (targets: InventoryItem[] = checkedTransferable, clearSelection = true) => {
    if (!canTransfer || targets.length === 0) return;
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
    setSelectedKey(stableKey(filtered[nextIdx]));
    const el = listViewportRef.current;
    if (el) {
      const itemTop = nextIdx * VIRTUAL_ROW_HEIGHT;
      const itemBottom = itemTop + VIRTUAL_ROW_HEIGHT;
      if (itemTop < el.scrollTop) el.scrollTop = itemTop;
      else if (itemBottom > el.scrollTop + el.clientHeight) {
        el.scrollTop = itemBottom - el.clientHeight;
      }
    }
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

  const lockSummaryBadge = useMemo(() => {
    if (!selectedItem) return null;
    const pending = stagedLocks[selectedItem.uid];
    if (pending && selectedItem.location !== 'scrolls') {
      return {
        label: pending.cleanup ? `快速清理 · 待${pending.locked ? '锁定' : '解锁'}` : pending.workshop ? `待写入 · 工坊「${pending.workshop}」锁定` : pending.locked ? '待写入 · 锁定' : '待写入 · 解锁',
        tone: 'accent',
      };
    }
    if (!selectedItem.locked) return { label: '未锁定', tone: 'muted' };
    const origins = selectedLedger?.origins ?? [];
    const workshop = origins.find(o => o.kind === 'workshop');
    if (workshop) return { label: `已锁 · 工坊「${workshop.name}」`, tone: 'accent' };
    if (!origins.length || origins.some(o => o.kind === 'unknown')) {
      return { label: '已锁定', tone: 'brass' };
    }
    if (origins.some(o => o.kind === 'rule' && o.templates.includes('快速清理'))) {
      return { label: '已锁 · 快速清理', tone: 'success' };
    }
    if (origins.some((o) => o.kind === 'rule') && !origins.some((o) => o.kind === 'manual')) {
      return { label: '已锁 · 规则', tone: 'success' };
    }
    return { label: '已锁 · 手动', tone: 'brass' };
  }, [selectedItem, selectedLedger, stagedLocks]);

  return (
    <div>
      {/* Compact Page Header */}
      <div className="page-header" style={{ marginBottom: '0.65rem' }}>
        <div className="cleanup-entry">
          <h1 style={{ margin: 0 }}>仓库清理</h1>
          <button type="button" className="sm" onClick={onQuickCleanup}>
            <Brush size={13} /> 快速清理
          </button>
          <button
            type="button"
            className={`sm warehouse-filter-toggle ${compactFiltersOpen || hasCriteria ? 'primary' : ''}`}
            aria-expanded={compactFiltersOpen}
            onClick={() => setCompactFiltersOpen((v) => !v)}
          >
            <SlidersHorizontal size={12} />
            {compactFiltersOpen ? '收起筛选' : hasCriteria ? '筛选条件 · 已启用' : '筛选条件'}
          </button>
        </div>

        <div className="segmented" role="group" aria-label="物品大类">
          <button
            type="button"
            aria-pressed={scope === 'equipment'}
            onClick={() => changeScope('equipment')}
          >
            装备 ({scopeCounts.equipment})
          </button>
          <button
            type="button"
            aria-pressed={scope === 'soul_cores'}
            onClick={() => changeScope('soul_cores')}
          >
            魂核 ({scopeCounts.soul_cores})
          </button>
          <button
            type="button"
            aria-pressed={scope === 'scrolls'}
            onClick={() => changeScope('scrolls')}
          >
            绘卷 ({scopeCounts.scrolls})
          </button>
        </div>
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
                    <label title={tpl.name}>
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
                      aria-label={`删除模板 ${tpl.name}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                );
              })}
            </details>
          )}

          <div className="filter-form">
            <div className="section-head" style={{ marginBottom: 0 }}>
              <span>筛选条件</span>
              <div className="filter-actions">
                <button type="button" className="sm" onClick={() => setShowSaveTemplate(true)}>存为模板</button>
                {hasActiveFilters && (
                  <button
                    type="button"
                    className="quiet sm"
                    onClick={() => selectTemplate()}
                  >
                    重置
                  </button>
                )}
              </div>
            </div>

            <ItemSearchFields
              search={search}
              setSearch={(search) => updateFilters({ search })}
              scope={scope}
              options={searchOptions}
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
                    placeholder="搜索神宝强化武技（如 瑞云、拔即斩…）"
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

              <label className="field">
                最低 ＋值
                <input
                  type="number"
                  min={0}
                  max={120}
                  value={minPlus}
                  onChange={(e) => updateFilters({ minPlus: Math.max(0, Number(e.target.value) || 0) })}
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
              !e.metaKey && !e.ctrlKey && !e.altKey &&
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
              <div className="location-tabs" role="tablist" aria-label="存放位置">
                <button
                  type="button"
                  role="tab"
                  aria-selected={locationTab === 'backpack'}
                  onClick={() => setCurrentFilters({ ...currentFilters, locationTab: 'backpack' })}
                >
                  <span>背包</span>
                  <strong>{tabCounts.backpack}</strong>
                  <span className="location-cap-pill">
                    {totalBagUsed}/{BACKPACK_CAPACITY_LIMIT}
                  </span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={locationTab === 'storehouse'}
                  onClick={() => setCurrentFilters({ ...currentFilters, locationTab: 'storehouse' })}
                >
                  <span>仓库</span>
                  <strong>{tabCounts.storehouse}</strong>
                  <span className="location-cap-pill">
                    {totalStorehouseUsed}/{STOREHOUSE_CAPACITY_LIMIT}
                  </span>
                </button>
              </div>
            ) : (
              <div className="location-tabs" role="tablist" aria-label="存放位置">
                <button type="button" role="tab" aria-selected="true">
                  <span>绘卷</span>
                  <strong>{filtered.length}</strong>
                </button>
              </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
              {scope !== 'scrolls' && (
                <label className="select-all-label">
                  <input
                    ref={selectAllRef}
                    type="checkbox"
                    checked={allChecked}
                    disabled={allSelectableKeys.length === 0}
                    onChange={toggleSelectAll}
                  />
                  <span>
                    {checkedItems.length > 0
                      ? `已选 ${checkedItems.length}/${allSelectableKeys.length}`
                      : `全选 (${allSelectableKeys.length})`}
                  </span>
                </label>
              )}
              {scope === 'scrolls' && scopeCounts.unrevealed_scrolls > 0 && (
                <button
                  type="button"
                  className={`sm ${revealAllScrolls ? 'primary' : 'quiet'}`}
                  aria-pressed={revealAllScrolls}
                  title={revealAllScrolls ? '点击隐藏所有未解锁绘卷的词条' : '点击显示所有未解锁绘卷的词条'}
                  onClick={() => {
                    setRevealAllScrolls((prev) => !prev);
                    setScrollRevealOverrides({});
                  }}
                >
                  {revealAllScrolls ? <EyeOff size={12} /> : <Eye size={12} />}
                  {revealAllScrolls ? '隐藏未解锁词条' : `显示未解锁词条 (${scopeCounts.unrevealed_scrolls})`}
                </button>
              )}
              {compareKeys.length > 0 && (
                <button type="button" className="sm" onClick={() => setCompareOpen(true)}>
                  查看对比 ({compareKeys.length})
                </button>
              )}
            </div>
          </div>

          {/* On-Demand Batch Action Bar (appears only when >=1 item is checked) */}
          {scope !== 'scrolls' && checkedItems.length > 0 && (
            <div className="batch-action-bar batch-action-bar-active">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <strong>已勾选 {checkedItems.length} 件</strong>
                <button type="button" className="quiet sm" onClick={() => setCheckedKeys([])}>
                  取消选择
                </button>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                {scope === 'equipment' && transferOverflow > 0 && (
                  <span className="tag" data-tone="danger">
                    <AlertTriangle size={11} />
                    {transferTargetLabel}超出上限 {transferOverflow} 件（余 {transferTargetRemaining}）
                  </span>
                )}
                <button
                  type="button"
                  className="sm"
                  disabled={!writable}
                  onClick={handleBatchToggleLock}
                >
                  {allCheckedLocked ? <Unlock size={12} /> : <Lock size={12} />}
                  {allCheckedLocked
                    ? `全部解锁 (${checkedItems.length})`
                    : `全部锁定 (${checkedItems.length})`}
                </button>

                {scope === 'equipment' && (
                  <button
                    type="button"
                    className={checkedTransferable.length > 0 && transferOverflow === 0 ? 'primary sm' : 'sm'}
                    disabled={!canTransfer || checkedTransferable.length === 0}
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
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Fixed-Height Virtualized List (no pagination) */}
          <div
            ref={listViewportRef}
            className="item-list item-list-fixed"
            role="listbox"
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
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
                      <button
                        type="button"
                        className="primary sm"
                        onClick={() => setCurrentFilters({ ...currentFilters, locationTab: otherTab })}
                      >
                        {otherLabel}中有 {otherCount} 件匹配 → 切换查看
                      </button>
                    )}
                    {hasActiveFilters && (
                      <button type="button" className="sm" onClick={() => selectTemplate()}>
                        重置筛选条件
                      </button>
                    )}
                  </div>
                </div>
              );
            })() : (
              <div style={{ minHeight: totalListHeight }}>
                {topSpacerHeight > 0 && <div style={{ height: topSpacerHeight }} aria-hidden="true" />}
                {virtualItems.map((it) => {
                  const key = stableKey(it);
                  const isSel = selectedItem ? stableKey(selectedItem) === key : false;
                  const isCmp = compareKeys.includes(key);
                  const isChk = checkedSet.has(key);
                  const isStaged = stagedUidSet.has(it.uid);
                  const unrevealedScroll = isScrollUnrevealed(it);
                  const scrollVisible = isScrollEffectsVisible(it);

                  return (
                    <div
                      key={key}
                      role="option"
                      aria-selected={isSel}
                      className={`item-row r-${Math.min(5, it.rarity)}`}
                      style={{ height: VIRTUAL_ROW_HEIGHT }}
                      onClick={() => setSelectedKey(key)}
                    >
                      <div className={scope !== 'scrolls' ? 'item-row-with-check' : undefined}>
                        {scope !== 'scrolls' && (
                          <div className="row-check-wrap" onClick={(e) => e.stopPropagation()}>
                            <input
                              type="checkbox"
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
                                <button
                                  type="button"
                                  className="row-lock-btn"
                                  data-locked={it.locked ? 'true' : undefined}
                                  disabled={!writable || it.has_unknown_fields}
                                  aria-label={it.locked ? `解锁 ${it.name}` : `锁定 ${it.name}`}
                                  title={!writable ? '锁定不可用，请查看顶部兼容状态' : it.has_unknown_fields ? '含未识别字段，不可变更锁定' : it.locked ? '点击暂存解锁' : '点击暂存锁定'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onStageLocks([it], !it.locked);
                                  }}
                                >
                                  {it.locked ? <Lock size={13} /> : <Unlock size={13} />}
                                </button>
                              ) : (
                                it.locked ? (
                                  <Lock size={13} style={{ color: 'var(--gold)' }} />
                                ) : (
                                  <Unlock size={13} style={{ color: 'var(--subtle)' }} />
                                )
                              )}
                              <span className={`item-name r-text-${Math.min(5, it.rarity)}`}>{it.name}</span>
                              {unrevealedScroll && (
                                <button
                                  type="button"
                                  className="scroll-eye-btn"
                                  data-revealed={scrollVisible ? 'true' : undefined}
                                  aria-pressed={scrollVisible}
                                  aria-label={scrollVisible ? '隐藏未解锁词条' : '显示未解锁词条'}
                                  title={scrollVisible ? '点击隐藏未解锁词条' : '点击显示具体词条'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    toggleScrollReveal(it);
                                  }}
                                >
                                  {scrollVisible ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              )}
                              <span style={{ fontSize: '0.76rem', color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                                Lv.{it.level}
                                {it.plus_value > 0 ? ` (+${it.plus_value})` : ''}
                              </span>
                              {sortBy === 'weight' && (it.kind === 'armor' || it.kind === 'accessory') && (
                                <span className="tag" data-tone="muted">
                                  {weightLabel(it)}
                                </span>
                              )}
                              {it.kind === 'armor' && armorToughnessLabel(it) && (
                                <span className="tag" data-tone="muted">
                                  {armorToughnessLabel(it)}
                                </span>
                              )}
                              {unrevealedScroll && (
                                <span className="tag" data-tone="muted">
                                  未解锁
                                </span>
                              )}
                              {it.scroll_remaining_attempts != null && (
                                <span
                                  className="tag"
                                  data-tone={it.scroll_remaining_attempts === 0 ? 'warning' : 'muted'}
                                >
                                  余 {it.scroll_remaining_attempts} 次
                                </span>
                              )}
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                              {isStaged && (
                                <span className="tag" data-tone="accent">
                                  待写入
                                </span>
                              )}
                              {isWorn(it) && (
                                <span className="tag" data-tone="accent">
                                  穿戴中
                                </span>
                              )}
                              {it.equipped_onmyo_seat && (
                                <span className="tag" data-tone="accent">
                                  {it.equipped_onmyo_seat}
                                </span>
                              )}
                              {!isWorn(it) &&
                                !it.equipped_onmyo_seat &&
                                it.referenced_by_sets.length > 0 && (
                                  <span className="tag" data-tone="warning">
                                    配装中
                                  </span>
                                )}
                              <button
                                type="button"
                                className={`sm row-compare-btn ${isCmp ? 'primary' : 'quiet'}`}
                                aria-pressed={isCmp}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleCompare(key);
                                }}
                              >
                                {isCmp ? '已加入' : '对比'}
                              </button>
                            </div>
                          </div>

                          <ItemSummary variant="warehouse" item={it} visible={scrollVisible} styleKind={getItemStyle(it)} />
                        </div>
                      </div>
                    </div>
                  );
                })}
                {bottomSpacerHeight > 0 && <div style={{ height: bottomSpacerHeight }} aria-hidden="true" />}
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
                      <button
                        type="button"
                        className="scroll-eye-btn"
                        data-revealed={vis ? 'true' : undefined}
                        aria-pressed={vis}
                        aria-label={vis ? '隐藏未解锁词条' : '显示未解锁词条'}
                        title={vis ? '点击隐藏未解锁词条' : '点击显示具体词条'}
                        onClick={() => toggleScrollReveal(selectedItem)}
                      >
                        {vis ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                    );
                  })()}
                </div>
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
                    <span className="tag" data-tone={lockSummaryBadge.tone}>
                      {lockSummaryBadge.label}
                    </span>
                  )}
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 10 }}>
                  {selectedItem.location !== 'scrolls' && (
                    <button
                      type="button"
                      className={selectedItem.locked ? 'sm' : 'primary sm'}
                      disabled={!writable || selectedItem.has_unknown_fields}
                      onClick={() => onStageLocks([selectedItem], !selectedItem.locked)}
                    >
                      {selectedItem.locked ? <Unlock size={11} /> : <Lock size={11} />}
                      {selectedItem.locked ? '解锁' : '锁定'}
                    </button>
                  )}
                  {isTransferableEquipment(selectedItem) && (
                    <button
                      type="button"
                      className="sm"
                      disabled={!canTransfer || selectedItem.has_unknown_fields}
                      title={
                        selectedItem.location === 'backpack'
                          ? `暂存移入仓库（当前 ${totalStorehouseUsed}/${STOREHOUSE_CAPACITY_LIMIT}）`
                          : `暂存移入背包（当前 ${totalBagUsed}/${BACKPACK_CAPACITY_LIMIT}）`
                      }
                      onClick={() => handleBatchTransfer([selectedItem], false)}
                    >
                      <ArrowRightLeft size={11} />
                      {selectedItem.location === 'backpack' ? '移入仓库' : '移入背包'}
                    </button>
                  )}
                  {(selectedItem.kind === 'scroll' ||
                    selectedItem.kind === 'soul_core' ||
                    selectedItem.kind === 'melee_weapon' ||
                    selectedItem.kind === 'ranged_weapon' ||
                    selectedItem.kind === 'armor' ||
                    selectedItem.kind === 'accessory') && (
                    <button
                      type="button"
                      className={selectedItem.location === 'scrolls' ? 'primary sm' : 'sm'}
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
                    </button>
                  )}
                  {sameNameCount > 1 && (
                    <button type="button" className="sm" onClick={compareAllSameName}>
                      <Copy size={11} /> 同名对比 ({sameNameCount > 12 ? `12/${sameNameCount}` : sameNameCount})
                    </button>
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
                  <div className="equipment-summary">
                    {soulTalismanLabels(selectedItem).map(({ seat, label }) => (
                      <span key={seat} className="soul-talisman">{label}</span>
                    ))}
                  </div>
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
                        {effectDisplayName(e, selectedItem.rarity)}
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
        ref={capacityDialogRef}
        className="panel"
        onDismiss={() => setCapacityAlert(null)}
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
              <button type="button" className="primary" onClick={() => setCapacityAlert(null)}>
                我知道了
              </button>
            </div>
          </>
        )}
      </Dialog>
    </div>
  );
}
