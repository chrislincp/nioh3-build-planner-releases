import { Badge, Button, Checkbox, InfiniteScroll, SearchInput, SegmentedControl } from '@chrislincp/air-ui';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { effectNumbers } from '../data/effectNumbers';
import { indexEffectSources, sourceOptions, type EffectOrigin } from './effectSources';
import { CodexEffectCard } from './CodexEffectCard';
import { SetBonusTiers } from './SetBonusTiers';
import { isVisibleSetName } from './ItemSearchFields';
import { Select } from './Select';
import type { CodexPayload, InventoryItem } from '../types';
import './codexView.css';

interface CodexViewProps {
  codex: CodexPayload | null;
  items?: InventoryItem[];
  onFilterInWarehouse?: (setName: string) => void;
  onFilterEnhancedArtInWarehouse?: (weaponCategory: string, style: 'samurai' | 'ninja', artName: string) => void;
  onGoWorkbench: () => void;
}

const EFFECT_PAGE_SIZE = 60;
const searchPlaceholders = {
  sets: '搜套装名、词条名或说明…',
  effects: '搜词条、来源、说明或数值…',
  enhanced_arts: '搜武技名、武器或说明…',
};

export function CodexView({
  codex,
  items,
  onFilterInWarehouse,
  onFilterEnhancedArtInWarehouse,
  onGoWorkbench,
}: CodexViewProps) {
  const [tab, setTab] = useState<'sets' | 'effects' | 'enhanced_arts'>('sets');
  const [query, setQuery] = useState('');
  const [onlyGrace, setOnlyGrace] = useState<'all' | 'grace' | 'set'>('all');
  const [setOnlyOwned, setSetOnlyOwned] = useState(false);
  const [setSortBy, setSetSortBy] = useState<'default' | 'owned_desc'>('default');
  const [artWeapon, setArtWeapon] = useState<string>('all');
  const [artStyle, setArtStyle] = useState<'all' | 'samurai' | 'ninja'>('all');
  const [artOnlyOwned, setArtOnlyOwned] = useState(false);
  const [visibleEffectCount, setVisibleEffectCount] = useState(EFFECT_PAGE_SIZE);
  const [onlyWithNumbers, setOnlyWithNumbers] = useState(false);

  const [source, setSource] = useState('all');
  const activeSource = source === 'owned' && !items ? 'all' : source;
  const deferredSource = useDeferredValue(activeSource);
  const deferredQuery = useDeferredValue(query);
  const deferredOnlyWithNumbers = useDeferredValue(onlyWithNumbers);
  const isUpdatingEffects = deferredSource !== activeSource || deferredQuery !== query || deferredOnlyWithNumbers !== onlyWithNumbers;

  const ownedSetCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!items) return counts;
    for (const it of items) {
      if (it.kind === 'soul_core' || it.kind === 'scroll') continue;
      if (it.grace_name) counts.set(it.grace_name, (counts.get(it.grace_name) ?? 0) + 1);
      if (it.set_name) counts.set(it.set_name, (counts.get(it.set_name) ?? 0) + 1);
    }
    return counts;
  }, [items]);

  const ownedArtCounts = useMemo(() => {
    const counts = new Map<string, number>();
    if (!items) return counts;
    for (const it of items) {
      if (it.kind !== 'melee_weapon' || !it.enhanced_martial_art_name) continue;
      if (it.style_hint === 'samurai' || it.style_hint === 'ninja') {
        const key = `${it.category}|${it.style_hint}|${it.enhanced_martial_art_name}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      } else {
        const fallback = `${it.category}|${it.enhanced_martial_art_name}`;
        counts.set(fallback, (counts.get(fallback) ?? 0) + 1);
      }
    }
    return counts;
  }, [items]);

  const allEnhancedArts = useMemo(() => codex?.enhanced_martial_arts ?? [], [codex]);
  const artWeaponOptions = useMemo(() => {
    const seen = new Map<string, { label: string; style: 'samurai' | 'ninja'; count: number }>();
    for (const a of allEnhancedArts) {
      if (artStyle !== 'all' && a.style !== artStyle) continue;
      const key = `${a.weapon_category}|${a.style}`;
      const existing = seen.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        seen.set(key, { label: a.weapon_label, style: a.style, count: 1 });
      }
    }
    return [
      { value: 'all', label: '全部武器' },
      ...Array.from(seen.entries()).map(([key, info]) => ({
        value: key,
        label: info.label,
        hint: `${info.style === 'samurai' ? '武士' : '忍者'} · ${info.count}`,
      })),
    ];
  }, [allEnhancedArts, artStyle]);

  const filteredEnhancedArts = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return allEnhancedArts.filter((a) => {
      if (artStyle !== 'all' && a.style !== artStyle) return false;
      if (artWeapon !== 'all' && `${a.weapon_category}|${a.style}` !== artWeapon) return false;
      const owned =
        (ownedArtCounts.get(`${a.weapon_category}|${a.style}|${a.name}`) ?? 0) +
        (ownedArtCounts.get(`${a.weapon_category}|${a.name}`) ?? 0);
      if (artOnlyOwned && owned === 0) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        a.weapon_label.toLowerCase().includes(q) ||
        a.desc.toLowerCase().includes(q)
      );
    });
  }, [allEnhancedArts, artStyle, artWeapon, artOnlyOwned, ownedArtCounts, deferredQuery]);

  const visibleSets = useMemo(() => (codex?.sets ?? []).filter((s) => isVisibleSetName(s.name)), [codex]);
  const filteredSets = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const list = visibleSets.filter((s) => {
      if (onlyGrace === 'grace' && !s.is_grace) return false;
      if (onlyGrace === 'set' && s.is_grace) return false;
      if (items && setOnlyOwned && (ownedSetCounts.get(s.name) ?? 0) === 0) return false;
      if (!q) return true;
      const hay = [s.name, ...s.bonuses.map((b) => `${b.name} ${b.formatted}`)].join(' ').toLowerCase();
      return hay.includes(q);
    });
    if (items && setSortBy === 'owned_desc') {
      return [...list].sort(
        (a, b) => (ownedSetCounts.get(b.name) ?? 0) - (ownedSetCounts.get(a.name) ?? 0),
      );
    }
    return list;
  }, [visibleSets, deferredQuery, onlyGrace, items, setOnlyOwned, setSortBy, ownedSetCounts]);

  const visibleEffects = useMemo(() => (codex?.effects ?? []).filter((e) => isVisibleSetName(e.name)), [codex]);
  const origins = useMemo(
    () => codex && tab === 'effects' ? indexEffectSources(codex, items) : new Map<number, EffectOrigin>(),
    [codex, items, tab],
  );
  const originOptions = useMemo(() => sourceOptions(origins, !!items), [origins, items]);
  const matchedEffects = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    return visibleEffects.filter((e) => {
      const numbers = effectNumbers[e.prefix];
      if (deferredOnlyWithNumbers && !numbers) return false;
      const origin = origins.get(e.prefix);
      if (!origin?.filters.has(deferredSource)) return false;
      return !q || String(e.prefix) === q || origin.search.includes(q) ||
        [e.name, e.desc, numbers?.summary].some(value => value?.toLowerCase().includes(q));
    });
  }, [visibleEffects, origins, deferredSource, deferredQuery, deferredOnlyWithNumbers]);

  useEffect(() => {
    setVisibleEffectCount(EFFECT_PAGE_SIZE);
  }, [tab, deferredSource, deferredQuery, deferredOnlyWithNumbers]);

  const displayedEffects = useMemo(
    () => matchedEffects.slice(0, visibleEffectCount),
    [matchedEffects, visibleEffectCount],
  );
  const hasMoreEffects = visibleEffectCount < matchedEffects.length;

  if (!codex) {
    return (
      <section className="panel">
        <h1>图鉴与规则</h1>
        <p style={{ color: 'var(--muted)' }}>请先在工作台载入存档。</p>
        <Button data-air-density="default" variant="primary" onClick={onGoWorkbench}>
          前往工作台
        </Button>
      </section>
    );
  }

  return (
    <div>
      <div className="page-header" style={{ marginBottom: '0.85rem' }}>
        <h1 style={{ margin: 0 }}>图鉴与规则</h1>
      </div>

      <div className="bucket-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
          <SegmentedControl
            size="sm"
            ariaLabel="图鉴分类"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'sets', label: '套装与恩宠 (' + visibleSets.length + ')' },
              { value: 'effects', label: '特殊效果词典 (' + visibleEffects.length + ')' },
              ...(allEnhancedArts.length
                ? [{ value: 'enhanced_arts' as const, label: '神宝强化武技 (' + allEnhancedArts.length + ')' }]
                : []),
            ]}
          />

          {tab === 'sets' && (
            <>
              <div style={{ minWidth: '9.5rem' }}>
                <Select
                  label=""
                  placeholder="组合类型"
                  value={onlyGrace}
                  onChange={(v) => setOnlyGrace(v as typeof onlyGrace)}
                  options={[
                    { value: 'all', label: '全部组合效果' },
                    { value: 'grace', label: '仅恩宠' },
                    { value: 'set', label: '仅固定套装' },
                  ]}
                />
              </div>
              {items && (
                <>
                  <div style={{ minWidth: '9rem' }}>
                    <Select
                      label=""
                      placeholder="排序方式"
                      value={setSortBy}
                      onChange={(v) => setSetSortBy(v as typeof setSortBy)}
                      options={[
                        { value: 'default', label: '默认顺序' },
                        { value: 'owned_desc', label: '按库存数量降序' },
                      ]}
                    />
                  </div>
                  <Checkbox
                    size="sm"
                    checked={setOnlyOwned}
                    onChange={setSetOnlyOwned}
                    label="仅看已持有"
                  />
                </>
              )}
            </>
          )}

          {tab === 'effects' && (
            <>
              <div className="effect-source-filter">
                <Select
                  label=""
                  placeholder="词条来源"
                  value={activeSource}
                  options={originOptions}
                  onChange={setSource}
                />
              </div>
              <Checkbox size="sm" checked={onlyWithNumbers} onChange={setOnlyWithNumbers} label="仅看有数值补充" />
            </>
          )}

          {tab === 'enhanced_arts' && (
            <>
              <div style={{ minWidth: '7rem' }}>
                <Select
                  label=""
                  placeholder="风格"
                  value={artStyle}
                  onChange={(v) => {
                    const next = v as typeof artStyle;
                    setArtStyle(next);
                    if (next !== 'all' && artWeapon !== 'all' && !artWeapon.endsWith(`|${next}`)) {
                      setArtWeapon('all');
                    }
                  }}
                  options={[
                    { value: 'all', label: '全部风格' },
                    { value: 'samurai', label: '武士' },
                    { value: 'ninja', label: '忍者' },
                  ]}
                />
              </div>
              <div style={{ minWidth: '10.5rem' }}>
                <Select
                  label=""
                  placeholder="武器类型"
                  value={artWeapon}
                  onChange={setArtWeapon}
                  options={artWeaponOptions}
                />
              </div>
              {items && (
                <Checkbox
                  size="sm"
                  checked={artOnlyOwned}
                  onChange={setArtOnlyOwned}
                  label="仅看已持有"
                />
              )}
            </>
          )}

          <div style={{ width: 260 }}>
            <SearchInput
              size="sm"
              aria-label="图鉴搜索"
              placeholder={searchPlaceholders[tab]}
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>
        </div>
      </div>

      {tab === 'sets' ? (
        filteredSets.length === 0 ? (
          <div className="panel codex-empty">
            {query.trim() ? `没有匹配「${query.trim()}」的套装或恩宠。` : '当前筛选条件下没有匹配的套装或恩宠。'}
          </div>
        ) : (
          <div className="codex-cards">
            {filteredSets.map((s) => {
              const owned = ownedSetCounts.get(s.name) ?? 0;
              return (
                <article key={s.set_id} className="panel">
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: '0.6rem' }}>
                    <strong style={{ color: s.is_grace ? 'var(--success-ink)' : 'var(--text-strong)', fontSize: '0.92rem' }}>
                      {s.name}
                    </strong>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      {owned > 0 && onFilterInWarehouse && (
                        <Button
                          className="inventory-link"
                          size="xs"
                          variant="ghost"
                          title={`在仓库清理中查看 ${s.name} 的 ${owned} 件装备`}
                          onClick={() => onFilterInWarehouse(s.name)}
                        >
                          库存 {owned} 件 <ArrowUpRight size={12} />
                        </Button>
                      )}
                      <Badge tone={s.is_grace ? 'success' : 'accent'}>
                        {s.is_grace ? '恩宠' : '套装'}
                      </Badge>
                    </div>
                  </div>
                  <SetBonusTiers set={s} codex showEthereal />
                </article>
              );
            })}
          </div>
        )
      ) : tab === 'enhanced_arts' ? (
        <>
          <div style={{ fontSize: '0.78rem', color: 'var(--muted)', marginBottom: '0.65rem' }}>
            共收录 {allEnhancedArts.length} 个神宝近战武器可随机附带的强化武技（当前显示 {filteredEnhancedArts.length} 个）。强化幅度随武器爱用度提升，游戏内未公开具体百分比，标签展示解包确认的强化倾向。
          </div>
          {filteredEnhancedArts.length === 0 ? (
            <div className="panel codex-empty">没有匹配当前筛选条件的神宝强化武技。</div>
          ) : (
            <div className="codex-cards">
              {filteredEnhancedArts.map((a) => {
                const owned =
                  (ownedArtCounts.get(`${a.weapon_category}|${a.style}|${a.name}`) ?? 0) +
                  (ownedArtCounts.get(`${a.weapon_category}|${a.name}`) ?? 0);
                return (
                  <article key={`${a.id}-${a.weapon_category}-${a.style}`} className="panel">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: '0.4rem' }}>
                      <strong style={{ fontSize: '0.9rem', color: 'var(--text-strong)' }}>{a.name}</strong>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {owned > 0 && onFilterEnhancedArtInWarehouse && (
                          <Button
                            className="inventory-link"
                            size="xs"
                            variant="ghost"
                            title={`在仓库清理中筛选带「强化·${a.name}」的 ${a.weapon_label}`}
                            onClick={() => onFilterEnhancedArtInWarehouse(a.weapon_category, a.style, a.name)}
                          >
                            库存 {owned} 件 <ArrowUpRight size={12} />
                          </Button>
                        )}
                        <Badge tone="neutral">
                          {a.weapon_label}
                        </Badge>
                        <Badge tone={a.bias === 'ki_damage' ? 'warning' : 'accent'}>
                          {a.bias === 'ki_damage' ? '偏精力伤害' : '偏伤害强化'}
                        </Badge>
                      </div>
                    </div>
                    {a.desc && (
                      <div style={{ fontSize: '0.8rem', color: 'var(--muted)', lineHeight: 1.5 }}>
                        {a.desc}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      ) : matchedEffects.length === 0 ? (
        <div className="panel codex-empty">{query.trim() ? `没有匹配「${query.trim()}」的特殊效果词条。` : '当前筛选条件下没有匹配的特殊效果词条。'}</div>
      ) : (
        <>
          <div className="effect-source-note">
            共 {matchedEffects.length} 条 · 点击卡片底部查看来源。分隔线下为数值参考（3.01.01，旧版另有标注），时长为基础值。
          </div>
          <div className={`codex-cards codex-effects${isUpdatingEffects ? ' codex-effects-pending' : ''}`}>
            {displayedEffects.map((effect) => <CodexEffectCard key={effect.prefix} effect={effect} origin={origins.get(effect.prefix)} />)}
          </div>
          {hasMoreEffects ? (
            <InfiniteScroll
              count={displayedEffects.length}
              hasMore={hasMoreEffects}
              rootMargin="280px 0px"
              label={`加载更多（已显示 ${displayedEffects.length} / ${matchedEffects.length} 条）`}
              onLoadMore={() => setVisibleEffectCount(prev => Math.min(matchedEffects.length, prev + EFFECT_PAGE_SIZE))}
            />
          ) : matchedEffects.length > EFFECT_PAGE_SIZE ? (
            <div className="codex-load-end">
              已显示全部 {matchedEffects.length} 条
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
