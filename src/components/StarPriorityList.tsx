import { ReorderList } from '@chrislincp/air-ui';

interface StarPriorityListProps {
  items: readonly string[];
  onChange: (next: string[]) => void;
  ariaLabel?: string;
  rankStyle?: 'hash' | 'dot';
}

export function StarPriorityList({
  items, onChange, ariaLabel = '星号词条优先级顺序', rankStyle = 'hash',
}: StarPriorityListProps) {
  if (!items.length) return null;
  return (
    <ReorderList
      size="sm"
      items={items}
      itemKey={name => name}
      label={ariaLabel}
      removable
      onChange={onChange}
      renderItem={(name, index) => (
        <span title={name}>
          {rankStyle === 'hash' ? '#' + (index + 1) : index + 1 + '.'} {name}
        </span>
      )}
    />
  );
}
