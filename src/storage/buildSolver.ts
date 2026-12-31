import { equipmentWeight } from '../data/armorWeights';
import type { InventoryItem, SetBonusDef, StyleKind } from '../types';
import {
  allocatedPoints,
  draftItemKey,
  NIOH3_ATTRIBUTES,
  STYLE_EQUIP_SLOTS,
  computeCharacterLevel,
  computeDraftActiveSets,
  getEtherealBonusCandidate,
  getUnmetStatReqs,
  itemFitsEquipSlot,
  type AttributeKey,
  type ComputedSetActivation,
  type EquipSlotKey,
} from './builds';
import {
  TOUGHNESS_PREFIX,
  ULTIMATE_STAMINA_PREFIX,
  armorTemperableToughnessBonus,
  baseWeightCapacity,
  itemAffixToughness,
  loadStats,
  toughnessGrade,
  type ToughnessGrade,
} from './growth';

export type SolverSlotKey = EquipSlotKey | 'scroll';
export type SolverStyle = 'samurai' | 'ninja';
export type SolverPriorityMode = 'ethereal' | 'stars';
export type AgilityTarget = 'any' | 'AA' | 'A' | 'B';
export type ToughnessTarget = 'any' | 'B' | 'A' | 'AA';
export type SolverLocation = 'all' | 'backpack';
export type StatConstraintMode = 'any' | 'fit_current';
export type SolverEnhancedArtMode = 'any' | 'has' | 'none';

export function minToughnessForTarget(target: ToughnessTarget | undefined): number | null {
  if (target === 'AA') return 320;
  if (target === 'A') return 260;
  if (target === 'B') return 130;
  return null;
}

export interface SolverSetTarget {
  setName: string;
  targetPieces: number;
  requireEthereal: boolean;
}

export interface SolverExtras {
  fixedEffect?: string;
  powerSkill?: boolean;
  clanToughness?: number;
  swapCores?: boolean;
  scrollTemper?: boolean;
  immediate?: boolean;
  bases?: Partial<Record<EquipSlotKey, { ids: number[]; required: boolean }>>;
  starMinimums?: Record<string, number>;
}

export interface SolverRequest extends SolverExtras {
  currentCores?: Partial<Record<'yang_1' | 'yang_2', InventoryItem>>;
  limits?: Record<string, number>;
  reserved?: ReadonlyMap<string, {grace?: string; toughness?: number}>;
  draftSlots?: SolverSolution['slots'];
  style: SolverStyle;
  targets: SolverSetTarget[];
  allowGraceTemper?: boolean;
  priorityMode?: SolverPriorityMode;
  subWeaponAsPendant?: boolean;
  rangedAsPendant?: boolean;
  agility: AgilityTarget;
  toughness?: ToughnessTarget;
  allowToughnessTemper?: boolean;
  minRarity: number; // 0 = any, 4 = divine+, 5 = ethereal only
  location: SolverLocation;
  lockedOnly: boolean;
  statMode: StatConstraintMode;
  mainWeaponCategory?: string; // 'all' or specific category name
  subWeaponCategory?: string;
  mainWeaponEnhancedArtMode?: SolverEnhancedArtMode;
  mainWeaponEnhancedArts?: string[];
  pinnedSlots: Partial<Record<SolverSlotKey, InventoryItem>>;
  preferredStars: string[];
  attributes: Record<AttributeKey, number>;
  pointBudget?: { level: number; minimums: Record<AttributeKey, number> };
  maxResults?: number;
  nodeBudget?: number;
}

export interface SolverTemplateConfig extends SolverExtras {
  style: SolverStyle;
  targets: SolverSetTarget[];
  allowGraceTemper: boolean;
  agility: AgilityTarget;
  toughness?: ToughnessTarget;
  allowToughnessTemper?: boolean;
  minRarity: number;
  location: SolverLocation;
  lockedOnly: boolean;
  statMode: StatConstraintMode;
  mainWeaponCategory: string;
  subWeaponCategory: string;
  mainWeaponEnhancedArtMode?: SolverEnhancedArtMode;
  mainWeaponEnhancedArts?: string[];
  subWeaponAsPendant: boolean;
  rangedAsPendant: boolean;
  preferredStars: string[];
}

export interface SolverTemplate {
  id: string;
  name: string;
  config: SolverTemplateConfig;
  updatedAt: number;
}

export interface GraceTemperPlan {
  from: string;
  to: string;
}

export interface SolverSolution {
  cores: NonNullable<SolverRequest['currentCores']>;
  coreToughness: number;
  setToughness: number;
  projectedToughness: number;
  washTargets: Record<string, number>;
  needUltimate: boolean;
  label?: string;
  reused: number;
  id: string;
  slots: Partial<Record<SolverSlotKey, InventoryItem>>;
  temperPlans: Partial<Record<SolverSlotKey, GraceTemperPlan>>;
  temperCount: number;
  score: number;
  activeSets: ComputedSetActivation[];
  hasMinusOne: boolean;
  weightTenths: number | null;
  weightLimitTenths: number;
  weightRatio: number | null;
  agility: string | null;
  toughness: number;
  toughnessGrade: ToughnessGrade;
  toughnessTemperBonus: number;
  toughnessPotential: number;
  toughnessPotentialGrade: ToughnessGrade;
  projectedGrade: ToughnessGrade;
  toughnessTemperNeededSlots: string[];
  canReachToughnessAA: boolean;
  etherealCount: number;
  starCount: number;
  preferredStarHits: { name: string; count: number }[];
  preferredStarTotal: number;
  totalPlus: number;
  neededAttributes: Record<AttributeKey, number>;
  remainingPoints?: number;
}

export type DiagnosisAction =
  | { kind: 'power' | 'cores' | 'scroll'; label: string }
  | { kind: 'enable_temper'; label: string }
  | { kind: 'enable_toughness_temper'; label: string }
  | { kind: 'relax_agility'; label: string }
  | { kind: 'relax_toughness'; label: string }
  | { kind: 'relax_rarity'; label: string }
  | { kind: 'relax_stat'; label: string }
  | { kind: 'relax_location'; label: string }
  | { kind: 'relax_locked'; label: string }
  | { kind: 'release_pin'; slot: SolverSlotKey; label: string }
  | { kind: 'relax_base'; slot: EquipSlotKey; label: string }
  | { kind: 'relax_star'; name: string; label: string }
  | { kind: 'relax_main' | 'relax_sub' | 'relax_art'; label: string };

export interface DiagnosisItem {
  tone: 'danger' | 'warn' | 'info';
  title: string;
  detail: string;
  action?: DiagnosisAction;
}

export interface SolverResult {
  solutions: SolverSolution[];
  diagnosis: DiagnosisItem[];
  elapsedMs: number;
  nodesVisited: number;
  truncated: boolean;
  alternativesTruncated: boolean;
  candidateTotal: number;
}

export const SOLVER_SLOTS: readonly { key: SolverSlotKey; label: string; group?: string }[] = [
  ...STYLE_EQUIP_SLOTS,
  { key: 'scroll', label: '绘卷', group: '绘卷' },
];

const WEIGHT_SLOTS = new Set<SolverSlotKey>(['head', 'chest', 'arms', 'legs', 'feet', 'acc_1', 'acc_2']);
const PAIRED_SLOTS = new Set<SolverSlotKey>(['main_weapon', 'sub_weapon', 'acc_1', 'acc_2']);
const SLOT_LABEL = new Map<SolverSlotKey, string>(SOLVER_SLOTS.map((s) => [s.key, s.label]));

const DEFAULT_MAX_RESULTS = 5;
const DEFAULT_NODE_BUDGET = 250_000;
const NATIVE_GRACE_BONUS = 900;

/**
 * PC v3.0.2.0 Shura Battlefield 21+ restricted Graces (indices 32..36 in equipment_planner.rs):
 * cannot be tempered into or out of at the Blacksmith.
 */
export const RESTRICTED_GRACES: ReadonlySet<string> = new Set([
  '牛头天王的恩宠',
  '爱宕权现的恩宠',
  '藏王权现的恩宠',
  '地藏菩萨的恩宠',
]);

export function isRestrictedGrace(name: string | null | undefined): boolean {
  return Boolean(name && RESTRICTED_GRACES.has(name));
}

export function isTemperableTargetGrace(
  setName: string,
  defByName: ReadonlyMap<string, SetBonusDef>,
): boolean {
  if (!setName || RESTRICTED_GRACES.has(setName)) return false;
  const def = defByName.get(setName);
  return def ? def.is_grace : setName.includes('恩宠');
}

export function isTemperableGracePiece(item: InventoryItem): boolean {
  if (item.kind !== 'melee_weapon' && item.kind !== 'ranged_weapon' && item.kind !== 'armor') {
    return false;
  }
  if (item.rarity < 4 || !item.grace_name) return false;
  return !RESTRICTED_GRACES.has(item.grace_name);
}

export function itemHasMinusOne(item: InventoryItem): boolean {
  return item.effects.some((e) => e.name.includes('组合效果的所需装备数'));
}

export function itemActiveSetName(item: InventoryItem): string | null {
  if (item.kind === 'scroll' && !item.scroll_unlocked) return null;
  return item.grace_name || item.set_name || null;
}

export function fixedArmorEffects(item: InventoryItem) {
  return item.kind === 'armor' ? item.effects.filter(e => e.is_fixed && !e.is_set_bonus && !e.is_grace && e.name).map(e => e.name) : [];
}

// Soft preferences share one ranking tier. Keep distinct scores in separate pruning buckets.
function basePreference(item: InventoryItem, slot: SolverSlotKey, req: SolverRequest) {
  if (slot === 'scroll') return 0;
  return Number(!!req.bases?.[slot]?.ids.includes(item.item_id)) +
    Number(!!req.fixedEffect && fixedArmorEffects(item).includes(req.fixedEffect));
}

function itemWeightTenths(item: InventoryItem, slot: SolverSlotKey): number | null {
  if (!WEIGHT_SLOTS.has(slot)) return 0;
  const mass = equipmentWeight(item);
  return mass ? mass.tenths : null;
}

export function itemMatchesSlot(
  item: InventoryItem,
  slot: SolverSlotKey,
  style: SolverStyle,
  getItemStyle: (item: InventoryItem) => StyleKind | null,
  req: SolverRequest,
): boolean {
  const fixed = req.statMode === 'fit_current' || req.immediate;
  if (slot === 'scroll') {
    if (item.kind !== 'scroll' || !item.scroll_unlocked) return false;
    if (fixed && getUnmetStatReqs(item, req.attributes).length) return false;
    if (!needsAA(req) || hasUltimate(item)) return true;
    if (req.immediate) return false;
    return !!(req.scrollTemper && req.limits?.[draftItemKey(item) + '/ultimate']);
  }
  if (!itemFitsEquipSlot(item, slot)) return false;
  const basis = req.bases?.[slot];
  if (basis?.required && !basis.ids.includes(item.item_id)) return false;
  const itemStyle = getItemStyle(item);
  if (itemStyle !== 'shared' && itemStyle !== style) return false;
  if (req.location === 'backpack' && item.location !== 'backpack') return false;
  if (req.lockedOnly && !item.locked) return false;
  if (req.minRarity > 0 && item.rarity < req.minRarity) return false;
  if (slot === 'main_weapon' && req.mainWeaponCategory && req.mainWeaponCategory !== 'all') {
    if (item.category !== req.mainWeaponCategory) return false;
  }
  if (slot === 'main_weapon') {
    const mode = req.mainWeaponEnhancedArtMode ?? 'any';
    const arts = req.mainWeaponEnhancedArts ?? [];
    const art = item.enhanced_martial_art_name ?? null;
    if (mode === 'has' && !art) return false;
    if (mode === 'none' && art) return false;
    if (mode !== 'none' && arts.length > 0 && (!art || !arts.includes(art))) return false;
  }
  if (slot === 'sub_weapon' && req.subWeaponCategory && req.subWeaponCategory !== 'all') {
    if (item.category !== req.subWeaponCategory) return false;
  }
  return !fixed || getUnmetStatReqs(item, req.attributes).length === 0;
}

interface ScoredCandidate {
  item: InventoryItem | null; // null represents leaving an optional slot empty
  uid: number; // -1 for null, scroll uses negative unique id
  targetIdx: number; // -1 if none of the requested target sets
  temperTo: string | null; // non-null if this candidate requires tempering its grace into a target grace
  hasMinusOne: boolean;
  weightTenths: number; // 0 for non-weight slots or null
  toughness: number; // current toughness (base + existing 60609 affixes)
  toughnessPotential: number; // toughness + temperable armor toughness (+8/+11) when enabled
  score: number;
  scrollRank?: number;
  pinned: boolean;
}

function needsAA(req: SolverRequest) {
  return req.toughness === 'AA' || req.agility === 'AA';
}

function planningBudget(req: SolverRequest) {
  return !req.immediate && req.statMode === 'any' ? req.pointBudget : undefined;
}

function weightCap(target: AgilityTarget, limit: number) {
  if (target === 'AA') return Math.floor((limit - 1) / 5);
  if (target === 'A') return Math.floor(limit * 3 / 10);
  if (target === 'B') return Math.floor(limit * 7 / 10);
  return null;
}

