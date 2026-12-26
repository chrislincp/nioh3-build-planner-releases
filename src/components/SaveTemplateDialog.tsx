import { useLayoutEffect, useRef, useState } from 'react';
import type { TemplateScope } from '../types';
import { Dialog } from './Dialog';
import { Select } from './Select';
import { describeFilters, type WarehouseFilters, type WarehouseTemplate } from './warehouseFilters';

interface SaveTemplateDialogProps {
  templates: WarehouseTemplate[];
  scope: TemplateScope;
  filters: WarehouseFilters;
  onSave: (template: WarehouseTemplate) => boolean;
  onClose: () => void;
}

export const SaveTemplateDialog = ({
  templates, scope, filters, onSave, onClose,
}: SaveTemplateDialogProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [targetId, setTargetId] = useState('');
  const [name, setName] = useState('');
  const [saveError, setSaveError] = useState(false);
  const target = templates.find((tpl) => tpl.id === targetId);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  const changeTarget = (id: string) => {
    const existing = templates.find((tpl) => tpl.id === id);
    setTargetId(id);
    setName(existing?.name ?? '');
    setSaveError(false);
  };

  const save = () => {
    if (!name.trim()) return;
    const saved = onSave({
      id: target?.id ?? `custom-${Date.now()}`,
      name: name.trim(),
      scope,
      filters,
    });
    if (!saved) setSaveError(true);
  };

  return (
    <Dialog ref={dialog} className="panel" aria-labelledby="save-template-title" onDismiss={onClose}>
      <h2 id="save-template-title">将当前筛选存为模板</h2>
      <form className="template-form" onSubmit={(event) => {
        event.preventDefault();
        save();
      }}>
        {templates.length > 0 && (
          <Select
            label="保存到"
            value={targetId}
            options={[
              { value: '', label: '另存为新模板' },
              ...templates.map((tpl) => ({ value: tpl.id, label: `覆盖「${tpl.name}」` })),
            ]}
            onChange={changeTarget}
          />
        )}
        <label className="field">
          模板名称
          <input
            placeholder="例如：稻荷星号防具"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="template-summary">
          <strong>
            {scope === 'equipment' ? '装备' : scope === 'soul_cores' ? '魂核' : '绘卷'}
            {scope !== 'scrolls' && (filters.locationTab === 'backpack' ? ' · 背包' : ' · 仓库')}
          </strong>
          <div>{describeFilters(filters)}</div>
        </div>
        {saveError && <div role="alert" className="danger-box">保存失败，请检查本地存储空间。</div>}
        <div className="template-actions">
          <button type="button" onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={!name.trim()}>
            {target ? '确认覆盖' : '保存模板'}
          </button>
        </div>
      </form>
    </Dialog>
  );
};
