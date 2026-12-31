import { Button, Checkbox, Dialog, Table } from '@chrislincp/air-ui';
import { useState } from 'react';
import { X } from 'lucide-react';
import { weightLabel } from '../data/armorWeights';
import { armorToughnessLabel } from '../storage/growth';
import { NIOH3_ATTRIBUTES } from '../storage/builds';
import { SOLVER_SLOTS, type SolverPriorityMode, type SolverSolution } from '../storage/buildSolver';
import { ItemSummary } from './ItemSummary';
import { WeaponTraitRow } from './WeaponMark';

interface BuildCompareProps {
  solutions: SolverSolution[];
  priority: SolverPriorityMode;
  singleView?: boolean;
  selected: number;
  otherTop?: SolverSolution;
  preferredStars: string[];
  subWeaponAsPendant: boolean;
  rangedAsPendant: boolean;
  onChoose: (priority: SolverPriorityMode, index: number) => void;
  onClose: () => void;
}

const compareSlots = [
  ...SOLVER_SLOTS,
  { key: 'yang_1', label: '阳之座 1' },
  { key: 'yang_2', label: '阳之座 2' },
] as const;

function slotInfo(plan: SolverSolution, key: typeof compareSlots[number]['key']) {
  const core = key === 'yang_1' || key === 'yang_2';
  const item = core ? plan.cores[key] : plan.slots[key];
  const grace = !core && plan.temperPlans[key]?.to;
  const wash = [
    grace && '恩宠 → ' + grace,
    plan.washTargets[key] && '坚忍度 +' + plan.washTargets[key],
    key === 'scroll' && plan.needUltimate && '刚之深奥',
  ].filter(Boolean).join('、');
  return { item, wash };
}

interface Metric {
  label: string;
  value: (plan: SolverSolution) => string | number;
  prefer?: 'higher' | 'lower';
}

const summary: Metric[] = [
  { label: '神宝件数', value: p => p.etherealCount, prefer: 'higher' },
  { label: '有效星号', value: p => p.starCount, prefer: 'higher' },
  { label: '负重 / 敏捷', value: p => p.weightTenths == null ? '重量未知' :
    (p.weightTenths / 10).toFixed(1) + ' / ' + (p.weightLimitTenths / 10).toFixed(1) +
    '（' + p.weightRatio?.toFixed(1) + '% · ' + p.agility + ' 敏）' },
  { label: '坚忍度', value: p => {
    const current = p.toughness + '（' + p.toughnessGrade + '）';
    return p.projectedToughness === p.toughness && p.toughnessGrade === p.projectedGrade
      ? current : current + ' → ' + p.projectedToughness + '（' + p.projectedGrade + '）';
  } },
  { label: '洗坚忍度', value: p => p.toughnessTemperNeededSlots.length, prefer: 'lower' },
  { label: '洗恩宠', value: p => p.temperCount, prefer: 'lower' },
  { label: '需洗刚之深奥', value: p => p.needUltimate ? '是' : '否' },
  { label: '加点', value: p => p.remainingPoints == null ? '沿用当前加点' :
    NIOH3_ATTRIBUTES.map(({name, key}) => name + p.neededAttributes[key]).join(' ') + ' · 剩余 ' + p.remainingPoints + ' 点' },
  { label: '套装减件', value: p => p.hasMinusOne ? '−1' : '无' },
];