function minimumStamina(req: SolverRequest, floor: number, weight: number, bonus: number) {
  let low = needsAA(req) ? Math.max(150, floor) : floor;
  if (req.agility === 'any') return low;
  // 201 marks a load that even 刚 200 cannot carry at the requested grade.
  let high = 201;
  while (low < high) {
    const mid = (low + high) >> 1;
    const limit = Math.round(baseWeightCapacity(mid, req.style) * (1 + bonus / 1000));
    if (weight <= weightCap(req.agility, limit)!) high = mid;
    else low = mid + 1;
  }
  return low;
}

function hasUltimate(item: InventoryItem) {
  return item.effects.some(e => e.prefix === ULTIMATE_STAMINA_PREFIX);
}

function temperBonus(item: InventoryItem, req: SolverRequest) {
  const key = draftItemKey(item);
  if (item.kind === 'scroll') {
    if (!req.scrollTemper || req.immediate) return 0;
    if (needsAA(req) && !hasUltimate(item) && (req.limits?.[key + '/slots'] ?? 0) < 2) return 0;
    return Math.max(0, (req.limits?.[key] ?? 0) - itemAffixToughness(item));
  }
  if (item.kind !== 'armor' || req.allowToughnessTemper === false || req.immediate) return 0;
  return req.limits ? req.limits[key] ?? 0 : armorTemperableToughnessBonus(item);
}

export function describeCoreToughness(solution: SolverSolution, currentMagic: number) {
  if (!solution.coreToughness) return '';
  const magic = solution.remainingPoints == null ? currentMagic : solution.neededAttributes.magic;
  const names = Object.values(solution.cores)
    .filter(item => itemAffixToughness(item, magic) > 0)
    .map(item => item.name);
  return `阳魂核 +${solution.coreToughness}（${names.join('、')}）`;
}

// 固定咒和换位数时只需保留坚忍度最高的组合，原有阳魂核不受换装筛选影响。
function coreOptions(items: readonly InventoryItem[], req: SolverRequest, minimum?: number) {
  const current = req.currentCores ?? {};
  const active = !!minToughnessForTarget(req.toughness);
  const candidates = active && req.swapCores ? items.filter(i =>
    i.kind === 'soul_core' && !i.has_unknown_fields && i.rarity >= req.minRarity &&
    (!req.lockedOnly || i.locked) && (req.location === 'all' || i.location === 'backpack')) : [];
  const levels = new Set([minimum ?? req.attributes.magic]);
  if (active && minimum != null) {
    for (const item of [...Object.values(current), ...candidates]) {
      for (const effect of item.effects) {
        const magic = effect.required_magic ?? 0;
        if (effect.prefix === TOUGHNESS_PREFIX && magic > minimum && magic <= 200) levels.add(magic);
      }
    }
  }
  return [...levels].sort((a, b) => a - b).flatMap(magic => {
    const option = (cores: SolverSolution['cores'], changes: number) => ({
      magic, cores, changes,
      toughness: Object.values(cores).reduce((n, item) => n + itemAffixToughness(item, magic), 0),
    });
    const kept = option(current, 0);
    if (!candidates.length) return [kept];
    const sorted = candidates.map(item => ({ item, value: itemAffixToughness(item, magic) }))
      .filter(c => c.value > 0)
      .sort((a,b) => b.value - a.value || b.item.rarity - a.item.rarity || b.item.level - a.item.level);
    const choices = [kept];
    let best = kept;
    // 同收益时先填空位，保留原魂核和关联快捷键。
    const seats = current.yang_1 && !current.yang_2 ? ['yang_2', 'yang_1'] as const : ['yang_1', 'yang_2'] as const;
    for (const seat of seats) {
      const other = current[seat === 'yang_1' ? 'yang_2' : 'yang_1'];
      const next = sorted.find(c => c.item.item_id !== other?.item_id);
      if (!next) continue;
      const single = option({ ...current, [seat]: next.item }, 1);
      if (single.toughness > best.toughness) best = single;
    }
    if (best !== kept) choices.push(best);
    const first = sorted[0]?.item;
    const second = sorted.find(c => c.item.item_id !== first?.item_id)?.item;
    if (first && second) {
      const both = option({ yang_1: first, yang_2: second }, 2);
      if (both.toughness > best.toughness) choices.push(both);
    }
    return choices;
  });
}

function itemToughnessContribution(
  item: InventoryItem,
  slot: SolverSlotKey,
  req: SolverRequest,
): { current: number; potential: number } {
  if (slot === 'sub_weapon') return { current: 0, potential: 0 };
  if (slot === 'scroll' && !item.scroll_unlocked) return { current: 0, potential: 0 };
  const base = item.kind === 'armor' ? (item.base_toughness ?? 0) : 0;
  const affix = itemAffixToughness(item);
  const current = base + affix;
  const temper = temperBonus(item, req);
  return { current, potential: current + temper };
}

function isPendantSlot(slot: SolverSlotKey, req: SolverRequest): boolean {
  if (slot === 'sub_weapon' && req.subWeaponAsPendant) return true;
  if (slot === 'ranged' && req.rangedAsPendant) return true;
  return false;
}

function scoreItem(
  item: InventoryItem,
  slot: SolverSlotKey,
  req: SolverRequest,
): number {
  let score = 0;
  const pendant = isPendantSlot(slot, req);
  const mode: SolverPriorityMode = req.priorityMode ?? 'ethereal';

  if (!pendant && req.preferredStars.length > 0) {
    const prefIndex = new Map<string, number>();
    req.preferredStars.forEach((name, idx) => prefIndex.set(name, idx));
    for (const e of item.effects) {
      if (!e.is_star || e.is_grace || e.is_set_bonus) continue;
      const idx = prefIndex.get(e.name);
      if (idx != null) {
        score += 12_000 + (req.preferredStars.length - idx) * 300 + Math.min(99, Math.abs(e.raw_value) / 10);
      }
    }
  }

  // Rarity weight depends on priority mode:
  // - 'ethereal': Ethereal (+40,000) strictly outranks Divine (+10,000) even with preferred stars
  // - 'stars': Preferred stars (+12,000) outrank Ethereal (+2,800) vs Divine (+1,400)
  if (mode === 'ethereal') {
    score += item.rarity === 5 ? 40_000 : item.rarity === 4 ? 10_000 : item.rarity * 1_500;
  } else {
    score += item.rarity === 5 ? 2_800 : item.rarity * 350;
  }

  // General star affixes (skip on pendant slots whose affixes don't apply in combat)
  if (!pendant) {
    let starCount = 0;
    for (const e of item.effects) {
      if (e.is_star && !e.is_grace && !e.is_set_bonus) starCount++;
    }
    score += starCount * 550;
  }

  // Enhancement & level (small tie-breaker; Shura Battlefield can raise +value via defiling)
  score += item.plus_value * 12 + item.level;

  // Gentle tie-breakers: prefer fewer unmet stat points and lighter armor
  const unmet = getUnmetStatReqs(item, planningBudget(req)?.minimums ?? req.attributes);
  let unmetSum = 0;
  for (const u of unmet) unmetSum += u.missing;
  score -= unmetSum * 6;

  const wt = itemWeightTenths(item, slot);
  if (wt != null && wt > 0) score -= wt * 0.4;

  // Slight bonus for backpack items over storehouse when otherwise tied
  if (item.location === 'backpack') score += 5;

  return score;
}

function candidateIdentity(item: InventoryItem, slot: SolverSlotKey): number {
  if (slot === 'scroll') return -(item.slot_index + 1);
  return item.uid;
}

// 百境百怪绘卷、将军、顿悟、仁王、战界。物品 ID 与掉落层数无关。
const SCROLL_TIERS = [0x1e82, 0x516d, 0xe604, 0xdd82, 0xd523];

function rankScrolls(candidates: ScoredCandidate[], preferUltimateStamina: boolean) {
  const ranked = candidates.map((candidate) => {
    const item = candidate.item!;
    return {
      candidate,
      tier: SCROLL_TIERS.indexOf(item.item_id),
      level: item.level,
      hasUltimate: preferUltimateStamina && item.effects.some((e) => e.prefix === ULTIMATE_STAMINA_PREFIX),
    };
  });
  // 同档同级的卷必须并列，避免槽位序号或综合分盖过后续的加工成本。
  const compare = (a: typeof ranked[number], b: typeof ranked[number]) =>
    Number(a.candidate.targetIdx >= 0) - Number(b.candidate.targetIdx >= 0) ||
    a.tier - b.tier || a.level - b.level || Number(a.hasUltimate) - Number(b.hasUltimate);
  ranked.sort(compare);
  let rank = 0;
  ranked.forEach((entry, i) => {
    if (i === 0 || compare(entry, ranked[i - 1])) rank++;
    entry.candidate.scrollRank = rank;
  });
}

function pruneBucket(
  list: ScoredCandidate[],
  slot: SolverSlotKey,
  enforceWeight: boolean,
  enforceToughness: boolean,
  diversityCap: number,
  pendant: boolean,
): ScoredCandidate[] {
  if (list.length <= 1) return list;
  const dupCap = PAIRED_SLOTS.has(slot) ? Math.max(2, diversityCap) : diversityCap;
  const weightMatters = enforceWeight && WEIGHT_SLOTS.has(slot);
  // 同组已经固定套装、减件、神宝、目标星、基底和复用情况。最后几项必须与 rankAt
  // 同序，不能用加权分提前淘汰有效星更多或强化等级更高的装备。
  const entries = list.map(c => ({
    c,
    stars: pendant ? 0 : c.item!.effects.filter(e => e.is_star && !e.is_grace && !e.is_set_bonus).length,
  }));
  entries.sort((a, b) =>
    (b.c.scrollRank ?? 0) - (a.c.scrollRank ?? 0) ||
    b.stars - a.stars ||
    b.c.item!.plus_value - a.c.item!.plus_value ||
    b.c.item!.level - a.c.item!.level ||
    b.c.score - a.c.score ||
    a.c.weightTenths - b.c.weightTenths ||
    b.c.toughness - a.c.toughness ||
    b.c.toughnessPotential - a.c.toughnessPotential ||
    a.c.uid - b.c.uid,
  );
  const kept: ScoredCandidate[] = [];
  for (const { c } of entries) {
    let better = 0;
    for (const prev of kept) {
      if (weightMatters && prev.weightTenths > c.weightTenths) continue;
      if (enforceToughness && (prev.toughness < c.toughness || prev.toughnessPotential < c.toughnessPotential)) continue;
      if (++better >= dupCap) break;
    }
    if (better < dupCap) kept.push(c);
  }
  return kept;
}

interface RawSolution {
  planned?: SolverSolution;
  slots: Partial<Record<SolverSlotKey, InventoryItem>>;
  temperPlans: Partial<Record<SolverSlotKey, GraceTemperPlan>>;
  score: number;
  canonKey: string;
  rank: number[];
}

function buildCanonicalKey(
  slots: Partial<Record<SolverSlotKey, InventoryItem>>,
  temperPlans: Partial<Record<SolverSlotKey, GraceTemperPlan>>,
  req: SolverRequest,
): string {
  const parts: string[] = [];
  const sameWeaponPair =
    !req.pinnedSlots.main_weapon &&
    !req.pinnedSlots.sub_weapon &&
    !req.subWeaponAsPendant &&
    (req.mainWeaponCategory ?? 'all') === (req.subWeaponCategory ?? 'all') &&
    (req.mainWeaponEnhancedArtMode ?? 'any') === 'any' &&
    !(req.mainWeaponEnhancedArts?.length);
  const sameAccPair = !req.pinnedSlots.acc_1 && !req.pinnedSlots.acc_2;

  const uidOf = (k: SolverSlotKey) => {
    const it = slots[k];
    if (!it) return '_';
    const base = k === 'scroll' ? `s${it.slot_index}:${it.uid}` : String(it.uid);
    const plan = temperPlans[k];
    return plan ? `${base}>${plan.to}` : base;
  };

  if (sameWeaponPair) {
    parts.push([uidOf('main_weapon'), uidOf('sub_weapon')].sort().join('+'));
  } else {
    parts.push(`${uidOf('main_weapon')}/${uidOf('sub_weapon')}`);
  }
  parts.push(uidOf('ranged'));
  parts.push(uidOf('head'), uidOf('chest'), uidOf('arms'), uidOf('legs'), uidOf('feet'));
  if (sameAccPair) {
    parts.push([uidOf('acc_1'), uidOf('acc_2')].sort().join('+'));
  } else {
    parts.push(`${uidOf('acc_1')}/${uidOf('acc_2')}`);
  }
  parts.push(uidOf('scroll'));
  return parts.join('|');
}

