import { useMemo, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { SetBonusTiers } from './SetBonusTiers';
import { isVisibleSetName } from './ItemSearchFields';
import { Select } from './Select';
import type { CodexPayload, InventoryItem } from '../types';

interface CodexViewProps {
  codex: CodexPayload | null;
  items?: InventoryItem[];
  onFilterInWarehouse?: (setName: string) => void;
  onFilterEnhancedArtInWarehouse?: (weaponCategory: string, style: 'samurai' | 'ninja', artName: string) => void;
  onGoWorkbench: () => void;
}

const INITIAL_EFFECT_LIMIT = 200;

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
  const [artWeapon, setArtWeapon] = useState<string>('all');
  const [artStyle, setArtStyle] = useState<'all' | 'samurai' | 'ninja'>('all');
  const [artOnlyOwned, setArtOnlyOwned] = useState(false);
  const [showAllEffects, setShowAllEffects] = useState(false);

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
    const q = query.trim().toLowerCase();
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
  }, [allEnhancedArts, artStyle, artWeapon, artOnlyOwned, ownedArtCounts, query]);

  const visibleSets = useMemo(() => (codex?.sets ?? []).filter((s) => isVisibleSetName(s.name)), [codex]);
  const filteredSets = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visibleSets.filter((s) => {
      if (onlyGrace === 'grace' && !s.is_grace) return false;
      if (onlyGrace === 'set' && s.is_grace) return false;
      if (!q) return true;
      const hay = [s.name, ...s.bonuses.map((b) => `${b.name} ${b.formatted}`)].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [visibleSets, query, onlyGrace]);

  const visibleEffects = useMemo(() => (codex?.effects ?? []).filter((e) => isVisibleSetName(e.name)), [codex]);
  const matchedEffects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visibleEffects.filter((e) => !q || e.name.toLowerCase().includes(q) || e.desc.toLowerCase().includes(q));
  }, [visibleEffects, query]);
  const displayedEffects = showAllEffects ? matchedEffects : matchedEffects.slice(0, INITIAL_EFFECT_LIMIT);

  if (!codex) {
    return (
      <section className="panel">
        <h1>图鉴与规则</h1>
        <p style={{ color: 'var(--muted)' }}>请先在工作台载入存档。</p>
        <button type="button" className="primary" onClick={onGoWorkbench}>
          前往工作台
        </button>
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
          <div className="segmented" role="group" aria-label="图鉴分类">
            <button type="button" aria-pressed={tab === 'sets'} onClick={() => setTab('sets')}>
              套装与恩宠 ({visibleSets.length})
            </button>
            <button type="button" aria-pressed={tab === 'effects'} onClick={() => setTab('effects')}>
              特殊效果词典 ({visibleEffects.length})
            </button>
            {allEnhancedArts.length > 0 && (
              <button
                type="button"
                aria-pressed={tab === 'enhanced_arts'}
                onClick={() => setTab('enhanced_arts')}
              >
                神宝强化武技 ({allEnhancedArts.length})
              </button>
            )}
          </div>

          {tab === 'sets' && (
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
                <label className="check-inline" style={{ fontSize: '0.82rem' }}>
                  <input
                    type="checkbox"
                    checked={artOnlyOwned}
                    onChange={(e) => setArtOnlyOwned(e.target.checked)}
                  />
                  仅看已持有
                </label>
              )}
            </>
          )}

          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--subtle)', pointerEvents: 'none' }} />
            <input
              style={{ width: 260, paddingLeft: 28 }}
              placeholder={
                tab === 'enhanced_arts'
                  ? '搜索武技名 / 武器 / 说明…'
                  : '搜索套装名 / 词条名 / 说明…'
              }
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setShowAllEffects(false);
              }}
            />
          </div>
        </div>
      </div>

      {tab === 'sets' ? (
        filteredSets.length === 0 ? (
          <div className="panel codex-empty">没有匹配「{query.trim()}」的套装或恩宠。</div>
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
                        <button
                          type="button"
                          className="quiet sm codex-jump-btn"
                          title={`在仓库清理中查看 ${s.name} 的 ${owned} 件装备`}
                          onClick={() => onFilterInWarehouse(s.name)}
                        >
                          库存 {owned} 件 <ArrowUpRight size={12} />
                        </button>
                      )}
                      <span className="tag" data-tone={s.is_grace ? 'success' : 'accent'}>
                        {s.is_grace ? '恩宠' : '套装'}
                      </span>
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
                          <button
                            type="button"
                            className="quiet sm codex-jump-btn"
                            title={`在仓库清理中筛选带「强化·${a.name}」的 ${a.weapon_label}`}
                            onClick={() => onFilterEnhancedArtInWarehouse(a.weapon_category, a.style, a.name)}
                          >
                            库存 {owned} 件 <ArrowUpRight size={12} />
                          </button>
                        )}
                        <span className="tag" data-tone="muted">
                          {a.weapon_label}
                        </span>
                        <span className="tag" data-tone={a.bias === 'ki_damage' ? 'warning' : 'accent'}>
                          {a.bias === 'ki_damage' ? '偏精力伤害' : '偏伤害强化'}
                        </span>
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
        <div className="panel codex-empty">没有匹配「{query.trim()}」的特殊效果词条。</div>
      ) : (
        <>
          <div className="codex-cards">
            {displayedEffects.map((e) => (
              <article key={e.prefix} className="panel">
                <strong style={{ display: 'block', fontSize: '0.88rem', marginBottom: e.desc ? '0.35rem' : 0 }}>
                  {e.name}
                </strong>
                {e.desc && <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>{e.desc}</div>}
              </article>
            ))}
          </div>
          {!showAllEffects && matchedEffects.length > INITIAL_EFFECT_LIMIT && (
            <div className="codex-more-bar">
              <span>已显示前 {INITIAL_EFFECT_LIMIT} 条（共 {matchedEffects.length} 条），可输入关键词筛选。</span>
              <button type="button" className="sm" onClick={() => setShowAllEffects(true)}>
                显示全部 ({matchedEffects.length})
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
