import type { InventoryItem, StyleKind, TemplateScope } from '../types';
import { defaultItemSearch, isVisibleSetName, itemMatcher, type useItemSearchOptions } from './ItemSearchFields';
import { isWorn, sortOptions, type SortMode } from './inventorySort';
import { matchesEnhancedArt, matchesWeaponMark, type EnhancedArtMode, type WeaponMark } from './WeaponMark';
import { matchesStyle } from './useEquipmentStyle';

export const ARMOR_PARTS = ['头盔', '胸甲', '腿甲', '足具'];
export type StarFilterMode = 'any' | 'none' | `${number}`;
export type LockFilterMode = 'all' | 'locked' | 'unlocked';
export type ScrollUnlockFilterMode = 'all' | 'unlocked' | 'unrevealed';
export const scrollSevenLabel = '仅看7词条绘卷';
export const wornOnlyLabel = '仅看穿戴中';

export function scrollSevenStatus(item: InventoryItem) {
  if (item.kind !== 'scroll') return null;
  if (item.affix_slot_count === 7) return 'owned';
  return item.scroll_seventh_affix_round ? 'potential' : null;
}

export interface WarehouseFilters {
  search: typeof defaultItemSearch;
  categoryFilter: string;
  weaponMark: WeaponMark;
  enhancedArtMode?: EnhancedArtMode;
  enhancedArts?: string[];
  styleFilter: 'all' | 'samurai' | 'ninja';
  minRarity: number;
  minPlus: number;
  starFilter: StarFilterMode;
  lockFilter: LockFilterMode;
  wornOnly: boolean;
  scrollUnlockFilter: ScrollUnlockFilterMode;
  scrollSevenFilter: 'all' | 'both';
  sortBy: SortMode;
  locationTab: 'backpack' | 'storehouse';
}

interface TemplateInfo {
  id: string;
  name: string;
  scope: TemplateScope;
}

// 兼容早期手填模板，用户覆盖时再转成完整的筛选条件。
interface LegacyTemplate extends TemplateInfo {
  grace_or_set_any: string[];
  must_effects: { query: string; star_mode: 'any' | 'star_only' | 'normal_only' }[];
  min_rarity: number | null;
  min_plus: number | null;
  min_star_count: number | null;
}

export type WarehouseTemplate = LegacyTemplate | (TemplateInfo & { filters: WarehouseFilters });

export const defaultWarehouseFilters: WarehouseFilters = {
  search: defaultItemSearch,
  categoryFilter: 'all',
  weaponMark: 'all',
  enhancedArtMode: 'any',
  enhancedArts: [],
  styleFilter: 'all',
  minRarity: 0,
  minPlus: 0,
  starFilter: 'any',
  lockFilter: 'all',
  wornOnly: false,
  scrollUnlockFilter: 'all',
  scrollSevenFilter: 'all',
  sortBy: 'rarity',
  locationTab: 'backpack',
};

// 旧版手填模板允许填写简称和一条必含词条。勾选时展开成当前可选的完整名称，原记录保留到用户主动覆盖。
export function templateFilters(template: WarehouseTemplate, options: ReturnType<typeof useItemSearchOptions>): WarehouseFilters {
  if ('filters' in template) {
    const { search, scrollSevenFilter } = template.filters;
    return {
      ...defaultWarehouseFilters,
      ...template.filters,
      // 原下拉框的三个细分条件也按勾选处理，不改写已保存的模板。
      scrollSevenFilter: ['both', 'owned', 'potential', 'unlock'].includes(scrollSevenFilter) ? 'both' : 'all',
      search: {
        ...defaultItemSearch,
        ...search,
        effectStarOnly: !search.effectNormalOnly && (search.effectStarOnly ?? defaultItemSearch.effectStarOnly),
        selectedGraces: search.selectedGraces.filter(isVisibleSetName),
      },
    };
  }
  const expand = (values: string[], choices: { value: string }[]) => {
    const names = choices.filter(({ value }) => values.some((q) => value.includes(q)));
    return names.length ? names.map(({ value }) => value) : values;
  };
  const effect = template.must_effects[0];
  return {
    ...defaultWarehouseFilters,
    search: {
      ...defaultItemSearch,
      selectedGraces: expand(template.grace_or_set_any.filter(isVisibleSetName), options.graceOptions),
      selectedEffects: effect ? expand([effect.query], options.effectOptions) : [],
      effectStarOnly: effect?.star_mode == null ? defaultItemSearch.effectStarOnly : effect.star_mode === 'star_only',
      effectNormalOnly: effect?.star_mode === 'normal_only',
    },
    minRarity: template.min_rarity ?? 0,
    minPlus: template.min_plus ?? 0,
    starFilter: template.min_star_count ? `${template.min_star_count}` : 'any',
  };
}

