import { useState } from 'react';
import { equipmentWeight } from '../data/armorWeights';
import type { InventoryItem } from '../types';

const WEAPON_ORDER = [
  '刀', '双刀', '枪', '斧', '大太刀', '薙刀镰', '手甲', '盾矛（武士）',
  '忍刀', '忍双刀', '锁镰', '旋棍', '手斧', '机关棍', '手甲钩', '盾矛（忍者）',
  '弓', '火枪', '大炮',
];

export function weaponCategories(items: InventoryItem[]) {
  const names = new Set(items.map((item) => item.category));
  return [...WEAPON_ORDER.filter((name) => names.has(name)), ...[...names].filter((name) => !WEAPON_ORDER.includes(name))];
}

export const sortOptions = [
  { value: 'rarity', label: '品质降序' },
  { value: 'plus', label: '＋值降序' },
  { value: 'level', label: '等级降序' },
  { value: 'weight', label: '重量降序' },
  { value: 'acquired', label: '获取时间' },
  { value: 'name', label: '同名归类' },
] as const;
const optionsWithoutWeight = sortOptions.filter((option) => option.value !== 'weight');
export type SortMode = (typeof sortOptions)[number]['value'];

const hints: Partial<Record<SortMode, string>> = {
  weight: '防具、饰品按重量排序。改造防具优先用实测值，未核实的标为原重。缺失重量排在组末。',
  acquired: '按入包序号推算，最近获取的排在前面。',
};

export function inventorySortConfig(allowWeight: boolean, selected: SortMode) {
  const sortBy = selected === 'weight' && !allowWeight ? 'rarity' : selected;
  return {
    sortBy,
    options: allowWeight ? sortOptions : optionsWithoutWeight,
    hint: hints[sortBy],
  };
}

export function usePickerSort() {
  const [selected, setSortBy] = useState<SortMode>('rarity');
  return { ...inventorySortConfig(false, selected), setSortBy };
}

export function isWorn(it: InventoryItem): boolean {
  return Boolean(it.equipped_samurai_slot || it.equipped_ninja_slot);
}

export function inventoryComparator(
  sortBy: SortMode,
  getVisibleStarCount: (item: InventoryItem) => number,
  wornFirst = false,
) {
  return (a: InventoryItem, b: InventoryItem) => {
    if (wornFirst) {
      const wornOrder = Number(isWorn(b)) - Number(isWorn(a));
      if (wornOrder) return wornOrder;
    }
    if (sortBy === 'acquired') {
      // 入包序号随物品转仓保留，物理槽位会被新物品复用。
      return b.inv_index - a.inv_index || b.uid - a.uid;
    }
    if (sortBy === 'weight') {
      const weightOrder = (equipmentWeight(b)?.tenths ?? -1) - (equipmentWeight(a)?.tenths ?? -1);
      if (weightOrder) return weightOrder;
    }
    if (sortBy === 'rarity' || sortBy === 'weight') {
      return (
        b.rarity - a.rarity ||
        getVisibleStarCount(b) - getVisibleStarCount(a) ||
        b.plus_value - a.plus_value ||
        b.level - a.level
      );
    }
    if (sortBy === 'plus') {
      return b.plus_value - a.plus_value || b.level - a.level || getVisibleStarCount(b) - getVisibleStarCount(a);
    }
    if (sortBy === 'level') {
      return b.level - a.level || b.plus_value - a.plus_value;
    }
    return a.name.localeCompare(b.name, 'zh-CN') || b.plus_value - a.plus_value;
  };
}
