import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { aggregateBuildEffects } from '../storage/buildEffects';
import type { BuildDraft, ComputedSetActivation } from '../storage/builds';
import type { EffectTemplateDef, InventoryItem } from '../types';
import { Dialog } from './Dialog';

interface BuildEffectsDialogProps {
  initialStyle: 'samurai' | 'ninja';
  draft: BuildDraft;
  itemByUid: ReadonlyMap<number, InventoryItem>;
  samuraiScroll: InventoryItem | null;
  ninjaScroll: InventoryItem | null;
  samuraiSets: readonly ComputedSetActivation[];
  ninjaSets: readonly ComputedSetActivation[];
  codexEffects: readonly EffectTemplateDef[];
  onClose: () => void;
}

type FilterTab = 'all' | 'stacked' | 'set';

export function BuildEffectsDialog({
  initialStyle,
  draft,
  itemByUid,
  samuraiScroll,
  ninjaScroll,
  samuraiSets,
  ninjaSets,
  codexEffects,
  onClose,
}: BuildEffectsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [style, setStyle] = useState<'samurai' | 'ninja'>(initialStyle);
  const [weaponHand, setWeaponHand] = useState<'main_weapon' | 'sub_weapon'>('main_weapon');
  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  useLayoutEffect(() => {
    const node = dialogRef.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const summary = useMemo(
    () =>
      aggregateBuildEffects({
        style,
        weaponHand,
        draft,
        itemByUid,
        scroll: style === 'samurai' ? samuraiScroll : ninjaScroll,
        activeSets: style === 'samurai' ? samuraiSets : ninjaSets,
        codexEffects,
      }),
    [style, weaponHand, draft, itemByUid, samuraiScroll, ninjaScroll, samuraiSets, ninjaSets, codexEffects],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return summary.entries.filter((entry) => {
      if (filterTab === 'stacked' && entry.sources.length < 2) return false;
      if (filterTab === 'set' && !entry.hasSetBonus) return false;
      if (!q) return true;
      if (entry.name.toLowerCase().includes(q) || entry.displayValue.toLowerCase().includes(q)) {
        return true;
      }
      return entry.sources.some(
        (s) => s.sourceLabel.toLowerCase().includes(q) || s.itemName.toLowerCase().includes(q),
      );
    });
  }, [summary.entries, filterTab, query]);

  const stackedCount = useMemo(
    () => summary.entries.filter((e) => e.sources.length >= 2).length,
    [summary.entries],
  );
  const setCount = useMemo(
    () => summary.entries.filter((e) => e.hasSetBonus).length,
    [summary.entries],
  );

  const exclusionNotes = [
    summary.excludedUnmetCount > 0 ? `已排除 ${summary.excludedUnmetCount} 件属性未达标装备` : null,
    summary.excludedUnrevealedScroll ? '未解锁绘卷不计入' : null,
  ].filter(Boolean);

  return (
    <Dialog
      ref={dialogRef}
      className="panel build-effects-dialog"
      aria-labelledby="build-effects-title"
      onDismiss={onClose}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h2 id="build-effects-title" style={{ margin: 0 }}>
            特殊效果一览
          </h2>
          <span className="tag" data-tone="muted">
            {filtered.length} / {summary.entries.length} 项
          </span>
        </div>
        <button type="button" className="quiet sm" onClick={onClose} aria-label="关闭">
          <X size={15} />
        </button>
      </div>

      <div className="build-effects-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="segmented" role="group" aria-label="切换风格">
            <button
              type="button"
              aria-pressed={style === 'samurai'}
              onClick={() => {
                setStyle('samurai');
                setExpandedKey(null);
              }}
            >
              武士
            </button>
            <button
              type="button"
              aria-pressed={style === 'ninja'}
              onClick={() => {
                setStyle('ninja');
                setExpandedKey(null);
              }}
            >
              忍者
            </button>
          </div>

          {summary.hasSubWeapon && (
            <div className="segmented" role="group" aria-label="当前手持武器">
              <button
                type="button"
                aria-pressed={weaponHand === 'main_weapon'}
                onClick={() => setWeaponHand('main_weapon')}
              >
                主武器
              </button>
              <button
                type="button"
                aria-pressed={weaponHand === 'sub_weapon'}
                onClick={() => setWeaponHand('sub_weapon')}
              >
                副武器
              </button>
            </div>
          )}

          <div className="segmented" role="group" aria-label="筛选分类">
            <button type="button" aria-pressed={filterTab === 'all'} onClick={() => setFilterTab('all')}>
              全部
            </button>
            <button type="button" aria-pressed={filterTab === 'stacked'} onClick={() => setFilterTab('stacked')}>
              多件叠加 ({stackedCount})
            </button>
            <button type="button" aria-pressed={filterTab === 'set'} onClick={() => setFilterTab('set')}>
              套装加成 ({setCount})
            </button>
          </div>
        </div>

        <div style={{ position: 'relative', minWidth: 190, flex: '1 1 190px', maxWidth: 260 }}>
          <Search
            size={13}
            style={{ position: 'absolute', left: 9, top: 10, color: 'var(--subtle)', pointerEvents: 'none' }}
          />
          <input
            style={{ width: '100%', paddingLeft: 27 }}
            placeholder="搜词条名或来源…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {exclusionNotes.length > 0 && (
        <div style={{ fontSize: '0.75rem', color: 'var(--muted)', marginBottom: '0.55rem' }}>
          {exclusionNotes.join(' · ')}
        </div>
      )}

      <div className="build-effects-list">
        {filtered.length === 0 ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--muted)', fontSize: '0.84rem' }}>
            {summary.entries.length === 0 ? '当前风格暂无已生效词条' : '无匹配词条'}
          </div>
        ) : (
          filtered.map((entry) => {
            const isOpen = expandedKey === entry.key;
            const ethereal = entry.sources.every((src) => src.isEtherealBonus);
            return (
              <div key={entry.key} className="affix-set-expandable">
                <button
                  type="button"
                  className="affix-set-trigger build-effect-row-btn"
                  data-ethereal={ethereal || undefined}
                  title={ethereal ? '神宝套装额外效果预览，实际生效条件待核对' : undefined}
                  aria-expanded={isOpen}
                  onClick={() => setExpandedKey(isOpen ? null : entry.key)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    <span
                      className={entry.hasStar ? 'affix-star' : undefined}
                      style={{ fontSize: '0.84rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {entry.hasStar ? '★ ' : ''}
                      {entry.name}
                    </span>
                    {entry.sources.length >= 2 && (
                      <span className="tag" data-tone={entry.isNonStacking ? 'warning' : 'muted'}>
                        {entry.isNonStacking ? `不叠加 · ${entry.sources.length}处` : `×${entry.sources.length}`}
                      </span>
                    )}
                  </div>
                  <strong
                    style={{
                      fontSize: '0.84rem',
                      fontVariantNumeric: 'tabular-nums',
                      color: entry.hasStar ? 'var(--gold-bright)' : 'var(--text-strong)',
                      flexShrink: 0,
                    }}
                  >
                    {entry.displayValue}
                  </strong>
                </button>
                {isOpen && (
                  <div className="affix-set-tiers">
                    {entry.sources.map((src, idx) => (
                      <div key={idx} className="build-effect-source-row" data-ethereal={src.isEtherealBonus || undefined}>
                        <span style={{ color: src.isSetBonus ? 'var(--success-ink)' : 'var(--muted)' }}>
                          {src.sourceLabel}
                          {!src.isSetBonus && src.itemName ? ` · ${src.itemName}` : ''}
                        </span>
                        <span
                          style={{
                            fontVariantNumeric: 'tabular-nums',
                            fontWeight: 600,
                            color: src.isStar ? 'var(--gold-bright)' : 'var(--text-strong)',
                          }}
                        >
                          {src.isStar ? '★ ' : ''}
                          {src.formattedValue || '生效'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </Dialog>
  );
}
