import type { NativeEdit, StagedLock, TransferDirection } from '../types';

export interface StagedChanges {
  locks: Record<number, StagedLock>;
  transfers: Record<number, TransferDirection>;
  edits: NativeEdit[];
  deletions: number[];
}

export interface ChangeKey {
  kind: 'lock' | 'unlock' | 'transfer' | 'edit' | 'delete';
  id: number;
}

// 只撤销依赖被撤操作的变更，不反向取消仍可能保护其他物品的补锁。
export function undoChanges(current: StagedChanges, keys: ChangeKey[]) {
  const locks = { ...current.locks };
  const transfers = { ...current.transfers };
  const edits = new Set<number>();
  const deletions = new Set<number>();
  const linked: ChangeKey[] = [];
  for (const { kind, id } of keys) {
    if (kind === 'transfer') delete transfers[id];
    else if (kind === 'edit') edits.add(id);
    else if (kind === 'delete') deletions.add(id);
    else delete locks[id];
  }
  for (const [uid, op] of Object.entries(locks)) {
    const backup = op.replacement?.uid;
    if (!op.locked && backup != null && current.locks[backup]?.locked && !locks[backup]) {
      linked.push({kind: 'unlock', id: Number(uid)});
      delete locks[Number(uid)];
    }
  }
  // 新增战斗准备可复用暂存删除的槽位。撤销删除不能让新增变成覆盖。
  for (const edit of current.edits) {
    if (edit.action === 'create' && deletions.has(edit.index) && !edits.has(edit.index)) {
      linked.push({kind: 'edit', id: edit.index});
      edits.add(edit.index);
    }
  }
  const next: StagedChanges = {
    locks, transfers,
    edits: current.edits.filter(edit => !edits.has(edit.index)),
    deletions: current.deletions.filter(index => !deletions.has(index)),
  };
  return { next, linked };
}
