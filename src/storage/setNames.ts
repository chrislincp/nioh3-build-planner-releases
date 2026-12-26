import type { ItemEffect } from '../types';

// 仅用于显示。套装计数、筛选和词典查找始终用原名。原生战斗准备只有合并的恩宠/套装名。
export function setDisplayName(name: string, ethereal: boolean): string {
  if (!ethereal || !name || name === '备用' || name.includes('恩宠') || name.endsWith('＋')) return name;
  return name + '＋';
}

export function effectDisplayName(effect: ItemEffect, rarity: number): string {
  if (effect.finishing_grace_name) return `${effect.name}（${effect.finishing_grace_name}）`;
  if (effect.required_magic != null) return `${effect.name}（需咒 ${effect.required_magic}）`;
  return effect.is_set_bonus && !effect.is_grace
    ? setDisplayName(effect.name, rarity === 5)
    : effect.name;
}
