import type { InventoryItem, StatCapBuildResult } from '../types';
import { draftItemKey, itemIdentity, isMaterial, type BuildDraft } from './builds';
import { itemAffixToughness, ULTIMATE_STAMINA_PREFIX } from './growth';
import type { SolverSolution } from './buildSolver';

export interface Material {
  key: string;
  identity: string;
  name: string;
  slot: string;
  grace?: string;
  toughness?: number;
  ultimate?: boolean;
  allowReplaceOtherUltimates?: boolean;
  allowReplaceToughness?: boolean;
  effects?: Record<string, number>;
}
export interface MaterialPlan {
  id: string;
  name: string;
  items: Material[];
}
const storageKey = (scope: string) => 'nioh3_materials_v1:' + scope;

export function loadMaterials(scope: string): MaterialPlan[] | null {
  try {
    const plans = JSON.parse(localStorage.getItem(storageKey(scope)) ?? '[]');
    if (
      !Array.isArray(plans) ||
      !plans.every(
        p =>
          typeof p?.id === 'string' &&
          typeof p.name === 'string' &&
          Array.isArray(p.items) &&
          p.items.every(isMaterial),
      )
    )
      return null;
    return plans;
  } catch {
    return null;
  }
}

export function saveMaterials(scope: string, plans: MaterialPlan[]) {
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(plans));
    return true;
  } catch {
    return false;
  }
}

export function materialPlan(name: string, solution: SolverSolution): MaterialPlan {
  const items: Material[] = [];
  for (const [slot, item] of Object.entries({ ...solution.slots, ...solution.cores })) {
    if (!item) continue;
    items.push({
      key: draftItemKey(item),
      identity: itemIdentity(item),
      slot,
      name: item.name,
      grace: solution.temperPlans[slot as keyof SolverSolution['slots']]?.to ?? item.grace_name ?? undefined,
      toughness: solution.washTargets[slot] ?? (itemAffixToughness(item) || undefined),
      allowReplaceOtherUltimates: slot === 'scroll' && (solution.needUltimate || !!solution.washTargets.scroll) ? true : undefined,
      ultimate:
        slot === 'scroll' &&
        (solution.needUltimate || item.effects.some(e => e.prefix === ULTIMATE_STAMINA_PREFIX)),
    });
  }
  return { id: crypto.randomUUID(), name, items };
}

export function statMaterials(
  name: string,
  build: StatCapBuildResult,
  primary: string,
  inventory: InventoryItem[],
): MaterialPlan {
  const byKey = new Map(inventory.map(i => [draftItemKey(i), i]));
  const items: Material[] = [];
  for (const slot of build.slots) {
    const key = slot.scroll_stable_key ?? String(slot.item_uid);
    const item = byKey.get(key);
    if (!item || item.item_id !== slot.item_id) continue;
    const effects: Record<string, number> = {};
    const contributions = slot.target_contributions?.length
      ? slot.target_contributions
      : [{ effect_name: primary, final_raw: slot.final_raw }];
    for (const t of contributions)
      if (t.final_raw && t.effect_name && t.effect_name !== '坚忍度') {
        effects[t.effect_name] = Math.abs(t.final_raw);
      }
    const replacesToughness = slot.slot_key === 'scroll' && build.replaces_scroll_toughness;
    const armor = slot.action_hint?.match(/坚忍度\s*\+(\d+)/);
    const toughness = (slot.slot_key === 'scroll' && build.scroll_toughness_target) ||
      contributions.find(t => t.effect_name === '坚忍度')?.final_raw;
    items.push({
      key,
      identity: itemIdentity(item),
      name: item.name,
      slot: slot.slot_key,
      effects,
      grace: slot.grace_to ?? item.grace_name ?? undefined,
      toughness: replacesToughness ? undefined : toughness || Number(armor?.[1]) || itemAffixToughness(item) || undefined,
      allowReplaceToughness: replacesToughness || undefined,
      allowReplaceOtherUltimates: slot.slot_key === 'scroll' && !!slot.action_hint || undefined,
      ultimate: item.kind === 'scroll' && item.effects.some(e => e.prefix === ULTIMATE_STAMINA_PREFIX),
    });
  }
  return { id: crypto.randomUUID(), name, items };
}

