import type { InventoryItem, NativeEdit, StyleKind } from '../types';
import { loadMaterials } from './materials';
import { loadBuildLibrary, STYLE_EQUIP_SLOTS, type BuildLibrary, itemIdentity } from './builds';
import { temperableGraces } from '../data/temperableGraces';

export const cleanupKinds = ['饰品', '防具', '武器', '魂核'] as const;
export type CleanupKind = typeof cleanupKinds[number];

export type StarRuleMode = 'any' | 'include' | 'exclude';
export type EnhancedArtRuleMode = 'any' | 'has' | 'include';

export interface CleanupRules {
  minRarity: number;
  starMode: StarRuleMode;
  stars: string[];
  excludedStars: string[];
  enhancedArtMode?: EnhancedArtRuleMode;
  enhancedArts?: string[];
  combination: 'filter' | 'either' | 'both';
  byArt?: boolean;
  mergeTemperableGraces?: boolean;
  skipFallback?: boolean;
  requireSelectedStars?: boolean;
  keepPlus?: number;
  keepBases?: string[];
  keepTradeoffs?: boolean;
  matchAll: boolean;
  excludeStrict: boolean;
  keepOneIfAllExcluded?: boolean;
  preference: 'both' | 'stars' | 'quality';
  limit: number;
}

export const defaultCleanupRules: CleanupRules = {
  minRarity: 4, starMode: 'any', stars: [], excludedStars: [],
  enhancedArtMode: 'any', enhancedArts: [], combination: 'either',
  mergeTemperableGraces: false, skipFallback: false,
  matchAll: false, excludeStrict: false, preference: 'both', limit: 0,
};

export function initialRules(kind: CleanupKind): CleanupRules {
  return {
    ...defaultCleanupRules,
    mergeTemperableGraces: kind === '武器' || kind === '防具',
    byArt: kind === '武器',
  };
}

export function cleanupKind(item: InventoryItem): CleanupKind | undefined {
  switch (item.kind) {
    case 'accessory': return '饰品';
    case 'armor': return '防具';
    case 'melee_weapon':
    case 'ranged_weapon': return '武器';
    case 'soul_core': return '魂核';
  }
}

export function cleanupReferences(scope: string, edits: NativeEdit[], session?: BuildLibrary | null, items?: InventoryItem[]) {
  const library = loadBuildLibrary(scope);
  if (!library) return null;
  const refs = new Map<number, string>();
  const materials = loadMaterials(scope);
  if (!materials) return null;
  const byUid = new Map(items?.filter(i => i.kind !== 'scroll').map(i => [i.uid, itemIdentity(i)]));
  for (const plan of materials) for (const m of plan.items) {
    if (!m.key.startsWith('scrolls:') && (!items || byUid.get(Number(m.key)) === m.identity)) {
      refs.set(Number(m.key), '备料 · ' + plan.name);
    }
  }
  for (const plan of [...library.plans, ...(session?.plans ?? [])]) {
    for (const draft of [plan.draft, plan.saved]) {
      if (!draft) continue;
      for (const slots of [draft.samurai, draft.ninja, draft.soulCores]) {
        for (const uid of Object.values(slots)) {
          if (uid == null || uid < 0) continue;
          const identity = draft.identities?.[String(uid)];
          if (items && identity && byUid.get(uid) !== identity) continue;
          refs.set(uid, `本地方案 · ${draft.name}`);
        }
      }
    }
  }
  for (const edit of edits) {
    if (edit.action === 'rename') continue;
    const { samurai, ninja, soul_cores } = edit.loadout;
    // 绘卷使用独立的 UID 空间，不应占用同 UID 的装备。
    const count = STYLE_EQUIP_SLOTS.length;
    for (const slot of [...samurai.slice(0, count), ...ninja.slice(0, count), ...soul_cores]) {
      if (slot) refs.set(slot.uid, `暂存战斗准备 · ${edit.name}`);
    }
  }
  return refs;
}

