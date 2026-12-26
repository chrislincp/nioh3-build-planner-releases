import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Dialog } from './Dialog';

export interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  action: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  commands: CommandItem[];
  onClose: () => void;
}

export function CommandPalette({ open, commands, onClose }: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open) dlg.showModal();
      setQuery('');
      setActiveIdx(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) => c.label.toLowerCase().includes(q) || (c.hint ?? '').toLowerCase().includes(q),
    );
  }, [commands, query]);

  useEffect(() => {
    setActiveIdx(0);
  }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    el?.scrollIntoView({ block: 'nearest' });
  }, [activeIdx, filtered.length]);

  const run = (cmd?: CommandItem) => {
    if (!cmd) return;
    cmd.action();
    onClose();
  };

  return (
    <Dialog
      ref={dialogRef}
      className="command-palette-dialog"
      onDismiss={onClose}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0.75rem 0.9rem', borderBottom: '1px solid var(--line)' }}>
        <Search size={15} style={{ color: 'var(--subtle)', flex: 'none' }} />
        <input
          ref={inputRef}
          style={{ flex: 1, border: 0, background: 'transparent', minHeight: '1.8rem', padding: 0, boxShadow: 'none' }}
          placeholder="搜索页面、快速清理、外观模式或操作…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && filtered.length) {
              e.preventDefault();
              setActiveIdx((i) => (i + 1) % filtered.length);
            } else if (e.key === 'ArrowUp' && filtered.length) {
              e.preventDefault();
              setActiveIdx((i) => (i - 1 + filtered.length) % filtered.length);
            } else if (e.key === 'Enter' && filtered.length) {
              e.preventDefault();
              run(filtered[activeIdx] ?? filtered[0]);
            }
          }}
        />
        <kbd className="command-kbd">Esc</kbd>
      </div>
      <div className="command-list" ref={listRef} role="listbox" aria-label="快捷命令">
        {filtered.length === 0 ? (
          <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--muted)', fontSize: '0.82rem' }}>
            无匹配操作
          </div>
        ) : (
          filtered.map((cmd, idx) => (
            <button
              key={cmd.id}
              type="button"
              role="option"
              aria-selected={idx === activeIdx}
              data-active={idx === activeIdx ? 'true' : undefined}
              className="command-item"
              onMouseEnter={() => setActiveIdx(idx)}
              onClick={() => run(cmd)}
            >
              <span>{cmd.label}</span>
              {cmd.hint && <span style={{ fontSize: '0.74rem', color: 'var(--subtle)' }}>{cmd.hint}</span>}
            </button>
          ))
        )}
      </div>
    </Dialog>
  );
}