function evaluateSolution(
  raw: RawSolution,
  req: SolverRequest,
  codexSets: readonly SetBonusDef[],
  options?: ReturnType<typeof coreOptions>,
): SolverSolution {
  const gearItems: InventoryItem[] = [];
  const postTemperGear: InventoryItem[] = [];
  for (const s of STYLE_EQUIP_SLOTS) {
    const it = raw.slots[s.key];
    if (it) {
      gearItems.push(it);
      const plan = raw.temperPlans[s.key];
      postTemperGear.push(plan ? { ...it, grace_name: plan.to } : it);
    }
  }
  const scroll = raw.slots.scroll ?? null;
  const allPieces = scroll ? [...gearItems, scroll] : gearItems;

  // Compute needed attributes so we can inspect active sets under met attributes
  const budget = planningBudget(req);
  const neededAttributes = { ...(budget?.minimums ?? req.attributes) };
  for (const it of allPieces) {
    const reqs = it.stat_reqs ?? [];
    for (const attr of NIOH3_ATTRIBUTES) {
      const need = reqs[attr.index] ?? 0;
      if (need > neededAttributes[attr.key]) neededAttributes[attr.key] = need;
    }
  }

  // Evaluate active sets after any planned grace tempering, assuming stat reqs will be satisfied
  const { hasMinusOne, sets: activeSets } = computeDraftActiveSets(
    postTemperGear,
    scroll,
    codexSets,
    neededAttributes,
  );

  // Weight & agility
  let weightTenths: number | null = 0;
  for (const s of STYLE_EQUIP_SLOTS) {
    if (!WEIGHT_SLOTS.has(s.key)) continue;
    const it = raw.slots[s.key];
    if (!it) continue;
    const mass = equipmentWeight(it);
    weightTenths = mass == null || weightTenths == null ? null : weightTenths + mass.tenths;
  }

  // Check if active sets or gear give weight capacity bonus (prefix 46078), Toughness (60609), or Ultimate Stamina (17193)
  let weightBonusPermille = req.powerSkill ? 100 : 0;
  let hasUltimateStamina = false;
  let toughness = req.clanToughness ?? 0;
  let setToughness = 0;
  const armorTemperCandidates: { key: SolverSlotKey; label: string; bonus: number }[] = [];
  for (const { key, label } of SOLVER_SLOTS) {
    const it = raw.slots[key];
    if (!it || key === 'sub_weapon') continue;
    if (it.kind === 'scroll' && !it.scroll_unlocked) continue;
    if (it.kind === 'armor') {
      toughness += it.base_toughness ?? 0;
    }
    const tBonus = temperBonus(it, req);
    if (tBonus > 0) armorTemperCandidates.push({ key, label, bonus: tBonus });
    for (const e of it.effects) {
      if (e.is_grace || e.is_set_bonus) continue;
      if (e.prefix === 46078) weightBonusPermille += e.raw_value;
      if (e.prefix === TOUGHNESS_PREFIX) toughness += e.raw_value;
      if (e.prefix === ULTIMATE_STAMINA_PREFIX) hasUltimateStamina = true;
    }
  }
  for (const set of activeSets) {
    if (!set.def) continue;
    const extra = getEtherealBonusCandidate(set.def);
    for (const b of set.def.bonuses) {
      if (b.pieces > set.effectivePieces || (b === extra && !set.showEthereal)) continue;
      if (b.prefix === 46078) weightBonusPermille += b.raw_value;
      if (b.prefix === TOUGHNESS_PREFIX) { toughness += b.raw_value; setToughness += b.raw_value; }
      if (b.prefix === ULTIMATE_STAMINA_PREFIX) hasUltimateStamina = true;
    }
  }
  const toughnessTemperBonus = armorTemperCandidates.reduce((sum, c) => sum + c.bonus, 0);
  const reqMinTough = minToughnessForTarget(req.toughness);
  let cores = req.currentCores ?? {};
  if (budget) {
    neededAttributes.stamina = minimumStamina(req, neededAttributes.stamina, weightTenths ?? Infinity, weightBonusPermille);
  }
  if (options && reqMinTough != null) {
    // 先扣除防具能补的全部坚忍度。只有缺口仍在时，才值得换魂核或加咒。
    const scrollBonus = armorTemperCandidates.find(c => c.key === 'scroll')?.bonus ?? 0;
    const gap = reqMinTough - toughness - toughnessTemperBonus + scrollBonus;
    const current = scrollBonus && scroll ? itemAffixToughness(scroll) : 0;
    const minRoll = scrollBonus && scroll ? req.limits?.[draftItemKey(scroll) + '/min'] ?? 0 : 0;
    const maxMagic = budget ? neededAttributes.magic + budget.level - allocatedPoints(neededAttributes) : req.attributes.magic;
    let selected: typeof options[number] | undefined;
    let bestRoll = Infinity;
    for (const option of options) {
      if (option.toughness + scrollBonus < gap) continue;
      // 保留首个超预算解用于等级诊断，不让它挤掉可行解。
      if (option.magic > maxMagic && selected) break;
      const roll = option.toughness >= gap ? 0 : Math.max(minRoll, current + gap - option.toughness);
      // 同一洗卷目标先省点，再尽量保留阳之座。已满足的咒要求没有额外成本。
      const sameCost = selected && option.magic <= Math.max(neededAttributes.magic, selected.magic);
      if (!selected || roll < bestRoll || (roll === bestRoll && sameCost && option.changes < selected.changes)) {
        selected = option;
        bestRoll = roll;
      }
    }
    if (selected) {
      cores = selected.cores;
      if (budget) neededAttributes.magic = Math.max(neededAttributes.magic, selected.magic);
    }
  }
  const stats = budget ? neededAttributes : req.attributes;
  const coreToughness = Object.values(cores).reduce((n, i) => n + itemAffixToughness(i, stats.magic), 0);
  toughness += coreToughness;
  const weightLimitTenths = Math.round(
    baseWeightCapacity(stats.stamina, req.style) * (1 + weightBonusPermille / 1000),
  );
  const canReachAA = stats.stamina >= 150 && hasUltimateStamina;
  const { ratio: weightRatio, agility } = loadStats(weightTenths, weightLimitTenths, canReachAA || needsAA(req));
  const toughnessPotential = toughness + toughnessTemperBonus;
  const curToughnessGrade = toughnessGrade(toughness, canReachAA);
  const potToughnessGrade = toughnessGrade(toughnessPotential, canReachAA);
  const toughnessTemperNeededSlots: string[] = [];
  let projectedToughness = toughness;
  const washTargets: Record<string, number> = {};
  if (reqMinTough != null && toughness < reqMinTough) {

    const sorted = [...armorTemperCandidates].sort((a, b) =>
      Number(a.key === 'scroll') - Number(b.key === 'scroll') || b.bonus - a.bonus ||
      Number(!!req.reserved?.get(draftItemKey(raw.slots[b.key]!))?.toughness) -
        Number(!!req.reserved?.get(draftItemKey(raw.slots[a.key]!))?.toughness) ||
      // 同收益时优先复用既有加工。已核对加工池时优先轻件，方便切换敏捷档位。
      (req.limits ? (itemWeightTenths(raw.slots[a.key]!,a.key) ?? 0) - (itemWeightTenths(raw.slots[b.key]!,b.key) ?? 0) : 0));
    for (const c of sorted) {
      if (projectedToughness >= reqMinTough) break;
      const current = itemAffixToughness(raw.slots[c.key]!);
      const gain = c.key === 'scroll'
        ? Math.min(c.bonus, Math.max(reqMinTough - projectedToughness, (req.limits?.[draftItemKey(raw.slots[c.key]!) + '/min'] ?? 0) - current))
        : c.bonus;
      projectedToughness += gain;
      washTargets[c.key] = current + gain;
      toughnessTemperNeededSlots.push(`${c.label}(+${washTargets[c.key]})`);
    }
  }

  // Preferred stars & summary counts (exclude pendant slots from preferred star tally)
  const prefSet = new Set(req.preferredStars);
  const prefCounts = new Map<string, number>();
  let etherealCount = 0;
  let starCount = 0;
  let totalPlus = 0;

  for (const { key } of SOLVER_SLOTS) {
    const it = raw.slots[key];
    if (!it) continue;
    if (it.rarity === 5) etherealCount++;
    totalPlus += it.plus_value;
    if (it.kind === 'scroll' && !it.scroll_unlocked) continue;
    const pendant = isPendantSlot(key, req);
    for (const e of it.effects) {
      if (!e.is_star || e.is_grace || e.is_set_bonus) continue;
      if (!pendant) starCount++;
      if (!pendant && prefSet.has(e.name)) {
        prefCounts.set(e.name, (prefCounts.get(e.name) ?? 0) + 1);
      }
    }
  }

  const preferredStarHits = req.preferredStars
    .filter((name) => (prefCounts.get(name) ?? 0) > 0)
    .map((name) => ({ name, count: prefCounts.get(name)! }));
  const preferredStarTotal = preferredStarHits.reduce((acc, h) => acc + h.count, 0);

  const temperCount = Object.keys(raw.temperPlans).length;

  return {
    reused: SOLVER_SLOTS.filter(({key})=>{
      const it = raw.slots[key];
      const target = it && req.reserved?.get(draftItemKey(it));
      return target && (!target.grace || target.grace === (raw.temperPlans[key]?.to ?? it?.grace_name));
    }).length,
    id: raw.canonKey, cores, coreToughness, setToughness, projectedToughness, washTargets,
    needUltimate: needsAA(req) && !hasUltimateStamina,
    slots: raw.slots,
    temperPlans: raw.temperPlans,
    temperCount,
    score: raw.score,
    activeSets,
    hasMinusOne,
    weightTenths,
    weightLimitTenths,
    weightRatio,
    agility,
    toughness,
    toughnessGrade: curToughnessGrade,
    toughnessTemperBonus,
    toughnessPotential,
    toughnessPotentialGrade: potToughnessGrade,
    projectedGrade: toughnessGrade(projectedToughness, canReachAA || needsAA(req)),
    toughnessTemperNeededSlots,
    canReachToughnessAA: canReachAA,
    etherealCount,
    starCount,
    preferredStarHits,
    preferredStarTotal,
    totalPlus,
    neededAttributes,
    remainingPoints: budget && budget.level - allocatedPoints(neededAttributes),
  };
}

function compareRank(a: number[], b: number[]) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return b[i] - a[i];
  return 0;
}

function selectDiverseTop(
  pool: RawSolution[],
  maxResults: number,
  req: SolverRequest,
): RawSolution[] {
  const sorted = [...pool].sort((a, b) => compareRank(a.rank, b.rank) || a.canonKey.localeCompare(b.canonKey));
  const deduped: RawSolution[] = [];
  const seen = new Set<string>();
  const activeSignature = (sol: RawSolution) =>
    SOLVER_SLOTS.filter(({ key }) => !isPendantSlot(key, req))
      .map(({ key }) => {
        const it = sol.slots[key];
        return it ? `${key}:${it.kind}:${it.uid}:${it.slot_index}` : `${key}:_`;
      })
      .join('|');
  const seenActive = new Set<string>();

  for (const sol of sorted) {
    if (seen.has(sol.canonKey)) continue;
    seen.add(sol.canonKey);
    const sig = activeSignature(sol);
    if (seenActive.has(sig)) continue;
    seenActive.add(sig);
    deduped.push(sol);
  }
  if (deduped.length <= maxResults) return deduped;

  // Pick #1 strictly optimal, then prefer solutions differing on >= 2 active (non-pendant) slots
  const picked: RawSolution[] = [deduped[0]];
  const activeDiff = (a: RawSolution, b: RawSolution) => {
    let diff = 0;
    for (const { key } of SOLVER_SLOTS) {
      if (isPendantSlot(key, req)) continue;
      const ia = a.slots[key];
      const ib = b.slots[key];
      const ka = ia ? `${ia.kind}:${ia.uid}:${ia.slot_index}` : '';
      const kb = ib ? `${ib.kind}:${ib.uid}:${ib.slot_index}` : '';
      if (ka !== kb) diff++;
    }
    return diff;
  };

  for (const cand of deduped.slice(1)) {
    if (picked.length >= maxResults) break;
    if (picked.every((p) => activeDiff(p, cand) >= 2)) picked.push(cand);
  }
  for (const cand of deduped.slice(1)) {
    if (picked.length >= maxResults) break;
    if (!picked.includes(cand)) picked.push(cand);
  }
  return picked;
}

interface InternalRunResult {
  pool: RawSolution[];
  nodesVisited: number;
  truncated: boolean;
  candidateTotal: number;
  slotCandidates: Map<SolverSlotKey, ScoredCandidate[]>;
  pinnedEtherealConflict: string | null;
  overBudget?: boolean;
}

function normalizeTargets(raw: readonly SolverSetTarget[]): SolverSetTarget[] {
  const byName = new Map<string, SolverSetTarget>();
  for (const t of raw) {
    const name = t.setName.trim();
    if (!name || t.targetPieces < 1) continue;
    const prev = byName.get(name);
    if (prev) {
      prev.targetPieces = Math.max(prev.targetPieces, t.targetPieces);
      prev.requireEthereal ||= t.requireEthereal;
    } else {
      byName.set(name, { setName: name, targetPieces: t.targetPieces, requireEthereal: t.requireEthereal });
    }
  }
  return Array.from(byName.values());
}

