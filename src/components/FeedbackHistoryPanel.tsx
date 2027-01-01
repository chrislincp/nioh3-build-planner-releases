import { Badge, Button, EmptyState, NoticeBanner, Spinner, type BadgeTone } from '@chrislincp/air-ui';
import { Check, Copy, Inbox, Info, MessageSquareText, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { replyKey } from '../useFeedbackReplies';
import { FEEDBACK_TYPE_LABELS, formatFeedbackTime, type FeedbackHistoryItem, type FeedbackStatus } from '../feedback';

const FEEDBACK_STATUS_META: Record<FeedbackStatus, { label: string; tone: BadgeTone }> = {
  pending: { label: '待处理', tone: 'neutral' },
  investigating: { label: '排查中', tone: 'accent' },
  needs_info: { label: '待补充', tone: 'warning' },
  fixed: { label: '已修复', tone: 'success' },
  closed: { label: '已关闭', tone: 'neutral' },
};

export interface FeedbackHistoryPanelProps {
  items: readonly FeedbackHistoryItem[];
  unread: ReadonlyMap<string, number>;
  onRead: (key: string) => void;
  onShowUnread: () => void;
  page: number;
  loading: boolean;
  hasLoaded: boolean;
  error: string;
  copiedTicketId: string | null;
  onRefresh: () => void;
  onRetry: () => void;
  onCopyTicket: (ticketId: string) => void;
  onGoCompose: () => void;
  onGoFirstPage: () => void;
}

export const FeedbackHistoryPanel = ({
  items,
  unread,
  onRead,
  onShowUnread,
  page,
  loading,
  hasLoaded,
  error,
  copiedTicketId,
  onRefresh,
  onRetry,
  onCopyTicket,
  onGoCompose,
  onGoFirstPage,
}: FeedbackHistoryPanelProps) => {
  const listRef = useRef<HTMLDivElement>(null);
  // Keep the new-reply label in place until the player leaves this tab.
  const [justRead, setJustRead] = useState(new Set<string>());

  useEffect(() => {
    const list = listRef.current;
    if (!list || loading || error) return;
    const timers = new Map<Element, number>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const target = entry.target as HTMLElement;
        window.clearTimeout(timers.get(target));
        timers.delete(target);
        const key = target.dataset.replyKey;
        if (!key || entry.intersectionRatio < 0.75 || document.hidden) continue;
        timers.set(target, window.setTimeout(() => {
          if (document.hidden) return;
          setJustRead(previous => new Set(previous).add(key));
          onRead(key);
          observer.unobserve(target);
          timers.delete(target);
        }, 900));
      }
    }, { root: list.closest('.air-dialog__body'), rootMargin: '0px 0px -24px', threshold: 0.75 });

    const stop = () => {
      observer.disconnect();
      timers.forEach(timer => window.clearTimeout(timer));
      timers.clear();
    };
    const observeVisible = () => {
      stop();
      if (!document.hidden) list.querySelectorAll('[data-reply-key]').forEach(el => observer.observe(el));
    };
    observeVisible();
    document.addEventListener('visibilitychange', observeVisible);
    return () => {
      document.removeEventListener('visibilitychange', observeVisible);
      stop();
    };
  }, [items, loading, error, onRead]);

  const isInitialLoading = loading && !hasLoaded;
  const isEmpty = hasLoaded && !loading && !error && items.length === 0;

  return (
    <div className="feedback-history" data-feedback-history="">
      <div className="feedback-history-toolbar">
        <div className="feedback-history-note">
          <Info size={13} aria-hidden="true" />
          <span>
            这里只显示本机提交的反馈。旧版反馈未关联设备，无法查看。
          </span>
        </div>
        {unread.size > 0 && (
          <Button size="sm" variant="ghost" disabled={loading} onClick={onShowUnread}>查看未读</Button>
        )}
        <Button
          size="sm"
          variant="secondary"
          disabled={loading}
          leftIcon={<RefreshCw size={13} className={loading ? 'feedback-spin' : undefined} />}
          onClick={onRefresh}
        >
          {loading ? '刷新中…' : '刷新'}
        </Button>
      </div>

      {error && (
        <NoticeBanner
          tone="danger"
          title="获取历史反馈失败"
          action={
            <Button size="sm" variant="secondary" disabled={loading} onClick={onRetry}>
              重试
            </Button>
          }
        >
          {error}
        </NoticeBanner>
      )}

      {isInitialLoading && (
        <div className="feedback-history-loading" role="status">
          <Spinner size={20} label="正在加载我的反馈" />
          <span>正在加载我的反馈…</span>
        </div>
      )}

      {isEmpty && page === 1 && (
        <EmptyState
          className="feedback-history-empty"
          icon={<Inbox size={24} />}
          title="暂无本机反馈记录"
          description="在本机提交的新反馈与开发者回复会显示在这里。"
          action={
            <Button size="sm" variant="primary" onClick={onGoCompose}>
              去提交反馈
            </Button>
          }
        />
      )}

      {isEmpty && page > 1 && (
        <EmptyState
          className="feedback-history-empty"
          icon={<Inbox size={24} />}
          title="当前页暂无记录"
          description="记录数量可能已变化，可返回第 1 页查看最新列表。"
          action={
            <Button size="sm" variant="secondary" onClick={onGoFirstPage}>
              返回第 1 页
            </Button>
          }
        />
      )}

      {items.length > 0 && (
        <div
          className={
            loading ? 'feedback-history-list feedback-history-list--loading' : 'feedback-history-list'
          }
          ref={listRef}
          aria-busy={loading || undefined}
        >
          {items.map((item) => {
            const statusMeta = FEEDBACK_STATUS_META[item.status] ?? {
              label: item.status,
              tone: 'neutral' as BadgeTone,
            };
            const typeLabel = FEEDBACK_TYPE_LABELS[item.type] ?? item.type;
            const isCopied = copiedTicketId === item.id;

            return (
              <article key={item.id} className="feedback-history-card">
                <header className="feedback-history-card-head">
                  <div className="feedback-history-card-tags">
                    <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                    <Badge tone="neutral">{typeLabel}</Badge>
                    <span className="feedback-history-id-wrap">
                      <code className="feedback-history-id">{item.id}</code>
                      <button
                        type="button"
                        className="feedback-history-copy-btn"
                        aria-label={`复制反馈编号 ${item.id}`}
                        title={isCopied ? '已复制编号' : '复制反馈编号'}
                        onClick={() => onCopyTicket(item.id)}
                      >
                        {isCopied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                      </button>
                    </span>
                  </div>
                  <time
                    className="feedback-history-time"
                    dateTime={item.createdAt}
                    title={item.createdAt}
                  >
                    {formatFeedbackTime(item.createdAt)}
                  </time>
                </header>

                <p className="feedback-history-desc">{item.description}</p>

                {item.replies.length > 0 ? (
                  <section className="feedback-replies" aria-label={`反馈 ${item.id} 的回复`}>
                    <div className="feedback-replies-head">
                      <MessageSquareText size={13} aria-hidden="true" />
                      <span>
                        {item.replies.length > 1 ? `开发者回复（${item.replies.length} 条）` : '开发者回复'}
                      </span>
                    </div>
                    <div className="feedback-replies-list">
                      {item.replies.map((reply, idx) => {
                        const key = replyKey(item.id, idx);
                        const isUnread = unread.has(key);
                        return (
                          <div key={key} className="feedback-reply-item">
                            <div className="feedback-reply-meta" data-reply-key={isUnread ? key : undefined}>
                              {(isUnread || justRead.has(key)) && (
                                <span className="feedback-new-reply">新回复</span>
                              )}
                              <time dateTime={reply.createdAt} title={reply.createdAt}>
                                {formatFeedbackTime(reply.createdAt)}
                              </time>
                            </div>
                            <p className="feedback-reply-message">{reply.message}</p>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                ) : (
                  <div className="feedback-no-reply">暂未收到回复</div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
