import type { InventoryItem, StagedLock, StyleKind, TransferDirection } from '../types';
import { bulkUnlockProtection, checkCleanupLocks, cleanupKind, type CleanupRow } from './cleanup';
import { reconcileCleanup, rulesKey, type CleanupRequest } from './cleanupStage';
import { itemIdentity } from './builds';

export interface CleanupSource {
  scope: string;
  items: InventoryItem[];
  locks: Record<number, StagedLock>;
  transfers: Record<number, TransferDirection>;
  references: ReadonlyMap<number, string>;
  getStyle: (item: InventoryItem) => StyleKind | null;
  bulkEnabled: boolean;
}

export const changeLabels = ['新增解锁', '取消锁定', '新增锁定', '取消解锁', '安全跳过'] as const;
export type ChangeLabel = typeof changeLabels[number];
export interface LockChange {
  item: InventoryItem;
  action: ChangeLabel;
  reason: string;
}

export function prepareReview(source: CleanupSource, request: CleanupRequest, rows: CleanupRow[]) {
  const { items, locks, transfers, bulkEnabled } = source;
  const result = reconcileCleanup(items, locks, transfers, source, request);
  if (!result || (!bulkEnabled && result.unlock)) return null;
  const { next, batch, lock, unlock } = result;
  const changes: LockChange[] = [];
  let oldLock = 0, oldUnlock = 0;
  const requested = new Set(request.stage?.uids);
  const previous = rows.map(r => locks[r.item.uid]?.cleanupBatch).find(Boolean) ?? request.emptyBatch;
  let promoted = 0;
  for (const { item, reason, keep } of rows) {
    const uid = item.uid;
    const old = locks[uid], op = next[uid];
    const before = old?.cleanup ? old.locked : undefined;
    const after = op?.cleanup ? op.locked : undefined;
    if (before === true) oldLock++;
    if (before === false) oldUnlock++;
    if (previous?.range.get(uid) === 'lock' && batch.range.get(uid) === 'all') promoted++;
    const skipped = !keep && item.locked && (!old || old.cleanup) && !transfers[uid] && !batch.range.has(uid) &&
        (requested.has(uid) && request.stage?.mode === 'all' ||
         previous?.range.get(uid) === 'all' && (!previous.applied.has(uid) || old?.cleanup));
    const safetyReason = '同组保留件未锁定，需一并加入范围';
    if (before !== after) {
      if (before !== undefined) changes.push({ item, action: before ? '取消锁定' : '取消解锁',
        reason: skipped ? safetyReason : reason });
      if (after !== undefined) changes.push({ item, action: after ? '新增锁定' : '新增解锁', reason });
    } else if (skipped) {
      changes.push({item, action: '安全跳过', reason: safetyReason});
    }
  }
  if (request.stage?.mode === 'lock' && changes.some(c => c.action !== '新增锁定')) return null;
  return { source, request, result, oldLock, oldUnlock, lock, unlock, changes, promoted };
}

export type CleanupReview = NonNullable<ReturnType<typeof prepareReview>>;

// 核对时重新读取引用，逐件验证操作和替代品。总数一致并不代表两次清单相同。
export function acceptReview(source: CleanupSource, review: CleanupReview) {
  const { items, scope, locks, transfers, references, bulkEnabled } = source;
  const { request, result, source: prior } = review;
  if (scope !== prior.scope || items !== prior.items || locks !== prior.locks || transfers !== prior.transfers ||
      !checkCleanupLocks(items, locks)) return;
  const fresh = reconcileCleanup(items, locks, transfers, source, request);
  if (!fresh || (fresh.unlock && !bulkEnabled) || fresh.batch.range.size !== result.batch.range.size) return;
  for (const [uid, mode] of fresh.batch.range) {
    if (result.batch.range.get(uid) !== mode) return;
  }
  for (const item of items) {
    if (item.kind === 'scroll') continue;
    const op = fresh.next[item.uid];
    // 本分类仍会解锁时复查全清单。只补锁或撤回最后一次解锁仍可进行，统一写入另有全量校验。
    if (fresh.unlock && op && !op.locked && bulkUnlockProtection(item, references)) return;
    if (cleanupKind(item) !== request.kind) continue;
    const expected = result.next[item.uid];
    if (op?.cleanup !== expected?.cleanup || op?.locked !== expected?.locked || op?.identity !== expected?.identity ||
        op?.replacement?.uid !== expected?.replacement?.uid ||
        op?.replacement?.identity !== expected?.replacement?.identity) return;
    if (op?.cleanup && !op.locked && op.identity !== itemIdentity(item)) return;
  }
  // 仅在确认后同步旧版的规则键。持久化失败时不交付新批次。
  try {
    localStorage.setItem(rulesKey(scope, request.kind), fresh.batch.rules);
  } catch { return; }
  return fresh;
}