// 多选背包。每个后缀在给定负重、少选神宝件数和加工件数的预算内，最多能提供
// 多少坚忍度。放宽套装、实物互斥和绘卷加工顺序，只会高估，不会漏掉能达标的组合。
function buildToughnessBounds(lists: ScoredCandidate[][], capacity: number | null) {
  const width = (capacity ?? 0) + 1;
  const losses = lists.map(list => list.some(c => c.item?.rarity === 5) && list.some(c => c.item?.rarity !== 5));
  const maxLoss = losses.filter(Boolean).length;
  const maxWash = lists.filter(list => list.some(c => c.toughnessPotential > c.toughness)).length;
  const stride = width * (maxWash + 1);
  const tables = Array.from({ length: lists.length + 1 }, () => new Int32Array(stride * (maxLoss + 1)));
  for (let i = lists.length - 1; i >= 0; i--) {
    const current = tables[i].fill(-10000);
    const next = tables[i + 1];
    const options = new Map<number, number>();
    for (const c of lists[i]) {
      const w = capacity == null ? 0 : c.weightTenths;
      if (w >= width) continue;
      const offset = w + (losses[i] && c.item?.rarity !== 5 ? stride : 0);
      options.set(offset, Math.max(c.toughness, options.get(offset) ?? 0));
      if (c.toughnessPotential > c.toughness) {
        options.set(offset + width, Math.max(c.toughnessPotential, options.get(offset + width) ?? 0));
      }
    }
    for (const [offset, value] of options) {
      const weight = offset % width;
      for (let loss = Math.floor(offset / stride); loss <= maxLoss; loss++) {
        for (let wash = Math.floor((offset % stride) / width); wash <= maxWash; wash++) {
          const start = loss * stride + wash * width;
          for (let k = start + weight; k < start + width; k++) {
            current[k] = Math.max(current[k], value + next[k - offset]);
          }
        }
      }
    }
  }
  return { tables, width, stride, maxLoss, maxWash };
}

