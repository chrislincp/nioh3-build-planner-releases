import type { InventoryItem, NativeSetItemRef } from '../types';
import { Select } from './Select';

export type WeaponMark = 'all' | 'normal' | 'crucible';

const options = [
  { value: 'all', label: '全部' },
  { value: 'normal', label: '普通武器' },
  { value: 'crucible', label: '地狱武器' },
] as const;

export function matchesWeaponMark(item: InventoryItem, mark: WeaponMark) {
  if (mark === 'all') return true;
  if (item.kind !== 'melee_weapon' && item.kind !== 'ranged_weapon') return false;
  return item.is_crucible === (mark === 'crucible');
}

interface WeaponMarkSelectProps {
  value: WeaponMark;
  onChange: (value: WeaponMark) => void;
  disabled?: boolean;
}

export function WeaponMarkSelect(props: WeaponMarkSelectProps) {
  return <Select<WeaponMark> label="武器标记" options={options} {...props} />;
}

export function CrucibleTag({ item }: { item: InventoryItem | NativeSetItemRef }) {
  if (!item.is_crucible) return null;
  return <span className="tag" data-tone="danger" title="地狱武器（存档标记待实机核对）">地狱</span>;
}
