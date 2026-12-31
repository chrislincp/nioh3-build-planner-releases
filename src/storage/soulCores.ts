import type { InventoryItem } from '../types';
import { SOUL_CORE_SLOTS, type BuildDraft, type SoulCoreSlotKey } from './builds';

type ItemIndex = ReadonlyMap<number, InventoryItem>;

const seatOf = (slot: SoulCoreSlotKey) => slot.startsWith('yin_') ? 'yin' : 'yang';

export const soulReferenceNote = '× 为单枚魂核的参考装备数量，剩余次数以游戏为准。解锁隐藏性能会影响数量和咒要求。';

const soulTalisman = (item: InventoryItem, seat: 'yin' | 'yang') =>
  item.kind === 'soul_core' ? item.soul_core?.[seat] : undefined;

// 仓库同时展示两种用途，配装时仅展示目标座位对应的符。
export const soulTalismanLabels = (item: InventoryItem, slot?: SoulCoreSlotKey) => {
  if (item.kind !== 'soul_core') return [];
  const seats: ('yang' | 'yin')[] = slot ? [seatOf(slot)] : ['yang', 'yin'];
  return seats.map((seat) => {
    const charm = soulTalisman(item, seat);
    const name = seat === 'yin' ? `阴阳符 · ${charm?.name ?? '待核对'}` : charm?.name ?? '使役符 · 待核对';
    const label = charm?.equip_count == null ? name : `${name} ×${charm.equip_count}`;
    return { seat, label, charm };
  });
};

export const activeTalismans = (cores: BuildDraft['soulCores'], items: ItemIndex) => {
  const names = new Map<string, string>();
  for (const slot of SOUL_CORE_SLOTS) {
    const uid = cores[slot.key];
    const core = uid == null ? undefined : items.get(uid);
    if (!core) continue;
    const name = soulTalisman(core, seatOf(slot.key))?.name;
    if (name) names.set(name, core.name);
  }
  return names;
};

export const changeSoulCore = (
  draft: BuildDraft,
  slot: SoulCoreSlotKey,
  item: InventoryItem | null,
  items: ItemIndex,
): BuildDraft => {
  const soulCores = { ...draft.soulCores };
  const oldUid = soulCores[slot];
  const previous = oldUid == null ? undefined : items.get(oldUid);
  const lost = new Set<string>();
  const addLost = (core: InventoryItem | undefined, targetSlot: SoulCoreSlotKey) => {
    const name = core && soulTalisman(core, seatOf(targetSlot))?.name;
    if (name) lost.add(name);
  };
  addLost(previous, slot);

  if (item) {
    const prevSlot = SOUL_CORE_SLOTS.find(
      (s) => s.key !== slot && soulCores[s.key] === item.uid,
    )?.key;
    if (prevSlot) {
      addLost(item, prevSlot);
      if (previous && oldUid !== item.uid) soulCores[prevSlot] = oldUid!;
      else delete soulCores[prevSlot];
    }
    soulCores[slot] = item.uid;
  } else {
    delete soulCores[slot];
  }

  // 只清除最后一份来源消失的符，保留其他页的物品位置和未识别的导入值。
  if (lost.size === 0) return { ...draft, soulCores };
  const active = activeTalismans(soulCores, items);
  const dropped = new Set([...lost].filter((name) => !active.has(name)));
  const shortcuts = dropped.size > 0
    ? draft.shortcuts.map((page) => page.map((name) => (name && dropped.has(name) ? null : name)))
    : draft.shortcuts;
  return { ...draft, soulCores, shortcuts };
};

// 图鉴里另有普通消耗品（如御火护符），不能随魂核一起过滤。
export const requiresSoulCore = (name: string) =>
  name.startsWith('使役符·') || name.startsWith('式神符·') || name === '转移不净的纸人' ||
  (name.endsWith('符') && !name.endsWith('护符') && name !== '护灵招来符');

// 同时换两枚阳魂核，避免交换座位时在中间状态误删快捷键。
export function applyYangCores(draft: BuildDraft, pair: BuildDraft['soulCores'], items: ItemIndex): BuildDraft {
  const soulCores = { ...draft.soulCores };
  for (const key of ['yang_1', 'yang_2'] as const) {
    const uid = pair[key];
    if (uid == null) delete soulCores[key];
    else soulCores[key] = uid;
  }
  for (const {key} of SOUL_CORE_SLOTS) {
    if (key.startsWith('yin_') && soulCores[key] != null &&
        (soulCores[key] === pair.yang_1 || soulCores[key] === pair.yang_2)) delete soulCores[key];
  }
  const before = activeTalismans(draft.soulCores, items);
  const after = activeTalismans(soulCores, items);
  const shortcuts = draft.shortcuts.map(page => page.map(name =>
    name && before.has(name) && !after.has(name) ? null : name));
  return {...draft, soulCores, shortcuts};
}
