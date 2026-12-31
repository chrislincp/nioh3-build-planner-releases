import {
  CLEANUP_TEMPLATES_KEY, cleanupKinds, initialRules, normalizeCleanupRules, type CleanupKind, type CleanupRules,
} from '../../storage/cleanup';
import { readRules, rulesKey, type CleanupBatch } from '../../storage/cleanupStage';

export interface Choice {
  rules: CleanupRules;
  template?: string;
  // 调整其他筛选会取消模板选中态，但件数限制仍来自原模板。
  limitSource?: 'local' | { id: string };
  pinned: Set<number>;
  excluded: Set<number>;
}

export interface Draft {
  base: Choice;
  current: Choice;
  previous?: Choice;
  emptyBatch?: CleanupBatch;
}

export function newDrafts(scope: string, batches: Map<CleanupKind, CleanupBatch>) {
  return Object.fromEntries(cleanupKinds.map(kind => {
    const batch = batches.get(kind);
    let rules: CleanupRules;
    try { rules = readRules(scope, kind); } catch { rules = initialRules(kind); }
    const base: Choice = { rules, limitSource: 'local', pinned: new Set(batch?.pinned), excluded: new Set(batch?.excluded) };
    return [kind, { current: base, base }];
  })) as Record<CleanupKind, Draft>;
}

// 只改来源记录的 limit，不把未确认的筛选、默认补齐字段写回旧配置。
export function removeLimit(scope: string, kind: CleanupKind, draft: Draft): Draft {
  const { current, base, previous } = draft;
  const source = current.limitSource;
  if (source) {
    const key = source === 'local' ? rulesKey(scope, kind) : CLEANUP_TEMPLATES_KEY;
    const raw = JSON.parse(localStorage.getItem(key) ?? 'null');
    const rules = source === 'local' ? raw : raw?.find((t: { id: string; kind: string }) =>
      t?.id === source.id && t.kind === kind)?.rules;
    if (rules?.limit !== current.rules.limit) throw new Error('件数限制已变化');
    rules.limit = 0;
    localStorage.setItem(key, JSON.stringify(raw));
  }
  const clear = (choice: Choice) => {
    const origin = choice.limitSource;
    const same = typeof source === 'object' ? typeof origin === 'object' && source.id === origin.id : source === origin;
    return same ? { ...choice, rules: { ...choice.rules, limit: 0 } } : choice;
  };
  const next = clear(current);
  const prior = previous && clear(previous);
  return { ...draft, base: clear(base), current: next, previous: prior && changed({ base: prior, current: next }) ? prior : undefined };
}

const equal = (a: Set<number>, b: Set<number>) => a.size === b.size && [...a].every(uid => b.has(uid));
export function changed({ current, base }: Draft) {
  return current !== base && (!equal(current.pinned, base.pinned) || !equal(current.excluded, base.excluded)
    || JSON.stringify(normalizeCleanupRules(current.rules)) !== JSON.stringify(normalizeCleanupRules(base.rules)));
}
