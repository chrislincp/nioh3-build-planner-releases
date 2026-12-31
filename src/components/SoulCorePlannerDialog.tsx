import { Badge, Button, Dialog, Input, SearchInput, Table, Tabs } from '@chrislincp/air-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Loader2,
  Lock,
  Play,
  RefreshCw,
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
import { PlannerFeedback, effectText } from './PlannerFeedback';
import { PlannerWarning } from './PlannerWarning';
import { EffectLink } from './EffectInfo';
import { Select } from './Select';
import {
  buildSoulRelaxCandidates,
  isBetterSoulRelaxation,
  resolveSoulTarget,
  shouldProbeSoulRelaxation,
  SOUL_LONG_ROUTE_STEPS,
  type SoulRelaxCandidate,
  type SoulTargetDraft,
} from '../storage/soulTargetRange';
import type {
  InventoryItem,
  SoulCoreInspectPayload,
  SoulCorePlanResponse,
  SoulCorePlanStep,
  SoulCorePoolOption,
} from '../types';
import './plannerDialog.css';

interface SoulRelaxSuggestion {
  candidate: SoulRelaxCandidate;
  response: SoulCorePlanResponse;
  steps: number;
  savedSteps: number | null;
}

interface SoulCorePlannerDialogProps {
  item: InventoryItem;
  initialTargetPrefixes?: readonly number[];
  onClose: () => void;
}

type PoolTab = 'all' | 'star' | 'normal';

const DEFAULT_STEPS = 50;
const MAX_STEPS = 500;

interface TargetRangeProps {
  draft: SoulTargetDraft;
  range: ReturnType<typeof resolveSoulTarget>;
  onChange: (draft: SoulTargetDraft) => void;
  onRemove: () => void;
  disabled: boolean;
}

