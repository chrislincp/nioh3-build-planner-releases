import type { InventoryItem, NativeEdit, StyleKind } from '../types';
import { loadBuildLibrary, STYLE_EQUIP_SLOTS } from './builds';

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
  matchAll: boolean;
  excludeStrict: boolean;
  preference: 'both' | 'stars' | 'quality';
  limit: number;
}

export const defaultCleanupRules: CleanupRules = {
  minRarity: 4, starMode: 'any', stars: [], excludedStars: [],
  enhancedArtMode: 'any', enhancedArts: [],
  matchAll: false, excludeStrict: false, preference: 'both', limit: 0,
};

export function cleanupKind(item: InventoryItem): CleanupKind | undefined {
  switch (item.kind) {
    case 'accessory': return '饰品';
    case 'armor': return '防具';
    case 'melee_weapon':
    case 'ranged_weapon': return '武器';
    case 'soul_core': return '魂核';
  }
}

export function cleanupReferences(scope: string, edits: NativeEdit[]) {
  const library = loadBuildLibrary(scope);
  if (!library) return null;
  const refs = new Map<number, string>();
  for (const plan of library.plans) {
    for (const draft of [plan.draft, plan.saved]) {
      if (!draft) continue;
      for (const slots of [draft.samurai, draft.ninja, draft.soulCores]) {
        for (const uid of Object.values(slots)) {
          if (uid != null && uid >= 0) refs.set(uid, `本地方案 · ${draft.name}`);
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

export function bulkUnlockProtection(item: InventoryItem, references: ReadonlyMap<number, string>) {
  if (item.has_unknown_fields) return '字段待核对';
  if (item.equipped_samurai_slot || item.equipped_ninja_slot) return '穿戴中';
  if (item.equipped_onmyo_seat) return '阴阳箱使用中';
  if (item.referenced_by_sets.length) return `战斗准备 · ${item.referenced_by_sets.join('、')}`;
  return references.get(item.uid);
}

export interface CleanupContext {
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

function groupKey(item: InventoryItem, style: StyleKind | null) {
  if (item.kind === 'soul_core') return `core-${item.item_id}`;
  if (item.kind === 'accessory') return JSON.stringify([style, item.item_id, item.grace_name, item.set_name]);
  return JSON.stringify([item.kind, item.category_id, style, item.item_id, item.is_crucible,
    item.grace_name, item.set_name, item.effects.filter(e => e.is_grace || e.is_set_bonus).map(e => e.prefix).sort()]);
}

export interface CleanupRow {
  item: InventoryItem;
  priority: number;
  hits: number;
  starScore: number;
  starSig: string;
  starValue: number;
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
  if (preference === 'stars') {
    return keeper.starValue >= candidate.starValue;
  }
  return keeper.item.rarity > candidate.item.rarity ||
    (keeper.item.rarity === candidate.item.rarity && keeper.starValue >= candidate.starValue);
}

export function planCleanup(items: InventoryItem[], rules: CleanupRules, ctx: CleanupContext) {
  const groups = new Map<string, CleanupGroup>();
  const starMode = rules.starMode ?? defaultCleanupRules.starMode;
  const includeStars = starMode === 'include' ? rules.stars : [];
  const excludeStars = starMode === 'exclude' ? rules.excludedStars : [];
  const excludedSet = new Set(excludeStars);
  const minRarity = rules.minRarity ?? defaultCleanupRules.minRarity;
  const enhancedArtMode: EnhancedArtRuleMode = rules.enhancedArtMode ?? 'any';
  const includeArts = enhancedArtMode === 'include' ? (rules.enhancedArts ?? []) : [];
  const enhancedArtFilterActive = enhancedArtMode === 'has' || (enhancedArtMode === 'include' && includeArts.length > 0);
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
    const key = groupKey(item, style);
    let group = groups.get(key);
    if (!group) {
      group = { key, style, rows: [] };
      groups.set(key, group);
    }
    const starEffects = item.effects.filter(e => e.is_star);
    const starNames = starEffects.map(e => e.name);
    let matchedCount = 0;
    let priority = -1;
    let starScore = 0;
    let sigEffects = starEffects;
    if (includeStars.length) {
      const hits = includeStars.filter(s => starNames.includes(s));
      const matches = !rules.matchAll || hits.length === includeStars.length;
      if (matches && hits.length) {
        matchedCount = hits.length;
        priority = includeStars.indexOf(hits[0]);
        const topName = hits[0];
        starScore = Math.max(0, ...starEffects.filter(e => e.name === topName)
          .map(e => e.raw_value || e.roll_percent || 0));
      }
    } else if (excludeStars.length) {
      const hasExcluded = starEffects.some(e => excludedSet.has(e.name));
      const validStars = rules.excludeStrict && hasExcluded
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
    const starSig = enhancedArtFilterActive && artName
      ? `${baseStarSig}\x01${artName}`
      : baseStarSig;
    const starValue = uniqueSigNames.length === 1
      ? Math.max(0, ...sigEffects.map(e => e.raw_value || e.roll_percent || 0))
      : sigEffects.reduce((sum, e) => sum + (e.roll_percent ?? e.raw_value ?? 0), 0);

    const guard = protection(item, ctx);
    const isPinned = !guard && ctx.pinned.has(item.uid);
    const isExcluded = !guard && !isPinned && Boolean(ctx.excluded?.has(item.uid));
    const belowMinRarity = !guard && !isPinned && !isExcluded && item.rarity < minRarity;
    const failsEnhancedArt = !guard && !isPinned && !isExcluded && !belowMinRarity && !passesEnhancedArt(item);
    const reason = guard ||
      (isPinned ? '手动保留' :
        isExcluded ? '手动清理' :
        belowMinRarity ? '低于最低保留品质' :
        failsEnhancedArt ? (artName ? '未命中指定强化武技' : '无强化武技') : '');
    const effectiveHits = enhancedArtFilterActive && isWeapon && !failsEnhancedArt && matchedCount === 0
      ? 1
      : matchedCount;
    group.rows.push({
      item, hits: effectiveHits, priority, starScore, starSig, starValue,
      keep: Boolean(guard || isPinned),
      reason,
      protected: Boolean(guard),
      excluded: isExcluded || failsEnhancedArt,
    });
  }
  for (const { rows } of groups.values()) {
    rows.sort(compareQuality);
    const pool = rows.filter(r => !r.excluded && r.item.rarity >= minRarity);
    if (!pool.length) continue;
    const best = pool[0];
    // Protected/pinned rows never consume the per-group star limit quota.
    const rawStarCandidates = pool.filter(
      r => !r.keep && r.hits > 0 && (rules.preference !== 'quality' || r.item.rarity === best.item.rarity),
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
      const top = list[0];
      const dominatingKeeper = existingKeepers.find(k => isDominatedByKeeper(top, k, rules.preference));
      if (dominatingKeeper) {
        for (const r of list) {
          sameStarReason.set(r, dominatingKeeper.item.rarity > r.item.rarity && rules.preference !== 'stars'
            ? '同组有更高品质'
            : dominatingKeeper.starValue > r.starValue ? '同星号有更高数值' : '同星号重复');
        }
      } else {
        starCandidates.push(top);
        for (const r of list.slice(1)) {
          sameStarReason.set(r, top.item.rarity > r.item.rarity && rules.preference !== 'stars'
            ? '同组有更高品质'
            : top.starValue > r.starValue ? '同星号有更高数值' : '同星号重复');
        }
      }
    }

    starCandidates.sort(
      (a, b) => a.priority - b.priority || b.hits - a.hits || b.starScore - a.starScore || compareQuality(a, b),
    );
    const winners = new Set(rules.limit ? starCandidates.slice(0, rules.limit) : starCandidates);
    const keptInPool = pool.filter(r => r.keep || winners.has(r));
    const hasAnyKept = keptInPool.length > 0;
    const hasStarKept = keptInPool.some(
      r => r.hits > 0 && (rules.preference !== 'quality' || r.item.rarity === best.item.rarity),
    );
    const hasBestRarityKept = keptInPool.some(r => r.item.rarity === best.item.rarity);
    const keepBest = !best.keep && !winners.has(best) && (
      !hasAnyKept ||
      (rules.preference !== 'stars' && !hasBestRarityKept) ||
      (rules.preference === 'stars' && !hasStarKept && !hasBestRarityKept)
    );

    for (const row of pool) {
      if (row.keep) continue;
      if (winners.has(row)) {
        row.keep = true;
        const isArtWinner = enhancedArtFilterActive &&
          (row.item.kind === 'melee_weapon' || row.item.kind === 'ranged_weapon') &&
          Boolean(row.item.enhanced_martial_art_name);
        row.reason = isArtWinner && !includeStars.length
          ? (enhancedArtMode === 'include' ? '命中指定强化武技' : '保留强化武技')
          : includeStars.length ? '命中指定星号' : excludeStars.length ? '保留有效星号' : '保留星号';
      } else if (row === best && keepBest) {
        row.keep = true;
        row.reason = rows.length === 1 ? '同组唯一' : hasAnyKept ? '额外保留最高品质' : '组内择优保底';
      } else if (sameStarReason.has(row)) {
        row.reason = sameStarReason.get(row)!;
      } else if (row.hits > 0) {
        row.reason = rules.preference === 'quality' && row.item.rarity < best.item.rarity
          ? '同组有更高品质' : '超出星号保留上限';
      } else {
        row.reason = includeStars.length && row.item.star_count > 0
          ? '未命中指定星号'
          : excludeStars.length && row.item.star_count > 0
            ? (rules.excludeStrict ? '含排除星号' : '仅含排除星号')
            : hasStarKept ? '同组已保留星号' : '同组已有更优或同等物品';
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
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length || a.key.localeCompare(b.key));
}

export interface CleanupTemplate {
  id: string;
  name: string;
  kind: CleanupKind;
  rules: CleanupRules;
}

const CLEANUP_TEMPLATES_KEY = 'nioh3_cleanup_templates_v1';
const VALID_RARITIES = new Set([0, 4, 5]);
const VALID_PREFS = new Set<CleanupRules['preference']>(['both', 'stars', 'quality']);

export function normalizeCleanupRules(raw: unknown): CleanupRules {
  if (!raw || typeof raw !== 'object') return { ...defaultCleanupRules };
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
  return {
    minRarity,
    starMode,
    stars,
    excludedStars,
    enhancedArtMode,
    enhancedArts,
    matchAll: false,
    excludeStrict: false,
    preference,
    limit,
  };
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
        rules: normalizeCleanupRules(rec.rules),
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
  const normalized = normalizeCleanupRules(input.rules);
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

export function describeCleanupRules(rules: CleanupRules): string {
  const parts: string[] = [];
  parts.push(rules.minRarity === 5 ? '仅神宝' : rules.minRarity === 4 ? '神器+' : '品质不限');
  if (rules.starMode === 'include') {
    parts.push(rules.stars.length ? `保留 ${rules.stars.length} 条星号` : '任意星号');
  } else if (rules.starMode === 'exclude') {
    parts.push(rules.excludedStars.length ? `排除 ${rules.excludedStars.length} 条星号` : '任意星号');
  } else {
    parts.push('任意星号');
  }
  if (rules.enhancedArtMode === 'has') parts.push('仅保留有强化武技');
  else if (rules.enhancedArtMode === 'include' && rules.enhancedArts?.length) {
    parts.push(`保留 ${rules.enhancedArts.length} 个强化武技`);
  }
  if (rules.limit > 0) parts.push(`每组≤${rules.limit}件`);
  if (rules.preference === 'stars') parts.push('星号优先');
  else if (rules.preference === 'quality') parts.push('品质优先');
  return parts.join(' · ');
}