function runCoreSearch(
  items: readonly InventoryItem[],
  req: SolverRequest,
  codexSets: readonly SetBonusDef[],
  getItemStyle: (item: InventoryItem) => StyleKind | null,
  poolLimit: number,
  diversityCap: number,
  objective: 'rank' | 'cost' | 'reuse' = 'rank',
): InternalRunResult {
  const targets = normalizeTargets(req.targets);
  const defByName = new Map(codexSets.map((s) => [s.name, s]));
  const targetIndexByName = new Map<string, number>();
  const etherealRequiredSets = new Set<string>();
  const temperableTargetIndices: number[] = [];
  const allowTemper = Boolean(req.allowGraceTemper) && !req.immediate;

  targets.forEach((t, idx) => {
    targetIndexByName.set(t.setName, idx);
    if (t.requireEthereal) etherealRequiredSets.add(t.setName);
    if (allowTemper && isTemperableTargetGrace(t.setName, defByName)) {
      temperableTargetIndices.push(idx);
    }
  });

  // Check if any pinned item violates an ethereal requirement
  for (const { key, label } of SOLVER_SLOTS) {
    const pinned = req.pinnedSlots[key];
    if (!pinned) continue;
    if (!itemMatchesSlot(pinned, key, req.style, getItemStyle, req) ||
        !items.includes(pinned)) {
      return {pool: [], nodesVisited: 0, truncated: false, candidateTotal: 0, slotCandidates: new Map(),
        pinnedEtherealConflict: '固定的' + label + '与当前筛选条件冲突或物品已变化，请重新选择。'};
    }
    const setName = itemActiveSetName(pinned);
    if (setName && etherealRequiredSets.has(setName) && pinned.rarity !== 5) {
      return {
        pool: [],
        nodesVisited: 0,
        truncated: false,
        candidateTotal: 0,
        slotCandidates: new Map(),
        pinnedEtherealConflict: `已固定槽位「${label}」中的「${pinned.name}」属于「${setName}」但并非神宝品质，无法满足全神宝条件。`,
      };
    }
  }

  const points = planningBudget(req);
  const options = coreOptions(items, req, points?.minimums.magic);
  const maxStamina = points
    ? Math.min(200, points.minimums.stamina + points.level - allocatedPoints(points.minimums))
    : req.attributes.stamina;
  const capacityBonus = (item: InventoryItem) => item.effects.reduce((sum, e) =>
    e.prefix === 46078 && !e.is_set_bonus && !e.is_grace ? sum + e.raw_value : sum, 0);
  const capacitySets = new Set(codexSets.filter(d => d.bonuses.some(b => b.prefix === 46078)).map(d => d.name));
  // Optimistic search bound. Apply only the bonuses that actually activate at the leaf.
  const bonusCeiling = points && req.agility !== 'any'
    ? items.reduce((max, item) => Math.max(max, capacityBonus(item)), 0) * SOLVER_SLOTS.length +
      codexSets.reduce((sum, def) => sum + def.bonuses.reduce((n, b) =>
        b.prefix === 46078 ? n + Math.max(0, b.raw_value) : n, 0), 0)
    : 0;
  const baseLimit = Math.round(baseWeightCapacity(maxStamina, req.style) *
    (1 + ((req.powerSkill ? 100 : 0) + bonusCeiling) / 1000));
  const maxWeightTenths = weightCap(req.agility, baseLimit);
  const minToughness = minToughnessForTarget(req.toughness);
  const externalToughness = (req.clanToughness ?? 0) + Math.max(...options.map(o => o.toughness));
  const guaranteedToughness = (req.clanToughness ?? 0) + options[0].toughness;
  const toughnessSets = new Map(codexSets.filter(d => d.bonuses.some(b => b.prefix === TOUGHNESS_PREFIX) ||
    (bonusCeiling && capacitySets.has(d.name)))
    .map(d => [d.name, d]));
  // Equal-score gear with different attribute floors can have different feasible partners.
  let floors = points && NIOH3_ATTRIBUTES.map(({key}) =>
    key === 'stamina' && needsAA(req) ? Math.max(150, points.minimums[key]) : points.minimums[key]);
  // A high-level character can often afford every combination. In that case splitting
  // thousands of equivalent items by each requirement just exhausts the search budget.
  if (points && floors) {
    const upper = { ...points.minimums };
    if (req.agility !== 'any') upper.stamina = 200;
    else if (needsAA(req)) upper.stamina = Math.max(150, upper.stamina);
    for (const item of items) {
      if (!item.stat_reqs) continue;
      for (const { key, index } of NIOH3_ATTRIBUTES) {
        upper[key] = Math.max(upper[key], item.stat_reqs[index] ?? 0);
      }
    }
    // A higher gear requirement can still unlock a core for free and save a temper.
    const sharedMagicTier = !options.some(o => o.magic > points.minimums.magic && o.magic <= upper.magic);
    upper.magic = Math.max(upper.magic, options[options.length - 1].magic);
    if (sharedMagicTier && allocatedPoints(upper) <= points.level &&
        Object.values(upper).every(v => v <= 200)) floors = undefined;
  }
  let overBudget = false;
  const isRequired = (key: SolverSlotKey) => key === 'scroll' ? needsAA(req)
    : req.bases?.[key]?.required || (key === 'main_weapon' && (
      (req.mainWeaponCategory ?? 'all') !== 'all' || (req.mainWeaponEnhancedArtMode ?? 'any') !== 'any' ||
      !!req.mainWeaponEnhancedArts?.length)) || (key === 'sub_weapon' && (req.subWeaponCategory ?? 'all') !== 'all');

  const isReusable = (item: InventoryItem, name: string | null) => {
    const plan = req.reserved?.get(draftItemKey(item));
    return !!plan && (!plan.grace || plan.grace === name);
  };
  const compatible = (c:ScoredCandidate) => {
    if (objective !== 'reuse' || !c.item) return true;
    const grace = req.reserved?.get(draftItemKey(c.item))?.grace;
    return !grace || grace === (c.temperTo ?? itemActiveSetName(c.item));
  };
  // 少加工备选必须保留已带刚之深奥的卷，即使它比可补洗的卷低几档。
  const costsUltimate = (slot: SolverSlotKey, item: InventoryItem | null) =>
    objective === 'cost' && slot === 'scroll' && item != null && needsAA(req) && !hasUltimate(item);
  const slotCandidates = new Map<SolverSlotKey, ScoredCandidate[]>();
  let candidateTotal = 0;

  for (const { key } of SOLVER_SLOTS) {
    const pinned = req.pinnedSlots[key];
    if (pinned) {
      const wt = itemWeightTenths(pinned, key);
      if (maxWeightTenths != null && wt == null) {
        slotCandidates.set(key, []);
      } else {
        const setName = itemActiveSetName(pinned);
        const nativeTargetIdx = setName ? (targetIndexByName.get(setName) ?? -1) : -1;
        const baseScore = scoreItem(pinned, key, req);
        const tough = itemToughnessContribution(pinned, key, req);
        const pinnedOpts: ScoredCandidate[] = [
          {
            item: pinned,
            uid: candidateIdentity(pinned, key),
            targetIdx: nativeTargetIdx,
            temperTo: null,
            hasMinusOne: itemHasMinusOne(pinned),
            weightTenths: wt ?? 0,
            toughness: tough.current,
            toughnessPotential: tough.potential,
            score: baseScore + (nativeTargetIdx >= 0 ? NATIVE_GRACE_BONUS : 0),
            pinned: true,
          },
        ];
        // A pinned temperable weapon/armor can also be tempered into a target grace if needed
        if (allowTemper && isTemperableGracePiece(pinned)) {
          for (const tIdx of temperableTargetIndices) {
            if (tIdx === nativeTargetIdx || (targets[tIdx].requireEthereal && pinned.rarity !== 5)) continue;
            pinnedOpts.push({
              item: pinned,
              uid: candidateIdentity(pinned, key),
              targetIdx: tIdx,
              temperTo: targets[tIdx].setName,
              hasMinusOne: itemHasMinusOne(pinned),
              weightTenths: wt ?? 0,
              toughness: tough.current,
              toughnessPotential: tough.potential,
              score: baseScore,
              pinned: true,
            });
          }
        }
        slotCandidates.set(key, pinnedOpts.filter(compatible));
        candidateTotal += 1;
      }
      continue;
    }

    // Group matching items into exact constraint buckets
    const buckets = new Map<string, ScoredCandidate[]>();
    const addToBucket = (cand: ScoredCandidate) => {
      if (!compatible(cand)) return;
      const bucketKey = `${cand.targetIdx}:${cand.hasMinusOne ? 1 : 0}`;
      const item = cand.item!;
      const name = cand.temperTo ?? itemActiveSetName(item);
      const hits = isPendantSlot(key, req) ? [] : item.effects.filter(e => e.is_star && !e.is_grace && !e.is_set_bonus && req.preferredStars.includes(e.name)).map(e => e.name);
      const group = JSON.stringify([bucketKey, name && toughnessSets.has(name) ? name : '', hits.sort(),
        basePreference(item, key, req), item.rarity === 5, !!cand.temperTo, costsUltimate(key, item),
        floors && floors.map((min, index) => Math.max(min, item.stat_reqs?.[index] ?? 0)),
        bonusCeiling && capacityBonus(item),
        isReusable(item, name), req.draftSlots?.[key] === item]);
      let arr = buckets.get(group);
      if (!arr) {
        arr = [];
        buckets.set(group, arr);
      }
      arr.push(cand);
    };

    for (const it of items) {
      if (!itemMatchesSlot(it, key, req.style, getItemStyle, req)) continue;
      const setName = itemActiveSetName(it);
      // Never place a non-ethereal piece of an ethereal-required set into ANY slot
      if (setName && etherealRequiredSets.has(setName) && it.rarity !== 5) continue;

      const wt = itemWeightTenths(it, key);
      if (maxWeightTenths != null && wt == null) continue;

      const nativeTargetIdx = setName ? (targetIndexByName.get(setName) ?? -1) : -1;
      const hasMinusOne = itemHasMinusOne(it);
      const baseScore = scoreItem(it, key, req);
      const tough = itemToughnessContribution(it, key, req);
      const uid = candidateIdentity(it, key);
      candidateTotal += 1;

      addToBucket({
        item: it,
        uid,
        targetIdx: nativeTargetIdx,
        temperTo: null,
        hasMinusOne,
        weightTenths: wt ?? 0,
        toughness: tough.current,
        toughnessPotential: tough.potential,
        score: baseScore + (nativeTargetIdx >= 0 ? NATIVE_GRACE_BONUS : 0),
        pinned: false,
      });

      if (allowTemper && isTemperableGracePiece(it)) {
        for (const tIdx of temperableTargetIndices) {
          if (tIdx === nativeTargetIdx || (targets[tIdx].requireEthereal && it.rarity !== 5)) continue;
          addToBucket({
            item: it,
            uid,
            targetIdx: tIdx,
            temperTo: targets[tIdx].setName,
            hasMinusOne,
            weightTenths: wt ?? 0,
            toughness: tough.current,
            toughnessPotential: tough.potential,
            score: baseScore,
            pinned: false,
          });
        }
      }
    }

    if (key === 'scroll') {
      rankScrolls(Array.from(buckets.values()).flat(), needsAA(req));
    }
    const merged: ScoredCandidate[] = [];
    for (const bucket of buckets.values()) {
      merged.push(...pruneBucket(bucket, key, maxWeightTenths != null, minToughness != null, diversityCap, isPendantSlot(key, req)));
    }

    // Scroll slot, empty slots, or paired slots with <2 unique physical items may leave a slot empty
    // so sparse inventories (e.g. only 1 accessory or 1 matching weapon) never falsely fail.
    const uniquePhysicalCount = new Set(merged.filter((c) => c.item != null).map((c) => c.uid)).size;
    if (!isRequired(key) && (merged.length === 0 || (PAIRED_SLOTS.has(key) && uniquePhysicalCount < 2))) {
      merged.push({
        item: null,
        uid: -1_000_000 - SOLVER_SLOTS.findIndex((s) => s.key === key),
        targetIdx: -1,
        temperTo: null,
        hasMinusOne: false,
        weightTenths: 0,
        toughness: 0,
        toughnessPotential: 0,
        score: -50_000,
        pinned: false,
      });
    } else if (key === 'scroll' && !isRequired(key) && !merged.some((c) => c.targetIdx === -1)) {
      // Scroll slot is optional when all owned scrolls belong to target sets (rare, harmless)
      merged.push({
        item: null,
        uid: -1_000_000 - 10,
        targetIdx: -1,
        temperTo: null,
        hasMinusOne: false,
        weightTenths: 0,
        toughness: 0,
        toughnessPotential: 0,
        score: -10_000,
        pinned: false,
      });
    }

    // Order candidates: target-matching & higher-scoring first for fast bound tightening
    merged.sort(
      (a, b) =>
        Number(b.targetIdx >= 0) - Number(a.targetIdx >= 0) ||
        Number(b.hasMinusOne) - Number(a.hasMinusOne) ||
        b.score - a.score ||
        a.weightTenths - b.weightTenths,
    );
    slotCandidates.set(key, merged);
  }

  // Bail early if any pinned slot became empty (e.g. unknown weight under agility limit)
  for (const { key } of SOLVER_SLOTS) {
    if ((slotCandidates.get(key)?.length ?? 0) === 0) {
      return {
        pool: [],
        nodesVisited: 0,
        truncated: false,
        candidateTotal,
        slotCandidates,
        pinnedEtherealConflict: null,
      };
    }
  }

  // Order slots: pinned first, then fewest candidates first
  const orderedSlots = [...SOLVER_SLOTS]
    .map((s) => s.key)
    .sort((a, b) => {
      const pa = req.pinnedSlots[a] ? 0 : 1;
      const pb = req.pinnedSlots[b] ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return (slotCandidates.get(a)?.length ?? 0) - (slotCandidates.get(b)?.length ?? 0);
    });

  const nSlots = orderedSlots.length;
  const kTargets = targets.length;
  // 即使有减件也必须占满全部槽时，非目标件不能用于估算剩余神宝、星号和坚忍度。
  const needsEverySlot = targets.reduce((sum, t) => sum + Math.max(1, t.targetPieces - 1), 0) >= nSlots;
  const lists = orderedSlots.map(key => {
    const list = slotCandidates.get(key)!;
    return needsEverySlot ? list.filter(c => c.targetIdx >= 0) : list;
  });
  if (lists.some(list => !list.length)) {
    return { pool: [], nodesVisited: 0, truncated: false, candidateTotal, slotCandidates, pinnedEtherealConflict: null };
  }

  // Suffix bounds
  const availRem: number[][] = Array.from({ length: nSlots + 1 }, () => new Array(kTargets).fill(0));
  const minusOneRem: boolean[] = new Array(nSlots + 1).fill(false);
  const nativeRem = availRem.map(row => row.slice());
  const minWeightRem: number[] = new Array(nSlots + 1).fill(0);
  const maxWeightRem = minWeightRem.slice();
  const minToughnessRem = minWeightRem.slice();


  for (let i = nSlots - 1; i >= 0; i--) {
    const list = lists[i];
    const hasT = new Array(kTargets).fill(false);
    let hasM = false;
    let minW = Infinity;
    let maxW = 0;
    let minTough = Infinity;

    for (const c of list) {
      if (c.targetIdx >= 0) hasT[c.targetIdx] = true;
      if (c.hasMinusOne) hasM = true;
      if (c.weightTenths < minW) minW = c.weightTenths;
      maxW = Math.max(maxW, c.weightTenths);
      minTough = Math.min(minTough, c.toughness);
    }
    for (let t = 0; t < kTargets; t++) {
      nativeRem[i][t] = nativeRem[i + 1][t] + Number(list.some(c => c.targetIdx === t && !c.temperTo));
      availRem[i][t] = availRem[i + 1][t] + (hasT[t] ? 1 : 0);
    }
    minusOneRem[i] = minusOneRem[i + 1] || hasM;
    minWeightRem[i] = minWeightRem[i + 1] + (Number.isFinite(minW) ? minW : 0);
    maxWeightRem[i] = maxWeightRem[i + 1] + maxW;
    minToughnessRem[i] = minToughnessRem[i + 1] + minTough;
  }

  const budget = req.nodeBudget ?? DEFAULT_NODE_BUDGET;
  let nodesVisited = 0;
  let truncated = false;
  const pool: RawSolution[] = [];
  // Bound the remaining toughness at the actual remaining weight, including indirect set bonuses.
  const cap = maxWeightTenths ?? 0;
  const bounds = minToughness ? buildToughnessBounds(lists, maxWeightTenths) : null;
  const prefix = Array.from({ length: nSlots + 1 }, () => new Int32Array((bounds?.maxWash ?? 0) + 1));
  const available = (idx: number, weight: number) => bounds
    ? bounds.tables[idx][bounds.tables[idx].length - 1 - (maxWeightTenths == null ? 0 : weight)]
    : 0;
  const setDefs = [...toughnessSets.values()];
  const setCounts = setDefs.map(() => 0);
  const setPossible = setDefs.map(() => new Array(nSlots + 1).fill(0));
  const stars = req.preferredStars;
  const mins = stars.map(name => req.starMinimums?.[name] ?? 0);
  const byStars = req.priorityMode === 'stars';
  const ranked = lists.map((list, idx) => list.map(c => {
    const slot = orderedSlots[idx];
    const item = c.item;
    const effects = !item || isPendantSlot(slot, req) ? [] : item.effects.filter(e => e.is_star && !e.is_grace && !e.is_set_bonus);
    const hits = stars.map(name => effects.filter(e => e.name === name).length);
    const base = item ? basePreference(item, slot, req) : 0;
    const name = item && (c.temperTo ?? itemActiveSetName(item));
    const set = setDefs.findIndex(d => d.name === name);
    const reuse = item && isReusable(item, name) ? 1 : 0;
    // 「少加工」同时计入需要补洗的刚之深奥，与结果页的加工计数一致。
    const values = [Number(!!item), Number(item?.rarity === 5), ...hits, base,
      -Number(!!c.temperTo || costsUltimate(slot, item)), c.scrollRank ?? 0, reuse, Number(!!item && req.draftSlots?.[slot] === item),
      effects.length, item?.plus_value ?? 0, item?.level ?? 0, Math.round(c.score * 10)];
    return {c, set, values};
  }));
  const total = ranked[0][0].values.map(() => 0);
  const rem = Array.from({length: nSlots + 1}, () => total.slice());
  for (let i = nSlots - 1; i >= 0; i--) {
    const entries = ranked[i];
    for (let j = 0; j < total.length; j++) rem[i][j] = rem[i+1][j] + Math.max(...entries.map(e => e.values[j]));
    setPossible.forEach((p, j) => { p[i] = p[i+1] + Number(entries.some(e => e.set === j)); });
  }
  const setBonus = (idx: number, minus: boolean) => {
    let value = externalToughness;
    for (let j = 0; j < setDefs.length; j++) {
      const count = setCounts[j] + setPossible[j][idx];
      if (count) for (const b of setDefs[j].bonuses) {
        if (b.prefix === TOUGHNESS_PREFIX && count + Number(minus) >= b.pieces) value += b.raw_value;
      }
    }
    return value;
  };
  // Reuse scratch space for the upper bound. Only solutions admitted to the pool need a copy.
  const rank: number[] = [];
  const basisIndex = stars.length + 2;
  const rankAt = (idx: number, washes: number, requiredTempers = 0, lostEthereals = 0, plan?: SolverSolution) => {
    const remaining = rem[idx];
    let pos = 0;
    rank[pos++] = total[0] + remaining[0];
    const grace = total[basisIndex+1] + Math.min(-requiredTempers, remaining[basisIndex+1]);
    if (objective === 'reuse') {
      rank[pos++] = total[basisIndex+3] + remaining[basisIndex+3];
      rank[pos++] = total[basisIndex+4] + remaining[basisIndex+4];
    } else if (objective === 'cost') rank[pos++] = grace - washes;
    const ethereal = total[1] + remaining[1] - lostEthereals;
    if (!byStars) rank[pos++] = ethereal;
    const coverage = pos++;
    rank[coverage] = 0;
    for (let j = 2; j < basisIndex; j++) {
      const hits = total[j] + remaining[j];
      if (hits) rank[coverage]++;
      rank[pos++] = hits;
    }
    if (byStars) rank[pos++] = ethereal;
    rank[pos++] = total[basisIndex] + remaining[basisIndex];
    // 两种首选均先比较绘卷，再比较加工量。少加工和复用备选仍有独立的首要目标。
    rank[pos++] = total[basisIndex+2] + remaining[basisIndex+2];
    if (minToughness && req.scrollTemper) rank[pos++] = -Number(!!plan?.washTargets.scroll);
    if (minToughness && req.swapCores) {
      rank[pos++] = plan ? -Number(plan.cores.yang_1 !== req.currentCores?.yang_1)
        - Number(plan.cores.yang_2 !== req.currentCores?.yang_2) : 0;
    }
    rank[pos++] = -washes;
    rank[pos++] = grace;
    for (let j = basisIndex+3; j < total.length; j++) rank[pos++] = total[j] + remaining[j];
    return rank;
  };
  // Prefer constrained bonuses early so tight AA combinations are explored before redundant washes.
  for (const list of ranked) list.sort((a,b) =>
    (objective === 'reuse' ? b.values[stars.length+5] - a.values[stars.length+5] ||
      b.values[stars.length+6] - a.values[stars.length+6] : 0)
    || Number(b.c.hasMinusOne) - Number(a.c.hasMinusOne)
    || (minToughness ? Number(b.set >= 0) - Number(a.set >= 0) : 0)
    || (b.c.scrollRank ?? 0) - (a.c.scrollRank ?? 0)
    || Number(!!a.c.temperTo) - Number(!!b.c.temperTo)
    || (objective === 'cost' ? b.c.toughness - a.c.toughness : 0)
    || b.values[stars.length+2] - a.values[stars.length+2] || b.c.score - a.c.score);
  const worst = () => pool.length === poolLimit ? pool[poolLimit-1].rank : null;
  const pushSolution = (chosen: ScoredCandidate[], score: number, bonus: number) => {
    let washes = 0;
    if (minToughness) {
      let gap = minToughness - bonus;
      const gains: number[] = [];
      for (const c of chosen) {
        gap -= c.toughness;
        if (c.toughnessPotential > c.toughness && c.item?.kind !== 'scroll') gains.push(c.toughnessPotential - c.toughness);
      }
      gains.sort((a,b) => b-a);
      while (gap > 0 && washes < gains.length) gap -= gains[washes++];
      if (gap > 0) washes++;
    }
    const rank = rankAt(nSlots, washes);
    const last = worst();
    if (last && compareRank(rank,last) >= 0) return;
    const slots: Partial<Record<SolverSlotKey, InventoryItem>> = {};
    const temperPlans: Partial<Record<SolverSlotKey, GraceTemperPlan>> = {};
    for (let i = 0; i < nSlots; i++) {
      const cand = chosen[i];
      const it = cand.item;
      if (it) {
        const slotKey = orderedSlots[i];
        slots[slotKey] = it;
        if (cand.temperTo && it.grace_name && cand.temperTo !== it.grace_name) {
          temperPlans[slotKey] = { from: it.grace_name, to: cand.temperTo };
        }
      }
    }
    const canonKey = buildCanonicalKey(slots, {}, req);
    const raw: RawSolution = { slots, temperPlans, score, canonKey, rank };
    if (points || ((req.swapCores || req.scrollTemper) && minToughness)) {
      const solution = evaluateSolution(raw, req, codexSets, options);
      if (solution.projectedToughness < (minToughness ?? 0) ||
          (points && Object.values(solution.neededAttributes).some(value => value > 200))) return;
      if (solution.remainingPoints != null && solution.remainingPoints < 0) {
        overBudget = true;
        return;
      }
      raw.planned = solution;
      rankAt(nSlots, solution.toughnessTemperNeededSlots.length, 0, 0, solution);
      if (last && compareRank(rank, last) >= 0) return;
    }
    const found = pool.findIndex(s => s.canonKey === canonKey);
    if (found >= 0) {
      if (compareRank(rank, pool[found].rank) >= 0) return;
      pool.splice(found, 1);
    }
    pool.push({ ...raw, rank:rank.slice() });
    pool.sort((a,b) => compareRank(a.rank,b.rank));
    if (pool.length > poolLimit) pool.pop();
  };

  const runPass = (requireMinusOne: boolean) => {
    const need = targets.map((t) =>
      requireMinusOne ? Math.max(1, t.targetPieces - 1) : t.targetPieces,
    );
    const totalNeed = need.reduce((a, b) => a + b, 0);
    if (totalNeed > nSlots) return;
    if (requireMinusOne && !minusOneRem[0]) return;
    for (let t = 0; t < kTargets; t++) {
      if (availRem[0][t] < need[t]) return;
    }
    if (maxWeightTenths != null && minWeightRem[0] > maxWeightTenths) return;


    const counts = new Array(kTargets).fill(0);
    const chosen: ScoredCandidate[] = new Array(nSlots);
    const required = floors && Array.from({length:nSlots + 1}, () => floors.slice());
    const usedUids = new Set<number>();

    // 相同的剩余约束只需保留不被支配的前缀。配对槽还未选完时，另一半
    // 仍需避开已用实物。目标星按命中次数区分，不能只比较当前覆盖种类。
    const pendingPairs = orderedSlots.map((_, idx) =>
      [['main_weapon', 'sub_weapon'], ['acc_1', 'acc_2']].flatMap(pair => {
        const [a, b] = pair.map(key => orderedSlots.indexOf(key as SolverSlotKey)).sort((x, y) => x - y);
        return a < idx && b >= idx ? [a] : [];
      }),
    );
    interface Prefix {
      weight: number;
      curve: Int32Array;
      rank: number[];
    }
    // 小库存直接枚举，免去缓存开销，也为「更轻」「不同基底」保留次优组合。
    const treeSize = lists.reduceRight((size, list) => 1 + size * list.length, 1);
    const useFrontier = treeSize > Math.min(4096, budget);
    const frontiers = orderedSlots.map(() => new Map<string, Prefix[]>());
    const scrollIdx = orderedSlots.indexOf('scroll');
    const scrollWash = lists[scrollIdx].some(c => c.toughnessPotential > c.toughness);
    const dominated = (idx: number, weight: number, minus: boolean) => {
      let key = minus ? '1' : '0';
      for (let i = 0; i < counts.length; i++) key += '/' + Math.min(counts[i], need[i]);
      if (minToughness || bonusCeiling) for (const count of setCounts) key += '/' + count;
      if (required) key += '/' + required[idx].join('/');
      if (bonusCeiling) {
        let bonus = 0;
        for (let i = 0; i < idx; i++) {
          if (chosen[i].item && orderedSlots[i] !== 'sub_weapon') bonus += capacityBonus(chosen[i].item!);
        }
        key += '/' + bonus;
      }
      for (let j = 2; j < basisIndex; j++) key += '/' + total[j];
      for (const pos of pendingPairs[idx]) key += '/' + chosen[pos].uid;
      // 绘卷最后加工，不能把它的收益和防具收益交换。
      const curve = prefix[idx];
      const threshold = (minToughness ?? 0) - guaranteedToughness - minToughnessRem[idx];
      if (minToughness && scrollWash && curve[0] < threshold) {
        let armors = 0;
        for (let i = 0; i < idx; i++) {
          if (i !== scrollIdx && chosen[i].toughnessPotential > chosen[i].toughness) armors++;
        }
        key += '/' + armors;
        if (scrollIdx < idx) key += '/' + (chosen[scrollIdx].toughnessPotential - chosen[scrollIdx].toughness);
      }
      const cache = frontiers[idx];
      let entries = cache.get(key);
      if (!entries) {
        if (cache.size >= 4096) return false;
        entries = [];
        cache.set(key, entries);
      }
      // 在最重的后缀也能穿、或最弱的后缀也够韧时，超额的余量不再影响排序。
      if (!points) weight = Math.max(weight, cap - maxWeightRem[idx]);
      const quality = rankAt(idx, 0);
      outer: for (const prev of entries) {
        if (prev.weight > weight || compareRank(prev.rank, quality) > 0) continue;
        for (let j = 0; j < curve.length; j++) if (prev.curve[j] < threshold && prev.curve[j] < curve[j]) continue outer;
        return true;
      }
      if (entries.length < 128) entries.push({ weight, curve: curve.slice(), rank: quality.slice() });
      return false;
    };

    const dfs = (idx: number, curWeight: number, curTough: number, curScore: number, gotMinusOne: boolean) => {
      if (truncated) return;
      if (nodesVisited >= budget) {
        truncated = true;
        return;
      }

      nodesVisited++;
      for (let j = 0; j < mins.length; j++) if (total[j+2] + rem[idx][j+2] < mins[j]) return;
      const bonus = minToughness ? setBonus(idx, requireMinusOne) : 0;
      if (minToughness && curTough + bonus + available(idx, curWeight) < minToughness) return;
      if (idx === nSlots) {
        if (requireMinusOne && !gotMinusOne) return;

        for (let t = 0; t < kTargets; t++) {
          if (counts[t] < need[t]) return;
        }
        pushSolution(chosen, curScore, bonus);
        return;
      }

      // Weight pruning
      if (maxWeightTenths != null && curWeight + minWeightRem[idx] > maxWeightTenths) return;
      // Minus-one pruning
      if (requireMinusOne && !gotMinusOne && !minusOneRem[idx]) return;

      // Remaining slot & target feasibility pruning
      let deficit = 0;
      let requiredTempers = 0;
      for (let t = 0; t < kTargets; t++) {
        const remNeed = need[t] - counts[t];
        if (remNeed > 0) {
          if (availRem[idx][t] < remNeed) return;
          requiredTempers += Math.max(0, remNeed - nativeRem[idx][t]);
          deficit += remNeed;
        }
      }
      if (deficit > nSlots - idx) return;

      const last = worst();
      if (last) {
        let lost = 0;
        let washes = 0;
        if (bounds && minToughness) {
          const { tables, stride, width, maxWash, maxLoss } = bounds;
          const remaining = tables[idx];
          const weight = maxWeightTenths == null ? 0 : cap - curWeight;
          const scrollGain = scrollIdx < idx ? chosen[scrollIdx].toughnessPotential - chosen[scrollIdx].toughness : 0;
          const gap = minToughness - bonus;
          while (lost < maxLoss && curTough + remaining[lost * stride + maxWash * width + weight] < gap) lost++;
          // 仅在神宝数排在加工数之前时，才能将两个边界绑定。
          const start = (objective === 'cost' ? maxLoss : lost) * stride + weight;
          outer: for (; washes <= maxWash; washes++) {
            for (let used = 0; used <= washes; used++) {
              const prefixMax = used ? Math.max(prefix[idx][used], prefix[idx][used - 1] + scrollGain) : prefix[idx][0];
              if (prefixMax + remaining[start + (washes - used) * width] >= gap) break outer;
            }
          }
        }
        if (compareRank(rankAt(idx, washes, requiredTempers, lost), last) >= 0) return;
      }

      if (useFrontier && idx > 0 && dominated(idx, maxWeightTenths == null ? 0 : curWeight, gotMinusOne)) return;
      const list = ranked[idx];
      const slotKey = orderedSlots[idx];
      const checkDup = PAIRED_SLOTS.has(slotKey);
      const remSlots = nSlots - idx;
      const mustHitTarget = deficit === remSlots;
      const mustProvideMinusOne = requireMinusOne && !gotMinusOne && !minusOneRem[idx + 1];

      for (let i = 0; i < list.length; i++) {
        const {c: cand, set, values} = list[i];
        if (checkDup && cand.item && usedUids.has(cand.uid)) continue;
        if (!requireMinusOne && cand.hasMinusOne) continue;
        if (mustProvideMinusOne && !cand.hasMinusOne) continue;
        const tIdx = cand.targetIdx;
        if (mustHitTarget && (tIdx < 0 || counts[tIdx] >= need[tIdx])) continue;
        if (cand.temperTo && tIdx >= 0 && counts[tIdx] >= need[tIdx]) continue;
        const nextWeight = curWeight + cand.weightTenths;
        if (maxWeightTenths != null && nextWeight + minWeightRem[idx + 1] > maxWeightTenths) continue;
        const nextTough = curTough + cand.toughnessPotential;
        if (minToughness && nextTough + bonus + available(idx + 1, nextWeight) < minToughness) continue;
        if (required && points) {
          const next = required[idx + 1];
          let used = 0;
          for (let j = 0; j < next.length; j++) {
            next[j] = Math.max(required[idx][j], cand.item?.stat_reqs?.[j] ?? 0);
            used += next[j] - 5;
          }
          if (used > points.level) {
            overBudget = true;
            continue;
          }
        }
        if (bounds) {
          const prev = prefix[idx];
          const next = prefix[idx + 1];
          next[0] = prev[0] + cand.toughness;
          for (let j = 1; j < next.length; j++) {
            next[j] = cand.item?.kind === 'scroll' ? prev[j] + cand.toughness
              : Math.max(prev[j] + cand.toughness, prev[j - 1] + cand.toughnessPotential);
          }
        }
        if (set >= 0) setCounts[set]++;
        for (let j = 0; j < total.length; j++) total[j] += values[j];
        if (tIdx >= 0) counts[tIdx]++;
        if (checkDup && cand.item) usedUids.add(cand.uid);
        chosen[idx] = cand;

        dfs(idx + 1, nextWeight, nextTough, curScore + cand.score, gotMinusOne || cand.hasMinusOne);

        if (set >= 0) setCounts[set]--;
        for (let j = 0; j < total.length; j++) total[j] -= values[j];
        if (checkDup && cand.item) usedUids.delete(cand.uid);
        if (tIdx >= 0) counts[tIdx]--;
        if (truncated) return;
      }
    };

    dfs(0, 0, 0, 0, false);
  };

  // Pass 1: with -1 (if any target exists and -1 is available)
  if (minusOneRem[0]) {
    runPass(true);
  }
  // Pass 2: without -1 (needed when 0 targets, or when no -1 exists, or when an even higher-scoring build doesn't need -1)
  const pinnedHasMinusOne = Object.values(req.pinnedSlots).some((it) => it && itemHasMinusOne(it));
  if (!pinnedHasMinusOne && !truncated) {
    const rawSum = targets.reduce((a, t) => a + t.targetPieces, 0);
    if (rawSum <= nSlots) {
      runPass(false);
    }
  }

  return {
    pool,
    overBudget,
    nodesVisited,
    truncated,
    candidateTotal,
    slotCandidates,
    pinnedEtherealConflict: null,
  };
}

