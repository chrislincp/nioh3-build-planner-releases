export function FeedbackBadge({ count }: { count: number }) {
  if (!count) return null;
  const label = `${count} 条未读回复`;
  return (
    <span className="feedback-unread-count" role="status" aria-label={label} title={label}>
      {count > 99 ? '99+' : count}
    </span>
  );
}
