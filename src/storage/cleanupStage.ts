import type { InventoryItem, StagedLock, TransferDirection } from '../types';
import { itemIdentity } from './builds';
import {
  checkCleanupLocks, cleanupKind, cleanupKinds, initialRules, normalizeCleanupRules, planCleanup,
  type CleanupContext, type CleanupKind, type CleanupRules,
} from './cleanup';

export const rulesKey = (scope: string, kind: CleanupKind) => `nioh3_cleanup_v1:${scope}:${kind}`;

export function readRules(scope: string, kind: CleanupKind): CleanupRules {
  const raw = localStorage.getItem(rulesKey(scope, kind));
  return raw === null ? initialRules(kind) : normalizeCleanupRules(JSON.parse(raw), kind);
}

// 同一分类共享一份仅在当前会话有效的范围。记录原先无需变更的物品，改规则时也能重新判断。
export interface CleanupBatch {
  nextDialog?: boolean;
  rules: string;
  pinned: Set<number>;
  excluded: Set<number>;
  range: Map<number, 'all' | 'lock'>;
  applied: Set<number>;
}

export interface CleanupRequest {
  nextDialog?: boolean;
  kind: CleanupKind;
  rules: CleanupRules;
  pinned: ReadonlySet<number>;
  excluded: ReadonlySet<number>;
  emptyBatch?: CleanupBatch;
  stage?: { uids: number[]; mode: 'all' | 'lock' };
}

type Locks = Record<number, StagedLock>;
type Transfers = Record<number, TransferDirection>;

export function cleanupInput(originals: InventoryItem[], locks: Locks, transfers: Transfers) {
  const staged = new Set<number>();
  const stagedUnlocks = new Set<number>();
  const batches = new Map<CleanupKind, CleanupBatch>();
  const counts = new Map<CleanupKind, number>();
  const items = originals.map(item => {
    const kind = cleanupKind(item);
    if (!kind) return item;
    const uid = item.uid;
    const op = locks[uid];
    const move = transfers[uid];
    if (op?.cleanup) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      if (op.cleanupBatch) batches.set(kind, op.cleanupBatch);
    }
    // 转仓与自动锁定可以同时存在。重算前后均保护转仓品，只排除手动解锁。
    if (move || (op && !op.cleanup)) {
      staged.add(uid);
      if (op && !op.cleanup && !op.locked) stagedUnlocks.add(uid);
    }
    // 清理不能用自己的暂存结果参与择优。
    const locked = op && !op.cleanup ? op.locked : item.locked;
    const location = move === 'to_backpack' ? 'backpack' : move === 'to_storehouse' ? 'storehouse' : item.location;
    return locked === item.locked && location === item.location ? item : { ...item, locked, location } as InventoryItem;
  });
  return { items, staged, stagedUnlocks, batches, counts };
}

type Context = Pick<CleanupContext, 'getStyle' | 'references' | 'nextDialog'>;

// 预览与核对使用相同范围。逐件撤销或手动改过的操作不能因后续调规则而复活。
export function cleanupRange(
  category: InventoryItem[], locks: Locks, staged: ReadonlySet<number>,
  previous?: CleanupBatch, stage?: CleanupRequest['stage'],
) {
  const range = new Map(previous?.range);
  for (const uid of previous?.applied ?? []) {
    if (!locks[uid]?.cleanup) range.delete(uid);
  }
  for (const { uid } of category) {
    if (!previous && locks[uid]?.cleanup) range.set(uid, locks[uid].locked ? 'lock' : 'all');
    if (staged.has(uid)) range.delete(uid);
  }
  if (stage) {
    for (const uid of stage.uids) {
      if (!staged.has(uid) && range.get(uid) !== 'all') range.set(uid, stage.mode);
    }
  }
  return range;
}

export function willLockKeeper(item: InventoryItem, range: CleanupBatch['range'], staged: ReadonlySet<number>) {
  return range.has(item.uid) && !item.locked && !item.has_unknown_fields && !staged.has(item.uid);
}

