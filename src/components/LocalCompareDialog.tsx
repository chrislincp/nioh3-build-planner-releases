import { Button, Checkbox, Dialog, Table } from '@chrislincp/air-ui';
import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import type { CodexPayload, GuardianSpiritState, InventoryItem } from '../types';
import { withMinimumAttributes, type BuildAssumptions, type BuildDraft, type BuildPlan } from '../storage/builds';
import { comparisonRows, shareBuild } from '../storage/buildComparison';
import { Select } from './Select';

interface Props {
  minimums: BuildDraft['attributes'];
  draft: BuildDraft;
  plans: BuildPlan[];
  items: InventoryItem[];
  codex: CodexPayload | null;
  assumptions: BuildAssumptions;
  spirits?: GuardianSpiritState[];
  onClose: () => void;
}

export const LocalCompareDialog = ({draft, minimums, plans, items, codex, assumptions, spirits, onClose}: Props) => {
  const [other, setOther] = useState(plans.find(p => p.draft.id !== draft.id)?.draft.id);
  const [diff, setDiff] = useState(true);
  const [message, setMessage] = useState('');
  const second = plans.find(p => p.draft.id === other)?.draft;
  const columns = useMemo(() => (second ? [draft,withMinimumAttributes(second,minimums)] : [draft]).map(d =>
    comparisonRows(d, items, codex?.sets ?? [], assumptions, spirits)), [draft, second, minimums, items, codex, assumptions, spirits]);
  const labels = [...new Set(columns.flatMap(c => [...c.keys()]))].filter(key =>
    !second || !diff || columns[0].get(key) !== columns[1].get(key));
  const text = shareBuild(columns[0]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('已复制当前方案');
    } catch {
      setMessage('无法访问剪贴板，请用导出文本');
    }
  };
  const download = () => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([text], {type:'text/plain;charset=utf-8'}));
    link.download = '仁王3-配装方案.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  return <Dialog open hideCloseButton className="panel build-compare compare-2" ariaLabel="本地方案对比与分享" onClose={onClose}>
    <header className="compare-head">
      <h2>本地方案</h2>
      {second && <>
        <Select label="对比方案" value={second.id} onChange={setOther}
          options={plans.filter(p => p.draft.id !== draft.id).map(({draft:d}) => ({value:d.id, label:d.name || '未命名方案'}))} />
        <Checkbox size="sm" checked={diff} onChange={setDiff} label="只看差异" />
      </>}
      <Button size="sm" variant="ghost" aria-label="关闭方案对比" onClick={onClose}><X size={16}/></Button>
    </header>
    <div className="build-compare-scroll">
      <Table compact>
        <thead><tr><th>项目</th><th data-current="true">{draft.name || '当前方案'}</th>{second && <th>{second.name || '未命名方案'}</th>}</tr></thead>
        <tbody>{labels.map(key => <tr key={key}>
          <th>{key}</th>{columns.map((col,i) => <td key={i}>{col.get(key) ?? '—'}</td>)}
        </tr>)}</tbody>
      </Table>
      {!labels.length && <p>两套方案的展示项目相同，可取消「只看差异」查看详情。</p>}
    </div>
    <footer className="compare-foot">
      <small role="status">{message || '仅分享当前方案的配装信息，不含方案名、备注和存档标识。'}</small>
      <Button size="sm" onClick={download}>导出文本</Button>
      <Button size="sm" variant="primary" onClick={copy}>复制当前方案</Button>
    </footer>
  </Dialog>;
};
