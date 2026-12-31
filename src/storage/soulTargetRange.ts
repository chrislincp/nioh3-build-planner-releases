import type { SoulCorePlanResponse, SoulCorePoolOption, SoulCoreTarget } from '../types';

export interface SoulTargetDraft {
  option: SoulCorePoolOption;
  min: string;
  max: string;
}

export interface SoulRelaxCandidate {
  targetIndex: number;
  effectName: string;
  isStar: boolean;
  fromLabel: string;
  toLabel: string;
  nextDrafts: SoulTargetDraft[];
  nextTargets: SoulCoreTarget[];
}

export const SOUL_LONG_ROUTE_STEPS = 15;

// 同名词条可能来自不同的效果行，保留可洗数值之间的断档。
const numericHint = (values: SoulCorePoolOption['values']) => {
  const parts: string[] = [];
  let start = 0;
  for (const [i, value] of values.entries()) {
    if (values[i + 1]?.raw_value === value.raw_value + 1) continue;
    const first = values[start].label;
    parts.push(i === start ? first : `${first} ～ ${value.label}`);
    start = i + 1;
  }
  return parts.length <= 3 ? parts.join('、') : `共 ${values.length} 档，最高 ${values[values.length - 1].label}`;
};

// 游戏用正的原始值表示效果强度，减耗、减伤等词条的负号只用于显示。
export const resolveSoulTarget = ({ option, min, max }: SoulTargetDraft) => {
  const { group_key, values, max_formatted_value: label } = option;
  const numeric = /^([+-]?)(\d+(?:\.\d+)?)(%?)$/.exec(label);
  const decimal = numeric?.[2].includes('.') ?? false;
  const percent = numeric?.[3] === '%';
  const grades = numeric ? [] : [...new Set(values.map(v => v.label).filter(Boolean))];
  const bound = (text: string, lower: boolean) => {
    if (!text.trim()) return null;
    if (!numeric) {
      // 同一评级可以对应多个原始值，下限取最小值，上限取最大值。
      const matches = values.filter(v => v.label === text);
      return matches[lower ? 0 : matches.length - 1].raw_value;
    }
    const pattern = decimal ? /^(?:\d+(?:\.\d?)?|\.\d)$/ : /^\d+$/;
    if (!pattern.test(text)) return NaN;
    return Math.round(Number(text) * (decimal ? 10 : 1));
  };
  const low = bound(min, true);
  const high = bound(max, false);
  const target: SoulCoreTarget = { group_key, min_raw_value: low, max_raw_value: high };
  let error = '';
  if ([low, high].some(n => n !== null && (!Number.isInteger(n) || n > 0x7fffffff))) {
    error = decimal ? '请输入数字，最多保留一位小数' : '请输入整数';
  } else if (low !== null && high !== null && low > high) {
    error = '下限不能高于上限';
  } else if (!values.some(v => (low === null || v.raw_value >= low) && (high === null || v.raw_value <= high))) {
    error = '该范围内没有可洗出的数值';
  }
  return {
    target, error, grades, decimal, percent,
    hint: numeric ? numericHint(values) : '',
    negative: numeric?.[1] === '-',
    highest: numeric?.[2] ?? label,
  };
};

