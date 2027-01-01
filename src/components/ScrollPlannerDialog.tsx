import { Badge, Button, Dialog, Input, SearchInput, Table, Tabs } from '@chrislincp/air-ui';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  Loader2,
  Lock,
  Play,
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
import { PlannerFeedback, effectText } from './PlannerFeedback';
import { ULTIMATE_STAMINA_PREFIX } from '../storage/growth';
import { PlannerWarning } from './PlannerWarning';
import { EffectLink } from './EffectInfo';
import { ScrollId } from './ScrollId';
import { ScrollTrialPanel } from './ScrollTrial';
import { Select } from './Select';
import type {
  InventoryItem,
  PlanStepDetail,
  ScrollAction,
  ScrollInspectPayload,
  ScrollPlanResponse,
  ScrollPoolOption,
  ScrollTargetInput,
} from '../types';

interface ScrollPlannerDialogProps {
  item: InventoryItem;
  initialTargetPrefixes?: readonly number[];
  protectBuild?: boolean;
  allowReplaceOtherUltimates?: boolean;
  initialToughness?: number;
  buildTargets?: { prefixes: number[]; value: number }[];
  protectedPrefixes?: number[];
  materialEffects?: Record<string, number>;
  allowReplaceToughness?: boolean;
  onClose: () => void;
}

type PoolTab = 'all' | 'star' | 'special' | 'normal';

// Matches scroll_sim::UNFINISHED_MASTERPIECE_EID. Before 加笔 triggers, this
// slot is never rerollable; keeping it protected carries protection onto the
// resulting Grace when 画龙点睛 reorders the slots.
const UNFINISHED_MASTERPIECE_EID = 1;

function rarityUpgradeLabel(
  newRarity: number | null | undefined,
  currentRarity?: number,
): string {
  if (newRarity == null) return '';
  if (currentRarity != null && newRarity <= currentRarity) return '';
  if (newRarity === 5) return '升神宝';
  if (newRarity === 4) return '升神器';
  return '';
}

function isScrollSlotLocked(slot: ScrollInspectPayload['start_slots'][number], protectedSlots: readonly number[]) {
  return slot.is_fixed || slot.effect_id === UNFINISHED_MASTERPIECE_EID || protectedSlots.includes(slot.slot);
}

export function computeScrollSlotCapacity(
  inspect: ScrollInspectPayload,
  protectedSlots: readonly number[],
  targets: readonly ScrollTargetInput[],
) {
  const locked = inspect.start_slots.filter((sl) => isScrollSlotLocked(sl, protectedSlots));
  const paintExtra = Number(inspect.painting_eligible);
  const mutableSlotCapacity = inspect.start_slots.length - locked.length + paintExtra;
  const needed = targets.filter(t => !locked.some(sl => sl.prefix === t.prefix)).length;
  return { mutableSlotCapacity, paintExtra, overSlotCapacity: needed > mutableSlotCapacity };
}

function paintingStatus(inspect: ScrollInspectPayload) {
  if (inspect.painted) return '已添画';
  return inspect.painting_clears_needed == null ? '不可添画' : `预计第 ${inspect.painting_clears_needed} 轮`;
}

