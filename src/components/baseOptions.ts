import type { InventoryItem, ItemEffect, StyleKind } from '../types';

export const styleNames = { samurai: '武士', ninja: '忍者', shared: '通用', unknown: '风格待核对' };

function isFixed(effect: ItemEffect) {
  return effect.is_fixed && !effect.is_set_bonus && !effect.is_grace && effect.recognized !== false && effect.name;
}

export function baseOptions(
  items: InventoryItem[],
  getStyle: (item: InventoryItem) => StyleKind | null,
  display: 'cleanup' | 'armor' = 'cleanup',
) {
  const models = new Map<number, InventoryItem[]>();
  for (const item of items) {
    const copies = models.get(item.item_id);
    if (copies) copies.push(item);
    else models.set(item.item_id, [item]);
  }

  // 同一型号只取所有库存样本共有的固有词条，不能把单件的随机属性当成基底特征。
  const byName = new Map<string, { style: string; traits: Set<string> }[]>();
  const options = Array.from(models.values(), ([item, ...copies]) => {
    const style = styleNames[getStyle(item) ?? 'unknown'];
    const effects = item.effects.filter(isFixed);
    const traits = new Set(effects.filter(e => copies.every(copy =>
      copy.effects.some(other => isFixed(other) && other.name === e.name))).map(e => e.name));
    const variants = byName.get(item.name) ?? [];
    variants.push({ style, traits });
    byName.set(item.name, variants);
    return { item, style, effects, traits, variants };
  });

  const used = new Set<string>();
  const repeated = new Set<string>();
  const choices = options.map(({ item, style, effects, traits, variants }) => {
    const duplicate = variants.length > 1;
    const others = variants.filter(o => o.style === style && o.traits !== traits);
    const trait = others.length > 0 && [...traits].find(name => others.every(o => !o.traits.has(name)));
    const detail = trait ? style + ' · ' + trait : style;
    const label = duplicate ? `${item.name}（${detail}）` : item.name;
    if (used.has(label)) repeated.add(label);
    used.add(label);
    const hint = display === 'armor'
      ? ['坚忍 ' + (item.base_toughness ?? '—'), ...effects.map(e => e.name + ' ' + (e.formatted_value ?? ''))].join(' · ')
      : style;
    return { value: String(item.item_id), name: item.name, label, hint, duplicate, family: item.name.split(/[　 ]/)[0] };
  });
  return choices.map(({ name, label, duplicate, ...option }) => {
    const detail = repeated.has(label) ? label + ' · 型号 ' + option.value : label;
    if (display === 'armor') return { ...option, label: detail };
    return { ...option, label: name, title: duplicate ? detail : undefined, keywords: [detail] };
  });
}
