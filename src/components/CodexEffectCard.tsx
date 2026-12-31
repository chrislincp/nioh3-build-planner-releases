import { Button, Dialog, Table } from '@chrislincp/air-ui';
import { useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { grades } from '../data/effectGrades';
import { effectNumbers, numberSources, type EffectNumbers, type EffectTable } from '../data/effectNumbers';
import type { EffectTemplateDef } from '../types';
import { sectionTitles, type EffectOrigin, type SourceSection } from './effectSources';
import { Select } from './Select';

const gradeOptions = grades.map(value => ({ value, label: value })).reverse();

const ValueTable = ({ headers, rows, rank }: Pick<EffectTable, 'headers' | 'rows'> & { rank?: string }) => (
  <Table compact className="effect-values">
    <thead>
      <tr>{headers.map(header => <th scope="col" key={header}>{header}</th>)}</tr>
    </thead>
    <tbody>
      {rows.map(([label, ...values], rowIndex) => (
        <tr key={rowIndex} aria-current={label === rank || undefined}>
          <th scope="row">{label}</th>
          {values.map((value, index) => <td key={headers[index + 1]}>{value}</td>)}
        </tr>
      ))}
    </tbody>
  </Table>
);

const GradeValues = ({ grade, initialRank }: { grade: NonNullable<EffectNumbers['grade']>; initialRank?: string }) => {
  const [rank, setRank] = useState(initialRank ?? 'A');
  const values = grade.rows[grades.indexOf(rank)];
  return (
    <>
      <div className="effect-grade">
        <Select label="词条评级" value={rank} options={gradeOptions} onChange={setRank} />
      </div>
      <ValueTable
        headers={[grade.input, grade.output]}
        rows={grade.columns.map((input, i) => [input, `${values[i]}${grade.unit}`])}
      />
    </>
  );
};

const EffectSummary = ({ numbers }: { numbers: EffectNumbers }) => (
  <div title={`Amrita · ${numberSources[numbers.source]}`}>
    {numbers.summary}
    {numbers.source === 'ultimate' && <small>资料来自 DLC2 之前，当前版本待复核。</small>}
    {numbers.source === 'unknown' && <small>原数值资料仅提供倍率。</small>}
    {numbers.caution && <small>{numbers.caution}</small>}
  </div>
);

interface EffectValuesDialogProps {
  name: string;
  numbers: EffectNumbers;
  value?: string;
  onClose: () => void;
}

export const EffectValuesDialog = ({ name, numbers, value, onClose }: EffectValuesDialogProps) => {
  const rank = grades.find(grade => grade === value?.trim());
  const currentRow = rank && numbers.table?.rows.find(row => row[0] === rank);

  return (
    <Dialog open hideCloseButton className="panel effect-dialog" ariaLabel={name} onClose={onClose}>
      <header className="section-head">
        <h2>{name}</h2>
        <Button size="sm" variant="ghost" aria-label="关闭" onClick={onClose}><X size={16} /></Button>
      </header>
      <div className="effect-dialog-content">
        {currentRow && numbers.table && (
          <div className="effect-current-rank">
            <strong>当前评级 {rank}</strong>
            {numbers.table.headers.slice(1).map((header, i) => (
              <span key={header}>{header} {currentRow[i + 1]}</span>
            ))}
          </div>
        )}
        <EffectSummary numbers={numbers} />
        {numbers.grade && <GradeValues grade={numbers.grade} initialRank={rank} />}
        {numbers.table && <ValueTable {...numbers.table} rank={rank} />}
      </div>
    </Dialog>
  );
};

interface EffectSourcesDialogProps {
  effect: EffectTemplateDef;
  origin: EffectOrigin;
  onClose: () => void;
}

const EffectSourcesDialog = ({ effect, origin, onClose }: EffectSourcesDialogProps) => (
  <Dialog open hideCloseButton className="panel effect-dialog effect-origins" ariaLabel={effect.name + ' · 词条来源'} onClose={onClose}>
    <header className="section-head">
      <h2>{effect.name}</h2>
      <Button size="sm" variant="ghost" aria-label="关闭" onClick={onClose}><X size={16} /></Button>
    </header>
    <div className="effect-dialog-content">
      <div className="effect-source-id">词条来源 · #{effect.prefix}</div>
      {origin.filters.has('unknown') && <p>现有游戏数据尚未确认获取途径。</p>}
      {(Object.keys(sectionTitles) as SourceSection[]).map(section => {
        const rows = origin.rows.filter(row => row.section === section);
        if (!rows.length) return null;
        return (
          <section key={section}>
            <h3>{sectionTitles[section]}</h3>
            {rows.map(row => (
              <div className="effect-origin-row" key={row.label}>
                <span>{row.label}</span>
                <div>{row.names.join('、')}</div>
              </div>
            ))}
            {section === 'pool' && <small>实际出现受品质、进度和词条冲突等限制。星号候选不代表可加工。</small>}
            {section === 'clue' && <small>仅有名称、说明或未命名记录可供对照，实际来源待核对。</small>}
            {section === 'target' && <small>这些技能受此词条影响，不能据此判断获取途径。</small>}
          </section>
        );
      })}
    </div>
  </Dialog>
);

export const CodexEffectCard = ({ effect, origin }: { effect: EffectTemplateDef; origin?: EffectOrigin }) => {
  const numbers = effectNumbers[effect.prefix];
  const [dialog, setDialog] = useState<'values' | 'sources' | null>(null);
  return (
    <article className="panel codex-effect">
      <header>
        <strong>{effect.name}</strong>
        {(numbers?.table || numbers?.grade) && (
          <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => setDialog('values')}>
            {numbers.table?.label ?? '评级换算'}
            <ChevronRight size={13} aria-hidden />
          </Button>
        )}
      </header>
      {effect.desc && <div className="effect-original">{effect.desc}</div>}
      {numbers && <div className="effect-supplement"><EffectSummary numbers={numbers} /></div>}
      {origin && (
        <footer>
          <Button size="sm" variant="ghost" aria-haspopup="dialog" onClick={() => setDialog('sources')}>
            {origin.filters.has('unknown') ? '查看' : '来源'} <span>{origin.summary}</span>
            <ChevronRight size={13} aria-hidden />
          </Button>
        </footer>
      )}
      {dialog === 'sources' && origin && (
        <EffectSourcesDialog effect={effect} origin={origin} onClose={() => setDialog(null)} />
      )}
      {dialog === 'values' && numbers && (
        <EffectValuesDialog name={effect.name} numbers={numbers} onClose={() => setDialog(null)} />
      )}
    </article>
  );
};
