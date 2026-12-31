import { Button, Checkbox, Dialog, SegmentedControl, Table } from '@chrislincp/air-ui';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import type { CharacterStats, CodexPayload, InventoryItem, NativeEdit, NativeEquipmentSet, StatCapBuildResult } from '../types';
import {
  createDraftFromNativeSet, withMinimumAttributes, STYLE_EQUIP_SLOTS, SOUL_CORE_SLOTS,
  type BuildAssumptions, type BuildDraft, type BuildPlan,
} from '../storage/builds';
import { activeTiers, comparisonDetails, gearChanges } from '../storage/buildComparison';
import type { SolverSolution, SolverStyle } from '../storage/buildSolver';
import { resolveMaterials, type MaterialPlan } from '../storage/materials';
import { Select } from './Select';

export interface Recommendation {
  style: SolverStyle;
  draft: BuildDraft;
  plan: MaterialPlan;
  solution?: SolverSolution;
  build?: StatCapBuildResult;
  primaryStat?: string;
}

interface Props {
  recommendation: Recommendation;
  equipped: () => BuildDraft;
  activeId: string;
  plans: BuildPlan[];
  minimums: BuildDraft['attributes'];
  items: InventoryItem[];
  codex: CodexPayload | null;
  character: CharacterStats | null;
  assumptions: BuildAssumptions;
  nativeSets: NativeEquipmentSet[];
  nativeEdits: NativeEdit[];
  deletions: ReadonlySet<number>;
  onClose: () => void;
}

function projection({solution, build, primaryStat}: Recommendation) {
  if (solution) return [
    solution.remainingPoints != null && '自动加点后剩余 ' + solution.remainingPoints + ' 点',
    '坚忍 ' + solution.projectedToughness + ' · ' + solution.projectedGrade + '韧',
    solution.agility && solution.agility + '敏',
    activeTiers(solution.activeSets).join('、'),
  ].filter(Boolean).join('　');
  if (!build) return '';
  return [
    build.target_totals?.length
      ? build.target_totals.map(t => t.effect_name + ' ' + t.effective_total_formatted).join('、')
      : primaryStat + ' ' + build.effective_total_formatted,
    build.toughness != null && '坚忍 ' + build.toughness,
    build.agility && build.agility + '敏',
    ...build.active_sets.map(s => s.set_name + ' ' + s.effective_pieces + '件'),
  ].filter(Boolean).join('　');
}

const sources = ['存档穿戴', '本地方案', '战斗准备'] as const;

