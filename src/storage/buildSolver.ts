import { equipmentWeight } from '../data/armorWeights';
import type { InventoryItem, SetBonusDef, StyleKind } from '../types';
import {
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
  type UnmetStatReq,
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
export type AgilityTarget = 'any' | 'A' | 'B';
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

export interface SolverRequest {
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
  maxResults?: number;
  nodeBudget?: number;
}

export interface SolverTemplateConfig {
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
  toughnessTemperNeededSlots: string[];
  canReachToughnessAA: boolean;
  etherealCount: number;
  starCount: number;
  preferredStarHits: { name: string; count: number }[];
  preferredStarTotal: number;
  totalPlus: number;
  unmetReqs: UnmetStatReq[];
  neededAttributes: Record<AttributeKey, number>;
  extraAttrPoints: number;
  minLevelNeeded: number;
}

export type DiagnosisAction =
  | { kind: 'enable_temper'; label: string }
  | { kind: 'enable_toughness_temper'; label: string }
  | { kind: 'relax_agility'; label: string }
  | { kind: 'relax_toughness'; label: string }
  | { kind: 'relax_rarity'; label: string }
  | { kind: 'relax_stat'; label: string }
  | { kind: 'relax_location'; label: string }
  | { kind: 'relax_locked'; label: string }
  | { kind: 'clear_pins'; label: string }
  | { kind: 'relax_weapons'; label: string };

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

function itemWeightTenths(item: InventoryItem, slot: SolverSlotKey): number | null {
  if (!WEIGHT_SLOTS.has(slot)) return 0;
  const mass = equipmentWeight(item);
  return mass ? mass.tenths : null;
}

function itemMatchesSlot(
  item: InventoryItem,
  slot: SolverSlotKey,
  style: SolverStyle,
  getItemStyle: (item: InventoryItem) => StyleKind | null,
  req: SolverRequest,
): boolean {
  if (slot === 'scroll') {
    return item.kind === 'scroll' && item.scroll_unlocked === true;
  }
  if (!itemFitsEquipSlot(item, slot)) return false;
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
  if (req.statMode === 'fit_current' && getUnmetStatReqs(item, req.attributes).length > 0) {
    return false;
  }
  return true;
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
  pinned: boolean;
}

function itemToughnessContribution(
  item: InventoryItem,
  slot: SolverSlotKey,
  allowToughnessTemper: boolean,
): { current: number; potential: number } {
  if (slot === 'sub_weapon') return { current: 0, potential: 0 };
  if (slot === 'scroll' && !item.scroll_unlocked) return { current: 0, potential: 0 };
  const base = item.kind === 'armor' ? (item.base_toughness ?? 0) : 0;
  const affix = itemAffixToughness(item);
  const current = base + affix;
  const temper = allowToughnessTemper ? armorTemperableToughnessBonus(item) : 0;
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
  const unmet = getUnmetStatReqs(item, req.attributes);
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

function pruneBucket(
  list: ScoredCandidate[],
  slot: SolverSlotKey,
  enforceWeight: boolean,
  enforceToughness: boolean,
  diversityCap: number,
): ScoredCandidate[] {
  if (list.length <= 1) return list;
  const dupCap = PAIRED_SLOTS.has(slot) ? Math.max(2, diversityCap) : diversityCap;
  const weightMatters = enforceWeight && WEIGHT_SLOTS.has(slot);
  const toughMatters = enforceToughness && slot !== 'sub_weapon' && list.some((c) => c.toughnessPotential > 0);

  if (!weightMatters && !toughMatters) {
    list.sort((a, b) => b.score - a.score || a.weightTenths - b.weightTenths || a.uid - b.uid);
    return list.slice(0, dupCap);
  }

  if (weightMatters && !toughMatters) {
    // Exact Pareto frontier on (weight ASC, score DESC)
    list.sort((a, b) => a.weightTenths - b.weightTenths || b.score - a.score || a.uid - b.uid);
    const kept: ScoredCandidate[] = [];
    const k = Math.max(PAIRED_SLOTS.has(slot) ? 2 : 1, Math.min(2, diversityCap));
    const topScores: number[] = [];

    for (const cand of list) {
      const threshold = topScores.length >= k ? topScores[k - 1] : -Infinity;
      if (cand.score > threshold) {
        kept.push(cand);
        topScores.push(cand.score);
        topScores.sort((a, b) => b - a);
        if (topScores.length > k) topScores.length = k;
      }
    }
    if (kept.length > 24) {
      const byScore = [...kept].sort((a, b) => b.score - a.score);
      const mustKeep = new Set<ScoredCandidate>([...kept.slice(0, 8), ...byScore.slice(0, 8)]);
      for (let i = 0; i < kept.length && mustKeep.size < 24; i += Math.max(1, Math.floor(kept.length / 16))) {
        mustKeep.add(kept[i]);
      }
      return Array.from(mustKeep).sort((a, b) => b.score - a.score || a.weightTenths - b.weightTenths);
    }
    kept.sort((a, b) => b.score - a.score || a.weightTenths - b.weightTenths);
    return kept;
  }

  // Exact non-dominated frontier on (toughnessPotential DESC, weight ASC if weightMatters, score DESC)
  const k = Math.max(PAIRED_SLOTS.has(slot) ? 2 : 1, Math.min(2, diversityCap));
  list.sort(
    (a, b) =>
      b.toughnessPotential - a.toughnessPotential ||
      (weightMatters ? a.weightTenths - b.weightTenths : 0) ||
      b.score - a.score ||
      a.uid - b.uid,
  );
  const kept: ScoredCandidate[] = [];
  for (const cand of list) {
    let domCount = 0;
    for (const prev of kept) {
      if (
        prev.toughnessPotential >= cand.toughnessPotential &&
        (!weightMatters || prev.weightTenths <= cand.weightTenths) &&
        prev.score >= cand.score
      ) {
        domCount++;
        if (domCount >= k) break;
      }
    }
    if (domCount < k) kept.push(cand);
  }
  if (kept.length > 24) {
    const byScore = [...kept].sort((a, b) => b.score - a.score);
    const byLight = [...kept].sort((a, b) => a.weightTenths - b.weightTenths || b.toughnessPotential - a.toughnessPotential);
    const mustKeep = new Set<ScoredCandidate>([
      ...kept.slice(0, 8),
      ...byScore.slice(0, 8),
      ...(weightMatters ? byLight.slice(0, 8) : []),
    ]);
    for (let i = 0; i < kept.length && mustKeep.size < 24; i += Math.max(1, Math.floor(kept.length / 12))) {
      mustKeep.add(kept[i]);
    }
    return Array.from(mustKeep).sort((a, b) => b.score - a.score || b.toughnessPotential - a.toughnessPotential);
  }
  kept.sort((a, b) => b.score - a.score || b.toughnessPotential - a.toughnessPotential);
  return kept;
}

interface RawSolution {
  slots: Partial<Record<SolverSlotKey, InventoryItem>>;
  temperPlans: Partial<Record<SolverSlotKey, GraceTemperPlan>>;
  score: number;
  canonKey: string;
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
  const neededAttributes = { ...req.attributes };
  for (const it of allPieces) {
    const reqs = it.stat_reqs ?? [];
    for (const attr of NIOH3_ATTRIBUTES) {
      const need = reqs[attr.index] ?? 0;
      if (need > neededAttributes[attr.key]) neededAttributes[attr.key] = need;
    }
  }

  const unmetReqs: UnmetStatReq[] = [];
  let extraAttrPoints = 0;
  for (const attr of NIOH3_ATTRIBUTES) {
    const cur = req.attributes[attr.key] ?? 5;
    const need = neededAttributes[attr.key];
    if (need > cur) {
      extraAttrPoints += need - cur;
      unmetReqs.push({ key: attr.key, name: attr.name, required: need, current: cur, missing: need - cur });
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
  let weightBonusPermille = 0;
  let hasUltimateStamina = false;
  let toughness = 0;
  const armorTemperCandidates: { label: string; bonus: number }[] = [];
  for (const { key, label } of SOLVER_SLOTS) {
    const it = raw.slots[key];
    if (!it || key === 'sub_weapon') continue;
    if (it.kind === 'scroll' && !it.scroll_unlocked) continue;
    if (it.kind === 'armor') {
      toughness += it.base_toughness ?? 0;
      const tBonus = armorTemperableToughnessBonus(it);
      if (tBonus > 0) armorTemperCandidates.push({ label, bonus: tBonus });
    }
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
      if (b.prefix === TOUGHNESS_PREFIX) toughness += b.raw_value;
      if (b.prefix === ULTIMATE_STAMINA_PREFIX) hasUltimateStamina = true;
    }
  }
  const weightLimitTenths = Math.round(
    baseWeightCapacity(req.attributes.stamina, req.style) * (1 + weightBonusPermille / 1000),
  );
  const canReachAA = req.attributes.stamina >= 150 && hasUltimateStamina;
  const { ratio: weightRatio, agility } = loadStats(weightTenths, weightLimitTenths, canReachAA);
  const toughnessTemperBonus = armorTemperCandidates.reduce((sum, c) => sum + c.bonus, 0);
  const toughnessPotential = toughness + toughnessTemperBonus;
  const curToughnessGrade = toughnessGrade(toughness, canReachAA);
  const potToughnessGrade = toughnessGrade(toughnessPotential, canReachAA);
  const reqMinTough = minToughnessForTarget(req.toughness);
  const toughnessTemperNeededSlots: string[] = [];
  if (reqMinTough != null && toughness < reqMinTough) {
    let acc = toughness;
    const sorted = [...armorTemperCandidates].sort((a, b) => b.bonus - a.bonus);
    for (const c of sorted) {
      if (acc >= reqMinTough) break;
      acc += c.bonus;
      toughnessTemperNeededSlots.push(`${c.label}(+${c.bonus})`);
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
      starCount++;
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
    id: raw.canonKey,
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
    toughnessTemperNeededSlots,
    canReachToughnessAA: canReachAA,
    etherealCount,
    starCount,
    preferredStarHits,
    preferredStarTotal,
    totalPlus,
    unmetReqs,
    neededAttributes,
    extraAttrPoints,
    minLevelNeeded: computeCharacterLevel(neededAttributes),
  };
}

function selectDiverseTop(
  pool: RawSolution[],
  maxResults: number,
  req: SolverRequest,
): RawSolution[] {
  const sorted = [...pool].sort((a, b) => b.score - a.score || a.canonKey.localeCompare(b.canonKey));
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

function runCoreSearch(
  items: readonly InventoryItem[],
  req: SolverRequest,
  codexSets: readonly SetBonusDef[],
  getItemStyle: (item: InventoryItem) => StyleKind | null,
  poolLimit: number,
  diversityCap: number,
): InternalRunResult {
  const targets = normalizeTargets(req.targets);
  const defByName = new Map(codexSets.map((s) => [s.name, s]));
  const targetIndexByName = new Map<string, number>();
  const etherealRequiredSets = new Set<string>();
  const temperableTargetIndices: number[] = [];
  const allowTemper = Boolean(req.allowGraceTemper);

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

  const baseLimit = baseWeightCapacity(req.attributes.stamina, req.style);
  const maxWeightTenths =
    req.agility === 'A'
      ? Math.floor((baseLimit * 3) / 10)
      : req.agility === 'B'
        ? Math.floor((baseLimit * 7) / 10)
        : null;
  const minToughness = minToughnessForTarget(req.toughness);
  const allowToughnessTemper = req.allowToughnessTemper !== false;

  // Target sets guaranteed active in valid solutions may also grant Toughness (prefix 60609)
  let guaranteedSetToughness = 0;
  for (const t of targets) {
    const def = defByName.get(t.setName);
    if (!def) continue;
    const extra = getEtherealBonusCandidate(def);
    for (const b of def.bonuses) {
      if (b.pieces > t.targetPieces || (b === extra && !t.requireEthereal)) continue;
      if (b.prefix === TOUGHNESS_PREFIX) guaranteedSetToughness += b.raw_value;
    }
  }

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
        const tough = itemToughnessContribution(pinned, key, allowToughnessTemper);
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
            if (tIdx === nativeTargetIdx) continue;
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
        slotCandidates.set(key, pinnedOpts);
        candidateTotal += 1;
      }
      continue;
    }

    // Group matching items into exact constraint buckets
    const buckets = new Map<string, ScoredCandidate[]>();
    const addToBucket = (cand: ScoredCandidate) => {
      const bucketKey = `${cand.targetIdx}:${cand.hasMinusOne ? 1 : 0}`;
      let arr = buckets.get(bucketKey);
      if (!arr) {
        arr = [];
        buckets.set(bucketKey, arr);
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
      const tough = itemToughnessContribution(it, key, allowToughnessTemper);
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
          if (tIdx === nativeTargetIdx) continue;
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

    const merged: ScoredCandidate[] = [];
    for (const bucket of buckets.values()) {
      merged.push(...pruneBucket(bucket, key, maxWeightTenths != null, minToughness != null, diversityCap));
    }

    // Scroll slot, empty slots, or paired slots with <2 unique physical items may leave a slot empty
    // so sparse inventories (e.g. only 1 accessory or 1 matching weapon) never falsely fail.
    const uniquePhysicalCount = new Set(merged.filter((c) => c.item != null).map((c) => c.uid)).size;
    if (merged.length === 0 || (PAIRED_SLOTS.has(key) && uniquePhysicalCount < 2)) {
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
    } else if (key === 'scroll' && !merged.some((c) => c.targetIdx === -1)) {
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
  const lists = orderedSlots.map((k) => slotCandidates.get(k)!);

  // Suffix bounds
  const availRem: number[][] = Array.from({ length: nSlots + 1 }, () => new Array(kTargets).fill(0));
  const minusOneRem: boolean[] = new Array(nSlots + 1).fill(false);
  const minWeightRem: number[] = new Array(nSlots + 1).fill(0);
  const maxToughnessRem: number[] = new Array(nSlots + 1).fill(0);
  const maxScoreRem: number[] = new Array(nSlots + 1).fill(0);

  for (let i = nSlots - 1; i >= 0; i--) {
    const list = lists[i];
    const hasT = new Array(kTargets).fill(false);
    let hasM = false;
    let minW = Infinity;
    let maxTough = 0;
    let maxS = -Infinity;
    for (const c of list) {
      if (c.targetIdx >= 0) hasT[c.targetIdx] = true;
      if (c.hasMinusOne) hasM = true;
      if (c.weightTenths < minW) minW = c.weightTenths;
      if (c.toughnessPotential > maxTough) maxTough = c.toughnessPotential;
      if (c.score > maxS) maxS = c.score;
    }
    for (let t = 0; t < kTargets; t++) {
      availRem[i][t] = availRem[i + 1][t] + (hasT[t] ? 1 : 0);
    }
    minusOneRem[i] = minusOneRem[i + 1] || hasM;
    minWeightRem[i] = minWeightRem[i + 1] + (Number.isFinite(minW) ? minW : 0);
    maxToughnessRem[i] = maxToughnessRem[i + 1] + maxTough;
    maxScoreRem[i] = maxScoreRem[i + 1] + (Number.isFinite(maxS) ? maxS : 0);
  }

  const budget = req.nodeBudget ?? DEFAULT_NODE_BUDGET;
  let nodesVisited = 0;
  let truncated = false;
  const pool: RawSolution[] = [];
  const seenCanon = new Set<string>();
  let worstPoolScore = -Infinity;

  const pushSolution = (chosen: ScoredCandidate[], score: number) => {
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
    const canonKey = buildCanonicalKey(slots, temperPlans, req);
    if (seenCanon.has(canonKey)) return;
    seenCanon.add(canonKey);

    pool.push({ slots, temperPlans, score, canonKey });
    if (pool.length > poolLimit) {
      pool.sort((a, b) => b.score - a.score || a.canonKey.localeCompare(b.canonKey));
      pool.length = poolLimit;
    }
    if (pool.length === poolLimit) {
      worstPoolScore = pool[pool.length - 1].score;
    }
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
    if (minToughness != null && guaranteedSetToughness + maxToughnessRem[0] < minToughness) return;

    const counts = new Array(kTargets).fill(0);
    const chosen: ScoredCandidate[] = new Array(nSlots);
    const usedUids = new Set<number>();

    const dfs = (idx: number, curWeight: number, curTough: number, curScore: number, gotMinusOne: boolean) => {
      if (truncated) return;
      if (++nodesVisited > budget) {
        truncated = true;
        return;
      }

      if (idx === nSlots) {
        if (requireMinusOne && !gotMinusOne) return;
        if (minToughness != null && curTough + guaranteedSetToughness < minToughness) return;
        for (let t = 0; t < kTargets; t++) {
          if (counts[t] < need[t]) return;
        }
        pushSolution(chosen, curScore);
        return;
      }

      // Score upper-bound pruning
      if (pool.length >= poolLimit && curScore + maxScoreRem[idx] <= worstPoolScore) return;
      // Weight pruning
      if (maxWeightTenths != null && curWeight + minWeightRem[idx] > maxWeightTenths) return;
      // Toughness pruning
      if (minToughness != null && curTough + guaranteedSetToughness + maxToughnessRem[idx] < minToughness) return;
      // Minus-one pruning
      if (requireMinusOne && !gotMinusOne && !minusOneRem[idx]) return;

      // Remaining slot & target feasibility pruning
      let deficit = 0;
      for (let t = 0; t < kTargets; t++) {
        const remNeed = need[t] - counts[t];
        if (remNeed > 0) {
          if (availRem[idx][t] < remNeed) return;
          deficit += remNeed;
        }
      }
      if (deficit > nSlots - idx) return;

      const list = lists[idx];
      const slotKey = orderedSlots[idx];
      const checkDup = PAIRED_SLOTS.has(slotKey);
      const remSlots = nSlots - idx;
      const mustHitTarget = deficit === remSlots;
      const mustProvideMinusOne = requireMinusOne && !gotMinusOne && !minusOneRem[idx + 1];

      for (let i = 0; i < list.length; i++) {
        const cand = list[i];
        if (checkDup && cand.item && usedUids.has(cand.uid)) continue;
        if (mustProvideMinusOne && !cand.hasMinusOne) continue;
        const tIdx = cand.targetIdx;
        if (mustHitTarget && (tIdx < 0 || counts[tIdx] >= need[tIdx])) continue;
        const nextWeight = curWeight + cand.weightTenths;
        if (maxWeightTenths != null && nextWeight + minWeightRem[idx + 1] > maxWeightTenths) continue;
        const nextTough = curTough + cand.toughnessPotential;
        if (minToughness != null && nextTough + guaranteedSetToughness + maxToughnessRem[idx + 1] < minToughness) continue;
        if (pool.length >= poolLimit && curScore + cand.score + maxScoreRem[idx + 1] <= worstPoolScore) continue;

        if (tIdx >= 0) counts[tIdx]++;
        if (checkDup && cand.item) usedUids.add(cand.uid);
        chosen[idx] = cand;

        dfs(idx + 1, nextWeight, nextTough, curScore + cand.score, gotMinusOne || cand.hasMinusOne);

        if (checkDup && cand.item) usedUids.delete(cand.uid);
        if (tIdx >= 0) counts[tIdx]--;
        if (truncated) return;
      }
    };

    dfs(0, 0, 0, 0, false);
  };

  // Pass 1: with -1 (if any target exists and -1 is available)
  if (kTargets > 0 && minusOneRem[0]) {
    runPass(true);
  }
  // Pass 2: without -1 (needed when 0 targets, or when no -1 exists, or when an even higher-scoring build doesn't need -1)
  const pinnedHasMinusOne = Object.values(req.pinnedSlots).some((it) => it && itemHasMinusOne(it));
  if (!pinnedHasMinusOne) {
    const rawSum = targets.reduce((a, t) => a + t.targetPieces, 0);
    if (rawSum <= nSlots) {
      runPass(false);
    }
  }

  return {
    pool,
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

  if (core.pinnedEtherealConflict) {
    out.push({
      tone: 'danger',
      title: '已固定槽位与「全神宝」冲突',
      detail: core.pinnedEtherealConflict,
      action: { kind: 'clear_pins', label: '取消固定槽位' },
    });
    return out;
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
  if (rawSlotNeed > SOLVER_SLOTS.length && !hasMinusOneInCandidates) {
    out.push({
      tone: 'danger',
      title: '缺少「组合效果的所需装备数 -1」饰品',
      detail: `当前目标总计 ${rawSlotNeed} 件，必须依赖带「-1」词条的饰品（如八尺琼勾玉），但在当前筛选条件下未找到可用物品。`,
      action: req.location === 'backpack'
        ? { kind: 'relax_location', label: '扩大至背包 + 仓库' }
        : req.minRarity >= 5
          ? { kind: 'relax_rarity', label: '放宽品质至神器及以上' }
          : undefined,
    });
  }

  // 3. Per-target slot availability & grace-temper hints
  const useMinusOneForCheck = hasMinusOneInCandidates;
  let anySingleTargetShortfall = false;

  for (const t of targets) {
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
      anySingleTargetShortfall = true;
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
  const probe = (patch: Partial<SolverRequest>) => {
    const next = { ...req, ...patch };
    const r = runCoreSearch(items, next, codexSets, getItemStyle, 5, 2);
    return r.pool;
  };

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
      const evaluated = relaxed.map((s) => evaluateSolution(s, { ...req, agility: 'any' }, codexSets));
      const lightest = evaluated.reduce((best, cur) =>
        (cur.weightTenths ?? Infinity) < (best.weightTenths ?? Infinity) ? cur : best,
      );
      const wtInfo =
        lightest.weightRatio != null
          ? `放宽敏捷限制后可配出方案，其中最轻负重为 ${lightest.weightRatio.toFixed(1)}%（${lightest.agility ?? '—'} 敏）`
          : '放宽敏捷限制后可配出方案（部分装备缺少重量数据）';
      out.push({
        tone: 'warn',
        title: `负重限制过紧（当前要求 ${req.agility} 敏）`,
        detail: `${wtInfo}。可尝试提高「刚」加点或放宽敏捷档位。`,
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
        const evaluated = relaxed.map((s) => evaluateSolution(s, { ...req, toughness: 'any' }, codexSets));
        const toughest = evaluated.reduce((best, cur) =>
          cur.toughnessPotential > best.toughnessPotential ? cur : best,
        );
        out.push({
          tone: 'warn',
          title: `坚忍度要求过高（当前要求 ${req.toughness} 韧 ≥ ${minToughnessForTarget(req.toughness)}）`,
          detail: `放宽坚忍度后可配出方案，当前最高坚忍度为 ${toughest.toughness}（洗防具词条可达 ${toughest.toughnessPotential}）。可尝试放宽坚忍度或提高「刚」加点穿更重防具。`,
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
        detail: '放宽为「不限属性（可后补点）」即可找到可行方案，应用时支持一键补齐属性。',
        action: { kind: 'relax_stat', label: '放宽属性门槛' },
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

  if (Object.keys(req.pinnedSlots).length > 0) {
    if (probe({ pinnedSlots: {} }).length > 0) {
      out.push({
        tone: 'warn',
        title: '当前固定的已选槽位占用了关键位置',
        detail: '取消保留当前已选槽位后可以凑出目标套装组合。',
        action: { kind: 'clear_pins', label: '取消固定槽位' },
      });
    }
  }

  if (
    (req.mainWeaponCategory && req.mainWeaponCategory !== 'all') ||
    (req.subWeaponCategory && req.subWeaponCategory !== 'all') ||
    (req.mainWeaponEnhancedArtMode && req.mainWeaponEnhancedArtMode !== 'any') ||
    (req.mainWeaponEnhancedArts && req.mainWeaponEnhancedArts.length > 0)
  ) {
    if (
      probe({
        mainWeaponCategory: 'all',
        subWeaponCategory: 'all',
        mainWeaponEnhancedArtMode: 'any',
        mainWeaponEnhancedArts: [],
      }).length > 0
    ) {
      out.push({
        tone: 'warn',
        title: '武器类型或强化武技限制导致无解',
        detail: '将主/副武器类型与强化武技条件放宽为「不限」后可凑齐目标套装。',
        action: { kind: 'relax_weapons', label: '不限武器条件' },
      });
    }
  }

  if (out.length === 0 || (!anySingleTargetShortfall && out.every((d) => d.tone === 'info'))) {
    out.push({
      tone: 'warn',
      title: '多套目标在相同部位发生槽位竞争',
      detail: '单项套装的槽位数各自足够，但它们集中在相同的几个部位（或同时需要饰品位装八尺），无法互不冲突地塞进 11 个槽位。请尝试调低某项件数或更换其中一套恩宠。',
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

  const core = runCoreSearch(items, req, codexSets, getItemStyle, poolLimit, diversityCap);
  const picked = selectDiverseTop(core.pool, maxResults, req);
  const solutions = picked.map((raw) => evaluateSolution(raw, req, codexSets));
  const diagnosis =
    solutions.length === 0
      ? diagnoseFailure(items, req, codexSets, getItemStyle, core)
      : [];

  const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return {
    solutions,
    diagnosis,
    elapsedMs: Math.max(0, Math.round(end - start)),
    nodesVisited: core.nodesVisited,
    truncated: core.truncated,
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
  const agility: AgilityTarget = obj.agility === 'A' || obj.agility === 'B' || obj.agility === 'any'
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

  return {
    style,
    targets,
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
  parts.push(config.allowGraceTemper ? '可洗恩宠' : '仅现成');
  if (config.agility !== 'any') parts.push(`${config.agility}敏`);
  if (config.toughness && config.toughness !== 'any') parts.push(`${config.toughness}韧`);
  if (config.minRarity === 5) parts.push('仅神宝');
  else if (config.minRarity === 4) parts.push('神器+');
  if (config.preferredStars.length > 0) parts.push(`★偏好${config.preferredStars.length}条`);
  return parts.join(' · ');
}