export function checkCleanupLocks(
  inventory: InventoryItem[],
  changes: Record<number, {locked: boolean; identity?: string; replacement?: {uid:number; identity:string}}>,
) {
  const index = new Map(inventory.filter(i=>i.kind !== 'scroll').map(i=>[i.uid,i]));
  return Object.entries(changes).every(([key,change])=>{
    const current = index.get(+key);
    if (!current || (change.identity && itemIdentity(current) !== change.identity)) return false;
    if (!change.replacement || change.locked) return true;
    const other = index.get(change.replacement.uid);
    return other && itemIdentity(other) === change.replacement.identity && (changes[other.uid]?.locked ?? other.locked);
  });
}

export function bulkUnlockProtection(item: InventoryItem, references: ReadonlyMap<number, string>) {
  if (item.has_unknown_fields) return '字段待核对';
  if (item.equipped_samurai_slot || item.equipped_ninja_slot) return '穿戴中';
  if (item.equipped_onmyo_seat) return '阴阳箱使用中';
  if (item.referenced_by_sets.length) return `战斗准备 · ${item.referenced_by_sets.join('、')}`;
  return references.get(item.uid);
}

export interface CleanupContext {
  nextDialog?: boolean;
  getStyle: (item: InventoryItem) => StyleKind | null;
  references: ReadonlyMap<number, string>;
  staged: ReadonlySet<number>;
  pinned: ReadonlySet<number>;
  excluded?: ReadonlySet<number>;
}

function protection(item: InventoryItem, ctx: CleanupContext) {
  const reason = bulkUnlockProtection(item, ctx.references);
  if (reason) return reason;
  if (ctx.staged.has(item.uid)) return '已有暂存操作';
}

// 快速清理只合并能明确核对的可洗槽。显示名称相同也不能替代槽位与编号校验。
export function canMergeCleanupGrace(item: InventoryItem): boolean {
  if (item.kind !== 'armor' && item.kind !== 'melee_weapon' && item.kind !== 'ranged_weapon') return false;
  if (item.has_unknown_fields || !item.grace_name || item.set_name || (item.rarity !== 4 && item.rarity !== 5)) return false;
  const slots = item.effects.filter(e => e.is_grace || temperableGraces.has(e.effect_id));
  const slot = slots[0];
  if (slots.length !== 1 || !slot.is_grace || !slot.recognized || slot.is_fixed || slot.is_star || slot.is_set_bonus) return false;
  const entry = temperableGraces.get(slot.effect_id);
  return !!entry && entry[0] === slot.prefix && entry[1] === slot.name && slot.name === item.grace_name;
}

function groupKey(item: InventoryItem, style: StyleKind | null, mergeTemperableGraces = false) {
  if (item.kind === 'soul_core') return `core-${item.item_id}`;
  if (item.kind === 'accessory') return JSON.stringify([style, item.item_id, item.grace_name, item.set_name]);
  const base = [item.kind, item.category_id, style, item.item_id, item.is_crucible];
  if (mergeTemperableGraces && canMergeCleanupGrace(item)) return JSON.stringify(base);
  return JSON.stringify([...base,
    item.grace_name, item.set_name, item.effects.filter(e => e.is_grace || e.is_set_bonus).map(e => e.prefix).sort()]);
}

export interface CleanupRow {
  item: InventoryItem;
  priority: number;
  hits: number;
  starScore: number;
  starSig: string;
  starValue: number;
  values: Map<string, number>;
  artHit: boolean;
  keep: boolean;
  reason: string;
  protected: boolean;
  excluded: boolean;
}
export interface CleanupGroup {
  key: string;
  style: StyleKind | null;
  rows: CleanupRow[];
}

function compareQuality(a: CleanupRow, b: CleanupRow) {
  const x = a.item, y = b.item;
  return y.rarity - x.rarity ||
    Number(Boolean(y.enhanced_martial_art_name)) - Number(Boolean(x.enhanced_martial_art_name)) ||
    y.plus_value - x.plus_value || y.level - x.level ||
    Number(y.locked) - Number(x.locked) || x.uid - y.uid;
}