export function scrollRouteEvents(inspect: ScrollInspectPayload, steps: PlanStepDetail[]) {
  const events: string[] = [];
  if (!inspect.unlocked && inspect.unlock_added_slot != null) {
    events.push(`首通增至 ${inspect.start_slots.length} 条`);
  }
  for (const step of steps) {
    if (step.finishing_triggered) events.push(`第 ${step.round} 轮加笔`);
    if (step.painting_triggered) events.push(`第 ${step.round} 轮添画至 ${step.resulting_slots.length} 条`);
  }
  return events.join(' · ');
}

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
      <Input
        size="sm"
        type="number"
        disabled={disabled}
        step={isPct ? 0.1 : 1}
        min={minDisplay}
        max={maxDisplay}
        placeholder={`${minDisplay}~${maxDisplay}`}
        aria-label={`${opt.name} 最低数值`}
        value={text}
        onChange={e => {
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
        onKeyDown={e => {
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

export const ScrollPlannerDialog = ({ item, initialTargetPrefixes, protectBuild, allowReplaceOtherUltimates, initialToughness, buildTargets, protectedPrefixes, materialEffects, allowReplaceToughness, onClose }: ScrollPlannerDialogProps) => {
  const [inspect, setInspect] = useState<ScrollInspectPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [protectedSlots, setProtectedSlots] = useState<number[]>([]);
  const [targets, setTargets] = useState<ScrollTargetInput[]>([]);
  const [query, setQuery] = useState('');
  const [poolTab, setPoolTab] = useState<PoolTab>('all');
  const [mode, setMode] = useState<'plan' | 'trial'>('plan');
  const [actions, setActions] = useState<ScrollAction[]>([]);
  const [maxSteps, setMaxSteps] = useState(15);

  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [result, setResult] = useState<ScrollPlanResponse | null>(null);
  const [activeRouteIdx, setActiveRouteIdx] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    setMode('plan');
    setActions([]);
    setInspect(null);
    setResult(null);
    setPlanError(null);
    inspectScrollPlanner(item)
      .then((payload) => {
        if (!alive) return;
        setInspect(payload);
        const toughness = buildTargets?.find(t => t.prefixes.includes(60609))?.value ?? initialToughness;
        const defaultProtected = payload.start_slots
          .filter((s) => s.is_grace || s.effect_id === UNFINISHED_MASTERPIECE_EID ||
            (protectBuild && (s.is_special_pool || s.name.includes('指引') ||
              s.prefix === ULTIMATE_STAMINA_PREFIX || s.prefix === 46078 || protectedPrefixes?.includes(s.prefix) ||
              (!allowReplaceOtherUltimates && s.name.includes('深奥')) ||
              (materialEffects?.[s.name] != null && s.raw_value >= materialEffects[s.name]) ||
              (s.prefix === 60609 && !allowReplaceToughness && s.raw_value >= (toughness ?? 0)))))
          .map((s) => s.slot);
        setProtectedSlots(defaultProtected);
        const requested = buildTargets ?? (materialEffects && Object.keys(materialEffects).length ? [
          ...Object.entries(materialEffects).map(([name, value]) => ({
            prefixes: payload.eligible_targets.filter(o => o.name === name).map(o => o.prefix), value,
          })),
          ...(initialTargetPrefixes ?? []).map(prefix => ({
            prefixes: [prefix], value: prefix === 60609 ? initialToughness ?? 0 : 0,
          })),
        ] : undefined);
        if (requested) {
          setTargets(requested.flatMap(target => {
            const opt = payload.eligible_targets.find(o => target.prefixes.includes(o.prefix) &&
              !o.is_special_pool && o.max_raw_value >= target.value &&
              !payload.start_slots.some(s => s.prefix === o.prefix && (s.is_fixed || defaultProtected.includes(s.slot))));
            return opt ? [{ prefix: opt.prefix, min_raw_value: target.value, require_star: opt.is_star }] : [];
          }));
        } else if (initialTargetPrefixes && initialTargetPrefixes.length > 0) {
          const prefSet = new Set(initialTargetPrefixes);
          const candidates = payload.eligible_targets.filter(opt=>prefSet.has(opt.prefix));
          const prefill = protectBuild ? candidates.filter(opt=>!payload.start_slots.some(s=>
            s.prefix === opt.prefix && defaultProtected.includes(s.slot))) : candidates.slice(0,1);
          setTargets(prefill.map(opt=>({
            prefix:opt.prefix,
            min_raw_value:opt.prefix === 60609 ? initialToughness ?? null : null,
            require_star:opt.is_star,
          })));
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
      for (const sl of inspect.start_slots) {
        if (!isScrollSlotLocked(sl, protectedSlots)) continue;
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
    setActions([]);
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
    if (!inspect || !inspect.supported || !targets.length) return;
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
    Boolean(opt?.max_formatted && opt.min_formatted !== opt.max_formatted && (opt.values?.length ?? 0) > 1);

  const simpleTargets = targets.filter((t) => !hasRangeChoices(optionByPrefix.get(t.prefix)));
  const rangedTargets = targets.filter((t) => hasRangeChoices(optionByPrefix.get(t.prefix)));

  const slotCapacity = useMemo(
    () => (inspect ? computeScrollSlotCapacity(inspect, protectedSlots, targets) : null),
    [inspect, protectedSlots, targets],
  );
  const mutableSlotCapacity = slotCapacity?.mutableSlotCapacity ?? null;
  const overSlotCapacity = slotCapacity?.overSlotCapacity ?? false;
  const upgrade = rarityUpgradeLabel(inspect?.finishing_new_rarity, item.rarity);
  const routeEvents = inspect && activeRoute && scrollRouteEvents(inspect, activeRoute.steps);

  return (
    <Dialog
      open
      hideCloseButton
      className="panel scroll-planner-dialog"
      ariaLabel="绘卷观星"
      onClose={() => {
        void cancelScrollPlan();
        onClose();
      }}
    >
      <div className="scroll-planner-head">
        <div className="scroll-planner-title-row">
          <Sparkles size={17} style={{ color: 'var(--accent)' }} />
          <h2 id="scroll-planner-title" className={`r-text-${Math.min(5, item.rarity)}`}>
            绘卷观星 · {item.name}
          </h2>
          {item.scroll_seed != null && <ScrollId key={item.scroll_seed} id={item.scroll_seed} />}
          <Badge tone="neutral">Lv.{item.level}</Badge>
          {inspect && (
            <>
              <Badge tone={inspect.unlocked ? 'success' : 'warning'}>
                {inspect.unlocked ? '已解锁' : '未解锁（需先通关 1 把）'}
              </Badge>
              <Badge tone={inspect.remaining_attempts === 0 ? 'warning' : 'neutral'}>
                {mode === 'trial' && '初始'}余 {inspect.remaining_attempts} 次 · 已洗 {inspect.clear_count} 轮
              </Badge>
            </>
          )}
          <PlannerFeedback module="绘卷观星" item={item} details={() => [
            item.scroll_seed != null ? `绘卷 ID　${item.scroll_seed}` : '',
            '下轮候选　' + (inspect?.next_round_preview.map(effectText).join('、') || '无'),
            inspect?.finishing_clears_needed != null
              ? `加笔　第 ${inspect.finishing_clears_needed} 轮 ${inspect.finishing_grace_name ?? ''}`
              : '',
            inspect ? '添画　' + paintingStatus(inspect) : '',
            mode === 'trial' ? '试选　' + actions.map(a => a.type === 'keep' ? '保留' : '槽' + (a.slot + 1)).join('、') : '',
            '目标词条　' + (targets.map(t => {
              const opt = optionByPrefix.get(t.prefix);
              const min = opt?.values?.find(v => v.raw_value === t.min_raw_value)?.label;
              return (t.require_star ? '★' : '') + (opt?.name ?? '未知') + (min ? ' ≥ ' + min : '');
            }).join('、') || '未选择'),
            '保护槽位　' + (protectedSlots.map(i => i + 1).join('、') || '无') + ' · 最多 ' + maxSteps + ' 步',
            planError ? '规划失败' : result?.infeasibility_reason ?? '',
            ...(activeRoute?.steps.map(s => s.round + '. ' + s.action_label + ' · ' + s.candidates.map(effectText).join('、')) ?? []),
          ]} />
        </div>
        <Button
          size="sm"
          variant="ghost"
          aria-label="关闭洗词条规划"
          onClick={() => {
            void cancelScrollPlan();
            onClose();
          }}
        >
          <X size={16} />
        </Button>
      </div>

      <div className="scroll-mode">
        {inspect?.supported && (
          <Tabs
            ariaLabel="观星模式" size="sm" value={mode} onChange={setMode}
            items={[{ value: 'plan', label: '路线规划' }, { value: 'trial', label: '逐轮观星' }]}
          />
        )}
        {inspect?.supported && !inspect.unlocked && (
          <div className="planner-warning" role="note">
            <Info size={14} aria-hidden="true" />
            首通时词条可能变化，建议解锁后重新读取存档再观星。
          </div>
        )}
        <PlannerWarning feature="scroll" />
      </div>
      {loadError ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {loadError}
        </div>
      ) : !inspect ? (
        <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--muted)' }}>
          正在读取绘卷洗练规则与候选状态…
        </div>
      ) : !inspect.supported ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {inspect.unsupported_reason ?? '当前绘卷暂不支持洗练路径规划。'}
        </div>
      ) : mode === 'trial' ? (
        <ScrollTrialPanel
          item={item} unlocked={inspect.unlocked} actions={actions} onChange={setActions}
          protectedSlots={protectedSlots}
        />
      ) : (
        <div className="scroll-planner-body">
          {/* Left Column: Smooth Scrollable Config + Always-Visible Sticky Footer */}
          <div className="scroll-planner-left scroll-planner-left-flow">
            <div className="scroll-planner-left-scroll">
              {actions.length > 0 && <div className="scroll-pool-note">更改槽位保护会重置逐轮观星记录。</div>}
            {/* Compact current slots: 1 line per slot, no scrolling needed */}
            <section className="scroll-planner-card scroll-slots-compact-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span>{inspect.unlocked ? '当前词条' : '预计首通后词条'}（点锁保护槽位）</span>
              </div>
              <div className="scroll-slot-compact-list">
                {inspect.start_slots.map((sl) => {
                  const isProt = protectedSlots.includes(sl.slot);
                  const keepStamina = protectBuild && allowReplaceOtherUltimates && sl.prefix === ULTIMATE_STAMINA_PREFIX;
                  const isUnfinishedSlot = sl.effect_id === UNFINISHED_MASTERPIECE_EID;
                  const finishingGrace = isUnfinishedSlot ? inspect.finishing_grace_name : null;
                  const name = finishingGrace
                    ? `${sl.name}（${finishingGrace}）`
                    : sl.name;
                  const setLinkName = sl.is_grace
                    ? sl.name
                    : finishingGrace ?? undefined;
                  const toggleTitle = isUnfinishedSlot
                    ? isProt
                      ? '加笔前不可替换。点击允许替换加笔后的恩宠'
                      : '加笔前不可替换。点击保护加笔后的恩宠'
                    : isProt
                      ? '已保护（点击允许替换）'
                      : '可替换（点击保护此槽）';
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
                        <EffectLink prefix={sl.prefix} setName={setLinkName} value={sl.formatted_value}>{name}</EffectLink>
                      </span>
                      {sl.formatted_value && (
                        <strong className="scroll-slot-val">{sl.formatted_value}</strong>
                      )}
                      {sl.is_fixed || keepStamina ? (
                        <span className="scroll-slot-badge">{sl.is_fixed ? '固有' : '保留'}</span>
                      ) : (
                        <Button
                          className="item-toggle"
                          size="xs"
                          variant={isProt ? 'subtle' : 'ghost'}
                          iconOnly
                          aria-label={isProt ? '允许替换此槽' : '保护此槽'}
                          title={toggleTitle}
                          aria-pressed={isProt}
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

            {/* Target picker: natural height inside left-scroll, no tiny inner scroll trap */}
            <section className="scroll-planner-card scroll-target-card scroll-target-card-flow">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span
                  style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                  title={`可洗槽位已排除固有词条、已保护槽位与未完成的杰作${slotCapacity?.paintExtra ? '，并计入未触发的添画 +1 槽' : ''}`}
                >
                  <span>
                    目标词条（{targets.length}
                    {mutableSlotCapacity != null ? ` / ${mutableSlotCapacity} 槽` : ''}）
                  </span>
                  {overSlotCapacity && (
                    <Badge
                      tone="warning"
                      title={`选中的未满足目标数超过当前可洗槽位数（已排除固有、已保护及未完成的杰作${slotCapacity?.paintExtra ? '，已计入添画 +1 槽' : ''}），计算会失败`}
                    >
                      超出可洗槽位
                    </Badge>
                  )}
                </span>
                {targets.length > 0 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      setTargets([]);
                      setResult(null);
                    }}
                  >
                    清空
                  </Button>
                )}
              </div>
              {upgrade && (
                <div className="scroll-pool-note">
                  可选目标包含{upgrade}后的词条和数值
                </div>
              )}

              {simpleTargets.length > 0 && (
                <div className="scroll-target-pills">
                  {simpleTargets.map((t) => {
                    const opt = optionByPrefix.get(t.prefix);
                    return (
                      <span key={t.prefix} className="scroll-target-pill">
                        <span className={opt?.is_star ? 'affix-star' : undefined}>
                          {opt?.is_star ? '★' : ''}
                          <EffectLink prefix={t.prefix}>{opt?.name ?? `0x${t.prefix.toString(16)}`}</EffectLink>
                        </span>
                        <Button
                          size="sm"
                          variant="ghost"
                          iconOnly
                          aria-label="移除目标"
                          onClick={() => opt && toggleTarget(opt)}
                        >
                          <X size={11} />
                        </Button>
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
                          <EffectLink prefix={opt.prefix}>{opt.name}</EffectLink>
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
                          <Button
                            aria-pressed={limited && t.min_raw_value === highest}
                            className="item-toggle"
                            size="xs"
                            variant={limited && t.min_raw_value === highest ? 'subtle' : 'ghost'}
                            disabled={planning}
                            title={limited ? '恢复不限' : `一键设为最高（${opt.max_formatted}）`}
                            onClick={() => updateTargetMin(t.prefix, limited ? null : highest)}
                          >
                            {limited ? '不限' : '最高'}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            iconOnly
                            disabled={planning}
                            aria-label={`移除目标 ${opt.name}`}
                            onClick={() => toggleTarget(opt)}
                          >
                            <X size={12} />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="scroll-pool-toolbar">
                <Tabs
                  size="sm"
                  className="scroll-pool-tabs"
                  ariaLabel="词条分类"
                  value={poolTab}
                  onChange={setPoolTab}
                  items={[
                    { value: 'all', label: '全部' },
                    { value: 'star', label: '★ 深奥' },
                    ...(hasSpecialSlot ? [{ value: 'special' as const, label: '指引' }] : []),
                    { value: 'normal', label: '常规' },
                  ]}
                />
                <SearchInput
                  size="sm"
                  type="search"
                  placeholder="过滤词条名…"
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
                            <Badge tone="gold" style={{ marginLeft: 6 }}>
                              指引
                            </Badge>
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
                <Input
                  size="sm"
                  type="number"
                  min={1}
                  max={25}
                  value={maxSteps}
                  onChange={e => setMaxSteps(Math.max(1, Math.min(25, Number(e.target.value) || 15)))}
                />
              </label>
              {planning ? (
                <Button variant="danger" onClick={handleCancel}>
                  <Square size={13} /> 取消搜索
                </Button>
              ) : (
                <Button variant="primary" disabled={!targets.length} onClick={runPlan}>
                  <Play size={13} /> 计算路线
                </Button>
              )}
            </div>
          </div>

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
                  正在计算洗词条路线…
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--subtle)' }}>
                  目标 {targets.length} 条 · 最多推演 {maxSteps} 轮，请稍候…
                </div>
                <Button size="sm" variant="danger" style={{ marginTop: 6 }} onClick={handleCancel}>
                  <Square size={12} /> 取消推演
                </Button>
              </div>
            ) : !result ? (
              <>
                {inspect.next_round_preview.length > 0 && (
                  <section className="scroll-planner-card scroll-preview-card">
                    <div className="scroll-progress-head">
                      <span className="scroll-progress-title">{inspect.unlocked ? '下轮候选预览' : '首通后第 1 轮候选'}</span>
                      <span className="scroll-progress-subtag">
                        {upgrade ? '按升品前的品级计算' : '按当前品级计算'}
                      </span>
                    </div>
                    <div className="scroll-preview-list">
                      {inspect.next_round_preview.map((c) => (
                        <div key={c.slot} className="scroll-cand-line">
                          <span className="scroll-cand-slot">槽{c.slot + 1}</span>
                          <span className={`scroll-cand-name${c.is_star ? ' affix-star' : ''}`}>
                            {c.is_star ? '★' : ''}
                            <EffectLink prefix={c.prefix} value={c.formatted_value}>
                              {c.name}
                            </EffectLink>
                          </span>
                          {c.formatted_value && (
                            <strong className="scroll-cand-val">{c.formatted_value}</strong>
                          )}
                        </div>
                      ))}
                    </div>
                  </section>
                )}
                <div className="scroll-planner-empty">
                  <Sparkles size={22} style={{ color: 'var(--accent)', opacity: 0.75 }} />
                  <div>在左侧选择目标词条后点击「计算路线」</div>
                  <div style={{ fontSize: '0.78rem', color: 'var(--subtle)', maxWidth: 420 }}>
                    路线会列出每轮要替换的槽位，或提示保留不替换。
                  </div>
                </div>
              </>
            ) : !result.feasible ? (
              <div className="danger-box">
                <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                <strong>当前目标组合不可行：</strong>
                {result.infeasibility_reason}
              </div>
            ) : result.already_satisfied ? (
              <div className="protect-box">
                <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                {result.requires_unlock_clear
                  ? `预计首通后即可满足所选目标，无需重洗。${inspect.remaining_attempts === 0 ? '需先补充 1 次挑战机会。' : ''}`
                  : '当前绘卷已满足所选目标，无需继续洗练。'}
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
                      <Button
                        size="sm"
                        variant={idx === activeRouteIdx ? 'primary' : 'secondary'}
                        key={idx}
                        onClick={() => setActiveRouteIdx(idx)}
                      >
                        路线 {idx + 1} · {rt.total_reroll_steps} 轮
                      </Button>
                    ))}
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
                  {routeEvents && <div className="scroll-route-events">{routeEvents}</div>}
                </div>

                <div className="scroll-steps-table-wrap">
                  <Table compact sticky className="scroll-steps-table">
                    <thead>
                      <tr>
                        <th style={{ width: '4.4rem' }}>轮次</th>
                        <th style={{ width: '36%' }}>本轮候选词条</th>
                        <th style={{ width: '22%' }}>建议操作</th>
                        <th>轮后词条</th>
                      </tr>
                    </thead>
                    <tbody>
                      {activeRoute.steps.map((st) => (
                        <tr key={st.round}>
                          <td>
                            <strong>第 {st.round} 轮</strong>
                            {st.finishing_triggered && (
                              <Badge tone="gold" style={{ marginTop: 4 }}>
                                加笔成功
                              </Badge>
                            )}
                            {st.painting_triggered && (
                              <Badge tone="gold" style={{ marginTop: 4 }}>
                                添画成功
                              </Badge>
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
                                      <EffectLink prefix={c.prefix} value={c.formatted_value}>{c.name}</EffectLink>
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
                              <Badge
                                className="scroll-action-tag"
                                tone={st.action.type === 'replace' ? 'accent' : 'neutral'}
                              >
                                {st.action_label}
                              </Badge>
                              {st.finishing_grace && (
                                <div className="scroll-paint-note">
                                  加笔{upgrade && `（${upgrade}）`}转为
                                  <EffectLink setName={st.finishing_grace.name}>{st.finishing_grace.name}</EffectLink>
                                </div>
                              )}
                              {st.painting_effect && (
                                <div className="scroll-paint-note">
                                  添画新增 {st.painting_effect.is_star ? '★' : ''}
                                  <EffectLink prefix={st.painting_effect.prefix} value={st.painting_effect.formatted_value}>
                                    {st.painting_effect.name}
                                  </EffectLink>
                                  {st.painting_effect.formatted_value
                                    ? ` ${st.painting_effect.formatted_value}`
                                    : ''}
                                </div>
                              )}
                            </div>
                          </td>
                          <td>
                            <div className="scroll-after-list is-stacked">
                              {st.resulting_slots.map((sl) => (
                                <span
                                  key={sl.slot}
                                  className={`scroll-after-pill${sl.matched_target ? ' is-hit' : ''}`}
                                >
                                  {sl.is_star ? '★' : ''}
                                  <EffectLink prefix={sl.prefix} value={sl.formatted_value}>{sl.name}</EffectLink>
                                  {sl.formatted_value ? ` ${sl.formatted_value}` : ''}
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
          </div>
        </div>
      )}

      <div className="scroll-planner-foot">
        <span>规则版本：{inspect?.game_build ?? '待核对'}</span>
        <span>仅提供洗练步骤建议，不会修改你的存档或绘卷</span>
      </div>
    </Dialog>
  );
};
