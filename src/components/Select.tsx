import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import { DropdownPopup } from './DropdownPopup';

export interface SelectOption<Value> {
  value: Value;
  label: string;
  hint?: string;
  keywords?: readonly string[];
}

function normalizeText(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim();
}

function splitWords(query: string): string[] {
  return normalizeText(query).split(/\s+/).filter(Boolean);
}

function matchesOption<V>(option: SelectOption<V>, words: string[]): boolean {
  if (words.length === 0) return true;
  const hay = [option.label, option.hint ?? '', ...(option.keywords ?? [])]
    .map(normalizeText)
    .join(' ');
  return words.every((w) => hay.includes(w));
}

interface SelectProps<Value> {
  label: string;
  value: Value | undefined;
  options: readonly SelectOption<Value>[];
  onChange: (value: Value) => void;
  className?: string;
  disabled?: boolean;
  placeholder?: string;
  searchable?: boolean;
  searchPlaceholder?: string;
}

/**
 * Apple Pro custom Select dropdown component.
 */
export function Select<Value extends string | number>({
  label,
  value,
  options,
  onChange,
  className,
  disabled,
  placeholder = '请选择',
  searchable = false,
  searchPlaceholder = '输入名称或关键词筛选…',
}: SelectProps<Value>) {
  const id = useId();
  const anchor = useRef<HTMLButtonElement>(null);
  const search = useRef({ text: '', time: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState('');

  const selected = options.findIndex((o) => o.value === value);
  const unavailable = disabled || options.length === 0;
  const expanded = open && !unavailable;

  const visibleOptions = useMemo(() => {
    const words = searchable ? splitWords(query) : [];
    if (words.length === 0) return options;
    return options.filter((o) => matchesOption(o, words));
  }, [options, query, searchable]);

  const activeId = expanded && visibleOptions[active] ? `${id}-${active}` : undefined;

  function close() {
    setOpen(false);
    setActive(-1);
    setQuery('');
    search.current = { text: '', time: 0 };
  }

  function show(index = Math.max(0, selected)) {
    setQuery('');
    setActive(index);
    setOpen(true);
  }

  function choose(option: SelectOption<Value> | undefined) {
    close();
    anchor.current?.focus({ preventScroll: true });
    if (option && option.value !== value) onChange(option.value);
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (unavailable || event.nativeEvent.isComposing) return;
    switch (event.key) {
      case 'Escape':
        if (expanded) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
        return;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (expanded) choose(visibleOptions[active]);
        else show();
        return;
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault();
        if (!expanded) {
          show(selected < 0 && event.key === 'ArrowUp' ? options.length - 1 : Math.max(0, selected));
        } else if (visibleOptions.length > 0) {
          const dir = event.key === 'ArrowDown' ? 1 : -1;
          setActive(Math.min(visibleOptions.length - 1, Math.max(0, active + dir)));
        }
        return;
      case 'Home':
      case 'End':
        event.preventDefault();
        if (!expanded) show(event.key === 'Home' ? 0 : options.length - 1);
        else if (visibleOptions.length > 0) {
          setActive(event.key === 'Home' ? 0 : visibleOptions.length - 1);
        }
        return;
    }

    if (event.key.length !== 1 || event.altKey || event.ctrlKey || event.metaKey) return;
    const now = performance.now();
    const key = event.key.normalize('NFKC').toLowerCase();
    const prefix = now - search.current.time < 700 ? search.current.text : '';
    const repeating = prefix !== '' && [...prefix].every((c) => c === key);
    const term = repeating ? key : prefix + key;
    const start = (expanded ? active : selected) + (prefix && !repeating ? 0 : 1);
    search.current = { text: term, time: now };
    for (let offset = 0; offset < options.length; offset++) {
      const idx = (start + offset + options.length) % options.length;
      if (options[idx].label.normalize('NFKC').toLowerCase().startsWith(term)) {
        event.preventDefault();
        show(idx);
        break;
      }
    }
  }

  function handleSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      anchor.current?.focus({ preventScroll: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!visibleOptions.length) return;
      const dir = event.key === 'ArrowDown' ? 1 : -1;
      setActive((cur) =>
        cur < 0
          ? dir > 0
            ? 0
            : visibleOptions.length - 1
          : Math.min(visibleOptions.length - 1, Math.max(0, cur + dir)),
      );
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(visibleOptions[active] ?? visibleOptions[0]);
    }
  }

  return (
    <label className={className ? `field ${className}` : 'field'} htmlFor={`${id}-select`}>
      {label ? <span id={`${id}-label`}>{label}</span> : null}
      <button
        ref={anchor}
        id={`${id}-select`}
        className="dropdown-select"
        type="button"
        role="combobox"
        data-value={String(value ?? '')}
        disabled={unavailable}
        aria-labelledby={label ? `${id}-label` : undefined}
        aria-label={!label ? placeholder : undefined}
        aria-haspopup="listbox"
        aria-controls={expanded ? id : undefined}
        aria-expanded={expanded}
        aria-activedescendant={activeId}
        onClick={(e) => {
          e.currentTarget.focus();
          if (expanded) close();
          else show();
        }}
        onKeyDown={handleKey}
      >
        <span className="dropdown-select-label">{options[selected]?.label ?? placeholder}</span>
      </button>
      <DropdownPopup
        open={expanded}
        anchor={anchor}
        activeId={activeId}
        id={id}
        label={label}
        onDismiss={close}
      >
        {expanded && searchable && (
          <input
            type="search"
            className="dropdown-search"
            aria-label={`筛选${label}`}
            placeholder={searchPlaceholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={handleSearchKey}
          />
        )}
        {expanded &&
          visibleOptions.map((option, index) => (
            <button
              key={String(option.value)}
              id={`${id}-${index}`}
              type="button"
              role="option"
              tabIndex={-1}
              data-value={String(option.value)}
              data-active={index === active}
              aria-selected={option.value === value}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                choose(option);
              }}
              onClick={(e) => {
                if (e.detail === 0) choose(option);
              }}
            >
              <span className="dropdown-option-text">{option.label}</span>
              {option.hint && <span className="dropdown-option-hint">{option.hint}</span>}
            </button>
          ))}
        {expanded && visibleOptions.length === 0 && <span role="status">没有匹配的选项</span>}
      </DropdownPopup>
    </label>
  );
}

