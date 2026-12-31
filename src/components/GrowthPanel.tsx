import { Badge, Input } from '@chrislincp/air-ui';
import { useState } from 'react';
import { STYLE_EQUIP_SLOTS } from '../storage/builds';
import { estimateGrowth, loadStats, type GrowthInput } from '../storage/growth';

type StyleData = Pick<GrowthInput, 'scroll' | 'sets'>;
interface Props extends Pick<GrowthInput, 'draft' | 'itemByUid'> {
  samurai: StyleData;
  ninja: StyleData;
  expanded: boolean;
  missingRefs: number;
}

const weightSlots = STYLE_EQUIP_SLOTS.filter(slot => slot.group === '防具' || slot.group === '饰品');
const labels = [
  '体力', '精力', '精力恢复速度', '造成精力伤害', '阴阳术威力', '效果持续力', '琢技 / 忍术威力',
  '装备重量', '手动总重', '重量上限', '负重比例', '敏捷',
];

function GrowthColumn({ style, stats }: { style: GrowthInput['style']; stats: ReturnType<typeof estimateGrowth> }) {
  const [override, setOverride] = useState('');
  const name = style === 'samurai' ? '武士' : '忍者';
  const valid = /^\d+(?:\.\d)?$/.test(override) && Number(override) <= 999;
  const mass = override === '' ? stats.weight : valid ? Math.round(Number(override) * 10) : null;
  const { ratio, agility } = loadStats(mass, stats.limit, stats.canReachAA);
  return (
    <div className="growth-column" data-grade={agility}>
      <strong>{name}</strong>
      <span>{stats.life}</span>
      <span>{stats.ki}</span>
      <span>{stats.recovery.toFixed(1)}</span>
      <span>{stats.kiDamage.toFixed(1)}</span>
      <span>{stats.onmyo}</span>
      <span>{stats.duration.toFixed(1)}</span>
      <span>{stats.power}</span>
      <span className="growth-mass">{stats.weight == null ? '—' : (stats.weight / 10).toFixed(1)}</span>
      <Input
        size="sm"
        type="number"
        min="0"
        max="999"
        step="0.1"
        aria-label={name + '防具和饰品总重量'}
        invalid={override !== '' && !valid}
        title="可填游戏显示的总重量，留空自动计算。更换防具或饰品后清空。"
        placeholder="自动"
        value={override}
        onChange={e => setOverride(e.target.value)}
      />
      <span>{(stats.limit / 10).toFixed(1)}</span>
      <strong className="growth-load">{ratio == null ? '—' : ratio.toFixed(1) + '%'}</strong>
      <strong className="growth-load">{agility ?? '—'}</strong>
    </div>
  );
}

export function GrowthPanel(props: Props) {
  const { draft, itemByUid, expanded, missingRefs } = props;
  const styles = (['samurai', 'ninja'] as const).map(style => ({
    style,
    key: [draft.id, style, ...weightSlots.map(slot => draft[style][slot.key])].join('/'),
    stats: estimateGrowth({ draft, style, itemByUid, ...props[style] }),
  }));
  const measured = styles.reduce((n, s) => n + s.stats.measured, 0);
  const unverified = styles.reduce((n, s) => n + s.stats.unverified, 0);

  return (
    <details className="growth-panel" open={expanded}>
      <summary>能力成长 <Badge tone="neutral">估算</Badge></summary>
      <div className="growth-table">
        <div className="growth-column">
          <strong>属性</strong>
          {labels.map(label => <span className={label === '装备重量' ? 'growth-mass' : undefined} key={label}>{label}</span>)}
        </div>
        {styles.map(({ key, style, stats }) => <GrowthColumn key={key} style={style} stats={stats} />)}
      </div>
      {missingRefs > 0 && <p>方案有失联物品，相关加成未计入。</p>}
      {measured > 0 && <p>已计入 {measured} 件改造防具的实测重量。</p>}
      {unverified > 0 && <p>{unverified} 件改造防具暂按原重估算，可手动填写总重。</p>}
      <details>
        <summary>估算依据与限制</summary>
        <p>按加点和当前主武器计算，计入已达标装备、已解锁绘卷、阳之座魂核及激活套装的部分常驻加成。恢复速度显示基础值。</p>
        <p>成长曲线按实测点插值。属性超过 99、等级超过 250 时部分数值为外推，体力和精力伤害可能偏差较大。攻防、技能、守护灵及战斗触发效果暂未计入。</p>
        <p>重量包含防具和饰品。手动总重仅用于本次预览，更换防具或饰品后清空。敏捷 AA 暂按刚达 150、发动刚之深奥且负重低于 20% 估算。</p>
      </details>
    </details>
  );
}
