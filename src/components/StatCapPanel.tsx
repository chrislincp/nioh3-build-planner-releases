import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Pin,
  PinOff,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Trash2,
  TrendingUp,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import { listStatCapTargets, solveStatCapBuild } from '../api';
import { MultiSelectCombobox, Select, type SelectOption } from './Select';
import { EquipmentPlannerDialog } from './EquipmentPlannerDialog';
import { ItemSummary } from './ItemSummary';
import { ScrollPlannerDialog } from './ScrollPlannerDialog';
import { SoulCorePlannerDialog } from './SoulCorePlannerDialog';
import {
  buildEnhancedArtOptions,
  EnhancedArtSelect,
  pruneEnhancedArts,
  WeaponTraitRow,
  type EnhancedArtMode,
} from './WeaponMark';
import { scrollStableKey, type BuildDraft } from '../storage/builds';
import {
  itemHasMinusOne,
  type AgilityTarget,
  type SolverLocation,
  type SolverStyle,
  type StatConstraintMode,
  type ToughnessTarget,
} from '../storage/buildSolver';
import type {
  CodexPayload,
  InventoryItem,
  StatCapBuildResult,
  StatCapCombatBuff,
  StatCapResponse,
  StatCapSlotContribution,
  StatCapTargetOption,
  StatCapTargetSpec,
} from '../types';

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

const SAMURAI_WEAPONS = ['刀', '双刀', '枪', '斧', '大太刀', '薙刀镰', '手甲', '盾矛（武士）'];
const NINJA_WEAPONS = ['刀', '双刀', '锁镰', '旋棍', '手甲', '机关棍', '盾矛（忍者）'];
const NINJA_LABELS: Record<string, string> = { 刀: '忍刀', 双刀: '忍双刀', 手甲: '手甲钩' };

const MAX_MULTI_TARGETS = 3;
const STAT_CAP_TEMPLATES_KEY = 'nioh3_stat_cap_templates_v1';

interface SelectedTargetChip {
  name: string;
  thresholdInput: string;
}

interface StatCapTemplateConfig {
  targets: SelectedTargetChip[];
  agility: AgilityTarget;
  toughness: ToughnessTarget;
  allowToughnessTemper: boolean;
  minRarity: number;
  location: SolverLocation;
  lockedOnly: boolean;
  statMode: StatConstraintMode;
  mainWeaponCategory: string;
  mainWeaponEnhancedArtMode: EnhancedArtMode;
  mainWeaponEnhancedArts: string[];
}

interface StatCapTemplate {
  id: string;
  name: string;
  builtin?: boolean;
  config: StatCapTemplateConfig;
}

const DEFAULT_STAT_CAP_CONFIG: StatCapTemplateConfig = {
  targets: [{ name: '武技精力消耗降低', thresholdInput: '' }],
  agility: 'any',
  toughness: 'any',
  allowToughnessTemper: true,
  minRarity: 0,
  location: 'all',
  lockedOnly: false,
  statMode: 'any',
  mainWeaponCategory: 'all',
  mainWeaponEnhancedArtMode: 'any',
  mainWeaponEnhancedArts: [],
};

const BUILTIN_TEMPLATES: readonly StatCapTemplate[] = [
  {
    id: 'builtin:farm-luck-drop',
    name: '刷装备 · 幸运 + 装备品掉落率',
    builtin: true,
    config: {
      ...DEFAULT_STAT_CAP_CONFIG,
      targets: [
        { name: '幸运', thresholdInput: '' },
        { name: '装备品掉落率', thresholdInput: '' },
      ],
    },
  },
];

function loadCustomStatCapTemplates(): StatCapTemplate[] {
  try {
    const raw = localStorage.getItem(STAT_CAP_TEMPLATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t): t is StatCapTemplate => t && typeof t.id === 'string' && typeof t.name === 'string' && t.config && Array.isArray(t.config.targets))
      .map((t) => ({
        id: t.id,
        name: t.name,
        config: {
          ...DEFAULT_STAT_CAP_CONFIG,
          ...t.config,
          targets: t.config.targets
            .filter((x: unknown): x is SelectedTargetChip => Boolean(x && typeof (x as SelectedTargetChip).name === 'string'))
            .slice(0, MAX_MULTI_TARGETS)
            .map((x: SelectedTargetChip) => ({
              name: x.name,
              thresholdInput: typeof x.thresholdInput === 'string' ? x.thresholdInput : '',
            })),
        },
      }));
  } catch {
    return [];
  }
}

function saveCustomStatCapTemplates(list: StatCapTemplate[]): void {
  try {
    localStorage.setItem(STAT_CAP_TEMPLATES_KEY, JSON.stringify(list));
  } catch {
    /* ignore storage quota failure */
  }
}

function describeStatCapConfig(cfg: StatCapTemplateConfig): string {
  const parts = [
    cfg.targets
      .map((t) => (t.thresholdInput.trim() ? `${t.name}≥${t.thresholdInput.trim()}` : t.name))
      .join(' + '),
  ];
  if (cfg.agility !== 'any') parts.push(`${cfg.agility} 敏`);
  if (cfg.toughness !== 'any') parts.push(`${cfg.toughness} 韧`);
  if (cfg.minRarity === 5) parts.push('仅神宝');
  else if (cfg.minRarity === 4) parts.push('神器+');
  if (cfg.mainWeaponCategory !== 'all') parts.push(cfg.mainWeaponCategory);
  return parts.filter(Boolean).join(' · ');
}

type ViewTab = 'potential' | 'theoretical' | 'as_is';

interface StatCapPanelProps {
  style: SolverStyle;
  onStyleChange: (style: SolverStyle) => void;
  items: InventoryItem[];
  codex?: CodexPayload | null;
  activeDraft: BuildDraft;
  canPlanEquipment: boolean;
  canPlanSoulCore: boolean;
  canPlanScroll: boolean;
  onActiveBuildChange: (
    build: StatCapBuildResult | null,
    style: SolverStyle,
    label: string,
    recommendedGuardianSpiritId?: number | null,
  ) => void;
}

function isPercentFormat(fmt: string): boolean {
  return fmt.includes('%') || fmt === 'percent_neg' || fmt === 'percent_pos';
}

function formatTotalGap(fmt: string, diffRaw: number): string {
  const abs = Math.abs(diffRaw);
  if (fmt === 'percent_neg' || (fmt.startsWith('-') && fmt.includes('%'))) {
    return `-${(abs / 10).toFixed(1)}%`;
  }
  if (fmt === 'percent_pos' || fmt.includes('%')) {
    return `+${(abs / 10).toFixed(1)}%`;
  }
  return `+${abs}`;
}