export function resolveMaterials(plans: MaterialPlan[], inventory: InventoryItem[]) {
  const byKey = new Map(inventory.map(i => [draftItemKey(i), i]));
  const groups = new Map<string, { target: Material; plans: string[]; conflict: boolean }>();
  for (const plan of plans)
    for (const m of plan.items) {
      const k = m.key + '/' + m.identity;
      const prior = groups.get(k);
      if (!prior) {
        groups.set(k, { target: { ...m, effects: { ...m.effects } }, plans: [plan.name], conflict: false });
        continue;
      }
      prior.plans.push(plan.name);
      prior.conflict ||= !!(prior.target.grace && m.grace && prior.target.grace !== m.grace);
      prior.target.grace ??= m.grace;
      prior.target.toughness = Math.max(prior.target.toughness ?? 0, m.toughness ?? 0);
      prior.target.ultimate ||= m.ultimate;
      // 共用一张绘卷时，任一方案需要保留的词条都不能覆盖。
      if (!m.allowReplaceToughness) delete prior.target.allowReplaceToughness;
      if (!m.allowReplaceOtherUltimates) delete prior.target.allowReplaceOtherUltimates;
      for (const [name, value] of Object.entries(m.effects ?? {})) {
        const effects = (prior.target.effects ??= {});
        effects[name] = Math.max(effects[name] ?? 0, value);
      }
    }
  return Array.from(groups.values(), ({ target, plans, conflict }) => {
    const found = byKey.get(target.key);
    const item = found && itemIdentity(found) === target.identity ? found : undefined;
    const tasks: string[] = [];
    if (!item) tasks.push('物品缺失或身份已变');
    else {
      const missing = Object.entries(target.effects ?? {}).filter(
        ([name, value]) => !item.effects.some(e => e.name === name && Math.abs(e.raw_value) >= value),
      );
      const free = item.effects.filter(
        e =>
          !e.is_fixed &&
          !e.is_grace &&
          !e.is_set_bonus &&
          !e.is_star &&
          !target.effects?.[e.name] &&
          e.prefix !== 60609 &&
          e.prefix !== 17193,
      ).length;
      const slots =
        missing.filter(([name]) => !item.effects.some(e => e.name === name)).length +
        Number(!!target.toughness && !itemAffixToughness(item)) +
        Number(!!target.ultimate && !item.effects.some(e => e.prefix === 17193));
      if (plans.length > 1 && slots > free && missing.length) tasks.push('目标词条可能互相覆盖，请复核可洗槽');
      for (const [name] of missing) tasks.push(name);
      if (conflict) tasks.push('恩宠目标冲突，请换备件');
      else if (target.grace && item.grace_name !== target.grace) tasks.push(target.grace);
      if (target.toughness && itemAffixToughness(item) < target.toughness)
        tasks.push('坚忍度 +' + target.toughness);
      if (target.ultimate && !item.effects.some(e => e.prefix === ULTIMATE_STAMINA_PREFIX)) tasks.push('刚之深奥');
    }
    return { target, plans, item, tasks, conflict };
  });
}


// Only the actual pieces in each style (and the shared cores) can carry a target.
// Replacing gear drops stale targets, but moving the same item between slots keeps them.
export function retainTargets(draft: BuildDraft): BuildDraft {
  if (!draft.targets) return draft;
  const targets: BuildDraft['targets'] = {};
  for (const style of ['samurai', 'ninja'] as const) {
    const keys = new Set([...Object.values(draft[style]), ...Object.values(draft.soulCores),
      draft[style === 'samurai' ? 'samuraiScrollKey' : 'ninjaScrollKey']].filter(k => k != null).map(String));
    const kept = draft.targets[style]?.filter(m => keys.has(m.key) && draft.identities?.[m.key] === m.identity);
    if (kept?.length) targets[style] = kept;
  }
  return {...draft, targets};
}

export function draftMaterials(draft: BuildDraft): MaterialPlan[] {
  return (['samurai','ninja'] as const).flatMap(style => {
    const items = draft.targets?.[style];
    return items?.length ? [{
      id: draft.id + '/' + style, name: draft.name + (style === 'samurai' ? ' · 武士' : ' · 忍者'), items,
    }] : [];
  });
}
