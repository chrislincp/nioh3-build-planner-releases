import { Checkbox, Input } from '@chrislincp/air-ui';
import { ChevronDown } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  cleanupTargets, normalizeCleanupRules, type CleanupKind, type CleanupRules,
} from '../../storage/cleanup';
import type { CodexPayload, InventoryItem, StyleKind } from '../../types';
import { baseOptions } from '../baseOptions';
import { MultiSelectCombobox, Select } from '../Select';
import { buildEnhancedArtOptions } from '../WeaponMark';
import './rules.css';

interface RulesProps {
  kind: CleanupKind;
  rules: CleanupRules;
  inventory: InventoryItem[];
  codex?: CodexPayload | null;
  getStyle: (item: InventoryItem) => StyleKind | null;
  onChange: (rules: CleanupRules) => void;
}

const preferences = [
  { value: 'both', label: '均衡保留' },
  { value: 'stars', label: '星号数值优先' },
  { value: 'quality', label: '最高品质优先' },
] as const;

const preferenceHints = {
  both: '同一条星号先比品质，再比数值。若只留下了低品质物品，再留一件最高品质的。',
  stars: '同一条星号先比数值。已有星号留下时，可能不留最高品质的物品。',
  quality: '只在组内最高品质中比较星号，低品质的独有星号也可能被清理。',
};

const starChoices = (items: InventoryItem[]) => {
  const counts = new Map<string, number>();
  for (const item of items) {
    const names = new Set(item.effects.filter(e => e.is_star && !e.is_grace && !e.is_set_bonus).map(e => e.name));
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([name, n]) => ({
    value: name, label: name, hint: `${n} 件`,
  }));
};

interface PlusThresholdProps {
  value?: number;
  onCommit: (value?: number) => void;
}

// 连续输入只提交一次。直接点击核对时，在按钮的 click 之前同步提交。
const PlusThreshold = ({ value, onCommit }: PlusThresholdProps) => {
  const [draft, setDraft] = useState(String(value ?? ''));
  return (
    <label className="cnr-plus">
      <span>＋值达到或超过</span>
      <Input size="sm" type="number" min="1" placeholder="未设置" value={draft}
        onChange={event => setDraft(event.currentTarget.value)}
        onBlur={event => {
          const input = event.currentTarget;
          const next = input.validity.badInput ? value
            : input.valueAsNumber >= 1 ? Math.floor(input.valueAsNumber) : undefined;
          setDraft(String(next ?? ''));
          if (next !== value) onCommit(next);
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
          event.stopPropagation();
          event.preventDefault();
          if (event.key === 'Escape') event.currentTarget.value = String(value ?? '');
          event.currentTarget.blur();
        }}
      />
    </label>
  );
};