export function StatCapPanel({
  style,
  onStyleChange,
  items,
  codex,
  activeDraft,
  canPlanEquipment,
  canPlanSoulCore,
  canPlanScroll,
  onActiveBuildChange,
}: StatCapPanelProps) {
  const [targets, setTargets] = useState<StatCapTargetOption[]>([]);
  const [targetsLoaded, setTargetsLoaded] = useState(false);
  const [selectedTargets, setSelectedTargets] = useState<SelectedTargetChip[]>([
    { name: '武技精力消耗降低', thresholdInput: '' },
  ]);
  const [agility, setAgility] = useState<AgilityTarget>('any');
  const [toughness, setToughness] = useState<ToughnessTarget>('any');
  const [allowToughnessTemper, setAllowToughnessTemper] = useState<boolean>(true);
  const [minRarity, setMinRarity] = useState<number>(0);
  const [location, setLocation] = useState<SolverLocation>('all');
  const [lockedOnly, setLockedOnly] = useState(false);
  const [statMode, setStatMode] = useState<StatConstraintMode>('any');
  const [mainWeaponCategory, setMainWeaponCategory] = useState<string>('all');
  const [mainWeaponEnhancedArtMode, setMainWeaponEnhancedArtMode] = useState<EnhancedArtMode>('any');
  const [mainWeaponEnhancedArts, setMainWeaponEnhancedArts] = useState<string[]>([]);
  const [pinnedSlots, setPinnedSlots] = useState<Record<string, number>>({});
  const [pinnedScrollKey, setPinnedScrollKey] = useState<string | null>(null);

  // Templates (built-in presets + user custom templates)
  const [customTemplates, setCustomTemplates] = useState<StatCapTemplate[]>(loadCustomStatCapTemplates);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [showSaveTemplate, setShowSaveTemplate] = useState(false);
  const [saveTargetId, setSaveTargetId] = useState('');
  const [saveTplName, setSaveTplName] = useState('');
  const templateDetailsRef = useRef<HTMLDetailsElement>(null);

  // Phase 3 Combat Buff toggles (IDs of enabled buffs; strictly separate from permanent totals)
  const [enabledBuffIds, setEnabledBuffIds] = useState<string[]>([]);

  const [viewTab, setViewTab] = useState<ViewTab>('potential');
  const [expandedSlot, setExpandedSlot] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<StatCapResponse | null>(null);

  const [plannerTarget, setPlannerTarget] = useState<{
    kind: 'equipment' | 'soul_core' | 'scroll';
    item: InventoryItem;
    targetGrace?: string;
  } | null>(null);

  const { allItemsByUid, allScrollsByKey } = useMemo(() => {
    const byUid = new Map<number, InventoryItem>();
    const scrolls = new Map<string, InventoryItem>();
    for (const it of items) {
      if (it.kind === 'scroll') scrolls.set(scrollStableKey(it), it);
      else byUid.set(it.uid, it);
    }
    return { allItemsByUid: byUid, allScrollsByKey: scrolls };
  }, [items]);

  const targetMetaByName = useMemo(
    () => new Map(targets.map((t) => [t.name, t])),
    [targets],
  );

  const reqSeq = useRef(0);

  useEffect(() => {
    let alive = true;
    listStatCapTargets()
      .then((list) => {
        if (!alive) return;
        setTargets(list);
        setTargetsLoaded(true);
        if (list.length > 0) {
          setSelectedTargets((prev) => {
            const valid = prev.filter((p) => list.some((t) => t.name === p.name));
            return valid.length > 0 ? valid : [{ name: list[0].name, thresholdInput: '' }];
          });
        }
      })
      .catch((e) => {
        if (!alive) return;
        setError(typeof e === 'string' ? e : e instanceof Error ? e.message : '加载属性词典失败');
        setTargetsLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const attributesArray = useMemo<[number, number, number, number, number, number, number]>(
    () => [
      activeDraft.attributes.body,
      activeDraft.attributes.heart,
      activeDraft.attributes.stamina,
      activeDraft.attributes.strength,
      activeDraft.attributes.skill,
      activeDraft.attributes.intellect,
      activeDraft.attributes.magic,
    ],
    [activeDraft.attributes],
  );

  const requestTargets = useMemo<StatCapTargetSpec[]>(() => {
    return selectedTargets.slice(0, MAX_MULTI_TARGETS).map((chip) => {
      const meta = targetMetaByName.get(chip.name);
      const isPct = meta ? isPercentFormat(meta.fmt) : true;
      const trimmed = chip.thresholdInput.trim();
      let min_threshold_raw: number | null = null;
      if (selectedTargets.length >= 2 && trimmed) {
        const n = Number.parseFloat(trimmed);
        if (Number.isFinite(n) && n > 0) {
          min_threshold_raw = isPct ? Math.round(n * 10) : Math.round(n);
        }
      }
      return {
        effect_name: chip.name,
        min_threshold_raw,
      };
    });
  }, [selectedTargets, targetMetaByName]);

  const targetsKey = useMemo(
    () => selectedTargets.map((t) => t.name).join('|'),
    [selectedTargets],
  );

  // Reset buff toggles whenever target stats or style change
  useEffect(() => {
    setEnabledBuffIds([]);
  }, [targetsKey, style]);

  useEffect(() => {
    if (requestTargets.length === 0) {
      setResponse(null);
      setLoading(false);
      setError(null);
      return;
    }
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(null);
    const timer = window.setTimeout(() => {
      solveStatCapBuild({
        effect_name: requestTargets[0].effect_name,
        targets: requestTargets,
        style,
        agility,
        toughness,
        allow_toughness_temper: allowToughnessTemper,
        min_rarity: minRarity,
        location,
        locked_only: lockedOnly,
        stat_mode: statMode,
        main_weapon_category: mainWeaponCategory === 'all' ? null : mainWeaponCategory,
        main_weapon_enhanced_art_mode: mainWeaponEnhancedArtMode,
        main_weapon_enhanced_arts: mainWeaponEnhancedArtMode === 'none' ? [] : mainWeaponEnhancedArts,
        allow_temper: true,
        allow_grace_temper: true,
        attributes: attributesArray,
        pinned_slots: pinnedSlots,
        pinned_scroll_key: pinnedScrollKey,
      })
        .then((res) => {
          if (seq !== reqSeq.current) return;
          setResponse(res);
          setLoading(false);
          if (!res.inventory_potential && viewTab !== 'theoretical') {
            setViewTab('theoretical');
          }
        })
        .catch((e) => {
          if (seq !== reqSeq.current) return;
          setError(typeof e === 'string' ? e : e instanceof Error ? e.message : '计算失败');
          setLoading(false);
        });
    }, 120);
    return () => {
      window.clearTimeout(timer);
    };
  }, [
    requestTargets,
    style,
    agility,
    toughness,
    allowToughnessTemper,
    minRarity,
    location,
    lockedOnly,
    statMode,
    mainWeaponCategory,
    mainWeaponEnhancedArtMode,
    mainWeaponEnhancedArts,
    attributesArray,
    pinnedSlots,
    pinnedScrollKey,
  ]);

  const activeBuild: StatCapBuildResult | null = useMemo(() => {
    if (!response) return null;
    if (viewTab === 'theoretical') return response.theoretical;
    if (viewTab === 'as_is') return response.inventory_as_is ?? response.theoretical;
    return response.inventory_potential ?? response.theoretical;
  }, [response, viewTab]);

  const isMultiMode = (response?.targets?.length ?? selectedTargets.length) >= 2;

  const recommendedGuardianSpiritId = useMemo(() => {
    const gs = response?.external.sources.find((s) => s.category === 'guardian_spirit');
    return gs?.guardian_spirit_save_id ?? null;
  }, [response]);

  useEffect(() => {
    if (loading || !response || viewTab === 'theoretical') {
      onActiveBuildChange(null, style, '', null);
      return;
    }
    const build = viewTab === 'as_is' ? response.inventory_as_is : response.inventory_potential;
    const label = viewTab === 'as_is' ? '即穿方案' : '加工潜力方案';
    onActiveBuildChange(build, style, label, recommendedGuardianSpiritId);
  }, [loading, response, viewTab, style, recommendedGuardianSpiritId, onActiveBuildChange]);

  const toggleCombatBuff = (buff: StatCapCombatBuff) => {
    setEnabledBuffIds((prev) => {
      if (prev.includes(buff.id)) {
        return prev.filter((id) => id !== buff.id);
      }
      let next = prev;
      if (buff.exclusive_group && response) {
        const conflictIds = new Set(
          response.combat_buffs
            .filter((b) => b.exclusive_group === buff.exclusive_group && b.id !== buff.id)
            .map((b) => b.id),
        );
        next = prev.filter((id) => !conflictIds.has(id));
      }
      return [...next, buff.id];
    });
  };

  const activeCombatBuffSummary = useMemo(() => {
    if (!response || !activeBuild) return null;
    const selected = response.combat_buffs.filter((b) => enabledBuffIds.includes(b.id));
    if (isMultiMode) {
      return {
        count: selected.length,
        buffRaw: 0,
        buffFormatted: '',
        triggerRaw: 0,
        triggerFormatted: '',
        cappedByLimit: false,
      };
    }
    const buffRaw = selected.reduce((sum, b) => sum + b.value_raw, 0);
    const rawTrigger = activeBuild.grand_total_raw + buffRaw;
    const capRaw = response.stat_cap?.cap_raw ?? null;
    const effectiveTrigger = capRaw != null ? Math.min(rawTrigger, capRaw) : rawTrigger;
    return {
      count: selected.length,
      buffRaw,
      buffFormatted: buffRaw > 0 ? formatTotalGap(response.fmt, buffRaw) : formatTotalGap(response.fmt, 0),
      triggerRaw: effectiveTrigger,
      triggerFormatted: formatTotalGap(response.fmt, effectiveTrigger),
      cappedByLimit: capRaw != null && rawTrigger > capRaw,
    };
  }, [response, activeBuild, enabledBuffIds, isMultiMode]);

  const selectedNames = useMemo(
    () => selectedTargets.map((t) => t.name),
    [selectedTargets],
  );

  const allTargetOptions = useMemo<SelectOption<string>[]>(
    () =>
      targets.map((t) => ({
        value: t.name,
        label: t.name,
        hint: [
          t.cap_formatted ? `上限 ${t.cap_formatted}` : '',
          t.set_sources > 0 ? `套装×${t.set_sources}` : '',
          t.gear_sources > 0 ? '装备' : '',
          t.scroll_sources > 0 ? '绘卷' : '',
          t.soul_core_sources > 0 ? '魂核' : '',
          t.external_sources > 0 ? '外围' : '',
        ]
          .filter(Boolean)
          .join('·'),
      })),
    [targets],
  );

  const handleSelectedNamesChange = (nextNames: string[]) => {
    setSelectedTemplateId(null);
    const clamped = nextNames.slice(0, MAX_MULTI_TARGETS);
    setSelectedTargets((prev) => {
      const prevMap = new Map(prev.map((p) => [p.name, p.thresholdInput]));
      return clamped.map((name) => ({
        name,
        thresholdInput: prevMap.get(name) ?? '',
      }));
    });
  };

  const updateTargetThreshold = (name: string, thresholdInput: string) => {
    setSelectedTemplateId(null);
    setSelectedTargets((prev) =>
      prev.map((t) => (t.name === name ? { ...t, thresholdInput } : t)),
    );
  };

  const currentConfig: StatCapTemplateConfig = useMemo(
    () => ({
      targets: selectedTargets,
      agility,
      toughness,
      allowToughnessTemper,
      minRarity,
      location,
      lockedOnly,
      statMode,
      mainWeaponCategory,
      mainWeaponEnhancedArtMode,
      mainWeaponEnhancedArts,
    }),
    [
      selectedTargets,
      agility,
      toughness,
      allowToughnessTemper,
      minRarity,
      location,
      lockedOnly,
      statMode,
      mainWeaponCategory,
      mainWeaponEnhancedArtMode,
      mainWeaponEnhancedArts,
    ],
  );

  const allTemplates = useMemo(
    () => [...customTemplates, ...BUILTIN_TEMPLATES],
    [customTemplates],
  );

  const applyTemplateConfig = (cfg: StatCapTemplateConfig) => {
    setSelectedTargets(cfg.targets.map((t) => ({ ...t })));
    setAgility(cfg.agility);
    setToughness(cfg.toughness ?? 'any');
    setAllowToughnessTemper(cfg.allowToughnessTemper ?? true);
    setMinRarity(cfg.minRarity);
    setLocation(cfg.location);
    setLockedOnly(cfg.lockedOnly);
    setStatMode(cfg.statMode);
    setMainWeaponCategory(cfg.mainWeaponCategory);
    setMainWeaponEnhancedArtMode(cfg.mainWeaponEnhancedArtMode);
    setMainWeaponEnhancedArts([...cfg.mainWeaponEnhancedArts]);
  };

  const handleSelectTemplate = (tpl: StatCapTemplate) => {
    if (selectedTemplateId === tpl.id) {
      setSelectedTemplateId(null);
      return;
    }
    setSelectedTemplateId(tpl.id);
    applyTemplateConfig(tpl.config);
  };

  const openSaveTemplate = () => {
    const activeCustom = customTemplates.find((t) => t.id === selectedTemplateId);
    setSaveTargetId(activeCustom?.id ?? '');
    setSaveTplName(activeCustom?.name ?? selectedTargets.map((t) => t.name).join(' + '));
    setShowSaveTemplate(true);
  };

  const handleSaveTemplate = () => {
    const clean = saveTplName.trim();
    if (!clean || selectedTargets.length === 0) return;
    const saved: StatCapTemplate = {
      id: saveTargetId || `sc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: clean,
      config: {
        ...currentConfig,
        targets: currentConfig.targets.map((t) => ({ ...t })),
        mainWeaponEnhancedArts: [...currentConfig.mainWeaponEnhancedArts],
      },
    };
    const next = saveTargetId
      ? customTemplates.map((t) => (t.id === saveTargetId ? saved : t))
      : [saved, ...customTemplates];
    setCustomTemplates(next);
    saveCustomStatCapTemplates(next);
    setSelectedTemplateId(saved.id);
    setShowSaveTemplate(false);
    if (templateDetailsRef.current) templateDetailsRef.current.open = true;
  };

  const handleDeleteTemplate = (id: string) => {
    const next = customTemplates.filter((t) => t.id !== id);
    setCustomTemplates(next);
    saveCustomStatCapTemplates(next);
    if (selectedTemplateId === id) setSelectedTemplateId(null);
    if (saveTargetId === id) setSaveTargetId('');
  };

  const resetAll = () => {
    setSelectedTemplateId(null);
    setShowSaveTemplate(false);
    applyTemplateConfig(DEFAULT_STAT_CAP_CONFIG);
    setPinnedSlots({});
    setPinnedScrollKey(null);
  };

  const togglePinSlot = (slot: StatCapSlotContribution, resolved: InventoryItem) => {
    if (slot.slot_key === 'scroll') {
      const sk = scrollStableKey(resolved);
      setPinnedScrollKey((cur) => (cur === sk ? null : sk));
      return;
    }
    setPinnedSlots((prev) => {
      const next = { ...prev };
      if (next[slot.slot_key] === resolved.uid) {
        delete next[slot.slot_key];
      } else {
        for (const [k, uid] of Object.entries(next)) {
          if (uid === resolved.uid) delete next[k];
        }
        next[slot.slot_key] = resolved.uid;
      }
      return next;
    });
  };

  const pinnedList = useMemo(() => {
    const SLOT_NAMES: Record<string, string> = {
      main_weapon: '主武器',
      sub_weapon: '副武器',
      ranged: '远程',
      head: '头盔',
      body: '胸甲',
      arms: '护手',
      legs: '腿甲',
      feet: '护足',
      accessory_1: '饰品 1',
      accessory_2: '饰品 2',
      scroll: '绘卷',
      yang_1: '阳之座 1',
      yang_2: '阳之座 2',
    };
    const out: { slotKey: string; slotLabel: string; name: string }[] = [];
    for (const [k, uid] of Object.entries(pinnedSlots)) {
      const it = allItemsByUid.get(uid);
      if (it) out.push({ slotKey: k, slotLabel: SLOT_NAMES[k] ?? k, name: it.name });
    }
    if (pinnedScrollKey) {
      const sc = allScrollsByKey.get(pinnedScrollKey);
      if (sc) out.push({ slotKey: 'scroll', slotLabel: '绘卷', name: sc.name });
    }
    return out;
  }, [pinnedSlots, pinnedScrollKey, allItemsByUid, allScrollsByKey]);

  const weaponOptions = useMemo<SelectOption<string>[]>(() => {
    const list = style === 'ninja' ? NINJA_WEAPONS : SAMURAI_WEAPONS;
    return [
      { value: 'all', label: '全部主武器' },
      ...list.map((w) => ({
        value: w,
        label: style === 'ninja' ? NINJA_LABELS[w] ?? w : w,
      })),
    ];
  }, [style]);

  const enhancedArtOptions = useMemo(
    () =>
      buildEnhancedArtOptions(
        items.filter((it) => it.kind === 'melee_weapon'),
        codex?.enhanced_martial_arts,
        { style, weaponCategory: mainWeaponCategory },
      ),
    [items, codex?.enhanced_martial_arts, style, mainWeaponCategory],
  );

  const handleStyleSwitch = (nextStyle: SolverStyle) => {
    onStyleChange(nextStyle);
    setMainWeaponCategory('all');
    const nextOpts = buildEnhancedArtOptions(
      items.filter((it) => it.kind === 'melee_weapon'),
      codex?.enhanced_martial_arts,
      { style: nextStyle, weaponCategory: 'all' },
    );
    setMainWeaponEnhancedArts((prev) => pruneEnhancedArts(prev, nextOpts));
    setPinnedSlots({});
    setPinnedScrollKey(null);
  };

  const handleWeaponCategoryChange = (nextWeapon: string) => {
    setMainWeaponCategory(nextWeapon);
    const nextOpts = buildEnhancedArtOptions(
      items.filter((it) => it.kind === 'melee_weapon'),
      codex?.enhanced_martial_arts,
      { style, weaponCategory: nextWeapon },
    );
    setMainWeaponEnhancedArts((prev) => pruneEnhancedArts(prev, nextOpts));
  };

  const resolveSlotItem = (slot: StatCapSlotContribution): InventoryItem | undefined => {
    if (viewTab === 'theoretical') return undefined;
    if (slot.slot_key === 'scroll' && slot.scroll_stable_key) {
      return allScrollsByKey.get(slot.scroll_stable_key);
    }
    if (slot.item_uid != null) {
      return allItemsByUid.get(slot.item_uid);
    }
    return undefined;
  };

  const openSlotPlanner = (slot: StatCapSlotContribution) => {
    if (!slot.can_open_planner) return;
    const item = resolveSlotItem(slot);
    if (!item) return;
    setPlannerTarget({
      kind: slot.can_open_planner,
      item,
      targetGrace: slot.grace_to ?? undefined,
    });
  };

  const canOpenSlot = (slot: StatCapSlotContribution, resolved?: InventoryItem) => {
    if (!slot.can_open_planner || !resolved) return false;
    if (slot.can_open_planner === 'equipment') return canPlanEquipment;
    if (slot.can_open_planner === 'soul_core') return canPlanSoulCore;
    if (slot.can_open_planner === 'scroll') return canPlanScroll;
    return false;
  };

  const targetIndexByName = useMemo(() => {
    const map = new Map<string, number>();
    const list = response?.targets ?? [];
    list.forEach((t, i) => map.set(t.effect_name, i));
    return map;
  }, [response?.targets]);

  const formatBuildToughnessShort = (build: StatCapBuildResult, showPotential: boolean): string | null => {
    if (build.toughness == null || !build.toughness_grade) return null;
    if (
      showPotential &&
      allowToughnessTemper &&
      build.toughness_potential != null &&
      build.toughness_potential > build.toughness
    ) {
      return `坚忍 ${build.toughness}→${build.toughness_potential} (${build.toughness_potential_grade ?? build.toughness_grade})`;
    }
    return `坚忍 ${build.toughness} (${build.toughness_grade})`;
  };

  const renderHeroBody = (build: StatCapBuildResult, fallbackHint: string, showPotential = false) => {
    const totals = build.target_totals ?? [];
    const toughText = formatBuildToughnessShort(build, showPotential);
    const toughUnmet = toughness !== 'any' && build.toughness_met === false;
    if (totals.length >= 2) {
      return (
        <>
          <div className="sc-hero-multi">
            {totals.map((tt) => (
              <div key={tt.effect_name} className="sc-hero-multi-row">
                <span className="sc-hero-multi-name" title={tt.effect_name}>
                  {tt.effect_name}
                </span>
                <span className="sc-hero-multi-right">
                  <strong className="sc-hero-multi-val">{tt.effective_total_formatted}</strong>
                  {tt.threshold_met != null && (
                    <span className={tt.threshold_met ? 'sc-threshold-pill met' : 'sc-threshold-pill unmet'}>
                      {tt.threshold_met ? '✓达标' : '未达标'}
                    </span>
                  )}
                  {tt.overflow_raw > 0 && <span className="sc-cap-hit-pill">上限</span>}
                </span>
              </div>
            ))}
          </div>
          <small>
            {fallbackHint}
            {build.agility ? ` · ${build.agility} 敏` : ''}
            {toughText ? ` · ${toughText}` : ''}
            {toughUnmet ? `（未达 ${toughness} 韧）` : ''}
          </small>
        </>
      );
    }

    return (
      <>
        <div className="sc-hero-val-row">
          <strong className="sc-hero-val">{build.effective_total_formatted}</strong>
          {build.threshold_met != null && (
            <span className={build.threshold_met ? 'sc-threshold-pill met' : 'sc-threshold-pill unmet'}>
              {build.threshold_met ? '✓ 已达保底' : '未达保底'}
            </span>
          )}
          {build.overflow_raw > 0 && <span className="sc-cap-hit-pill">已达硬上限</span>}
        </div>
        <small>
          {build.overflow_formatted
            ? `面板叠满 ${build.grand_total_formatted}（溢出 ${build.overflow_formatted}）`
            : build.external_raw > 0
              ? `配装 ${build.total_formatted} + 外围 ${build.external_formatted}`
              : fallbackHint}
          {build.agility ? ` · ${build.agility} 敏` : ''}
          {toughText ? ` · ${toughText}` : ''}
          {toughUnmet ? `（未达 ${toughness} 韧）` : ''}
        </small>
      </>
    );
  };

  const loadingHeading = selectedTargets.map((t) => t.name).join(' + ');

  return (
    <>
      <div className="bs-body">
        {/* Left Rail */}
        <div className="bs-config">
          <div className="bs-section">
            <div className="bs-section-head">
              <div className="segmented" role="group" aria-label="配装风格">
                <button
                  type="button"
                  aria-pressed={style === 'samurai'}
                  onClick={() => handleStyleSwitch('samurai')}
                >
                  武士
                </button>
                <button
                  type="button"
                  aria-pressed={style === 'ninja'}
                  onClick={() => handleStyleSwitch('ninja')}
                >
                  忍者
                </button>
              </div>
              <div className="bs-inline-actions">
                <button
                  type="button"
                  className="sm"
                  disabled={selectedTargets.length === 0}
                  title="将当前目标极限属性与筛选约束存为跨存档复用模板"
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
              {customTemplates.length > 0 && (
                <Select<string>
                  label="保存到"
                  value={saveTargetId}
                  options={[
                    { value: '', label: '另存为新模板' },
                    ...customTemplates.map((t) => ({ value: t.id, label: `覆盖：${t.name}` })),
                  ]}
                  onChange={(id) => {
                    setSaveTargetId(id);
                    const found = customTemplates.find((t) => t.id === id);
                    if (found) setSaveTplName(found.name);
                  }}
                />
              )}
              <label className="field">
                <span>模板名称</span>
                <input
                  type="text"
                  autoFocus
                  placeholder="如：刷装 · 幸运+掉落"
                  value={saveTplName}
                  onChange={(e) => setSaveTplName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveTemplate();
                    if (e.key === 'Escape') setShowSaveTemplate(false);
                  }}
                />
              </label>
              <small>{describeStatCapConfig(currentConfig)}</small>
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

          {/* Collapsible Templates List (Custom + Built-in Presets) */}
          <details ref={templateDetailsRef} className="quiet-details bs-template-list">
            <summary>
              <span>配装模板 ({allTemplates.length})</span>
              <ChevronDown size={14} className="disclosure-chevron" aria-hidden="true" />
            </summary>
            {allTemplates.map((tpl) => {
              const checked = selectedTemplateId === tpl.id;
              return (
                <div
                  key={tpl.id}
                  className="template-row"
                  data-selected={checked || undefined}
                  title={describeStatCapConfig(tpl.config)}
                >
                  <label className="template-option">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => handleSelectTemplate(tpl)}
                    />
                    <span>{tpl.name}</span>
                  </label>
                  {tpl.builtin ? (
                    <span className="tag" data-tone="muted" style={{ fontSize: '0.66rem', flexShrink: 0 }}>
                      内置
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="quiet danger-quiet sm"
                      onClick={() => handleDeleteTemplate(tpl.id)}
                      aria-label={`删除配装模板 ${tpl.name}`}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              );
            })}
          </details>

          {/* Multi-Select Target Attributes (1–3 stats) */}
          <div className="bs-section">
            <MultiSelectCombobox
              label={`目标极限属性（${selectedTargets.length}/${MAX_MULTI_TARGETS}）`}
              logicHint="可多选 · 最多 3 项"
              options={allTargetOptions}
              selected={selectedNames}
              placeholder="搜索并勾选 1～3 项极限属性（如 幸运、装备品掉落率…）"
              emptyLabel="未找到匹配词条"
              maxVisible={120}
              onSelectedChange={handleSelectedNamesChange}
            />

            {selectedTargets.length >= 2 && (() => {
              const activeThresholds = selectedTargets.filter((t) => t.thresholdInput.trim().length > 0);
              const summaryText = activeThresholds.length > 0
                ? activeThresholds
                    .map((t) => {
                      const meta = targetMetaByName.get(t.name);
                      const isPct = meta ? isPercentFormat(meta.fmt) : true;
                      return `${t.name}≥${t.thresholdInput.trim()}${isPct ? '%' : ''}`;
                    })
                    .join(' · ')
                : '留空则均衡优化';
              return (
                <details
                  className="quiet-details sc-threshold-details"
                  open={activeThresholds.length > 0 || undefined}
                >
                  <summary>
                    <span>可选保底门槛</span>
                    <span className="sc-threshold-summary" title={summaryText}>
                      {summaryText}
                    </span>
                    <ChevronDown size={13} className="disclosure-chevron" aria-hidden="true" />
                  </summary>
                  <div className="sc-threshold-rows">
                    {selectedTargets.map((chip) => {
                      const meta = targetMetaByName.get(chip.name);
                      const isPct = meta ? isPercentFormat(meta.fmt) : true;
                      return (
                        <label key={chip.name} className="sc-threshold-row">
                          <span className="sc-threshold-name" title={chip.name}>
                            {chip.name}
                          </span>
                          <span className="sc-threshold-input-wrap">
                            <input
                              className="sc-threshold-input"
                              type="number"
                              min={0}
                              step={isPct ? 5 : 10}
                              placeholder="不限"
                              aria-label={`${chip.name}保底门槛`}
                              value={chip.thresholdInput}
                              onChange={(e) => updateTargetThreshold(chip.name, e.target.value)}
                            />
                            <span className="sc-threshold-unit">{isPct ? '%' : ''}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </details>
              );
            })()}
          </div>

          {/* Constraints */}
          <div className="bs-section">
            <div className="bs-section-title">筛选与负重 / 坚忍约束</div>
            <div className="bs-constraints-grid">
              <Select label="敏捷要求" value={agility} options={AGILITY_OPTIONS} onChange={setAgility} />
              <Select label="坚忍要求" value={toughness} options={TOUGHNESS_OPTIONS} onChange={setToughness} />
              <Select label="最低品质" value={minRarity} options={RARITY_OPTIONS} onChange={setMinRarity} />
              <Select label="库存范围" value={location} options={LOCATION_OPTIONS} onChange={setLocation} />
              <Select
                label="主武器类别"
                value={mainWeaponCategory}
                options={weaponOptions}
                onChange={handleWeaponCategoryChange}
              />
              <Select label="属性要求" value={statMode} options={STAT_MODE_OPTIONS} onChange={setStatMode} />
            </div>
            {toughness !== 'any' && (
              <label className="bs-check" title="开启后，求解器在计算加工潜力与理论方案时，会计入防具可加工出的坚忍度（头/胸/手/足 +8、腿甲 +11）">
                <input
                  type="checkbox"
                  checked={allowToughnessTemper}
                  onChange={(e) => setAllowToughnessTemper(e.target.checked)}
                />
                <span>计入防具洗坚忍度（头/胸/手/足 +8，腿甲 +11）</span>
              </label>
            )}
            <EnhancedArtSelect
              label="主武器强化武技"
              value={mainWeaponEnhancedArtMode}
              onChange={(mode) => {
                setMainWeaponEnhancedArtMode(mode);
                if (mode === 'none') setMainWeaponEnhancedArts([]);
              }}
            />
            {mainWeaponEnhancedArtMode !== 'none' && enhancedArtOptions.length > 0 && (
              <MultiSelectCombobox
                label="指定主武器强化武技"
                options={enhancedArtOptions}
                selected={mainWeaponEnhancedArts}
                placeholder="搜索神宝强化武技（可多选）…"
                emptyLabel="当前武器无匹配强化武技"
                onSelectedChange={setMainWeaponEnhancedArts}
              />
            )}
            <label className="bs-check">
              <input
                type="checkbox"
                checked={lockedOnly}
                onChange={(e) => setLockedOnly(e.target.checked)}
              />
              <span>仅使用已锁定装备与魂核</span>
            </label>
          </div>

          {pinnedList.length > 0 && (
            <div className="bs-section">
              <div className="bs-section-head">
                <span className="bs-section-title">
                  <Pin size={12} style={{ verticalAlign: -2, marginRight: 4, color: 'var(--accent)' }} />
                  已固定槽位（{pinnedList.length}）
                </span>
                <button
                  type="button"
                  className="quiet sm"
                  onClick={() => {
                    setPinnedSlots({});
                    setPinnedScrollKey(null);
                  }}
                >
                  清空
                </button>
              </div>
              <div className="bs-pin-list">
                {pinnedList.map((p) => (
                  <div key={p.slotKey} className="bs-pin-row">
                    <span className="bs-pin-row-slot">{p.slotLabel}</span>
                    <span className="bs-pin-row-name" title={p.name}>
                      {p.name}
                    </span>
                    <button
                      type="button"
                      className="quiet sm"
                      aria-label={`取消固定 ${p.slotLabel}`}
                      onClick={() => {
                        if (p.slotKey === 'scroll') {
                          setPinnedScrollKey(null);
                        } else {
                          setPinnedSlots((prev) => {
                            const next = { ...prev };
                            delete next[p.slotKey];
                            return next;
                          });
                        }
                      }}
                    >
                      <X size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Right Results */}
        <div className="bs-results">
          {error ? (
            <div className="bs-empty-state">
              <AlertTriangle size={24} style={{ color: 'var(--danger-ink)' }} />
              <h3>计算失败</h3>
              <p>{error}</p>
            </div>
          ) : selectedTargets.length === 0 ? (
            <div className="bs-empty-state">
              <Sparkles size={24} style={{ color: 'var(--accent)' }} />
              <h3>请选择 1～3 项极限属性</h3>
              <p>在左侧多选框中勾选目标属性（如 幸运 + 装备品掉落率），或直接展开「配装模板」一键套用。</p>
            </div>
          ) : !targetsLoaded || loading ? (
            <div className="bs-empty-state" role="status" aria-live="polite">
              <Loader2 size={26} className="scroll-spinner" />
              <h3>正在计算「{loadingHeading}」理论上限与库存最优解…</h3>
              <p>正在对照全游装备、套装/恩宠、绘卷与阳之座魂核进行组合求解，请稍候。</p>
            </div>
          ) : response && activeBuild ? (
            <>
              {/* Top 3 Comparison Hero Cards */}
              <div className="sc-hero-grid" role="tablist" aria-label="配装对比方案">
                {response.inventory_potential && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewTab === 'potential'}
                    className={viewTab === 'potential' ? 'sc-hero-card active' : 'sc-hero-card'}
                    onClick={() => {
                      setViewTab('potential');
                      setExpandedSlot(null);
                    }}
                  >
                    <span className="sc-hero-label">
                      <Wrench size={12} />
                      当前库存极限（含加工/洗恩宠）
                    </span>
                    {renderHeroBody(
                      response.inventory_potential,
                      response.inventory_potential.action_count > 0
                        ? `需 ${response.inventory_potential.action_count} 步加工/洗练`
                        : '无需额外加工',
                      true,
                    )}
                  </button>
                )}

                <button
                  type="button"
                  role="tab"
                  aria-selected={viewTab === 'theoretical'}
                  className={viewTab === 'theoretical' ? 'sc-hero-card active' : 'sc-hero-card'}
                  onClick={() => {
                    setViewTab('theoretical');
                    setExpandedSlot(null);
                  }}
                >
                  <span className="sc-hero-label">
                    <Sparkles size={12} />
                    全游理论天花板（Lv.200 神宝）
                  </span>
                  {renderHeroBody(
                    response.theoretical,
                    isMultiMode
                      ? '全游装备/套装/绘卷/阳之座 + 外围常驻'
                      : `套装 ${response.theoretical.from_sets_formatted} · 装备 ${response.theoretical.from_gear_formatted}`,
                    true,
                  )}
                </button>

                {response.inventory_as_is && (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={viewTab === 'as_is'}
                    className={viewTab === 'as_is' ? 'sc-hero-card active' : 'sc-hero-card'}
                    onClick={() => {
                      setViewTab('as_is');
                      setExpandedSlot(null);
                    }}
                  >
                    <span className="sc-hero-label">
                      <TrendingUp size={12} />
                      当前库存即穿（0 加工）
                    </span>
                    {renderHeroBody(response.inventory_as_is, '不花材料直接穿上', false)}
                  </button>
                )}
              </div>

              {/* Unified Summary Bar */}
              <div className="bs-summary-bar">
                {(activeBuild.active_sets.length > 0 ||
                  (response.targets ?? []).some((t) => t.stat_cap) ||
                  response.stat_cap ||
                  activeBuild.has_minus_one) && (
                  <div className="bs-set-pills">
                    {(response.targets && response.targets.length > 0
                      ? response.targets.filter((t) => t.stat_cap).map((t) => t.stat_cap!)
                      : response.stat_cap
                        ? [response.stat_cap]
                        : []
                    ).map((cap, idx) => (
                      <span key={`${cap.label}-${idx}`} className="sc-cap-badge" title={cap.label}>
                        <ShieldAlert size={12} />
                        {cap.label}
                      </span>
                    ))}
                    {activeBuild.active_sets.map((s) => (
                      <span key={s.set_name} className="bs-set-pill">
                        <span>{s.set_name}</span>
                        <span className="sc-set-count">
                          {s.pieces}件{s.effective_pieces > s.pieces ? `→${s.effective_pieces}件` : ''}
                        </span>
                        <em className="sc-set-bonus">
                          {s.target_bonuses && s.target_bonuses.length > 0
                            ? s.target_bonuses
                                .map((tb) =>
                                  isMultiMode
                                    ? `${tb.effect_name} ${tb.bonus_formatted}`
                                    : tb.bonus_formatted,
                                )
                                .join(' · ')
                            : s.bonus_raw > 0
                              ? s.bonus_formatted
                              : ''}
                        </em>
                      </span>
                    ))}
                    {activeBuild.has_minus_one && (
                      <span className="tag" data-tone="accent">
                        组合 -1 生效
                      </span>
                    )}
                  </div>
                )}

                <div className="bs-metrics">
                  {isMultiMode && activeBuild.target_totals && activeBuild.target_totals.length > 0 ? (
                    activeBuild.target_totals.map((tt) => (
                      <span key={tt.effect_name}>
                        {tt.effect_name}{' '}
                        <strong className="sc-metric-val">{tt.effective_total_formatted}</strong>
                        {tt.external_raw > 0
                          ? `（配装 ${tt.build_formatted} + 外围 ${tt.external_formatted}）`
                          : ''}
                      </span>
                    ))
                  ) : (
                    <>
                      <span>
                        套装 <strong className="sc-metric-val">{activeBuild.from_sets_formatted}</strong>
                      </span>
                      <span>
                        装备 <strong className="sc-metric-val">{activeBuild.from_gear_formatted}</strong>
                      </span>
                      <span>
                        绘卷 <strong className="sc-metric-val">{activeBuild.from_scroll_formatted}</strong>
                      </span>
                      <span>
                        阳之座魂核(2){' '}
                        <strong className="sc-metric-val">{activeBuild.from_soul_cores_formatted}</strong>
                      </span>
                      {activeBuild.external_raw > 0 && (
                        <span>
                          外围常驻 <strong className="sc-metric-val">{activeBuild.external_formatted}</strong>
                        </span>
                      )}
                    </>
                  )}
                  {activeBuild.agility && activeBuild.weight_ratio != null && (
                    <span>
                      负重 {activeBuild.weight_ratio.toFixed(1)}%（{activeBuild.agility} 敏）
                    </span>
                  )}
                  {activeBuild.toughness != null && activeBuild.toughness_grade && (
                    <span
                      className={
                        toughness !== 'any' && activeBuild.toughness_met === false
                          ? 'bs-metric-warn'
                          : undefined
                      }
                      title="坚忍度分档：C <130 · B ≥130 · A ≥260 · AA ≥320（需刚≥150且刚之深奥）"
                    >
                      {formatBuildToughnessShort(activeBuild, viewTab !== 'as_is')}
                      {toughness !== 'any' && activeBuild.toughness_met === false
                        ? ` · 未达 ${toughness} 韧`
                        : ''}
                    </span>
                  )}
                  {viewTab !== 'theoretical' && activeBuild.action_count > 0 && (
                    <span className="bs-metric-warn">需 {activeBuild.action_count} 步加工/洗练</span>
                  )}
                </div>
              </div>

              {/* Scrollable Details Area */}
              <div className="bs-scroll-area">
                <div className="sc-result-wrap">
                  {/* Collapsible Gap Analysis Bar (single-target mode) */}
                  {!isMultiMode &&
                    viewTab === 'potential' &&
                    response.gaps.length > 0 &&
                    response.inventory_potential &&
                    response.theoretical.total_raw > response.inventory_potential.total_raw && (
                      <details className="sc-gaps-details">
                        <summary className="sc-gaps-summary">
                          <span className="sc-gaps-summary-main">
                            <Sparkles size={13} />
                            <span>
                              配装本体距全游理论天花板差{' '}
                              <strong>
                                {formatTotalGap(
                                  response.fmt,
                                  response.theoretical.total_raw - response.inventory_potential.total_raw,
                                )}
                              </strong>
                            </span>
                            <span className="sc-gaps-summary-hint">
                              {response.gaps
                                .slice(0, 2)
                                .map((g) => `${g.slot_label} ${g.gap_formatted}`)
                                .join(' · ')}
                              {response.gaps.length > 2 ? ` 等 ${response.gaps.length} 项` : ''}
                            </span>
                          </span>
                          <span className="sc-gaps-toggle">
                            差距拆解 <ChevronDown size={13} />
                          </span>
                        </summary>
                        <div className="sc-gaps-list">
                          {response.gaps.map((g, i) => (
                            <div key={i} className="sc-gap-row">
                              <span className="sc-gap-slot">{g.slot_label}</span>
                              <span className="sc-gap-detail">{g.detail}</span>
                              <strong className="sc-gap-diff">差 {g.gap_formatted}</strong>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}

                  {/* Phase 2 External Permanent Bonuses */}
                  {response.external.sources.length > 0 && (
                    <div className="sc-ext-box">
                      <div className="sc-ext-head">
                        <span className="sc-ext-title">
                          外围常驻补齐（守护灵 / 武家 / 称号恩惠 / 装备技能）
                        </span>
                        {!isMultiMode && (
                          <strong className="sc-ext-total">{response.external.total_formatted}</strong>
                        )}
                      </div>
                      <div className="sc-ext-grid">
                        {response.external.sources.map((src, idx) => (
                          <div key={`${src.category}-${src.name}-${idx}`} className="sc-ext-item">
                            <div className="sc-ext-item-top">
                              <span className={`sc-ext-cat cat-${src.category}`}>{src.category_label}</span>
                              <span className="sc-ext-name">{src.name}</span>
                              <strong className="sc-ext-val">{src.value_formatted}</strong>
                            </div>
                            <div className="sc-ext-detail">
                              <span>{src.detail}</span>
                              {src.downside_note && (
                                <span className="sc-ext-downside">{src.downside_note}</span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Phase 3 Combat Buffs Toggle Bar */}
                  {response.combat_buffs && response.combat_buffs.length > 0 && activeCombatBuffSummary && (
                    <div className="sc-buff-box">
                      <div className="sc-buff-head">
                        <span className="sc-ext-title">
                          <Zap size={13} style={{ verticalAlign: -2, marginRight: 4, color: 'var(--warning-ink)' }} />
                          实战 Buff 叠加（独立试算，不混入常驻面板）
                        </span>
                        {!isMultiMode ? (
                          <div className="sc-buff-formula">
                            <span>常驻 {activeBuild.effective_total_formatted}</span>
                            <span>+</span>
                            <span className={activeCombatBuffSummary.count > 0 ? 'sc-buff-delta active' : 'sc-buff-delta'}>
                              Buff {activeCombatBuffSummary.buffFormatted}
                            </span>
                            <span>=</span>
                            <strong className="sc-buff-total">
                              极限触发 {activeCombatBuffSummary.triggerFormatted}
                            </strong>
                            {activeCombatBuffSummary.cappedByLimit && (
                              <span className="sc-cap-hit-pill">触及硬上限</span>
                            )}
                          </div>
                        ) : (
                          <span style={{ fontSize: '0.73rem', color: 'var(--muted)' }}>
                            已选 {activeCombatBuffSummary.count} 项实战增益（悬停查看适用属性）
                          </span>
                        )}
                      </div>
                      <div className="sc-buff-chips">
                        {response.combat_buffs.map((buff) => {
                          const checked = enabledBuffIds.includes(buff.id);
                          return (
                            <label
                              key={buff.id}
                              className={checked ? 'sc-buff-chip active' : 'sc-buff-chip'}
                              title={buff.condition_note}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => toggleCombatBuff(buff)}
                              />
                              <span className="sc-buff-chip-cat">{buff.category_label}</span>
                              <span className="sc-buff-chip-name">{buff.name}</span>
                              <strong className="sc-buff-chip-val">{buff.value_formatted}</strong>
                              {buff.from_current_build && (
                                <span className="sc-buff-chip-tag">
                                  <CheckCircle2 size={10} /> 配装已含
                                </span>
                              )}
                              {buff.exclusive_group && (
                                <span className="sc-buff-chip-excl">互斥</span>
                              )}
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* 13 Slots Grid */}
                  <div className="bs-slot-grid">
                    {activeBuild.slots.map((slot) => {
                      const it = resolveSlotItem(slot);
                      const isEmpty = !it && viewTab !== 'theoretical' && slot.item_id == null;
                      const isExpanded = Boolean(it) && expandedSlot === slot.slot_key;
                      const improved = slot.final_raw > slot.current_raw;
                      const hasContribution = slot.final_raw > 0;
                      const plannerAvailable = canOpenSlot(slot, it);
                      const isPinned =
                        Boolean(it) &&
                        (slot.slot_key === 'scroll'
                          ? pinnedScrollKey === scrollStableKey(it!)
                          : pinnedSlots[slot.slot_key] === it!.uid);
                      const contribs = slot.target_contributions ?? [];

                      if (isEmpty) {
                        return (
                          <div key={slot.slot_key} className="bs-slot-card" data-empty="true">
                            <div className="bs-slot-card-head">
                              <span className="bs-slot-label">{slot.slot_label}</span>
                              <span className="tag" data-tone="muted">
                                空槽
                              </span>
                            </div>
                            <small>当前筛选下无匹配物品，保留为空</small>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={slot.slot_key}
                          role={it ? 'button' : undefined}
                          tabIndex={it ? 0 : undefined}
                          className={`bs-slot-card${it ? '' : ' sc-slot-static'}`}
                          data-expanded={isExpanded ? 'true' : undefined}
                          onClick={
                            it
                              ? () => setExpandedSlot((cur) => (cur === slot.slot_key ? null : slot.slot_key))
                              : undefined
                          }
                          onKeyDown={
                            it
                              ? (e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    setExpandedSlot((cur) => (cur === slot.slot_key ? null : slot.slot_key));
                                  }
                                }
                              : undefined
                          }
                        >
                          <div className="bs-slot-card-head">
                            <span className="sc-slot-head-left">
                              <span className="bs-slot-label">{slot.slot_label}</span>
                              {slot.source_tag !== '无' && (
                                <span className={`sc-source-pill tag-${slot.source_tag}`}>
                                  {slot.source_tag}
                                </span>
                              )}
                            </span>
                            <span className="bs-slot-tags" onClick={(e) => e.stopPropagation()}>
                              {it && itemHasMinusOne(it) && (
                                <span className="tag" data-tone="accent">
                                  -1
                                </span>
                              )}
                              {it && it.location === 'storehouse' && (
                                <span className="tag" data-tone="muted">
                                  仓库
                                </span>
                              )}
                              {!isMultiMode && (
                                <strong className={`sc-slot-val${hasContribution ? ' has-val' : ''}`}>
                                  {improved
                                    ? `${slot.current_formatted} → ${slot.final_formatted}`
                                    : slot.final_formatted}
                                </strong>
                              )}
                              {it && (
                                <button
                                  type="button"
                                  className={`quiet sm bs-slot-action-btn ${isPinned ? 'danger-quiet' : ''}`}
                                  title={
                                    isPinned
                                      ? '取消固定此槽位'
                                      : '固定此件为必带装备，其余槽位重新求极限'
                                  }
                                  onClick={() => togglePinSlot(slot, it)}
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
                              )}
                            </span>
                          </div>

                          <div className="bs-slot-name-row">
                            <span
                              className={`bs-slot-name${
                                slot.item_rarity != null ? ` r-text-${Math.min(5, slot.item_rarity)}` : ''
                              }`}
                              title={slot.item_name}
                            >
                              {slot.item_name}
                            </span>
                            {slot.item_level != null && (
                              <span className="bs-slot-lv">
                                Lv.{slot.item_level}
                                {slot.item_plus ? ` (+${slot.item_plus})` : ''}
                              </span>
                            )}
                          </div>
                          {it && <WeaponTraitRow item={it} />}

                          {isMultiMode && contribs.length > 0 && (
                            <div className="sc-slot-multi-row">
                              {contribs.map((c) => {
                                const tIdx = targetIndexByName.get(c.effect_name) ?? 0;
                                const text =
                                  c.final_raw > c.current_raw
                                    ? `${c.current_formatted}→${c.final_formatted}`
                                    : c.final_formatted;
                                return (
                                  <span
                                    key={c.effect_name}
                                    className={`sc-slot-multi-pill idx-${tIdx}`}
                                    title={`${c.effect_name}（${c.source_tag}）`}
                                  >
                                    {c.effect_name} {text}
                                  </span>
                                );
                              })}
                            </div>
                          )}

                          {slot.action_hint && (
                            <div className="bs-temper-banner" onClick={(e) => e.stopPropagation()}>
                              <span>{slot.action_hint}</span>
                              {plannerAvailable && (
                                <button
                                  type="button"
                                  className="sm bs-slot-action-btn"
                                  title="打开只读洗词条/洗恩宠规划器查看路线（已自动预填目标）"
                                  onClick={() => openSlotPlanner(slot)}
                                >
                                  <Wrench size={11} /> 看洗法
                                </button>
                              )}
                            </div>
                          )}

                          {it ? (
                            <>
                              <ItemSummary item={it} visible variant="slot" />
                              {isExpanded && (
                                <div className="bs-slot-expanded">
                                  <ItemSummary item={it} visible variant="picker" />
                                </div>
                              )}
                            </>
                          ) : (
                            slot.set_name && <div className="sc-slot-set">{slot.set_name}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <p className="sc-note">{response.note}</p>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>

      {plannerTarget?.kind === 'equipment' && (
        <EquipmentPlannerDialog
          item={plannerTarget.item}
          initialTargetGraceName={plannerTarget.targetGrace}
          onClose={() => setPlannerTarget(null)}
        />
      )}
      {plannerTarget?.kind === 'soul_core' && (
        <SoulCorePlannerDialog
          item={plannerTarget.item}
          initialTargetPrefixes={response?.target_prefixes}
          onClose={() => setPlannerTarget(null)}
        />
      )}
      {plannerTarget?.kind === 'scroll' && (
        <ScrollPlannerDialog
          item={plannerTarget.item}
          initialTargetPrefixes={response?.target_prefixes}
          onClose={() => setPlannerTarget(null)}
        />
      )}
    </>
  );
}
