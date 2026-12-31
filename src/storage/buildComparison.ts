import type { GuardianSpiritState, InventoryItem, SetBonusDef } from '../types';
import {
  computeDraftActiveSets, getEtherealBonusCandidate, indexDraftItems,
  NIOH3_ATTRIBUTES, SOUL_CORE_SLOTS, STYLE_EQUIP_SLOTS,
  type ComputedSetActivation, type BuildAssumptions, type BuildDraft,
} from './builds';
import { estimateGrowth, loadStats } from './growth';
import { draftMaterials, resolveMaterials } from './materials';

type Style = 'samurai' | 'ninja';

export function activeTiers(sets: ComputedSetActivation[]) {
  return sets.flatMap(s => {
    if (!s.def) {
      const estimate = s.effectivePieces > s.equippedPieces ? `，减件后按${s.effectivePieces}件估算` : '';
      return [`${s.displayName}（实穿${s.equippedPieces}件${estimate}，效果待核对）`];
    }
    const extra = getEtherealBonusCandidate(s.def);
    const active = s.def.bonuses.filter(b => b.pieces <= s.effectivePieces && (b !== extra || s.showEthereal));
    return [...new Set(active.map(b => s.displayName + ' ' + b.pieces + '件' + (b === extra ? '（神宝）' : '')))];
  });
}

export function styleSummary(draft: BuildDraft, style: Style, itemByUid: ReadonlyMap<number, InventoryItem>,
  scroll: InventoryItem | null, definitions: SetBonusDef[], assumptions: BuildAssumptions,
  tierMode: 'display' | 'verified' = 'display') {
  const gear = STYLE_EQUIP_SLOTS.flatMap(({key}) => {
    const uid = draft[style][key];
    return uid == null ? [] : [itemByUid.get(uid)];
  });
  const missing = gear.includes(undefined) || (!scroll && !!draft[style === 'samurai' ? 'samuraiScrollKey' : 'ninjaScrollKey']) ||
    [draft.soulCores.yang_1, draft.soulCores.yang_2].some(uid => uid != null && !itemByUid.has(uid));
  const {sets, inactiveItems} = computeDraftActiveSets(gear.filter(it => !!it), scroll, definitions, draft.attributes);
  const growth = estimateGrowth({draft, style, itemByUid, scroll, sets, ...assumptions});
  const {agility} = loadStats(growth.weight, growth.limit, growth.canReachAA);
  // 用原名比较已核实的档位，避免套装名的「＋」变化误报普通档失效。
  const tiers = activeTiers(tierMode === 'verified'
    ? sets.filter(s => s.def).map(s => ({ ...s, displayName: s.name }))
    : sets);
  return {
    missing, tiers, agility, toughnessGrade: growth.toughnessGrade, weightTenths: growth.weight, toughnessValue: growth.toughness,
    inactive: inactiveItems.map(it => it.name),
    load: growth.weight == null ? '未知' : (growth.weight / 10).toFixed(1) + '/' + (growth.limit / 10).toFixed(1) + ' · ' + agility + '敏',
    toughness: growth.toughness + ' · ' + growth.toughnessGrade + '韧',
  };
}

const grades = ['D', 'C', 'B', 'A', 'AA'];

export function swapWarnings(before: Summary, after: Summary) {
  if (before.missing || after.missing) return [];
  const warnings = [];
  if (before.agility && after.agility && grades.indexOf(after.agility) < grades.indexOf(before.agility)) {
    warnings.push(`敏捷 ${before.agility} → ${after.agility}`);
  }
  if (grades.indexOf(after.toughnessGrade) < grades.indexOf(before.toughnessGrade)) {
    warnings.push(`坚忍 ${before.toughnessGrade} → ${after.toughnessGrade}`);
  }
  const lost = before.tiers.filter(t => !after.tiers.includes(t));
  if (lost.length) warnings.push('失去 ' + lost.join('、') + '效果');
  return warnings;
}

