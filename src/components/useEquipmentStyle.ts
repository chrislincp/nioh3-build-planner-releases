import { useMemo } from 'react';
import { getArmorStyle } from '../data/armorWeights';
import type { InventoryItem, NativeEquipmentSet, StyleKind } from '../types';

export function useEquipmentStyle(items: InventoryItem[], nativeSets: NativeEquipmentSet[]) {
  return useMemo(() => createEquipmentStyle(items, nativeSets), [items, nativeSets]);
}

export function createEquipmentStyle(items: InventoryItem[], nativeSets: NativeEquipmentSet[]) {
  const equipped = new Map<number, StyleKind>();
  const record = (id: number, style: StyleKind) => {
    const previous = equipped.get(id);
    equipped.set(id, previous && previous !== style ? 'shared' : style);
  };
  for (const set of nativeSets) {
    for (const ref of set.items) record(ref.item_id, ref.style);
  }
  for (const item of items) {
    if (item.equipped_samurai_slot) record(item.item_id, 'samurai');
    if (item.equipped_ninja_slot) record(item.item_id, 'ninja');
  }

  return (item: InventoryItem): StyleKind | null => {
    if (item.kind === 'ranged_weapon') return item.style_hint;
    const observed = equipped.get(item.item_id);
    if (observed) return observed;
    if (item.kind === 'accessory') {
      // 同名饰品有两种不同的物品 ID，按穿戴和原生配装样本中的类别区分。
      if (item.category_id === 0x27) return 'samurai';
      if (item.category_id === 0x28) return 'ninja';
    }
    // 刀、双刀、手甲和防具的职业由物品表标志位判定，不能按名称区分同名版本。
    return item.style_hint ?? (item.kind === 'armor' ? getArmorStyle(item.item_id) : null);
  };
}

export function matchesStyle(style: StyleKind | null, target: 'samurai' | 'ninja') {
  return style === 'shared' || style === target;
}
