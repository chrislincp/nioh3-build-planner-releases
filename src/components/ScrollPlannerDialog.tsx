import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Lock,
  Play,
  Search,
  Sparkles,
  Square,
  Unlock,
  X,
} from 'lucide-react';
import {
  cancelScrollPlan,
  inspectScrollPlanner,
  planScrollRoute,
} from '../api';
import { Dialog } from './Dialog';
import { Select } from './Select';
import type {
  InventoryItem,
  ScrollInspectPayload,
  ScrollPlanResponse,
  ScrollPoolOption,
  ScrollTargetInput,
} from '../types';

interface ScrollPlannerDialogProps {
  item: InventoryItem;
  initialTargetPrefixes?: readonly number[];
  onClose: () => void;
}

type PoolTab = 'all' | 'star' | 'special' | 'normal';

// Matches scroll_sim::UNFINISHED_MASTERPIECE_EID. The solver moves this
// protection with the resulting Grace when 画龙点睛 reorders the slots.
const UNFINISHED_MASTERPIECE_EID = 1;

type ScrollBoundKind = 'percent_pos' | 'percent_neg' | 'integer' | 'grade';

function detectScrollBoundKind(opt: ScrollPoolOption): ScrollBoundKind {
  if (opt.min_formatted.endsWith('%') && opt.max_formatted.endsWith('%')) {
    return opt.min_formatted.startsWith('-') ? 'percent_neg' : 'percent_pos';
  }
  if (/^[+-]?\d+$/.test(opt.min_formatted) && /^[+-]?\d+$/.test(opt.max_formatted)) {
    return 'integer';
  }
  return 'grade';
}