function matchesPart(item: InventoryItem, part: string) {
  if (part === 'all') return true;
  if (part === 'melee_weapon' || part === 'ranged_weapon') return item.kind === part;
  if (part === 'armor') return item.kind === 'armor' && ARMOR_PARTS.includes(item.category);
  return item.category === part;
}

export function visibleStarCount(item: InventoryItem, visible: boolean) {
  return visible ? item.star_count : item.effects.filter((e) => e.is_fixed && e.is_star).length;
}

export function warehouseMatcher(
  filters: WarehouseFilters,
  getItemStyle: (item: InventoryItem) => StyleKind | null,
  isVisible: (item: InventoryItem) => boolean,
) {
  const { search, categoryFilter, styleFilter, minRarity, minPlus, starFilter, lockFilter, scrollUnlockFilter } = filters;
  const matches = itemMatcher(search);
  return (item: InventoryItem) => {
    if (filters.wornOnly && !isWorn(item)) return false;
    if (
      !matchesPart(item, categoryFilter) ||
      !matchesWeaponMark(item, filters.weaponMark) ||
      !matchesEnhancedArt(item, filters.enhancedArtMode ?? 'any', filters.enhancedArts ?? [])
    ) {
      return false;
    }
    if (styleFilter !== 'all' && !matchesStyle(getItemStyle(item), styleFilter)) return false;
    if (item.rarity < minRarity || item.plus_value < minPlus) return false;
    if (lockFilter === 'locked' && !item.locked) return false;
    if (lockFilter === 'unlocked' && item.locked) return false;
    if (item.kind === 'scroll' && scrollUnlockFilter !== 'all') {
      const unlocked = item.scroll_unlocked !== false;
      if (scrollUnlockFilter === 'unlocked' && !unlocked) return false;
      if (scrollUnlockFilter === 'unrevealed' && unlocked) return false;
    }
    if (item.kind === 'scroll' && filters.scrollSevenFilter === 'both' && !scrollSevenStatus(item)) return false;
    const visible = isVisible(item);
    if (starFilter !== 'any') {
      const stars = visibleStarCount(item, visible);
      if (starFilter === 'none' ? stars !== 0 : stars < Number(starFilter)) return false;
    }
    return matches(item, visible);
  };
}

const partLabels: Record<string, string> = { melee_weapon: '近战武器', ranged_weapon: '远程武器', armor: '防具' };

export function describeFilters(filters: WarehouseFilters) {
  const { search, categoryFilter, styleFilter, minRarity, minPlus, starFilter, lockFilter, scrollUnlockFilter, sortBy } = filters;
  const { nameSearch, selectedGraces, selectedEffects, matchAnyEffect, effectStarOnly } = search;
  const parts: string[] = [];
  if (nameSearch.trim()) parts.push('搜索「' + nameSearch.trim() + '」');
  if (filters.wornOnly) parts.push(wornOnlyLabel);
  if (styleFilter !== 'all') parts.push(styleFilter === 'samurai' ? '武士' : '忍者');
  if (categoryFilter !== 'all') parts.push(partLabels[categoryFilter] ?? categoryFilter);
  if (filters.weaponMark !== 'all') parts.push(filters.weaponMark === 'crucible' ? '地狱武器' : '普通武器');
  if (filters.enhancedArtMode === 'has') parts.push('有强化武技');
  else if (filters.enhancedArtMode === 'none') parts.push('无强化武技');
  if (filters.enhancedArts?.length) parts.push('强化武技 ' + filters.enhancedArts.join(' / '));
  if (selectedGraces.length) parts.push(selectedGraces.join(' / '));
  if (selectedEffects.length) {
    const mode = selectedEffects.length > 1 ? (matchAnyEffect ? '任一命中 ' : '同时满足 ') : '';
    parts.push(mode + (effectStarOnly ? '仅星号 ' : search.effectNormalOnly ? '仅普通 ' : '') + selectedEffects.join(' / '));
  }
  if (minRarity) parts.push(minRarity === 5 ? '仅神宝' : '神器及以上');
  if (minPlus) parts.push('＋值 ≥ ' + minPlus);
  if (starFilter !== 'any') parts.push(starFilter === 'none' ? '无星号' : starFilter === '1' ? '有星号' : '★ ≥ ' + starFilter);
  if (lockFilter === 'locked') parts.push('仅已锁定');
  else if (lockFilter === 'unlocked') parts.push('仅未锁定');
  if (scrollUnlockFilter === 'unlocked') parts.push('仅已解锁');
  else if (scrollUnlockFilter === 'unrevealed') parts.push('仅未解锁');
  if (filters.scrollSevenFilter === 'both') parts.push(scrollSevenLabel);
  if (!parts.length) parts.push('不限条件');
  const sort = sortOptions.find((o) => o.value === sortBy);
  if (sort) parts.push(sort.label);
  return parts.join(' · ');
}
