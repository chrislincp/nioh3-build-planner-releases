import { AutoComplete, Field, MultiSelect, Select as AirSelect, type AutoCompleteProps, type MultiSelectProps, type SelectOption, type SelectProps } from '@chrislincp/air-ui';
import { useId, useMemo, type ReactNode } from 'react';

export type { SelectOption } from '@chrislincp/air-ui';

export function Select<Value extends string | number>({
  label, className, placeholder = '请选择', ...props
}: SelectProps<Value>) {
  const id = useId();
  return (
    <Field className={className ? 'field ' + className : 'field'} htmlFor={id} label={label || undefined}>
      <AirSelect id={id} {...props} size="sm" label={label || placeholder} placeholder={placeholder} />
    </Field>
  );
}

export function SearchableCombobox({ label, emptyLabel, ...props }: AutoCompleteProps & {
  label?: string;
  emptyLabel?: string;
}) {
  const id = useId();
  return (
    <Field className="combobox-field" label={label} htmlFor={id}>
      <AutoComplete id={id} {...props} size="sm" aria-label={label ?? props.placeholder} emptyText={emptyLabel} />
    </Field>
  );
}

interface MultiSelectComboboxProps extends Pick<MultiSelectProps<string>, 'label' | 'placeholder' | 'max' | 'maxVisible' | 'hintPosition'> {
  logicHint?: ReactNode;
  missingLabel?: string;
  selected: readonly string[];
  onSelectedChange: (next: string[]) => void;
  options: readonly (SelectOption & { title?: string })[];
  emptyLabel?: string;
}

export function MultiSelectCombobox({
  label, logicHint, missingLabel, hintPosition, selected, onSelectedChange, options,
  placeholder = '输入关键词或下拉多选…', emptyLabel = '无匹配项', maxVisible = 80, max,
}: MultiSelectComboboxProps) {
  const lookup = useMemo(() => new Map(options.map(o => [o.value, o])), [options]);
  // 即使换档后选项缺失，折叠在 +N 中的旧模板条件也要能单独取消。
  const menuOptions = useMemo(() => {
    const missing = selected.filter(value => !lookup.has(value));
    if (!missing.length) return options;
    return [...options, ...missing.map(value => ({ value, label: missingLabel ?? value }))];
  }, [options, selected, lookup, missingLabel]);
  const title = (value: string) => {
    const option = lookup.get(value);
    return option?.title ?? option?.label ?? (missingLabel ? `${missingLabel}（${value}）` : value);
  };
  const hidden = selected.slice(2);
  return (
    <div className="air-field combobox-field" onMouseOver={event => {
      // Air UI 的弹层通过 portal 渲染，补上完整词条名或同名基底的型号说明。
      const row = (event.target as Element).closest<HTMLElement>('[role=option][data-value]');
      if (row?.dataset.value) row.title = title(row.dataset.value);
    }}>
      {(label || logicHint) && <div className="combobox-label-row">
        {label && <span className="air-field__label">{label}</span>}
        {logicHint && <span className="combobox-logic-hint">{logicHint}</span>}
      </div>}
      <div title={hidden.length ? hidden.map(title).join('、') : undefined}>
        <MultiSelect
          size="sm"
          label={label || placeholder}
          placeholder={placeholder}
          values={selected}
          options={menuOptions}
          onChange={onSelectedChange}
          emptyText={emptyLabel}
          hintPosition={hintPosition}
          selectedFirst
          maxTagCount={2}
          maxVisible={Math.max(maxVisible, selected.length)}
          max={max}
          renderTag={(value, option) => <span title={title(value)}>{option?.label ?? missingLabel ?? value}</span>}
        />
      </div>
    </div>
  );
}