function compareSameStar(a: CleanupRow, b: CleanupRow, preference: CleanupRules['preference']) {
  if (preference === 'stars') {
    return b.starValue - a.starValue || compareQuality(a, b);
  }
  return b.item.rarity - a.item.rarity || b.starValue - a.starValue || compareQuality(a, b);
}

function isDominatedByKeeper(candidate: CleanupRow, keeper: CleanupRow, preference: CleanupRules['preference']) {
  if (candidate.values.size > 1) {
    if (preference !== 'stars' && candidate.item.rarity > keeper.item.rarity) return false;
    for (const [name, value] of candidate.values) {
      if (!((keeper.values.get(name) ?? NaN) >= value)) return false;
    }
    return true;
  }
  if (preference === 'stars') {
    return keeper.starValue >= candidate.starValue;
  }
  return keeper.item.rarity > candidate.item.rarity ||
    (keeper.item.rarity === candidate.item.rarity && keeper.starValue >= candidate.starValue);
}

export function cleanupTargets(rules: CleanupRules) {
  const includeStars = rules.starMode === 'include' ? rules.stars : [];
  const enhancedArtMode: EnhancedArtRuleMode = rules.enhancedArtMode ?? 'any';
  const includeArts = enhancedArtMode === 'include' ? (rules.enhancedArts ?? []) : [];
  const enhancedArtFilterActive = enhancedArtMode === 'has' || (enhancedArtMode === 'include' && includeArts.length > 0);
  // Art-only and either/both already exclude non-matches before ranking.
  const canSkipFallback = includeStars.length > 0 &&
    !(enhancedArtFilterActive && (rules.combination === 'either' || rules.combination === 'both'));
  const skipFallback = rules.skipFallback === true && canSkipFallback;
  return { includeStars, enhancedArtMode, includeArts, enhancedArtFilterActive, canSkipFallback, skipFallback };
}

