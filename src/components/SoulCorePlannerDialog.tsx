import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Square,
  Unlock,
  X,
} from 'lucide-react';
import {
  cancelSoulCorePlan,
  inspectSoulCorePlanner,
  planSoulCoreRoute,
} from '../api';
import { Dialog } from './Dialog';
import { Select } from './Select';
import type {
  InventoryItem,
  SoulCoreInspectPayload,
  SoulCorePlanResponse,
  SoulCorePoolOption,
  SoulCoreTarget,
} from '../types';

interface SoulCorePlannerDialogProps {
  item: InventoryItem;
  initialTargetPrefixes?: readonly number[];
  onClose: () => void;
}

type PoolTab = 'all' | 'star' | 'normal';

const DEFAULT_STEPS = 50;
const MAX_STEPS = 500;

function TargetRange({ option, target, onChange, onRemove, disabled }: {
  option: SoulCorePoolOption;
  target: SoulCoreTarget;
  onChange: (target: SoulCoreTarget) => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  const { min_raw_value: min, max_raw_value: max } = target;
  // Several raw values can share one displayed grade (e.g. capped AAA+).
  const tiers = new Map<string, { low: number; high: number }>();
  for (const { label, raw_value } of option.values) {
    if (label) tiers.set(label, { low: tiers.get(label)?.low ?? raw_value, high: raw_value });
  }
  const choices = [...tiers];
  const highest = choices[choices.length - 1]?.[1];
  const change = (low: number | null, high: number | null) =>
    onChange({ ...target, min_raw_value: low, max_raw_value: high });
  const limited = min !== null || max !== null;
  return (
    <div className="soul-target">
      <div className="soul-target-head">
        <strong className={option.is_star ? 'affix-star' : undefined}>
          {option.is_star && '★ '}{option.name}
        </strong>
        {highest && (
          <button type="button" className="quiet sm" disabled={disabled}
            onClick={() => limited ? change(null, null) : change(highest.low, highest.high)}>
            {limited ? '恢复不限' : '只要最高'}
          </button>
        )}
        <button type="button" className="scroll-target-pill-x" disabled={disabled}
          aria-label={`移除目标 ${option.name}`} onClick={onRemove}><X size={14} /></button>
      </div>
      {highest && (
        <div className="soul-target-bounds">
          <Select<number | ''>
            label="" placeholder={`${option.name} 下限`} disabled={disabled} value={min ?? ''}
            options={[
              { value: '', label: '下限不限' },
              ...choices.filter(([, { low }]) => max === null || low <= max)
                .map(([label, { low }]) => ({ label, value: low })),
            ]}
            onChange={value => change(value === '' ? null : value, max)}
          />
          <span>至</span>
          <Select<number | ''>
            label="" placeholder={`${option.name} 上限`} disabled={disabled} value={max ?? ''}
            options={[
              { value: '', label: '上限不限' },
              ...choices.filter(([, { high }]) => min === null || high >= min)
                .map(([label, { high }]) => ({ label, value: high })),
            ]}
            onChange={value => change(min, value === '' ? null : value)}
          />
        </div>
      )}
    </div>
  );
}

export const SoulCorePlannerDialog = ({ item, initialTargetPrefixes, onClose }: SoulCorePlannerDialogProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [inspect, setInspect] = useState<SoulCoreInspectPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [protectedSlots, setProtectedSlots] = useState<number[]>([]);
  const [targets, setTargets] = useState<SoulCoreTarget[]>([]);
  const [query, setQuery] = useState('');
  const [poolTab, setPoolTab] = useState<PoolTab>('all');
  const [maxSteps, setMaxSteps] = useState<number | ''>(DEFAULT_STEPS);

  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [result, setResult] = useState<SoulCorePlanResponse | null>(null);
  const [activeRouteIdx, setActiveRouteIdx] = useState(0);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    setInspect(null);
    setTargets([]);
    setResult(null);
    setPlanError(null);
    inspectSoulCorePlanner(item)
      .then((payload) => {
        if (!alive) return;
        setInspect(payload);
        setProtectedSlots([]);
        if (initialTargetPrefixes && initialTargetPrefixes.length > 0) {
          const prefSet = new Set(initialTargetPrefixes);
          const prefill = payload.eligible_targets.find((opt) => prefSet.has(opt.group_key));
          if (prefill) {
            setTargets([
              {
                group_key: prefill.group_key,
                min_raw_value: null,
                max_raw_value: null,
              },
            ]);
          }
        }
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
      void cancelSoulCorePlan();
    };
  }, [item]);

  const optionByKey = useMemo(() => {
    const map = new Map<number, SoulCorePoolOption>();
    for (const opt of inspect?.eligible_targets ?? []) {
      map.set(opt.group_key, opt);
    }
    return map;
  }, [inspect]);

  const selectedSet = useMemo(() => new Set(targets.map(t => t.group_key)), [targets]);

  useEffect(() => {
    setResult(null);
    setPlanError(null);
  }, [targets, protectedSlots, maxSteps]);

  const filteredOptions = useMemo(() => {
    const list = inspect?.eligible_targets ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((opt) => {
      if (poolTab === 'star' && !opt.is_star) return false;
      if (poolTab === 'normal' && opt.is_star) return false;
      if (q && !opt.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [inspect, query, poolTab]);

  const toggleProtectedSlot = (slot: number) => {
    setProtectedSlots((prev) =>
      prev.includes(slot) ? prev.filter((s) => s !== slot) : [...prev, slot],
    );
  };

  const toggleTarget = (groupKey: number) => {
    setTargets((prev) =>
      prev.some(t => t.group_key === groupKey) ? prev.filter(t => t.group_key !== groupKey)
        : [...prev, { group_key: groupKey, min_raw_value: null, max_raw_value: null }],
    );
  };

  const runPlan = async () => {
    if (!inspect || !inspect.supported || targets.length === 0) return;
    setPlanning(true);
    setResult(null);
    setPlanError(null);
    setActiveRouteIdx(0);
    try {
      const resp = await planSoulCoreRoute(item, {
        targets,
        protected_slots: protectedSlots,
        max_steps: maxSteps || DEFAULT_STEPS,
        max_routes: 3,
      });
      setResult(resp);
    } catch (err) {
      setPlanError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanning(false);
    }
  };

  const activeRoute = result?.routes[activeRouteIdx] ?? result?.routes[0] ?? null;
  const editableSlots = useMemo(
    () => (inspect?.slots ?? []).filter((s) => s.editable),
    [inspect],
  );

  return (
    <Dialog
      ref={dialog}
      className="panel scroll-planner-dialog"
      aria-labelledby="soul-core-planner-title"
      onDismiss={() => {
        void cancelSoulCorePlan();
        onClose();
      }}
    >
      <div className="scroll-planner-head">
        <div className="scroll-planner-title-row">
          <Sparkles size={17} style={{ color: 'var(--accent)' }} />
          <h2 id="soul-core-planner-title" className={`r-text-${Math.min(5, item.rarity)}`}>
            魂核洗词条规划 · {item.name}
          </h2>
          <span className="tag" data-tone="muted">Lv.{item.level}</span>
          {inspect && (
            <>
              <span className="tag" data-tone="muted">
                已洗 {inspect.reroll_count} 次
              </span>
              <span className="tag" data-tone="muted">
                已解锁 {inspect.unlocked_group_count} 组魂核词条
              </span>
            </>
          )}
        </div>
        <button
          type="button"
          className="quiet sm"
          aria-label="关闭魂核洗词条规划"
          onClick={() => {
            void cancelSoulCorePlan();
            onClose();
          }}
        >
          <X size={16} />
        </button>
      </div>

      {loadError ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {loadError}
        </div>
      ) : !inspect ? (
        <div className="scroll-planner-empty scroll-planner-loading">
          <Loader2 size={22} className="scroll-spinner" />
          <div>正在读取魂核词条池与确定性候选…</div>
        </div>
      ) : !inspect.supported ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {inspect.unsupported_reason ?? '该魂核暂不支持重洗路径规划。'}
        </div>
      ) : (
        <div className="scroll-planner-body">
          {/* Left Column */}
          <div className="scroll-planner-left soul-planner-left">
            <section className="scroll-planner-card scroll-slots-compact-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span>当前词条（点锁保护槽位）</span>
                <span style={{ fontSize: '0.71rem', color: 'var(--subtle)', fontVariantNumeric: 'tabular-nums' }}>
                  Seed 0x{inspect.item_seed.toString(16).toUpperCase().padStart(8, '0')}
                </span>
              </div>
              <div className="scroll-slot-compact-list">
                {inspect.slots.map((sl) => {
                  const isProt = protectedSlots.includes(sl.slot);
                  return (
                    <div
                      key={sl.slot}
                      className={`scroll-slot-compact-row${isProt ? ' is-protected' : ''}`}
                    >
                      <span className="scroll-slot-idx">槽{sl.slot + 1}</span>
                      <span
                        className={`scroll-slot-name ${sl.is_star ? 'affix-star' : ''}`}
                        title={`${sl.name}${sl.formatted_value ? ` ${sl.formatted_value}` : ''}`}
                      >
                        {sl.is_star ? '★' : ''}
                        {sl.name}
                      </span>
                      {sl.formatted_value && (
                        <strong className="scroll-slot-val">{sl.formatted_value}</strong>
                      )}
                      {!sl.editable ? (
                        <span className="scroll-slot-badge">固有</span>
                      ) : (
                        <button
                          type="button"
                          className={`quiet sm scroll-prot-icon${isProt ? ' is-protected' : ''}`}
                          title={isProt ? '已保护（点击允许替换）' : '可替换（点击保护此槽）'}
                          aria-pressed={isProt}
                          disabled={planning}
                          onClick={() => toggleProtectedSlot(sl.slot)}
                        >
                          {isProt ? <Lock size={11} /> : <Unlock size={11} />}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="scroll-planner-card scroll-target-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span>目标词条（已选 {targets.length}）</span>
                {targets.length > 0 && (
                  <button
                    type="button"
                    className="quiet sm"
                    disabled={planning}
                    onClick={() => setTargets([])}
                  >
                    清空
                  </button>
                )}
              </div>

              {targets.length > 0 && (
                <div className="soul-target-list">
                  {targets.map(target => {
                    const opt = optionByKey.get(target.group_key);
                    return opt && (
                      <TargetRange key={target.group_key} target={target} option={opt} disabled={planning}
                        onRemove={() => toggleTarget(target.group_key)}
                        onChange={next => setTargets(prev => prev.map(t => t.group_key === next.group_key ? next : t))}
                      />
                    );
                  })}
                </div>
              )}

              <div className="scroll-pool-toolbar">
                <div className="scroll-pool-tabs" role="tablist" aria-label="魂核词条分类">
                  {(
                    [
                      ['all', '全部'],
                      ['star', '★ 星号'],
                      ['normal', '常规'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      aria-selected={poolTab === id}
                      className={`scroll-pool-tab${poolTab === id ? ' is-active' : ''}`}
                      onClick={() => setPoolTab(id)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="scroll-search-box">
                  <Search size={13} style={{ color: 'var(--subtle)', flex: 'none' }} />
                  <input
                    type="search"
                    placeholder="过滤魂核词条…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              </div>

              <div className="scroll-pool-list">
                {filteredOptions.length === 0 ? (
                  <div style={{ padding: '0.8rem', textAlign: 'center', fontSize: '0.78rem', color: 'var(--subtle)' }}>
                    无匹配词条
                  </div>
                ) : (
                  filteredOptions.map((opt) => {
                    const active = selectedSet.has(opt.group_key);
                    return (
                      <button
                        key={opt.group_key}
                        type="button"
                        className={`scroll-pool-item${active ? ' is-selected' : ''}`}
                        aria-pressed={active}
                        disabled={planning}
                        onClick={() => toggleTarget(opt.group_key)}
                      >
                        <span className={opt.is_star ? 'affix-star' : undefined}>
                          {opt.is_star ? '★ ' : ''}
                          {opt.name}
                        </span>
                        <span className="scroll-pool-meta">
                          {opt.max_formatted_value || '固定'}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>

            <div className="scroll-plan-controls">
              <label className="scroll-steps-field">
                <span>最多步数</span>
                <input
                  type="number"
                  min={1}
                  max={MAX_STEPS}
                  title={`搜索 1～${MAX_STEPS} 步`}
                  value={maxSteps}
                  disabled={planning}
                  onChange={e => {
                    const n = e.target.valueAsNumber;
                    setMaxSteps(Number.isFinite(n) ? Math.max(1, Math.min(MAX_STEPS, Math.trunc(n))) : '');
                  }}
                  onBlur={() => { if (maxSteps === '') setMaxSteps(DEFAULT_STEPS); }}
                />
              </label>
              {planning ? (
                <button type="button" className="danger sm" onClick={() => void cancelSoulCorePlan()}>
                  <Square size={12} /> 取消搜索
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={targets.length === 0}
                  onClick={runPlan}
                >
                  <Play size={13} /> 计算路径
                </button>
              )}
            </div>
          </div>

          {/* Right Column */}
          <div className="scroll-planner-right">
            {planError && (
              <div className="danger-box">
                <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                {planError}
              </div>
            )}

            {planning ? (
              <div className="scroll-planner-empty scroll-planner-loading" role="status" aria-live="polite">
                <Loader2 size={26} className="scroll-spinner" />
                <div style={{ fontWeight: 600, color: 'var(--text-strong)' }}>
                  正在计算魂核重洗路径…
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--subtle)' }}>
                  目标 {targets.length} 条 · 最多搜索 {maxSteps} 步（后台线程计算中）
                </div>
                <button
                  type="button"
                  className="danger sm"
                  style={{ marginTop: 6 }}
                  onClick={() => void cancelSoulCorePlan()}
                >
                  <Square size={12} /> 取消搜索
                </button>
              </div>
            ) : !result ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem', height: '100%', overflow: 'auto' }}>
                <div className="protect-box" style={{ marginBottom: 0 }}>
                  选择目标后可设置可接受范围，包含上下限。只设下限即可接受更高档位，保持不限则洗出该词条就算达标。档位按效果从弱到强排列。
                </div>
                <section className="scroll-planner-card">
                  <div className="section-head" style={{ marginBottom: '0.45rem' }}>
                    <span>当前神社候选预览（第 {inspect.reroll_count} 次计数 · 每槽 5 选 1）</span>
                  </div>
                  <div style={{ display: 'grid', gap: '0.65rem' }}>
                    {editableSlots.map((sl) => (
                      <div key={sl.slot} className="temper-slot-preview">
                        <div style={{ fontSize: '0.78rem', fontWeight: 650, marginBottom: 4, color: 'var(--text-strong)' }}>
                          槽{sl.slot + 1} · 当前：{sl.is_star ? '★' : ''}{sl.name} {sl.formatted_value}
                        </div>
                        <div className="scroll-cand-list">
                          {sl.current_offers.map((o) => (
                            <div key={o.offer_index} className="scroll-cand-line">
                              <span className="scroll-cand-slot">#{o.offer_index + 1}</span>
                              <span className={`scroll-cand-name${o.is_star ? ' affix-star' : ''}`}>
                                {o.is_star ? '★' : ''}{o.name}
                              </span>
                              <span className="scroll-cand-val">{o.formatted_value}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              </div>
            ) : result.status === 'already_satisfied' ? (
              <div className="protect-box">
                <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                {result.message}
              </div>
            ) : result.status === 'impossible' || result.status === 'not_found' || result.status === 'cancelled' ? (
              <div className="danger-box">
                <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                {result.message}
              </div>
            ) : (
              <>
                <div className="scroll-result-summary">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {result.routes.map((rt, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={idx === activeRouteIdx ? 'primary sm' : 'sm'}
                        onClick={() => setActiveRouteIdx(idx)}
                      >
                        路线 {idx + 1} · {rt.total_steps} 步
                        {rt.complete ? '' : `（${rt.matched_targets}/${rt.total_targets}）`}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--subtle)' }}>
                    扩展 {result.expanded_states.toLocaleString()} 状态 · 精确最深 {result.exact_depth_reached} 步
                  </div>
                </div>

                {activeRoute && (
                  <>
                    <div className={activeRoute.complete ? 'protect-box' : 'danger-box'} style={{ marginBottom: 4 }}>
                      {activeRoute.complete ? (
                        <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                      ) : (
                        <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                      )}
                      {result.message}
                    </div>

                    <div className="scroll-steps-table-wrap">
                      <table className="scroll-steps-table">
                        <thead>
                          <tr>
                            <th style={{ width: '4.5rem' }}>步次</th>
                            <th style={{ width: '28%' }}>建议操作</th>
                            <th style={{ width: '36%' }}>该槽 5 个候选</th>
                            <th>步后词条</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeRoute.steps.map((st) => (
                            <tr key={st.step}>
                              <td>
                                <strong>第 {st.step} 步</strong>
                                <div style={{ fontSize: '0.7rem', color: 'var(--subtle)' }}>
                                  计数 #{st.reroll_count_before}
                                </div>
                              </td>
                              <td>
                                {st.action_kind === 'refresh' ? (
                                  <span className="tag" data-tone="muted">
                                    <RefreshCw size={10} /> 刷新候选（不替换）
                                  </span>
                                ) : (
                                  <span className="tag" data-tone="accent" style={{ whiteSpace: 'normal', textAlign: 'left' }}>
                                    替换槽{(st.target_slot ?? 0) + 1} → #{(st.chosen_offer_index ?? 0) + 1}{' '}
                                    {st.chosen_is_star ? '★' : ''}
                                    {st.chosen_effect_name} {st.chosen_value}
                                  </span>
                                )}
                              </td>
                              <td>
                                {st.slot_offers.length === 0 ? (
                                  <span style={{ fontSize: '0.75rem', color: 'var(--subtle)' }}>
                                    任意可洗槽点击刷新推进计数 +1
                                  </span>
                                ) : (
                                  <div className="scroll-cand-list">
                                    {st.slot_offers.map((o) => {
                                      const chosen = st.chosen_offer_index === o.offer_index;
                                      return (
                                        <div
                                          key={o.offer_index}
                                          className={`scroll-cand-line${chosen ? ' is-chosen' : ''}`}
                                        >
                                          <span className="scroll-cand-slot">#{o.offer_index + 1}</span>
                                          <span className={`scroll-cand-name${o.is_star ? ' affix-star' : ''}`}>
                                            {o.is_star ? '★' : ''}{o.name}
                                          </span>
                                          <span className="scroll-cand-val">{o.formatted_value}</span>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </td>
                              <td>
                                <div className="scroll-after-list">
                                  {st.slots_after.map((s) => (
                                    <span
                                      key={s.slot}
                                      className={`scroll-after-pill${s.matched ? ' is-hit' : ''}`}
                                    >
                                      {s.is_star ? '★' : ''}
                                      {s.name}
                                      {s.formatted_value ? ` ${s.formatted_value}` : ''}
                                    </span>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <div className="scroll-planner-foot">
        <span>规则基线：{inspect?.game_build ?? '待核对'} · 完全离线内置规则</span>
        <span>纯只读路径规划，不修改魂核词条或种子</span>
      </div>
    </Dialog>
  );
};