const TargetRange = ({ draft, range, onChange, onRemove, disabled }: TargetRangeProps) => {
  const { option, min, max } = draft;
  const { grades, highest, decimal, negative, percent, error } = range;
  const limited = min !== '' || max !== '';
  const field = (key: 'min' | 'max') => {
    const lower = key === 'min';
    const label = lower ? '下限' : '上限';
    const name = `${option.name} ${label}`;
    const change = (value: string) => onChange({ ...draft, [key]: value });
    if (grades.length) {
      const other = grades.indexOf(lower ? max : min);
      const choices = grades.filter((_, i) => other < 0 || (lower ? i <= other : i >= other));
      return (
        <Select
          label="" placeholder={name} disabled={disabled} value={draft[key]}
          options={[{ value: '', label: `${label}不限` }, ...choices.map(value => ({ value, label: value }))]}
          onChange={change}
        />
      );
    }
    return (
      <Input
        size="sm"
        type="text"
        inputMode={decimal ? 'decimal' : 'numeric'}
        aria-label={name}
        placeholder={label}
        title={`${name}，留空不限`}
        value={draft[key]}
        disabled={disabled}
        invalid={!!error}
        leftSlot={negative && '−'}
        rightSlot={percent && '%'}
        onChange={e => {
          const value = e.target.value.trim().replace(/^[+−-]/, '');
          change(percent ? value.replace(/%$/, '') : value);
        }}
      />
    );
  };

  return (
    <div className="soul-target">
      <div className="soul-target-name">
        <strong>
          <EffectLink prefix={option.group_key}>{option.name}</EffectLink>
        </strong>
        {range.hint && <small>{range.hint}</small>}
      </div>
      {highest && (
        <>
          <div className="soul-target-bounds">
            {field('min')}<span>至</span>{field('max')}
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChange({ option, min: limited ? '' : highest, max: limited ? '' : highest })}
          >
            {limited ? '恢复不限' : '只要最高'}
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="ghost"
        iconOnly
        className="soul-target-remove"
        disabled={disabled}
        aria-label={`移除目标 ${option.name}`}
        onClick={onRemove}
      ><X size={14} /></Button>
      {error && <span className="soul-range-error" role="alert">{error}</span>}
    </div>
  );
};

export const SoulCorePlannerDialog = ({ item, initialTargetPrefixes, onClose }: SoulCorePlannerDialogProps) => {
  const [inspect, setInspect] = useState<SoulCoreInspectPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [protectedSlots, setProtectedSlots] = useState<number[]>([]);
  const [targets, setTargets] = useState<SoulTargetDraft[]>([]);
  const ranges = useMemo(() => targets.map(resolveSoulTarget), [targets]);
  const invalidRange = ranges.some(r => r.error);
  const rightPanel = useRef<HTMLDivElement>(null);
  const [showSlots, setShowSlots] = useState(() => window.innerHeight >= 720);
  const [query, setQuery] = useState('');
  const [poolTab, setPoolTab] = useState<PoolTab>('all');
  const [maxSteps, setMaxSteps] = useState<number | ''>(DEFAULT_STEPS);

  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [result, setResult] = useState<SoulCorePlanResponse | null>(null);
  const [activeRouteIdx, setActiveRouteIdx] = useState(0);
  const [probingRelax, setProbingRelax] = useState(false);
  const [relaxSuggestion, setRelaxSuggestion] = useState<SoulRelaxSuggestion | null>(null);

  const planSeqRef = useRef(0);
  const skipNextResetRef = useRef(false);

  useEffect(() => {
    let alive = true;
    planSeqRef.current++;
    setLoadError(null);
    setInspect(null);
    setTargets([]);
    setResult(null);
    setPlanError(null);
    setRelaxSuggestion(null);
    setProbingRelax(false);
    inspectSoulCorePlanner(item)
      .then((payload) => {
        if (!alive) return;
        setInspect(payload);
        setProtectedSlots([]);
        if (initialTargetPrefixes && initialTargetPrefixes.length > 0) {
          const prefSet = new Set(initialTargetPrefixes);
          const prefill = payload.eligible_targets.find((opt) => prefSet.has(opt.group_key));
          if (prefill) {
            setTargets([{ option: prefill, min: '', max: '' }]);
          }
        }
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
      planSeqRef.current++;
      void cancelSoulCorePlan();
    };
  }, [item]);

  const selectedSet = new Set(targets.map(t => t.option.group_key));

  useEffect(() => {
    if (skipNextResetRef.current) {
      skipNextResetRef.current = false;
      return;
    }
    planSeqRef.current++;
    void cancelSoulCorePlan();
    setPlanning(false);
    setProbingRelax(false);
    setResult(null);
    setPlanError(null);
    setRelaxSuggestion(null);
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

  const toggleTarget = (option: SoulCorePoolOption) => {
    if (rightPanel.current) rightPanel.current.scrollTop = 0;
    setTargets(prev => selectedSet.has(option.group_key)
      ? prev.filter(t => t.option.group_key !== option.group_key)
      : [...prev, { option, min: '', max: '' }]);
  };

  const clearPlan = () => {
    planSeqRef.current++;
    void cancelSoulCorePlan();
    setPlanning(false);
    setProbingRelax(false);
    setResult(null);
    setPlanError(null);
    setRelaxSuggestion(null);
  };

  const handleCancel = () => {
    planSeqRef.current++;
    setPlanning(false);
    setProbingRelax(false);
    void cancelSoulCorePlan();
  };

  const applyRelaxSuggestion = (suggestion: SoulRelaxSuggestion) => {
    planSeqRef.current++;
    skipNextResetRef.current = true;
    setTargets(suggestion.candidate.nextDrafts);
    setResult(suggestion.response);
    setActiveRouteIdx(0);
    setPlanError(null);
    setRelaxSuggestion(null);
    setProbingRelax(false);
  };

  const runPlan = async () => {
    if (!inspect?.supported || !targets.length || invalidRange) return;
    if (rightPanel.current) rightPanel.current.scrollTop = 0;
    const seq = ++planSeqRef.current;
    const stepLimit = maxSteps || DEFAULT_STEPS;
    const targetSnapshot = targets.map(t => ({ ...t }));
    const protectedSnapshot = [...protectedSlots];
    const reqTargets = ranges.map(r => r.target);

    setPlanning(true);
    setProbingRelax(false);
    setRelaxSuggestion(null);
    setResult(null);
    setPlanError(null);
    setActiveRouteIdx(0);
    try {
      const resp = await planSoulCoreRoute(item, {
        targets: reqTargets,
        protected_slots: protectedSnapshot,
        max_steps: stepLimit,
        max_routes: 3,
      });
      if (seq !== planSeqRef.current) return;
      setResult(resp);
      setPlanning(false);

      if (!shouldProbeSoulRelaxation(resp, SOUL_LONG_ROUTE_STEPS)) return;
      const candidates = buildSoulRelaxCandidates(targetSnapshot);
      if (candidates.length === 0) return;

      setProbingRelax(true);
      let best: SoulRelaxSuggestion | null = null;
      for (const candidate of candidates) {
        if (seq !== planSeqRef.current) return;
        try {
          const probed = await planSoulCoreRoute(item, {
            targets: candidate.nextTargets,
            protected_slots: protectedSnapshot,
            max_steps: stepLimit,
            max_routes: 3,
          });
          if (seq !== planSeqRef.current) return;
          const verdict = isBetterSoulRelaxation(resp, probed, best?.steps ?? null);
          if (verdict.improved) {
            best = {
              candidate,
              response: probed,
              steps: verdict.steps,
              savedSteps: verdict.savedSteps,
            };
          }
        } catch {
          // 单项降档试算失败不影响主结果展示
        }
      }
      if (seq !== planSeqRef.current) return;
      setRelaxSuggestion(best);
      setProbingRelax(false);
    } catch (err) {
      if (seq !== planSeqRef.current) return;
      setPlanError(err instanceof Error ? err.message : String(err));
      setPlanning(false);
      setProbingRelax(false);
    }
  };

  const relaxBanner = probingRelax ? (
    <div className="planner-relax-probing" role="status">
      <Loader2 size={14} className="scroll-spinner" />
      正在试算下限放宽一档后的路线…
    </div>
  ) : relaxSuggestion && (
    <div className="planner-relax-banner" role="status">
      <div className="planner-relax-banner-text">
        <strong>{relaxSuggestion.candidate.effectName}下限 {relaxSuggestion.candidate.fromLabel} → {relaxSuggestion.candidate.toLabel}</strong>
        <span>{relaxSuggestion.steps ? `放宽一档后只需 ${relaxSuggestion.steps} 步` : '放宽一档后已满足'}
          {relaxSuggestion.savedSteps != null && `，可省 ${relaxSuggestion.savedSteps} 步`}。其他条件不变。</span>
      </div>
      <Button size="sm" variant="primary" onClick={() => applyRelaxSuggestion(relaxSuggestion)}>一键采用</Button>
    </div>
  );

  const activeRoute = result?.routes[activeRouteIdx] ?? result?.routes[0] ?? null;
  const losesStar = (step: SoulCorePlanStep, index: number) => {
    if (step.action_kind !== 'replace' || step.chosen_is_star) return false;
    const before = activeRoute?.steps[index - 1]?.slots_after ?? inspect?.slots;
    return before?.some(slot => slot.slot === step.target_slot && slot.is_star);
  };
  const editableSlots = useMemo(
    () => (inspect?.slots ?? []).filter((s) => s.editable),
    [inspect],
  );

  return (
    <Dialog
      open
      hideCloseButton
      className="panel scroll-planner-dialog soul-planner-dialog"
      ariaLabel="魂核观星"
      onClose={() => {
        handleCancel();
        onClose();
      }}
    >
      <div className="scroll-planner-head">
        <div className="scroll-planner-title-row">
          <Sparkles size={17} style={{ color: 'var(--accent)' }} />
          <h2 id="soul-core-planner-title" className={`r-text-${Math.min(5, item.rarity)}`}>
            魂核洗词条规划 · {item.name}
          </h2>
          <Badge tone="neutral">Lv.{item.level}</Badge>
          {inspect && (
            <>
              <Badge tone="neutral">
                已洗 {inspect.reroll_count} 次
              </Badge>
              <Badge tone="neutral">
                已解锁 {inspect.unlocked_group_count} 组魂核词条
              </Badge>
            </>
          )}
          <PlannerFeedback module="魂核观星" item={item} details={() => [
            ...(inspect?.slots.filter(s => s.current_offers.length).map(s =>
              '槽' + (s.slot + 1) + ' 候选　' + s.current_offers.map(effectText).join('、')) ?? []),
            '目标词条　' + (targets.map(({ option, min, max }, index) =>
              option.name + (ranges[index].error ? '（范围无效）' :
                (min ? ' ≥ ' + min : '') + (max ? ' ≤ ' + max : ''))).join('、') || '未选择'),
            '保护槽位　' + (protectedSlots.map(i => i + 1).join('、') || '无') + ' · 最多 ' + maxSteps + ' 步',
            planError ? '规划失败' : result?.message ?? '',
            ...(activeRoute?.steps.map(s => s.step + '. ' + (s.action_kind === 'refresh' ? '刷新' :
              '槽' + ((s.target_slot ?? 0) + 1) + ' → ' + (s.chosen_is_star ? '★' : '') + s.chosen_effect_name + (s.chosen_value ?? ''))) ?? []),
          ]} />
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-label="关闭魂核洗词条规划"
          onClick={() => {
            handleCancel();
            onClose();
          }}
        >
          <X size={16} />
        </Button>
      </div>

      <PlannerWarning feature="soul_core" />
      {loadError ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {loadError}
        </div>
      ) : !inspect ? (
        <div className="scroll-planner-empty scroll-planner-loading">
          <Loader2 size={22} className="scroll-spinner" />
          <div>正在读取魂核词条池与当前候选…</div>
        </div>
      ) : !inspect.supported ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {inspect.unsupported_reason ?? '该魂核暂不支持洗练路径规划。'}
        </div>
      ) : (
        <div className="scroll-planner-body soul-planner-body">
          {/* Left Column */}
          <div className="scroll-planner-left soul-planner-left">
            <section className="scroll-planner-card scroll-slots-compact-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <Button
                  size="sm"
                  variant="ghost"
                  className="soul-slots-toggle"
                  aria-expanded={showSlots}
                  onClick={() => setShowSlots(!showSlots)}
                >
                  <ChevronDown size={13} /> 当前词条
                  <span>{protectedSlots.length ? `已保护 ${protectedSlots.length} 槽` : '点锁保护槽位'}</span>
                </Button>
              </div>
              <div className="scroll-slot-compact-list" hidden={!showSlots}>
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
                        <EffectLink prefix={sl.group_key} value={sl.formatted_value}>{sl.name}</EffectLink>
                      </span>
                      {sl.formatted_value && (
                        <strong className="scroll-slot-val">{sl.formatted_value}</strong>
                      )}
                      {!sl.editable ? (
                        <span className="scroll-slot-badge">固有</span>
                      ) : (
                        <Button
                          className="item-toggle"
                          size="xs"
                          variant={isProt ? 'subtle' : 'ghost'}
                          iconOnly
                          aria-label={isProt ? '允许替换此槽' : '保护此槽'}
                          title={isProt ? '已保护（点击允许替换）' : '可替换（点击保护此槽）'}
                          aria-pressed={isProt}
                          disabled={planning}
                          onClick={() => toggleProtectedSlot(sl.slot)}
                        >
                          {isProt ? <Lock size={11} /> : <Unlock size={11} />}
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="scroll-planner-card scroll-target-card">
              <div className="scroll-pool-toolbar">
                <Tabs
                  size="sm"
                  className="scroll-pool-tabs"
                  ariaLabel="魂核词条分类"
                  value={poolTab}
                  onChange={setPoolTab}
                  items={[
                    { value: 'all', label: '全部' },
                    { value: 'star', label: '可出★' },
                    { value: 'normal', label: '常规' },
                  ]}
                />
                <SearchInput
                  size="sm"
                  type="search"
                  placeholder="过滤魂核词条…"
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                />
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
                        onClick={() => toggleTarget(opt)}
                      >
                        <span>{opt.name}</span>
                        <span className="scroll-pool-meta">
                          {opt.is_star && <span className="affix-star">可出★ </span>}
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
                <Input
                  size="sm"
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
                  onBlur={() => {
                    if (maxSteps === '') setMaxSteps(DEFAULT_STEPS);
                  }}
                />
              </label>
              {planning || probingRelax ? (
                <Button variant="danger" onClick={handleCancel}>
                  <Square size={13} /> {probingRelax ? '取消试算' : '取消推演'}
                </Button>
              ) : (
                <Button variant="primary" disabled={targets.length === 0 || invalidRange} onClick={runPlan}>
                  <Play size={13} /> 计算步骤
                </Button>
              )}
            </div>
          </div>

          {/* Right Column */}
          <div className="scroll-planner-right soul-planner-right" ref={rightPanel}>
            {activeRoute ? (
              <Button size="sm" className="soul-edit-targets" onClick={clearPlan}>
                调整目标词条（{targets.length}）
              </Button>
            ) : (
              <section className="scroll-planner-card soul-target-card">
                <div className="section-head">
                  <span>目标词条（已选 {targets.length}）</span>
                  {!!targets.length && (
                    <Button size="sm" variant="ghost" disabled={planning} onClick={() => setTargets([])}>
                      清空
                    </Button>
                  )}
                </div>
                {targets.map((draft, i) => (
                  <TargetRange key={draft.option.group_key} draft={draft} range={ranges[i]} disabled={planning}
                    onRemove={() => toggleTarget(draft.option)}
                    onChange={next => setTargets(prev => prev.map(t => t.option.group_key === draft.option.group_key ? next : t))}
                  />
                ))}
                <span className="soul-target-hint">
                  {targets.length ? '范围包含两端，留空不限。减伤、减耗等词条只填数值大小。' : '选择词条后，可设置评级或数值范围。'}
                  {targets.some(t => t.option.is_star) && ' 按名称和范围匹配，同名普通版也算达标。'}
                </span>
              </section>
            )}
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
                  正在推演魂核洗词条步骤…
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--subtle)' }}>
                  目标 {targets.length} 条 · 最多推演 {maxSteps} 步，请稍候…
                </div>
                <Button size="sm" variant="danger" style={{ marginTop: 6 }} onClick={handleCancel}>
                  <Square size={12} /> 取消推演
                </Button>
              </div>
            ) : !result ? (
              <section className="scroll-planner-card">
                <div className="section-head" style={{ marginBottom: '0.45rem' }}>
                  <span>当前神社候选预览（第 {inspect.reroll_count} 次计数 · 每槽 5 选 1）</span>
                </div>
                <div style={{ display: 'grid', gap: '0.65rem' }}>
                  {editableSlots.map((sl) => (
                    <div key={sl.slot} className="temper-slot-preview">
                      <div style={{ fontSize: '0.78rem', fontWeight: 650, marginBottom: 4, color: 'var(--text-strong)' }}>
                        槽{sl.slot + 1} · 当前：{sl.is_star ? '★' : ''}
                        <EffectLink prefix={sl.group_key} value={sl.formatted_value}>{sl.name}</EffectLink> {sl.formatted_value}
                        {protectedSlots.includes(sl.slot) && '（已保护，仅预览）'}
                      </div>
                      <div className="scroll-cand-list">
                        {sl.current_offers.map((o) => (
                          <div key={o.offer_index} className="scroll-cand-line">
                            <span className="scroll-cand-slot">#{o.offer_index + 1}</span>
                            <span className={`scroll-cand-name${o.is_star ? ' affix-star' : ''}`}>
                              {o.is_star ? '★' : ''}
                              <EffectLink prefix={o.group_key} value={o.formatted_value}>{o.name}</EffectLink>
                            </span>
                            <span className="scroll-cand-val">{o.formatted_value}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : result.status === 'already_satisfied' ? (
              <div className="protect-box">
                <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                {result.message}
              </div>
            ) : result.status === 'impossible' || result.status === 'not_found' || result.status === 'cancelled' ? (
              <>
                <div className="danger-box">
                  <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                  {result.message}
                </div>
                {relaxBanner}
              </>
            ) : (
              <>
                <div className="scroll-result-summary">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                    {result.routes.map((rt, idx) => (
                      <Button
                        size="sm"
                        variant={idx === activeRouteIdx ? 'primary' : 'secondary'}
                        key={idx}
                        onClick={() => setActiveRouteIdx(idx)}
                      >
                        路线 {idx + 1} · {rt.total_steps} 步
                        {rt.complete ? '' : `（${rt.matched_targets}/${rt.total_targets}）`}
                      </Button>
                    ))}
                  </div>
                </div>

                {relaxBanner}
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
                      <Table compact sticky className="scroll-steps-table">
                        <thead>
                          <tr>
                            <th style={{ width: '4.5rem' }}>步次</th>
                            <th style={{ width: '28%' }}>建议操作</th>
                            <th style={{ width: '36%' }}>该槽 5 个候选</th>
                            <th>步后词条</th>
                          </tr>
                        </thead>
                        <tbody>
                          {activeRoute.steps.map((st, index) => (
                            <tr key={st.step}>
                              <td>
                                <strong>第 {st.step} 步</strong>
                                <div style={{ fontSize: '0.7rem', color: 'var(--subtle)' }}>
                                  计数 #{st.reroll_count_before}
                                </div>
                              </td>
                              <td>
                                {st.action_kind === 'refresh' ? (
                                  <Badge tone="neutral" className="soul-step-action">
                                    <RefreshCw size={10} /> 刷新候选（不替换）
                                  </Badge>
                                ) : (
                                  <Badge tone="accent" className="soul-step-action">
                                    替换槽{(st.target_slot ?? 0) + 1} → #{(st.chosen_offer_index ?? 0) + 1}{' '}
                                    {st.chosen_is_star ? '★' : ''}
                                    {st.chosen_effect_name} {st.chosen_value}
                                  </Badge>
                                )}
                                {losesStar(st, index) && <div className="scroll-paint-note">此槽将失去星号</div>}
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
                                            {o.is_star ? '★' : ''}
                                            <EffectLink prefix={o.group_key} value={o.formatted_value}>{o.name}</EffectLink>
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
                                      <EffectLink prefix={s.group_key} value={s.formatted_value}>{s.name}</EffectLink>
                                      {s.formatted_value ? ` ${s.formatted_value}` : ''}
                                    </span>
                                  ))}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </Table>
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <div className="scroll-planner-foot">
        <span>规则版本：{inspect?.game_build ?? '待核对'}</span>
        <span>仅提供洗练步骤建议，不会修改你的存档或魂核</span>
      </div>
    </Dialog>
  );
};