function diagnoseFailure(
  items: readonly InventoryItem[],
  req: SolverRequest,
  codexSets: readonly SetBonusDef[],
  getItemStyle: (item: InventoryItem) => StyleKind | null,
  core: InternalRunResult,
): DiagnosisItem[] {
  const out: DiagnosisItem[] = [];
  const targets = normalizeTargets(req.targets);
  const defByName = new Map(codexSets.map((s) => [s.name, s]));
  if (core.overBudget && req.pointBudget) {
    out.push({tone:'warn', title:`Lv.${req.pointBudget.level} 的点数不足以满足部分组合`,
      detail:'可尝试更轻的装备、减少必带条件或放宽敏捷和坚忍度。'});
  }

  if (core.pinnedEtherealConflict) {
    out.push({
      tone: 'danger',
      title: '必带装备与当前条件冲突',
      detail: core.pinnedEtherealConflict,
    });
  }

  if (!core.pinnedEtherealConflict && needsAA(req) && !core.slotCandidates.get('scroll')?.length) {
    out.push({tone: 'warn', title: '缺少可用的刚之深奥', detail: '请检查绘卷是否解锁、是否已有刚之深奥，或允许加工绘卷并核对可洗槽。'});
  }
  // 1. Theoretical slot math check
  const rawSlotNeed = targets.reduce((sum, t) => sum + t.targetPieces, 0);
  const minusOneSlotNeed = targets.reduce((sum, t) => sum + Math.max(1, t.targetPieces - 1), 0);
  if (minusOneSlotNeed > SOLVER_SLOTS.length) {
    out.push({
      tone: 'danger',
      title: '目标总件数超过单风格槽位上限',
      detail: `当前目标即使计入八尺「-1」仍需要 ${minusOneSlotNeed} 个槽位，超过单风格上限 ${SOLVER_SLOTS.length} 槽（10 件装备 + 1 张已解锁绘卷）。请减少某项套装的目标件数。`,
    });
    return out;
  }

  // 2. Check -1 availability
  const hasMinusOneInCandidates = Array.from(core.slotCandidates.values()).some((list) =>
    list.some((c) => c.hasMinusOne),
  );
  if (!core.pinnedEtherealConflict && rawSlotNeed > SOLVER_SLOTS.length && !hasMinusOneInCandidates) {
    out.push({
      tone: 'danger',
      title: '缺少「组合效果的所需装备数 -1」饰品',
      detail: `当前目标总计 ${rawSlotNeed} 件，必须依赖带「-1」词条的饰品（如八尺琼勾玉），但在当前筛选条件下未找到可用物品。`,
    });
  }

  // 3. Per-target slot availability & grace-temper hints
  const useMinusOneForCheck = hasMinusOneInCandidates;
  for (const t of core.pinnedEtherealConflict ? [] : targets) {
    const need = useMinusOneForCheck ? Math.max(1, t.targetPieces - 1) : t.targetPieces;
    const matchedSlots: SolverSlotKey[] = [];
    const missingSlots: SolverSlotKey[] = [];
    const targetIdx = targets.indexOf(t);

    for (const { key } of SOLVER_SLOTS) {
      const list = core.slotCandidates.get(key) ?? [];
      const hasMatch = list.some((c) => c.item && c.targetIdx === targetIdx);
      if (hasMatch) matchedSlots.push(key);
      else missingSlots.push(key);
    }

    if (matchedSlots.length < need) {
      const isRestricted = isRestrictedGrace(t.setName);
      const isTemperable = isTemperableTargetGrace(t.setName, defByName);
      const haveDesc = matchedSlots.length > 0
        ? `可用槽位：${matchedSlots.map((k) => SLOT_LABEL.get(k)).join('、')}`
        : '当前筛选条件下没有任何匹配槽位';

      let extraHint = '';
      if (isRestricted) {
        extraHint = ' 该恩宠属于修罗战场 21+ 受限恩宠，无法在锻造铺洗出，必须靠原件凑齐。';
      } else if (isTemperable && !req.allowGraceTemper && missingSlots.length > 0) {
        const temperableSlots = missingSlots.filter((k) => {
          const list = core.slotCandidates.get(k) ?? [];
          return list.some((c) => c.item && isTemperableGracePiece(c.item) && !c.pinned);
        });
        if (temperableSlots.length > 0) {
          extraHint = ` 提示：${temperableSlots.map((k) => SLOT_LABEL.get(k)).join('、')}有可洗恩宠胚子，开启「允许洗恩宠」即可纳入求解。`;
        }
      }

      out.push({
        tone: 'danger',
        title: `「${t.setName}」可用槽位不足（缺 ${need - matchedSlots.length} 槽）`,
        detail: `目标 ${t.targetPieces} 件${useMinusOneForCheck ? `（含 -1 需 ${need} 件）` : ''}${t.requireEthereal ? ' · 要求全神宝' : ''}，当前仅在 ${matchedSlots.length} 个槽位找到可用装备（${haveDesc}）。${extraHint}`,
      });
    }
  }

  // 4. Counterfactual constraint relaxation probes (pinpoint the true blocker!)
  // 全部单项试算共用预算。耗尽时不猜测哪些条件可以放宽。
  let remainingNodes = 60000;
  const probe = (patch: Partial<SolverRequest>) => {
    if (remainingNodes <= 0) return [];
    const next = { ...req, ...patch, nodeBudget: Math.min(12000, remainingNodes) };
    const r = runCoreSearch(items, next, codexSets, getItemStyle, 5, 2);
    remainingNodes -= r.nodesVisited;
    return r.pool.map(raw => raw.planned ?? evaluateSolution(raw, next, codexSets))
      .filter(solution => solution.projectedToughness >= (minToughnessForTarget(next.toughness) ?? 0));
  };

  if (req.agility !== 'any' && !req.powerSkill && probe({powerSkill:true}).length) {
    out.push({tone:'info',title:'计入刚力之法可达标',detail:'仅在已装备该技能时勾选。',action:{kind:'power',label:'已装备，计入 +10%'}});
  }
  if (minToughnessForTarget(req.toughness) && !req.swapCores && probe({swapCores:true}).length) {
    out.push({tone:'info',title:'更换阳魂核可达标',detail:'应用前请核对阴阳箱与快捷键变化。',action:{kind:'cores',label:'允许更换阳魂核'}});
  }
  if (!req.immediate && !req.scrollTemper && req.limits) {
    const example = probe({ scrollTemper: true })[0];
    if (example) {
      const details: string[] = [];
      const coreInfo = describeCoreToughness(example, req.attributes.magic);
      if (coreInfo) details.push(`示例已计入${coreInfo}。`);
      if (example.slots.scroll && example.washTargets.scroll) {
        const gain = example.washTargets.scroll - itemAffixToughness(example.slots.scroll);
        const before = example.projectedToughness - gain;
        const target = minToughnessForTarget(req.toughness)!;
        details.push(`该方案洗卷前坚忍度 ${before}，距 ${target} 还差 ${target - before} 点。`);
      }
      if (example.needUltimate) details.push('需洗出刚之深奥。');
      details.push('实际洗法请在观星中核对。');
      out.push({tone:'info',title:'计入绘卷加工潜力可达标',detail:details.join(''),action:{kind:'scroll',label:'允许洗绘卷'}});
    }
  }
  if (req.immediate && probe({immediate:false}).length) {
    out.push({tone:'info',title:'加工规划有可用方案',detail:'点击上方「返回加工规划」，恢复原来的加工和加点设置。'});
  }
  if (!req.allowGraceTemper && targets.some((t) => isTemperableTargetGrace(t.setName, defByName))) {
    if (probe({ allowGraceTemper: true }).length > 0) {
      out.push({
        tone: 'warn',
        title: '开启「允许洗恩宠」即可配出方案',
        detail: '当前仅使用现成恩宠；你的仓库中有足够的可洗恩宠武器/防具胚子，开启后求解器会挑选最强星号胚子并标注洗恩宠路线。',
        action: { kind: 'enable_temper', label: '开启允许洗恩宠' },
      });
    }
  }

  if (req.agility !== 'any') {
    const relaxed = probe({ agility: 'any' });
    if (relaxed.length > 0) {
      const lightest = relaxed.reduce((best, cur) =>
        (cur.weightTenths ?? Infinity) < (best.weightTenths ?? Infinity) ? cur : best,
      );
      const wtInfo =
        lightest.weightRatio != null
          ? `放宽敏捷限制后可配出方案，找到的示例负重为 ${lightest.weightRatio.toFixed(1)}%（${lightest.agility ?? '—'} 敏）`
          : '放宽敏捷限制后可配出方案（部分装备缺少重量数据）';
      out.push({
        tone: 'warn',
        title: `负重限制过紧（当前要求 ${req.agility} 敏）`,
        detail: `${wtInfo}。请核对刚力之法或放宽敏捷档位。`,
        action: { kind: 'relax_agility', label: '放宽至不限敏捷' },
      });
    }
  }

  if (req.toughness && req.toughness !== 'any') {
    if (req.allowToughnessTemper === false && probe({ allowToughnessTemper: true }).length > 0) {
      out.push({
        tone: 'warn',
        title: `计入「防具洗坚忍度」即可达到 ${req.toughness} 韧`,
        detail: '当前仅统计防具与词条现有坚忍度；勾选计入锻造铺加工坚忍度（头/胸/手/足 +8，腿甲 +11）后即可找到可行方案。',
        action: { kind: 'enable_toughness_temper', label: '计入防具洗坚忍度' },
      });
    } else {
      const relaxed = probe({ toughness: 'any' });
      if (relaxed.length > 0) {
        const toughest = relaxed.reduce((best, cur) =>
          cur.toughnessPotential > best.toughnessPotential ? cur : best,
        );
        out.push({
          tone: 'warn',
          title: `坚忍度要求过高（当前要求 ${req.toughness} 韧 ≥ ${minToughnessForTarget(req.toughness)}）`,
          detail: `放宽坚忍度后可配出方案，找到的示例坚忍度为 ${toughest.toughness}（加工上限 ${toughest.toughnessPotential}）。可检查阳魂核、武家与加工选项。`,
          action: { kind: 'relax_toughness', label: '放宽至不限坚忍度' },
        });
      }
    }
  }

  if (req.statMode === 'fit_current') {
    if (probe({ statMode: 'any' }).length > 0) {
      out.push({
        tone: 'warn',
        title: '当前加点未满足部分装备的属性门槛',
        detail: '取消「保留当前加点」后可按等级自动加点，剩余点数可自行分配。',
        action: { kind: 'relax_stat', label: '改用自动加点' },
      });
    }
  }

  if (req.location === 'backpack') {
    if (probe({ location: 'all' }).length > 0) {
      out.push({
        tone: 'warn',
        title: '仓库中有可凑齐配装的装备',
        detail: '当前仅搜索背包；扩大范围至「背包 + 仓库」后即可配出完整方案。',
        action: { kind: 'relax_location', label: '搜索背包 + 仓库' },
      });
    }
  }

  if (req.minRarity > 0) {
    if (probe({ minRarity: 0 }).length > 0) {
      out.push({
        tone: 'warn',
        title: '最低品质筛选过滤掉了关键部件',
        detail: '放宽最低品质至「不限」即可找到可行配装。',
        action: { kind: 'relax_rarity', label: '放宽品质至不限' },
      });
    }
  }

  if (req.lockedOnly) {
    if (probe({ lockedOnly: false }).length > 0) {
      out.push({
        tone: 'warn',
        title: '未锁定装备中有可凑齐的部件',
        detail: '取消勾选「仅用已锁定装备」即可找到可行配装。',
        action: { kind: 'relax_locked', label: '允许未锁定装备' },
      });
    }
  }

  for (const {key, label} of SOLVER_SLOTS) {
    if (req.pinnedSlots[key]) {
      const pinnedSlots = {...req.pinnedSlots};
      delete pinnedSlots[key];
      if (probe({pinnedSlots}).length) out.push({
        tone: 'warn', title: label + '固定后无法达标', detail: '仅取消这个位置的固定，保留其他已固定装备。',
        action: { kind: 'release_pin', slot: key, label: '取消固定' + label },
      });
    }
    if (key === 'scroll') continue;
    const base = req.bases?.[key];
    if (!base?.required) continue;
    const bases = {...req.bases, [key]: {...base, required: false}};
    if (probe({bases}).length) out.push({
      tone: 'warn', title: label + '基底限制过严',
      detail: `仅用所选的 ${base.ids.length} 种基底无法达标。保留这些偏好，允许使用其他${label}后可配出方案。`,
      action: { kind: 'relax_base', slot: key, label: label + '改为优先选择' },
    });
  }
  for (const name of req.preferredStars) {
    if (!req.starMinimums?.[name]) continue;
    if (probe({starMinimums: {...req.starMinimums, [name]: 0}}).length) out.push({
      tone: 'warn', title: `★${name} 达不到 ${req.starMinimums[name]} 次`,
      detail: '取消这条最低次数要求即可达标，仍会优先选择该词条。',
      action: {kind: 'relax_star', name, label: '取消★' + name + '保底'},
    });
  }
  if (req.mainWeaponCategory && req.mainWeaponCategory !== 'all' && probe({mainWeaponCategory:'all'}).length) {
    out.push({tone:'warn', title:'主武器类型受限', detail:'只放宽主武器类型即可配出方案。',
      action:{kind:'relax_main', label:'不限主武器类型'}});
  }
  if (req.subWeaponCategory && req.subWeaponCategory !== 'all' && probe({subWeaponCategory:'all'}).length) {
    out.push({tone:'warn', title:'副武器类型受限', detail:'只放宽副武器类型即可配出方案。',
      action:{kind:'relax_sub', label:'不限副武器类型'}});
  }
  if (((req.mainWeaponEnhancedArtMode ?? 'any') !== 'any' || req.mainWeaponEnhancedArts?.length)
    && probe({mainWeaponEnhancedArtMode:'any', mainWeaponEnhancedArts:[]}).length) {
    out.push({tone:'warn', title:'强化武技受限', detail:'放宽强化武技要求即可达标，保留主副武器类型。',
      action:{kind:'relax_art', label:'不限强化武技'}});
  }

  if (out.length === 0) {
    out.push({
      tone: 'warn',
      title: '本次未找到满足全部条件的组合',
      detail: '请核对设为「仅限所选」的基底、星号次数、槽位竞争和品质要求。',
    });
  }

  return out;
}