export function RecommendationCompareDialog({
  recommendation, equipped, activeId, plans, minimums, items, codex, character, assumptions,
  nativeSets, nativeEdits, deletions, onClose,
}: Props) {
  const scroll = useRef<HTMLDivElement>(null);
  const [source, setSource] = useState<typeof sources[number]>('存档穿戴');
  const [localId, setLocalId] = useState(activeId);
  const [index, setIndex] = useState(nativeSets[0]?.index);
  const [diff, setDiff] = useState(true);
  const {style, draft, plan} = recommendation;
  const prefix = style === 'samurai' ? '武士 · ' : '忍者 · ';
  const scrollKey = style === 'samurai' ? 'samuraiScrollKey' : 'ninjaScrollKey';
  const native = nativeSets.find(s => s.index === index);
  const local = plans.find(p => p.draft.id === localId)?.draft;
  const baseline = useMemo(() => {
    if (source === '本地方案') return local && withMinimumAttributes(local, minimums);
    if (source === '战斗准备') return native && createDraftFromNativeSet(native, items, native.name);
    return equipped();
  }, [source, local, minimums, native, items, equipped]);
  const columns = useMemo(() => [baseline, draft].map(d => d
    ? comparisonDetails(d, items, codex?.sets ?? [], assumptions, character?.guardian_spirits, style)
    : undefined), [baseline, draft, items, codex, assumptions, character, style]);
  const tasks = useMemo(() => resolveMaterials([plan], items).filter(r => r.tasks.length), [plan, items]);
  useLayoutEffect(() => { if (scroll.current) scroll.current.scrollTop = 0; }, [baseline]);

  const nativeLabel = (s: NativeEquipmentSet) => '#' + (s.index + 1) + ' ' + (s.name || '未命名');
  const name = source === '本地方案' ? local?.name || '本地方案'
    : source === '战斗准备' && native ? nativeLabel(native) : source;
  const warnings: string[] = [];
  const before = new Map(columns[0]?.rows);
  const after = new Map(columns[1]?.rows);
  const statsUnknown = source === '存档穿戴' ? !character : source === '战斗准备' && !native?.attributes;
  if (statsUnknown) {
    before.set('加点', '待核对');
    before.set(prefix + '负重 / 坚忍', '加点未知，待核对');
    before.set(prefix + '生效套装', '加点未知，待核对');
    before.delete(prefix + '属性不足');
  }
  if (source === '战斗准备' && native) {
    const edit = nativeEdits.find(e => e.index === native.index);
    if (edit || deletions.has(native.index)) {
      const pending = edit ? {create:'替换', overwrite:'覆盖', rename:'重命名'}[edit.action] : '删除';
      warnings.push('此槽位已暂存' + pending + '，对比使用写入前的存档记录。');
    }
    if (native.missing_count) warnings.push('这套战斗准备有 ' + native.missing_count + ' 件物品待核对。');
  }
  if (source === '存档穿戴') {
    if (baseline?.[scrollKey]) warnings.push('穿戴绘卷由战斗准备推断，相关数值仅供参考。');
    else {
      before.set(prefix + '绘卷', '待核对');
      warnings.push('无法确认穿戴绘卷，左侧估算未计入绘卷效果。');
    }
  }
  const delta = statsUnknown ? null : gearChanges(columns[0]?.summaries.get(style), columns[1]?.summaries.get(style));
  const tierLabel = prefix + '生效套装';
  if (diff && delta) {
    if (delta.lost.length || delta.gained.length) {
      before.set(tierLabel, delta.lost.length ? '失去 ' + delta.lost.join('、') : '—');
      after.set(tierLabel, delta.gained.length ? '新增 ' + delta.gained.join('、') : '—');
    } else {
      before.delete(tierLabel);
      after.delete(tierLabel);
    }
  }
  const changed = new Set<string>();
  if (baseline) {
    for (const {key, label} of STYLE_EQUIP_SLOTS) {
      if (baseline[style][key] !== draft[style][key]) changed.add(prefix + label);
    }
    for (const {key, label} of SOUL_CORE_SLOTS) {
      if (baseline.soulCores[key] !== draft.soulCores[key]) changed.add(label);
    }
    if (baseline[scrollKey] !== draft[scrollKey]) changed.add(prefix + '绘卷');
  }
  const labels = [...new Set([...before.keys(), ...after.keys()])].filter(key =>
    !diff || changed.has(key) || before.get(key) !== after.get(key));
  const forecast = projection(recommendation);
  return <Dialog open hideCloseButton className="panel build-compare compare-2" ariaLabel="对比换装" onClose={onClose}>
    <header className="compare-head">
      <h2>{prefix}对比换装</h2>
      <SegmentedControl
        size="sm"
        ariaLabel="对比来源"
        value={source}
        onChange={setSource}
        options={sources.map(value => ({
          value,
          label: value === '战斗准备' && !nativeSets.length ? <span title="存档中没有战斗准备">{value}</span> : value,
          disabled: value === '战斗准备' && !nativeSets.length,
        }))}
      />
      <Checkbox size="sm" checked={diff} onChange={setDiff} label="只看差异" />
      <Button size="sm" variant="ghost" aria-label="关闭换装对比" onClick={onClose}><X size={16}/></Button>
    </header>
    {source === '本地方案' && <div className="swap-source">
      <Select label="对比方案" value={localId} onChange={setLocalId}
        options={plans.map(({draft:d}) => ({value:d.id, label:(d.name || '未命名方案') + (d.id === activeId ? '（当前）' : '')}))} />
    </div>}
    {source === '战斗准备' && <div className="swap-source">
      <Select label="存档槽位" value={index} onChange={setIndex}
        options={nativeSets.map(s => ({value:s.index, label:nativeLabel(s)}))} />
    </div>}
    {warnings.length > 0 && <div className="swap-source swap-warning" role="status">{warnings.join(' ')}</div>}
    {delta?.stats && <div className="swap-source swap-stats">换装后（未加工）　{delta.stats}</div>}
    <div ref={scroll} className="build-compare-scroll">
      {baseline ? <>
        <Table compact>
          <thead><tr><th>项目</th><th>{name}</th><th data-current="true">更新当前方案后 · 未加工
              {recommendation.solution?.remainingPoints != null && (
                <div>最低加点 · 剩余 {recommendation.solution.remainingPoints} 点未分配</div>
              )}
            </th></tr></thead>
          <tbody>{labels.map(key => <tr key={key}>
            <th>{key.startsWith(prefix) ? key.slice(prefix.length) : key}</th>
            <td>{before.get(key) ?? '—'}</td>
            <td>{after.get(key) ?? '—'}{changed.has(key) && before.get(key) === after.get(key) && '（同名不同件）'}</td>
          </tr>)}</tbody>
        </Table>
        {!labels.length && <p className="swap-source">展示项目相同，可取消「只看差异」查看详情。</p>}
        {(tasks.length > 0 || recommendation.solution?.remainingPoints != null || recommendation.build) &&
          <section className="swap-projection">
            <strong>{recommendation.solution?.remainingPoints != null ? '最低加点下的加工后预估' : '应用加点与加工后预估'}</strong>
            {forecast && <div>{forecast}</div>}
            {tasks.map(({target, tasks}) => <div key={target.key}>{target.name} → {tasks.join('、')}</div>)}
          </section>}
      </> : <p>所选来源已不可用，请重新选择。</p>}
    </div>
    <footer className="compare-foot">
      <small>只读预览。右侧未替换的内容沿用当前方案「{draft.name || '未命名方案'}」。{tasks.length > 0 && '待加工 ' + tasks.length + ' 件，详见表格下方。'}</small>
      <Button size="sm" onClick={onClose}>返回配装</Button>
    </footer>
  </Dialog>;
}
