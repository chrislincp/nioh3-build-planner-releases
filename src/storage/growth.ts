import { equipmentWeight } from '../data/armorWeights';
import type { InventoryItem } from '../types';
import {
  computeCharacterLevel, getEtherealBonusCandidate, getUnmetStatReqs, STYLE_EQUIP_SLOTS,
  type BuildDraft, type ComputedSetActivation,
} from './builds';

type Style = 'samurai' | 'ninja';
type Attributes = BuildDraft['attributes'];
type Points = readonly (readonly [number, number])[];

// 以实测节点做分段线性估算，末段之外沿末段斜率外推。
function curve(x: number, points: Points) {
  let [left, value] = points[0];
  if (x <= left) return value;
  for (let i = 1; i < points.length; i++) {
    const [right, next] = points[i];
    if (x <= right || i === points.length - 1) {
      return value + (next - value) * (x - left) / (right - left);
    }
    left = right;
    value = next;
  }
  return value;
}

// 每个分段给出截止点及每点增量。等级收益单列，避免体和刚重复计算升级收益。
function gain(value: number, start: number, rates: Points) {
  let total = 0;
  for (const [end, rate] of rates) {
    if (value <= start) break;
    total += (Math.min(end, value) - start) * rate;
    start = end;
  }
  return total;
}

function life(a: Attributes) {
  const level = computeCharacterLevel(a);
  return 880
    + gain(level, 0, [[80, 10], [100, 9], [150, 5], [200, 4], [Infinity, 2]])
    + gain(a.body, 5, [[6, 30], [9, 20], [19, 15], [33, 10], [99, 7], [Infinity, 5]])
    + gain(a.stamina, 5, [[7, 15], [10, 10], [20, 4], [33, 3], [Infinity, 2]]);
}

function power(value: number) {
  return 10 + gain(value, 5, [
    [7, 15], [9, 13], [10, 11], [15, 10], [25, 9], [35, 8], [50, 7],
    [60, 6], [70, 5], [80, 4], [90, 3], [Infinity, 2],
  ]);
}

const ki: Points = [
  [5, 960], [7, 1000], [9, 1020], [10, 1040], [15, 1095], [20, 1125], [25, 1149],
  [30, 1172], [40, 1205], [50, 1237], [54, 1245], [60, 1260], [80, 1306],
  [98, 1345], [99, 1350], [150, 1370],
];
const heartRecovery: Points = [
  [5, 0], [10, 2.6], [15, 4.4], [20, 5.9], [30, 8.1], [40, 9.8], [50, 10.8],
  [54, 11.1], [80, 12.6], [99, 13.5],
];
const intellectRecovery: Points = [
  [5, 294], [10, 304.7], [15, 311.8], [20, 317.8], [25, 322.6], [30, 326.7],
  [40, 333.2], [50, 337.4], [80, 344.5], [90, 346.9], [99, 347.9],
];
const duration: Points = [
  [5, 100], [10, 103.6], [20, 109.3], [30, 113.6], [40, 117.5],
  [50, 121.1], [80, 130.6], [99, 135.3],
];
const kiDamage: Points = [
  [5, 100], [10, 101], [20, 102.6], [30, 103.9], [50, 106], [80, 108.7], [99, 110],
];
// 单位 0.1。刚 200 取自 Lv.504 实机，两个风格独立计算。
const capacity: Record<Style, Points> = {
  samurai: [
    [5, 295], [6, 306], [10, 343], [15, 377], [20, 405], [25, 429], [30, 451],
    [40, 484], [50, 503], [60, 515], [80, 537], [99, 558], [200, 573],
  ],
  ninja: [
    [5, 141], [6, 144], [10, 160], [15, 173], [20, 188], [25, 198], [30, 207],
    [40, 228], [50, 237], [60, 241], [80, 247], [99, 252], [200, 281],
  ],
};

export const TOUGHNESS_PREFIX = 60609;
export const ULTIMATE_STAMINA_PREFIX = 17193;
export type ToughnessGrade = 'C' | 'B' | 'A' | 'AA';

export function toughnessGrade(value: number, canReachAA: boolean): ToughnessGrade {
  if (value >= 320 && canReachAA) return 'AA';
  if (value >= 260) return 'A';
  if (value >= 130) return 'B';
  return 'C';
}

export function itemAffixToughness(item: InventoryItem, magic?: number): number {
  let sum = 0;
  for (const e of item.effects) {
    if (e.is_grace || e.is_set_bonus || e.prefix !== TOUGHNESS_PREFIX) continue;
    if (magic != null && (e.required_magic ?? 0) > magic) continue;
    sum += e.raw_value;
  }
  return sum;
}

export function armorToughnessLabel(item: InventoryItem): string | null {
  const base = item.base_toughness ?? 0;
  const affix = itemAffixToughness(item);
  if (base <= 0 && affix <= 0) return null;
  if (base > 0 && affix > 0) return `坚忍 ${base}+${affix}`;
  if (base > 0) return `坚忍 ${base}`;
  return `坚忍 +${affix}`;
}

/** Max extra toughness temperable on an armor piece at the blacksmith (+8 head/chest/arms/feet, +11 legs)
 *  when it does not already carry a Toughness (60609) effect and has at least one temperable ordinary slot. */
