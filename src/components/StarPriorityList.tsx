import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowDown, ArrowUp, GripVertical, X } from 'lucide-react';
import './starPriorityList.css';

export function reorderPriorityList(
  list: readonly string[],
  fromIndex: number,
  toIndex: number,
): string[] {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= list.length ||
    toIndex >= list.length
  ) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

interface StarPriorityListProps {
  items: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel?: string;
  rankStyle?: 'hash' | 'dot';
}

interface DragState {
  fromIndex: number;
  overIndex: number;
}

export function StarPriorityList({
  items,
  onChange,
  ariaLabel = '星号词条优先级顺序',
  rankStyle = 'hash',
}: StarPriorityListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);
  const itemsRef = useRef(items);
  const onChangeRef = useRef(onChange);
  itemsRef.current = items;
  onChangeRef.current = onChange;

  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<{ fromIndex: number; overIndex: number; startY: number; active: boolean } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  if (items.length === 0) return null;

  const move = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    onChange(reorderPriorityList(items, index, target));
  };

  const startDrag = (index: number, event: ReactPointerEvent<HTMLDivElement>) => {
    if (items.length <= 1 || event.button !== 0) return;
    if ((event.target as HTMLElement | null)?.closest('button')) return;

    event.preventDefault();
    cleanupRef.current?.();
    const state = { fromIndex: index, overIndex: index, startY: event.clientY, active: false };
    dragRef.current = state;
    document.body.style.userSelect = 'none';
    document.body.style.webkitUserSelect = 'none';

    const computeOverIndex = (clientY: number, fromIndex: number): number => {
      const len = itemsRef.current.length;
      let target = fromIndex;
      for (let i = fromIndex + 1; i < len; i++) {
        const rect = rowRefs.current[i]?.getBoundingClientRect();
        if (rect && clientY >= rect.top + rect.height / 2) target = i;
      }
      if (target === fromIndex) {
        for (let i = fromIndex - 1; i >= 0; i--) {
          const rect = rowRefs.current[i]?.getBoundingClientRect();
          if (rect && clientY <= rect.top + rect.height / 2) target = i;
        }
      }
      return target;
    };

    const onMove = (ev: PointerEvent) => {
      const cur = dragRef.current;
      if (!cur) return;
      if (!cur.active) {
        if (Math.abs(ev.clientY - cur.startY) < 4) return;
        cur.active = true;
      }
      const box = listRef.current;
      if (box) {
        const r = box.getBoundingClientRect();
        if (ev.clientY < r.top + 18) box.scrollTop -= 8;
        else if (ev.clientY > r.bottom - 18) box.scrollTop += 8;
      }
      const over = computeOverIndex(ev.clientY, cur.fromIndex);
      cur.overIndex = over;
      setDrag({ fromIndex: cur.fromIndex, overIndex: over });
    };

    const finish = (commit: boolean) => {
      const cur = dragRef.current;
      dragRef.current = null;
      cleanupRef.current?.();
      cleanupRef.current = null;
      setDrag(null);
      if (commit && cur?.active && cur.fromIndex !== cur.overIndex) {
        onChangeRef.current(reorderPriorityList(itemsRef.current, cur.fromIndex, cur.overIndex));
      }
    };

    const onUp = () => finish(true);
    const onCancel = () => finish(false);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);

    cleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      document.body.style.userSelect = '';
      document.body.style.webkitUserSelect = '';
    };
  };

  const draggable = items.length > 1;

  return (
    <div ref={listRef} className="spl-list" aria-label={ariaLabel}>
      {items.map((name, idx) => {
        const isDragging = drag?.fromIndex === idx;
        const dropSide =
          drag && drag.overIndex === idx && drag.overIndex !== drag.fromIndex
            ? drag.overIndex < drag.fromIndex
              ? 'before'
              : 'after'
            : undefined;
        return (
          <div
            key={name}
            ref={(el) => {
              rowRefs.current[idx] = el;
            }}
            className="spl-item"
            data-draggable={draggable ? 'true' : undefined}
            data-dragging={isDragging ? 'true' : undefined}
            data-drop={dropSide}
            title={draggable ? '拖动调整优先级顺位' : name}
            onPointerDown={(e) => startDrag(idx, e)}
          >
            {draggable && <GripVertical size={12} className="spl-grip" aria-hidden="true" />}
            <span className="spl-rank">{rankStyle === 'hash' ? `#${idx + 1}` : `${idx + 1}.`}</span>
            <span className="spl-name" title={name}>
              {name}
            </span>
            <button
              type="button"
              className="quiet sm"
              aria-label={`上移 ${name}`}
              title="提高优先级"
              disabled={idx === 0}
              onClick={() => move(idx, -1)}
            >
              <ArrowUp size={11} />
            </button>
            <button
              type="button"
              className="quiet sm"
              aria-label={`下移 ${name}`}
              title="降低优先级"
              disabled={idx === items.length - 1}
              onClick={() => move(idx, 1)}
            >
              <ArrowDown size={11} />
            </button>
            <button
              type="button"
              className="quiet danger-quiet sm"
              aria-label={`移除 ${name}`}
              title="移除"
              onClick={() => onChange(items.filter((n) => n !== name))}
            >
              <X size={11} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