// 将单个目标的下限放宽到词条池中严格低一档的可洗数值，保留上限与其余约束不变。
export const relaxSoulTargetOneTier = (draft: SoulTargetDraft) => {
  if (!draft.min.trim()) return null;
  const resolved = resolveSoulTarget(draft);
  if (resolved.error || resolved.target.min_raw_value === null) return null;

  const { option } = draft;
  if (resolved.grades.length > 0) {
    const idx = resolved.grades.indexOf(draft.min.trim());
    if (idx <= 0) return null;
    const nextMin = resolved.grades[idx - 1];
    const nextDraft: SoulTargetDraft = { ...draft, min: nextMin };
    const nextResolved = resolveSoulTarget(nextDraft);
    if (nextResolved.error || nextResolved.target.min_raw_value === null) return null;
    if (nextResolved.target.min_raw_value >= resolved.target.min_raw_value) return null;
    return {
      draft: nextDraft,
      target: nextResolved.target,
      fromLabel: draft.min.trim(),
      toLabel: nextMin,
    };
  }

  const currentLow = resolved.target.min_raw_value;
  const lowerEntry = [...option.values]
    .filter(v => v.raw_value < currentLow)
    .sort((a, b) => b.raw_value - a.raw_value)[0];
  if (!lowerEntry) return null;

  const nextMin = resolved.decimal
    ? (lowerEntry.raw_value / 10).toFixed(1)
    : String(lowerEntry.raw_value);
  const nextDraft: SoulTargetDraft = { ...draft, min: nextMin };
  const nextResolved = resolveSoulTarget(nextDraft);
  if (nextResolved.error || nextResolved.target.min_raw_value === null) return null;
  if (nextResolved.target.min_raw_value >= currentLow) return null;

  const currentEntry = option.values.find(v => v.raw_value === currentLow);
  const formatFallback = (text: string) =>
    `${resolved.negative ? '-' : ''}${text.trim()}${resolved.percent ? '%' : ''}`;
  return {
    draft: nextDraft,
    target: nextResolved.target,
    fromLabel: currentEntry?.label || formatFallback(draft.min),
    toLabel: lowerEntry.label || formatFallback(nextMin),
  };
};

// 为当前目标列表生成“逐项单次降一档”的真实试算候选（不修改其余目标与上限）。
export const buildSoulRelaxCandidates = (drafts: readonly SoulTargetDraft[]): SoulRelaxCandidate[] => {
  const baseResolved = drafts.map(resolveSoulTarget);
  if (baseResolved.some(r => r.error)) return [];

  const candidates: SoulRelaxCandidate[] = [];
  for (let i = 0; i < drafts.length; i++) {
    const relaxed = relaxSoulTargetOneTier(drafts[i]);
    if (!relaxed) continue;
    const nextDrafts = drafts.map((d, idx) => (idx === i ? relaxed.draft : d));
    const nextTargets = baseResolved.map((r, idx) => (idx === i ? relaxed.target : r.target));
    candidates.push({
      targetIndex: i,
      effectName: drafts[i].option.name,
      isStar: drafts[i].option.is_star,
      fromLabel: relaxed.fromLabel,
      toLabel: relaxed.toLabel,
      nextDrafts,
      nextTargets,
    });
  }
  return candidates;
};

export const shouldProbeSoulRelaxation = (
  response: SoulCorePlanResponse,
  longStepThreshold = SOUL_LONG_ROUTE_STEPS,
): boolean => {
  if (response.status === 'already_satisfied' || response.status === 'cancelled') return false;
  if (response.status === 'not_found' || response.status === 'impossible') return true;
  const bestComplete = response.routes.find(r => r.complete);
  if (!bestComplete) return true;
  return bestComplete.total_steps > longStepThreshold;
};

export const isBetterSoulRelaxation = (
  primary: SoulCorePlanResponse,
  relaxed: SoulCorePlanResponse,
  bestSoFarSteps: number | null,
): { improved: boolean; steps: number; savedSteps: number | null } => {
  if (relaxed.status !== 'found' && relaxed.status !== 'already_satisfied') {
    return { improved: false, steps: Infinity, savedSteps: null };
  }
  const relaxedSteps =
    relaxed.status === 'already_satisfied'
      ? 0
      : (relaxed.routes.find(r => r.complete)?.total_steps ?? Infinity);
  if (!Number.isFinite(relaxedSteps)) {
    return { improved: false, steps: Infinity, savedSteps: null };
  }
  const primaryComplete = primary.routes.find(r => r.complete);
  if (primaryComplete && relaxedSteps >= primaryComplete.total_steps) {
    return { improved: false, steps: relaxedSteps, savedSteps: null };
  }
  if (bestSoFarSteps !== null && relaxedSteps >= bestSoFarSteps) {
    return { improved: false, steps: relaxedSteps, savedSteps: null };
  }
  return {
    improved: true,
    steps: relaxedSteps,
    savedSteps: primaryComplete ? primaryComplete.total_steps - relaxedSteps : null,
  };
};
