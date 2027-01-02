import { Badge, Button, Checkbox, Dialog, Input, InputNumber, SegmentedControl, Slider, Tabs } from '@chrislincp/air-ui';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  ListFilter,
  Lock,
  Plus,
  Sparkles,
  Swords,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import { SetBonusTiers } from './SetBonusTiers';
import { LocalCompareDialog } from './LocalCompareDialog';
import { NativeSetDialog } from './NativeSetDialog';
import { NativeSetPreview } from './NativeSetPreview';
import { BuildSlotPickerDialog, type PickerTarget } from './BuildSlotPickerDialog';
import { RecommendationCompareDialog, type Recommendation } from './RecommendationCompareDialog';
import { BuildSolverDialog, type SolverAction } from './BuildSolverDialog';
import { ScrollPlannerDialog } from './ScrollPlannerDialog';
import { SoulCorePlannerDialog } from './SoulCorePlannerDialog';
import { EquipmentPlannerDialog } from './EquipmentPlannerDialog';
import {
  MAX_BUILD_NAME_LEN,
  NATIVE_SET_LIMIT,
  NIOH3_ATTRIBUTES,
  allocatedPoints,
  assignEquipSlot,
  clampBuildName,
  defaultAttributes,
  SOUL_CORE_SLOTS,
  STYLE_EQUIP_SLOTS,
  computeCharacterLevel,
  computeDraftActiveSets,
  createDraftFromCurrentEquipped,
  createDraftFromNativeSet,
  createEmptyDraft,
  getItemStatReqsSummary,
  getUnmetStatReqs,
  itemFitsEquipSlot, withMinimumAttributes,
  copyDraft,
  indexDraftItems,
  type nativeCapacity,
  draftItemKey,
  itemIdentity,
  clearLegacyBuilds,
  loadSavedBuildLibrary, loadAssumptions, saveAssumptions, type BuildAssumptions,
  importableBuilds,
  planStatus,
  saveBuildLibrary,
  suggestCopyName,
  type BuildLibrary,
  type BuildPlan,
  scrollStableKey,
  type BuildDraft,
  type ComputedSetActivation,
  type EquipSlotKey,
  type SoulCoreSlotKey,
} from '../storage/builds';
import type { SolverSolution, SolverStyle } from '../storage/buildSolver';
import { draftMaterials, retainTargets, loadMaterials, resolveMaterials, saveMaterials, type MaterialPlan, type Material } from '../storage/materials';
import { activeTalismans, applyYangCores, changeSoulCore, requiresSoulCore, soulReferenceNote } from '../storage/soulCores';
import { aggregateBuildEffects } from '../storage/buildEffects';
import { armorToughnessLabel, estimateGrowth, loadStats } from '../storage/growth';
import { BuildEffectsDialog } from './BuildEffectsDialog';
import { EquipmentEffectsDialog } from './EquipmentEffectsDialog';
import { matchesStyle, useEquipmentStyle } from './useEquipmentStyle';
import { WeaponTraitRow } from './WeaponMark';
import { ItemSummary } from './ItemSummary';
import { SearchableCombobox, Select, type SelectOption } from './Select';
import type {
  CharacterStats,
  CodexPayload,
  GuardianSpiritState,
  InventoryItem,
  NativeEquipmentSet,
  NativeEdit,
  NativeLoadout,
  TransferDirection,
} from '../types';

type EditorTab = 'samurai' | 'ninja' | 'soul_cores' | 'shortcuts' | 'attributes';

const focusMaterialPanel = (panel: HTMLDetailsElement | null) => {
  if (!panel) return;
  panel.open = true;
  panel.scrollIntoView({ block: 'start' });
  panel.querySelector('summary')?.focus({ preventScroll: true });
};

interface BuildWorkshopViewProps {
  saveScope?: string;
  sessionLibrary?: BuildLibrary | null;
  onSessionLibraryChange?: (library: BuildLibrary) => void;
  capacity: ReturnType<typeof nativeCapacity>;
  saveFailed: boolean;
  onPendingDraftChange: (pending: boolean) => void;
  items: InventoryItem[];
  nativeSets: NativeEquipmentSet[];
  codex: CodexPayload | null;
  hasSaveLoaded: boolean;
  character: CharacterStats | null;
  currentShortcuts: BuildDraft['shortcuts'] | null;
  nativeWritable: boolean;
  canTransfer: boolean;
  canPlan: (kind: InventoryItem['kind'] | 'equipment') => boolean;
  canWriteLock: boolean;
  nativeEdits: NativeEdit[];
  onStageNative: (edit: NativeEdit) => void;
  onUndoNative: (index: number) => void;
  stagedDeleteNativeSetIndices: ReadonlySet<number>;
  onToggleDeleteNativeSet: (setIndex: number) => void;
  onStageLocks: (targets: InventoryItem[], setLocked: boolean, workshop?: string) => void;
  onStageTransfers: (targets: InventoryItem[], direction: TransferDirection) => void;
}

