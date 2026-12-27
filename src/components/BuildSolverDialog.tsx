import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { Dialog } from './Dialog';
import { EquipmentPlannerDialog } from './EquipmentPlannerDialog';
import { ItemSummary } from './ItemSummary';
import { MultiSelectCombobox, Select, type SelectOption } from './Select';
import { StarPriorityList } from './StarPriorityList';
import { StatCapPanel } from './StatCapPanel';
import { buildEnhancedArtOptions, EnhancedArtSelect, pruneEnhancedArts, WeaponTraitRow, type EnhancedArtMode } from './WeaponMark';
import { isVisibleSetName } from './ItemSearchFields';
import { matchesStyle, type useEquipmentStyle } from './useEquipmentStyle';
import {
  STYLE_EQUIP_SLOTS,
  computeDraftActiveSets,
  getEtherealBonusCandidate,
  itemFitsEquipSlot,
  type AttributeKey,
  type BuildDraft,
} from '../storage/builds';
import {
  DEFAULT_SOLVER_CONFIG,
  SOLVER_SLOTS,
  deleteSolverTemplate,
  describeSolverConfig,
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

interface BuildSolverDialogProps {
  open: boolean;
  initialStyle: SolverStyle;
  items: InventoryItem[];
  codex: CodexPayload | null;
  activeDraft: BuildDraft;
  itemByUid: ReadonlyMap<number, InventoryItem>;
  scrollByKey: ReadonlyMap<string, InventoryItem>;
  maxCharLevel: number | null;
  canPlanEquipment: boolean;
  canPlanSoulCore?: boolean;
  canPlanScroll?: boolean;
  getItemStyle: ReturnType<typeof useEquipmentStyle>;
  onApply: (
    style: SolverStyle,
    solution: SolverSolution,
    applyAttributes: boolean,
  ) => void;
  onApplyStatCap?: (
    style: SolverStyle,
    build: StatCapBuildResult,
    recommendedGuardianSpiritId?: number | null,
  ) => void;
  onClose: () => void;
}

const MAX_TARGETS = 4;
const PIN_PAGE_LIMIT = 120;
const NINJA_WEAPON_LABELS: Record<string, string> = { 刀: '忍刀', 双刀: '忍双刀', 手甲: '手甲钩' };
const SLOT_LABEL = new Map<SolverSlotKey, string>(SOLVER_SLOTS.map((s) => [s.key, s.label]));

const AGILITY_OPTIONS: readonly SelectOption<AgilityTarget>[] = [
  { value: 'any', label: '不限' },
  { value: 'B', label: 'B 敏 (≤70%)' },
  { value: 'A', label: 'A 敏 (≤30%)' },
];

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

const STAT_MODE_OPTIONS: readonly SelectOption<StatConstraintMode>[] = [
  { value: 'any', label: '不限（可后补点）' },
  { value: 'fit_current', label: '仅当前加点达标' },
];

interface TargetRow extends SolverSetTarget {
  id: number;
}

let nextTargetRowId = 1;

function makeTargetRow(setName = '', targetPieces = 2, requireEthereal = false): TargetRow {
  return { id: nextTargetRowId++, setName, targetPieces, requireEthereal };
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
  maxCharLevel,
  canPlanEquipment,
  canPlanSoulCore = false,
  canPlanScroll = false,
  getItemStyle,
  onApply,
  onApplyStatCap,
  onClose,
}: BuildSolverDialogProps) {
  const [solverMode, setSolverMode] = useState<'set' | 'stat_cap'>('set');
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
  const [targets, setTargets] = useState<TargetRow[]>(() => [makeTargetRow()]);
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
  const [mainWeaponEnhancedArtMode, setMainWeaponEnhancedArtMode] = useState<EnhancedArtMode>(
    DEFAULT_SOLVER_CONFIG.mainWeaponEnhancedArtMode ?? 'any',
  );
  const [mainWeaponEnhancedArts, setMainWeaponEnhancedArts] = useState<string[]>(
    DEFAULT_SOLVER_CONFIG.mainWeaponEnhancedArts ?? [],
  );
  const [subWeaponAsPendant, setSubWeaponAsPendant] = useState(DEFAULT_SOLVER_CONFIG.subWeaponAsPendant);
  const [rangedAsPendant, setRangedAsPendant] = useState(DEFAULT_SOLVER_CONFIG.rangedAsPendant);
  const [pinnedSlots, setPinnedSlots] = useState<Partial<Record<SolverSlotKey, InventoryItem>>>({});
  const [preferredStars, setPreferredStars] = useState<string[]>([]);

  // Right-pane dual-priority view tab ('ethereal' vs 'stars')
  const [priorityTab, setPriorityTab] = useState<SolverPriorityMode>('ethereal');
  const [selectedPlanIdx, setSelectedPlanIdx] = useState(0);
  const [expandedSlot, setExpandedSlot] = useState<SolverSlotKey | null>(null);
  const [applyAttrs, setApplyAttrs] = useState(false);

  // Global solver templates
  const [templates, setTemplates] = useState<SolverTemplate[]>(() => loadSolverTemplates());
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [saveTargetId, setSaveTargetId] = useState('');
  const [saveTplName, setSaveTplName] = useState('');
  const templateDetailsRef = useRef<HTMLDetailsElement>(null);

  // Direct pin picker state (rendered inside right pane)
  const [pickingPins, setPickingPins] = useState(false);
  const [pinSlotFilter, setPinSlotFilter] = useState<SolverSlotKey | 'all'>('all');
  const [pinQuery, setPinQuery] = useState('');
  const [pinVisibleCount, setPinVisibleCount] = useState(PIN_PAGE_LIMIT);

  // Direct EquipmentPlannerDialog preview for a tempered item
  const [temperPreview, setTemperPreview] = useState<{ item: InventoryItem; targetGrace: string } | null>(null);

  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      setStyle(initialStyle);
      setSelectedPlanIdx(0);
      setExpandedSlot(null);
      setApplyAttrs(false);
      setPickingPins(false);
      setShowSaveTemplate(false);
      setTemperPreview(null);
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open, initialStyle]);

  const markEdited = () => {
    if (selectedTemplateId !== null) setSelectedTemplateId(null);
  };

  const applyConfig = (cfg: SolverTemplateConfig) => {
    setStyle(cfg.style);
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
    setMainWeaponEnhancedArtMode(cfg.mainWeaponEnhancedArtMode ?? 'any');
    setMainWeaponEnhancedArts([...(cfg.mainWeaponEnhancedArts ?? [])]);
    setSubWeaponAsPendant(cfg.subWeaponAsPendant);
    setRangedAsPendant(cfg.rangedAsPendant);
    setPreferredStars([...cfg.preferredStars]);
    setSelectedPlanIdx(0);
    setExpandedSlot(null);
  };

  const handleStyleChange = (next: SolverStyle) => {
    if (next === style) return;
    setStyle(next);
    setMainWeaponCategory('all');
    setSubWeaponCategory('all');
    setMainWeaponEnhancedArtMode('any');
    setMainWeaponEnhancedArts([]);
    setPinnedSlots({});
    setSelectedPlanIdx(0);
    setExpandedSlot(null);
    setPinSlotFilter('all');
    setSelectedTemplateId(null);
    setShowSaveTemplate(false);
  };

  const codexSets = codex?.sets ?? [];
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

  const hasAnyMinusOne = useMemo(
    () => styleScopedItems.some((it) => itemHasMinusOne(it)),
    [styleScopedItems],
  );

  const setOptions = useMemo<SelectOption<string>[]>(() => {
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
        const countLabel = info.owned > 0 ? `${info.owned} 件` : info.isGrace ? '恩宠' : '套装';
        return {
          value: name,
          label: name,
          hint: restricted ? `${countLabel} · 不可洗` : countLabel,
          keywords: [info.isGrace ? '恩宠' : '套装', ...(restricted ? ['不可洗', '修罗'] : [])],
        };
      });
  }, [codexSets, styleScopedItems]);

  const weaponOptions = useMemo<SelectOption<string>[]>(() => {
    const counts = new Map<string, number>();
    for (const it of styleScopedItems) {
      if (!itemFitsEquipSlot(it, 'main_weapon')) continue;
      if (it.category) counts.set(it.category, (counts.get(it.category) ?? 0) + 1);
    }
    const list = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([cat, count]) => ({
        value: cat,
        label: style === 'ninja' ? (NINJA_WEAPON_LABELS[cat] ?? cat) : cat,
        hint: `${count} 把`,
      }));
    return [{ value: 'all', label: '不限' }, ...list];
  }, [styleScopedItems, style]);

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

  const activeTargets = useMemo(
    () => targets.filter((t) => t.setName.trim().length > 0),
    [targets],
  );

  const currentConfig: SolverTemplateConfig = useMemo(
    () => ({
      style,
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
      mainWeaponEnhancedArtMode,
      mainWeaponEnhancedArts,
      subWeaponAsPendant,
      rangedAsPendant,
      preferredStars,
    }),
    [
      style,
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
      mainWeaponEnhancedArtMode,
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
    if (!saveTplName.trim()) return;
    const { templates: next, saved } = upsertSolverTemplate(templates, {
      id: saveTargetId || undefined,
      name: saveTplName,
      config: currentConfig,
    });
    setTemplates(next);
    saveSolverTemplates(next);
    setSelectedTemplateId(saved.id);
    setShowSaveTemplate(false);
    if (templateDetailsRef.current) templateDetailsRef.current.open = true;
  };

  const handleSelectTemplate = (tpl?: SolverTemplate) => {
    if (!tpl || tpl.id === selectedTemplateId) {
      setSelectedTemplateId(null);
      applyConfig({ ...DEFAULT_SOLVER_CONFIG, style });
      return;
    }
    setSelectedTemplateId(tpl.id);
    applyConfig(tpl.config);
    setPickingPins(false);
  };

  const handleDeleteTemplate = (id: string) => {
    const next = deleteSolverTemplate(templates, id);
    setTemplates(next);
    saveSolverTemplates(next);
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

  const moreConstraintsSummary = useMemo(() => {
    const parts: string[] = [];
    if (subWeaponAsPendant && rangedAsPendant) parts.push('副+远程挂件');
    else if (subWeaponAsPendant) parts.push('副武器挂件');
    else if (rangedAsPendant) parts.push('远程挂件');
    else parts.push('全武器计词条');
    if (location === 'backpack') parts.push('仅背包');
    if (lockedOnly) parts.push('仅已锁定');
    if (statMode === 'fit_current') parts.push('当前加点达标');
    if (mainWeaponCategory !== 'all') {
      parts.push(`主:${style === 'ninja' ? (NINJA_WEAPON_LABELS[mainWeaponCategory] ?? mainWeaponCategory) : mainWeaponCategory}`);
    }
    if (mainWeaponEnhancedArtMode === 'has') parts.push('有强化武技');
    else if (mainWeaponEnhancedArtMode === 'none') parts.push('无强化武技');
    if (mainWeaponEnhancedArts.length > 0) parts.push(`强化:${mainWeaponEnhancedArts.join('/')}`);
    if (subWeaponCategory !== 'all') {
      parts.push(`副:${style === 'ninja' ? (NINJA_WEAPON_LABELS[subWeaponCategory] ?? subWeaponCategory) : subWeaponCategory}`);
    }
    return parts.join(' · ');
  }, [subWeaponAsPendant, rangedAsPendant, location, lockedOnly, statMode, mainWeaponCategory, mainWeaponEnhancedArtMode, mainWeaponEnhancedArts, subWeaponCategory, style]);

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
    () => setOptions.find((o) => o.hint && Number.parseInt(o.hint, 10) >= 4),
    [setOptions],
  );

  // Pin picker candidates
  const pinCandidates = useMemo(() => {
    if (!pickingPins) return [];
    const words = pinQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = styleScopedItems.filter((it) => {
      if (location === 'backpack' && it.kind !== 'scroll' && it.location !== 'backpack') return false;
      const keys = itemSlotKeys(it);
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
  }, [pickingPins, styleScopedItems, location, pinSlotFilter, pinQuery, pinnedSlots]);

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

      const validKeys = itemSlotKeys(item);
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

  // Solve BOTH priority lenses (ethereal-first & stars-first) in parallel
  const dualResults = useMemo(() => {
    if (!open || activeTargets.length === 0) return null;
    const baseReq = {
      style,
      targets: activeTargets,
      allowGraceTemper,
      subWeaponAsPendant,
      rangedAsPendant,
      agility,
      toughness,
      allowToughnessTemper,
      minRarity,
      location,
      lockedOnly,
      statMode,
      mainWeaponCategory,
      subWeaponCategory,
      mainWeaponEnhancedArtMode,
      mainWeaponEnhancedArts,
      pinnedSlots,
      preferredStars,
      attributes: activeDraft.attributes,
      maxResults: 4,
    };
    const ethereal = solveBuild(items, { ...baseReq, priorityMode: 'ethereal' }, codexSets, getItemStyle);
    // Feasibility is identical across priority modes: skip second solve when infeasible or when both modes are equivalent
    const equivalent = minRarity === 5 || preferredStars.length === 0;
    const stars =
      ethereal.solutions.length === 0 || equivalent
        ? ethereal
        : solveBuild(items, { ...baseReq, priorityMode: 'stars' }, codexSets, getItemStyle);
    return {
      ethereal,
      stars,
      totalMs: ethereal.elapsedMs + (stars === ethereal ? 0 : stars.elapsedMs),
      sameTop:
        ethereal.solutions.length > 0 &&
        stars.solutions.length > 0 &&
        ethereal.solutions[0].id === stars.solutions[0].id,
    };
  }, [
    open,
    items,
    style,
    activeTargets,
    allowGraceTemper,
    subWeaponAsPendant,
    rangedAsPendant,
    agility,
    toughness,
    allowToughnessTemper,
    minRarity,
    location,
    lockedOnly,
    statMode,
    mainWeaponCategory,
    subWeaponCategory,
    mainWeaponEnhancedArtMode,
    mainWeaponEnhancedArts,
    pinnedSlots,
    preferredStars,
    activeDraft.attributes,
    codexSets,
    getItemStyle,
  ]);

  const activeResult = dualResults ? dualResults[priorityTab] : null;
  const solutions = activeResult?.solutions ?? [];
  const safePlanIdx = selectedPlanIdx < solutions.length ? selectedPlanIdx : 0;
  const activeSolution = solutions[safePlanIdx] ?? null;

  useEffect(() => {
    setSelectedPlanIdx(0);
    setExpandedSlot(null);
  }, [dualResults, priorityTab]);

  const updateTarget = (id: number, patch: Partial<TargetRow>) => {
    markEdited();
    setTargets((prev) =>
      prev.map((row) => {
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

  const removeTarget = (id: number) => {
    markEdited();
    setTargets((prev) => {
      if (prev.length <= 1) return [makeTargetRow()];
      return prev.filter((row) => row.id !== id);
    });
  };

  const applyDraftPreset = () => {
    if (draftPresets.length === 0) return;
    markEdited();
    setTargets(draftPresets.map((p) => makeTargetRow(p.setName, p.targetPieces, p.requireEthereal)));
    setPickingPins(false);
  };

  const resetAll = () => {
    setSelectedTemplateId(null);
    setShowSaveTemplate(false);
    applyConfig({ ...DEFAULT_SOLVER_CONFIG, style });
    setPinnedSlots({});
    setApplyAttrs(false);
    setPickingPins(false);
  };

  const handleDiagnosisAction = (action: DiagnosisAction) => {
    markEdited();
    switch (action.kind) {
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
        setMinRarity((cur) => (cur >= 5 ? 4 : 0));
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
      case 'clear_pins':
        setPinnedSlots({});
        break;
      case 'relax_weapons':
        setMainWeaponCategory('all');
        setSubWeaponCategory('all');
        setMainWeaponEnhancedArtMode('any');
        setMainWeaponEnhancedArts([]);
        break;
    }
  };

  const canAutoFillAttrs =
    activeSolution != null &&
    activeSolution.extraAttrPoints > 0 &&
    (maxCharLevel == null || activeSolution.minLevelNeeded <= maxCharLevel);

  const selectedSetNames = new Set(targets.map((t) => t.setName).filter(Boolean));
  const styleLabel = style === 'samurai' ? '武士' : '忍者';
  const etherealTop = dualResults?.ethereal.solutions[0];
  const starsTop = dualResults?.stars.solutions[0];

  return (
    <>
      <Dialog ref={dialogRef} onDismiss={onClose} className="panel build-solver" aria-labelledby="bs-title">
        <div className="bs-head">
          <div className="bs-head-left">
            <h2 id="bs-title">
              <Sparkles size={16} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--accent)' }} />
              {solverMode === 'stat_cap' ? '极限属性配装' : '智能配装求解'}
            </h2>
            <small>
              {solverMode === 'stat_cap'
                ? '支持 1～3 项属性自由组合或设保底；对照全游理论天花板与当前库存极限。'
                : '从库存自动计算「神宝优先」与「星号优先」两套视角配装；应用后仅更新当前草稿，不修改存档。'}
            </small>
          </div>
          <div className="bs-head-right">
            <div className="segmented" role="tablist" aria-label="求解模式">
              <button
                type="button"
                role="tab"
                aria-selected={solverMode === 'set'}
                aria-pressed={solverMode === 'set'}
                onClick={() => setSolverMode('set')}
              >
                按套装配装
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={solverMode === 'stat_cap'}
                aria-pressed={solverMode === 'stat_cap'}
                onClick={() => setSolverMode('stat_cap')}
              >
                极限属性配装
              </button>
            </div>
            <button type="button" className="quiet sm" aria-label="关闭智能配装" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        {solverMode === 'stat_cap' ? (
          <StatCapPanel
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
        ) : (
        <div className="bs-body">
          {/* Left Rail: Slimmed Core Controls + Templates + Collapsible Advanced */}
          <div className="bs-config">
            {/* Style + Save Template + Reset */}
            <div className="bs-section">
              <div className="bs-section-head">
                <div className="segmented" role="group" aria-label="配装风格">
                  <button
                    type="button"
                    aria-pressed={style === 'samurai'}
                    onClick={() => handleStyleChange('samurai')}
                  >
                    武士
                  </button>
                  <button
                    type="button"
                    aria-pressed={style === 'ninja'}
                    onClick={() => handleStyleChange('ninja')}
                  >
                    忍者
                  </button>
                </div>
                <div className="bs-inline-actions">
                  <button
                    type="button"
                    className="sm"
                    disabled={activeTargets.length === 0}
                    title="将当前目标套装、星号优先级与约束存为跨存档复用模板"
                    onClick={openSaveTemplate}
                  >
                    存为模板
                  </button>
                  <button type="button" className="quiet sm" title="恢复默认条件" onClick={resetAll}>
                    <RotateCcw size={12} />
                  </button>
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
                <label className="field">
                  <span>模板名称（{styleLabel}）</span>
                  <input
                    type="text"
                    autoFocus
                    placeholder="如：稻7百万石5东国2"
                    value={saveTplName}
                    onChange={(e) => setSaveTplName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveTemplate();
                      if (e.key === 'Escape') setShowSaveTemplate(false);
                    }}
                  />
                </label>
                <small>{describeSolverConfig(currentConfig)}（不含具体必带装备）</small>
                <div className="bs-save-tpl-actions">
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
                      <label className="template-option">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleSelectTemplate(tpl)}
                        />
                        <span>{tpl.name}</span>
                      </label>
                      <button
                        type="button"
                        className="quiet danger-quiet sm"
                        onClick={() => handleDeleteTemplate(tpl.id)}
                        aria-label={`删除配装模板 ${tpl.name}`}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </details>
            )}

            {/* Target Sets */}
            <div className="bs-section">
              <div className="bs-section-head">
                <span className="bs-section-title">目标恩宠 / 套装（{activeTargets.length}/{MAX_TARGETS}）</span>
                <div className="bs-inline-actions">
                  {activeTargets.length > 0 && (
                    <span className="bs-slot-budget" data-over={slotBudget.over ? 'true' : undefined}>
                      {slotBudget.need}/11槽
                    </span>
                  )}
                  {draftPresets.length > 0 && (
                    <button
                      type="button"
                      className="quiet sm"
                      title="将当前草稿已激活的套装与件数填入目标"
                      onClick={applyDraftPreset}
                    >
                      按草稿填入
                    </button>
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
                      <Select
                        label={`目标套装 ${idx + 1}`}
                        value={row.setName || undefined}
                        options={rowSetOptions}
                        searchable
                        placeholder="选择恩宠或套装…"
                        searchPlaceholder="搜索恩宠或套装名…"
                        onChange={(val) => updateTarget(row.id, { setName: val })}
                      />
                      <Select
                        label={`目标件数 ${idx + 1}`}
                        value={row.targetPieces}
                        options={tierOpts}
                        disabled={!row.setName}
                        onChange={(val) => updateTarget(row.id, { targetPieces: val })}
                      />
                      <button
                        type="button"
                        className="quiet danger-quiet sm bs-target-remove"
                        aria-label={targets.length > 1 ? '移除该目标' : '清空该目标'}
                        title={targets.length > 1 ? '移除该目标' : '清空'}
                        disabled={targets.length === 1 && !row.setName}
                        onClick={() => removeTarget(row.id)}
                      >
                        <X size={13} />
                      </button>
                    </div>

                    {canRequireEthereal && (
                      <label className="bs-check bs-ethereal-check">
                        <input
                          type="checkbox"
                          checked={row.requireEthereal}
                          onChange={(e) => updateTarget(row.id, { requireEthereal: e.target.checked })}
                        />
                        <span>要求全神宝（激活「{extra?.name}」）</span>
                      </label>
                    )}
                  </div>
                );
              })}

              <div className="bs-target-foot">
                {targets.length < MAX_TARGETS ? (
                  <button
                    type="button"
                    className="quiet sm"
                    onClick={() => setTargets((prev) => [...prev, makeTargetRow()])}
                  >
                    <Plus size={13} /> 添加目标
                  </button>
                ) : (
                  <span />
                )}
                <label
                  className="bs-check"
                  title="武器/防具上的 32 种常规恩宠可按星号与品质择优改洗；饰品、绘卷、固定套装及修罗 21+ 恩宠始终仅用原件"
                >
                  <input
                    type="checkbox"
                    checked={allowGraceTemper}
                    onChange={(e) => {
                      markEdited();
                      setAllowGraceTemper(e.target.checked);
                    }}
                  />
                  <span>允许洗恩宠</span>
                </label>
              </div>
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
              </div>
              {toughness !== 'any' && (
                <label className="bs-check-row" style={{ marginTop: 8 }}>
                  <input
                    type="checkbox"
                    checked={allowToughnessTemper}
                    onChange={(e) => {
                      markEdited();
                      setAllowToughnessTemper(e.target.checked);
                    }}
                  />
                  <span>计入防具洗坚忍度（头/胸/手/足 +8，腿甲 +11）</span>
                </label>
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
                    <button
                      type="button"
                      className="quiet sm"
                      title="把当前草稿已选的装备与绘卷全部设为必带"
                      onClick={() => setPinnedSlots({ ...draftStyleSlots })}
                    >
                      导入草稿
                    </button>
                  )}
                  {pinnedEntries.length > 0 && (
                    <button
                      type="button"
                      className="quiet danger-quiet sm"
                      onClick={() => setPinnedSlots({})}
                    >
                      清空
                    </button>
                  )}
                  <button
                    type="button"
                    className={pickingPins ? 'primary sm' : 'sm'}
                    onClick={() => setPickingPins((v) => !v)}
                  >
                    {pickingPins ? '完成选择' : '+ 选必带'}
                  </button>
                </div>
              </div>

              {pinnedEntries.length > 0 && (
                <div className="bs-pin-list">
                  {pinnedEntries.map(({ key, label, item }) => (
                    <div key={key} className="bs-pin-row">
                      <span className="bs-pin-row-slot">{label}</span>
                      <span
                        className={`bs-pin-row-name r-text-${Math.min(5, item.rarity)}`}
                        title={`${item.name} Lv.${item.level}${item.plus_value > 0 ? ` (+${item.plus_value})` : ''}${allowGraceTemper && isTemperableGracePiece(item) ? ' · 可按需洗恩宠' : ''}`}
                      >
                        {item.name}
                      </span>
                      <button
                        type="button"
                        className="quiet danger-quiet sm"
                        aria-label={`取消固定 ${label}`}
                        title="取消固定"
                        onClick={() => unpinSlot(key)}
                      >
                        <X size={12} />
                      </button>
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
                onSelectedChange={(next) => {
                  markEdited();
                  setPreferredStars(next);
                }}
                options={starOptions}
                placeholder="可选：优先保留带这些星号的装备…"
                emptyLabel="当前库存无匹配星号词条"
              />
              <StarPriorityList
                items={preferredStars}
                onChange={(next) => {
                  markEdited();
                  setPreferredStars(next);
                }}
                ariaLabel="星号词条优先级顺序"
              />
            </div>

            {/* Collapsible Secondary Constraints */}
            <details className="quiet-details bs-more-constraints">
              <summary>
                <span>更多约束</span>
                <span className="bs-more-summary" title={moreConstraintsSummary}>
                  {moreConstraintsSummary}
                </span>
                <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
              </summary>
              <div className="bs-more-body">
                <label className="bs-check" title="副武器不切换上场时词条不生效，勾选后副武器仅用于凑恩宠/套装，不参与星号词条打分">
                  <input
                    type="checkbox"
                    checked={subWeaponAsPendant}
                    onChange={(e) => {
                      markEdited();
                      setSubWeaponAsPendant(e.target.checked);
                    }}
                  />
                  <span>副武器仅作挂件（不计词条偏好）</span>
                </label>
                <label className="bs-check" title="勾选后远程武器仅用于凑恩宠/套装，不参与星号词条打分">
                  <input
                    type="checkbox"
                    checked={rangedAsPendant}
                    onChange={(e) => {
                      markEdited();
                      setRangedAsPendant(e.target.checked);
                    }}
                  />
                  <span>远程武器仅作挂件（不计词条偏好）</span>
                </label>
                <label className="bs-check">
                  <input
                    type="checkbox"
                    checked={lockedOnly}
                    onChange={(e) => {
                      markEdited();
                      setLockedOnly(e.target.checked);
                    }}
                  />
                  <span>仅用已锁定装备</span>
                </label>

                <div className="bs-constraints-grid">
                  <Select
                    label="物品范围"
                    value={location}
                    options={LOCATION_OPTIONS}
                    onChange={(v) => {
                      markEdited();
                      setLocation(v);
                    }}
                  />
                  <Select
                    label="属性门槛"
                    value={statMode}
                    options={STAT_MODE_OPTIONS}
                    onChange={(v) => {
                      markEdited();
                      setStatMode(v);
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
                      setMainWeaponEnhancedArts((prev) => pruneEnhancedArts(prev, nextOpts));
                    }}
                  />
                  <Select
                    label="副武器类型"
                    value={subWeaponCategory}
                    options={weaponOptions}
                    onChange={(v) => {
                      markEdited();
                      setSubWeaponCategory(v);
                    }}
                  />
                </div>
                <div style={{ display: 'grid', gap: '0.45rem', marginTop: '0.45rem' }}>
                  <EnhancedArtSelect
                    label="主武器强化武技"
                    value={mainWeaponEnhancedArtMode}
                    onChange={(v) => {
                      markEdited();
                      setMainWeaponEnhancedArtMode(v);
                      if (v === 'none') setMainWeaponEnhancedArts([]);
                    }}
                  />
                  {mainWeaponEnhancedArtMode !== 'none' && (
                    <MultiSelectCombobox
                      label="指定主武器强化武技"
                      options={mainWeaponEnhancedArtOptions}
                      selected={mainWeaponEnhancedArts}
                      placeholder="搜索神宝强化武技（可多选）…"
                      emptyLabel="当前武器无匹配强化武技"
                      onSelectedChange={(v) => {
                        markEdited();
                        setMainWeaponEnhancedArts(v);
                      }}
                    />
                  )}
                </div>
              </div>
            </details>
          </div>

          {/* Right Pane: Pin Picker OR Dual-Priority Solutions / Diagnostics */}
          <div className="bs-results">
            {pickingPins ? (
              <>
                <div className="bs-section-head">
                  <span className="bs-section-title">
                    选择必带装备（{styleLabel} · 已固定 {pinnedEntries.length} 件）
                  </span>
                  <button type="button" className="primary sm" onClick={() => setPickingPins(false)}>
                    <ArrowLeft size={13} /> 完成并返回求解
                  </button>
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
                  <div style={{ position: 'relative', flex: 1, minWidth: '12rem', display: 'flex' }}>
                    <Search
                      size={14}
                      style={{
                        position: 'absolute',
                        left: 10,
                        top: '50%',
                        transform: 'translateY(-50%)',
                        color: 'var(--muted)',
                        pointerEvents: 'none',
                      }}
                    />
                    <input
                      style={{ paddingLeft: 30, width: '100%' }}
                      value={pinQuery}
                      placeholder="搜索装备名称、武器类型、恩宠、套装或星号词条…"
                      onChange={(e) => setPinQuery(e.target.value)}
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
                                <span className="tag" data-tone="muted">
                                  {it.kind === 'scroll' ? '绘卷' : it.category}
                                </span>
                                <span className={`bs-slot-name r-text-${Math.min(5, it.rarity)}`} title={it.name}>
                                  {it.name}
                                </span>
                                <span className="bs-slot-lv">
                                  Lv.{it.level}
                                  {it.plus_value > 0 ? ` (+${it.plus_value})` : ''}
                                </span>
                                {it.location === 'storehouse' && (
                                  <span className="tag" data-tone="muted">
                                    仓库
                                  </span>
                                )}
                                {pinnedAt && (
                                  <span className="tag" data-tone="accent">
                                    必带 · {SLOT_LABEL.get(pinnedAt)}
                                  </span>
                                )}
                              </div>
                              <ItemSummary item={it} visible variant="warehouse" />
                            </div>
                            <button
                              type="button"
                              className={isPinnedHere ? 'quiet danger-quiet sm' : 'sm'}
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
                            </button>
                          </div>
                        );
                      })}
                      {pinCandidates.length > pinVisibleCount && (
                        <button
                          type="button"
                          className="quiet sm"
                          style={{ alignSelf: 'center', marginTop: 4 }}
                          onClick={() => setPinVisibleCount((c) => c + PIN_PAGE_LIMIT)}
                        >
                          显示更多（还有 {pinCandidates.length - pinVisibleCount} 件）
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </>
            ) : !dualResults ? (
              <div className="bs-empty-state">
                <Sparkles size={28} style={{ color: 'var(--accent)', opacity: 0.85 }} />
                <h3>选择目标恩宠或套装即可自动求解</h3>
                <p>
                  添加 1～4 个目标套装后，右侧会同时给出「神宝优先」和「星号优先」两套视角配装；副武器与远程武器默认仅作凑套挂件，不抢占偏好星号分。
                </p>
                <div className="bs-quick-presets">
                  {draftPresets.length > 0 && (
                    <button type="button" className="primary sm" onClick={applyDraftPreset}>
                      按当前草稿套装求解（{draftPresets.map((p) => `${shortGrace(p.setName)}${p.targetPieces}`).join(' + ')}）
                    </button>
                  )}
                  {topOwnedGrace && (
                    <button
                      type="button"
                      className="sm"
                      onClick={() => {
                        markEdited();
                        const def = defByName.get(topOwnedGrace.value);
                        setTargets([makeTargetRow(topOwnedGrace.value, defaultPiecesForSet(def), false)]);
                      }}
                    >
                      试试库存最多的「{topOwnedGrace.label}」
                    </button>
                  )}
                </div>
              </div>
            ) : solutions.length > 0 && activeSolution && activeResult ? (
              <>
                {/* Dual-Priority View Switcher */}
                <div className="bs-priority-head">
                  <div className="segmented bs-priority-tabs" role="tablist" aria-label="排序优先级视角">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={priorityTab === 'ethereal'}
                      onClick={() => setPriorityTab('ethereal')}
                    >
                      <span>神宝优先</span>
                      {etherealTop && (
                        <span className="bs-priority-badge">
                          神宝{etherealTop.etherealCount}
                          {preferredStars.length > 0 ? ` · ★${etherealTop.preferredStarTotal}` : ''}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={priorityTab === 'stars'}
                      onClick={() => setPriorityTab('stars')}
                    >
                      <span>星号优先</span>
                      {starsTop && (
                        <span className="bs-priority-badge">
                          神宝{starsTop.etherealCount}
                          {preferredStars.length > 0 ? ` · ★${starsTop.preferredStarTotal}` : ''}
                        </span>
                      )}
                    </button>
                  </div>
                  <small style={{ margin: 0 }}>
                    {dualResults.sameTop ? '两视角最优一致 · ' : ''}
                    耗时 {dualResults.totalMs}ms · 候选 {activeResult.candidateTotal} 件
                    {activeResult.truncated ? ' · 达搜索上限' : ''}
                  </small>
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
                        onClick={() => {
                          setSelectedPlanIdx(idx);
                          setExpandedSlot(null);
                        }}
                      >
                        <strong>{idx === 0 ? '方案 1 · 最优' : `方案 ${idx + 1}`}</strong>
                        <span>
                          {sol.agility ? `${sol.agility}敏` : '—'}
                          {sol.weightRatio != null ? ` ${sol.weightRatio.toFixed(1)}%` : ''}
                          {' · '}
                          {sol.toughnessTemperNeededSlots.length > 0
                            ? `坚忍${sol.toughness}→${sol.toughnessPotential}(${sol.toughnessPotentialGrade}韧)`
                            : `坚忍${sol.toughness}(${sol.toughnessGrade}韧)`}
                          {' · '}神宝{sol.etherealCount}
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
                          {set.displayName}
                        </span>
                        <strong>{set.effectivePieces}件</strong>
                      </span>
                    ))}
                    {activeSolution.hasMinusOne && (
                      <span className="tag" data-tone="accent">
                        八尺 -1 生效
                      </span>
                    )}
                    {activeSolution.temperCount > 0 ? (
                      <span className="tag" data-tone="warn">
                        需洗恩宠 {activeSolution.temperCount} 件
                      </span>
                    ) : (
                      <span className="tag" data-tone="ok">
                        全部现成免洗
                      </span>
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
                          ? `当前 ${activeSolution.toughness}，防具全洗坚忍度可达 ${activeSolution.toughnessPotential}${activeSolution.toughnessPotential >= 320 && !activeSolution.canReachToughnessAA ? '（需刚≥150 且刚之深奥解锁 AA 韧）' : ''}`
                          : undefined
                      }
                    >
                      坚忍度：{activeSolution.toughness}（{activeSolution.toughnessGrade} 韧）
                      {activeSolution.toughnessTemperNeededSlots.length > 0
                        ? ` → 洗词条可达 ${activeSolution.toughnessPotential}（需洗：${activeSolution.toughnessTemperNeededSlots.join('、')}）`
                        : activeSolution.toughnessTemperBonus > 0
                          ? ` · 洗词条上限 ${activeSolution.toughnessPotential}`
                          : ''}
                      {activeSolution.toughnessPotential >= 320 && !activeSolution.canReachToughnessAA && toughness === 'AA'
                        ? '（需刚≥150 且刚之深奥）'
                        : ''}
                    </span>
                    {activeSolution.extraAttrPoints === 0 ? (
                      <span className="bs-metric-ok">
                        <CheckCircle2 size={12} style={{ verticalAlign: -2, marginRight: 3 }} />
                        当前加点已达标
                      </span>
                    ) : (
                      <span className="bs-metric-warn">
                        <AlertTriangle size={12} style={{ verticalAlign: -2, marginRight: 3 }} />
                        需补属性：
                        {activeSolution.unmetReqs.map((u) => `${u.name}+${u.missing}`).join('、')}
                        （共 +{activeSolution.extraAttrPoints} 点）
                      </span>
                    )}
                    <span>神宝 {activeSolution.etherealCount} · 星号 {activeSolution.starCount}</span>
                  </div>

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
                  <div className="bs-slot-grid">
                    {SOLVER_SLOTS.map(({ key, label }) => {
                      const it = activeSolution.slots[key];
                      const temperPlan = activeSolution.temperPlans[key];
                      const isPinned = Boolean(pinnedSlots[key]);
                      const isPendant =
                        (key === 'sub_weapon' && subWeaponAsPendant) ||
                        (key === 'ranged' && rangedAsPendant);
                      const isExpanded = expandedSlot === key;
                      const unmet = it
                        ? activeSolution.unmetReqs.filter((u) => {
                            const idx = ['body', 'heart', 'stamina', 'strength', 'skill', 'intellect', 'magic'].indexOf(
                              u.key as AttributeKey,
                            );
                            return (it.stat_reqs?.[idx] ?? 0) > activeDraft.attributes[u.key];
                          })
                        : [];

                      if (!it) {
                        return (
                          <div key={key} className="bs-slot-card" data-empty="true">
                            <div className="bs-slot-card-head">
                              <span className="bs-slot-label">{label}</span>
                              <span className="tag" data-tone="muted">空槽</span>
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
                                <span className="tag" data-tone="muted" title="仅用于凑套装/恩宠，不计入偏好星号打分">
                                  挂件
                                </span>
                              )}
                              {itemHasMinusOne(it) && (
                                <span className="tag" data-tone="accent">
                                  -1
                                </span>
                              )}
                              {unmet.length > 0 && (
                                <span className="tag" data-tone="warn">
                                  需补点
                                </span>
                              )}
                              {it.location === 'storehouse' && (
                                <span className="tag" data-tone="muted">
                                  仓库
                                </span>
                              )}
                              <button
                                type="button"
                                className={`quiet sm bs-slot-action-btn ${isPinned ? 'danger-quiet' : ''}`}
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
                              </button>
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

                          {temperPlan && (
                            <div className="bs-temper-banner" onClick={(e) => e.stopPropagation()}>
                              <span>
                                需洗恩宠：{shortGrace(temperPlan.from)} → {shortGrace(temperPlan.to)}
                              </span>
                              <button
                                type="button"
                                className="sm bs-slot-action-btn"
                                disabled={!canPlanEquipment}
                                title={canPlanEquipment ? `打开锻造铺规划洗「${temperPlan.to}」的最短路线` : '请先在桌面端加载支持的存档'}
                                onClick={() => setTemperPreview({ item: it, targetGrace: temperPlan.to })}
                              >
                                <Wrench size={11} /> 看洗法
                              </button>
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
                    未找到满足全部条件的配装
                  </span>
                  <small style={{ margin: 0 }}>
                    耗时 {dualResults.totalMs}ms · 扫描候选 {dualResults.ethereal.candidateTotal} 件
                  </small>
                </div>

                <div className="bs-scroll-area">
                  <div className="bs-diag-list">
                    {dualResults.ethereal.diagnosis.map((diag, idx) => (
                      <div key={idx} className="bs-diag-card" data-tone={diag.tone}>
                        <div className="bs-diag-head">
                          <span className="bs-diag-title">
                            <AlertTriangle size={14} />
                            {diag.title}
                          </span>
                          {diag.action && (
                            <button
                              type="button"
                              className="sm"
                              onClick={() => handleDiagnosisAction(diag.action!)}
                            >
                              {diag.action.label}
                            </button>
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
                    ? `当前选中「${statCapSelection.label}」，应用后将更新当前草稿的「${styleLabel}」装备、绘卷、阳之座 2 枚魂核${statCapSelection.recommendedGuardianSpiritId ? '及推荐守护灵' : ''}。`
                    : '当前正在查看「全游理论天花板」参考；切回「当前库存极限」或「即穿」可一键应用到草稿。'}
                </small>
              </div>
              <div className="bs-foot-right">
                <button type="button" onClick={onClose}>
                  关闭
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!statCapSelection.build || !onApplyStatCap}
                  onClick={() => {
                    if (!statCapSelection.build || !onApplyStatCap) return;
                    onApplyStatCap(
                      statCapSelection.style,
                      statCapSelection.build,
                      statCapSelection.recommendedGuardianSpiritId,
                    );
                    onClose();
                  }}
                >
                  应用到当前草稿（{styleLabel} + 阳之座）
                </button>
              </div>
            </>
          ) : (
            <>
              <div>
                {canAutoFillAttrs && activeSolution ? (
                  <label className="bs-check">
                    <input
                      type="checkbox"
                      checked={applyAttrs}
                      onChange={(e) => setApplyAttrs(e.target.checked)}
                    />
                    <span>
                      应用时同步补齐所需属性（+{activeSolution.extraAttrPoints} 点 → Lv.{activeSolution.minLevelNeeded}）
                    </span>
                  </label>
                ) : (
                  <small>
                    {activeSolution
                      ? activeSolution.temperCount > 0
                        ? `含 ${activeSolution.temperCount} 件待洗恩宠胚子，可先点「看洗法」核对路线；应用后仅更新当前草稿「${styleLabel}」槽位。`
                        : `点击卡片可展开完整词条；应用后仅替换当前草稿的「${styleLabel}」装备与绘卷。`
                      : '提示：仅已解锁的绘卷会参与恩宠件数统计。'}
                  </small>
                )}
              </div>
              <div className="bs-foot-right">
                <button type="button" onClick={onClose}>
                  关闭
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={!activeSolution || pickingPins}
                  onClick={() => {
                    if (!activeSolution) return;
                    onApply(style, activeSolution, canAutoFillAttrs && applyAttrs);
                    onClose();
                  }}
                >
                  应用到当前草稿（{styleLabel}）
                </button>
              </div>
            </>
          )}
        </footer>
      </Dialog>

      {temperPreview && canPlanEquipment && (
        <EquipmentPlannerDialog
          item={temperPreview.item}
          initialTargetGraceName={temperPreview.targetGrace}
          onClose={() => setTemperPreview(null)}
        />
      )}
    </>
  );
}
