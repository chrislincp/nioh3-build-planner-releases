import { Badge, Button, Checkbox, Dialog, Input, SearchInput, SegmentedControl, Select as AirSelect, Spinner, Tabs } from '@chrislincp/air-ui';
import { Activity, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Columns2,
  ChevronDown,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { baseOptions } from './baseOptions';
import { BuildCompareDialog } from './BuildCompareDialog';
import { EffectLink } from './EffectInfo';
import { materialPlan, statMaterials, type MaterialPlan, type Material } from '../storage/materials';
import { buildTemperLimits } from '../api';
import { ScrollPlannerDialog } from './ScrollPlannerDialog';
import { applyYangCores } from '../storage/soulCores';
import { EquipmentPlannerDialog } from './EquipmentPlannerDialog';
import { ItemSummary } from './ItemSummary';
import { AGILITY_OPTIONS } from './solverOptions';
import { MultiSelectCombobox, Select, type SelectOption } from './Select';
import { StarPriorityList } from './StarPriorityList';
import { StatCapPanel } from './StatCapPanel';
import { buildEnhancedArtOptions, pruneEnhancedArts, WeaponTraitRow } from './WeaponMark';
import { readSolverArts, solverArtNotice, SolverArtSelect } from './SolverArtSelect';
import { isVisibleSetName } from './ItemSearchFields';
import { matchesStyle, type useEquipmentStyle } from './useEquipmentStyle';
import {
  STYLE_EQUIP_SLOTS,
  draftItemKey,
  computeDraftActiveSets,
  getEtherealBonusCandidate,
  itemFitsEquipSlot,
  NIOH3_ATTRIBUTES,
  getUnmetStatReqs,
  type BuildDraft,
} from '../storage/builds';
import {
  DEFAULT_SOLVER_CONFIG,
  SOLVER_SLOTS,
  deleteSolverTemplate,
  describeSolverConfig,
  describeCoreToughness,
  isRestrictedGrace,
  isTemperableGracePiece,
  itemActiveSetName,
  itemHasMinusOne,
  loadSolverTemplates,
  saveSolverTemplates,
  solveBuild,
  upsertSolverTemplate,
  type AgilityTarget,
  type ToughnessTarget,
  type DiagnosisAction,
  type SolverLocation,
  fixedArmorEffects, itemMatchesSlot, type SolverExtras,
  type SolverPriorityMode,
  type SolverSetTarget,
  type SolverSlotKey,
  type SolverSolution,
  type SolverStyle,
  type SolverTemplate,
  type SolverTemplateConfig,
  type StatConstraintMode,
} from '../storage/buildSolver';
import type { CodexPayload, InventoryItem, SetBonusDef, StatCapBuildResult } from '../types';
import './buildSolver.css';

export type SolverAction = 'compare' | 'update' | 'copy';

interface BuildSolverDialogProps {
  open: boolean;
  initialStyle: SolverStyle;
  items: InventoryItem[];
  codex: CodexPayload | null;
  activeDraft: BuildDraft;
  itemByUid: ReadonlyMap<number, InventoryItem>;
  scrollByKey: ReadonlyMap<string, InventoryItem>;
  budgetLevel: number;
  minimums: BuildDraft['attributes'];
  canPlanEquipment: boolean;
  canPlanSoulCore?: boolean;
  canPlanScroll?: boolean;
  getItemStyle: ReturnType<typeof useEquipmentStyle>;
  assumptions: {powerSkill:boolean; clanToughness:number};
  onAssumptions: (value: {powerSkill:boolean; clanToughness:number})=>void;
  reserved: ReadonlyMap<string,Material>;
  onApply: (
    style: SolverStyle,
    solution: SolverSolution,
    plan: MaterialPlan, action: SolverAction,
  ) => void;
  onApplyStatCap?: (
    style: SolverStyle,
    build: StatCapBuildResult,
    plan: MaterialPlan, action: SolverAction,
    primaryStat: string,
    recommendedGuardianSpiritId?: number | null,
  ) => void;
  onClose: () => void;
}

const EMPTY_SETS: SetBonusDef[] = [];
const MAX_TARGETS = 4;
const PIN_PAGE_LIMIT = 120;
const NINJA_WEAPON_LABELS: Record<string, string> = { 刀: '忍刀', 双刀: '忍双刀', 手甲: '手甲钩' };
const SLOT_LABEL = new Map<SolverSlotKey, string>(SOLVER_SLOTS.map((s) => [s.key, s.label]));

const TOUGHNESS_OPTIONS: readonly SelectOption<ToughnessTarget>[] = [
  { value: 'any', label: '不限' },
  { value: 'B', label: 'B 韧 (≥130)' },
  { value: 'A', label: 'A 韧 (≥260)' },
  { value: 'AA', label: 'AA 韧 (≥320)' },
];

const RARITY_OPTIONS: readonly SelectOption<number>[] = [
  { value: 0, label: '不限' },
  { value: 4, label: '神器及以上' },
  { value: 5, label: '仅神宝' },
];

const LOCATION_OPTIONS: readonly SelectOption<SolverLocation>[] = [
  { value: 'all', label: '背包 + 仓库' },
  { value: 'backpack', label: '仅背包' },
];

interface TargetRow extends SolverSetTarget {
  id: string;
}

function makeTargetRow(setName = '', targetPieces = 2, requireEthereal = false): TargetRow {
  return { id: crypto.randomUUID(), setName, targetPieces, requireEthereal };
}

function setTierOptions(def: SetBonusDef | undefined): SelectOption<number>[] {
  const extra = def ? getEtherealBonusCandidate(def) : undefined;
  const tiers = def
    ? Array.from(new Set(def.bonuses.map((b) => b.pieces))).sort((a, b) => a - b)
    : [2, 3, 4, 5, 6, 7];
  return tiers.map((n) => ({
    value: n,
    label: `${n} 件`,
    hint: extra && n === extra.pieces ? '含神宝档' : undefined,
  }));
}

function defaultPiecesForSet(def: SetBonusDef | undefined): number {
  if (!def || def.bonuses.length === 0) return 2;
  return Math.max(...def.bonuses.map((b) => b.pieces));
}

function shortGrace(name: string): string {
  return name.replace(/的恩宠$/, '');
}

// 只描述展示方案之间可核对的差异，不用界面分数重排求解结果。
function recommendation(best: SolverSolution, alternative: SolverSolution | undefined, priority: SolverPriorityMode, stars: string[]) {
  if (alternative) {
    const extraGear = Object.keys(best.slots).length - Object.keys(alternative.slots).length;
    const extraEthereal = best.etherealCount - alternative.etherealCount;
    const extraStars = best.preferredStarHits.length - alternative.preferredStarHits.length;
    const prefix = '比方案 2 ';
    if (extraGear > 0) return prefix + `多装备 ${extraGear} 件`;
    if (priority === 'ethereal' && extraEthereal > 0) return prefix + `多 ${extraEthereal} 件神宝`;
    if (extraStars > 0) return prefix + `多命中 ${extraStars} 种偏好星号`;
    for (const name of stars) {
      const hits = (s: SolverSolution) => s.preferredStarHits.find(h => h.name === name)?.count ?? 0;
      const diff = hits(best) - hits(alternative);
      if (diff > 0) return prefix + `多 ${diff} 条「${name}」`;
      if (diff < 0) break;
    }
    if (extraEthereal > 0) return prefix + `多 ${extraEthereal} 件神宝`;
    if (best.temperCount < alternative.temperCount) return prefix + `少洗 ${alternative.temperCount - best.temperCount} 件恩宠`;
    if (best.starCount > alternative.starCount) return prefix + `多 ${best.starCount - alternative.starCount} 条非挂件星号`;
    if (best.totalPlus > alternative.totalPlus) return prefix + `装备＋值合计高 ${best.totalPlus - alternative.totalPlus}`;
    if (best.toughness > alternative.toughness) return prefix + `现有坚忍度高 ${best.toughness - alternative.toughness}`;
  }
  return stars.length && priority === 'stars' ? '满足套装条件，优先覆盖偏好星号' : '满足套装条件，优先搭配神宝';
}

function itemSlotKeys(item: InventoryItem): SolverSlotKey[] {
  if (item.kind === 'scroll') return ['scroll'];
  if (item.kind === 'melee_weapon') return ['main_weapon', 'sub_weapon'];
  if (item.kind === 'ranged_weapon') return ['ranged'];
  if (item.kind === 'accessory') return ['acc_1', 'acc_2'];
  return STYLE_EQUIP_SLOTS.filter((s) => s.group === '防具' && itemFitsEquipSlot(item, s.key)).map((s) => s.key);
}

function samePhysicalItem(a: InventoryItem | undefined, b: InventoryItem): boolean {
  if (!a) return false;
  if (a.kind === 'scroll' || b.kind === 'scroll') {
    return a.kind === 'scroll' && b.kind === 'scroll' && a.slot_index === b.slot_index && a.uid === b.uid;
  }
  return a.uid === b.uid;
}

export function BuildSolverDialog({
  open,
  initialStyle,
  items,
  codex,
  activeDraft,
  itemByUid,
  scrollByKey,
  budgetLevel, minimums,
  canPlanEquipment,
  canPlanSoulCore = false,
  canPlanScroll = false,
  getItemStyle,
  onApply, reserved, assumptions, onAssumptions,
  onApplyStatCap,
  onClose,
}: BuildSolverDialogProps) {
  const [primaryStat,setPrimaryStat] = useState('');
  const [solverMode, setSolverMode] = useState<'set' | 'stat_cap'>('set');
  const [artNotice, setArtNotice] = useState('');
  useEffect(() => {
    if (!artNotice) return;
    const timer = window.setTimeout(() => setArtNotice(''), 7000);
    return () => window.clearTimeout(timer);
  }, [artNotice]);
  const [statCapSelection, setStatCapSelection] = useState<{
    build: StatCapBuildResult | null;
    style: SolverStyle;
    label: string;
    recommendedGuardianSpiritId: number | null;
  }>({ build: null, style: initialStyle, label: '', recommendedGuardianSpiritId: null });
  const handleStatCapSelectionChange = useCallback(
    (
      build: StatCapBuildResult | null,
      st: SolverStyle,
      label: string,
      recommendedGuardianSpiritId: number | null = null,
    ) => {
      setStatCapSelection({ build, style: st, label, recommendedGuardianSpiritId });
    },
    [],
  );
  const [style, setStyle] = useState<SolverStyle>(initialStyle);
  const [extras, setExtras] = useState<SolverExtras>({
    swapCores: DEFAULT_SOLVER_CONFIG.swapCores,
    scrollTemper: DEFAULT_SOLVER_CONFIG.scrollTemper,
  });
  const [activeBaseSlots, setActiveBaseSlots] = useState<string[]>([]);
  const [budget, setBudget] = useState(250000);
  const [pool, setPool] = useState<{
    items: InventoryItem[];
    codex: CodexPayload | null;
    limits: Record<string, number>;
    failed: boolean;
  }>();
  const poolReady = pool?.items === items && pool.codex === codex;
  useEffect(() => {
    if (!open) {
      if (pool && (!poolReady || pool.failed)) setPool(undefined);
      return;
    }
    if (poolReady) return;
    let active = true;
    buildTemperLimits().then(limits => {
      if (active) setPool({ items, codex, limits, failed: !!(limits['missing/armor'] || limits['missing/scroll']) });
    }).catch(() => {
      if (active) setPool({ items, codex, limits: {}, failed: true });
    });
    return () => { active = false; };
  }, [open, items, codex, pool, poolReady]);

  // 空行只改变表单，保持有效目标的引用，避免重算和丢失备选。
  const [{ targets, activeTargets }, setTargetRows] = useState(() => ({
    targets: [makeTargetRow()], activeTargets: [] as TargetRow[],
  }));
  const setTargets = (rows: TargetRow[]) => {
    const filled = rows.filter(row => row.setName.trim());
    const unchanged = filled.length === activeTargets.length && filled.every((row, i) => row === activeTargets[i]);
    setTargetRows({ targets: rows, activeTargets: unchanged ? activeTargets : filled });
  };
  const [allowGraceTemper, setAllowGraceTemper] = useState(DEFAULT_SOLVER_CONFIG.allowGraceTemper);
  const [agility, setAgility] = useState<AgilityTarget>(DEFAULT_SOLVER_CONFIG.agility);
  const [toughness, setToughness] = useState<ToughnessTarget>(DEFAULT_SOLVER_CONFIG.toughness ?? 'any');
  const [allowToughnessTemper, setAllowToughnessTemper] = useState<boolean>(
    DEFAULT_SOLVER_CONFIG.allowToughnessTemper !== false,
  );
  const [minRarity, setMinRarity] = useState<number>(DEFAULT_SOLVER_CONFIG.minRarity);
  const [location, setLocation] = useState<SolverLocation>(DEFAULT_SOLVER_CONFIG.location);
  const [lockedOnly, setLockedOnly] = useState(DEFAULT_SOLVER_CONFIG.lockedOnly);
  const [statMode, setStatMode] = useState<StatConstraintMode>(DEFAULT_SOLVER_CONFIG.statMode);
  const [mainWeaponCategory, setMainWeaponCategory] = useState(DEFAULT_SOLVER_CONFIG.mainWeaponCategory);
  const [subWeaponCategory, setSubWeaponCategory] = useState(DEFAULT_SOLVER_CONFIG.subWeaponCategory);
  const [mainWeaponEnhancedArts, setMainWeaponEnhancedArts] = useState<string[]>([]);
  const [subWeaponAsPendant, setSubWeaponAsPendant] = useState(DEFAULT_SOLVER_CONFIG.subWeaponAsPendant);
  const [rangedAsPendant, setRangedAsPendant] = useState(DEFAULT_SOLVER_CONFIG.rangedAsPendant);
  const [pinnedSlots, setPinnedSlots] = useState<Partial<Record<SolverSlotKey, InventoryItem>>>({});
  const [preferredStars, setPreferredStars] = useState<string[]>([]);

  // Right-pane dual-priority view tab ('ethereal' vs 'stars')
  const [priorityTab, setPriorityTab] = useState<SolverPriorityMode>('ethereal');
  const [comparing, setComparing] = useState(false);
  const [selectionChanged, setSelectionChanged] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [expandedSlot, setExpandedSlot] = useState<SolverSlotKey | null>(null);

  // Global solver templates
  const [templates, setTemplates] = useState<SolverTemplate[]>(() => loadSolverTemplates());
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [templateError, setTemplateError] = useState('');
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [saveTargetId, setSaveTargetId] = useState('');
  const [saveTplName, setSaveTplName] = useState('');
  const templateDetailsRef = useRef<HTMLDetailsElement>(null);
  const closeSaveTemplate = () => {
    setTemplateError('');
    setShowSaveTemplate(false);
  };

  // Direct pin picker state (rendered inside right pane)
  const [pickingPins, setPickingPins] = useState(false);
  const [pinSlotFilter, setPinSlotFilter] = useState<SolverSlotKey | 'all'>('all');
  const [pinQuery, setPinQuery] = useState('');
  const [pinVisibleCount, setPinVisibleCount] = useState(PIN_PAGE_LIMIT);

  // Direct EquipmentPlannerDialog preview for a tempered item
  const [temperPreview, setTemperPreview] = useState<{ item: InventoryItem; targetGrace?: string; prefixes?: number[]; toughness?:number } | null>(null);

  const [confirmUpdate, setConfirmUpdate] = useState(false);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    if (open && !wasOpen.current) {
      setArtNotice('');
      handleStyleChange(initialStyle);
      setExtras(prev => prev.powerSkill === assumptions.powerSkill && prev.clanToughness === assumptions.clanToughness
        ? prev : { ...prev, ...assumptions });
      setExpandedSlot(null);
      setPickingPins(false);
      closeSaveTemplate();
      setTemperPreview(null);
      setConfirmUpdate(false);
    }
    wasOpen.current = open;
  }, [open, initialStyle, assumptions]);

  const changeExtras = (patch: SolverExtras) => {
    markEdited();
    setExtras(prev => ({...prev, ...patch}));
    if (patch.powerSkill !== undefined || patch.clanToughness !== undefined) {
      onAssumptions({ powerSkill: patch.powerSkill ?? !!extras.powerSkill,
        clanToughness: patch.clanToughness ?? extras.clanToughness ?? 0 });
    }
  };
  const markEdited = () => {
    setBudget(250000);
    if (selectedTemplateId !== null) setSelectedTemplateId(null);
  };

  const applyConfig = (cfg: SolverTemplateConfig, notice = '') => {
    handleStyleChange(cfg.style);
    const {swapCores, scrollTemper, immediate, bases, starMinimums} = cfg;
    setExtras({...assumptions, swapCores, scrollTemper, immediate, bases, starMinimums, fixedEffect: cfg.fixedEffect});
    setActiveBaseSlots(Object.keys(bases ?? {}));
    setBudget(250000);
    setTargets(
      cfg.targets.length > 0
        ? cfg.targets.map((t) => makeTargetRow(t.setName, t.targetPieces, t.requireEthereal))
        : [makeTargetRow()],
    );
    setAllowGraceTemper(cfg.allowGraceTemper);
    setAgility(cfg.agility);
    setToughness(cfg.toughness ?? 'any');
    setAllowToughnessTemper(cfg.allowToughnessTemper !== false);
    setMinRarity(cfg.minRarity);
    setLocation(cfg.location);
    setLockedOnly(cfg.lockedOnly);
    setStatMode(cfg.statMode);
    setMainWeaponCategory(cfg.mainWeaponCategory);
    setSubWeaponCategory(cfg.subWeaponCategory);
    setArtNotice(notice);
    setMainWeaponEnhancedArts(readSolverArts(cfg));
    setSubWeaponAsPendant(cfg.subWeaponAsPendant);
    setRangedAsPendant(cfg.rangedAsPendant);
    setPreferredStars([...cfg.preferredStars]);
    setSelectionChanged(false);
    setSelectedPlanId(null);
    setExpandedSlot(null);
  };

  const handleStyleChange = (next: SolverStyle) => {
    if (next === style) return;
    setArtNotice('');
    setStyle(next);
    setExtras(prev => ({...prev, bases:{}, fixedEffect: undefined}));
    setActiveBaseSlots([]);
    setMainWeaponCategory('all');
    setSubWeaponCategory('all');
    setMainWeaponEnhancedArts([]);
    setPinnedSlots({});
    setSelectionChanged(false);
    setSelectedPlanId(null);
    setExpandedSlot(null);
    setPickingPins(false);
    setPinSlotFilter('all');
    setPinQuery('');
    markEdited();
    closeSaveTemplate();
  };

  const codexSets = codex?.sets ?? EMPTY_SETS;
  const defByName = useMemo(() => new Map(codexSets.map((s) => [s.name, s])), [codexSets]);

  // Active draft's filled slots for the current style (for 1-click import)
  const draftStyleSlots = useMemo(() => {
    const out: Partial<Record<SolverSlotKey, InventoryItem>> = {};
    for (const s of STYLE_EQUIP_SLOTS) {
      const uid = activeDraft[style][s.key];
      const it = uid != null ? itemByUid.get(uid) : undefined;
      if (it) out[s.key] = it;
    }
    const scrollKey = style === 'samurai' ? activeDraft.samuraiScrollKey : activeDraft.ninjaScrollKey;
    const scroll = scrollKey ? scrollByKey.get(scrollKey) : undefined;
    if (scroll) out.scroll = scroll;
    return out;
  }, [activeDraft, style, itemByUid, scrollByKey]);

  const draftFilledCount = Object.keys(draftStyleSlots).length;
  const pinnedEntries = useMemo(
    () =>
      SOLVER_SLOTS.filter((s) => pinnedSlots[s.key] != null).map((s) => ({
        key: s.key,
        label: s.label,
        item: pinnedSlots[s.key]!,
      })),
    [pinnedSlots],
  );

  // Style-compatible items
  const styleScopedItems = useMemo(
    () =>
      items.filter((it) => {
        if (it.kind === 'scroll') return it.scroll_unlocked === true;
        if (it.kind === 'soul_core') return false;
        return matchesStyle(getItemStyle(it), style);
      }),
    [items, getItemStyle, style],
  );

  const armorBases = useMemo(() => STYLE_EQUIP_SLOTS.filter(s => s.group === '防具').map(slot => {
    const options = baseOptions(styleScopedItems.filter(i => itemFitsEquipSlot(i, slot.key)), getItemStyle, 'armor');
    return { ...slot, options };
  }), [styleScopedItems, getItemStyle]);
  const fixedOptions = useMemo(() => {
    const names = new Set(styleScopedItems.flatMap(fixedArmorEffects));
    if (extras.fixedEffect) names.add(extras.fixedEffect);
    return [{ value: '', label: '不限固有词条' }, ...[...names].sort((a,b) => a.localeCompare(b, 'zh-CN'))
      .map(name => ({ value: name, label: name }))];
  }, [styleScopedItems, extras.fixedEffect]);
  const families = [...new Set(armorBases.flatMap(s => s.options.map(o=>o.family)))].filter(name =>
    armorBases.filter(s=>s.options.some(o=>o.family === name)).length >= 2);
  const hasAnyMinusOne = useMemo(
    () => styleScopedItems.some((it) => itemHasMinusOne(it)),
    [styleScopedItems],
  );

  const setOptions = useMemo(() => {
    const ownedCounts = new Map<string, number>();
    for (const it of styleScopedItems) {
      const name = itemActiveSetName(it);
      if (name) ownedCounts.set(name, (ownedCounts.get(name) ?? 0) + 1);
    }
    const map = new Map<string, { isGrace: boolean; owned: number }>();
    for (const s of codexSets) {
      if (!s.name || !isVisibleSetName(s.name)) continue;
      map.set(s.name, { isGrace: s.is_grace, owned: ownedCounts.get(s.name) ?? 0 });
    }
    for (const { setName } of activeTargets) {
      if (setName && !map.has(setName) && !ownedCounts.has(setName)) {
        map.set(setName, { isGrace: setName.includes('恩宠'), owned: 0 });
      }
    }
    for (const [name, owned] of ownedCounts.entries()) {
      if (!map.has(name) && isVisibleSetName(name)) {
        map.set(name, { isGrace: name.includes('恩宠'), owned });
      }
    }
    return Array.from(map.entries())
      .sort(
        (a, b) =>
          b[1].owned - a[1].owned ||
          Number(b[1].isGrace) - Number(a[1].isGrace) ||
          a[0].localeCompare(b[0], 'zh-CN'),
      )
      .map(([name, info]) => {
        const restricted = isRestrictedGrace(name);
        const countLabel = `库存 ${info.owned} 件`;
        return {
          value: name,
          label: name,
          owned: info.owned,
          hint: restricted ? `${countLabel} · 不可洗` : countLabel,
          keywords: [info.isGrace ? '恩宠' : '套装', ...(restricted ? ['不可洗', '修罗'] : [])],
        };
      });
  }, [codexSets, styleScopedItems, activeTargets]);

  const weaponOptions = useMemo<SelectOption<string>[]>(() => {
    const counts = new Map<string, number>();
    for (const it of styleScopedItems) {
      if (!itemFitsEquipSlot(it, 'main_weapon')) continue;
      if (it.category) counts.set(it.category, (counts.get(it.category) ?? 0) + 1);
    }
    const weaponLabel = (cat: string) => style === 'ninja' ? (NINJA_WEAPON_LABELS[cat] ?? cat) : cat;
    const list = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([cat, count]) => ({
        value: cat,
        label: weaponLabel(cat),
        hint: `${count} 把`,
      }));
    for (const cat of new Set([mainWeaponCategory, subWeaponCategory])) {
      if (cat !== 'all' && !counts.has(cat)) list.push({ value: cat, label: weaponLabel(cat), hint: '暂无库存' });
    }
    return [{ value: 'all', label: '不限' }, ...list];
  }, [styleScopedItems, style, mainWeaponCategory, subWeaponCategory]);

  const starOptions = useMemo<SelectOption<string>[]>(() => {
    const counts = new Map<string, number>();
    for (const it of styleScopedItems) {
      const seen = new Set<string>();
      for (const e of it.effects) {
        if (!e.is_star || e.is_grace || e.is_set_bonus || !e.name) continue;
        seen.add(e.name);
      }
      for (const name of seen) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([name, count]) => ({
        value: name,
        label: name,
        hint: `★ ${count}件`,
      }));
  }, [styleScopedItems]);

  const mainWeaponEnhancedArtOptions = useMemo(
    () =>
      buildEnhancedArtOptions(
        items.filter((it) => it.kind === 'melee_weapon' && matchesStyle(getItemStyle(it), style)),
        codex?.enhanced_martial_arts,
        { style, weaponCategory: mainWeaponCategory },
      ),
    [items, getItemStyle, style, codex?.enhanced_martial_arts, mainWeaponCategory],
  );

  const currentConfig: SolverTemplateConfig = useMemo(
    () => ({
      ...extras, style,
      targets: activeTargets.map(({ setName, targetPieces, requireEthereal }) => ({
        setName,
        targetPieces,
        requireEthereal,
      })),
      allowGraceTemper,
      agility,
      toughness,
      allowToughnessTemper,
      minRarity,
      location,
      lockedOnly,
      statMode,
      mainWeaponCategory,
      subWeaponCategory,
      mainWeaponEnhancedArtMode: 'any',
      mainWeaponEnhancedArts,
      subWeaponAsPendant,
      rangedAsPendant,
      preferredStars,
    }),
    [
      extras, style,
      activeTargets,
      allowGraceTemper,
      agility,
      toughness,
      allowToughnessTemper,
      minRarity,
      location,
      lockedOnly,
      statMode,
      mainWeaponCategory,
      subWeaponCategory,
      mainWeaponEnhancedArts,
      subWeaponAsPendant,
      rangedAsPendant,
      preferredStars,
    ],
  );

  const styleTemplates = useMemo(
    () => templates.filter((t) => t.config.style === style),
    [templates, style],
  );

  const openSaveTemplate = () => {
    setTemplateError('');
    const activeTpl = selectedTemplateId
      ? styleTemplates.find((t) => t.id === selectedTemplateId)
      : undefined;
    setSaveTargetId(activeTpl?.id ?? '');
    const suggested = activeTargets
      .map((t) => `${shortGrace(t.setName)}${t.targetPieces}`)
      .join('+');
    setSaveTplName(activeTpl?.name ?? (suggested || `${style === 'samurai' ? '武士' : '忍者'}配装模板`));
    setShowSaveTemplate(true);
  };

  const handleSaveTemplate = () => {
    if (!saveTplName.trim() || !activeTargets.length) return;
    const { templates: next, saved } = upsertSolverTemplate(templates, {
      id: saveTargetId || undefined,
      name: saveTplName,
      config: { ...currentConfig, powerSkill: false, clanToughness: 0 },
    });
    if (!saveSolverTemplates(next)) {
      setTemplateError('模板保存失败，请检查本地存储空间后重试。');
      return;
    }
    setTemplates(next);
    setSelectedTemplateId(saved.id);
    closeSaveTemplate();
    if (templateDetailsRef.current) templateDetailsRef.current.open = true;
  };

  const handleSelectTemplate = (tpl?: SolverTemplate) => {
    closeSaveTemplate();
    if (!tpl || tpl.id === selectedTemplateId) {
      setSelectedTemplateId(null);
      applyConfig({ ...DEFAULT_SOLVER_CONFIG, style });
      return;
    }
    applyConfig(tpl.config, solverArtNotice('set', tpl));
    setSelectedTemplateId(tpl.id);
    setPickingPins(false);
  };

  const handleDeleteTemplate = (id: string) => {
    const next = deleteSolverTemplate(templates, id);
    if (!saveSolverTemplates(next)) {
      setTemplateError('模板删除失败，请检查本地存储空间后重试。');
      return;
    }
    setTemplates(next);
    setTemplateError('');
    if (selectedTemplateId === id) setSelectedTemplateId(null);
    if (saveTargetId === id) setSaveTargetId('');
  };

  const slotBudget = useMemo(() => {
    if (activeTargets.length === 0) return { need: 0, over: false };
    const need = activeTargets.reduce(
      (sum, t) => sum + (hasAnyMinusOne ? Math.max(1, t.targetPieces - 1) : t.targetPieces),
      0,
    );
    return { need, over: need > SOLVER_SLOTS.length };
  }, [activeTargets, hasAnyMinusOne]);

  const bonusesSummary = useMemo(() => {
    const parts: string[] = [];
    if (extras.powerSkill) parts.push('刚力之法');
    if (extras.clanToughness) parts.push(`武家+${extras.clanToughness}`);
    if (extras.swapCores) parts.push('可换阳魂核');
    if (!extras.immediate && extras.scrollTemper) parts.push('洗绘卷');
    return parts.length > 0 ? parts.join(' · ') : '默认';
  }, [extras.powerSkill, extras.clanToughness, extras.immediate, extras.swapCores, extras.scrollTemper]);

  const autoAllocate = !extras.immediate && statMode === 'any';
  const moreConstraintsSummary = useMemo(() => {
    const parts: string[] = [];
    if (mainWeaponEnhancedArts.length) parts.push(`强化武技 · ${mainWeaponEnhancedArts.join('、')}`);
    if (subWeaponCategory !== 'all') {
      parts.push(`副:${style === 'ninja' ? (NINJA_WEAPON_LABELS[subWeaponCategory] ?? subWeaponCategory) : subWeaponCategory}`);
    }
    if (extras.fixedEffect) parts.push('优先 ' + extras.fixedEffect);
    const baseCount = Object.keys(extras.bases ?? {}).length;
    if (baseCount > 0) parts.push(`基底 ${baseCount} 部位`);
    if (!subWeaponAsPendant && !rangedAsPendant) parts.push('全武器计词条');
    else if (!subWeaponAsPendant) parts.push('副武器计词条');
    else if (!rangedAsPendant) parts.push('远程计词条');
    if (location === 'backpack') parts.push('仅背包');
    if (lockedOnly) parts.push('仅已锁定');
    if (preferredStars.some((name) => (extras.starMinimums?.[name] ?? 0) > 0)) parts.push('星号保底');
    if (!extras.immediate && statMode === 'fit_current') parts.push('保留当前加点');
    return parts.length ? parts.join(' · ') : '强化武技、基底偏好等';
  }, [
    subWeaponAsPendant, rangedAsPendant, location, lockedOnly, statMode,
    mainWeaponEnhancedArts,
    subWeaponCategory, style, extras.bases, extras.fixedEffect, extras.immediate, extras.starMinimums, preferredStars,
  ]);

  const draftPresets = useMemo(() => {
    const gear = STYLE_EQUIP_SLOTS.map((s) => draftStyleSlots[s.key]).filter(
      (it): it is InventoryItem => it != null,
    );
    const scroll = draftStyleSlots.scroll ?? null;
    if (gear.length === 0 && !scroll) return [];
    const { sets } = computeDraftActiveSets(gear, scroll, codexSets, activeDraft.attributes);
    return sets
      .filter((s) => s.effectivePieces >= 2 && isVisibleSetName(s.name))
      .slice(0, MAX_TARGETS)
      .map((s) => {
        const def = s.def;
        const tiers = def ? Array.from(new Set(def.bonuses.map((b) => b.pieces))) : [2, 3, 4, 5, 6, 7];
        const reached = tiers.filter((p) => p <= s.effectivePieces);
        const pieceTarget = reached.length > 0 ? Math.max(...reached) : Math.min(7, s.effectivePieces);
        return {
          setName: s.name,
          targetPieces: pieceTarget,
          requireEthereal: s.showEthereal,
        };
      });
  }, [draftStyleSlots, codexSets, activeDraft.attributes]);

  const topOwnedGrace = useMemo(
    () => setOptions.find((o) => o.owned >= 4),
    [setOptions],
  );

  const slotRequest = useMemo(() => ({
    ...currentConfig, pinnedSlots, attributes: activeDraft.attributes,
    limits: poolReady ? pool.limits : undefined,
  }), [currentConfig, pinnedSlots, activeDraft.attributes, pool, poolReady]);

  // 主副武器限制可能不同。「全部」中选择时也只放入实际可用的槽位。
  const pinSlotKeys = useCallback((item: InventoryItem) => {
    if (item.rarity !== 5 && slotRequest.targets.some(t => t.requireEthereal && t.setName === itemActiveSetName(item))) {
      return [];
    }
    return itemSlotKeys(item).filter(key => itemMatchesSlot(item, key, slotRequest.style, getItemStyle, slotRequest));
  }, [slotRequest, getItemStyle]);

  const pinCandidates = useMemo(() => {
    if (!pickingPins) return [];
    const words = pinQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = styleScopedItems.filter((it) => {
      const keys = pinSlotKeys(it);
      if (keys.length === 0) return false;
      if (pinSlotFilter !== 'all' && !keys.includes(pinSlotFilter)) return false;
      if (words.length > 0) {
        const hay = [
          it.name,
          it.category,
          it.grace_name ?? '',
          it.set_name ?? '',
          ...it.effects.filter((e) => e.is_star || e.is_fixed).map((e) => e.name),
        ]
          .join(' ')
          .toLowerCase();
        if (!words.every((w) => hay.includes(w))) return false;
      }
      return true;
    });

    const isItemPinned = (it: InventoryItem) =>
      Object.values(pinnedSlots).some((p) => samePhysicalItem(p, it));

    matches.sort(
      (a, b) =>
        Number(isItemPinned(b)) - Number(isItemPinned(a)) ||
        b.rarity - a.rarity ||
        b.star_count - a.star_count ||
        b.plus_value - a.plus_value ||
        b.level - a.level,
    );
    return matches;
  }, [pickingPins, styleScopedItems, pinSlotKeys, pinSlotFilter, pinQuery, pinnedSlots]);

  useEffect(() => {
    setPinVisibleCount(PIN_PAGE_LIMIT);
  }, [pinSlotFilter, pinQuery, pickingPins]);

  const findPinnedSlotOf = (item: InventoryItem): SolverSlotKey | null => {
    for (const { key } of SOLVER_SLOTS) {
      if (samePhysicalItem(pinnedSlots[key], item)) return key;
    }
    return null;
  };

  const togglePinItem = (item: InventoryItem, preferredSlot?: SolverSlotKey) => {
    setPinnedSlots((prev) => {
      const next = { ...prev };
      let existingKey: SolverSlotKey | null = null;
      for (const { key } of SOLVER_SLOTS) {
        if (samePhysicalItem(next[key], item)) {
          existingKey = key;
          break;
        }
      }
      if (existingKey && (!preferredSlot || existingKey === preferredSlot)) {
        delete next[existingKey];
        return next;
      }
      if (existingKey) delete next[existingKey];

      const validKeys = pinSlotKeys(item);
      if (validKeys.length === 0) return prev;
      let targetKey: SolverSlotKey;
      if (preferredSlot && validKeys.includes(preferredSlot)) {
        targetKey = preferredSlot;
      } else if (validKeys.length === 2) {
        targetKey = !next[validKeys[0]] ? validKeys[0] : !next[validKeys[1]] ? validKeys[1] : validKeys[0];
      } else {
        targetKey = validKeys[0];
      }
      next[targetKey] = item;
      return next;
    });
  };

  const unpinSlot = (key: SolverSlotKey) => {
    setPinnedSlots((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const calculate = useCallback(() => {
    const currentCores: SolverSolution['cores'] = {};
    for (const key of ['yang_1','yang_2'] as const) {
      const uid = activeDraft.soulCores[key];
      const item = uid == null ? null : itemByUid.get(uid);
      if (item?.kind === 'soul_core') currentCores[key] = item;
    }
    const baseReq = {
      ...slotRequest, currentCores, reserved, draftSlots: draftStyleSlots,
      nodeBudget: budget, pointBudget: { level: budgetLevel, minimums }, maxResults:4,
    };
    const ethereal = solveBuild(items, { ...baseReq, priorityMode: 'ethereal' }, codexSets, getItemStyle);
    // Feasibility is identical across priority modes: skip second solve when infeasible or when both modes are equivalent
    // 绘卷独立于最低品质筛选，仍可能影响神宝总数。
    const equivalent = preferredStars.length === 0 ||
      (minRarity === 5 && items.every(it => it.kind !== 'scroll' || !it.scroll_unlocked || it.rarity === 5));
    const stars =
      (!ethereal.truncated && ethereal.solutions.length === 0) || equivalent
        ? ethereal
        : solveBuild(items, { ...baseReq, priorityMode: 'stars' }, codexSets, getItemStyle);
    return {
      ethereal,
      stars,
      equivalent,
      sameTop:
        ethereal.solutions.length > 0 &&
        stars.solutions.length > 0 &&
        ethereal.solutions[0].id === stars.solutions[0].id,
    };
  }, [items, slotRequest, budget, activeDraft, itemByUid,
    codexSets, getItemStyle, minRarity, preferredStars, reserved, draftStyleSlots, budgetLevel, minimums]);

  // 计算函数绑定本次完整输入，输入一变，旧结果立即失效。连续编辑只计算最后一次。
  const [completed, setCompleted] = useState<{ calculate: typeof calculate; results: ReturnType<typeof calculate> }>();
  const dualResults = completed?.calculate === calculate ? completed.results : null;
  useEffect(() => {
    if (!dualResults && completed) setCompleted(undefined);
  }, [dualResults, completed]);
  const calculating = open && solverMode === 'set' && activeTargets.length > 0 && !dualResults;
  useEffect(() => {
    if (!calculating || !poolReady || pickingPins) return;
    const timer = window.setTimeout(() => setCompleted({ calculate, results: calculate() }), 80);
    return () => window.clearTimeout(timer);
  }, [calculating, calculate, poolReady, pickingPins]);

  const activeResult = dualResults?.[priorityTab];
  useEffect(() => {
    if (!dualResults || activeResult?.solutions.length) return;
    const other = priorityTab === 'ethereal' ? 'stars' : 'ethereal';
    if (dualResults[other].solutions.length) setPriorityTab(other);
  },[activeResult,dualResults,priorityTab]);
  const solutions = activeResult?.solutions ?? [];
  const selectedIndex = solutions.findIndex(plan => plan.id === selectedPlanId);
  const safePlanIdx = Math.max(0, selectedIndex);
  const activeSolution = solutions[safePlanIdx] ?? null;
  const conflicts = activeSolution && SOLVER_SLOTS.filter(({key})=>{
    const it = activeSolution.slots[key];
    const plan = it && reserved?.get(draftItemKey(it));
    return plan?.grace && plan.grace !== (activeSolution.temperPlans[key]?.to ?? it?.grace_name);
  });
  const pair = activeSolution?.cores;
  const coreChanges = (['yang_1', 'yang_2'] as const).flatMap((key, i) => {
    const next = pair?.[key];
    if (!next || next.uid === activeDraft.soulCores[key]) return [];
    const previous = itemByUid.get(activeDraft.soulCores[key] ?? -1);
    return [`阳之座 ${i + 1}　${previous?.name ?? '空位'} → ${next.name}`];
  });
  const previewDraft = pair && extras.swapCores ? applyYangCores(activeDraft, {
    yang_1:pair.yang_1?.uid, yang_2:pair.yang_2?.uid,
  }, new Map(items.filter(i=>i.kind !== 'scroll').map(i=>[i.uid,i]))) : activeDraft;
  const lost = activeDraft.shortcuts.flatMap((page,i)=>page.filter((name,j)=>name && !previewDraft.shortcuts[i][j]));
  const moved = Object.keys(activeDraft.soulCores).filter(key=>key.startsWith('yin_') && !(key in previewDraft.soulCores));
  const emptied = SOLVER_SLOTS.filter(({key})=>!activeSolution?.slots[key]);
  const changed = SOLVER_SLOTS.filter(({key})=>solutions[0]?.slots[key] !== activeSolution?.slots[key]);
  const findReadyButton = !extras.immediate && (
    <Button
      size="sm"
      title="重新查找，只推荐沿用当前加点且无需洗恩宠、装备词条或绘卷的方案"
      onClick={() => changeExtras({ immediate: true })}
    >
      查找免洗方案
    </Button>
  );
  const partialSearch = activeResult?.truncated || activeResult?.alternativesTruncated;
  const searchMore = partialSearch && budget < 4000000 &&
    <Button size="sm" onClick={()=>setBudget(budget*2)}>继续深搜</Button>;

  useEffect(() => {
    setExpandedSlot(null);
    setComparing(false);
    setConfirmUpdate(false);
    setSelectionChanged(false);
  }, [calculate, priorityTab]);

  useEffect(() => {
    if (selectedPlanId && (!activeTargets.length || (activeResult && selectedIndex < 0))) {
      setSelectionChanged(!!activeResult?.solutions.length);
      setSelectedPlanId(null);
    }
  }, [selectedPlanId, activeTargets.length, activeResult, selectedIndex]);

  const changePreferredStars = (next: string[]) => {
    setPreferredStars(next);
    const minimums = Object.entries(extras.starMinimums ?? {}).filter(([name]) => next.includes(name));
    changeExtras({ starMinimums: Object.fromEntries(minimums) });
  };

  const updateTarget = (id: string, patch: Partial<SolverSetTarget>) => {
    markEdited();
    setTargets(
      targets.map((row) => {
        if (row.id !== id) return row;
        const next = { ...row, ...patch };
        if (patch.setName !== undefined) {
          const def = defByName.get(patch.setName);
          next.targetPieces = defaultPiecesForSet(def);
          next.requireEthereal = false;
        }
        const def = defByName.get(next.setName);
        const extra = def ? getEtherealBonusCandidate(def) : undefined;
        if (!extra || next.targetPieces < extra.pieces) {
          next.requireEthereal = false;
        }
        return next;
      }),
    );
  };

  const removeTarget = (id: string) => {
    if (activeTargets.some(row => row.id === id)) markEdited();
    setTargets(targets.length === 1 ? [makeTargetRow()] : targets.filter(row => row.id !== id));
  };

  const applyDraftPreset = () => {
    if (draftPresets.length === 0) return;
    markEdited();
    setTargets(draftPresets.map((p) => makeTargetRow(p.setName, p.targetPieces, p.requireEthereal)));
    setPickingPins(false);
  };

  const resetAll = () => {
    setSelectedTemplateId(null);
    closeSaveTemplate();
    applyConfig({ ...DEFAULT_SOLVER_CONFIG, style });
    setPinnedSlots({});
    setPickingPins(false);
  };

  const handleDiagnosisAction = (action: DiagnosisAction) => {
    markEdited();
    switch (action.kind) {
      case 'power': changeExtras({powerSkill:true}); break;
      case 'cores': changeExtras({swapCores:true}); break;
      case 'scroll': changeExtras({scrollTemper:true}); break;
      case 'enable_temper':
        setAllowGraceTemper(true);
        break;
      case 'enable_toughness_temper':
        setAllowToughnessTemper(true);
        break;
      case 'relax_agility':
        setAgility('any');
        break;
      case 'relax_toughness':
        setToughness('any');
        break;
      case 'relax_rarity':
        setMinRarity(0);
        break;
      case 'relax_stat':
        setStatMode('any');
        break;
      case 'relax_location':
        setLocation('all');
        break;
      case 'relax_locked':
        setLockedOnly(false);
        break;
      case 'release_pin': {
        const next = {...pinnedSlots};
        delete next[action.slot];
        setPinnedSlots(next);
        break;
      }
      case 'relax_base': {
        const entry = extras.bases?.[action.slot];
        if (entry) changeExtras({bases: {...extras.bases, [action.slot]: {...entry, required: false}}});
        break;
      }
      case 'relax_star':
        changeExtras({starMinimums: {...extras.starMinimums, [action.name]: 0}});
        break;
      case 'relax_main':
        setMainWeaponCategory('all');
        break;
      case 'relax_sub':
        setSubWeaponCategory('all');
        break;
      case 'relax_art':
        setMainWeaponEnhancedArts([]);
        break;
    }
  };

  const plannedStats = activeSolution?.remainingPoints != null ? activeSolution.neededAttributes : null;
  const statChanges = plannedStats ? NIOH3_ATTRIBUTES.flatMap(({ key, name }) =>
    plannedStats[key] === activeDraft.attributes[key] ? [] : [`${name} ${activeDraft.attributes[key]}→${plannedStats[key]}`]) : [];
  const otherStyle = style === 'samurai' ? 'ninja' : 'samurai';
  const otherScrollKey = otherStyle === 'ninja' ? activeDraft.ninjaScrollKey : activeDraft.samuraiScrollKey;
  const otherGear = Object.values(activeDraft[otherStyle]).map(uid => uid != null ? itemByUid.get(uid) : undefined);
  if (otherScrollKey) otherGear.push(scrollByKey.get(otherScrollKey));
  const affected = plannedStats ? otherGear.flatMap(item => {
    return item && !getUnmetStatReqs(item, activeDraft.attributes).length && getUnmetStatReqs(item, plannedStats).length
      ? [item.name] : [];
  }) : [];
  const otherWarning = affected.length
    ? `${otherStyle === 'ninja' ? '忍者' : '武士'}的${affected.join('、')}将不满足属性要求。` : '';

  const selectedSetNames = new Set(targets.map((t) => t.setName).filter(Boolean));
  const styleLabel = style === 'samurai' ? '武士' : '忍者';
  const updateStyle = solverMode === 'stat_cap' ? statCapSelection.style : style;
  const canApply = solverMode === 'stat_cap'
    ? !!statCapSelection.build && !!onApplyStatCap
    : !!activeSolution && !pickingPins;
  const requestUpdate = () => {
    const hasGear = Object.keys(activeDraft[updateStyle]).length || Object.keys(activeDraft.soulCores).length ||
      activeDraft[updateStyle === 'samurai' ? 'samuraiScrollKey' : 'ninjaScrollKey'];
    if (hasGear || (solverMode === 'set' && statChanges.length)) setConfirmUpdate(true);
    else applyResult('update');
  };
  const applyResult = (action: SolverAction) => {
    if (!canApply) return;
    if (solverMode === 'stat_cap') {
      const {build, style: targetStyle, recommendedGuardianSpiritId} = statCapSelection;
      if (!build || !onApplyStatCap) return;
      const plan = statMaterials((targetStyle === 'samurai' ? '武士' : '忍者') + ' · ' + primaryStat, build, primaryStat, items);
      onApplyStatCap(targetStyle, build, plan, action, primaryStat, recommendedGuardianSpiritId);
    } else {
      if (!activeSolution || pickingPins) return;
      const name = [styleLabel, agility !== 'any' && agility+'敏', toughness !== 'any' && toughness+'韧',
        activeTargets.map(t=>shortGrace(t.setName)).join('+'),activeSolution.label].filter(Boolean).join(' · ');
      onApply(style, activeSolution, materialPlan(name,activeSolution), action);
    }
    if (action !== 'compare') onClose();
  };
  const etherealTop = dualResults?.ethereal.solutions[0];
  const starsTop = dualResults?.stars.solutions[0];
  const priorityBadge = (top: typeof etherealTop) =>
    top && `神宝${top.etherealCount}${preferredStars.length ? ' · ★' + top.preferredStarTotal : ''}`;
  const otherTop = dualResults?.sameTop ? undefined : priorityTab === 'ethereal' ? starsTop : etherealTop;
  const selectPlan = (index: number) => {
    setSelectionChanged(false);
    setSelectedPlanId(index > 0 ? solutions[index].id : null);
    setExpandedSlot(null);
    setComparing(false);
  };

  return (
    <>
      <Dialog open={open} hideCloseButton onClose={onClose} className="panel build-solver" ariaLabel="智能配装">
        <div className="bs-head">
          <div className="bs-head-left">
            <h2 id="bs-title">
              <Sparkles size={16} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--accent)' }} />
              {solverMode === 'stat_cap' ? '极限属性配装' : '智能配装求解'}
            </h2>
            <small role="status" className={artNotice ? 'bs-art-notice' : undefined}>
              {artNotice || (solverMode === 'stat_cap'
                ? '支持 1～3 项属性自由组合或设保底；对照全游理论天花板与当前库存极限。'
                : '从背包和仓库寻找搭配。应用后仅更新本地方案，不修改存档。')}
            </small>
          </div>
          <div className="bs-head-right">
            <Tabs
              size="sm"
              ariaLabel="求解模式"
              value={solverMode}
              onChange={mode => { setArtNotice(''); setSolverMode(mode); }}
              items={[
                { value: 'set', label: '按套装配装' },
                { value: 'stat_cap', label: '极限属性配装' },
              ]}
            />
            <Button size="sm" variant="ghost" aria-label="关闭智能配装" onClick={onClose}>
              <X size={16} />
            </Button>
          </div>
        </div>

        <Activity mode={open && solverMode === 'stat_cap' ? 'visible' : 'hidden'}>
          <StatCapPanel
            onArtNotice={setArtNotice}
            onPrimaryStat={setPrimaryStat}
            powerSkill={!!extras.powerSkill} clanToughness={extras.clanToughness ?? 0} onExtras={changeExtras}
            style={style}
            onStyleChange={handleStyleChange}
            items={items}
            codex={codex}
            activeDraft={activeDraft}
            canPlanEquipment={canPlanEquipment}
            canPlanSoulCore={canPlanSoulCore}
            canPlanScroll={canPlanScroll}
            onActiveBuildChange={handleStatCapSelectionChange}
          />
        </Activity>
        {solverMode === 'set' && (
        <div className="bs-body">
          {/* Left Rail: Slimmed Core Controls + Templates + Collapsible Advanced */}
          <div className="bs-config">
            {/* Style + Save Template + Reset */}
            <div className="bs-section">
              <div className="bs-section-head">
                <SegmentedControl
                  size="sm"
                  ariaLabel="配装风格"
                  value={style}
                  onChange={handleStyleChange}
                  options={[
                    { value: 'samurai', label: '武士' },
                    { value: 'ninja', label: '忍者' },
                  ]}
                />
                <div className="bs-inline-actions">
                  <Button
                    size="sm"
                    disabled={activeTargets.length === 0}
                    title="将当前目标套装、星号优先级与约束存为跨存档复用模板"
                    onClick={openSaveTemplate}
                  >
                    存为模板
                  </Button>
                  <Button size="sm" variant="ghost" title="恢复默认条件" onClick={resetAll}>
                    <RotateCcw size={12} />
                  </Button>
                </div>
              </div>
            </div>

            {/* Inline Save/Overwrite Template Card */}
            {showSaveTemplate && (
              <div className="bs-save-tpl-box">
                {styleTemplates.length > 0 && (
                  <Select<string>
                    label="保存到"
                    value={saveTargetId}
                    options={[
                      { value: '', label: '另存为新模板' },
                      ...styleTemplates.map((t) => ({ value: t.id, label: `覆盖：${t.name}` })),
                    ]}
                    onChange={(id) => {
                      setSaveTargetId(id);
                      const found = styleTemplates.find((t) => t.id === id);
                      if (found) setSaveTplName(found.name);
                    }}
                  />
                )}
                <label className="air-field">
                  <span className="air-field__label">模板名称（{styleLabel}）</span>
                  <Input
                    size="sm"
                    type="text"
                    autoFocus
                    placeholder="如：稻7百万石5东国2"
                    value={saveTplName}
                    onChange={e => setSaveTplName(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleSaveTemplate();
                      if (e.key === 'Escape') closeSaveTemplate();
                    }}
                  />
                </label>
                <small>{describeSolverConfig(currentConfig)}（不含必带装备和角色加成）</small>
                <div className="bs-save-tpl-actions">
                  <Button size="sm" variant="ghost" onClick={closeSaveTemplate}>
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!saveTplName.trim() || !activeTargets.length}
                    onClick={handleSaveTemplate}
                  >
                    {saveTargetId ? '确认覆盖' : '保存模板'}
                  </Button>
                </div>
              </div>
            )}

            {templateError && <small className="danger-box" role="alert">{templateError}</small>}

            {/* Collapsible Templates List */}
            {styleTemplates.length > 0 && (
              <details ref={templateDetailsRef} className="quiet-details bs-template-list">
                <summary>
                  <span>配装模板 ({styleTemplates.length})</span>
                  <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
                </summary>
                {styleTemplates.map((tpl) => {
                  const checked = selectedTemplateId === tpl.id;
                  return (
                    <div
                      key={tpl.id}
                      className="template-row"
                      data-selected={checked || undefined}
                      title={describeSolverConfig(tpl.config)}
                    >
                      <Checkbox
                        size="sm"
                        checked={checked}
                        onChange={() => handleSelectTemplate(tpl)}
                        label={tpl.name}
                      />
                      <Button
                        iconOnly
                        size="xs"
                        variant="danger-ghost"
                        onClick={() => handleDeleteTemplate(tpl.id)}
                        aria-label={`删除配装模板 ${tpl.name}`}
                      >
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  );
                })}
              </details>
            )}

            {/* 重置或整组回填目标时，同时清空旧行和下拉框的内部状态。 */}
            <div className="bs-section" key={targets[0]?.id}>
              <div className="bs-section-head">
                <span className="bs-section-title">目标恩宠 / 套装（{activeTargets.length}/{MAX_TARGETS}）</span>
                <div className="bs-inline-actions">
                  {activeTargets.length > 0 && (
                    <span className="bs-slot-budget" data-over={slotBudget.over ? 'true' : undefined}
                      title={hasAnyMinusOne ? '按库存有减件效果估算，实际需装备该物品' : '按未减件估算'}>
                      {slotBudget.need}/{SOLVER_SLOTS.length}槽
                    </span>
                  )}
                  {draftPresets.length > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="将本地方案已激活的套装与件数填入目标"
                      onClick={applyDraftPreset}
                    >
                      按方案填入
                    </Button>
                  )}
                </div>
              </div>

              {targets.map((row, idx) => {
                const def = defByName.get(row.setName);
                const extra = def ? getEtherealBonusCandidate(def) : undefined;
                const rowSetOptions = setOptions.filter(
                  (o) => o.value === row.setName || !selectedSetNames.has(o.value),
                );
                const tierOpts = setTierOptions(def);
                const canRequireEthereal = Boolean(extra && row.targetPieces >= extra.pieces);

                return (
                  <div key={row.id} className="bs-target-card">
                    <div className="bs-target-row">
                      <AirSelect
                        size="sm"
                        label={`目标套装 ${idx + 1}`}
                        placeholder="请选择"
                        value={row.setName}
                        options={rowSetOptions}
                        searchable
                        searchPlaceholder="搜索名称…"
                        onChange={(val) => updateTarget(row.id, { setName: val })}
                      />
                      <AirSelect
                        size="sm"
                        label={`目标件数 ${idx + 1}`}
                        value={row.targetPieces}
                        options={tierOpts}
                        disabled={!row.setName}
                        onChange={(val) => updateTarget(row.id, { targetPieces: val })}
                      />
                      <Button
                        size="xs"
                        variant="danger-ghost"
                        iconOnly
                        className="bs-target-remove"
                        aria-label={targets.length > 1 ? '移除该目标' : '清空该目标'}
                        title={targets.length > 1 ? '移除该目标' : '清空'}
                        disabled={targets.length === 1 && !row.setName}
                        onClick={() => removeTarget(row.id)}
                      >
                        <X size={13} />
                      </Button>
                    </div>

                    {canRequireEthereal && (
                      <Checkbox
                        size="sm"
                        checked={row.requireEthereal}
                        onChange={checked => updateTarget(row.id, { requireEthereal: checked })}
                        label={<span className="bs-ethereal-check">要求全神宝（激活「{extra?.name}」）</span>}
                      />
                    )}
                  </div>
                );
              })}

              {targets.length < MAX_TARGETS && (
                <div className="bs-target-foot">
                  <Button size="sm" variant="ghost" onClick={() => setTargets([...targets, makeTargetRow()])}>
                    <Plus size={13} /> 添加目标
                  </Button>
                </div>
              )}
            </div>

            {/* Core Constraints */}
            <div className="bs-section">
              <div className="bs-constraints-grid">
                <Select
                  label="敏捷档位"
                  value={agility}
                  options={AGILITY_OPTIONS}
                  onChange={(v) => {
                    markEdited();
                    setAgility(v);
                  }}
                />
                <Select
                  label="坚忍度"
                  value={toughness}
                  options={TOUGHNESS_OPTIONS}
                  onChange={(v) => {
                    markEdited();
                    setToughness(v);
                  }}
                />
                <Select
                  label="最低品质"
                  value={minRarity}
                  options={RARITY_OPTIONS}
                  onChange={(v) => {
                    markEdited();
                    setMinRarity(v);
                  }}
                />
                <Select
                  label="主武器类型"
                  value={mainWeaponCategory}
                  options={weaponOptions}
                  onChange={(v) => {
                    markEdited();
                    setMainWeaponCategory(v);
                    const nextOpts = buildEnhancedArtOptions(
                      items.filter((it) => it.kind === 'melee_weapon' && matchesStyle(getItemStyle(it), style)),
                      codex?.enhanced_martial_arts,
                      { style, weaponCategory: v },
                    );
                    setMainWeaponEnhancedArts(pruneEnhancedArts(mainWeaponEnhancedArts, nextOpts));
                  }}
                />
              </div>
              {!extras.immediate && (
                <div className="bs-inline-checks">
                  <span title="武器/防具上的 32 种常规恩宠可按星号与品质择优改洗；饰品、绘卷、固定套装及修罗 21+ 恩宠始终仅用原件">
                    <Checkbox
                      size="sm"
                      checked={allowGraceTemper}
                      onChange={checked => {
                        markEdited();
                        setAllowGraceTemper(checked);
                      }}
                      label="允许洗常规恩宠"
                    />
                  </span>
                  {toughness !== 'any' && (
                    <span title="防具可洗坚忍度：头/胸/手/足 +8，腿甲 +11">
                      <Checkbox
                        size="sm"
                        checked={allowToughnessTemper}
                        onChange={checked => {
                          markEdited();
                          setAllowToughnessTemper(checked);
                        }}
                        label="防具洗坚忍度 (+8/+11)"
                      />
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Pinned Required Equipment */}
            <div className="bs-section">
              <div className="bs-section-head">
                <span className="bs-section-title">
                  <Pin size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                  必带装备（{pinnedEntries.length}）
                </span>
                <div className="bs-inline-actions">
                  {draftFilledCount > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      title="把本地方案已选的装备与绘卷全部设为必带"
                      onClick={() => setPinnedSlots({ ...draftStyleSlots })}
                    >
                      导入方案
                    </Button>
                  )}
                  {pinnedEntries.length > 0 && (
                    <Button size="sm" variant="danger-soft" onClick={() => setPinnedSlots({})}>
                      清空
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant={pickingPins ? 'primary' : 'secondary'}
                    onClick={() => setPickingPins(v => !v)}
                  >
                    {pickingPins ? '完成选择' : '+ 选必带'}
                  </Button>
                </div>
              </div>

              {pinnedEntries.length > 0 && (
                <div className="bs-pin-list">
                  {pinnedEntries.map(({ key, label, item }) => (
                    <div key={key} className="bs-pin-row">
                      <span className="bs-pin-row-slot">{label}</span>
                      <span
                        className={`bs-pin-row-name r-text-${Math.min(5, item.rarity)}`}
                        title={`${item.name} Lv.${item.level}${item.plus_value > 0 ? ` (+${item.plus_value})` : ''}${!extras.immediate && allowGraceTemper && isTemperableGracePiece(item) ? ' · 可按需洗恩宠' : ''}`}
                      >
                        {item.name}
                      </span>
                      <Button
                        size="xs"
                        variant="danger-ghost"
                        iconOnly
                        aria-label={`取消固定 ${label}`}
                        title="取消固定"
                        onClick={() => unpinSlot(key)}
                      >
                        <X size={12} />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Preferred Star Effects with Drag & Button Priority Ordering */}
            <div className="bs-section">
              <MultiSelectCombobox
                label="偏好星号词条"
                logicHint="可拖拽调序"
                selected={preferredStars}
                onSelectedChange={changePreferredStars}
                options={starOptions}
                placeholder="搜索星号词条…"
                emptyLabel="当前库存无匹配星号词条"
              />
              <StarPriorityList
                items={preferredStars}
                onChange={changePreferredStars}
                ariaLabel="星号词条优先级顺序"
              />
            </div>

            {/* Collapsible 1: Character Bonuses & Forge Details */}
            <details className="quiet-details bs-more-constraints">
              <summary>
                <span>{extras.immediate ? '角色加成' : '角色加成与加工细项'}</span>
                <span className="bs-more-summary" title={bonusesSummary}>
                  {bonusesSummary}
                </span>
                <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
              </summary>
              <div className="bs-more-body">
                <Checkbox
                  size="sm"
                  checked={!!extras.powerSkill}
                  onChange={checked => changeExtras({ powerSkill: checked })}
                  label="已装备刚力之法（负重上限 +10%）"
                />
                <label className="bs-inline-number">
                  <span>武家坚忍度（上杉）</span>
                  <Input
                    size="sm"
                    type="number"
                    min="0"
                    max="99"
                    value={extras.clanToughness || ''}
                    placeholder="0"
                    onChange={e => changeExtras({ clanToughness: Math.min(99, Math.max(0, Math.floor(+e.target.value))) })}
                  />
                </label>
                <Checkbox
                  size="sm"
                  checked={!!extras.swapCores}
                  onChange={checked => changeExtras({ swapCores: checked })}
                  label="允许换阳魂核补坚忍度（按咒要求）"
                />
                <small>已装备的阳魂核满足咒要求就会计入。{!extras.immediate && toughness !== 'any' && '按已勾选项依次考虑防具加工、换阳魂核、洗绘卷。'}</small>
                {!extras.immediate && (
                  <Checkbox
                    size="sm"
                    checked={!!extras.scrollTemper}
                    onChange={checked => changeExtras({ scrollTemper: checked })}
                    label="允许洗绘卷（刚之深奥、坚忍度）"
                  />
                )}
                {!extras.immediate && extras.scrollTemper && (
                  <small>保留已有的刚之深奥，其他可洗深奥可能被替换。</small>
                )}
                <small>AA 档需刚 ≥150 和刚之深奥。技能与武家按手动填写计入。</small>
              </div>
            </details>

            {/* Collapsible 2: Advanced Filters (Weapons, Armor Bases, Pendants, Scope, Star Minimums) */}
            <details className="quiet-details bs-more-constraints">
              <summary>
                <span>进阶筛选</span>
                <span
                  className="bs-more-summary"
                  title={autoAllocate
                    ? `${moreConstraintsSummary} · 按 Lv.${budgetLevel} 自动加点`
                    : moreConstraintsSummary}
                >
                  {moreConstraintsSummary}
                  {autoAllocate && ' · 自动加点'}
                </span>
                <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
              </summary>
              <div className="bs-more-body">
                <SolverArtSelect
                  selected={mainWeaponEnhancedArts}
                  options={mainWeaponEnhancedArtOptions}
                  onChange={next => {
                    markEdited();
                    setArtNotice('');
                    setMainWeaponEnhancedArts(next);
                  }}
                />
                <div className="bs-constraints-grid">
                  <Select
                    label="副武器类型"
                    value={subWeaponCategory}
                    options={weaponOptions}
                    onChange={(v) => {
                      markEdited();
                      setSubWeaponCategory(v);
                    }}
                  />
                  <Select
                    label="物品范围"
                    value={location}
                    options={LOCATION_OPTIONS}
                    onChange={(v) => {
                      markEdited();
                      setLocation(v);
                    }}
                  />
                </div>
                {!extras.immediate && (
                  <Checkbox
                    size="sm"
                    checked={statMode === 'fit_current'}
                    label="保留当前加点"
                    onChange={checked => {
                      markEdited();
                      setStatMode(checked ? 'fit_current' : 'any');
                    }}
                  />
                )}
                <span title="副武器不切换上场时词条不生效，勾选后副武器仅用于凑恩宠/套装，不参与星号词条打分">
                  <Checkbox
                    size="sm"
                    checked={subWeaponAsPendant}
                    onChange={checked => {
                      markEdited();
                      setSubWeaponAsPendant(checked);
                    }}
                    label="副武器仅作挂件（不计词条偏好）"
                  />
                </span>
                <span title="勾选后远程武器仅用于凑恩宠/套装，不参与星号词条打分">
                  <Checkbox
                    size="sm"
                    checked={rangedAsPendant}
                    onChange={checked => {
                      markEdited();
                      setRangedAsPendant(checked);
                    }}
                    label="远程武器仅作挂件（不计词条偏好）"
                  />
                </span>
                <Checkbox
                  size="sm"
                  checked={lockedOnly}
                  onChange={checked => {
                    markEdited();
                    setLockedOnly(checked);
                  }}
                  label="仅用已锁定装备"
                />

                <div className="bs-subdivider" />

                {/* On-demand Armor Bases */}
                <div className="bs-subblock">
                  <div className="bs-section-head">
                    <span className="bs-subblock-title">防具基底偏好</span>
                    {(extras.fixedEffect || Object.keys(extras.bases ?? {}).length > 0) && (
                      <Button
                        size="sm"
                        variant="danger-soft"
                        onClick={() => {
                          setActiveBaseSlots([]);
                          changeExtras({ bases: {}, fixedEffect: undefined });
                        }}
                      >
                        清空
                      </Button>
                    )}
                  </div>
                  <div className="bs-constraints-grid">
                    <Select label="优先固有词条（不强制）" value={extras.fixedEffect ?? ''}
                      options={fixedOptions} onChange={(name: string) => changeExtras({fixedEffect: name || undefined})} />
                    {families.length > 0 && (
                      <Select
                        label="整套填入系列"
                        value=""
                        placeholder="选择系列"
                        options={families.map((value) => ({ value, label: value }))}
                        onChange={(family: string) => {
                          const bases: SolverExtras['bases'] = {};
                          const keys: string[] = [];
                          for (const slot of armorBases) {
                            const ids = slot.options.filter((o) => o.family === family).map((o) => Number(o.value));
                            if (ids.length) {
                              bases[slot.key] = { ids, required: false };
                              keys.push(slot.key);
                            }
                          }
                          setActiveBaseSlots(keys);
                          changeExtras({ bases });
                        }}
                      />
                    )}
                    {(() => {
                      const shownSet = new Set([...activeBaseSlots, ...Object.keys(extras.bases ?? {})]);
                      const remaining = armorBases.filter((s) => !shownSet.has(s.key));
                      if (remaining.length === 0) return null;
                      return (
                        <Select
                          label="按部位添加"
                          value=""
                          placeholder="选择部位"
                          options={remaining.map((s) => ({ value: s.key, label: s.label }))}
                          onChange={(slotKey: string) => {
                            if (slotKey) setActiveBaseSlots((prev) => (prev.includes(slotKey) ? prev : [...prev, slotKey]));
                          }}
                        />
                      );
                    })()}
                  </div>
                  {armorBases
                    .filter((s) => activeBaseSlots.includes(s.key) || Boolean(extras.bases?.[s.key]))
                    .map(({ key, label, options }) => {
                      const entry = extras.bases?.[key];
                      const setBase = (ids: number[], required: boolean) => {
                        const bases = { ...extras.bases };
                        if (ids.length) bases[key] = { ids, required };
                        else delete bases[key];
                        changeExtras({ bases });
                      };
                      return (
                        <div key={key} className="bs-base-slot-card">
                          <div className="bs-section-head">
                            <span className="bs-subblock-title">{label}</span>
                            <div className="bs-inline-actions">
                              {entry && (
                                <SegmentedControl
                                  size="sm"
                                  ariaLabel={`${label}基底选择方式`}
                                  value={entry.required ? 'only' : 'prefer'}
                                  onChange={value => {
                                    if ((value === 'only') !== entry.required) setBase(entry.ids, value === 'only');
                                  }}
                                  options={[
                                    {
                                      value: 'prefer',
                                      label: <span title="优先使用所选基底，也可以使用其他基底">优先选择</span>,
                                    },
                                    { value: 'only', label: <span title="该部位必须使用所选基底中的一种">仅限所选</span> },
                                  ]}
                                />
                              )}
                              <Button
                                size="xs"
                                variant="danger-ghost"
                                iconOnly
                                aria-label={`移除 ${label} 基底限定`}
                                onClick={() => {
                                  setActiveBaseSlots(prev => prev.filter(k => k !== key));
                                  setBase([], false);
                                }}
                              >
                                <X size={12} />
                              </Button>
                            </div>
                          </div>
                          <MultiSelectCombobox
                            hintPosition="below"
                            missingLabel="暂无此基底"
                            options={options}
                            selected={entry?.ids.map(String) ?? []}
                            onSelectedChange={(ids) => setBase(ids.map(Number), !!entry?.required)}
                            placeholder={`选择${label}基底…`}
                            emptyLabel="无对应库存"
                          />
                        </div>
                      );
                    })}
                </div>

                {/* Star minimums (only when preferred stars selected) */}
                {preferredStars.length > 0 && (
                  <>
                    <div className="bs-subdivider" />
                    <div className="bs-subblock">
                      <span className="bs-subblock-title">星号最低命中次数（0 为仅偏好）</span>
                      {preferredStars.map((name) => (
                        <label key={name} className="bs-inline-number">
                          <span className="bs-inline-number-name" title={name}>{name}</span>
                          <Input
                            size="sm"
                            type="number"
                            min="0"
                            max="11"
                            placeholder="0"
                            value={extras.starMinimums?.[name] || ''}
                            onChange={e =>
                              changeExtras({
                                starMinimums: {
                                  ...extras.starMinimums,
                                  [name]: Math.min(11, Math.max(0, Math.trunc(+e.target.value))),
                                },
                              })
                            }
                          />
                        </label>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </details>
          </div>

          {/* Right Pane: Pin Picker OR Dual-Priority Solutions / Diagnostics */}
          <div className="bs-results" aria-busy={calculating && !pickingPins}>
            {extras.immediate && (
              <div className="bs-section-head">
                <strong>免洗方案</strong>
                <small>所有方案均沿用当前加点，不洗恩宠、装备词条或绘卷</small>
                <Button size="sm" onClick={() => changeExtras({ immediate: false })}>
                  <ArrowLeft size={13} /> 返回加工规划
                </Button>
              </div>
            )}
            {pickingPins ? (
              <>
                <div className="bs-section-head">
                  <span className="bs-section-title">
                    选择必带装备（{styleLabel} · 已固定 {pinnedEntries.length} 件）
                  </span>
                  <Button size="sm" variant="primary" onClick={() => setPickingPins(false)}>
                    <ArrowLeft size={13} /> 完成并返回求解
                  </Button>
                </div>

                <div className="bs-pin-slot-tabs" role="group" aria-label="按槽位筛选必带装备">
                  <button
                    type="button"
                    className="bs-pin-slot-tab"
                    aria-pressed={pinSlotFilter === 'all'}
                    onClick={() => setPinSlotFilter('all')}
                  >
                    全部槽位
                  </button>
                  {SOLVER_SLOTS.map(({ key, label }) => (
                    <button
                      key={key}
                      type="button"
                      className="bs-pin-slot-tab"
                      aria-pressed={pinSlotFilter === key}
                      onClick={() => setPinSlotFilter(key)}
                    >
                      {pinnedSlots[key] && <span className="bs-pin-dot" />}
                      {label}
                    </button>
                  ))}
                </div>

                <div className="bs-pin-picker-bar">
                  <div style={{ flex: 1, minWidth: '12rem' }}>
                    <SearchInput
                      size="sm"
                      aria-label="搜索必带装备"
                      value={pinQuery}
                      placeholder="搜索必带装备…"
                      title="可搜装备名称、武器类型、恩宠、套装或星号词条"
                      onChange={e => setPinQuery(e.target.value)}
                    />
                  </div>
                  <small style={{ margin: 0 }}>共 {pinCandidates.length} 件</small>
                </div>

                <div className="bs-scroll-area">
                  {pinCandidates.length === 0 ? (
                    <div className="bs-empty-state">
                      <p>当前条件下没有匹配的{styleLabel}装备或已解锁绘卷。</p>
                    </div>
                  ) : (
                    <div className="bs-pin-picker-list">
                      {pinCandidates.slice(0, pinVisibleCount).map((it) => {
                        const pinnedAt = findPinnedSlotOf(it);
                        const preferredTarget = pinSlotFilter !== 'all' ? pinSlotFilter : undefined;
                        const isPinnedHere = pinnedAt != null && (!preferredTarget || pinnedAt === preferredTarget);
                        return (
                          <div
                            key={`${it.kind}:${it.slot_index}:${it.uid}`}
                            className="bs-pin-candidate"
                            data-pinned={pinnedAt != null ? 'true' : undefined}
                          >
                            <div className="bs-pin-candidate-info">
                              <div className="bs-slot-name-row">
                                <Badge tone="neutral">
                                  {it.kind === 'scroll' ? '绘卷' : it.category}
                                </Badge>
                                <span className={`bs-slot-name r-text-${Math.min(5, it.rarity)}`} title={it.name}>
                                  {it.name}
                                </span>
                                <span className="bs-slot-lv">
                                  Lv.{it.level}
                                  {it.plus_value > 0 ? ` (+${it.plus_value})` : ''}
                                </span>
                                {it.location === 'storehouse' && (
                                  <Badge tone="neutral">
                                    仓库
                                  </Badge>
                                )}
                                {pinnedAt && (
                                  <Badge tone="accent">
                                    必带 · {SLOT_LABEL.get(pinnedAt)}
                                  </Badge>
                                )}
                              </div>
                              <ItemSummary item={it} visible variant="warehouse" />
                            </div>
                            <Button
                              className="item-toggle"
                              aria-pressed={isPinnedHere}
                              size="xs"
                              variant={isPinnedHere ? 'subtle' : 'secondary'}
                              onClick={() => togglePinItem(it, preferredTarget)}
                            >
                              {isPinnedHere ? (
                                <>
                                  <PinOff size={12} /> 取消必带
                                </>
                              ) : pinnedAt ? (
                                <>
                                  <Pin size={12} /> 移至{SLOT_LABEL.get(preferredTarget!)}
                                </>
                              ) : (
                                <>
                                  <Pin size={12} /> 设为必带
                                </>
                              )}
                            </Button>
                          </div>
                        );
                      })}
                      {pinCandidates.length > pinVisibleCount && (
                        <Button
                          size="sm"
                          variant="ghost"
                          style={{ alignSelf: 'center', marginTop: 4 }}
                          onClick={() => setPinVisibleCount(c => c + PIN_PAGE_LIMIT)}
                        >
                          显示更多（还有 {pinCandidates.length - pinVisibleCount} 件）
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : calculating ? (
              <div className="bs-empty-state" role="status">
                <Spinner size={24} label="" />
                <h3>{extras.immediate ? '正在查找免洗方案…' : '正在计算配装…'}</h3>
              </div>
            ) : !dualResults ? (
              <div className="bs-empty-state">
                <Sparkles size={28} style={{ color: 'var(--accent)', opacity: 0.85 }} />
                <h3>{styleScopedItems.length ? '选择目标恩宠或套装即可自动求解' : '当前风格没有可用装备'}</h3>
                <p>
                  {styleScopedItems.length ? '添加 1～4 个目标。指定偏好星号后，可比较神宝优先和星号优先的搭配。' : '请切换风格或检查存档中的背包与仓库。'}
                </p>
                <div className="bs-quick-presets">
                  {draftPresets.length > 0 && (
                    <Button size="sm" variant="primary" onClick={applyDraftPreset}>
                      按本地方案套装求解（{draftPresets.map((p) => `${shortGrace(p.setName)}${p.targetPieces}`).join(' + ')}）
                    </Button>
                  )}
                  {topOwnedGrace && (
                    <Button
                      size="sm"
                      onClick={() => {
                        markEdited();
                        const def = defByName.get(topOwnedGrace.value);
                        setTargets([makeTargetRow(topOwnedGrace.value, defaultPiecesForSet(def), false)]);
                      }}
                    >
                      试试库存最多的「{topOwnedGrace.label}」
                    </Button>
                  )}
                  {styleScopedItems.length > 0 && findReadyButton}
                </div>
              </div>
            ) : solutions.length > 0 && activeSolution && activeResult ? (
              <>
                {/* Dual-Priority View Switcher */}
                <div className="bs-priority-head">
                  <div className="bs-priority-controls">
                    {dualResults.equivalent ? <strong>推荐方案</strong> : (
                      <Tabs
                        size="sm"
                        ariaLabel="排序优先级视角"
                        value={priorityTab}
                        onChange={mode => {
                          setSelectedPlanId(null);
                          setPriorityTab(mode);
                        }}
                        items={[
                          { value: 'ethereal', label: '神宝优先', badge: priorityBadge(etherealTop) },
                          { value: 'stars', label: '星号优先', badge: priorityBadge(starsTop) },
                        ]}
                      />
                    )}
                    {(solutions.length > 1 || otherTop) && (
                      <Button size="sm" aria-haspopup="dialog" onClick={() => setComparing(true)}>
                        <Columns2 size={14} /> 同屏对比
                      </Button>
                    )}
                    {findReadyButton}
                  </div>
                  {selectionChanged && <small role="status">原方案已不在推荐列表，已改选首选</small>}
                  {partialSearch && (
                    <small>{activeResult.truncated ? '结果可能未达最优' : '还有更多备选可搜'} {searchMore}</small>
                  )}
                </div>

                {solutions.length > 1 && (
                  <div className="bs-plan-tabs" role="tablist" aria-label="推荐方案列表">
                    {solutions.map((sol, idx) => (
                      <button
                        key={sol.id}
                        type="button"
                        role="tab"
                        className="bs-plan-tab"
                        aria-selected={idx === safePlanIdx}
                        onClick={() => selectPlan(idx)}
                      >
                        <strong>方案 {idx+1} · {sol.label}</strong>
                        <span>
                          {sol.agility ? `${sol.agility}敏` : '—'}
                          {sol.weightRatio != null ? ` ${sol.weightRatio.toFixed(1)}%` : ''}
                          {' · '}
                          {sol.toughnessTemperNeededSlots.length > 0
                            ? `坚忍${sol.toughness}→${sol.projectedToughness}(${sol.projectedGrade}韧)`
                            : `坚忍${sol.toughness}(${sol.toughnessGrade}韧)`}
                          {' · '}神宝{sol.etherealCount}
                          {sol.needUltimate ? ' · 需洗刚之深奥' : ''}
                          {sol.temperCount > 0 ? ` · 需洗${sol.temperCount}` : ''}
                          {sol.preferredStarTotal > 0 ? ` · ★${sol.preferredStarTotal}` : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Active Solution Metrics */}
                <div className="bs-summary-bar">
                  <div className="bs-set-pills">
                    {activeSolution.activeSets.map((set) => (
                      <span
                        key={set.name}
                        className="bs-set-pill"
                        data-ethereal={set.showEthereal ? 'true' : undefined}
                      >
                        <span className={set.isGrace ? 'affix-grace' : 'affix-set'}>
                          {set.isGrace ? '◆ ' : '◇ '}
                          <EffectLink setName={set.name}>{set.displayName}</EffectLink>
                        </span>
                        <strong>{set.effectivePieces}件</strong>
                      </span>
                    ))}
                    {activeSolution.hasMinusOne && (
                      <Badge tone="accent">
                        八尺 -1 生效
                      </Badge>
                    )}
                    {activeSolution.temperCount > 0 ? (
                      <Badge tone="warning">
                        需洗恩宠 {activeSolution.temperCount} 件
                      </Badge>
                    ) : (
                      <Badge tone="success">
                        {activeSolution.needUltimate || activeSolution.toughnessTemperNeededSlots.length ? '恩宠免洗' : '本套无需加工'}
                      </Badge>
                    )}
                  </div>

                  <div className="bs-metrics">
                    <span>
                      负重：
                      {activeSolution.weightTenths != null
                        ? `${(activeSolution.weightTenths / 10).toFixed(1)} / ${(activeSolution.weightLimitTenths / 10).toFixed(1)}（${activeSolution.weightRatio?.toFixed(1)}% · ${activeSolution.agility ?? '—'} 敏）`
                        : '部分装备缺重量数据'}
                    </span>
                    <span
                      title={
                        activeSolution.toughnessTemperBonus > 0
                          ? `当前 ${activeSolution.toughness}，加工上限 ${activeSolution.toughnessPotential}${activeSolution.toughnessPotential >= 320 && !activeSolution.canReachToughnessAA ? '（需刚≥150 且刚之深奥解锁 AA 韧）' : ''}`
                          : undefined
                      }
                    >
                      坚忍度：{activeSolution.toughness}（{activeSolution.toughnessGrade} 韧）
                      {activeSolution.toughnessTemperNeededSlots.length > 0
                        ? ` → 加工后 ${activeSolution.projectedToughness}，上限 ${activeSolution.toughnessPotential}（需洗：${activeSolution.toughnessTemperNeededSlots.join('、')}）`
                        : activeSolution.toughnessTemperBonus > 0
                          ? ` · 洗词条上限 ${activeSolution.toughnessPotential}`
                          : ''}
                      {activeSolution.toughnessPotential >= 320 && !activeSolution.canReachToughnessAA && toughness === 'AA'
                        ? '（需刚≥150 且刚之深奥）'
                        : ''}
                    </span>
                    <span className={statChanges.length ? 'bs-metric-warn' : 'bs-metric-ok'}>
                      {statChanges.length && activeSolution.remainingPoints != null
                        ? `需调整共用加点 · 方案 Lv.${budgetLevel - activeSolution.remainingPoints} · 剩余 ${activeSolution.remainingPoints} 点`
                        : '沿用当前加点'}
                    </span>
                    <span>神宝 {activeSolution.etherealCount} 件{preferredStars.length > 0 &&
                      ` · 偏好星号命中 ${activeSolution.preferredStarHits.length}/${preferredStars.length} 种`}</span>
                  </div>

                  {safePlanIdx === 0 && (
                    <small>推荐理由　{recommendation(activeSolution, solutions[1], priorityTab, preferredStars)}</small>
                  )}

                  {activeSolution.preferredStarHits.length > 0 && (
                    <div className="bs-pref-hits">
                      {activeSolution.preferredStarHits.map((h) => (
                        <span key={h.name}>
                          ★ {h.name} ×{h.count}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* 11-Slot Solution Preview Grid */}
                <div className="bs-scroll-area">
                  {(() => {
                    const hasPassiveExtras =
                      activeSolution.setToughness > 0 ||
                      activeSolution.coreToughness > 0 ||
                      Boolean(extras.powerSkill) ||
                      Boolean(extras.clanToughness);
                    const hasAlerts =
                      Boolean(conflicts?.length) ||
                      Boolean(otherWarning) ||
                      activeSolution.needUltimate ||
                      emptied.length > 0 ||
                      coreChanges.length > 0 ||
                      moved.length > 0 ||
                      lost.length > 0;
                    if (!hasPassiveExtras && !hasAlerts && safePlanIdx === 0) return null;
                    return (
                      <div className="bs-review">
                        {hasPassiveExtras && (
                          <span>
                            已计入：
                            {[
                              activeSolution.setToughness > 0 && `套装坚忍 +${activeSolution.setToughness}`,
                              describeCoreToughness(activeSolution, activeDraft.attributes.magic),
                              extras.powerSkill && '刚力之法 +10%',
                              extras.clanToughness && `武家 +${extras.clanToughness}`,
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        )}
                        {!!conflicts?.length && <strong>与其他方案的恩宠目标冲突（{conflicts.map(s=>s.label).join('、')}），可切换避开冲突的备选方案。</strong>}
                        {otherWarning && <strong>{otherWarning}</strong>}
                        {activeSolution.needUltimate && <strong>需在绘卷洗出「刚之深奥」后才能解锁 AA 档。</strong>}
                        {emptied.length > 0 && <strong>应用后空槽：{emptied.map(s=>s.label).join('、')}</strong>}
                        {coreChanges.length > 0 && <strong>需调整阳魂核（两种风格共用）　{coreChanges.join(' · ')}</strong>}
                        {moved.length > 0 && <strong>将从阴之座移出 {moved.length} 枚魂核</strong>}
                        {lost.length > 0 && <strong>将移除失效快捷键：{lost.join('、')}</strong>}
                        {safePlanIdx > 0 && <details><summary>相比方案 1 更换 {changed.length} 件 · 坚忍度加工 {solutions[0].toughnessTemperNeededSlots.length} → {activeSolution.toughnessTemperNeededSlots.length} 件 · 洗恩宠 {solutions[0].temperCount} → {activeSolution.temperCount} 件</summary>
                          {changed.map(({key,label})=><div key={key}>{label}　{solutions[0].slots[key]?.name ?? '空'} → {activeSolution.slots[key]?.name ?? '空'}</div>)}
                          {preferredStars.map(name => {
                            const count = (s:SolverSolution)=>s.preferredStarHits.find(h=>h.name===name)?.count ?? 0;
                            return count(solutions[0]) !== count(activeSolution) && <div key={name}>★ {name}　{count(solutions[0])} → {count(activeSolution)}</div>;
                          })}
                        </details>}
                      </div>
                    );
                  })()}
                  <div className="bs-slot-grid">
                    {SOLVER_SLOTS.map(({ key, label }) => {
                      const it = activeSolution.slots[key];
                      const temperPlan = activeSolution.temperPlans[key];
                      const isPinned = Boolean(pinnedSlots[key]);
                      const isPendant =
                        (key === 'sub_weapon' && subWeaponAsPendant) ||
                        (key === 'ranged' && rangedAsPendant);
                      const isExpanded = expandedSlot === key;
                      if (!it) {
                        return (
                          <div key={key} className="bs-slot-card" data-empty="true">
                            <div className="bs-slot-card-head">
                              <span className="bs-slot-label">{label}</span>
                              <Badge tone="neutral">空槽</Badge>
                            </div>
                            <small>当前筛选下无匹配物品，保留为空</small>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={key}
                          role="button"
                          tabIndex={0}
                          className="bs-slot-card"
                          data-expanded={isExpanded ? 'true' : undefined}
                          onClick={() => setExpandedSlot((cur) => (cur === key ? null : key))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setExpandedSlot((cur) => (cur === key ? null : key));
                            }
                          }}
                        >
                          <div className="bs-slot-card-head">
                            <span className="bs-slot-label">{label}</span>
                            <span className="bs-slot-tags" onClick={(e) => e.stopPropagation()}>
                              {isPendant && (
                                <Badge tone="neutral" title="仅用于凑套装/恩宠，不计入偏好星号打分">
                                  挂件
                                </Badge>
                              )}
                              {itemHasMinusOne(it) && (
                                <Badge tone="accent">
                                  -1
                                </Badge>
                              )}
                              {it.location === 'storehouse' && (
                                <Badge tone="neutral">
                                  仓库
                                </Badge>
                              )}
                              <Button
                                className="item-toggle"
                                aria-pressed={isPinned}
                                size="xs"
                                variant={isPinned ? 'subtle' : 'ghost'}
                                title={isPinned ? '取消固定此件装备' : '将此件设为必带装备，锁定后继续微调其余槽位'}
                                onClick={() => togglePinItem(it, key)}
                              >
                                {isPinned ? (
                                  <>
                                    <PinOff size={11} /> 已固定
                                  </>
                                ) : (
                                  <>
                                    <Pin size={11} /> 固定
                                  </>
                                )}
                              </Button>
                            </span>
                          </div>

                          <div className="bs-slot-name-row">
                            <span className={`bs-slot-name r-text-${Math.min(5, it.rarity)}`} title={it.name}>
                              {it.name}
                            </span>
                            <span className="bs-slot-lv">
                              Lv.{it.level}
                              {it.plus_value > 0 ? ` (+${it.plus_value})` : ''}
                            </span>
                          </div>
                          <WeaponTraitRow item={it} />

                          {(activeSolution.washTargets[key] || (key === 'scroll' && activeSolution.needUltimate)) && (
                            <Button
                              size="sm"
                              disabled={key === 'scroll' ? !canPlanScroll : !canPlanEquipment}
                              onClick={e => {
                                e.stopPropagation();
                                setTemperPreview({
                                  item: it,
                                  toughness: activeSolution.washTargets[key],
                                  prefixes: [
                                    ...(activeSolution.washTargets[key] ? [60609] : []),
                                    ...(key === 'scroll' && activeSolution.needUltimate ? [17193] : []),
                                  ],
                                });
                              }}
                            >
                              需洗 {activeSolution.washTargets[key] && '坚忍度 +' + activeSolution.washTargets[key]} {key === 'scroll' && activeSolution.needUltimate && '刚之深奥'} · 观星
                            </Button>
                          )}
                          {temperPlan && (
                            <div className="bs-temper-banner" onClick={(e) => e.stopPropagation()}>
                              <span>
                                需洗恩宠：{shortGrace(temperPlan.from)} → {shortGrace(temperPlan.to)}
                              </span>
                              <Button
                                size="sm"
                                disabled={!canPlanEquipment}
                                title={
                                  canPlanEquipment
                                    ? `打开锻造铺规划洗「${temperPlan.to}」的最短路线`
                                    : '请先在桌面端加载支持的存档'
                                }
                                onClick={() => setTemperPreview({ item: it, targetGrace: temperPlan.to })}
                              >
                                <Wrench size={11} /> 看洗法
                              </Button>
                            </div>
                          )}

                          <ItemSummary item={it} visible variant="slot" />

                          {isExpanded && (
                            <div className="bs-slot-expanded">
                              <ItemSummary item={it} visible variant="picker" />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="bs-section-head">
                  <span className="bs-section-title" style={{ color: 'var(--danger-ink)' }}>
                    本次未搜到满足全部条件的配装 {searchMore}
                  </span>
                  {findReadyButton}
                </div>

                <div className="bs-scroll-area">
                  <div className="bs-diag-list">
                    {(activeResult?.diagnosis ?? []).map((diag, idx) => (
                      <div key={idx} className="bs-diag-card" data-tone={diag.tone}>
                        <div className="bs-diag-head">
                          <span className="bs-diag-title">
                            <AlertTriangle size={14} />
                            {diag.title}
                          </span>
                          {diag.action && (
                            <Button size="sm" onClick={() => handleDiagnosisAction(diag.action!)}>
                              {diag.action.label}
                            </Button>
                          )}
                        </div>
                        <p className="bs-diag-detail">{diag.detail}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
        )}

        <footer className="bs-foot">
          {solverMode === 'stat_cap' ? (
            <>
              <div>
                <small>
                  {statCapSelection.build
                    ? `当前选中「${statCapSelection.label}」，应用后将更新本地方案的「${styleLabel}」装备、绘卷、阳之座 2 枚魂核${statCapSelection.recommendedGuardianSpiritId ? '及推荐守护灵' : ''}。`
                    : '仅可应用满足当前条件的库存方案。理论结果、计算中或未达标方案仅供参考。'}
                </small>
              </div>
            </>
          ) : (
            <>
              <div>
                {calculating ? <small>计算完成后可对比或保存方案</small> : plannedStats ? (
                  <small>
                    最低加点　{NIOH3_ATTRIBUTES.map(({ name, key }) => name + plannedStats[key]).join(' · ')}
                    <br />{statChanges.length
                      ? '武士与忍者共用加点。可在进阶筛选中勾选「保留当前加点」。'
                      : '剩余点数可在「加点」页自由分配。'}
                  </small>
                ) : (
                  <small>
                    {activeSolution
                      ? activeSolution.temperCount > 0
                        ? `含 ${activeSolution.temperCount} 件待洗恩宠胚子，可先点「看洗法」核对路线；应用后更新本地方案。`
                        : `点击卡片可展开完整词条；应用后更新本地方案的「${styleLabel}」装备与绘卷${coreChanges.length ? '及共用阳魂核' : ''}。`
                      : '提示：仅已解锁的绘卷会参与恩宠件数统计。'}
                  </small>
                )}
              </div>
            </>
          )}
          <div className="bs-foot-right">
            <Button onClick={onClose}>关闭</Button>
            {solverMode === 'set' && poolReady && pool.failed && <small>部分加工池未读取，对应潜力未计入</small>}
            <Button disabled={!canApply} onClick={() => applyResult('compare')}>对比换装</Button>
            <Button disabled={!canApply} onClick={requestUpdate}>更新当前方案</Button>
            <Button variant="primary" disabled={!canApply} onClick={() => applyResult('copy')}>存为新方案</Button>
          </div>
        </footer>
      </Dialog>

      {open && (
        <Dialog
          key={activeDraft.id}
          open={confirmUpdate}
          hideCloseButton
          className="panel"
          ariaLabel="更新当前方案"
          onClose={() => setConfirmUpdate(false)}
        >
          <h2 id="bs-update-title">更新「{activeDraft.name}」的{updateStyle === 'samurai' ? '武士' : '忍者'}配装？</h2>
          <div className="template-form">
            <div>
              将替换该风格的装备、绘卷和加工目标，可能影响共用魂核和快捷栏。
              {solverMode === 'set' && statChanges.length > 0 && (
                <p>同步调整两种风格共用的加点　{statChanges.join('、')}。{otherWarning}</p>
              )}
              {solverMode === 'stat_cap' && !!statCapSelection.recommendedGuardianSpiritId && '同时会尝试换上推荐守护灵。'}
            </div>
            <small>只更新本地方案，不会写入游戏存档。想保留原方案，请取消后选择「存为新方案」。</small>
            <div className="template-actions" data-air-density="default">
              <Button onClick={() => setConfirmUpdate(false)}>取消</Button>
              <Button
                variant="primary"
                disabled={!canApply}
                onClick={() => {
                  setConfirmUpdate(false);
                  applyResult('update');
                }}
              >确认更新</Button>
            </div>
          </div>
        </Dialog>
      )}

      {open && comparing && (solutions.length > 1 || otherTop) && (
        <BuildCompareDialog
          solutions={solutions}
          priority={priorityTab}
          singleView={dualResults?.equivalent}
          selected={safePlanIdx}
          otherTop={otherTop}
          preferredStars={preferredStars}
          subWeaponAsPendant={subWeaponAsPendant}
          rangedAsPendant={rangedAsPendant}
          onChoose={(mode, index) => {
            setPriorityTab(mode);
            selectPlan(index);
          }}
          onClose={() => setComparing(false)}
        />
      )}
      {temperPreview?.item.kind === 'scroll' && canPlanScroll && (
        <ScrollPlannerDialog protectBuild allowReplaceOtherUltimates={extras.scrollTemper} initialToughness={temperPreview.toughness} item={temperPreview.item} initialTargetPrefixes={temperPreview.prefixes} onClose={()=>setTemperPreview(null)}/>
      )}
      {temperPreview && temperPreview.item.kind !== 'scroll' && canPlanEquipment && (
        <EquipmentPlannerDialog
          item={temperPreview.item}
          initialToughness={!!temperPreview.prefixes}
          initialTargetGraceName={temperPreview.targetGrace}
          onClose={() => setTemperPreview(null)}
        />
      )}
    </>
  );
}