interface SearchableComboboxProps {
  label?: string;
  selectionOnly?: boolean;
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption<string>[];
  placeholder?: string;
  emptyLabel?: string;
  maxVisible?: number;
}

/**
 * Editable fuzzy-search input + Apple Pro dropdown library picker (for Grace/Set & Effect catalogs).
 */
export function SearchableCombobox({
  label,
  selectionOnly = false,
  value,
  onChange,
  options,
  placeholder = '输入关键词或下拉选择…',
  emptyLabel = '无匹配词条',
  maxVisible = 80,
}: SearchableComboboxProps) {
  const id = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);

  const [query, setQuery] = useState<string | null>(null);

  function show() {
    if (open) return;
    const selected = options.findIndex((option) => option.value === value);
    setQuery(selected >= 0 ? '' : value);
    setActive(selected);
    setOpen(true);
    inputRef.current?.select();
  }

  function close() {
    setOpen(false);
    setActive(-1);
    setQuery(null);
  }

  const visibleOptions = useMemo(() => {
    const words = splitWords(query ?? '');
    const matched = words.length === 0 ? options : options.filter((o) => matchesOption(o, words));
    return matched.slice(0, maxVisible);
  }, [options, query, maxVisible]);

  const activeId = open && visibleOptions[active] ? `${id}-${active}` : undefined;

  function choose(opt: SelectOption<string>) {
    onChange(opt.value);
    close();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        close();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        show();
        if (!value) setActive(0);
        return;
      }
      if (visibleOptions.length === 0) return;
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      setActive((cur) =>
        cur < 0
          ? dir > 0
            ? 0
            : visibleOptions.length - 1
          : Math.min(visibleOptions.length - 1, Math.max(0, cur + dir)),
      );
    } else if (e.key === 'Enter' && open && visibleOptions[active]) {
      e.preventDefault();
      choose(visibleOptions[active]);
    }
  }

  return (
    <div className="combobox-field">
      {label && <span className="combobox-label">{label}</span>}
      <div ref={wrapRef} className="combobox-wrap" data-expanded={open ? 'true' : undefined}>
        <input
          ref={inputRef}
          type="text"
          className="combobox-input"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-activedescendant={activeId}
          aria-label={label ?? placeholder}
          placeholder={selectionOnly && value ? value : placeholder}
          value={selectionOnly && open ? query ?? '' : value}
          onFocus={show}
          onClick={show}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!selectionOnly) onChange(e.target.value);
            setOpen(true);
            setActive(0);
          }}
          onKeyDown={handleKeyDown}
        />
        {value && (
          <button
            type="button"
            className="combobox-icon-btn"
            aria-label="清空"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onChange('');
              inputRef.current?.focus();
              setQuery('');
              setActive(0);
              setOpen(true);
            }}
          >
            <X size={13} />
          </button>
        )}
        <button
          type="button"
          className="combobox-chevron-btn"
          aria-label={open ? '收起选项' : '展开选项'}
          aria-expanded={open}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) close();
            else {
              inputRef.current?.focus();
              show();
            }
          }}
        />
      </div>
      <DropdownPopup
        open={open}
        anchor={wrapRef}
        activeId={activeId}
        id={id}
        label={label ?? placeholder}
        onDismiss={close}
      >
        {visibleOptions.map((opt, idx) => (
          <button
            key={opt.value}
            id={`${id}-${idx}`}
            type="button"
            role="option"
            tabIndex={-1}
            data-active={idx === active}
            aria-selected={opt.value === value}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              choose(opt);
            }}
            onClick={(e) => {
              if (e.detail === 0) choose(opt);
            }}
          >
            <span className="dropdown-option-text">{opt.label}</span>
            {opt.hint && <span className="dropdown-option-hint">{opt.hint}</span>}
          </button>
        ))}
        {visibleOptions.length === 0 && <span role="status">{emptyLabel}</span>}
      </DropdownPopup>
    </div>
  );
}

