import { useState } from 'react';
import { Button, Input } from '@chrislincp/air-ui';
import { Save, Trash2 } from 'lucide-react';
import { Select } from '../Select';
import {
  CLEANUP_TEMPLATES_KEY, cleanupTargets, describeCleanupRules, initialRules, loadCleanupTemplates, normalizeCleanupRules, upsertCleanupTemplate,
  type CleanupKind, type CleanupRules, type CleanupTemplate,
} from '../../storage/cleanup';
import type { Choice } from './draft';

interface Props {
  kind: CleanupKind;
  rules: CleanupRules;
  selected?: string;
  limitSource: Choice['limitSource'];
  onRemoveLimit: () => void;
  onSelect: (rules: CleanupRules, id?: string) => void;
}

// 读旧模板时补默认值，保存时只替换明确选择的记录，保留其它分类及未知字段。
function storeTemplate(saved: CleanupTemplate, action: 'add' | 'replace' | 'remove') {
  const raw: unknown = JSON.parse(localStorage.getItem(CLEANUP_TEMPLATES_KEY) ?? '[]');
  if (!Array.isArray(raw)) return false;
  const index = raw.findIndex(t => t?.id === saved.id);
  if (action === 'add') {
    if (index >= 0) return false;
    raw.push(saved);
  } else {
    if (index < 0 || raw[index].kind !== saved.kind) return false;
    if (action === 'remove') raw.splice(index, 1);
    else raw[index] = { ...raw[index], ...saved, rules: { ...raw[index].rules, ...saved.rules } };
  }
  localStorage.setItem(CLEANUP_TEMPLATES_KEY, JSON.stringify(raw));
  return true;
}

export const Templates = ({ kind, rules, selected, limitSource, onRemoveLimit, onSelect }: Props) => {
  const [all, setAll] = useState(loadCleanupTemplates);
  const [mode, setMode] = useState<'save' | 'remove'>();
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [error, setError] = useState('');
  const list = all.filter(t => t.kind === kind);
  const active = list.find(t => t.id === selected);
  const save = () => {
    if (!name.trim() && mode === 'save') return;
    try {
      const saved = mode === 'remove' ? active : upsertCleanupTemplate(all, {
        kind, id: target || undefined, rules, name,
      }).saved;
      if (!saved || !storeTemplate(saved, mode === 'remove' ? 'remove' : target ? 'replace' : 'add')) {
        setError('模板已变化，请重开快速清理后再试。');
        return;
      }
      setAll(loadCleanupTemplates());
      onSelect(rules, mode === 'remove' ? undefined : saved.id);
      setMode(undefined);
    } catch { setError('模板保存失败，原输入已保留。请检查本地存储。'); }
  };

  if (mode) return (
    <div className="cn-editor" onKeyDown={event => {
      if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        setMode(undefined);
      }
    }}>
      {mode === 'save' ? <>
        {list.length > 0 && <Select label="保存到" value={target} onChange={id => {
          setTarget(id);
          setName(list.find(t => t.id === id)?.name ?? '');
        }} options={[{value: '', label: '另存新模板'}, ...list.map(t => ({ value: t.id, label: '覆盖「' + t.name + '」' }))]} />}
        <Input size="sm" autoFocus aria-label="模板名称" placeholder="模板名称" value={name}
          onChange={e => setName(e.target.value)} onKeyDown={e => {
            if (!target && e.key === 'Enter' && !e.nativeEvent.isComposing) save();
          }} />
        <small>{describeCleanupRules(rules, true)}</small>
        <small>只保存规则，不包含搜索范围和逐件调整。</small>
      </> : <>
        <strong>删除「{active?.name}」？</strong>
        <small>删除模板后，当前规则保持不变。</small>
      </>}
      {error && <small role="alert">{error}</small>}
      <div className="cn-inline">
        <Button size="sm" autoFocus={mode === 'remove'} onClick={() => setMode(undefined)}>取消</Button>
        <Button size="sm" variant={mode === 'remove' ? 'danger' : 'primary'}
          disabled={mode === 'save' && !name.trim()} onClick={save}>
          {mode === 'remove' ? '确认删除' : target ? '确认覆盖' : '保存模板'}
        </Button>
      </div>
    </div>
  );

  const isDefault = JSON.stringify(normalizeCleanupRules(rules)) === JSON.stringify(normalizeCleanupRules(initialRules(kind)));
  const placeholder = !list.length ? '暂无已保存模板' : isDefault ? '选择模板（可选）' : '自定义规则';
  const origin = limitSource && limitSource !== 'local' ? list.find(t => t.id === limitSource.id) : undefined;
  const picker = <div className="cn-template" title={active?.name} onMouseOver={event => {
    const option = (event.target as Element).closest<HTMLElement>('[role=option]');
    if (option) option.title = option.textContent ?? '';
  }}>
    <Select label={kind + '规则模板'} placeholder={placeholder} value={active?.id}
      disabled={!list.length} searchable={list.length > 8}
      options={list.map(t => ({ value: t.id, label: t.name }))}
      onChange={id => {
        const t = list.find(t => t.id === id);
        if (t) onSelect(t.rules, t.id);
      }} />
    <Button iconOnly size="sm" variant="ghost" aria-label="存为模板" title="存为模板" onClick={() => {
      setMode('save'); setError(''); setTarget(''); setName('');
    }}><Save size={15} /></Button>
    {active && <Button iconOnly size="sm" variant="danger-ghost" title="删除此模板" aria-label="删除此模板"
      onClick={() => { setMode('remove'); setError(''); }}><Trash2 size={15} /></Button>}
  </div>;
  if (!rules.limit) return picker;
  if (typeof limitSource === 'object' && !origin) {
    return <>{picker}<small role="alert">来源模板已不存在。请重新选择模板或恢复默认。</small></>;
  }
  return <>
    {picker}
    <div className="cnr-rules">
      <div className="cnr-warning">
        <small>按星号{kind === '武器' && cleanupTargets(rules).enhancedArtFilterActive && '或武技'}每组最多选 {rules.limit} 件。
          {rules.starMode === 'include' && rules.stars.length > 1 && `共用名额，依次考虑${rules.stars.join('、')}。`}
          {origin ? `沿用模板「${origin.name}」的限制。取消时只改这项限制。`
            : limitSource === 'local' ? '取消后立即保存到本存档的' + kind + '规则。' : '仅调整当前预览。'}</small>
        <Button size="sm" onClick={() => {
          onRemoveLimit();
          if (origin) setAll(loadCleanupTemplates());
        }}>{origin ? '取消限制并更新模板' : '取消件数限制'}</Button>
      </div>
    </div>
  </>;
};
