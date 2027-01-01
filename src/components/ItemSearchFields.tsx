import { Checkbox, SearchInput, SegmentedControl } from '@chrislincp/air-ui';
import { useId, useMemo, type ReactNode } from 'react';
import type { SoulCoreSlotKey } from '../storage/builds';
import { soulTalismanLabels } from '../storage/soulCores';
import type { CodexPayload, InventoryItem, TemplateScope } from '../types';
import { MultiSelectCombobox, type SelectOption } from './Select';

export const defaultItemSearch = {
  selectedGraces: [] as string[],
  selectedEffects: [] as string[],
  effectStarOnly: true,
  effectNormalOnly: false,
  matchAnyEffect: true,
  nameSearch: '',
};

type ItemSearch = typeof defaultItemSearch;

// 仅控制图鉴和筛选项。保留词典、库存和已保存模板中的原始名称。
const hiddenSetNames = new Set(['备用', '奇稻田姬的恩宠', '开耶姬的恩宠']);
export const isVisibleSetName = (name: string) => !hiddenSetNames.has(name);

const visibleEffects = (item: InventoryItem, visible: boolean) =>
  visible ? item.effects : item.effects.filter((effect) => effect.is_fixed);

function visibleGraceNames(item: InventoryItem, visible: boolean): string[] {
  if (!visible) return [];
  const names = new Set<string>();
  if (item.grace_name) names.add(item.grace_name);
  if (item.set_name) names.add(item.set_name);
  for (const e of item.effects) {
    if (e.finishing_grace_name) names.add(e.finishing_grace_name);
  }
  return Array.from(names);
}

const tokens = (input: string) => input.trim().toLowerCase().split(/\s+/).filter(Boolean);

export function itemMatcher(search: ItemSearch) {
  const names = tokens(search.nameSearch);
  const { selectedGraces, selectedEffects } = search;

  return (item: InventoryItem, visible: boolean, soulSlot?: SoulCoreSlotKey) => {
    if (names.length) {
      const extraName = [
        ...soulTalismanLabels(item, soulSlot).map((charm) => charm.label),
        item.enhanced_martial_art_name ?? '',
        item.crucible_martial_art_name ?? '',
      ].filter(Boolean).join(' ');
      const label = `${item.name} ${item.category} 0x${item.item_id.toString(16)} ${extraName}`.toLowerCase();
      if (!names.every(word => item.kind === 'scroll' && /^\d+$/.test(word)
        ? word === item.scroll_seed?.toString()
        : label.includes(word))) return false;
    }
    if (item.kind !== 'soul_core' && selectedGraces.length) {
      const itemGraces = visibleGraceNames(item, visible);
      if (!selectedGraces.some((name) => itemGraces.includes(name))) return false;
    }
    if (!selectedEffects.length) return true;
    const candidates = visibleEffects(item, visible).filter((effect) =>
      !effect.is_grace && !effect.is_set_bonus && (!search.effectStarOnly || effect.is_star) &&
      (!search.effectNormalOnly || !effect.is_star),
    );
    // 已选项精确匹配，避免「武技伤害」和「武技伤害（绝境）」被算成同一条。
    const matchesName = (name: string) => candidates.some((e) => e.name === name);
    return search.matchAnyEffect ? selectedEffects.some(matchesName) : selectedEffects.every(matchesName);
  };
}

export function useItemSearchOptions(
  scopedItems: InventoryItem[],
  codex: CodexPayload | null,
  isScrollEffectsVisible: (item: InventoryItem) => boolean,
  effectStarOnly: boolean,
) {
  // Build Grace / Set library options from codex + live owned counts
  const graceOptions = useMemo<SelectOption<string>[]>(() => {
    const ownedCounts = new Map<string, number>();
    for (const it of scopedItems) {
      for (const name of visibleGraceNames(it, isScrollEffectsVisible(it))) {
        ownedCounts.set(name, (ownedCounts.get(name) ?? 0) + 1);
      }
    }
    const map = new Map<string, { isGrace: boolean; owned: number }>();
    for (const s of codex?.sets ?? []) {
      if (!s.name) continue;
      map.set(s.name, { isGrace: s.is_grace, owned: ownedCounts.get(s.name) ?? 0 });
    }
    for (const [name, cnt] of ownedCounts.entries()) {
      if (!map.has(name)) {
        map.set(name, { isGrace: name.includes('恩宠'), owned: cnt });
      }
    }
    return Array.from(map.entries())
      .filter(([name]) => isVisibleSetName(name))
      .sort((a, b) => b[1].owned - a[1].owned || Number(b[1].isGrace) - Number(a[1].isGrace) || a[0].localeCompare(b[0], 'zh-CN'))
      .map(([name, info]) => ({
        value: name,
        label: name,
        hint: info.owned > 0 ? `${info.owned}件` : info.isGrace ? '恩宠' : '套装',
        keywords: [info.isGrace ? '恩宠' : '套装'],
      }));
  }, [codex?.sets, scopedItems, isScrollEffectsVisible]);

  // Build Effect library options from codex + live owned counts (star-aware)
  const effectOptions = useMemo<SelectOption<string>[]>(() => {
    const ownedAll = new Map<string, number>();
    const ownedStar = new Map<string, number>();
    for (const it of scopedItems) {
      const seenAll = new Set<string>();
      const seenStar = new Set<string>();
      for (const e of visibleEffects(it, isScrollEffectsVisible(it))) {
        if (!e.name || e.is_grace || e.is_set_bonus) continue;
        seenAll.add(e.name);
        if (e.is_star) seenStar.add(e.name);
      }
      for (const n of seenAll) ownedAll.set(n, (ownedAll.get(n) ?? 0) + 1);
      for (const n of seenStar) ownedStar.set(n, (ownedStar.get(n) ?? 0) + 1);
    }

    const nameSet = new Set<string>();
    for (const e of codex?.effects ?? []) {
      if (e.name && e.set_id === 0) nameSet.add(e.name);
    }
    for (const n of ownedAll.keys()) nameSet.add(n);

    return Array.from(nameSet)
      .filter(isVisibleSetName)
      .map((name) => {
        const starCnt = ownedStar.get(name) ?? 0;
        const allCnt = ownedAll.get(name) ?? 0;
        const primaryCnt = effectStarOnly ? starCnt : allCnt;
        return {
          value: name,
          label: name,
          hint: primaryCnt > 0 ? `${effectStarOnly ? '★ ' : ''}${primaryCnt}件` : allCnt > 0 ? `${allCnt}件` : undefined,
          primaryCnt,
          allCnt,
        };
      })
      .sort((a, b) => b.primaryCnt - a.primaryCnt || b.allCnt - a.allCnt || a.label.localeCompare(b.label, 'zh-CN'))
      .map(({ value, label, hint }) => ({ value, label, hint }));
  }, [codex?.effects, scopedItems, effectStarOnly, isScrollEffectsVisible]);

  return { graceOptions, effectOptions };
}