export function solveBuild(
  items: readonly InventoryItem[],
  req: SolverRequest,
  codexSets: readonly SetBonusDef[],
  getItemStyle: (item: InventoryItem) => StyleKind | null,
): SolverResult {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const maxResults = Math.max(1, Math.min(10, req.maxResults ?? DEFAULT_MAX_RESULTS));
  const poolLimit = Math.max(16, maxResults * 4);
  const diversityCap = maxResults > 1 ? 2 : 1;

  const points = planningBudget(req);
  const aaLevel = points && computeCharacterLevel({...points.minimums, stamina:Math.max(150, points.minimums.stamina)});
  if (needsAA(req) && points && aaLevel && aaLevel > points.level) {
    return {solutions: [], elapsedMs: 0, nodesVisited: 0, truncated: false, alternativesTruncated: false, candidateTotal: 0,
      diagnosis: [{tone:'warn', title:`刚 150 至少需要 Lv.${aaLevel}`,
        detail:`当前 Lv.${points.level}，还差 ${aaLevel - points.level} 点。可先将 AA 档放宽至 A 档。`}]};
  }
  if (needsAA(req) && !points && req.attributes.stamina < 150) {
    const advice = req.immediate
      ? '可返回加工规划并使用自动加点，或手动调整加点。'
      : '可在进阶筛选中取消「保留当前加点」，或手动调整加点。';
    return {solutions: [], elapsedMs: 0, nodesVisited: 0, truncated: false, alternativesTruncated: false, candidateTotal: 0,
      diagnosis: [{tone: 'warn', title: 'AA 需要刚 ≥150', detail: `当前方案刚 ${req.attributes.stamina}。${advice}`}]};
  }
  const pinnedSlots = {...req.pinnedSlots};
  for (const {key} of SOLVER_SLOTS) {
    const pin = pinnedSlots[key];
    if (pin) pinnedSlots[key] = items.find(i=>draftItemKey(i) === draftItemKey(pin)
      && i.inv_index === pin.inv_index && i.item_id === pin.item_id) ?? pin;
  }
  req = {...req, pinnedSlots};
  const core = runCoreSearch(items, req, codexSets, getItemStyle, poolLimit, diversityCap);
  const candidates = selectDiverseTop(core.pool, maxResults, req);
  const evaluate = (raw: RawSolution) => raw.planned ?? evaluateSolution(raw, req, codexSets);
  const cost = (s:SolverSolution) => s.temperCount + s.toughnessTemperNeededSlots.length + Number(s.needUltimate);
  const solutions: SolverSolution[] = [];
  const add = (s:SolverSolution, label:string) => {
    if (solutions.length >= maxResults || solutions.some(x => x.id === s.id)) return;
    if (s.projectedToughness < (minToughnessForTarget(req.toughness) ?? 0)) return;
    solutions.push({...s,label});
  };
  if (candidates.length) add(evaluate(candidates[0]),'首选');
  const best = solutions[0];
  let alternativesTruncated = false;
  if (best && maxResults > 1) {
    const probeAlternative = (objective:'cost'|'reuse') => {
      // 默认每个备选视角 35,000 个节点，继续搜索时与首选预算一起翻倍。
      const nodeBudget = Math.ceil((req.nodeBudget ?? DEFAULT_NODE_BUDGET) * 35_000 / DEFAULT_NODE_BUDGET);
      const search = runCoreSearch(items, { ...req, nodeBudget }, codexSets, getItemStyle, 1, 1, objective);
      core.nodesVisited += search.nodesVisited;
      alternativesTruncated ||= search.truncated;
      return search.pool.length ? evaluate(search.pool[0]) : null;
    };
    if (cost(best) && (minToughnessForTarget(req.toughness) || best.needUltimate)) {
      const cheaper = probeAlternative('cost');
      if (cheaper && cost(cheaper) < cost(best)) add(cheaper,'少加工');
    }
    if (req.reserved?.size || Object.keys(req.draftSlots ?? {}).length) {
      const reused = probeAlternative('reuse');
      const retained = (s:SolverSolution) => SOLVER_SLOTS.filter(({key})=>s.slots[key] && s.slots[key]===req.draftSlots?.[key]).length;
      const conflicts = (s:SolverSolution) => SOLVER_SLOTS.filter(({key})=>{
        const item = s.slots[key];
        const grace = item && req.reserved?.get(draftItemKey(item))?.grace;
        return grace && grace !== (s.temperPlans[key]?.to ?? item?.grace_name);
      }).length;
      if (reused && conflicts(best)>conflicts(reused) && Object.keys(reused.slots).length >= Object.keys(best.slots).length) add(reused, '避开备料冲突');
      else if (reused && reused.reused > best.reused) add(reused,'共用备料');
      else if (reused && retained(reused)>retained(best)) add(reused,'少换装');
    }
    for (const raw of candidates.slice(1)) {
      if (solutions.length >= maxResults) break;
      const next = evaluate(raw);
      const different = solutions.every(other=>SOLVER_SLOTS.some(({key})=>{
        if (isPendantSlot(key,req)) return false;
        const a = other.slots[key], b = next.slots[key];
        return a?.item_id !== b?.item_id || a?.enhanced_martial_art_name !== b?.enhanced_martial_art_name ||
          a?.effects.filter(e=>e.is_star).map(e=>e.name).join('|') !== b?.effects.filter(e=>e.is_star).map(e=>e.name).join('|');
      }));
      if (next.preferredStarHits.length > best.preferredStarHits.length) add(next, '目标更全');
      else if (next.etherealCount > best.etherealCount) add(next, '更多神宝');
      else if (cost(next) < cost(best)) add(next, '少加工');
      else if (next.weightTenths != null && best.weightTenths != null && next.weightTenths < best.weightTenths) add(next,'更轻');
      else if (next.toughness > best.toughness) add(next,'现有坚忍度更高');
      else if (different && !solutions.some(s=>s.label==='不同词条或基底')) add(next,'不同词条或基底');
    }
  }
  const diagnosis =
    solutions.length === 0
      ? core.truncated ? [{tone: 'warn' as const, title:'达到搜索上限', detail:'本次未搜到满足条件的组合，可以继续搜索。'}] : diagnoseFailure(items, req, codexSets, getItemStyle, core)
      : [];

  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    solutions,
    diagnosis,
    elapsedMs: Math.max(0, Math.round(end - start)),
    nodesVisited: core.nodesVisited,
    truncated: core.truncated,
    alternativesTruncated,
    candidateTotal: core.candidateTotal,
  };
}

