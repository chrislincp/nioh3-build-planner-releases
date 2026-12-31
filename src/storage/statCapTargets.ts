import type { StatCapTargetOption, StatCapTargetSpec, StatCapTargetTotal } from '../types';

export interface SelectedTargetChip {
  name: string;
  thresholdInput: string;
}

// 与 GameCatalog::format_effect_value 一致。百分号是单位，<dot> 才表示十分位。
export function statUnitScale(fmt: string) {
  return fmt.includes('<dot>') || fmt === 'percent_pos' || fmt === 'percent_neg' ? 10 : 1;
}

export function buildStatTargets(
  selected: readonly SelectedTargetChip[],
  options: ReadonlyMap<string, StatCapTargetOption>,
) {
  const targets: StatCapTargetSpec[] = [];
  for (const { name, thresholdInput } of selected) {
    const meta = options.get(name);
    if (!meta) return { targets: [], error: `当前版本没有「${name}」，请移除或重新选择。` };
    if (targets.some(t => t.effect_name === name)) {
      return { targets: [], error: `「${name}」重复，请重新选择。` };
    }
    const scale = statUnitScale(meta.fmt);
    const raw = selected.length > 1 ? Number(thresholdInput) * scale : 0;
    if (!Number.isInteger(raw) || raw < 0 || raw > 2147483647) {
      const precision = scale === 10 ? '最多一位小数' : '仅支持整数';
      return { targets: [], error: `请检查「${name}」的保底值，${precision}，不限制时请留空。` };
    }
    targets.push({ effect_name: name, min_threshold_raw: raw || null });
  }
  return { targets, error: '' };
}

export function meetsStatThreshold(total: StatCapTargetTotal) {
  return total.threshold_raw == null || total.effective_total_raw >= total.threshold_raw;
}