export function armorTemperableToughnessBonus(item: InventoryItem): number {
  if (item.kind !== 'armor') return 0;
  if (item.effects.some((e) => !e.is_grace && !e.is_set_bonus && e.prefix === TOUGHNESS_PREFIX)) {
    return 0;
  }
  const hasOrdinarySlot = item.effects.some(
    (e) => !e.is_fixed && !e.is_star && !e.is_grace && !e.is_set_bonus,
  );
  if (!hasOrdinarySlot) return 0;
  return item.category === '腿甲' ? 11 : 8;
}

export function baseWeightCapacity(stamina: number, style: Style): number {
  return Math.round(curve(stamina, capacity[style]));
}

export function loadStats(weight: number | null, limit: number, canReachAA: boolean) {
  if (weight == null || limit <= 0) return { ratio: null, agility: null };
  const ratio = Math.floor(weight * 1000 / limit) / 10;
  // 等级比较使用未截断的比例，避免刚好超重时仍显示上一档。
  const agility = canReachAA && weight * 5 < limit ? 'AA'
    : weight * 10 <= limit * 3 ? 'A'
    : weight * 10 <= limit * 7 ? 'B'
    : weight <= limit ? 'C' : 'D';
  return { ratio, agility };
}

export interface GrowthInput {
  draft: BuildDraft;
  powerSkill?: boolean;
  clanToughness?: number;
  style: Style;
  itemByUid: ReadonlyMap<number, InventoryItem>;
  scroll: InventoryItem | null;
  sets: readonly ComputedSetActivation[];
}

const tenth = (n: number) => Math.round(n * 10) / 10;

export function estimateGrowth({ draft, style, itemByUid, scroll, sets, powerSkill, clanToughness = 0 }: GrowthInput) {
  const a = draft.attributes;
  const totals = new Map<number, number>();
  const raw = (prefix: number) => totals.get(prefix) ?? 0;
  const add = (prefix: number, value: number) => totals.set(prefix, raw(prefix) + value);
  function apply(item: InventoryItem) {
    if (getUnmetStatReqs(item, a).length) return;
    for (const effect of item.effects) {
      if (effect.is_grace || effect.is_set_bonus || (effect.required_magic ?? 0) > a.magic) continue;
      add(effect.prefix, effect.raw_value);
    }
  }

  let weight: number | null = 0;
  let measured = 0;
  let unverified = 0;
  for (const slot of STYLE_EQUIP_SLOTS) {
    if (slot.key === 'sub_weapon') continue;
    const uid = draft[style][slot.key];
    if (uid == null) continue;
    const item = itemByUid.get(uid);
    // 未达要求的防具仍负重，失联或未知原重则整套不报比例。
    if (slot.group === '防具' || slot.group === '饰品') {
      const mass = item && equipmentWeight(item);
      if (mass?.source === '实测') measured++;
      if (mass?.source === '原重') unverified++;
      weight = mass == null || weight == null ? null : weight + mass.tenths;
    }
    if (item) apply(item);
  }
  if (scroll?.scroll_unlocked) apply(scroll);
  for (const uid of [draft.soulCores.yang_1, draft.soulCores.yang_2]) {
    const core = uid == null ? undefined : itemByUid.get(uid);
    if (core) apply(core);
  }
  for (const set of sets) {
    if (!set.def) continue;
    const extra = getEtherealBonusCandidate(set.def);
    for (const bonus of set.def.bonuses) {
      if (bonus.pieces > set.effectivePieces || (bonus === extra && !set.showEthereal)) continue;
      add(bonus.prefix, bonus.raw_value);
    }
  }

  const limit = Math.round(baseWeightCapacity(a.stamina, style) * (1 + (powerSkill ? .1 : 0) + raw(46078) / 1000));
  const canReachAA = a.stamina >= 150 && totals.has(ULTIMATE_STAMINA_PREFIX);
  let toughnessBase = 0;
  for (const slot of STYLE_EQUIP_SLOTS) {
    if (slot.group !== '防具') continue;
    const uid = draft[style][slot.key];
    if (uid == null) continue;
    const item = itemByUid.get(uid);
    if (item?.base_toughness) toughnessBase += item.base_toughness;
  }
  const toughnessBonus = raw(TOUGHNESS_PREFIX) + clanToughness;
  const toughness = toughnessBase + toughnessBonus;
  return {
    life: Math.round((life(a) + raw(45494)) * (1 + raw(53707) / 1000)),
    ki: Math.round(curve(a.heart, ki)) + raw(32617),
    // 能力成长显示基础恢复，不把战斗中的恢复速度百分比直接乘到面板上。
    recovery: tenth(curve(a.heart, heartRecovery) + curve(a.intellect, intellectRecovery)),
    toughnessBase,
    toughnessBonus,
    toughness,
    toughnessGrade: toughnessGrade(toughness, canReachAA),
    kiDamage: tenth(curve(a.strength, kiDamage)),
    onmyo: power(a.magic) + raw(39916),
    duration: tenth(curve(a.intellect, duration) + raw(30315) / 10),
    power: power(a.skill) + raw(style === 'samurai' ? 32684 : 15089),
    weight, limit, canReachAA, measured, unverified,
  };
}