function gearLabel(item?: InventoryItem) {
  if (!item) return '缺失或身份已变';
  if (item.kind === 'scroll' && !item.scroll_unlocked) return '未解锁绘卷';
  const effects = item.effects.filter(e => e.recognized !== false && !e.is_set_bonus && !e.is_grace)
    .map(e => (e.is_star ? '★' : '') + e.name + (e.formatted_value || ''));
  return [item.name, 'Lv.' + item.level + (item.plus_value ? ' +' + item.plus_value : ''),
    item.grace_name || item.set_name, item.enhanced_martial_art_name, ...effects].filter(Boolean).join(' · ');
}

// Build a shareable list only from game labels. No local names, notes, IDs, paths or raw save objects.
export function comparisonDetails(draft: BuildDraft, items: InventoryItem[], sets: SetBonusDef[],
  assumptions: BuildAssumptions, spirits: GuardianSpiritState[] = [], onlyStyle?: Style) {
  const {itemByUid, scrollByKey} = indexDraftItems(draft.identities, items);
  const rows = new Map<string, string>();
  const summaries = new Map<Style, ReturnType<typeof styleSummary>>();
  rows.set('加点', NIOH3_ATTRIBUTES.map(a => a.name + draft.attributes[a.key]).join(' '));
  rows.set('估算加成', [assumptions.powerSkill && '刚力之法', assumptions.clanToughness && '武家坚忍度 +' + assumptions.clanToughness].filter(Boolean).join('、') || '无');
  for (const style of ['samurai','ninja'] as const) {
    if (onlyStyle && onlyStyle !== style) continue;
    const label = style === 'samurai' ? '武士 · ' : '忍者 · ';
    const key = style === 'samurai' ? draft.samuraiScrollKey : draft.ninjaScrollKey;
    const spirit = style === 'samurai' ? draft.samuraiGuardianSpiritId : draft.ninjaGuardianSpiritId;
    const scroll = key ? scrollByKey.get(key) : undefined;
    const summary = styleSummary(draft, style, itemByUid, scroll ?? null, sets, assumptions);
    summaries.set(style, summary);
    rows.set(label + '负重 / 坚忍', summary.missing ? '装备缺失，待核对' : summary.load + ' / ' + summary.toughness);
    rows.set(label + '生效套装', summary.missing ? '待核对' : summary.tiers.join('、') || '无');
    if (summary.inactive.length) rows.set(label + '属性不足', summary.inactive.join('、'));
    if (spirit != null) rows.set(label + '守护灵', spirits.find(s => s.save_id === spirit)?.name ?? '待核对');
    for (const slot of STYLE_EQUIP_SLOTS) {
      const uid = draft[style][slot.key];
      if (uid != null) rows.set(label + slot.label, gearLabel(itemByUid.get(uid)));
    }
    if (key) rows.set(label + '绘卷', gearLabel(scroll));
  }
  for (const slot of SOUL_CORE_SLOTS) {
    const uid = draft.soulCores[slot.key];
    if (uid != null) rows.set(slot.label, gearLabel(itemByUid.get(uid)));
  }
  if (onlyStyle) return {rows, summaries};
  const pending = resolveMaterials(draftMaterials(draft), items).filter(r => r.item && r.tasks.length);
  if (pending.length) rows.set('待加工', pending.map(r => r.item!.name + ' → ' + r.tasks.join('、')).join('；'));
  return {rows, summaries};
}

export function comparisonRows(...args: Parameters<typeof comparisonDetails>) {
  return comparisonDetails(...args).rows;
}

type Summary = ReturnType<typeof styleSummary>;
export function gearChanges(before?: Summary, after?: Summary) {
  if (!before || !after || before.missing || after.missing) return null;
  const signed = (value: number) => value > 0 ? '+' + value : String(value);
  const stats = [];
  if (before.weightTenths != null && after.weightTenths != null && before.weightTenths !== after.weightTenths) {
    stats.push('负重 ' + signed((after.weightTenths - before.weightTenths) / 10));
  }
  if (before.toughnessValue !== after.toughnessValue) {
    stats.push('坚忍 ' + signed(after.toughnessValue - before.toughnessValue));
  }
  return {
    stats: stats.join('　'),
    gained: after.tiers.filter(t => !before.tiers.includes(t)),
    lost: before.tiers.filter(t => !after.tiers.includes(t)),
  };
}

export const shareBuild = (rows: Map<string,string>) =>
  ['仁王3 · 配装方案', ...Array.from(rows, ([label, value]) => label + '　' + value)].join('\n');