// ---------------------------------------------------------------------------
// Global Solver Templates (localStorage, cross-save, never binds item UIDs)
// ---------------------------------------------------------------------------

const SOLVER_TEMPLATES_KEY = 'nioh3_solver_templates_v1';

export const DEFAULT_SOLVER_CONFIG: SolverTemplateConfig = {
  style: 'samurai',
  targets: [],
  swapCores: true,
  scrollTemper: true,
  allowGraceTemper: true,
  agility: 'B',
  toughness: 'any',
  allowToughnessTemper: true,
  minRarity: 4,
  location: 'all',
  lockedOnly: false,
  statMode: 'any',
  mainWeaponCategory: 'all',
  subWeaponCategory: 'all',
  mainWeaponEnhancedArtMode: 'any',
  mainWeaponEnhancedArts: [],
  subWeaponAsPendant: true,
  rangedAsPendant: true,
  preferredStars: [],
};

export function normalizeSolverTemplateConfig(raw: unknown): SolverTemplateConfig {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const style: SolverStyle = obj.style === 'ninja' ? 'ninja' : 'samurai';
  const rawTargets = Array.isArray(obj.targets) ? obj.targets : [];
  const targets: SolverSetTarget[] = [];
  const seenSets = new Set<string>();
  for (const item of rawTargets) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const setName = typeof rec.setName === 'string' ? rec.setName.trim() : '';
    const pieces = typeof rec.targetPieces === 'number' && Number.isFinite(rec.targetPieces)
      ? Math.max(2, Math.min(7, Math.round(rec.targetPieces)))
      : 2;
    if (!setName || seenSets.has(setName)) continue;
    seenSets.add(setName);
    targets.push({ setName, targetPieces: pieces, requireEthereal: Boolean(rec.requireEthereal) });
    if (targets.length >= 4) break;
  }
  const agility: AgilityTarget = obj.agility === 'AA' || obj.agility === 'A' || obj.agility === 'B' || obj.agility === 'any'
    ? obj.agility
    : DEFAULT_SOLVER_CONFIG.agility;
  const toughness: ToughnessTarget =
    obj.toughness === 'B' || obj.toughness === 'A' || obj.toughness === 'AA' || obj.toughness === 'any'
      ? obj.toughness
      : 'any';
  const allowToughnessTemper =
    typeof obj.allowToughnessTemper === 'boolean' ? obj.allowToughnessTemper : true;
  const minRarity = obj.minRarity === 0 || obj.minRarity === 4 || obj.minRarity === 5
    ? obj.minRarity
    : DEFAULT_SOLVER_CONFIG.minRarity;
  const location: SolverLocation = obj.location === 'backpack' ? 'backpack' : 'all';
  const statMode: StatConstraintMode = obj.statMode === 'fit_current' ? 'fit_current' : 'any';
  const mainWeaponCategory = typeof obj.mainWeaponCategory === 'string' && obj.mainWeaponCategory.trim()
    ? obj.mainWeaponCategory.trim()
    : 'all';
  const subWeaponCategory = typeof obj.subWeaponCategory === 'string' && obj.subWeaponCategory.trim()
    ? obj.subWeaponCategory.trim()
    : 'all';
  const mainWeaponEnhancedArtMode: SolverEnhancedArtMode =
    obj.mainWeaponEnhancedArtMode === 'has' || obj.mainWeaponEnhancedArtMode === 'none'
      ? obj.mainWeaponEnhancedArtMode
      : 'any';
  const mainWeaponEnhancedArts = Array.isArray(obj.mainWeaponEnhancedArts)
    ? Array.from(new Set(obj.mainWeaponEnhancedArts.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)))
    : [];
  const preferredStars = Array.isArray(obj.preferredStars)
    ? Array.from(new Set(obj.preferredStars.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)))
    : [];

  const bases: SolverExtras['bases'] = {};
  for (const {key} of STYLE_EQUIP_SLOTS) {
    const basis = (obj.bases as SolverExtras['bases'])?.[key];
    if (!Array.isArray(basis?.ids)) continue;
    const ids = basis.ids.filter((n: number) => Number.isInteger(n) && n > 0);
    if (ids.length) bases[key] = {ids, required: basis.required === true};
  }
  const starMinimums: Record<string, number> = {};
  for (const star of preferredStars) {
    const min = Number((obj.starMinimums as SolverExtras['starMinimums'])?.[star]);
    if (Number.isInteger(min) && min > 0) starMinimums[star] = Math.min(11, min);
  }
  return {
    ...(typeof obj.fixedEffect === 'string' && obj.fixedEffect.trim() && { fixedEffect: obj.fixedEffect.trim() }),
    style, targets, bases, starMinimums, powerSkill: obj.powerSkill === true,
    swapCores: obj.swapCores === undefined ? DEFAULT_SOLVER_CONFIG.swapCores : obj.swapCores === true,
    scrollTemper: obj.scrollTemper === undefined ? DEFAULT_SOLVER_CONFIG.scrollTemper : obj.scrollTemper === true,
    immediate: obj.immediate === true,
    clanToughness: Math.max(0, Math.min(99, Math.floor(Number(obj.clanToughness) || 0))),
    allowGraceTemper: typeof obj.allowGraceTemper === 'boolean' ? obj.allowGraceTemper : true,
    agility,
    toughness,
    allowToughnessTemper,
    minRarity,
    location,
    lockedOnly: Boolean(obj.lockedOnly),
    statMode,
    mainWeaponCategory,
    subWeaponCategory,
    mainWeaponEnhancedArtMode,
    mainWeaponEnhancedArts,
    subWeaponAsPendant: typeof obj.subWeaponAsPendant === 'boolean' ? obj.subWeaponAsPendant : true,
    rangedAsPendant: typeof obj.rangedAsPendant === 'boolean' ? obj.rangedAsPendant : true,
    preferredStars,
  };
}

export function loadSolverTemplates(): SolverTemplate[] {
  try {
    const raw = localStorage.getItem(SOLVER_TEMPLATES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object' && typeof (t as Record<string, unknown>).id === 'string'))
      .map((t) => ({
        id: String(t.id),
        name: typeof t.name === 'string' && t.name.trim() ? t.name.trim() : '未命名配装模板',
        config: normalizeSolverTemplateConfig(t.config),
        updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : Date.now(),
      }));
  } catch {
    return [];
  }
}

export function saveSolverTemplates(templates: readonly SolverTemplate[]): boolean {
  try {
    localStorage.setItem(SOLVER_TEMPLATES_KEY, JSON.stringify(templates));
    return true;
  } catch {
    return false;
  }
}

export function upsertSolverTemplate(
  list: readonly SolverTemplate[],
  input: { id?: string; name: string; config: SolverTemplateConfig },
): { templates: SolverTemplate[]; saved: SolverTemplate } {
  const name = input.name.trim() || '未命名配装模板';
  const config = normalizeSolverTemplateConfig(input.config);
  const now = Date.now();
  const existingIdx = input.id ? list.findIndex((t) => t.id === input.id) : -1;
  if (existingIdx >= 0) {
    const updated: SolverTemplate = { id: list[existingIdx].id, name, config, updatedAt: now };
    const next = [...list];
    next[existingIdx] = updated;
    return { templates: next, saved: updated };
  }
  const created: SolverTemplate = {
    id: `stpl-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name,
    config,
    updatedAt: now,
  };
  return { templates: [created, ...list], saved: created };
}

export function deleteSolverTemplate(list: readonly SolverTemplate[], id: string): SolverTemplate[] {
  return list.filter((t) => t.id !== id);
}

export function describeSolverConfig(config: SolverTemplateConfig): string {
  const parts: string[] = [config.style === 'samurai' ? '武士' : '忍者'];
  if (config.targets.length > 0) {
    parts.push(
      config.targets
        .map((t) => `${t.setName.replace(/的恩宠$/, '')}${t.targetPieces}${t.requireEthereal ? '神宝' : ''}`)
        .join('+'),
    );
  }
  parts.push(config.immediate ? '免洗方案' : config.allowGraceTemper ? '可洗恩宠' : '不洗恩宠');
  if (config.immediate || config.statMode === 'fit_current') parts.push('保留当前加点');
  if (config.swapCores) parts.push('可换阳魂核');
  if (!config.immediate && config.scrollTemper) parts.push('可洗绘卷');
  if (config.fixedEffect) parts.push('固有词条 ' + config.fixedEffect);
  if (config.bases && Object.keys(config.bases).length) parts.push('指定基底 ' + Object.keys(config.bases).length);
  if (config.agility !== 'any') parts.push(`${config.agility}敏`);
  if (config.toughness && config.toughness !== 'any') parts.push(`${config.toughness}韧`);
  if (config.minRarity === 5) parts.push('仅神宝');
  else if (config.minRarity === 4) parts.push('神器+');
  if (config.preferredStars.length > 0) parts.push(`★偏好${config.preferredStars.length}条`);
  return parts.join(' · ');
}