export function BuildWorkshopView({
  saveScope, sessionLibrary, onSessionLibraryChange, capacity,
  saveFailed, onPendingDraftChange,
  items,
  nativeSets,
  codex,
  hasSaveLoaded,
  character,
  currentShortcuts,
  nativeWritable, nativeEdits, onStageNative, onUndoNative,
  canTransfer, canPlan, canWriteLock,
  stagedDeleteNativeSetIndices,
  onToggleDeleteNativeSet,
  onStageLocks,
  onStageTransfers,
}: BuildWorkshopViewProps) {
  const minimums = useMemo(() => defaultAttributes(character?.initial_attributes), [character]);
  const maxCharLevel = character
    ? Math.max(character.level, character.max_reachable_level ?? character.level)
    : null;
  const [library, setLibrary] = useState<BuildLibrary | null>(() => {
    if (sessionLibrary) return sessionLibrary;
    const loaded = loadSavedBuildLibrary(saveScope);
    if (!loaded || loaded.plans.length) return loaded;
    const draft = createEmptyDraft('我的第一套配装');
    if (character) {
      draft.attributes = defaultAttributes(character.attributes);
      draft.levelLimit = Math.max(character.level, character.max_reachable_level ?? character.level);
    }
    return { plans: [{ draft, saved: null }], activeId: draft.id };
  });
  const [legacyCleared, setLegacyCleared] = useState(false);
  const plans = library?.plans ?? [];
  const importable = useMemo(
    () => (saveScope && !legacyCleared ? importableBuilds(plans) : []),
    [saveScope, plans, legacyCleared],
  );
  const activePlan = plans.find(({ draft }) => draft.id === library?.activeId) ?? plans[0];
  const activeDraftId = activePlan?.draft.id;
  const status = activePlan && planStatus(activePlan);
  const [solverUpdated, setSolverUpdated] = useState(false);
  const [operationError, setOperationError] = useState('');
  const [showCompare, setShowCompare] = useState(false);
  const [mode, setMode] = useState<'draft' | 'native'>('draft');
  const [activeNativeIdx, setActiveNativeIdx] = useState<number>(0);
  const [nativeDialog, setNativeDialog] = useState<'save' | 'rename' | null>(null);
  const { count: nativeCount, edited, available } = capacity;
  const reserved = new Set([...stagedDeleteNativeSetIndices, ...edited]);
  const [editorTab, setEditorTab] = useState<EditorTab>('samurai');
  const [shortcutPage, setShortcutPage] = useState<number>(0);
  const [expandedSetKey, setExpandedSetKey] = useState<string | null>(null);
  const [effectsDialogOpen, setEffectsDialogOpen] = useState(false);
  const [comparison, setComparison] = useState<Recommendation>();
  const [solverOpen, setSolverOpen] = useState(false);
  const [assumptions, setEstimate] = useState(() => loadAssumptions(saveScope));
  const [estimateFailed, setEstimateFailed] = useState(false);
  const setAssumptions = (next: BuildAssumptions) => {
    setEstimate(next);
    setEstimateFailed(!!saveScope && !saveAssumptions(saveScope, next));
  };
  const [materials, setMaterials] = useState(() => saveScope ? loadMaterials(saveScope) : []);
  const materialPanel = useRef<HTMLDetailsElement>(null);
  const materialJump = useRef<string | null>(null);
  const [removal, setRemoval] = useState<{ kind: 'draft' | 'materials'; id: string; name: string } | null>(null);
  const [materialError,setMaterialError] = useState('');
  const [planning, setPlanning] = useState<Material>();
  const allTargets = useMemo(() => resolveMaterials([
    ...(materials ?? []), ...plans.flatMap(p => draftMaterials(p.draft)),
  ], items), [plans, materials, items]);
  const pendingKeys = useMemo(() => new Set(allTargets.filter(r => r.tasks.length)
    .map(r => r.target.key + '/' + r.target.identity)), [allTargets]);
  const resolved = useMemo(() => {
    const current = activePlan ? draftMaterials(activePlan.draft) : [];
    const visible = new Set([...current, ...(materials ?? [])].flatMap(p =>
      p.items.map(m => m.key + '/' + m.identity)));
    return allTargets.filter(r => visible.has(r.target.key + '/' + r.target.identity));
  }, [activePlan, materials, allTargets]);
  const outstanding = resolved.filter(r => r.tasks.length);
  useLayoutEffect(() => {
    if (materialJump.current === activeDraftId) {
      materialJump.current = null;
      focusMaterialPanel(materialPanel.current);
    } else if (materialPanel.current && (outstanding.length || !materials || materialError)) {
      materialPanel.current.open = true;
    }
  }, [activeDraftId, mode, outstanding.length, materials, materialError]);
  const availableMaterials = resolved.flatMap(r=>r.item && !r.item.has_unknown_fields && r.item.kind !== 'scroll' ? [r.item] : []);
  const unlockedMaterials = availableMaterials.filter(i=>!i.locked);
  const storedMaterials = availableMaterials.filter(i=>i.location === 'storehouse' && i.kind !== 'soul_core');
  const writeMaterials = (next:MaterialPlan[]) => {
    if (!saveScope || !materials || !saveMaterials(saveScope,next)) {
      setMaterialError('备料未保存，请检查本地存储。');
      return false;
    }
    setMaterials(next);
    setMaterialError('');
    return true;
  };
  const reservedMaterials = useMemo(()=>new Map(allTargets.flatMap(r=>r.item && !r.conflict ? [[r.target.key,r.target] as const] : [])),[allTargets]);
  const [plannerItem, setPlannerItem] = useState<InventoryItem | null>(null);

  // Slot Item Picker dialog target & scroll reveal state
  const [pickerTarget, setPickerTarget] = useState<PickerTarget | null>(null);
  const [revealedScrollKeys, setRevealedScrollKeys] = useState<Record<string, boolean>>({});

  const isScrollUnrevealed = (it: InventoryItem) =>
    it.kind === 'scroll' && it.scroll_unlocked === false;
  const isScrollEffectsVisible = useCallback((it: InventoryItem) =>
    !isScrollUnrevealed(it) || Boolean(revealedScrollKeys[scrollStableKey(it)]), [revealedScrollKeys]);
  const toggleScrollReveal = (it: InventoryItem) => {
    const key = scrollStableKey(it);
    setRevealedScrollKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const activeDraft = useMemo(() => {
    const draft = activePlan?.draft;
    if (!draft || !character) return draft;
    return withMinimumAttributes(draft, minimums);
  }, [activePlan, character, minimums]);
  const activeNative = nativeSets.find((s) => s.index === activeNativeIdx) ?? nativeSets[0] ?? null;
  useEffect(() => {
    if (!activeNative) setMode('draft');
    else if (activeNative.index !== activeNativeIdx) setActiveNativeIdx(activeNative.index);
  }, [activeNative, activeNativeIdx]);

  const { itemByUid, scrollByKey } = useMemo(
    () => indexDraftItems(activeDraft?.identities, items),
    [items, activeDraft?.identities],
  );

  const [inspectedKey, setInspectedKey] = useState<number | string | null>(null);
  const inspectedItem = typeof inspectedKey === 'string' ? scrollByKey.get(inspectedKey)
    : inspectedKey === null ? undefined : itemByUid.get(inspectedKey);

  const updateSession = (next: BuildLibrary) => {
    setSolverUpdated(false);
    setLibrary(next);
    onSessionLibraryChange?.(next);
  };

  const selectDraft = (id: string, showMaterials = false) => {
    if (id === activeDraftId) {
      if (showMaterials) focusMaterialPanel(materialPanel.current);
      return;
    }
    // 切换方案后清单会重新挂载，等新方案渲染完成再定位。
    materialJump.current = showMaterials ? id : null;
    updateSession({ plans, activeId: id });
  };

  // Failed edits stay in memory, while the last saved version remains protected on disk.
  const persistSaved = (next: BuildLibrary, keepEdits = false) => {
    const saved = { activeId: next.activeId, plans: next.plans.map(({draft}) => ({draft, saved: draft})) };
    const ok = saveBuildLibrary(saved, saveScope);
    if (!ok && !keepEdits) {
      setOperationError('本地存储写入失败，本次操作未生效。请检查存储空间后再试。');
      return;
    }
    setOperationError('');
    onPendingDraftChange(!ok);
    if (ok) updateSession(saved);
    else if (keepEdits) updateSession(next);
    return ok;
  };

  const replaceActive = (replacement: BuildPlan) =>
    plans.map((plan) => plan === activePlan ? replacement : plan);

  const updateActiveDraft = (
    updater: (d: BuildDraft) => BuildDraft, selected?: InventoryItem | null,
    result?: Omit<Recommendation, 'draft'> & {action: SolverAction},
  ) => {
    let draft = { ...updater(activePlan.draft), updatedAt: Date.now() };
    if (selected) draft.identities = { ...draft.identities, [draftItemKey(selected)]: itemIdentity(selected) };
    if (result) draft.targets = { ...draft.targets, [result.style]: result.plan.items };
    draft = retainTargets(draft);
    if (result?.action === 'compare') {
      setComparison({...result, draft: withMinimumAttributes(draft, minimums)});
      return;
    }
    if (result?.action === 'copy') {
      addPlan(copyDraft(draft, result.plan.name));
      return;
    }
    const saved = persistSaved({ plans: replaceActive({ ...activePlan, draft }), activeId: draft.id }, true);
    if (saved && result) setSolverUpdated(true);
  };

  const addPlan = (draft: BuildDraft) => {
    const other = plans.filter(p => p.saved || saveFailed);
    persistSaved({ plans: [{ draft, saved: null }, ...other], activeId: draft.id }, true);
    setMode('draft');
  };

  const handleApplySolverSolution = (
    targetStyle: SolverStyle,
    solution: SolverSolution,
    plan: MaterialPlan, action: SolverAction,
  ) => {
    updateActiveDraft((d) => {
      const nextStyle: Partial<Record<EquipSlotKey, number>> = {};
      const nextIdentities = { ...d.identities };
      for (const s of STYLE_EQUIP_SLOTS) {
        const it = solution.slots[s.key];
        if (it) {
          nextStyle[s.key] = it.uid;
          nextIdentities[draftItemKey(it)] = itemIdentity(it);
        }
      }
      const cores = {...d.soulCores};
      for (const key of ['yang_1','yang_2'] as const) {
        const core = solution.cores[key];
        if (!core) continue;
        cores[key] = core.uid;
        nextIdentities[draftItemKey(core)] = itemIdentity(core);
      }
      const nextScroll = solution.slots.scroll ?? null;
      const scrollKey = nextScroll ? scrollStableKey(nextScroll) : null;
      if (nextScroll) {
        nextIdentities[draftItemKey(nextScroll)] = itemIdentity(nextScroll);
      }
      return {
        ...applyYangCores(d, cores, new Map(items.filter(i => i.kind !== 'scroll').map(i=>[i.uid,i]))),
        [targetStyle]: nextStyle,
        [targetStyle === 'samurai' ? 'samuraiScrollKey' : 'ninjaScrollKey']: scrollKey,
        attributes: solution.remainingPoints != null ? { ...solution.neededAttributes } : d.attributes,
        identities: nextIdentities,
      };
    }, null, { style: targetStyle, plan, action, solution });
    if (action === 'compare') return;
    setMode('draft');
    setEditorTab(solution.remainingPoints ? 'attributes' : targetStyle);
  };

  const handleApplyStatCapBuild = (
    targetStyle: SolverStyle,
    build: import('../types').StatCapBuildResult,
    plan: MaterialPlan, action: SolverAction,
    primaryStat: string,
    recommendedGuardianSpiritId?: number | null,
  ) => {
    const allItemsByUid = new Map<number, InventoryItem>();
    const allScrollsByKey = new Map<string, InventoryItem>();
    for (const it of items) {
      if (it.kind === 'scroll') allScrollsByKey.set(scrollStableKey(it), it);
      else allItemsByUid.set(it.uid, it);
    }
    const mapEquipSlotKey = (key: string): EquipSlotKey | null => {
      switch (key) {
        case 'main_weapon':
        case 'sub_weapon':
        case 'ranged':
        case 'head':
        case 'arms':
        case 'legs':
        case 'feet':
          return key;
        case 'body':
        case 'chest':
          return 'chest';
        case 'accessory_1':
        case 'acc_1':
          return 'acc_1';
        case 'accessory_2':
        case 'acc_2':
          return 'acc_2';
        default:
          return null;
      }
    };
    if (build.slots.some(slot => {
      if (slot.item_id == null && slot.item_uid == null && !slot.scroll_stable_key) return false;
      if (slot.slot_key === 'scroll') {
        return !slot.scroll_stable_key || allScrollsByKey.get(slot.scroll_stable_key)?.item_id !== slot.item_id;
      }
      const it = slot.item_uid != null && allItemsByUid.get(slot.item_uid);
      if (!it || it.item_id !== slot.item_id) return true;
      if (slot.slot_key === 'yang_1' || slot.slot_key === 'yang_2') return it.kind !== 'soul_core';
      const key = mapEquipSlotKey(slot.slot_key);
      return !key || !itemFitsEquipSlot(it, key) || !matchesStyle(getItemStyle(it), targetStyle);
    })) {
      setOperationError('求解结果与当前库存不符，请重新计算。原方案已保留。');
      return;
    }
    const gsList = character?.guardian_spirits ?? [];
    const canApplyGs =
      recommendedGuardianSpiritId != null &&
      (gsList.length === 0 ||
        gsList.some((g) => g.save_id === recommendedGuardianSpiritId && g.unlocked));
    updateActiveDraft((d) => {
      const nextStyle: Partial<Record<EquipSlotKey, number>> = {};
      const nextSoulCores: BuildDraft['soulCores'] = {};
      const nextIdentities = { ...d.identities };
      let scrollKey: string | null =
        d[targetStyle === 'samurai' ? 'samuraiScrollKey' : 'ninjaScrollKey'];
      for (const slot of build.slots) {
        if (slot.slot_key === 'scroll') {
          const sc = slot.scroll_stable_key ? allScrollsByKey.get(slot.scroll_stable_key) : undefined;
          scrollKey = sc ? scrollStableKey(sc) : null;
          if (sc) nextIdentities[draftItemKey(sc)] = itemIdentity(sc);
          continue;
        }
        if (slot.slot_key === 'yang_1' || slot.slot_key === 'yang_2') {
          const core = slot.item_uid != null ? allItemsByUid.get(slot.item_uid) : undefined;
          if (core) {
            nextSoulCores[slot.slot_key] = core.uid;
            nextIdentities[draftItemKey(core)] = itemIdentity(core);
          }
          continue;
        }
        const mappedKey = mapEquipSlotKey(slot.slot_key);
        const eq = mappedKey && slot.item_uid != null ? allItemsByUid.get(slot.item_uid) : undefined;
        if (mappedKey && eq) {
          nextStyle[mappedKey] = eq.uid;
          nextIdentities[draftItemKey(eq)] = itemIdentity(eq);
        }
      }
      const gsField = targetStyle === 'samurai' ? 'samuraiGuardianSpiritId' : 'ninjaGuardianSpiritId';
      return {
        ...applyYangCores(d, nextSoulCores, allItemsByUid),
        [targetStyle]: nextStyle,
        [targetStyle === 'samurai' ? 'samuraiScrollKey' : 'ninjaScrollKey']: scrollKey,
        ...(canApplyGs ? { [gsField]: recommendedGuardianSpiritId } : {}),
        identities: nextIdentities,
      };
    }, null, { style: targetStyle, plan, action, build, primaryStat });
    if (action === 'compare') return;
    setMode('draft');
    setEditorTab(targetStyle);
  };

  const handleNewEmptyDraft = () => {
    const draft = createEmptyDraft(`配装方案 ${plans.length + 1}`);
    if (character && maxCharLevel != null) {
      draft.attributes = defaultAttributes(character.attributes);
      draft.levelLimit = maxCharLevel;
    }
    addPlan(draft);
  };

  const currentEquipment = useCallback(() => {
    const draft = createDraftFromCurrentEquipped(items, nativeSets, currentShortcuts);
    if (character && maxCharLevel != null) {
      draft.attributes = defaultAttributes(character.attributes);
      draft.levelLimit = maxCharLevel;
      draft.samuraiGuardianSpiritId = character.samurai_guardian_spirit_id ?? null;
      draft.ninjaGuardianSpiritId = character.ninja_guardian_spirit_id ?? null;
    }
    return draft;
  }, [items, nativeSets, currentShortcuts, character, maxCharLevel]);

  const handleImportCurrentEquipped = () => {
    if (hasSaveLoaded) addPlan(currentEquipment());
  };

  const handleCopyNativeToDraft = (ns: NativeEquipmentSet) => {
    const draft = createDraftFromNativeSet(ns, items, suggestCopyName(ns.name, plans));
    if (maxCharLevel != null) draft.levelLimit = maxCharLevel;
    setShortcutPage(0);
    addPlan(draft);
  };

  const handleDeleteDraft = (id: string) => {
    const rest = plans.filter(({ draft }) => draft.id !== id);
    if (!rest.length) rest.push({ draft: createEmptyDraft('我的配装方案'), saved: null });
    const next = { plans: rest, activeId: activeDraftId === id ? rest[0].draft.id : activeDraftId };
    persistSaved(next);
  };

  // Resolve equipped items for active draft
  const draftResolved = useMemo(() => {
    if (!activeDraft) {
      return {
        samuraiItems: [] as InventoryItem[],
        ninjaItems: [] as InventoryItem[],
        samuraiScroll: null as InventoryItem | null,
        ninjaScroll: null as InventoryItem | null,
        soulCoreItems: [] as InventoryItem[],
        allUniqueItems: [] as InventoryItem[],
        missingRefs: 0,
        usedUids: new Set<number>(),
      };
    }
    const samuraiItems: InventoryItem[] = [];
    const ninjaItems: InventoryItem[] = [];
    const soulCoreItems: InventoryItem[] = [];
    let missingRefs = 0;
    const uniqueMap = new Map<number, InventoryItem>();
    const usedUids = new Set<number>();

    for (const s of STYLE_EQUIP_SLOTS) {
      const uid = activeDraft.samurai[s.key];
      if (uid != null) {
        usedUids.add(uid);
        const it = itemByUid.get(uid);
        if (it) {
          samuraiItems.push(it);
          uniqueMap.set(it.uid, it);
        } else {
          missingRefs++;
        }
      }
    }
    for (const s of STYLE_EQUIP_SLOTS) {
      const uid = activeDraft.ninja[s.key];
      if (uid != null) {
        usedUids.add(uid);
        const it = itemByUid.get(uid);
        if (it) {
          ninjaItems.push(it);
          uniqueMap.set(it.uid, it);
        } else {
          missingRefs++;
        }
      }
    }
    for (const s of SOUL_CORE_SLOTS) {
      const uid = activeDraft.soulCores[s.key];
      if (uid != null) {
        usedUids.add(uid);
        const it = itemByUid.get(uid);
        if (it) {
          soulCoreItems.push(it);
          uniqueMap.set(it.uid, it);
        } else {
          missingRefs++;
        }
      }
    }
    const samuraiScroll = activeDraft.samuraiScrollKey
      ? scrollByKey.get(activeDraft.samuraiScrollKey) ?? null
      : null;
    const ninjaScroll = activeDraft.ninjaScrollKey
      ? scrollByKey.get(activeDraft.ninjaScrollKey) ?? null
      : null;
    if (activeDraft.samuraiScrollKey && !samuraiScroll) missingRefs++;
    if (activeDraft.ninjaScrollKey && !ninjaScroll) missingRefs++;

    return {
      samuraiItems,
      ninjaItems,
      samuraiScroll,
      ninjaScroll,
      soulCoreItems,
      allUniqueItems: Array.from(uniqueMap.values()),
      missingRefs,
      usedUids,
    };
  }, [activeDraft, itemByUid, scrollByKey]);

  const samuraiSets = useMemo(
    () =>
      activeDraft
        ? computeDraftActiveSets(
            draftResolved.samuraiItems, draftResolved.samuraiScroll, codex?.sets ?? [], activeDraft.attributes,
          )
        : { hasMinusOne: false, sets: [], inactiveItems: [] },
    [draftResolved.samuraiItems, draftResolved.samuraiScroll, codex?.sets, activeDraft],
  );
  const ninjaSets = useMemo(
    () =>
      activeDraft
        ? computeDraftActiveSets(
            draftResolved.ninjaItems, draftResolved.ninjaScroll, codex?.sets ?? [], activeDraft.attributes,
          )
        : { hasMinusOne: false, sets: [], inactiveItems: [] },
    [draftResolved.ninjaItems, draftResolved.ninjaScroll, codex?.sets, activeDraft],
  );

  const samuraiEffectsCount = useMemo(() => {
    if (!activeDraft) return 0;
    return aggregateBuildEffects({
      style: 'samurai',
      weaponHand: 'main_weapon',
      draft: activeDraft,
      itemByUid,
      scroll: draftResolved.samuraiScroll,
      activeSets: samuraiSets.sets,
      codexEffects: codex?.effects ?? [],
    }).entries.length;
  }, [activeDraft, itemByUid, draftResolved.samuraiScroll, samuraiSets.sets, codex?.effects]);

  const ninjaEffectsCount = useMemo(() => {
    if (!activeDraft) return 0;
    return aggregateBuildEffects({
      style: 'ninja',
      weaponHand: 'main_weapon',
      draft: activeDraft,
      itemByUid,
      scroll: draftResolved.ninjaScroll,
      activeSets: ninjaSets.sets,
      codexEffects: codex?.effects ?? [],
    }).entries.length;
  }, [activeDraft, itemByUid, draftResolved.ninjaScroll, ninjaSets.sets, codex?.effects]);

  // Full list of items currently NOT meeting attribute requirements across Samurai & Ninja
  const allUnmetEntries = useMemo(() => {
    if (!activeDraft) return [];
    const out: { styleLabel: string; item: InventoryItem; unmet: ReturnType<typeof getUnmetStatReqs> }[] = [];
    for (const it of draftResolved.samuraiItems) {
      const unmet = getUnmetStatReqs(it, activeDraft.attributes);
      if (unmet.length > 0) out.push({ styleLabel: '武士', item: it, unmet });
    }
    for (const it of draftResolved.ninjaItems) {
      const unmet = getUnmetStatReqs(it, activeDraft.attributes);
      if (unmet.length > 0) out.push({ styleLabel: '忍者', item: it, unmet });
    }
    return out;
  }, [activeDraft, draftResolved.samuraiItems, draftResolved.ninjaItems]);

  const draftInventoryStats = useMemo(() => {
    let inBackpack = 0;
    let inStorehouse = 0;
    const unlocked: InventoryItem[] = [];
    const storehouseGear: InventoryItem[] = [];
    for (const it of draftResolved.allUniqueItems) {
      if (it.location === 'backpack') inBackpack++;
      else if (it.location === 'storehouse') {
        inStorehouse++;
        if (!it.has_unknown_fields && it.kind !== 'soul_core' && it.kind !== 'scroll') storehouseGear.push(it);
      }
      if (!it.locked && !it.has_unknown_fields && it.kind !== 'scroll') unlocked.push(it);
    }
    return { inBackpack, inStorehouse, unlocked, storehouseGear };
  }, [draftResolved.allUniqueItems]);

  const canMoveDraftGear = canTransfer && draftInventoryStats.storehouseGear.length > 0;

  const shortcutOptions = useMemo<SelectOption<string>[]>(() => {
    const talismans = activeTalismans(activeDraft?.soulCores ?? {}, itemByUid);
    const common = [
      '护灵招来符', '替身术卷轴', '猫步术卷轴', '透波术卷轴', '刚力丹', '御神水',
      '手里剑', '苦无', '火药弹', '焙烙弹', '神篱之木',
    ];
    const names = new Set(['仙药', ...talismans.keys(), ...common]);
    for (const name of codex?.consumables ?? []) {
      if (name && !requiresSoulCore(name)) names.add(name);
    }
    return Array.from(names, (name) => {
      const core = talismans.get(name);
      if (core) {
        const hint = name.startsWith('使役符·') ? '使役符' : '阴阳符';
        return { value: name, label: name, hint, keywords: [hint, core] };
      }
      const hint = /卷轴$|手里剑|苦无|弹|撒菱|埋火/.test(name) ? '忍术' : '道具';
      return { value: name, label: name, hint, keywords: [hint] };
    });
  }, [activeDraft?.soulCores, itemByUid, codex?.consumables]);

  const getItemStyle = useEquipmentStyle(items, nativeSets);

  const openPicker = (target: PickerTarget) => {
    setPickerTarget(target);
  };

  const assignPickedItem = (it: InventoryItem | null) => {
    if (!pickerTarget || !activeDraft) return;
    if (pickerTarget.kind === 'equip') {
      const equipMap = it ? new Map(itemByUid).set(it.uid, it) : itemByUid;
      updateActiveDraft(
        (d) => assignEquipSlot(d, pickerTarget.style, pickerTarget.slot, it, equipMap),
        it,
      );
    } else if (pickerTarget.kind === 'scroll') {
      const key = it ? scrollStableKey(it) : null;
      updateActiveDraft((d) =>
        pickerTarget.style === 'samurai'
          ? { ...d, samuraiScrollKey: key }
          : { ...d, ninjaScrollKey: key },
        it,
      );
    } else {
      const cores = it ? new Map(itemByUid).set(it.uid, it) : itemByUid;
      updateActiveDraft((d) => changeSoulCore(d, pickerTarget.slot, it, cores), it);
    }
    setPickerTarget(null);
  };

  const renderSlotCard = (
    slotLabel: string,
    item: InventoryItem | null,
    missingRef: boolean,
    onPick: () => void,
    onClear: () => void,
    soulSlot?: SoulCoreSlotKey,
  ) => {
    const unmet = item && activeDraft ? getUnmetStatReqs(item, activeDraft.attributes) : [];
    const reqsSummary = item ? getItemStatReqsSummary(item) : [];
    const inactive = unmet.length > 0;

    return (
      <div
        className={`build-slot-card ${item ? `r-${Math.min(5, item.rarity)}` : ''}`}
        data-inactive={inactive ? 'true' : undefined}
        onClick={onPick}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onPick();
          }
        }}
      >
        <div className="build-slot-head">
          <div className="build-slot-meta">
            <span
              className="build-slot-label"
              title={reqsSummary.length > 0 ? `属性要求：${reqsSummary.map((r) => `${r.name} ${r.required}`).join(' / ')}` : undefined}
            >
              {slotLabel}
            </span>
            {inactive && (
              <Badge
                tone="danger"
                title={`属性未达标，套装与词条未生效（需 ${reqsSummary.map(r => `${r.name} ${r.required}`).join(' / ')}）`}
              >
                <AlertTriangle size={10} /> 缺 {unmet.map((u) => `${u.name}${u.missing}`).join('/')}
              </Badge>
            )}
            {item && !inactive && item.location === 'storehouse' && (
              <Badge tone="neutral" title="当前位于仓库，写入前建议移入背包">
                仓库
              </Badge>
            )}
          </div>
          {(item || missingRef) && (
            <div className="build-slot-actions">
              {item && (
                <Button
                  size="xs"
                  variant="ghost"
                  aria-label={`查看${item.name}的全部词条`}
                  aria-haspopup="dialog"
                  onClick={e => {
                    e.stopPropagation();
                    setInspectedKey(item.kind === 'scroll' ? scrollStableKey(item) : item.uid);
                  }}
                >
                  词条
                </Button>
              )}
              {item &&
                (item.kind === 'scroll' ||
                  item.kind === 'soul_core' ||
                  item.kind === 'melee_weapon' ||
                  item.kind === 'ranged_weapon' ||
                  item.kind === 'armor' ||
                  item.kind === 'accessory') && (
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={!canPlan(item.kind)}
                    title={
                      item.kind === 'scroll'
                        ? '规划绘卷洗词条最优路径'
                        : item.kind === 'soul_core'
                          ? '规划魂核洗词条最优路径'
                          : '查看锻造铺洗恩宠路径与可加工词条'
                    }
                    onClick={e => {
                      e.stopPropagation();
                      setPlannerItem(item);
                    }}
                  >
                    <Sparkles size={11} />
                    {item.kind === 'scroll'
                      ? '洗词条'
                      : item.kind === 'soul_core'
                        ? '洗词条'
                        : item.grace_name && item.kind !== 'accessory'
                          ? '洗恩宠'
                          : '加工'}
                  </Button>
                )}
              <Button
                size="xs"
                variant="danger-ghost"
                iconOnly
                aria-label={`卸下 ${slotLabel}`}
                title={`卸下 ${slotLabel}`}
                onClick={e => {
                  e.stopPropagation();
                  onClear();
                }}
              >
                <X size={12} />
              </Button>
            </div>
          )}
        </div>

        {item ? (() => {
          const unrevealedScroll = isScrollUnrevealed(item);
          const scrollVisible = isScrollEffectsVisible(item);
          const toughness = item.kind === 'armor' && armorToughnessLabel(item);
          return (
          <>
            <div className="item-name-group" style={{ opacity: inactive ? 0.65 : 1 }}>
              <span title={item.name} className={`item-name r-text-${Math.min(5, item.rarity)}`}>{item.name}</span>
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
                    toggleScrollReveal(item);
                  }}
                >
                  {scrollVisible ? <EyeOff size={13} /> : <Eye size={13} />}
                </Button>
              )}
              <div className="build-slot-stats" data-armor={toughness ? true : undefined}>
                <span>Lv.{item.level}{item.plus_value > 0 ? ` (+${item.plus_value})` : ''}</span>
                {toughness && <span title="基础坚忍度及词条加成">{toughness}</span>}
              </div>
              {unrevealedScroll && (
                <Badge tone="neutral">
                  未解锁
                </Badge>
              )}
              {item.scroll_remaining_attempts != null && (
                <Badge tone={item.scroll_remaining_attempts === 0 ? 'warning' : 'neutral'}>
                  余 {item.scroll_remaining_attempts} 次
                </Badge>
              )}
            </div>
            <WeaponTraitRow item={item} />
            <ItemSummary
              variant="slot"
              soulSlot={soulSlot}
              item={item}
              visible={scrollVisible}
            />
          </>
          );
        })() : missingRef ? (
          <div style={{ fontSize: '0.79rem', color: 'var(--error)', display: 'flex', alignItems: 'center', gap: 5 }}>
            <AlertTriangle size={13} /> 物品缺失或身份未确认（点击重选）
          </div>
        ) : (
          <div className="build-slot-empty">
            {hasSaveLoaded ? `+ 点击挑选${slotLabel}` : '请先导入存档以挑选真实物品'}
          </div>
        )}
      </div>
    );
  };

  const renderSetActivationList = (
    prefix: string,
    title: string,
    result: { hasMinusOne: boolean; sets: ComputedSetActivation[]; inactiveItems: InventoryItem[] },
  ) => (
    <div className="section-block" style={{ marginTop: 0 }}>
      <div className="section-head">
        <span>{title}</span>
        {result.hasMinusOne && (
          <Badge tone="success">
            -1 生效
          </Badge>
        )}
      </div>
      {result.inactiveItems.length > 0 && (
        <div className="danger-box" style={{ padding: '0.45rem 0.6rem', marginBottom: '0.55rem', fontSize: '0.75rem' }}>
          <AlertTriangle size={11} style={{ verticalAlign: -1, marginRight: 4 }} />
          {result.inactiveItems.length} 件装备属性不达标，套装与词条均未生效
        </div>
      )}
      {result.sets.length === 0 ? (
        <div style={{ fontSize: '0.78rem', color: 'var(--subtle)' }}>暂未凑出套装或恩宠</div>
      ) : (
        <div style={{ display: 'grid', gap: '0.45rem' }}>
          {result.sets.map((st) => {
            const key = `${prefix}:${st.name}`;
            const isOpen = expandedSetKey === key;
            return (
              <div key={key} className="affix-set-expandable">
                <button
                  type="button"
                  className="affix-set-trigger"
                  aria-expanded={isOpen}
                  onClick={() => setExpandedSetKey(isOpen ? null : key)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                    {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <span
                      className={st.isGrace ? 'affix-grace' : 'affix-set'}
                      style={{ fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {st.displayName}
                    </span>
                  </div>
                  <Badge
                    tone={st.effectivePieces >= 2 ? 'success' : 'neutral'}
                    title={
                      result.hasMinusOne
                        ? `实际装备 ${st.equippedPieces} 件，所需装备数 -1，按 ${st.effectivePieces} 件生效`
                        : undefined
                    }
                  >
                    {st.effectivePieces} 件
                  </Badge>
                </button>
                {isOpen && st.def && (
                  <SetBonusTiers set={st.def} effectivePieces={st.effectivePieces} showEthereal={st.showEthereal} />
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  const shortcutFilledCount = activeDraft
    ? activeDraft.shortcuts.flat().filter((s) => Boolean(s && s.trim())).length
    : 0;
  const charLevel = activeDraft ? computeCharacterLevel(activeDraft.attributes) : 1;

  const usedPoints = activeDraft ? allocatedPoints(activeDraft.attributes) : 0;
  const levelLimit = maxCharLevel ?? activeDraft?.levelLimit ?? 500;
  const initialPoints = allocatedPoints(minimums);
  const [limitError, setLimitError] = useState('');
  useEffect(() => setLimitError(''), [activeDraftId]);
  const remaining = levelLimit - usedPoints;
  const samuraiFilledCount = activeDraft
    ? Object.keys(activeDraft.samurai).length + (activeDraft.samuraiScrollKey ? 1 : 0)
    : 0;
  const ninjaFilledCount = activeDraft
    ? Object.keys(activeDraft.ninja).length + (activeDraft.ninjaScrollKey ? 1 : 0)
    : 0;

  const buildNativeLoadout = (): NativeLoadout => {
    if (!activeDraft || !character) throw new Error('未能核实当前角色的属性与等级。');
    if (remaining < 0 || usedPoints < 1) throw new Error('请先将加点调整到当前可升级等级上限范围内。');
    if (draftResolved.missingRefs) throw new Error('方案引用的物品已缺失，请重新选择或清空对应槽位。');
    const reference = (item: InventoryItem | null | undefined) => {
      if (!item) return null;
      if (item.has_unknown_fields) throw new Error(`「${item.name}」含未识别字段，请重新选择或清空对应槽位。`);
      return { uid: item.uid, inv_index: item.inv_index, item_id: item.item_id };
    };
    const styleSlots = (style: 'samurai' | 'ninja', scroll: InventoryItem | null) => {
      if (scroll && !scroll.scroll_unlocked) throw new Error('未解锁的绘卷不能写入战斗准备。');
      const slots = STYLE_EQUIP_SLOTS.map(({ key, label }) => {
        const uid = activeDraft[style][key];
        if (uid == null) return null;
        const item = itemByUid.get(uid);
        if (!item || !itemFitsEquipSlot(item, key) || !matchesStyle(getItemStyle(item), style)) {
          throw new Error(`请检查${style === 'samurai' ? '武士' : '忍者'}的${label}及职业限制。`);
        }
        return reference(item);
      });
      return [...slots, reference(scroll)];
    };
    return {
      samurai: styleSlots('samurai', draftResolved.samuraiScroll),
      ninja: styleSlots('ninja', draftResolved.ninjaScroll),
      soul_cores: SOUL_CORE_SLOTS.map(({ key }) => {
        const uid = activeDraft.soulCores[key];
        return uid == null ? null : reference(itemByUid.get(uid));
      }),
      attributes: NIOH3_ATTRIBUTES.map(({ key }) => activeDraft.attributes[key]),
      shortcuts: activeDraft.shortcuts.map((page) => [...page]),
      samurai_guardian_spirit_id: activeDraft.samuraiGuardianSpiritId ?? null,
      ninja_guardian_spirit_id: activeDraft.ninjaGuardianSpiritId ?? null,
    };
  };

  const dialogProps = {
    sets: nativeSets, reserved, available,
    onStage: onStageNative, onClose: () => setNativeDialog(null),
  };

  if (!library) {
    return <div role="alert" className="danger-box">无法读取本地配装方案，已停止保存以保护原数据。请检查本地存储后重新进入工坊。</div>;
  }

  return (
    <div>
      <div className="page-header" style={{ marginBottom: '0.9rem' }}>
        <div className="cleanup-entry">
          <h1 style={{ margin: 0 }}>配装工坊</h1>
          {activeDraft && (
            <Button
              size="sm"
              disabled={!hasSaveLoaded}
              title={hasSaveLoaded ? '按目标恩宠 / 套装与负重从库存中自动配装' : '请先在工作台导入存档'}
              onClick={() => setSolverOpen(true)}
            >
              <Sparkles size={13} /> 智能配装
            </Button>
          )}
        </div>
        {mode === 'draft' && activeDraft && (
          <div className="draft-save">
            <span role="status" className={saveFailed ? 'draft-pending' : undefined}>
              {saveFailed ? '本地保存失败'
                : solverUpdated ? '已更新当前方案并保存到本地'
                : status === '已保存' ? '已自动保存到本地' : '修改后自动保存到本地'}
            </span>
            {saveFailed && <Button size="sm" onClick={() => persistSaved(library, true)}>重试保存</Button>}
            {saveScope && outstanding.length > 0 && (
              <Button size="sm" onClick={() => focusMaterialPanel(materialPanel.current)}>
                查看加工清单 · {outstanding.length} 件待处理
              </Button>
            )}
            <Button size="sm" onClick={() => setShowCompare(true)}>对比与分享</Button>
            <Button
              size="sm"
              variant={nativeWritable ? 'primary' : 'secondary'}
              disabled={!nativeWritable}
              title={nativeWritable ? '新增或覆盖游戏原生战斗准备' : '请先加载支持写入的存档'}
              onClick={() => setNativeDialog('save')}
            >
              暂存为战斗准备
            </Button>
          </div>
        )}
      </div>

      {removal && (
        <Dialog open hideCloseButton className="panel" ariaLabel="确认移除" onClose={() => setRemoval(null)}>
          <h2 id="workshop-remove-title">
            {removal.kind === 'draft' ? '删除本地方案' : '移除旧版备料'}「{removal.name || '未命名'}」？
          </h2>
          <div className="template-form">
            <div>
              {removal.kind === 'draft' && '该方案的加工目标也会删除。'}
              仅受它保护的物品将重新参与快速清理。
            </div>
            <small>不会删除游戏中的物品，也不会撤销已暂存的操作。</small>
            <div className="template-actions" data-air-density="default">
              <Button onClick={() => setRemoval(null)}>取消</Button>
              <Button
                variant="danger-soft"
                onClick={() => {
                  if (removal.kind === 'draft') handleDeleteDraft(removal.id);
                  else if (materials) writeMaterials(materials.filter(p => p.id !== removal.id));
                  setRemoval(null);
                }}
              >{removal.kind === 'draft' ? '确认删除' : '确认移除'}</Button>
            </div>
          </div>
        </Dialog>
      )}

      {importable.length > 0 && (
        <div className="import-banner">
          <span>检测到 {importable.length} 套旧版或离线保存的方案，可导入当前角色或直接清理旧记录。</span>
          <div style={{ display: 'flex', gap: '0.4rem', flexShrink: 0 }}>
            <Button
              size="sm"
              onClick={() => {
                persistSaved({
                  plans: [...importable, ...plans.filter(p => p.saved || saveFailed)],
                  activeId: importable[0].draft.id,
                });
                setMode('draft');
              }}
            >导入到本地方案 ({importable.length})</Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                if (clearLegacyBuilds()) setLegacyCleared(true);
              }}
            >清理旧记录</Button>
          </div>
        </div>
      )}
      {saveFailed && <div role="alert" className="danger-box">本地保存失败，请检查存储空间。重试成功前请勿刷新或关闭。</div>}
      {operationError && <div role="alert" className="danger-box">{operationError}</div>}
      {estimateFailed && <div role="alert" className="danger-box">加成仅本次有效，未能保存到本地。</div>}
      {showCompare && activeDraft && <LocalCompareDialog minimums={minimums} draft={activeDraft} plans={plans} items={items}
        codex={codex} spirits={character?.guardian_spirits} assumptions={assumptions} onClose={() => setShowCompare(false)} />}
      {nativeDialog === 'save' && activeDraft && (
        <NativeSetDialog {...dialogProps} mode="save" draftName={activeDraft.name} build={buildNativeLoadout} />
      )}
      {nativeDialog === 'rename' && activeNative && (
        <NativeSetDialog {...dialogProps} mode="rename" target={activeNative} />
      )}
      <div className="builds-workshop-grid">
        {/* Column 1: Drafts & Native Sets List */}
        <aside className="panel sticky-col workshop-sidebar">
          {nativeSets.length > 0 && (
            <SegmentedControl
              size="sm"
              className="workshop-sidebar-tabs"
              ariaLabel="方案来源切换"
              value={mode}
              onChange={setMode}
              options={[
                { value: 'draft', label: '本地方案 (' + plans.length + ')' },
                { value: 'native', label: '战斗准备 (' + nativeCount + '/' + NATIVE_SET_LIMIT + ')' },
              ]}
            />
          )}

          {mode === 'draft' && (
            <>
              {nativeSets.length === 0 && (
                <div className="section-head" style={{ marginBottom: '0.5rem' }}>
                  <span>
                    <Swords size={13} style={{ verticalAlign: -2, marginRight: 5 }} />
                    本地方案 ({plans.length})
                  </span>
                </div>
              )}
              <div className="workshop-sidebar-actions">
                <Button size="sm" title="新建空白配装方案" onClick={handleNewEmptyDraft}>
                  <Plus size={12} /> 新建方案
                </Button>
                <Button
                  size="sm"
                  disabled={!hasSaveLoaded}
                  onClick={handleImportCurrentEquipped}
                  title={hasSaveLoaded ? '导入当前存档的双风格装备、绘卷、阴阳箱魂核、属性与快捷栏' : '请先在工作台导入存档'}
                >
                  <Download size={12} /> 导入当前穿戴
                </Button>
              </div>

              <div className="plan-card-list">
                {plans.map((plan) => {
                  const d = plan.draft;
                  const state = planStatus(plan);
                  const isSel = mode === 'draft' && activeDraft?.id === d.id;
                  const eqCount =
                    Object.keys(d.samurai).length +
                    Object.keys(d.ninja).length +
                    (d.samuraiScrollKey ? 1 : 0) +
                    (d.ninjaScrollKey ? 1 : 0);
                  const pending = new Set(draftMaterials(d).flatMap(p => p.items.map(m => m.key + '/' + m.identity))
                    .filter(key => pendingKeys.has(key))).size;
                  const scCount = Object.keys(d.soulCores).length;
                  return (
                    <div
                      key={d.id}
                      className="tpl-card"
                      data-enabled={isSel ? 'true' : undefined}
                      style={{ cursor: 'pointer' }}
                      onClick={() => selectDraft(d.id)}
                    >
                      <div className="tpl-card-head">
                        <strong className="draft-name" title={d.name} style={{ color: isSel ? 'var(--accent)' : 'var(--text-strong)' }}>
                          {saveFailed && state !== '已保存' && <span className="draft-dot" role="img" title={state} aria-label={state} />}
                          {d.name || '未命名方案'}
                        </strong>
                        <div className="tpl-card-actions" onClick={(e) => e.stopPropagation()}>
                          <Button
                            size="xs"
                            variant="ghost"
                            iconOnly
                            aria-label="复制方案"
                            title="复制方案"
                            onClick={() => addPlan(copyDraft(d, suggestCopyName(d.name, plans)))}
                          >
                            <Copy size={11} />
                          </Button>
                          <Button
                            size="xs"
                            variant="danger-ghost"
                            iconOnly
                            aria-label="删除方案"
                            title="删除方案"
                            onClick={() => setRemoval({ kind: 'draft', id: d.id, name: d.name })}
                          >
                            <Trash2 size={11} />
                          </Button>
                        </div>
                      </div>
                      <div className="tpl-card-meta">
                        装备 {eqCount} · 魂核 {scCount} · Lv.{isSel ? charLevel : computeCharacterLevel(d.attributes)}
                      </div>
                      {pending > 0 && (saveScope ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          className="plan-card-materials"
                          aria-label={`${d.name || '未命名方案'}，${pending} 件待处理，查看清单`}
                          onClick={event => {
                            event.stopPropagation();
                            selectDraft(d.id, true);
                          }}
                        >
                          <Badge tone="warning">{pending} 件待处理</Badge>
                          <span>查看清单<ChevronRight size={12} aria-hidden="true" /></span>
                        </Button>
                      ) : (
                        <div className="tpl-card-meta">读取存档后可核对加工目标</div>
                      ))}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {nativeEdits.length > 0 && (
            <div className="section-block">
              <div className="section-head">已暂存的战斗准备 ({nativeEdits.length})</div>
              <div className="plan-card-list">
                {nativeEdits.map((edit) => (
                  <div className="tpl-card" key={edit.index}>
                    <div className="tpl-card-head">
                      <strong className="draft-name" title={edit.name}>{edit.name}</strong>
                      <Button
                        size="xs"
                        variant="danger-ghost"
                        title={`撤销槽位 #${edit.index + 1} 暂存`}
                        onClick={() => onUndoNative(edit.index)}
                      >
                        <Undo2 size={12} /> 撤销
                      </Button>
                    </div>
                    <div className="tpl-card-meta">
                      槽位 #{edit.index + 1} · {edit.action === 'create' ? '待新增' : edit.action === 'overwrite' ? '待覆盖' : '待重命名'}
                    </div>
                  </div>
                ))}
              </div>
              <div className="page-desc" style={{ marginTop: 6, fontSize: '0.74rem' }}>暂存保留当时的方案。修改后请撤销并重新暂存。</div>
            </div>
          )}

          {mode === 'native' && nativeSets.length > 0 && (
            <div className={nativeEdits.length > 0 ? 'section-block' : undefined}>
              <div className="section-head">
                <span>游戏原生战斗准备 ({nativeCount}/{NATIVE_SET_LIMIT})</span>
              </div>
              <div className="plan-card-list">
                {nativeSets.map((ns) => {
                  const isSel = mode === 'native' && activeNativeIdx === ns.index;
                  const markedDel = stagedDeleteNativeSetIndices.has(ns.index);
                  return (
                    <div
                      key={ns.index}
                      className="tpl-card"
                      data-enabled={isSel ? 'true' : undefined}
                      style={{ cursor: 'pointer', opacity: markedDel ? 0.6 : 1 }}
                      onClick={() => {
                        setActiveNativeIdx(ns.index);
                        setMode('native');
                      }}
                    >
                      <div className="tpl-card-head">
                        <strong
                          className="draft-name"
                          title={ns.name}
                          style={{
                            color: markedDel ? 'var(--error)' : isSel ? 'var(--accent)' : 'var(--text-strong)',
                            fontSize: '0.83rem',
                            textDecoration: markedDel ? 'line-through' : undefined,
                          }}
                        >
                          {ns.name}
                        </strong>
                        <div className="tpl-card-actions" onClick={(e) => e.stopPropagation()}>
                          {markedDel ? (
                            <Badge tone="danger">
                              待删除
                            </Badge>
                          ) : ns.write_issue ? (
                            <Badge tone="danger">{nativeWritable && ns.write_issue === 'attributes' ? '仅改名' : '只读'}</Badge>
                          ) : ns.missing_count > 0 ? (
                            <Badge tone="danger">
                              缺 {ns.missing_count}
                            </Badge>
                          ) : null}
                          <Button
                            size="xs"
                            variant={markedDel ? 'ghost' : 'danger-ghost'}
                            iconOnly
                            aria-label={markedDel ? '撤销删除此战斗准备' : '暂存删除此游戏原生战斗准备'}
                            disabled={!nativeWritable || edited.has(ns.index) || !!ns.write_issue}
                            title={
                              ns.write_issue ? '无法核对这套战斗准备，不能删除'
                                : markedDel && edited.has(ns.index) ? '请先撤销该槽位的新增方案'
                                : markedDel ? '撤销删除此战斗准备' : '暂存删除此游戏原生战斗准备'
                            }
                            onClick={() => onToggleDeleteNativeSet(ns.index)}
                          >
                            {markedDel ? <Undo2 size={11} /> : <Trash2 size={11} />}
                          </Button>
                        </div>
                      </div>
                      <div className="tpl-card-meta">
                        槽位 #{ns.index + 1} · 装备 {ns.items.length} · 魂核 {ns.soul_cores.length}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        {/* Column 2: Active Editor (or Native Set Preview) */}
        {mode === 'native' && activeNative ? (
          <NativeSetPreview
            nativeSet={activeNative}
            guardianSpirits={character?.guardian_spirits}
            markedDelete={stagedDeleteNativeSetIndices.has(activeNative.index)}
            nativeWritable={nativeWritable}
            reserved={reserved.has(activeNative.index)}
            edited={edited.has(activeNative.index)}
            onCopyToDraft={handleCopyNativeToDraft}
            onRename={() => setNativeDialog('rename')}
            onToggleDelete={onToggleDeleteNativeSet}
          />
        ) : activeDraft ? (
          <>
            <section className="panel build-editor">
              {/* Draft Name & Note Bar */}
              <div className="build-draft-header">
                <div className="build-name-field">
                  <Input
                    size="sm"
                    value={activeDraft.name}
                    maxLength={MAX_BUILD_NAME_LEN}
                    placeholder="方案名称"
                    rightSlot={
                      <span
                        className="build-name-count"
                        data-over={activeDraft.name.length > MAX_BUILD_NAME_LEN ? 'true' : undefined}
                        title={`配装名称最多 ${MAX_BUILD_NAME_LEN} 个字`}
                      >
                        {activeDraft.name.length}/{MAX_BUILD_NAME_LEN}
                      </span>
                    }
                    onChange={e => updateActiveDraft(d => ({ ...d, name: clampBuildName(e.target.value) }))}
                  />
                </div>
                <Input
                  size="sm"
                  containerClassName="build-note-field"
                  value={activeDraft.note}
                  placeholder="备注"
                  onChange={e => updateActiveDraft(d => ({ ...d, note: e.target.value }))}
                />
              </div>

              <Tabs
                size="sm"
                variant="segmented"
                className="workshop-editor-tabs"
                ariaLabel="配装编辑分区"
                value={editorTab}
                onChange={setEditorTab}
                items={[
                  { value: 'samurai', label: `武士 ${samuraiFilledCount}/11` },
                  { value: 'ninja', label: `忍者 ${ninjaFilledCount}/11` },
                  { value: 'soul_cores', label: `魂核 ${Object.keys(activeDraft.soulCores).length}/8` },
                  { value: 'shortcuts', label: `快捷键 ${shortcutFilledCount}/16` },
                  {
                    value: 'attributes',
                    label: `加点 Lv.${charLevel}${allUnmetEntries.length > 0 ? ` · 缺${allUnmetEntries.length}` : ''}`,
                  },
                ]}
              />

              {/* Tab 1 & 2: Samurai / Ninja Equipment (10 Gear Slots + 1 Scroll Slot) */}
              {(editorTab === 'samurai' || editorTab === 'ninja') && (
                <div className="build-slots-grid" role="tabpanel" aria-label={editorTab === 'samurai' ? '武士' : '忍者'}>
                  {STYLE_EQUIP_SLOTS.map((slot) => {
                    const uid = activeDraft[editorTab][slot.key];
                    const item = uid != null ? itemByUid.get(uid) ?? null : null;
                    return (
                      <div key={slot.key}>
                        {renderSlotCard(
                          slot.label,
                          item,
                          uid != null && !item,
                          () =>
                            openPicker({
                              kind: 'equip',
                              style: editorTab,
                              slot: slot.key,
                              label: `${editorTab === 'samurai' ? '武士' : '忍者'} · ${slot.label}`,
                            }),
                          () =>
                            updateActiveDraft((d) => {
                              const nextStyle = { ...d[editorTab] };
                              delete nextStyle[slot.key];
                              return { ...d, [editorTab]: nextStyle };
                            }),
                        )}
                      </div>
                    );
                  })}

                  {/* Scroll Slot right inside Equipment (matching in-game layout!) */}
                  <div style={{ gridColumn: '1 / -1' }}>
                    {renderSlotCard(
                      '绘卷',
                      editorTab === 'samurai' ? draftResolved.samuraiScroll : draftResolved.ninjaScroll,
                      Boolean(
                        (editorTab === 'samurai' ? activeDraft.samuraiScrollKey : activeDraft.ninjaScrollKey) &&
                          !(editorTab === 'samurai' ? draftResolved.samuraiScroll : draftResolved.ninjaScroll),
                      ),
                      () =>
                        openPicker({
                          kind: 'scroll',
                          style: editorTab,
                          label: `${editorTab === 'samurai' ? '武士' : '忍者'} · 绘卷`,
                        }),
                      () =>
                        updateActiveDraft((d) =>
                          editorTab === 'samurai'
                            ? { ...d, samuraiScrollKey: null }
                            : { ...d, ninjaScrollKey: null },
                        ),
                    )}
                  </div>

                  {/* Guardian Spirit Selector (from live save unlocked spirits) */}
                  {(character?.guardian_spirits?.length ?? 0) > 0 && (() => {
                    const allGs: GuardianSpiritState[] = character?.guardian_spirits ?? [];
                    const styleGs = allGs.filter(
                      (g) => g.unlocked && (g.style === editorTab || g.style === 'shared'),
                    );
                    const gsField =
                      editorTab === 'samurai' ? 'samuraiGuardianSpiritId' : 'ninjaGuardianSpiritId';
                    const currentGsId = activeDraft[gsField] ?? null;
                    const currentGs =
                      currentGsId != null ? allGs.find((g) => g.save_id === currentGsId) ?? null : null;
                    const gsOptions: SelectOption<string>[] = [
                      { value: '', label: '跟随基底 / 不修改守护灵' },
                      ...styleGs.map((g) => ({
                        value: String(g.save_id),
                        label: `${g.name} · Lv.${g.level}/${g.max_level}`,
                      })),
                    ];
                    return (
                      <div style={{ gridColumn: '1 / -1' }} className="build-slot-card">
                        <div className="build-slot-head" style={{ marginBottom: 6 }}>
                          <div className="build-slot-meta">
                            <span className="build-slot-label">
                              {editorTab === 'samurai' ? '武士守护灵' : '忍者守护灵'}
                            </span>
                            {currentGs && (
                              <Badge tone="accent">
                                Lv.{currentGs.level}/{currentGs.max_level}
                              </Badge>
                            )}
                          </div>
                          {currentGsId != null && (
                            <Button
                              size="xs"
                              variant="danger-ghost"
                              iconOnly
                              aria-label="卸下守护灵"
                              onClick={() => updateActiveDraft(d => ({ ...d, [gsField]: null }))}
                            >
                              <X size={12} />
                            </Button>
                          )}
                        </div>
                        <Select
                          label=""
                          value={currentGsId != null ? String(currentGsId) : ''}
                          options={gsOptions}
                          onChange={(val) =>
                            updateActiveDraft((d) => ({
                              ...d,
                              [gsField]: val ? Number(val) : null,
                            }))
                          }
                        />
                        {currentGs?.effects_summary && currentGs.effects_summary.length > 0 && (
                          <div
                            style={{
                              display: 'flex',
                              flexWrap: 'wrap',
                              gap: '4px 10px',
                              marginTop: 6,
                              fontSize: '0.75rem',
                              color: 'var(--muted)',
                            }}
                          >
                            {currentGs.effects_summary.map((eff, idx) => (
                              <span key={idx}>{eff}</span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Tab 3: Onmyo Box Soul Cores (Yang 2 + Yin 6) */}
              {editorTab === 'soul_cores' && (
                <div role="tabpanel" aria-label="魂核" style={{ display: 'grid', gap: '1rem' }}>
                  <p className="page-desc">{soulReferenceNote}</p>
                  {(['阳之座', '阴之座'] as const).map((group) => {
                    const slots = SOUL_CORE_SLOTS.filter((slot) => slot.group === group);
                    return (
                      <div key={group}>
                        <div className="section-head">
                          <span>{group}（{group === '阳之座' ? '使役符' : '阴阳符'} · {slots.length} 槽）</span>
                        </div>
                        <div className="build-slots-grid">
                          {slots.map((slot) => {
                            const uid = activeDraft.soulCores[slot.key];
                            const item = uid != null ? itemByUid.get(uid) ?? null : null;
                            return (
                              <div key={slot.key}>
                                {renderSlotCard(
                                  slot.label,
                                  item,
                                  uid != null && !item,
                                  () => openPicker({ kind: 'soul_core', slot: slot.key, label: slot.label }),
                                  () => updateActiveDraft((d) => changeSoulCore(d, slot.key, null, itemByUid)),
                                  slot.key,
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Tab 4: 4 × 4 Item Shortcut Bar (Item / Onmyo / Ninjutsu only, no count) */}
              {editorTab === 'shortcuts' && (
                <div role="tabpanel" aria-label="快捷键" style={{ display: 'grid', gap: '0.85rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <SegmentedControl
                      size="sm"
                      ariaLabel="快捷栏页码"
                      value={shortcutPage}
                      onChange={setShortcutPage}
                      options={[0, 1, 2, 3].map(value => ({ value, label: '快捷栏 ' + (value + 1) }))}
                    />

                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        updateActiveDraft(d => {
                          const next = d.shortcuts.map(row => [...row]);
                          next[shortcutPage] = [null, null, null, null];
                          return { ...d, shortcuts: next };
                        })
                      }
                    >
                      清空本页
                    </Button>
                  </div>

                  {hasSaveLoaded && !currentShortcuts && (
                    <p className="page-desc">未能确认存档中的快捷栏，可手动设置。</p>
                  )}
                  <div className="shortcut-grid">
                    {['上 (↑)', '右 (→)', '下 (↓)', '左 (←)'].map((dirLabel, slotIdx) => {
                      const val = activeDraft.shortcuts[shortcutPage]?.[slotIdx] ?? '';
                      return (
                        <div key={slotIdx} className="shortcut-slot-card">
                          <div className="build-slot-head">
                            <span className="build-slot-label">
                              快捷栏 {shortcutPage + 1} · {dirLabel}
                            </span>
                          </div>
                          <SearchableCombobox
                            key={`${activeDraft.id}-${shortcutPage}`}
                            selectionOnly
                            value={val}
                            options={shortcutOptions}
                            placeholder="搜索道具或术…"
                            emptyLabel="无匹配道具或术"
                            maxVisible={shortcutOptions.length}
                            onChange={(nextVal) =>
                              updateActiveDraft((d) => {
                                const next = d.shortcuts.map((row) => [...row]);
                                next[shortcutPage][slotIdx] = nextVal.trim() ? nextVal : null;
                                return { ...d, shortcuts: next };
                              })
                            }
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Tab 5: Nioh 3 7-Stat Character Attribute Planner (Draggable Sliders + Live Equipment Check, No Presets) */}
              {editorTab === 'attributes' && (
                <div role="tabpanel" aria-label="加点" style={{ display: 'grid', gap: '0.85rem' }}>
                  <div className="point-budget">
                    <div className="budget-line">
                      {character ? (
                        <>
                          <strong>当前存档 Lv.{character.level}</strong>
                          {maxCharLevel != null && maxCharLevel > character.level && (
                            <Badge
                              tone="success"
                              title={
                                character.amrita != null
                                  ? `持有精华 ${character.amrita.toLocaleString()}，最高可升至 Lv.${maxCharLevel}`
                                  : undefined
                              }
                            >
                              精华可升至 Lv.{maxCharLevel}
                            </Badge>
                          )}
                          <Button
                            size="sm"
                            onClick={() =>
                              updateActiveDraft(d => ({ ...d, attributes: defaultAttributes(character.attributes) }))
                            }
                          >
                            套用存档加点
                          </Button>
                        </>
                      ) : (
                        <label>
                          角色等级上限
                          <Input
                            size="sm"
                            key={`${activeDraft.id}-${levelLimit}`}
                            aria-label="角色等级上限"
                            type="number"
                            min={1}
                            max={NIOH3_ATTRIBUTES.length * 195}
                            defaultValue={levelLimit}
                            onFocus={e => e.target.select()}
                            onKeyDown={e => {
                              if (e.key === 'Enter') e.currentTarget.blur();
                            }}
                            onBlur={e => {
                              const input = e.currentTarget;
                              const level = input.valueAsNumber;
                              if (!input.value || !input.validity.valid || level < usedPoints) {
                                setLimitError(level < usedPoints ? '请先减少已分配点数或重置加点' : '请输入有效等级');
                                input.value = String(levelLimit);
                                return;
                              }
                              setLimitError('');
                              if (level !== levelLimit) updateActiveDraft(d => ({ ...d, levelLimit: level }));
                            }}
                          />
                          <span>手动设置</span>
                        </label>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={usedPoints === initialPoints}
                        onClick={() => {
                          setLimitError('');
                          updateActiveDraft(d => ({ ...d, attributes: minimums }));
                        }}
                      >
                        重置加点
                      </Button>
                    </div>
                    {character && (
                      <div className="budget-line">
                        <span>存档加点</span>
                        {NIOH3_ATTRIBUTES.map(({ key, index, name }) => (
                          <span key={key}>{name} {character.attributes[index]}</span>
                        ))}
                      </div>
                    )}
                    {!character && limitError && <span role="alert" data-error="true">{limitError}</span>}
                    <div className="budget-line" aria-live="polite">
                      <span>方案 Lv.{charLevel} / 上限 Lv.{levelLimit}</span>
                      {character && character.level < levelLimit && usedPoints <= character.level && (
                        <span>当前等级剩余 {character.level - usedPoints} 点</span>
                      )}
                      <strong data-error={remaining < 0}>
                        {remaining < 0 ? `超出 ${-remaining} 点，请减点或重置` : `${character && character.level < levelLimit ? '升至上限后' : ''}剩余 ${remaining} 点`}
                      </strong>
                    </div>
                  </div>
                  <div>
                    {allUnmetEntries.length === 0 && draftResolved.allUniqueItems.length > 0 ? (
                      <Badge tone="success">
                        <CheckCircle2 size={11} /> 当前加点满足全部已配装备属性要求
                      </Badge>
                    ) : allUnmetEntries.length > 0 && (
                      <Badge tone="danger">
                        <AlertTriangle size={11} /> {allUnmetEntries.length} 件装备属性不达标（未生效）
                      </Badge>
                    )}
                  </div>

                  {/* Live Unmet Equipment Warning Panel while dragging sliders */}
                  {allUnmetEntries.length > 0 && (() => {
                    const allItems = [...draftResolved.samuraiItems, ...draftResolved.ninjaItems];
                    const nextAttrs = { ...activeDraft.attributes };
                    let extraNeeded = 0;
                    for (const attr of NIOH3_ATTRIBUTES) {
                      const req = allItems.reduce((mx, it) => Math.max(mx, it.stat_reqs?.[attr.index] ?? 0), 0);
                      const target = Math.min(200, Math.max(nextAttrs[attr.key], req));
                      extraNeeded += target - nextAttrs[attr.key];
                      nextAttrs[attr.key] = target;
                    }
                    const canAutoFill = extraNeeded > 0 && extraNeeded <= remaining;
                    return (
                      <div className="danger-box" style={{ marginBottom: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                          <span style={{ fontWeight: 650 }}>
                            <AlertTriangle size={12} style={{ verticalAlign: -2, marginRight: 4 }} />
                            以下装备因属性点不足暂未生效（其特殊效果与套装件数不计入）：
                          </span>
                          <Button
                            size="sm"
                            variant={canAutoFill ? 'primary' : 'secondary'}
                            disabled={!canAutoFill}
                            title={
                              canAutoFill
                                ? '将所有欠缺属性一键加到装备最低达标线'
                                : `需补 ${extraNeeded} 点，当前剩余 ${Math.max(0, remaining)} 点不足`
                            }
                            onClick={() => {
                              setLimitError('');
                              updateActiveDraft(d => ({ ...d, attributes: nextAttrs }));
                            }}
                          >
                            {canAutoFill ? `一键补齐达标 (+${extraNeeded} 点)` : `需补 ${extraNeeded} 点（余点不足）`}
                          </Button>
                        </div>
                        {allUnmetEntries.map(({ styleLabel, item, unmet }) => (
                          <div key={`${styleLabel}-${item.uid}`} style={{ fontSize: '0.78rem', lineHeight: 1.6 }}>
                            • [{styleLabel}] <strong>{item.name}</strong> — 需{' '}
                            {getItemStatReqsSummary(item)
                              .map((r) => `${r.name} ${r.required}`)
                              .join(' / ')}{' '}
                            （当前缺{' '}
                            <strong>{unmet.map((u) => `${u.name} ${u.missing}`).join('、')}</strong>）
                          </div>
                        ))}
                      </div>
                    );
                  })()}

                  <div className="attr-list">
                    {NIOH3_ATTRIBUTES.map((attr) => {
                      const val = activeDraft.attributes[attr.key];
                      const min = minimums[attr.key];
                      const max = Math.min(200, val + Math.max(0, remaining));
                      const setVal = (nextVal: number) => {
                        const clamped = Math.max(min, Math.min(max, Math.round(nextVal)));
                        setLimitError('');
                        updateActiveDraft((d) => ({
                          ...d,
                          attributes: { ...activeDraft.attributes, [attr.key]: clamped },
                        }));
                      };
                      // Check if this specific attribute is currently causing any unmet item
                      const maxNeeded = [...draftResolved.samuraiItems, ...draftResolved.ninjaItems].reduce(
                        (mx, it) => Math.max(mx, it.stat_reqs?.[attr.index] ?? 0),
                        0,
                      );
                      const isShort = maxNeeded > 0 && val < maxNeeded;

                      return (
                        <div key={attr.key} className="attr-row" data-short={isShort ? 'true' : undefined}>
                          <div className="attr-name-badge">{attr.name}</div>
                          <div className="attr-details">
                            <div className="attr-effect">{attr.effect}</div>
                            <div className="attr-weapons">
                              {attr.weapons.map((weapon, i) => (
                                <span key={weapon}>{weapon}{i < attr.weapons.length - 1 && '、'}</span>
                              ))}
                            </div>
                            {isShort && (
                              <div className="attr-shortfall">
                                当前装备最低需 {attr.name} {maxNeeded}（缺 {maxNeeded - val}）
                              </div>
                            )}
                            <Slider
                              className="attr-slider"
                              min={min}
                              max={200}
                              value={val}
                              aria-label={`${attr.name}加点滑块`}
                              onChange={(e) => setVal(Number(e.target.value))}
                            />
                          </div>
                          <div className="attr-stepper">
                            <Button size="sm" disabled={val <= min} onClick={() => setVal(val - 10)}>
                              -10
                            </Button>
                            <Button size="sm" disabled={val <= min} onClick={() => setVal(val - 1)}>
                              -
                            </Button>
                            <AttributeInput
                              key={activeDraft.id}
                              name={attr.name}
                              min={min}
                              max={max}
                              value={val}
                              onChange={setVal}
                            />
                            <Button size="sm" disabled={val>= max} onClick={() => setVal(val + 1)}>
                              +
                            </Button>
                            <Button size="sm" disabled={val>= max} onClick={() => setVal(val + 10)}>
                              +10
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </section>

            {/* Column 3: Real-Time Build Summary & Staged-Write Integration */}
            <aside className="panel sticky-col">
              {(() => {
                const samGrowth = estimateGrowth({
                  ...assumptions,
                  draft: activeDraft,
                  style: 'samurai',
                  itemByUid,
                  scroll: draftResolved.samuraiScroll,
                  sets: samuraiSets.sets,
                });
                const ninGrowth = estimateGrowth({
                  ...assumptions,
                  draft: activeDraft,
                  style: 'ninja',
                  itemByUid,
                  scroll: draftResolved.ninjaScroll,
                  sets: ninjaSets.sets,
                });
                const rows = [
                  { key: 'samurai', label: '武士', g: samGrowth, load: loadStats(samGrowth.weight, samGrowth.limit, samGrowth.canReachAA) },
                  { key: 'ninja', label: '忍者', g: ninGrowth, load: loadStats(ninGrowth.weight, ninGrowth.limit, ninGrowth.canReachAA) },
                ] as const;
                const toughTone = (grade: string) =>
                  grade === 'AA' ? 'gold' : grade === 'A' ? 'accent' : grade === 'B' ? 'success' : 'warning';
                return (
                  <div className="section-block" style={{ marginTop: 0, paddingBottom: '0.8rem', borderBottom: '1px solid var(--line)', marginBottom: '0.8rem' }}>
                    <div className="section-head load-heading">
                      <span>敏捷与坚忍度</span>
                      <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>130 B · 260 A · 320 AA</span>
                    </div>
                    <details className="bs-options"><summary>配装加成 · {saveScope ? '随存档记住' : '本次有效'} {assumptions.powerSkill && '· 刚力之法'} {assumptions.clanToughness>0 && '· 武家 +' + assumptions.clanToughness}</summary>
                      <Checkbox
                        size="sm"
                        checked={assumptions.powerSkill}
                        onChange={checked => setAssumptions({ ...assumptions, powerSkill: checked })}
                        label="刚力之法 +10%"
                      />
                      <label>武家坚忍度（上杉） + <Input size="sm" type="number" min="0" max="99" value={assumptions.clanToughness || ''} placeholder="0"
                        onChange={e=>setAssumptions({...assumptions,clanToughness:Math.min(99,Math.max(0,Math.floor(+e.target.value)))})}/></label>
                    </details>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {rows.map(({ key, label, g, load }) => (
                        <div key={key} className="load-summary">
                          <strong>{label}</strong>
                          <span>
                            {load.ratio != null && load.agility
                              ? `负重 ${load.ratio.toFixed(1)}% (${load.agility}敏)`
                              : '负重 —'}
                          </span>
                          <Badge
                            tone={toughTone(g.toughnessGrade)}
                            className={g.toughnessGrade === 'AA' ? 'toughness-aa' : undefined}
                            title={`防具基础 ${g.toughnessBase} + 词条/套装 ${g.toughnessBonus}${g.toughness >= 320 && !g.canReachAA ? '（已达 320，需刚≥150 且刚之深奥解锁 AA 韧）' : ''}`}
                          >
                            坚忍 {g.toughness} ({g.toughnessGrade})
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
              {hasSaveLoaded && (
                <div className="section-block">
                  <div className="section-head">
                    <span>库存状态与联动</span>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--muted)', lineHeight: 1.65, marginBottom: 10 }}>
                    <div>
                      背包 <strong>{draftInventoryStats.inBackpack}</strong> 件 · 仓库{' '}
                      <strong>{draftInventoryStats.inStorehouse}</strong> 件 · 未锁{' '}
                      <strong>{draftInventoryStats.unlocked.length}</strong> 件
                    </div>
                    {draftResolved.missingRefs > 0 && (
                      <div style={{ color: 'var(--error)' }}>
                        有 {draftResolved.missingRefs} 件缺失或身份未确认，请重新选择
                      </div>
                    )}
                  </div>
                  <div style={{ display: 'grid', gap: 6 }}>
                    <Button
                      size="sm"
                      disabled={!canWriteLock || draftInventoryStats.unlocked.length === 0}
                      onClick={() => onStageLocks(draftInventoryStats.unlocked, true, activeDraft.name)}
                    >
                      <Lock size={12} /> 暂存锁定本套未锁装备 ({draftInventoryStats.unlocked.length})
                    </Button>
                    <Button
                      size="sm"
                      variant={canMoveDraftGear ? 'primary' : 'secondary'}
                      disabled={!canMoveDraftGear}
                      onClick={() => onStageTransfers(draftInventoryStats.storehouseGear, 'to_backpack')}
                    >
                      <ArrowRightLeft size={12} /> 暂存将仓库件移入背包 ({draftInventoryStats.storehouseGear.length})
                    </Button>
                  </div>
                </div>
              )}
              {saveScope && (!materials || materials.length > 0 || outstanding.length > 0) && <details ref={materialPanel} className="section-block material-panel" key={activeDraft.id}>
                <summary>加工目标 · {outstanding.length} 件待处理</summary>
                {!materials && <div role="alert">备料读取失败，清理解锁已停用。</div>}
                {materialError && <div role="alert">{materialError}</div>}
                <small>同件装备的要求已合并。{materials?.length ? '清单含旧版备料。' : ''}在游戏内完成加工后，刷新存档核对进度。</small>
                {materials?.map(p=><div className="material-row" key={p.id}>
                  <span>旧版备料 · {p.name} · {p.items.length} 件</span>
                  <Button size="sm" onClick={() => setRemoval({ kind: 'materials', id: p.id, name: p.name })}>移除</Button>
                </div>)}
                {!!materials?.length && <>
                  <Button
                    size="sm"
                    disabled={!canWriteLock || !unlockedMaterials.length}
                    onClick={() => onStageLocks(unlockedMaterials, true, '备料')}
                  >含旧清单 · 暂存补锁 {unlockedMaterials.length}</Button>
                  <Button
                    size="sm"
                    disabled={!canTransfer || !storedMaterials.length}
                    onClick={() => onStageTransfers(storedMaterials, 'to_backpack')}
                  >含旧清单 · 暂存移入背包 {storedMaterials.length}</Button>
                </>}
                {outstanding.map(({target,plans,item,tasks,conflict})=><div className="material-row" key={target.key + target.identity}>
                  <div title={plans.join('、')}>{target.name} {item && 'Lv.' + item.level + ' +' + item.plus_value}
                    {plans.length>1 && ' · 共用 ×' + plans.length}
                    <small>{tasks.join('、') || '已满足'} {item && item.kind !== 'scroll' && !item.locked && ' · 未锁'}</small>
                    {conflict && item && <small>同基底另有 {items.filter(other => other.kind === item.kind && other.item_id === item.item_id && !other.has_unknown_fields && !availableMaterials.includes(other)).length} 件，需重新配装核对。</small>}
                  </div>
                  {item && !conflict && tasks.length>0 && canPlan(item.kind) &&
                    <Button size="sm" onClick={()=>{setPlanning(target);setPlannerItem(item);}}>观星</Button>}
                </div>)}
              </details>}
              {editorTab === 'ninja'
                ? renderSetActivationList('nin', '忍者激活套装 / 恩宠', ninjaSets)
                : renderSetActivationList('sam', '武士激活套装 / 恩宠', samuraiSets)}
              <details key={editorTab === 'ninja' ? 'sam' : 'nin'} className="bs-options">
                <summary>{editorTab === 'ninja' ? '武士' : '忍者'}套装与恩宠 · {editorTab === 'ninja' ? samuraiSets.sets.length : ninjaSets.sets.length} 组</summary>
                {editorTab === 'ninja'
                  ? renderSetActivationList('sam', '武士激活套装 / 恩宠', samuraiSets)
                  : renderSetActivationList('nin', '忍者激活套装 / 恩宠', ninjaSets)}
              </details>

              <div className="section-block" style={{ marginTop: '0.85rem' }}>
                <Button
                  size="sm"
                  style={{ width: '100%', justifyContent: 'space-between' }}
                  disabled={samuraiEffectsCount === 0 && ninjaEffectsCount === 0}
                  onClick={() => setEffectsDialogOpen(true)}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <ListFilter size={13} />
                    特殊效果一览
                  </span>
                  <span style={{ fontSize: '0.74rem', color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
                    武 {samuraiEffectsCount} · 忍 {ninjaEffectsCount}
                  </span>
                </Button>
              </div>

              <div className="section-block">
                <div className="section-head">
                  <span>属性与快捷栏总览</span>
                  <Badge tone="accent">
                    Lv.{charLevel}
                  </Badge>
                </div>
                <div className="attr-mini-grid">
                  {NIOH3_ATTRIBUTES.map((a) => (
                    <div key={a.key} className="attr-mini-cell">
                      <span>{a.name}</span>
                      <strong>{activeDraft.attributes[a.key]}</strong>
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--muted)', marginTop: 8 }}>
                  已配置快捷栏：{shortcutFilledCount} / 16 格
                </div>
              </div>

            </aside>
          </>
        ) : null}
      </div>

      {/* Real-Inventory Slot Picker Dialog */}
      <BuildSlotPickerDialog
        target={pickerTarget}
        assumptions={assumptions}
        hasSaveLoaded={hasSaveLoaded}
        items={items}
        codex={codex}
        activeDraft={activeDraft}
        itemByUid={itemByUid}
        samuraiScroll={draftResolved.samuraiScroll}
        ninjaScroll={draftResolved.ninjaScroll}
        getItemStyle={getItemStyle}
        isScrollUnrevealed={isScrollUnrevealed}
        isScrollEffectsVisible={isScrollEffectsVisible}
        toggleScrollReveal={toggleScrollReveal}
        onAssign={assignPickedItem}
        onClose={() => setPickerTarget(null)}
      />
      {inspectedItem && (
        <EquipmentEffectsDialog
          item={inspectedItem}
          visible={isScrollEffectsVisible(inspectedItem)}
          onClose={() => setInspectedKey(null)}
        />
      )}
      {activeDraft && (
        <BuildSolverDialog
          open={solverOpen}
          initialStyle={editorTab === 'ninja' ? 'ninja' : 'samurai'}
          items={items}
          codex={codex}
          activeDraft={activeDraft}
          itemByUid={itemByUid}
          scrollByKey={scrollByKey}
          budgetLevel={character?.level ?? levelLimit}
          minimums={minimums}
          canPlanEquipment={canPlan('equipment')}
          canPlanSoulCore={canPlan('soul_core')}
          canPlanScroll={canPlan('scroll')}
          getItemStyle={getItemStyle}
          assumptions={assumptions} onAssumptions={setAssumptions}
          reserved={reservedMaterials}
          onApply={handleApplySolverSolution}
          onApplyStatCap={handleApplyStatCapBuild}
          onClose={() => setSolverOpen(false)}
        />
      )}
      {comparison && activeDraft && (
        <RecommendationCompareDialog recommendation={comparison} equipped={currentEquipment}
          activeId={activeDraft.id} plans={plans} minimums={minimums} items={items} codex={codex}
          character={character} assumptions={assumptions} nativeSets={nativeSets} nativeEdits={nativeEdits}
          deletions={stagedDeleteNativeSetIndices} onClose={() => setComparison(undefined)} />
      )}
      {effectsDialogOpen && activeDraft && (
        <BuildEffectsDialog
          initialStyle={editorTab === 'ninja' ? 'ninja' : 'samurai'}
          draft={activeDraft}
          itemByUid={itemByUid}
          samuraiScroll={draftResolved.samuraiScroll}
          ninjaScroll={draftResolved.ninjaScroll}
          samuraiSets={samuraiSets.sets}
          ninjaSets={ninjaSets.sets}
          codexEffects={codex?.effects ?? []}
          onClose={() => setEffectsDialogOpen(false)}
        />
      )}
      {plannerItem?.kind === 'scroll' && canPlan('scroll') && (
        <ScrollPlannerDialog
          item={plannerItem}
          initialToughness={planning?.toughness}
          materialEffects={planning?.effects}
          allowReplaceToughness={planning?.allowReplaceToughness === true}
          protectBuild={!!planning}
          allowReplaceOtherUltimates={planning?.allowReplaceOtherUltimates === true}
          initialTargetPrefixes={planning ? [...(planning.ultimate ? [17193] : []), ...(planning.toughness ? [60609] : [])] : undefined}
          onClose={() => { setPlanning(undefined); setPlannerItem(null); }}
        />
      )}
      {plannerItem?.kind === 'soul_core' && canPlan('soul_core') && (
        <SoulCorePlannerDialog
          item={plannerItem}
          onClose={() => {setPlanning(undefined); setPlannerItem(null);}}
        />
      )}
      {plannerItem && canPlan(plannerItem.kind) &&
        (plannerItem.kind === 'melee_weapon' ||
          plannerItem.kind === 'ranged_weapon' ||
          plannerItem.kind === 'armor' ||
          plannerItem.kind === 'accessory') && (
          <EquipmentPlannerDialog
            item={plannerItem}
            initialTargetGraceName={planning?.grace !== plannerItem.grace_name ? planning?.grace : undefined}
            initialToughness={!!planning?.toughness && (!planning.grace || planning.grace === plannerItem.grace_name)}
            onClose={() => { setPlanning(undefined); setPlannerItem(null); }}
          />
        )}
    </div>
  );
}

interface AttributeInputProps {
  name: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}

const AttributeInput = ({ name, min, max, value, onChange }: AttributeInputProps) => {
  return (
    <InputNumber
      controls={false}
      size="sm"
      min={min}
      max={max}
      precision={0}
      aria-label={`${name}加点`}
      value={value}
      onFocus={(event) => event.target.select()}
      onChange={(next) => { if (next !== null) onChange(next); }}
    />
  );
};