export const Rules = ({ kind, rules, inventory, codex, getStyle, onChange }: RulesProps) => {
  const weapon = kind === '武器';
  const canMerge = weapon || kind === '防具';
  const { includeStars, enhancedArtMode, enhancedArtFilterActive, canSkipFallback, skipFallback } = cleanupTargets(rules);
  const filterByArt = weapon && enhancedArtFilterActive;
  const legacyInclude = rules.starMode === 'include' && !rules.requireSelectedStars;
  const legacyExclude = rules.starMode === 'exclude' && !rules.excludeStrict;
  const legacyLabel = legacyInclude ? '指定星号（旧规则）' : legacyExclude
    ? rules.keepOneIfAllExcluded ? '排除留一件（旧规则）' : '只忽略词条（旧规则）'
    : undefined;
  const bases = useMemo(() => baseOptions(inventory, getStyle), [inventory, getStyle]);
  const stars = useMemo(() => starChoices(inventory), [inventory]);
  const arts = useMemo(() => weapon ? buildEnhancedArtOptions(inventory, codex?.enhanced_martial_arts) : [],
    [weapon, inventory, codex?.enhanced_martial_arts]);
  const update = (patch: Partial<CleanupRules>) => {
    const next = { ...rules, ...patch };
    if (next.starMode === 'include' && next.requireSelectedStars) {
      next.combination = 'both';
      next.skipFallback = true;
    } else if (rules.requireSelectedStars) {
      next.combination = 'either';
    }
    onChange(normalizeCleanupRules(next, kind));
  };
  const duplicates = [
    rules.minRarity !== 5 && preferences.find(option => option.value === rules.preference)?.label,
    canMerge && (rules.mergeTemperableGraces ? '合并可洗恩宠' : '区分恩宠'),
    weapon && (rules.byArt ? '按武技分组' : '不按武技分组'),
    rules.keepTradeoffs === false && '同星只留一件',
  ].filter(Boolean).join(' · ');
  const extras = [
    rules.keepPlus && `＋${rules.keepPlus} 及以上`,
    !!rules.keepBases?.length && `${rules.keepBases.length} 种基底`,
  ].filter(Boolean).join(' · ');

  return (
    <div className="cnr-rules">
      <div className="cnr-controls">
        <Select<number> className="cnr-row" label="最低品质" value={rules.minRarity}
          onChange={minRarity => update({ minRarity })}
          options={[
            { value: 0, label: '不限' },
            { value: 4, label: '神器及以上' },
            { value: 5, label: '仅神宝' },
          ]} />
        {weapon && <>
          <Select<NonNullable<CleanupRules['enhancedArtMode']>> className="cnr-row" label="强化武技"
            value={enhancedArtMode} onChange={enhancedArtMode => update({ enhancedArtMode })}
            options={[
              { value: 'any', label: '不限' },
              { value: 'has', label: '有强化武技' },
              { value: 'include', label: '指定强化武技' },
            ]} />
          {enhancedArtMode === 'include' && <>
            <MultiSelectCombobox options={arts} selected={rules.enhancedArts ?? []}
              placeholder="选择强化武技…" emptyLabel="没有匹配的强化武技"
              onSelectedChange={enhancedArts => update({ enhancedArts })} />
            {!filterByArt && <small>未选武技，暂时不限强化武技。</small>}
          </>}
          {filterByArt && !includeStars.length && (
            <small className="cnr-warning">
              {enhancedArtMode === 'has' ? '没有强化武技' : '没有所选强化武技'}的武器即使有星号，也会列入待清理。受保护或额外保留的除外。
            </small>
          )}
        </>}
        <Select<CleanupRules['starMode']> className="cnr-row" label="星号词条"
          value={legacyLabel ? undefined : rules.starMode} placeholder={legacyLabel}
          onChange={starMode => update({
            starMode, requireSelectedStars: starMode === 'include', excludeStrict: starMode === 'exclude',
            keepOneIfAllExcluded: undefined,
          })}
          options={[
            { value: 'any', label: '任意星号' },
            { value: 'include', label: '指定保留星号' },
            { value: 'exclude', label: '指定排除星号' },
          ]} />
        {rules.starMode === 'any' && <small>通过筛选后，同组没有星号也会择优留一件。</small>}
        {rules.starMode === 'include' && <>
          <MultiSelectCombobox options={stars} selected={rules.stars} placeholder="选择想要的星号…"
            onSelectedChange={stars => update({ stars })} />
          {!includeStars.length && <small>未选词条，暂按任意星号比较。</small>}
          {includeStars.length > 0 && (legacyInclude ? (
            <small>
              {filterByArt && rules.combination === 'either' ? '旧规则允许武技或星号任一命中。'
                : canSkipFallback && !skipFallback ? '旧规则可能保留不带所选星号的物品。'
                : '沿用原模板的星号比较规则。'}
              选择「指定保留星号」可切换到新规则。
            </small>
          ) : (
            <small>至少带一条所选星号{filterByArt && '，并满足强化武技要求'}，才能参与同组比较。
              {!rules.limit && includeStars.length > 1 && '不限保留件数，同组仍会去重。'}</small>
          ))}
        </>}
        {rules.starMode === 'exclude' && <>
          <MultiSelectCombobox options={stars} selected={rules.excludedStars}
            placeholder={legacyExclude && !rules.keepOneIfAllExcluded ? '选择忽略的星号…' : '选择排除的星号…'}
            onSelectedChange={excludedStars => update({ excludedStars })} />
          {!rules.excludedStars.length ? <small>未选词条，暂按任意星号比较。</small> : legacyExclude ? (
            <small>
              {rules.keepOneIfAllExcluded ? '旧规则在整组都被排除时择优留一件。' : '旧规则只忽略所选词条，其他星号照常比较。'}
              选择「指定排除星号」可切换到新规则。
            </small>
          ) : <small>带有任一所选星号，整件列入待清理，即使还有其他星号。</small>}
        </>}
        {((rules.starMode === 'exclude' && rules.excludedStars.length > 0) || includeStars.length > 0) &&
          <small>保护、手动保留和额外保留始终优先。</small>}
      </div>
      <details className="cnr-section">
        <summary><strong>重复物品怎么留</strong><ChevronDown size={15} aria-hidden="true" /><small>{duplicates}</small></summary>
        <div className="cnr-controls">
          {rules.minRarity !== 5 && <>
            <Select<CleanupRules['preference']> className="cnr-row" label="取舍方式" value={rules.preference}
              options={preferences} onChange={preference => update({ preference })} />
            <small>{rules.preference === 'quality' && rules.requireSelectedStars && includeStars.length
              ? '每种命中的星号组合分别留最高品质，品质相同再比数值。'
              : rules.preference === 'both' && skipFallback
              ? '同一条星号先比品质，再比数值。不会额外保留没有指定星号的高品质物品。'
              : preferenceHints[rules.preference]}</small>
          </>}
          {canMerge && <Checkbox size="sm" checked={!!rules.mergeTemperableGraces} label="同型号合并可洗恩宠"
            onChange={mergeTemperableGraces => update({ mergeTemperableGraces })} />}
          {weapon && <Checkbox size="sm" checked={!!rules.byArt} label="不同强化武技分开比较"
            onChange={byArt => update({ byArt })} />}
          {filterByArt && !rules.byArt && <small className="cnr-warning">武技只用于筛选。不同武技的同星号武器也会一起去重。</small>}
          <small>{kind === '饰品' ? '同职业、同型号、同恩宠或套装的饰品一起比较。'
            : kind === '魂核' ? '同种魂核一起比较。'
            : <>同职业、同型号分组。{rules.mergeTemperableGraces ? '固定套装、不可洗或待核对的恩宠分开比较。' : '不同恩宠或套装分开比较。'}
              {weapon && '地狱武器单独比较。'}</>}</small>
          {rules.keepTradeoffs === false && (
            <Checkbox size="sm" checked={false} label="多条星号各有优势时都留（旧模板已关闭）"
              onChange={() => update({ keepTradeoffs: true })} />
          )}
        </div>
      </details>
      <details className="cnr-section">
        <summary><strong>额外保留</strong><ChevronDown size={15} aria-hidden="true" /><small>{extras || '未设置'}</small></summary>
        <div className="cnr-controls">
          <small>满足以下任一条件，即使没通过上面的筛选也会保留。</small>
          <PlusThreshold key={`${kind}:${rules.keepPlus}`} value={rules.keepPlus} onCommit={keepPlus => update({ keepPlus })} />
          <MultiSelectCombobox label="指定基底" missingLabel="暂无此基底" options={bases}
            selected={rules.keepBases ?? []} placeholder="选择要全部保留的基底…" emptyLabel="没有匹配的基底"
            onSelectedChange={keepBases => update({ keepBases })} />
        </div>
      </details>
    </div>
  );
};