interface ItemSearchFieldsProps {
  search: ItemSearch;
  setSearch: (next: ItemSearch) => void;
  options: ReturnType<typeof useItemSearchOptions>;
  scope: TemplateScope;
  nameSearchAction?: ReactNode;
}

export function ItemSearchFields({
  search, setSearch, options, scope, nameSearchAction,
}: ItemSearchFieldsProps) {
  const { selectedGraces, selectedEffects, effectStarOnly, nameSearch } = search;
  const { graceOptions, effectOptions } = options;
  const update = (patch: Partial<ItemSearch>) => setSearch({ ...search, ...patch });
  const nameId = useId();
  const nameLabel = scope === 'scrolls' ? '名称或绘卷 ID' : '名称搜索';
  const nameInput = (
    <SearchInput
      id={nameId}
      size="sm"
      placeholder={scope === 'soul_cores' ? '搜魂核名或符名…' : scope === 'scrolls' ? '输入绘卷名或完整 ID…' : '搜装备名…'}
      value={nameSearch}
      onChange={e => update({ nameSearch: e.target.value })}
    />
  );

  return (
    <>
      {nameSearchAction && (
        <div className="air-field item-name-search">
          <div className="combobox-label-row item-search-header">
            <label className="air-field__label" htmlFor={nameId}>{nameLabel}</label>
            {nameSearchAction}
          </div>
          {nameInput}
        </div>
      )}

      {scope !== 'soul_cores' && (
        <MultiSelectCombobox
          label="恩宠 / 套装"
          logicHint="多选·任一命中"
          selected={selectedGraces}
          onSelectedChange={(selectedGraces) => update({ selectedGraces })}
          options={graceOptions}
          placeholder="搜索恩宠或套装…"
          emptyLabel="无匹配恩宠或套装"
        />
      )}

      <MultiSelectCombobox
        label="特殊词条"
        logicHint={
          <SegmentedControl
            size="sm"
            ariaLabel="词条匹配方式"
            value={search.matchAnyEffect ? 'any' : 'all'}
            onChange={value => update({ matchAnyEffect: value === 'any' })}
            options={[
              { value: 'any', label: '任一命中' },
              { value: 'all', label: '同时满足' },
            ]}
          />
        }
        selected={selectedEffects}
        onSelectedChange={(selectedEffects) => update({ selectedEffects })}
        options={effectOptions}
        placeholder="搜索词条…"
        emptyLabel="无匹配词条"
      />

      <div className="star-filter-row"
        data-checked={effectStarOnly || search.effectNormalOnly ? 'true' : undefined}
        data-active={(effectStarOnly || search.effectNormalOnly) && selectedEffects.length > 0 ? 'true' : undefined}
        title={search.effectNormalOnly ? '旧模板限定非星号词条，取消勾选可解除限制' : '勾选后，上方「特殊词条」仅匹配带 ★ 的星号词条'}>
        <Checkbox
          size="sm"
          checked={effectStarOnly || Boolean(search.effectNormalOnly)}
          onChange={checked => update({ effectStarOnly: checked, effectNormalOnly: false })}
          label={search.effectNormalOnly ? '仅搜普通词条' : '★ 仅搜星号词条'}
        />
        {selectedEffects.length === 0 && <span className="star-filter-row-hint">选词条后生效</span>}
      </div>

      {!nameSearchAction && (
        <label className="air-field item-name-search">
          <span className="air-field__label">{nameLabel}</span>
          {nameInput}
        </label>
      )}
    </>
  );
}
