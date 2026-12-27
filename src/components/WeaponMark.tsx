import type { EnhancedMartialArtDef, InventoryItem, NativeSetItemRef } from '../types';
import { Select, type SelectOption } from './Select';

export type WeaponMark = 'all' | 'normal' | 'crucible';
export type EnhancedArtMode = 'any' | 'has' | 'none';

export interface EnhancedArtOptionFilter {
  style?: 'all' | 'samurai' | 'ninja' | '' | null;
  weaponCategory?: string | null;
}

const GENERIC_CATEGORIES = new Set(['', 'all', 'melee_weapon', 'ranged_weapon', 'weapon', '武器', '全部', '近战武器', '远程武器']);

function normalizeWeaponCategory(cat?: string | null): string | null {
  if (!cat) return null;
  const trimmed = cat.trim();
  if (!trimmed || GENERIC_CATEGORIES.has(trimmed)) return null;
  return trimmed;
}

function normalizeStyle(style?: string | null): 'samurai' | 'ninja' | null {
  if (style === 'samurai' || style === 'ninja') return style;
  return null;
}

export function buildEnhancedArtOptions(
  items: readonly InventoryItem[],
  catalogArts?: readonly EnhancedMartialArtDef[] | null,
  filter?: EnhancedArtOptionFilter,
): SelectOption<string>[] {
  const styleFilter = normalizeStyle(filter?.style);
  const catFilter = normalizeWeaponCategory(filter?.weaponCategory);

  const ownedCounts = new Map<string, number>();
  const ownedWeapons = new Map<string, Set<string>>();
  for (const it of items) {
    if (it.kind !== 'melee_weapon') continue;
    const name = it.enhanced_martial_art_name;
    if (!name) continue;
    if (styleFilter && it.style_hint && it.style_hint !== 'shared' && it.style_hint !== styleFilter) continue;
    if (catFilter && it.category !== catFilter) continue;
    ownedCounts.set(name, (ownedCounts.get(name) ?? 0) + 1);
    let wset = ownedWeapons.get(name);
    if (!wset) {
      wset = new Set<string>();
      ownedWeapons.set(name, wset);
    }
    wset.add(it.category);
  }

  // Merge catalog entries (filtered by style & weapon category) with owned counts
  const merged = new Map<string, { owned: number; labels: Set<string> }>();
  if (catalogArts && catalogArts.length > 0) {
    for (const art of catalogArts) {
      if (styleFilter && art.style !== styleFilter) continue;
      if (catFilter && art.weapon_category !== catFilter) continue;
      let entry = merged.get(art.name);
      if (!entry) {
        entry = { owned: ownedCounts.get(art.name) ?? 0, labels: new Set<string>() };
        merged.set(art.name, entry);
      }
      entry.labels.add(art.weapon_label);
    }
  }
  // Ensure any owned art in current scope is always included even if offline/custom catalog
  for (const [name, cnt] of ownedCounts) {
    if (!merged.has(name)) {
      merged.set(name, { owned: cnt, labels: ownedWeapons.get(name) ?? new Set<string>() });
    }
  }

  return Array.from(merged.entries())
    .sort((a, b) => {
      const aHas = a[1].owned > 0 ? 1 : 0;
      const bHas = b[1].owned > 0 ? 1 : 0;
      if (aHas !== bHas) return bHas - aHas;
      if (a[1].owned !== b[1].owned) return b[1].owned - a[1].owned;
      return a[0].localeCompare(b[0], 'zh-CN');
    })
    .map(([name, info]) => {
      const wLabel = !catFilter && info.labels.size > 0 ? Array.from(info.labels).slice(0, 2).join('/') : '';
      const countText = info.owned > 0 ? `${info.owned} 件` : '图鉴';
      const hint = wLabel ? `${countText} · ${wLabel}` : countText;
      return {
        value: name,
        label: name,
        hint,
      };
    });
}

export function pruneEnhancedArts(
  selected: readonly string[],
  validOptions: readonly SelectOption<string>[],
): string[] {
  if (selected.length === 0) return selected as string[];
  const valid = new Set(validOptions.map((o) => o.value));
  const next = selected.filter((name) => valid.has(name));
  return next.length === selected.length ? (selected as string[]) : next;
}

const options = [
  { value: 'all', label: '全部' },
  { value: 'normal', label: '普通武器' },
  { value: 'crucible', label: '地狱武器' },
] as const;

const enhancedArtOptions = [
  { value: 'any', label: '不限' },
  { value: 'has', label: '有强化武技' },
  { value: 'none', label: '无强化武技' },
] as const;

export function matchesWeaponMark(item: InventoryItem, mark: WeaponMark) {
  if (mark === 'all') return true;
  if (item.kind !== 'melee_weapon' && item.kind !== 'ranged_weapon') return false;
  return item.is_crucible === (mark === 'crucible');
}

export function matchesEnhancedArt(
  item: InventoryItem,
  mode: EnhancedArtMode = 'any',
  selectedArts: readonly string[] = [],
) {
  const hasFilter = mode !== 'any' || selectedArts.length > 0;
  if (!hasFilter) return true;
  const art = item.enhanced_martial_art_name ?? null;
  if (mode === 'none') return art === null;
  if (mode === 'has' && !art) return false;
  if (selectedArts.length > 0) {
    return art !== null && selectedArts.includes(art);
  }
  return true;
}

interface WeaponMarkSelectProps {
  value: WeaponMark;
  onChange: (value: WeaponMark) => void;
  disabled?: boolean;
}

export function WeaponMarkSelect(props: WeaponMarkSelectProps) {
  return <Select<WeaponMark> label="武器标记" options={options} {...props} />;
}

interface EnhancedArtSelectProps {
  value: EnhancedArtMode;
  onChange: (value: EnhancedArtMode) => void;
  disabled?: boolean;
  label?: string;
}

export function EnhancedArtSelect({ label = '强化武技', ...props }: EnhancedArtSelectProps) {
  return <Select<EnhancedArtMode> label={label} options={enhancedArtOptions} {...props} />;
}

export function CrucibleTag({ item }: { item: InventoryItem | NativeSetItemRef }) {
  const enhanced = item.enhanced_martial_art_name;
  const crucibleArt = item.crucible_martial_art_name;
  if (!item.is_crucible && !enhanced) return null;
  return (
    <>
      {item.is_crucible && (
        <span
          className="tag"
          data-tone="danger"
          title={crucibleArt ? `地狱武器 · 地狱武技：${crucibleArt}` : '地狱武器'}
        >
          地狱{crucibleArt ? `·${crucibleArt}` : ''}
        </span>
      )}
      {enhanced && (
        <span
          className="tag"
          data-tone="ethereal"
          title={`神宝强化武技：${enhanced}（使用期间随武器爱用度提升武技性能）`}
        >
          强化·{enhanced}
        </span>
      )}
    </>
  );
}

export function WeaponTraitRow({ item }: { item: InventoryItem | NativeSetItemRef }) {
  if (!item.is_crucible && !item.enhanced_martial_art_name) return null;
  return (
    <div className="weapon-trait-row">
      <CrucibleTag item={item} />
    </div>
  );
}
