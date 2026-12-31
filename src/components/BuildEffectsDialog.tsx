import { Badge, Button, Dialog, SearchInput, SegmentedControl } from '@chrislincp/air-ui';
import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, X } from 'lucide-react';
import { aggregateBuildEffects } from '../storage/buildEffects';
import type { BuildDraft, ComputedSetActivation } from '../storage/builds';
import type { EffectTemplateDef, InventoryItem } from '../types';
import { EffectLink } from './EffectInfo';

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
  const [style, setStyle] = useState<'samurai' | 'ninja'>(initialStyle);
  const [weaponHand, setWeaponHand] = useState<'main_weapon' | 'sub_weapon'>('main_weapon');
  const [filterTab, setFilterTab] = useState<FilterTab>('all');
  const [query, setQuery] = useState('');
  const [expandedKey, setExpandedKey] = useState<string | null>(null);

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
    <Dialog open hideCloseButton className="panel build-effects-dialog" ariaLabel="配装效果" onClose={onClose}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <h2 id="build-effects-title" style={{ margin: 0 }}>
            特殊效果一览
          </h2>
          <Badge tone="neutral">
            {filtered.length} / {summary.entries.length} 项
          </Badge>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="关闭">
          <X size={15} />
        </Button>
      </div>

      <div className="build-effects-toolbar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <SegmentedControl
            size="sm"
            ariaLabel="切换风格"
            value={style}
            onChange={next => {
              setStyle(next);
              setExpandedKey(null);
            }}
            options={[
              { value: 'samurai', label: '武士' },
              { value: 'ninja', label: '忍者' },
            ]}
          />

          {summary.hasSubWeapon && (
            <SegmentedControl
              size="sm"
              ariaLabel="当前手持武器"
              value={weaponHand}
              onChange={setWeaponHand}
              options={[
                { value: 'main_weapon', label: '主武器' },
                { value: 'sub_weapon', label: '副武器' },
              ]}
            />
          )}

          <SegmentedControl
            size="sm"
            ariaLabel="筛选分类"
            value={filterTab}
            onChange={setFilterTab}
            options={[
              { value: 'all', label: '全部' },
              { value: 'stacked', label: '多件叠加 (' + stackedCount + ')' },
              { value: 'set', label: '套装加成 (' + setCount + ')' },
            ]}
          />
        </div>

        <div style={{ minWidth: 190, flex: '1 1 190px', maxWidth: 260 }}>
          <SearchInput
            size="sm"
            aria-label="搜索词条名或来源"
            placeholder="搜词条名或来源…"
            value={query}
            onChange={e => setQuery(e.target.value)}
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
            // 同名效果可能有不同倍率，混合来源时只在各自的来源行查阅。
            const prefix = entry.sources[0].prefix;
            const sameEffect = entry.sources.every(src => src.prefix === prefix);
            return (
              <div key={entry.key} className="affix-set-expandable">
                <div
                  className="affix-set-trigger build-effect-row-btn"
                  data-ethereal={ethereal || undefined}
                  title={ethereal ? '神宝套装额外效果预览，实际生效条件待核对' : undefined}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                    <button
                      type="button"
                      className="build-effect-toggle"
                      aria-label={`${entry.name}的来源`}
                      aria-expanded={isOpen}
                      onClick={() => setExpandedKey(isOpen ? null : entry.key)}
                    >
                      {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </button>
                    <span
                      className={entry.hasStar ? 'affix-star' : undefined}
                      style={{ fontSize: '0.84rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {entry.hasStar ? '★ ' : ''}
                      <EffectLink prefix={sameEffect ? prefix : undefined} value={entry.displayValue}>
                        {entry.name}
                      </EffectLink>
                    </span>
                    {entry.sources.length >= 2 && (
                      <Badge tone={entry.isNonStacking ? 'warning' : 'neutral'}>
                        {entry.isNonStacking ? `不叠加 · ${entry.sources.length}处` : `×${entry.sources.length}`}
                      </Badge>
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
                </div>
                {isOpen && (
                  <div className="affix-set-tiers">
                    {entry.sources.map((src, idx) => (
                      <div key={idx} className="build-effect-source-row" data-ethereal={src.isEtherealBonus || undefined}>
                        <span style={{ color: src.isSetBonus ? 'var(--success-ink)' : 'var(--muted)' }}>
                          <EffectLink prefix={src.prefix} value={src.formattedValue}>
                            {src.sourceLabel}
                            {!src.isSetBonus && src.itemName ? ` · ${src.itemName}` : ''}
                          </EffectLink>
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