export const BuildCompareDialog = ({
  solutions, priority, singleView, selected, otherTop, preferredStars, subWeaponAsPendant, rangedAsPendant, onChoose, onClose,
}: BuildCompareProps) => {
  const [diffOnly, setDiffOnly] = useState(true);
  const [compareTops, setCompareTops] = useState(solutions.length === 1);

  const tops = compareTops && !!otherTop;
  const plans = tops ? [solutions[0], otherTop] : solutions;
  const mode = (i: number) => tops && i === 1 ? (priority === 'stars' ? 'ethereal' : 'stars') : priority;
  const current = (i: number) => mode(i) === priority && selected === (tops ? 0 : i);
  const modeName = (i: number) => mode(i) === 'stars' ? '星号优先' : '神宝优先';
  const sets = new Set(plans.flatMap(p => p.activeSets.map(s => s.name)));
  const metrics: Metric[] = [...summary];
  if (preferredStars.length) {
    metrics.splice(1, 0, { label: '目标星号', value: p => p.preferredStarHits.length + ' 种 / ' + p.preferredStarTotal + ' 次' });
    for (const name of preferredStars) metrics.push({
      label: '★ ' + name, prefer: 'higher', value: p => p.preferredStarHits.find(hit => hit.name === name)?.count ?? 0,
    });
  }
  for (const name of sets) metrics.push({
    label: name, value: p => {
      const set = p.activeSets.find(s => s.name === name);
      return set ? set.effectivePieces + ' 件' + (set.showEthereal ? ' · 神宝追加' : '') : '—';
    },
  });

  return (
    <Dialog
      open
      hideCloseButton
      className={`panel build-compare compare-${plans.length}`}
      ariaLabel="配装对比"
      onClose={onClose}
    >
      <header className="compare-head">
        <h2 id="build-compare-title">方案对比{!singleView && ' · ' + (tops ? '两视角首选' : modeName(0))}</h2>
        {otherTop && solutions.length > 1 && (
          <Button size="sm" onClick={() => setCompareTops(!tops)}>
            {tops ? '返回全部方案' : '对比两视角首选'}
          </Button>
        )}
        <Checkbox size="sm" checked={diffOnly} onChange={setDiffOnly} label="只看差异" />
        <Button size="sm" variant="ghost" aria-label="关闭方案对比" onClick={onClose}><X size={16} /></Button>
      </header>
      <div className="build-compare-scroll" key={String(tops)}>
        <Table compact style={{ minWidth: (8 + plans.length * 13) + 'rem' }}>
          <thead>
            <tr>
              <th scope="col">对比项</th>
              {plans.map((plan, i) => (
                <th key={plan.id} scope="col" data-current={current(i)}>
                  <div>
                    <strong>{tops ? modeName(i) : '方案 ' + (i + 1) + ' · ' + (plan.label ?? '备选')}</strong>
                    <Button
                      size="sm"
                      disabled={current(i)}
                      aria-label={current(i) ? '当前方案' : '选用' + (tops ? modeName(i) : '方案 ' + (i + 1))}
                      onClick={() => onChoose(mode(i), tops ? 0 : i)}
                    >
                      {current(i) ? '当前' : '选用'}
                    </Button>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics.map(({ label, value, prefer }) => {
              const values = plans.map(value);
              const same = new Set(values).size === 1;
              if (same && diffOnly) return null;
              const best = !same && prefer
                ? (prefer === 'higher' ? Math.max : Math.min)(...values.map(Number)) : null;
              return (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  {values.map((v, i) => <td key={plans[i].id} data-best={v === best}>{v}</td>)}
                </tr>
              );
            })}
            {compareSlots.map(({ key, label }) => {
              const cells = plans.map(p => slotInfo(p, key));
              if (diffOnly && cells.every(c => c.item === cells[0].item && c.wash === cells[0].wash)) return null;
              const pendant = (key === 'sub_weapon' && subWeaponAsPendant) || (key === 'ranged' && rangedAsPendant);
              return (
                <tr key={key} className="build-compare-gear">
                  <th scope="row">{label}{pendant && <small>挂件</small>}</th>
                  {cells.map(({ item, wash }, i) => (
                    <td key={plans[i].id}>
                      {item ? <>
                        <strong className={'r-text-' + Math.min(5, item.rarity)}>{item.name}</strong>
                        <small>Lv.{item.level}{item.plus_value > 0 && ' (+' + item.plus_value + ')'}</small>
                        {(item.kind === 'armor' || item.kind === 'accessory') && (
                          <div className="build-compare-stats">
                            {[weightLabel(item), armorToughnessLabel(item)].filter(Boolean).join(' · ')}
                          </div>
                        )}
                        <WeaponTraitRow item={item} />
                        {wash && <div className="bs-metric-warn">需洗 {wash}</div>}
                        <ItemSummary item={item} visible variant="slot"
                          soulSlot={key === 'yang_1' || key === 'yang_2' ? key : undefined} />
                        <details>
                          <summary>全部词条</summary>
                          <ItemSummary item={item} visible variant="picker"
                            soulSlot={key === 'yang_1' || key === 'yang_2' ? key : undefined} />
                        </details>
                      </> : '空槽'}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </Table>
      </div>
      <footer className="compare-foot">
        <span>坚忍度按换装后 → 加工后显示。选用后返回配装预览，草稿保持不变。</span>
        <Button size="sm" onClick={onClose}>返回配装</Button>
      </footer>
    </Dialog>
  );
};