// 预览、暂存和写入前都从同一原始快照计算。只替换一个分类的自动操作。
export function reconcileCleanup(
  originals: InventoryItem[], locks: Locks, transfers: Transfers, ctx: Context, request: CleanupRequest,
) {
  const { kind, rules, pinned, excluded, stage } = request;
  const { items, staged, stagedUnlocks, batches } = cleanupInput(originals, locks, transfers);
  const category = items.filter(i => cleanupKind(i) === kind);
  const previous = batches.get(kind) ?? request.emptyBatch;
  const next = { ...locks };
  const ids = new Set(category.map(i => i.uid));
  if (stage?.uids.some(uid => !ids.has(uid))) return null;
  const range = cleanupRange(category, locks, staged, previous, stage);
  for (const item of category) {
    if (locks[item.uid]?.cleanup) delete next[item.uid];
  }
  const batch: CleanupBatch = {
    nextDialog: request.nextDialog,
    rules: JSON.stringify(normalizeCleanupRules(rules)), range, applied: new Set(),
    pinned: new Set([...pinned].filter(uid => ids.has(uid))),
    excluded: new Set([...excluded].filter(uid => ids.has(uid))),
  };
  const groups = planCleanup(category.filter(i => !stagedUnlocks.has(i.uid)), rules, {
    ...ctx, staged, pinned, excluded, nextDialog: batch.nextDialog,
  });
  let lock = 0, unlock = 0;
  for (const { rows } of groups) {
    const kept = rows.filter(r => r.keep);
    for (const { item } of kept) {
      if (!willLockKeeper(item, range, staged)) continue;
      next[item.uid] = { locked: true, identity: itemIdentity(item), cleanup: true, cleanupBatch: batch };
      batch.applied.add(item.uid);
      lock++;
    }
    const backup = kept.find(r => r.item.locked)?.item ?? kept.find(r => next[r.item.uid]?.locked)?.item;
    if (kept.length && !backup) {
      // 本次因替代品不在范围内而跳过的解锁，不能在下次仅补锁时被连带执行。
      for (const { keep, item } of rows) {
        if (!keep && item.locked) range.delete(item.uid);
      }
      continue;
    }
    for (const { keep, item } of rows) {
      if (keep || !item.locked || item.has_unknown_fields || staged.has(item.uid) || range.get(item.uid) !== 'all') continue;
      next[item.uid] = {
        locked: false, identity: itemIdentity(item), cleanup: true, cleanupBatch: batch,
        replacement: backup && { uid: backup.uid, identity: itemIdentity(backup) },
      };
      batch.applied.add(item.uid);
      unlock++;
    }
  }
  return checkCleanupLocks(originals, next) ? { next, lock, unlock, batch } : null;
}

export function outdatedCleanupKinds(
  scope: string, originals: InventoryItem[], locks: Locks, transfers: Transfers, ctx: Context,
  check: 'preview' | 'write' = 'preview',
) {
  const { batches, counts } = cleanupInput(originals, locks, transfers);
  const current = (kind: CleanupKind) => {
    if (!counts.has(kind)) return true;
    const batch = batches.get(kind);
    if (!batch) return false;
    let rules: CleanupRules;
    try { rules = readRules(scope, kind); } catch { return false; }
    if (batch.rules !== JSON.stringify(normalizeCleanupRules(rules))) return false;
    // 切换入口后先按当前预览检查去留差异，避免追加时悄悄改动原范围。写入只复核已确认的规则。
    const result = reconcileCleanup(originals, locks, transfers, ctx, {
      kind, rules, pinned: batch.pinned, excluded: batch.excluded,
      nextDialog: check === 'write' ? batch.nextDialog : ctx.nextDialog,
    });
    if (!result) return false;
    for (const item of originals) {
      if (cleanupKind(item) !== kind) continue;
      const old = locks[item.uid], fresh = result.next[item.uid];
      if (old?.cleanup && old.cleanupBatch !== batch) return false;
      if (old?.locked !== fresh?.locked || old?.replacement?.uid !== fresh?.replacement?.uid) return false;
    }
    return true;
  };
  return new Set(cleanupKinds.filter(kind => !current(kind)));
}

export function cleanupStillValid(
  scope: string, originals: InventoryItem[], locks: Locks, transfers: Transfers, ctx: Context,
) {
  return checkCleanupLocks(originals, locks) && !outdatedCleanupKinds(scope, originals, locks, transfers, ctx, 'write').size;
}
