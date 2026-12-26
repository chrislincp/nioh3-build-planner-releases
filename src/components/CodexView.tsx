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
  onGoWorkbench: () => void;
}

const INITIAL_EFFECT_LIMIT = 200;

export function CodexView({ codex, items, onFilterInWarehouse, onGoWorkbench }: CodexViewProps) {
  const [tab, setTab] = useState<'sets' | 'effects'>('sets');
  const [query, setQuery] = useState('');
  const [onlyGrace, setOnlyGrace] = useState<'all' | 'grace' | 'set'>('all');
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

          <div style={{ position: 'relative' }}>
            <Search size={14} style={{ position: 'absolute', left: 9, top: 10, color: 'var(--subtle)', pointerEvents: 'none' }} />
            <input
              style={{ width: 260, paddingLeft: 28 }}
              placeholder="搜索套装名 / 词条名 / 说明…"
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
