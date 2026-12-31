import { SearchInput } from '@chrislincp/air-ui';
import type { CleanupGroup, CleanupKind } from '../../storage/cleanup';
import type { InventoryItem } from '../../types';
import { matchesStyle } from '../useEquipmentStyle';
import { Select } from '../Select';

export const allItems = { style: '', part: '', location: '', search: '' };
type Filters = typeof allItems;

export function matchesSearch(item: InventoryItem, terms: string[], reason = '') {
  const fields = [item.name, item.grace_name, item.set_name, item.enhanced_martial_art_name,
    item.crucible_martial_art_name, item.location === 'backpack' ? '背包' : '仓库',
    ...item.effects.filter(e => e.is_star).map(e => e.name), reason].join(' ').toLowerCase();
  return terms.every(term => /^#\d+$/.test(term)
    ? term === '#' + (item.slot_index + 1) : fields.includes(term));
}

export function inRange(groups: CleanupGroup[], {style, part, location, search}: Filters) {
  const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const ids = new Set<number>();
  for (const group of groups) {
    if (style === 'unknown' && group.style !== null) continue;
    if ((style === 'samurai' || style === 'ninja') && !matchesStyle(group.style, style)) continue;
    for (const {item} of group.rows) {
      if (part && item.category !== part || location && item.location !== location) continue;
      if (terms.length && !matchesSearch(item, terms)) continue;
      ids.add(item.uid);
    }
  }
  return ids;
}

export const Range = ({ kind, parts, value, onChange }: {
  kind: CleanupKind; parts: string[]; value: Filters; onChange: (next: Filters) => void;
}) => <div className="cn-range">
  {kind !== '魂核' && <Select<string> label="" placeholder="职业" value={value.style}
    onChange={style => onChange({...value, style})}
    options={[{ value: '', label: '全部职业' }, { value: 'samurai', label: '武士' },
      { value: 'ninja', label: '忍者' }, { value: 'unknown', label: '风格待核对' }]} />}
  {(kind === '武器' || kind === '防具') && <Select<string> label="" placeholder="装备类型" value={value.part}
    onChange={part => onChange({...value, part})}
    options={[{ value: '', label: kind === '武器' ? '全部武器' : '全部部位' },
      ...parts.map(part => ({ value: part, label: part }))]} />}
  <Select<string> label="" placeholder="物品位置" value={value.location} onChange={location => onChange({...value, location})}
    options={[{ value: '', label: '背包和仓库' }, { value: 'backpack', label: '背包' },
      { value: 'storehouse', label: '仓库' }]} />
  <SearchInput type="search" size="sm" aria-label="搜索清理范围" placeholder="限定范围 · 名称、词条、#编号…"
    value={value.search} onChange={e => onChange({...value, search: e.target.value})}
    onKeyDown={e => {
      if (value.search && e.key === 'Escape' && !e.nativeEvent.isComposing) {
        e.preventDefault();
        onChange({...value, search: ''});
      }
    }} />
</div>;