function ScrollTargetNumericInput({
  opt,
  kind,
  minRaw,
  disabled,
  onChange,
}: {
  opt: ScrollPoolOption;
  kind: 'percent_pos' | 'percent_neg' | 'integer';
  minRaw: number | null;
  disabled: boolean;
  onChange: (nextRaw: number | null) => void;
}) {
  const isPct = kind !== 'integer';
  const formatRaw = (raw: number) => (isPct ? String(Number((raw / 10).toFixed(1))) : String(raw));
  const [text, setText] = useState<string>(() => (minRaw == null ? '' : formatRaw(minRaw)));

  useEffect(() => {
    setText(minRaw == null ? '' : formatRaw(minRaw));
  }, [minRaw, isPct]);

  const minDisplay = isPct ? Number((opt.min_raw_value / 10).toFixed(1)) : opt.min_raw_value;
  const maxDisplay = isPct ? Number((opt.max_raw_value / 10).toFixed(1)) : opt.max_raw_value;
  const prefix = kind === 'percent_neg' ? '≥-' : '≥';

  const commit = (rawText: string) => {
    const trimmed = rawText.trim().replace(/^[+-]/, '');
    if (trimmed === '') {
      onChange(null);
      return;
    }
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return;
    const raw = isPct ? Math.round(n * 10) : Math.round(n);
    const clamped = Math.max(opt.min_raw_value, Math.min(opt.max_raw_value, raw));
    onChange(clamped);
    setText(formatRaw(clamped));
  };

  return (
    <div className="scroll-target-num" title={`范围 ${opt.min_formatted}~${opt.max_formatted}`}>
      <span className="scroll-target-num-prefix">{prefix}</span>
      <input
        type="number"
        disabled={disabled}
        step={isPct ? 0.1 : 1}
        min={minDisplay}
        max={maxDisplay}
        placeholder={`${minDisplay}~${maxDisplay}`}
        aria-label={`${opt.name} 最低数值`}
        value={text}
        onChange={(e) => {
          const val = e.target.value;
          setText(val);
          const trimmed = val.trim().replace(/^[+-]/, '');
          if (trimmed === '') {
            onChange(null);
            return;
          }
          const n = Number(trimmed);
          if (Number.isFinite(n) && n >= 0) {
            onChange(isPct ? Math.round(n * 10) : Math.round(n));
          }
        }}
        onBlur={() => commit(text)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      {isPct && <span className="scroll-target-num-unit">%</span>}
    </div>
  );
}

function optionsConflict(a: ScrollPoolOption, b: ScrollPoolOption): boolean {
  if (a.prefix === b.prefix) return true;
  return ((a.conflict_lo & b.conflict_lo) !== 0) || ((a.conflict_hi & b.conflict_hi) !== 0);
}

export const ScrollPlannerDialog = ({ item, initialTargetPrefixes, onClose }: ScrollPlannerDialogProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [inspect, setInspect] = useState<ScrollInspectPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [protectedSlots, setProtectedSlots] = useState<number[]>([]);
  const [targets, setTargets] = useState<ScrollTargetInput[]>([]);
  const [query, setQuery] = useState('');
  const [poolTab, setPoolTab] = useState<PoolTab>('all');
  const [maxSteps, setMaxSteps] = useState(15);

  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [result, setResult] = useState<ScrollPlanResponse | null>(null);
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
    setResult(null);
    setPlanError(null);
    inspectScrollPlanner(item)
      .then((payload) => {
        if (!alive) return;
        setInspect(payload);
        const defaultProtected = payload.current_slots
          .filter((s) => s.is_grace || s.effect_id === UNFINISHED_MASTERPIECE_EID)
          .map((s) => s.slot);
        setProtectedSlots(defaultProtected);
        if (initialTargetPrefixes && initialTargetPrefixes.length > 0) {
          const prefSet = new Set(initialTargetPrefixes);
          const prefill = payload.eligible_targets.find((opt) => prefSet.has(opt.prefix));
          if (prefill) {
            setTargets([
              {
                prefix: prefill.prefix,
                min_raw_value: null,
                require_star: prefill.is_star,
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
      void cancelScrollPlan();
    };
  }, [item]);

  const optionByPrefix = useMemo(() => {
    const map = new Map<number, ScrollPoolOption>();
    for (const opt of inspect?.eligible_targets ?? []) {
      map.set(opt.prefix, opt);
    }
    return map;
  }, [inspect]);

  const selectedPrefixes = useMemo(
    () => new Set(targets.map((t) => t.prefix)),
    [targets],
  );

  const hasSpecialSlot = useMemo(
    () => (inspect?.eligible_targets ?? []).some((o) => o.is_special_pool),
    [inspect],
  );

  const filteredOptions = useMemo(() => {
    const list = inspect?.eligible_targets ?? [];
    const q = query.trim().toLowerCase();
    return list.filter((opt) => {
      if (poolTab === 'star' && !opt.is_star) return false;
      if (poolTab === 'special' && !opt.is_special_pool) return false;
      if (poolTab === 'normal' && (opt.is_star || opt.is_special_pool)) return false;
      if (q && !opt.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [inspect, query, poolTab]);

  const conflictReasonForOption = (opt: ScrollPoolOption): string | null => {
    for (const t of targets) {
      if (t.prefix === opt.prefix) continue;
      const other = optionByPrefix.get(t.prefix);
      if (other && optionsConflict(opt, other)) {
        return `与「${other.name}」互斥`;
      }
    }
    if (inspect) {
      for (const sl of inspect.current_slots) {
        if (!sl.is_fixed && !protectedSlots.includes(sl.slot)) continue;
        if (sl.prefix === opt.prefix) continue;
        const slOpt = optionByPrefix.get(sl.prefix);
        if (slOpt && optionsConflict(opt, slOpt)) {
          return `与「${sl.name}」互斥`;
        }
      }
    }
    return null;
  };

  const toggleProtectedSlot = (slot: number) => {
    setProtectedSlots((prev) =>
      prev.includes(slot) ? prev.filter((s) => s !== slot) : [...prev, slot],
    );
  };

  const toggleTarget = (opt: ScrollPoolOption) => {
    setTargets((prev) => {
      if (prev.some((t) => t.prefix === opt.prefix)) {
        return prev.filter((t) => t.prefix !== opt.prefix);
      }
      return [
        ...prev,
        {
          prefix: opt.prefix,
          min_raw_value: null,
          require_star: opt.is_star,
        },
      ];
    });
  };

  const updateTargetMin = (prefix: number, minRaw: number | null) => {
    setTargets((prev) =>
      prev.map((t) =>
        t.prefix === prefix ? { ...t, min_raw_value: minRaw } : t,
      ),
    );
  };

  const searchId = useRef(0);
  useLayoutEffect(() => {
    searchId.current++;
    setResult(null);
    setPlanError(null);
    setPlanning(false);
  }, [item, targets, protectedSlots, maxSteps]);

  const runPlan = async () => {
    if (!inspect || !inspect.supported || targets.length === 0) return;
    const id = ++searchId.current;
    setPlanning(true);
    setResult(null);
    setPlanError(null);
    setActiveRouteIdx(0);
    try {
      const resp = await planScrollRoute(item, {
        targets,
        protected_slots: protectedSlots,
        max_steps: maxSteps,
        max_nodes: 45_000,
        max_routes: 3,
      });
      if (id === searchId.current) setResult(resp);
    } catch (err) {
      if (id === searchId.current) setPlanError(err instanceof Error ? err.message : String(err));
    } finally {
      if (id === searchId.current) setPlanning(false);
    }
  };

  const handleCancel = async () => {
    await cancelScrollPlan();
  };

  const activeRoute = result?.routes[activeRouteIdx] ?? result?.routes[0] ?? null;

  const hasRangeChoices = (opt: ScrollPoolOption | undefined) =>
    Boolean(opt && opt.min_raw_value < opt.max_raw_value && (opt.values?.length ?? 0) > 1);

  const simpleTargets = targets.filter((t) => !hasRangeChoices(optionByPrefix.get(t.prefix)));
  const rangedTargets = targets.filter((t) => hasRangeChoices(optionByPrefix.get(t.prefix)));

  const mutableSlotCapacity = useMemo(() => {
    if (!inspect) return null;
    const openCurrent = inspect.current_slots.filter(
      (sl) => !sl.is_fixed && !protectedSlots.includes(sl.slot),
    ).length;
    const paintExtra = !inspect.painted && inspect.painting_eligible ? 1 : 0;
    return openCurrent + paintExtra;
  }, [inspect, protectedSlots]);

  const overSlotCapacity = useMemo(() => {
    if (!inspect || mutableSlotCapacity == null) return false;
    const lockedPrefixes = new Set(
      inspect.current_slots
        .filter((sl) => sl.is_fixed || protectedSlots.includes(sl.slot))
        .map((sl) => sl.prefix),
    );
    const needed = targets.filter((t) => !lockedPrefixes.has(t.prefix)).length;
    return needed > mutableSlotCapacity;
  }, [inspect, protectedSlots, targets, mutableSlotCapacity]);

  return (
    <Dialog
      ref={dialog}
      className="panel scroll-planner-dialog"
      aria-labelledby="scroll-planner-title"
      onDismiss={() => {
        void cancelScrollPlan();
        onClose();
      }}
    >
      <div className="scroll-planner-head">
        <div className="scroll-planner-title-row">
          <Sparkles size={17} style={{ color: 'var(--accent)' }} />
          <h2 id="scroll-planner-title" className={`r-text-${Math.min(5, item.rarity)}`}>
            洗词条规划 · {item.name}
          </h2>
          <span className="tag" data-tone="muted">Lv.{item.level}</span>
          {inspect && (
            <>
              <span className="tag" data-tone={inspect.unlocked ? 'success' : 'warning'}>
                {inspect.unlocked ? '已解锁' : '未解锁（需先通关 1 把）'}
              </span>
              <span className="tag" data-tone={inspect.remaining_attempts === 0 ? 'warning' : 'muted'}>
                余 {inspect.remaining_attempts} 次 · 已洗 {inspect.clear_count} 轮
              </span>
              {inspect.painted ? (
                <span className="tag" data-tone="brass">已添画</span>
              ) : inspect.painting_clears_needed != null ? (
                <span className="tag" data-tone="brass">
                  预计再打 {inspect.painting_clears_needed} 把添画成功
                </span>
              ) : null}
              {inspect.finishing_clears_needed != null && (
                <span className="tag" data-tone="brass">
                  画龙点睛：预计再打 {inspect.finishing_clears_needed} 把成功
                  {inspect.finishing_new_rarity === 5 ? '（升神宝）' : inspect.finishing_new_rarity === 4 ? '（升神器）' : ''}
                  {inspect.finishing_grace_name ? ` → ${inspect.finishing_grace_name}` : ''}
                </span>
              )}
            </>
          )}
        </div>
        <button
          type="button"
          className="quiet sm"
          aria-label="关闭洗词条规划"
          onClick={() => {
            void cancelScrollPlan();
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
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--muted)' }}>
          正在读取绘卷规则与种子状态…
        </div>
      ) : !inspect.supported ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {inspect.unsupported_reason ?? '当前绘卷暂不支持确定性路径规划。'}
        </div>
      ) : (
        <div className="scroll-planner-body">
          {/* Left Column: Smooth Scrollable Config + Always-Visible Sticky Footer */}
          <div className="scroll-planner-left scroll-planner-left-flow">
            <div className="scroll-planner-left-scroll">
            {/* Compact current slots: 1 line per slot, no scrolling needed */}
            <section className="scroll-planner-card scroll-slots-compact-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span>当前词条（点锁保护槽位）</span>
                <span style={{ fontSize: '0.71rem', color: 'var(--subtle)', fontVariantNumeric: 'tabular-nums' }}>
                  Seed {inspect.seed_hex}
                </span>
              </div>
              <div className="scroll-slot-compact-list">
                {inspect.current_slots.map((sl) => {
                  const isProt = protectedSlots.includes(sl.slot);
                  const name = sl.effect_id === UNFINISHED_MASTERPIECE_EID && inspect.finishing_grace_name
                    ? `${sl.name}（${inspect.finishing_grace_name}）`
                    : sl.name;
                  return (
                    <div
                      key={sl.slot}
                      className={`scroll-slot-compact-row${isProt ? ' is-protected' : ''}`}
                    >
                      <span className="scroll-slot-idx">槽{sl.slot + 1}</span>
                      <span
                        className={`scroll-slot-name ${
                          sl.is_grace
                            ? 'affix-grace'
                            : sl.is_star
                              ? 'affix-star'
                              : ''
                        }`}
                        title={`${name}${sl.formatted_value ? ` ${sl.formatted_value}` : ''}`}
                      >
                        {sl.is_star ? '★' : ''}
                        {name}
                      </span>
                      {sl.formatted_value && (
                        <strong className="scroll-slot-val">{sl.formatted_value}</strong>
                      )}
                      {sl.is_fixed ? (
                        <span className="scroll-slot-badge">固有</span>
                      ) : (
                        <button
                          type="button"
                          className={`quiet sm scroll-prot-icon${isProt ? ' is-protected' : ''}`}
                          title={isProt ? '已保护（点击允许替换）' : '可替换（点击保护此槽）'}
                          aria-pressed={isProt}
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

            {/* Target picker: natural height inside left-scroll, no tiny inner scroll trap */}
            <section className="scroll-planner-card scroll-target-card scroll-target-card-flow">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <span>
                    目标词条（{targets.length}
                    {mutableSlotCapacity != null ? ` / ${mutableSlotCapacity} 槽` : ''}）
                  </span>
                  {overSlotCapacity && (
                    <span className="tag" data-tone="warning" title="选中的目标数超过当前可洗槽位数（含未触发添画），计算会失败">
                      超出可洗槽位
                    </span>
                  )}
                </span>
                {targets.length > 0 && (
                  <button
                    type="button"
                    className="quiet sm"
                    onClick={() => {
                      setTargets([]);
                      setResult(null);
                    }}
                  >
                    清空
                  </button>
                )}
              </div>

              {simpleTargets.length > 0 && (
                <div className="scroll-target-pills">
                  {simpleTargets.map((t) => {
                    const opt = optionByPrefix.get(t.prefix);
                    return (
                      <span key={t.prefix} className="scroll-target-pill">
                        <span className={opt?.is_star ? 'affix-star' : undefined}>
                          {opt?.is_star ? '★' : ''}
                          {opt?.name ?? `0x${t.prefix.toString(16)}`}
                        </span>
                        <button
                          type="button"
                          className="scroll-target-pill-x"
                          aria-label="移除目标"
                          onClick={() => opt && toggleTarget(opt)}
                        >
                          <X size={11} />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {rangedTargets.length > 0 && (
                <div className="scroll-range-inputs">
                  {rangedTargets.map((t) => {
                    const opt = optionByPrefix.get(t.prefix)!;
                    const kind = detectScrollBoundKind(opt);
                    const tiers = new Map<string, number>();
                    for (const { label, raw_value } of opt.values ?? []) {
                      if (label && !tiers.has(label)) tiers.set(label, raw_value);
                    }
                    const choices = [...tiers];
                    const highest = kind === 'grade'
                      ? (choices[choices.length - 1]?.[1] ?? opt.max_raw_value)
                      : opt.max_raw_value;
                    const limited = t.min_raw_value !== null;
                    return (
                      <div key={t.prefix} className="scroll-range-row">
                        <span
                          className={`scroll-range-name ${opt.is_star ? 'affix-star' : ''}`}
                          title={`${opt.name}（${opt.min_formatted}~${opt.max_formatted}）`}
                        >
                          {opt.is_star ? '★ ' : ''}
                          {opt.name}
                        </span>
                        <div className="scroll-range-controls">
                          {kind === 'grade' ? (
                            <div className="scroll-target-grade-select">
                              <Select<number | ''>
                                label=""
                                placeholder="不限"
                                disabled={planning}
                                value={t.min_raw_value ?? ''}
                                options={[
                                  { value: '', label: '不限' },
                                  ...choices.map(([label, raw]) => ({
                                    value: raw,
                                    label: `≥ ${label}`,
                                  })),
                                ]}
                                onChange={(val) => updateTargetMin(t.prefix, val === '' ? null : val)}
                              />
                            </div>
                          ) : (
                            <ScrollTargetNumericInput
                              opt={opt}
                              kind={kind}
                              minRaw={t.min_raw_value}
                              disabled={planning}
                              onChange={(val) => updateTargetMin(t.prefix, val)}
                            />
                          )}
                          <button
                            type="button"
                            className={`quiet sm scroll-range-max-btn${limited && t.min_raw_value === highest ? ' is-max' : ''}`}
                            disabled={planning}
                            title={limited ? '恢复不限' : `一键设为最高（${opt.max_formatted}）`}
                            onClick={() => updateTargetMin(t.prefix, limited ? null : highest)}
                          >
                            {limited ? '不限' : '最高'}
                          </button>
                          <button
                            type="button"
                            className="scroll-target-pill-x"
                            disabled={planning}
                            aria-label={`移除目标 ${opt.name}`}
                            onClick={() => toggleTarget(opt)}
                          >
                            <X size={12} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="scroll-pool-toolbar">
                <div className="scroll-pool-tabs" role="tablist" aria-label="词条分类">
                  {(
                    [
                      ['all', '全部'],
                      ['star', '★ 深奥'],
                      ...(hasSpecialSlot ? ([['special', '指引']] as const) : []),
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
                    placeholder="过滤词条名…"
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
                    const active = selectedPrefixes.has(opt.prefix);
                    const conflict = !active ? conflictReasonForOption(opt) : null;
                    return (
                      <button
                        key={opt.prefix}
                        type="button"
                        className={`scroll-pool-item${active ? ' is-selected' : ''}`}
                        disabled={Boolean(conflict)}
                        title={conflict ?? undefined}
                        onClick={() => toggleTarget(opt)}
                      >
                        <span className={opt.is_star ? 'affix-star' : undefined}>
                          {opt.is_star ? '★ ' : ''}
                          {opt.name}
                          {opt.is_special_pool && (
                            <span className="tag" data-tone="brass" style={{ marginLeft: 6 }}>
                              指引
                            </span>
                          )}
                        </span>
                        <span className="scroll-pool-meta">
                          {conflict ? (
                            <span style={{ color: 'var(--error)' }}>{conflict}</span>
                          ) : opt.max_formatted ? (
                            opt.min_formatted === opt.max_formatted
                              ? opt.max_formatted
                              : `${opt.min_formatted}~${opt.max_formatted}`
                          ) : (
                            '固定'
                          )}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>
            </div>

            {/* Always-visible action bar pinned to bottom of left column */}
            <div className="scroll-plan-controls">
              <label className="scroll-steps-field">
                <span>最多轮数</span>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={maxSteps}
                  onChange={(e) =>
                    setMaxSteps(Math.max(1, Math.min(25, Number(e.target.value) || 15)))
                  }
                />
              </label>
              {planning ? (
                <button type="button" className="danger sm" onClick={handleCancel}>
                  <Square size={12} /> 取消搜索
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={targets.length === 0}
                  onClick={runPlan}
                >
                  <Play size={13} /> 计算最优路径
                </button>
              )}
            </div>
          </div>

          {/* Right Column: Next-Round Preview (before solve) or Optimal Routes & Step Table */}
          <div className="scroll-planner-right">
            {planError ? (
              <div role="alert" className="danger-box">
                <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                {planError}
              </div>
            ) : planning ? (
              <div className="scroll-planner-empty scroll-planner-loading" role="status" aria-live="polite">
                <Loader2 size={26} className="scroll-spinner" />
                <div style={{ fontWeight: 600, color: 'var(--text-strong)' }}>
                  正在计算最优洗词条路径…
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--subtle)' }}>
                  目标 {targets.length} 条 · 最多搜索 {maxSteps} 轮（后台线程计算中，不会卡顿界面）
                </div>
                <button
                  type="button"
                  className="danger sm"
                  style={{ marginTop: 6 }}
                  onClick={handleCancel}
                >
                  <Square size={12} /> 取消搜索
                </button>
              </div>
            ) : !result ? (
              <div className="scroll-planner-empty">
                <Sparkles size={22} style={{ color: 'var(--accent)', opacity: 0.75 }} />
                <div>在左侧选择目标词条后点击「计算最优路径」</div>
                <div style={{ fontSize: '0.78rem', color: 'var(--subtle)', maxWidth: 420 }}>
                  系统将按本绘卷确定性种子、词条池与添画进度，计算出最少挑战轮数以及每轮替换哪槽或保留不替换。
                </div>
              </div>
            ) : !result.feasible ? (
              <div className="danger-box">
                <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                <strong>当前目标组合不可行：</strong>
                {result.infeasibility_reason}
              </div>
            ) : result.already_satisfied ? (
              <div className="protect-box">
                <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                当前绘卷已完全满足所选目标词条，无需继续洗练！
              </div>
            ) : result.cancelled ? (
              <div role="status">已取消搜索。</div>
            ) : !activeRoute?.complete ? (
              <div role="alert" className="danger-box">
                在 {maxSteps} 轮内未找到同时满足全部 {targets.length} 条目标词条的路线。请增加轮数或调整目标。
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
                        路线 {idx + 1} · {rt.total_reroll_steps} 轮
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: '0.74rem', color: 'var(--subtle)' }}>
                    扩展 {result.searched_nodes.toLocaleString()} 状态 · 精确最深 {result.exact_depth_reached} 轮
                  </div>
                </div>

                <div className="protect-box" style={{ marginBottom: 4 }}>
                  <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                  共需洗练 <strong>{activeRoute.total_reroll_steps} 轮</strong>
                  {result.requires_unlock_clear ? `（含首次解锁共 ${activeRoute.total_clears_including_unlock} 把）` : ''}
                  ，替换 <strong>{activeRoute.replace_count} 次</strong>
                  {activeRoute.refills_needed > 0
                    ? `，当前次数不足需补 ${activeRoute.refills_needed} 次（使用百夜香）`
                    : '，当前剩余次数足够'}
                  。
                </div>

                <div className="scroll-steps-table-wrap">
                  <table className="scroll-steps-table">
                    <thead>
                      <tr>
                        <th style={{ width: '4.4rem' }}>轮次</th>
                        <th style={{ width: '36%' }}>本轮候选词条</th>
                        <th style={{ width: '28%' }}>建议操作</th>
                        <th>轮后词条</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeRoute.steps.map((st) => (
                        <tr key={st.round}>
                          <td>
                            <strong>第 {st.round} 轮</strong>
                            {st.finishing_triggered && (
                              <div className="tag" data-tone="brass" style={{ marginTop: 4 }}>
                                画龙点睛
                              </div>
                            )}
                            {st.painting_triggered && (
                              <div className="tag" data-tone="brass" style={{ marginTop: 4 }}>
                                添画成功
                              </div>
                            )}
                          </td>
                          <td>
                            <div className="scroll-cand-list">
                              {st.candidates.map((c) => {
                                const chosen =
                                  st.action.type === 'replace' && st.action.slot === c.slot;
                                return (
                                  <div
                                    key={c.slot}
                                    className={`scroll-cand-line${chosen ? ' is-chosen' : ''}`}
                                  >
                                    <span className="scroll-cand-slot">槽{c.slot + 1}</span>
                                    <span className={`scroll-cand-name${c.is_star ? ' affix-star' : ''}`}>
                                      {c.is_star ? '★' : ''}
                                      {c.name}
                                    </span>
                                    {c.formatted_value && (
                                      <strong className="scroll-cand-val">{c.formatted_value}</strong>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          </td>
                          <td>
                            <div className="scroll-action-cell">
                              <span
                                className="tag scroll-action-tag"
                                data-tone={st.action.type === 'replace' ? 'accent' : 'muted'}
                              >
                                {st.action_label}
                              </span>
                              {st.finishing_grace && (
                                <div className="scroll-paint-note">
                                  + 画龙点睛{st.finishing_new_rarity === 5 ? '（升神宝）' : ''}：{st.finishing_grace.name}
                                </div>
                              )}
                              {st.painting_effect && (
                                <div className="scroll-paint-note">
                                  + 添画新增：{st.painting_effect.is_star ? '★' : ''}
                                  {st.painting_effect.name}
                                  {st.painting_effect.formatted_value
                                    ? ` ${st.painting_effect.formatted_value}`
                                    : ''}
                                </div>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="scroll-after-list">
                              {st.resulting_slots.map((sl) => (
                                <span
                                  key={sl.slot}
                                  className={`scroll-after-pill${sl.matched_target ? ' is-hit' : ''}`}
                                >
                                  {sl.is_star ? '★' : ''}
                                  {sl.name}
                                  {sl.formatted_value ? ` ${sl.formatted_value}` : ''}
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
          </div>
        </div>
      )}

      <div className="scroll-planner-foot">
        <span>规则基线：{inspect?.game_build ?? '待核对'} · 预测结果请在游戏中核对</span>
        <span>纯只读路径规划，不修改绘卷词条或种子</span>
      </div>
    </Dialog>
  );
};