export function planCleanup(items: InventoryItem[], rules: CleanupRules, ctx: CleanupContext) {
  const groups = new Map<string, CleanupGroup>();
  const { includeStars, enhancedArtMode, includeArts, enhancedArtFilterActive, skipFallback } = cleanupTargets(rules);
  const excludeStars = rules.starMode === 'exclude' ? rules.excludedStars : [];
  const excludedSet = new Set(excludeStars);
  // 新版指定保留先筛星号，再做品质和重复比较。旧模板仍按原有保底和武技组合处理。
  const requireStars = ctx.nextDialog && rules.requireSelectedStars && includeStars.length > 0;
  // 旧入口仍按原来的「只忽略词条」或「整件清理」处理共用模板。
  const fallback = ctx.nextDialog && rules.keepOneIfAllExcluded && excludeStars.length > 0 && !rules.excludeStrict;
  const fallbackCandidates = new Set<InventoryItem>();
  const minRarity = rules.minRarity ?? defaultCleanupRules.minRarity;
  const passesEnhancedArt = (it: InventoryItem) => {
    if (!enhancedArtFilterActive) return true;
    if (it.kind !== 'melee_weapon' && it.kind !== 'ranged_weapon') return true;
    const art = it.enhanced_martial_art_name ?? null;
    if (enhancedArtMode === 'has') return art !== null;
    return art !== null && includeArts.includes(art);
  };
  for (const item of items) {
    if (!cleanupKind(item)) continue;
    const style = item.kind === 'soul_core' ? null : ctx.getStyle(item);
    const key = groupKey(item, style, rules.mergeTemperableGraces)
      + (rules.byArt ? '/' + (item.enhanced_martial_art_name ?? '') : '');
    let group = groups.get(key);
    if (!group) {
      group = { key, style, rows: [] };
      groups.set(key, group);
    }
    const starEffects = item.effects.filter(e => e.is_star && !e.is_grace && !e.is_set_bonus);
    const starNames = starEffects.map(e => e.name);
    let matchedCount = 0;
    let priority = Number.MAX_SAFE_INTEGER;
    let starScore = 0;
    let sigEffects = starEffects;
    const hasExcluded = excludeStars.length > 0 && starEffects.some(e => excludedSet.has(e.name));
    const rejectItem = hasExcluded && (rules.excludeStrict || !!fallback);
    if (includeStars.length) {
      const hits = includeStars.filter(s => starNames.includes(s));
      const matches = !rules.matchAll || hits.length === includeStars.length;
      if (matches && hits.length) {
        matchedCount = hits.length;
        priority = includeStars.indexOf(hits[0]);
        const topName = hits[0];
        starScore = Math.max(0, ...starEffects.filter(e => e.name === topName)
          .map(e => Math.abs(e.raw_value || e.roll_percent || 0)));
      }
    } else if (excludeStars.length) {
      const validStars = rejectItem
        ? []
        : starEffects.filter(e => !excludedSet.has(e.name));
      sigEffects = validStars;
      matchedCount = validStars.length;
      if (validStars.length) {
        starScore = Math.max(0, ...validStars.map(e => e.roll_percent ?? 0));
      }
    } else {
      matchedCount = starEffects.length;
      if (starEffects.length) {
        starScore = Math.max(0, ...starEffects.map(e => e.roll_percent ?? 0));
      }
    }
    const uniqueSigNames = [...new Set(sigEffects.map(e => e.name))].sort();
    const baseStarSig = uniqueSigNames.join('\0');
    const isWeapon = item.kind === 'melee_weapon' || item.kind === 'ranged_weapon';
    const artName = isWeapon ? (item.enhanced_martial_art_name ?? '') : '';
    const starSig = !ctx.nextDialog && enhancedArtFilterActive && artName
      ? `${baseStarSig}\x01${artName}`
      : baseStarSig;
    const starValue = uniqueSigNames.length === 1
      ? Math.max(0, ...sigEffects.map(e => Math.abs(e.raw_value || e.roll_percent || 0)))
      : sigEffects.reduce((sum, e) => sum + (e.roll_percent ?? e.raw_value ?? 0), 0);

    const guard = protection(item, ctx);
    const extraKeep = rules.keepPlus && item.plus_value >= rules.keepPlus ? '高＋值素材'
      : rules.keepBases?.includes(String(item.item_id)) ? '保留基底' : '';
    // 新版先完整计算自动名单，再追加手动保留，避免影响同组去重、保底和旧限额。
    const isPinned = !ctx.nextDialog && !guard && ctx.pinned.has(item.uid);
    const isExcluded = !guard && !isPinned && Boolean(ctx.excluded?.has(item.uid));
    const filtered = !guard && !isPinned && !isExcluded && !extraKeep;
    const belowMinRarity = filtered && item.rarity < minRarity;
    const artHit = enhancedArtFilterActive && isWeapon && passesEnhancedArt(item);
    const combined = enhancedArtFilterActive && isWeapon && includeStars.length > 0;
    const requiresBoth = combined && rules.combination === 'both';
    const either = !requireStars && combined && rules.combination === 'either';
    const failsArt = filtered && !passesEnhancedArt(item) && !(either && matchedCount);
    const strict = filtered && rejectItem;
    if (fallback && strict && !belowMinRarity && !failsArt) fallbackCandidates.add(item);
    const failsStar = filtered && !!(requireStars || requiresBoth) && !matchedCount;
    const reason = guard || (isPinned ? '手动保留' : isExcluded ? '手动清理' : extraKeep ||
      (belowMinRarity ? '低于最低保留品质' : strict ? '含排除星号' :
        failsArt ? (artName ? '未命中指定强化武技' : '无强化武技') :
        failsStar ? (combined ? '未同时命中指定星号' : '未命中指定星号') : ''));
    const values = new Map(sigEffects.map(e => [e.name, Math.abs(e.raw_value || e.roll_percent || 0)]));
    group.rows.push({
      item, hits: matchedCount, priority, starScore, starSig, starValue, values, artHit,
      keep: Boolean(guard || isPinned || (!isExcluded && extraKeep)),
      reason, protected: Boolean(guard),
      excluded: isExcluded || failsArt || strict || failsStar,
    });
  }
  for (const { rows } of groups.values()) {
    rows.sort(compareQuality);
    // 暂存转仓的未锁装备不能由快清补锁。保留展示，但不让它顶替品质保底或星号留样。
    const pool = rows.filter(r => !r.excluded && r.item.rarity >= minRarity &&
      (r.item.locked || !ctx.staged.has(r.item.uid)));
    if (!pool.length) {
      // 仅从被星号排除的合格物品中挑选。沿用组内品质排序，手动清理和武技不符的不能回流。
      const best = fallback && rows.find(r => fallbackCandidates.has(r.item));
      if (best) {
        best.keep = true;
        best.excluded = false;
        best.reason = '排除后同组无其他可留，择优保留';
      }
      continue;
    }
    const best = pool[0];
    // 新版指定保留时，同一星号组合内比较品质，不能用另一种星号的品质淘汰它。
    const bestByStar = new Map<string, number>();
    if (requireStars && rules.preference === 'quality') {
      for (const row of pool) {
        if (row.hits && !bestByStar.has(row.starSig)) bestByStar.set(row.starSig, row.item.rarity);
      }
    }
    // Protected/pinned rows never consume the per-group star limit quota.
    const rawStarCandidates = pool.filter(
      r => !r.keep && (r.hits > 0 || (r.artHit && (!includeStars.length || rules.combination === 'either'))) &&
        (rules.preference !== 'quality' || r.item.rarity === (bestByStar.get(r.starSig) ?? best.item.rarity)),
    );
    // Deduplicate identical star affixes: keep only the highest-value (and highest-rarity) piece per starSig.
    const sameStarReason = new Map<CleanupRow, string>();
    const keptBySig = new Map<string, CleanupRow[]>();
    for (const r of pool) {
      if (r.keep && r.hits > 0 && r.starSig) {
        const list = keptBySig.get(r.starSig) ?? [];
        list.push(r);
        keptBySig.set(r.starSig, list);
      }
    }
    const candidatesBySig = new Map<string, CleanupRow[]>();
    for (const r of rawStarCandidates) {
      const list = candidatesBySig.get(r.starSig) ?? [];
      list.push(r);
      candidatesBySig.set(r.starSig, list);
    }
    const starCandidates: CleanupRow[] = [];
    for (const [sig, list] of candidatesBySig.entries()) {
      list.sort((a, b) => compareSameStar(a, b, rules.preference));
      const existingKeepers = keptBySig.get(sig) ?? [];
      const frontier: CleanupRow[] = [];
      const dominates = (a: CleanupRow, b: CleanupRow) => rules.keepTradeoffs === false
        ? compareSameStar(a, b, rules.preference) <= 0
        : isDominatedByKeeper(b, a, rules.preference);
      for (const row of list) {
        const better = [...existingKeepers, ...frontier].find(k => dominates(k, row));
        if (better) {
          sameStarReason.set(row, better.item.rarity > row.item.rarity && rules.preference !== 'stars'
            ? '同组有更高品质' : better.starValue > row.starValue ? '同星号有更高数值' : '同星号重复');
          continue;
        }
        for (let i = frontier.length - 1; i >= 0; i--) {
          if (dominates(row, frontier[i])) {
            sameStarReason.set(frontier[i], '同星号有更高数值');
            frontier.splice(i, 1);
          }
        }
        frontier.push(row);
      }
      starCandidates.push(...frontier);
    }

    starCandidates.sort(
      (a, b) => Number(b.artHit && !!b.hits) - Number(a.artHit && !!a.hits) ||
        a.priority - b.priority || b.hits - a.hits || b.starScore - a.starScore || compareQuality(a, b),
    );
    const winners = new Set(rules.limit ? starCandidates.slice(0, rules.limit) : starCandidates);
    const keptInPool = pool.filter(r => r.keep || winners.has(r));
    const hasAnyKept = keptInPool.length > 0;
    const hasStarKept = keptInPool.some(
      r => r.hits > 0 &&
        (rules.preference !== 'quality' || r.item.rarity === (bestByStar.get(r.starSig) ?? best.item.rarity)),
    );
    const hasBestRarityKept = keptInPool.some(r => r.item.rarity === best.item.rarity);
    const keepBest = !skipFallback && !best.keep && !winners.has(best) && (
      !hasAnyKept ||
      (rules.preference !== 'stars' && !hasBestRarityKept) ||
      (rules.preference === 'stars' && !hasStarKept && !hasBestRarityKept)
    );

    for (const row of pool) {
      if (row.keep) continue;
      if (winners.has(row)) {
        row.keep = true;
        const isArtWinner = row.artHit;
        row.reason = isArtWinner && row.hits && includeStars.length ? '命中强化武技与指定星号'
          : isArtWinner && !row.hits
          ? (enhancedArtMode === 'include' ? '命中指定强化武技' : '保留强化武技')
          : includeStars.length ? '命中指定星号' : excludeStars.length ? '保留有效星号' : '保留星号';
      } else if (row === best && keepBest) {
        row.keep = true;
        row.reason = rows.length === 1 ? '同组唯一' : hasAnyKept ? '额外保留最高品质' : '组内择优保底';
      } else if (sameStarReason.has(row)) {
        row.reason = sameStarReason.get(row)!;
      } else if (row.hits > 0 || (row.artHit && starCandidates.includes(row))) {
        row.reason = rules.preference === 'quality' && row.item.rarity < (bestByStar.get(row.starSig) ?? best.item.rarity)
          ? '同组有更高品质' : '超出星号保留上限';
      } else if (includeStars.length && row.item.star_count > 0) {
        row.reason = '未命中指定星号';
      } else if (excludeStars.length && row.item.star_count > 0) {
        row.reason = rules.excludeStrict ? '含排除星号' : '仅含排除星号';
      } else if (skipFallback) {
        row.reason = '未命中保留条件';
      } else {
        row.reason = hasStarKept ? '同组已保留星号' : '同组已有更优或同等物品';
      }
    }

    // Reflect whitelist priority order in the preview rows even when limit === 0.
    if (includeStars.length) {
      rows.sort((a, b) => {
        if (a.keep !== b.keep) return Number(b.keep) - Number(a.keep);
        if (a.keep && b.keep && a.hits > 0 && b.hits > 0) {
          return a.priority - b.priority || b.hits - a.hits || b.starScore - a.starScore || compareQuality(a, b);
        }
        return compareQuality(a, b);
      });
    }
  }
  if (ctx.nextDialog && ctx.pinned.size) {
    for (const { rows } of groups.values()) {
      for (const row of rows) {
        if (row.protected || !ctx.pinned.has(row.item.uid)) continue;
        row.keep = true;
        row.excluded = false;
        row.reason = '手动保留';
      }
    }
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || a.key.localeCompare(b.key));
}