interface MultiSelectComboboxProps {
  label?: string;
  logicHint?: ReactNode;
  selected: readonly string[];
  onSelectedChange: (next: string[]) => void;
  options: readonly SelectOption<string>[];
  placeholder?: string;
  emptyLabel?: string;
  maxVisible?: number;
}

/**
 * Multi-select fuzzy-search combobox with removable chips and custom dropdown popup.
 */
export function MultiSelectCombobox({
  label,
  logicHint,
  selected,
  onSelectedChange,
  options,
  placeholder = '输入关键词或下拉多选…',
  emptyLabel = '无匹配项',
  maxVisible = 80,
}: MultiSelectComboboxProps) {
  const id = useId();
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);

  const selectedSet = useMemo(() => new Set(selected), [selected]);
  // 打开时将已选项置顶，连续勾选时保持列表顺序，避免下一个选项移位。
  const [pinned, setPinned] = useState<readonly string[]>([]);
  const visibleOptions = useMemo(() => {
    const words = splitWords(query);
    if (words.length) return options.filter((o) => matchesOption(o, words)).slice(0, maxVisible);
    if (!pinned.length) return options.slice(0, maxVisible);
    const byValue = new Map(options.map((o) => [o.value, o]));
    const first = pinned.map((value) => {
      const option = byValue.get(value) ?? { value, label: value };
      byValue.delete(value);
      return option;
    });
    return [...first, ...byValue.values()].slice(0, Math.max(maxVisible, first.length));
  }, [options, query, maxVisible, pinned]);

  function showOptions() {
    if (!open) {
      setPinned(selected);
      setOpen(true);
      setActive(-1);
    }
  }

  function closeOptions() {
    setOpen(false);
    setActive(-1);
    setQuery('');
  }

  const shown = query ? [] : selected.slice(0, 2);
  const hidden = selected.slice(shown.length);
  const activeId = open && visibleOptions[active] ? `${id}-${active}` : undefined;

  function toggleValue(val: string) {
    if (selectedSet.has(val)) {
      onSelectedChange(selected.filter((v) => v !== val));
    } else {
      onSelectedChange([...selected, val]);
    }
    setQuery('');
    setActive(0);
    inputRef.current?.focus();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        closeOptions();
      }
      return;
    }
    if (e.key === 'Backspace' && !query && selected.length > 0) {
      onSelectedChange(selected.slice(0, -1));
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        showOptions();
        setActive(0);
        return;
      }
      if (visibleOptions.length === 0) return;
      const dir = e.key === 'ArrowDown' ? 1 : -1;
      setActive((cur) =>
        cur < 0
          ? dir > 0
            ? 0
            : visibleOptions.length - 1
          : Math.min(visibleOptions.length - 1, Math.max(0, cur + dir)),
      );
    } else if (e.key === 'Enter' && open && visibleOptions[active]) {
      e.preventDefault();
      toggleValue(visibleOptions[active].value);
    }
  }

  return (
    <div className="combobox-field">
      {(label || logicHint) && (
        <div className="combobox-label-row">
          {label && <span className="combobox-label">{label}</span>}
          {logicHint && <span className="combobox-logic-hint">{logicHint}</span>}
        </div>
      )}

      <div
        ref={wrapRef}
        className="combobox-wrap multi-select"
        data-expanded={open ? 'true' : undefined}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          inputRef.current?.focus();
          showOptions();
        }}
      >
        {selected.length > 0 && (
          <div className="multi-chip-list">
            {shown.map((val) => (
              <span key={val} className="multi-chip" title={val}>
                <span>{val}</span>
                <button
                  type="button"
                  className="multi-chip-remove"
                  aria-label={`移除 ${val}`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onSelectedChange(selected.filter((v) => v !== val))}
                >
                  <X size={11} />
                </button>
              </span>
            ))}
            {hidden.length > 0 && (
              <span className="multi-chip-count" title={hidden.join('、')}>+{hidden.length}</span>
            )}
          </div>
        )}
        <input
          ref={inputRef}
          type="text"
          className="combobox-input"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-activedescendant={activeId}
          placeholder={selected.length ? '' : placeholder}
          value={query}
          aria-label={label ?? placeholder}
          onFocus={showOptions}
          onChange={(e) => {
            showOptions();
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={handleKeyDown}
        />
        {(query || selected.length > 0) && (
          <button
            type="button"
            className="combobox-icon-btn"
            aria-label="清空已选与输入"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery('');
              if (selected.length) onSelectedChange([]);
              inputRef.current?.focus();
            }}
          >
            <X size={13} />
          </button>
        )}
        <button
          type="button"
          className="combobox-chevron-btn"
          aria-label={open ? '收起选项' : '展开选项'}
          aria-expanded={open}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            inputRef.current?.focus();
            if (open) closeOptions();
            else showOptions();
          }}
        />
      </div>

      <DropdownPopup
        open={open}
        anchor={wrapRef}
        activeId={activeId}
        id={id}
        label={label ?? placeholder}
        onDismiss={closeOptions}
      >
        {visibleOptions.map((opt, idx) => {
          const isPicked = selectedSet.has(opt.value);
          return (
            <button
              key={opt.value}
              id={`${id}-${idx}`}
              type="button"
              role="option"
              tabIndex={-1}
              data-active={idx === active}
              aria-selected={isPicked}
              title={opt.label}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();
                toggleValue(opt.value);
              }}
              onClick={(e) => {
                if (e.detail === 0) toggleValue(opt.value);
              }}
            >
              <span className="dropdown-option-text" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {isPicked && <Check size={12} style={{ color: 'var(--accent)', flexShrink: 0 }} />}
                <span>{opt.label}</span>
              </span>
              {opt.hint && <span className="dropdown-option-hint">{opt.hint}</span>}
            </button>
          );
        })}
        {visibleOptions.length === 0 && <span role="status">{emptyLabel}</span>}
      </DropdownPopup>
    </div>
  );
}