export interface CleanupTemplate {
  id: string;
  name: string;
  kind: CleanupKind;
  rules: CleanupRules;
}

export const CLEANUP_TEMPLATES_KEY = 'nioh3_cleanup_templates_v1';
const VALID_RARITIES = new Set([0, 4, 5]);
const VALID_PREFS = new Set<CleanupRules['preference']>(['both', 'stars', 'quality']);

export function normalizeCleanupRules(raw: unknown, kind?: CleanupKind): CleanupRules {
  // 旧配置只补缺项，明确关闭的开关继续关闭。
  const defaults = kind ? initialRules(kind) : defaultCleanupRules;
  if (!raw || typeof raw !== 'object') return { ...defaults };
  const value = raw as Partial<CleanupRules> & { selectedOnly?: boolean };
  const stars = Array.isArray(value.stars) && value.stars.every(s => typeof s === 'string')
    ? [...value.stars] : [];
  const excludedStars = Array.isArray(value.excludedStars) && value.excludedStars.every(s => typeof s === 'string')
    ? [...value.excludedStars] : [];
  const minRarity = typeof value.minRarity === 'number' && VALID_RARITIES.has(value.minRarity)
    ? value.minRarity : defaultCleanupRules.minRarity;
  const starMode: StarRuleMode = value.starMode === 'any' || value.starMode === 'include' || value.starMode === 'exclude'
    ? value.starMode
    : (value.selectedOnly ? 'include' : 'any');
  const preference: CleanupRules['preference'] =
    typeof value.preference === 'string' && VALID_PREFS.has(value.preference as CleanupRules['preference'])
      ? value.preference as CleanupRules['preference']
      : defaultCleanupRules.preference;
  const limit = typeof value.limit === 'number' && Number.isInteger(value.limit) && value.limit >= 0
    ? value.limit : defaultCleanupRules.limit;
  const enhancedArtMode: EnhancedArtRuleMode =
    value.enhancedArtMode === 'any' || value.enhancedArtMode === 'has' || value.enhancedArtMode === 'include'
      ? value.enhancedArtMode
      : 'any';
  const enhancedArts = Array.isArray(value.enhancedArts) && value.enhancedArts.every(s => typeof s === 'string')
    ? [...value.enhancedArts] : [];
  const rules: CleanupRules = {
    minRarity,
    starMode,
    stars,
    excludedStars,
    enhancedArtMode,
    enhancedArts,
    combination: value.combination === 'filter' || value.combination === 'either' || value.combination === 'both'
      ? value.combination : defaults.combination,
    byArt: value.byArt === undefined ? !!defaults.byArt : value.byArt === true,
    mergeTemperableGraces: value.mergeTemperableGraces === undefined ? !!defaults.mergeTemperableGraces : value.mergeTemperableGraces === true,
    skipFallback: value.skipFallback === true,
    requireSelectedStars: starMode === 'include' && value.requireSelectedStars === true ? true : undefined,
    keepPlus: typeof value.keepPlus === 'number' && value.keepPlus >= 1 ? Math.floor(value.keepPlus) : undefined,
    keepBases: Array.isArray(value.keepBases) ? value.keepBases.filter(s => typeof s === 'string') : [],
    keepTradeoffs: value.keepTradeoffs !== false,
    matchAll: false,
    excludeStrict: value.excludeStrict === true,
    keepOneIfAllExcluded: starMode === 'exclude' && value.keepOneIfAllExcluded === true && !value.excludeStrict ? true : undefined,
    preference,
    limit,
  };
  const { canSkipFallback, skipFallback } = cleanupTargets(rules);
  rules.skipFallback = skipFallback;
  // 原版可显式恢复保底或放宽为武技、星号任一命中。
  if (rules.combination !== 'both' || (canSkipFallback && !skipFallback)) rules.requireSelectedStars = undefined;
  return rules;
}

export function loadCleanupTemplates(): CleanupTemplate[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CLEANUP_TEMPLATES_KEY) ?? '[]');
    if (!Array.isArray(raw)) return [];
    const out: CleanupTemplate[] = [];
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<CleanupTemplate>;
      if (typeof rec.id !== 'string' || !rec.id.trim()) continue;
      if (typeof rec.name !== 'string' || !rec.name.trim()) continue;
      if (!cleanupKinds.includes(rec.kind as CleanupKind)) continue;
      out.push({
        id: rec.id,
        name: rec.name.trim(),
        kind: rec.kind as CleanupKind,
        rules: normalizeCleanupRules(rec.rules, rec.kind),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function saveCleanupTemplates(templates: CleanupTemplate[]): boolean {
  try {
    localStorage.setItem(CLEANUP_TEMPLATES_KEY, JSON.stringify(templates));
    return true;
  } catch {
    return false;
  }
}

export function upsertCleanupTemplate(
  templates: CleanupTemplate[],
  input: { id?: string; name: string; kind: CleanupKind; rules: CleanupRules },
): { list: CleanupTemplate[]; saved: CleanupTemplate } {
  const cleanName = input.name.trim();
  const normalized = normalizeCleanupRules(input.rules, input.kind);
  if (input.id && templates.some(t => t.id === input.id)) {
    const saved: CleanupTemplate = { id: input.id, name: cleanName, kind: input.kind, rules: normalized };
    return {
      list: templates.map(t => (t.id === input.id ? saved : t)),
      saved,
    };
  }
  const saved: CleanupTemplate = {
    id: `qc-tpl-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    kind: input.kind,
    rules: normalized,
  };
  return { list: [...templates, saved], saved };
}

export function deleteCleanupTemplate(templates: CleanupTemplate[], id: string): CleanupTemplate[] {
  return templates.filter(t => t.id !== id);
}

export function describeCleanupRules(rules: CleanupRules, nextDialog = false): string {
  const parts: string[] = [];
  parts.push(rules.minRarity === 5 ? '仅神宝' : rules.minRarity === 4 ? '神器+' : '品质不限');
  if (rules.starMode === 'include') {
    parts.push(rules.stars.length ? `保留 ${rules.stars.length} 条星号` : '任意星号');
  } else if (rules.starMode === 'exclude') {
    if (nextDialog && rules.excludedStars.length && (rules.keepOneIfAllExcluded || rules.excludeStrict)) {
      parts.push(`排除 ${rules.excludedStars.length} 条星号`, rules.excludeStrict ? '带所选星号的整件待清理' : '旧规则·排除后留一件');
    } else {
      parts.push(rules.excludedStars.length ? `忽略 ${rules.excludedStars.length} 条星号` : '任意星号');
    }
  } else {
    parts.push('任意星号');
  }
  if (rules.enhancedArtMode === 'has') parts.push('有强化武技');
  else if (rules.enhancedArtMode === 'include' && rules.enhancedArts?.length) {
    parts.push(`指定 ${rules.enhancedArts.length} 个强化武技`);
  }
  if (rules.keepPlus) parts.push('＋值 ≥ ' + rules.keepPlus);
  if (rules.byArt) parts.push('按武技分组');
  if (rules.mergeTemperableGraces) parts.push('合并可洗恩宠');
  const { skipFallback, enhancedArtFilterActive, includeStars } = cleanupTargets(rules);
  if (skipFallback) parts.push('只留指定星号');
  if (rules.keepBases?.length) parts.push('保留基底 ' + rules.keepBases.length);
  if (enhancedArtFilterActive && includeStars.length) {
    parts.push(rules.combination === 'either' ? '武技或星号' : rules.combination === 'both' ? '武技且星号' : '先筛武技，再看星号');
  }
  if (!nextDialog && rules.starMode === 'exclude' && rules.excludedStars.length && rules.excludeStrict) parts.push('含忽略星号的整件待清理');
  if (rules.limit > 0) parts.push(nextDialog
    ? `旧规则按星号${enhancedArtFilterActive ? '或武技' : ''}每组最多选 ${rules.limit} 件`
    : `每组≤${rules.limit}件`);
  if (!nextDialog || rules.minRarity !== 5) {
    if (rules.preference === 'stars') parts.push('星号优先');
    else if (rules.preference === 'quality') parts.push('品质优先');
  }
  return parts.join(' · ');
}

export function cleanupRuleChanges(before: CleanupGroup[], after: CleanupGroup[]) {
  const previous = new Set(before.flatMap(g => g.rows.filter(r => r.keep).map(r => r.item.uid)));
  const added: CleanupRow[] = [];
  const dropped: CleanupRow[] = [];
  for (const group of after) {
    for (const row of group.rows) {
      if (row.keep !== previous.has(row.item.uid)) (row.keep ? added : dropped).push(row);
    }
  }
  return { added, dropped };
}
