import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  ImagePreview,
  Input,
  NoticeBanner,
  SegmentedControl,
  Textarea,
} from '@chrislincp/air-ui';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ImagePlus,
  Info,
  ShieldCheck,
  Upload,
  X,
  ZoomIn,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { copyText } from '../clipboard';
import {
  FEEDBACK_HISTORY_PAGE_SIZE,
  feedbackHistoryPageCount,
  FEEDBACK_TYPE_LABELS,
  formatFeedbackTime,
  type FeedbackHistoryItem,
  type FeedbackHistoryPage,
  type FeedbackType,
} from '../feedback';
import { MAX_IMAGES, MAX_IMAGE_MIB, prepareScreenshot } from '../feedbackImages';
import { FeedbackBadge } from './FeedbackBadge';
import { FeedbackHistoryPanel } from './FeedbackHistoryPanel';
import './feedbackDialog.css';

export interface FeedbackForm {
  type: FeedbackType;
  description: string;
  contact: string;
  images: File[];
  includeSave: boolean;
  includeLog: boolean;
  includeContext: boolean;
}

export interface FeedbackSaveInfo {
  slot: string;
  size: number;
  modifiedAt: string;
}

type FeedbackDialogTab = 'compose' | 'history';

export interface FeedbackDialogProps {
  info: Record<string, string>;
  context?: string;
  save?: FeedbackSaveInfo;
  saveChanged?: boolean;
  logs: string;
  onClose: () => void;
  onSubmit: (form: FeedbackForm) => Promise<string>;
  unread: ReadonlyMap<string, number>;
  onRead: (key: string) => void;
  onLoadHistory: (page: number) => Promise<FeedbackHistoryPage>;
}

interface ImageAttachment {
  id: string;
  file: File;
  url: string;
  compressed: boolean;
}

const MAX_DESCRIPTION_LENGTH = 4000;
const MAX_CONTACT_LENGTH = 200;
const IMAGE_ACCEPT_ATTR = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';

const FEEDBACK_TYPES = (Object.keys(FEEDBACK_TYPE_LABELS) as FeedbackType[]).map(value => ({
  value, label: FEEDBACK_TYPE_LABELS[value],
}));

const DESCRIPTION_PLACEHOLDERS: Record<FeedbackForm['type'], string> = {
  bug: '请描述遇到的问题、触发步骤和预期结果，方便我们快速复现…',
  data: '请说明哪条数据或预测结果与游戏内不一致，以及对应的物品或词条…',
  suggestion: '欢迎分享希望改进的交互体验或新增的使用场景…',
  other: '请写下你想反馈的内容…',
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function extractClipboardFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const fromItems: File[] = [];
  if (data.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile();
        if (file) fromItems.push(file);
      }
    }
  }
  if (fromItems.length > 0) return fromItems;
  return data.files ? Array.from(data.files) : [];
}

function hasFileTransfer(data: DataTransfer | null): boolean {
  if (!data) return false;
  return Array.from(data.types).includes('Files');
}

export const FeedbackDialog = ({
  info,
  context,
  save,
  saveChanged,
  logs,
  onClose,
  onSubmit,
  onLoadHistory,
  unread,
  onRead,
}: FeedbackDialogProps) => {
  const descriptionId = useId();
  const contactId = useId();
  const hasContext = Boolean(context && context.trim().length > 0);
  const logPageSize = 64000;
  const logPages = Math.ceil(logs.length / logPageSize);
  const hasLogs = logs.length > 0;

  const [activeTab, setActiveTab] = useState<FeedbackDialogTab>('compose');

  const [type, setType] = useState<FeedbackForm['type']>(() => (hasContext ? 'data' : 'bug'));
  const [description, setDescription] = useState('');
  const [contact, setContact] = useState('');
  const [attachments, setAttachments] = useState<ImageAttachment[]>([]);
  const [includeSave, setIncludeSave] = useState(false);
  useEffect(() => {
    if (!save) setIncludeSave(false);
  }, [save]);
  const [includeLog, setIncludeLog] = useState(false);
  const [includeContext, setIncludeContext] = useState(false);

  const [infoExpanded, setInfoExpanded] = useState(false);
  const [logPage, setLogPage] = useState(0);
  const [logExpanded, setLogExpanded] = useState(false);
  const [contextExpanded, setContextExpanded] = useState(false);

  const [descriptionError, setDescriptionError] = useState('');
  const [imageNotice, setImageNotice] = useState('');
  const [processingImages, setProcessingImages] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submittedId, setSubmittedId] = useState<string | null>(null);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');

  const [historyItems, setHistoryItems] = useState<FeedbackHistoryItem[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyRetryPage, setHistoryRetryPage] = useState(1);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyHasLoaded, setHistoryHasLoaded] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [copiedHistoryId, setCopiedHistoryId] = useState<string | null>(null);

  const bodyAnchorRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachmentsRef = useRef<ImageAttachment[]>(attachments);
  const pendingImages = useRef<File[]>([]);
  const submittingRef = useRef(false);
  const mountedRef = useRef(true);
  const nextIdRef = useRef(1);
  const dragDepthRef = useRef(0);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const historyCopyTimerRef = useRef<number | undefined>(undefined);
  const historySeqRef = useRef(0);
  const unreadTarget = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pendingImages.current.length = 0;
      window.clearTimeout(copyTimerRef.current);
      window.clearTimeout(historyCopyTimerRef.current);
      for (const item of attachmentsRef.current) {
        URL.revokeObjectURL(item.url);
      }
    };
  }, []);

  const infoEntries = useMemo(() => Object.entries(info), [info]);

  const logSummary = useMemo(() => {
    if (!hasLogs) return '暂无日志';
    const lines = logs.trimEnd().split(/\r?\n/).length;
    const bytes = new TextEncoder().encode(logs).length;
    return `${lines} 行 · ${formatBytes(bytes)}`;
  }, [hasLogs, logs]);

  const contextIsLong = useMemo(() => {
    if (!context) return false;
    return context.length > 260 || context.split(/\r?\n/).length > 5;
  }, [context]);

  const totalImageBytes = useMemo(
    () => attachments.reduce((sum, item) => sum + item.file.size, 0),
    [attachments],
  );

  const previewUrls = useMemo(() => attachments.map((item) => item.url), [attachments]);

  const addFiles = useCallback(async (incoming: readonly File[]) => {
    if (submittingRef.current || incoming.length === 0) return;

    // Process one full-resolution screenshot at a time, including overlapping paste/drop events.
    const queue = pendingImages.current;
    const busy = queue.length > 0;
    for (const file of incoming) queue.push(file);
    if (busy) return;

    setProcessingImages(true);
    setImageNotice('');
    const reasons = new Set<string>();
    while (queue.length) {
      const slots = MAX_IMAGES - attachmentsRef.current.length;
      if (!slots) {
        reasons.add(`最多上传 ${MAX_IMAGES} 张截图`);
        queue.length = 0;
        break;
      }
      const source = queue[0];
      try {
        const file = await prepareScreenshot(source);
        if (!mountedRef.current) return;
        const item = {
          id: `img-${nextIdRef.current++}`,
          file,
          url: URL.createObjectURL(file),
          compressed: file !== source,
        };
        attachmentsRef.current = [...attachmentsRef.current, item];
        setAttachments(attachmentsRef.current);
      } catch (error) {
        reasons.add(error instanceof Error ? error.message : '图片处理失败，请重试');
      }
      queue.shift();
    }
    if (!mountedRef.current) return;
    setProcessingImages(false);
    if (reasons.size) setImageNotice(`部分文件未添加：${[...reasons].join('；')}`);
  }, []);

  useEffect(() => {
    if (!unreadTarget.current || historyLoading || activeTab !== 'history') return;
    const target = unreadTarget.current;
    unreadTarget.current = null;
    if (!historyError) {
      bodyAnchorRef.current?.querySelector(`[data-reply-key="${CSS.escape(target)}"]`)
        ?.scrollIntoView({ block: 'center' });
    }
  }, [activeTab, historyItems, historyLoading, historyError]);

  const loadHistory = async (page: number, scrollTop = false, target?: string) => {
    unreadTarget.current = target ?? null;
    const seq = ++historySeqRef.current;
    setHistoryLoading(true);
    setHistoryError('');
    setHistoryRetryPage(page);
    try {
      const result = await onLoadHistory(page);
      if (!mountedRef.current || seq !== historySeqRef.current) return;
      setHistoryHasLoaded(true);
      setHistoryPage(page);
      setHistoryTotal(result.total);
      setHistoryItems(result.items);
      if (scrollTop) {
        bodyAnchorRef.current?.closest('.air-dialog__body')?.scrollTo({ top: 0 });
      }
    } catch (error) {
      if (!mountedRef.current || seq !== historySeqRef.current) return;
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : typeof error === 'string' && error.trim()
            ? error.trim()
            : '无法获取历史反馈，请稍后重试。';
      setHistoryError(message);
    } finally {
      if (mountedRef.current && seq === historySeqRef.current) {
        setHistoryLoading(false);
      }
    }
  };

  useEffect(() => {
    const input = fileInputRef.current;
    if (!input) return;
    // 取消系统选图时，阻止文件输入框的 cancel 冒泡到外层 dialog。
    const stopPickerCancel = (event: Event) => event.stopPropagation();
    input.addEventListener('cancel', stopPickerCancel);
    return () => input.removeEventListener('cancel', stopPickerCancel);
  }, [activeTab, submittedId]);

  // Whole-dialog Ctrl+V / Cmd+V image paste
  useEffect(() => {
    if (activeTab !== 'compose' || submittedId !== null || previewIndex !== null) return;
    const handlePaste = (event: ClipboardEvent) => {
      if (submittingRef.current) return;
      const files = extractClipboardFiles(event.clipboardData);
      if (files.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void addFiles(files);
    };
    window.addEventListener('paste', handlePaste, true);
    return () => window.removeEventListener('paste', handlePaste, true);
  }, [activeTab, submittedId, previewIndex, addFiles]);

  // Whole-dialog drag and drop (attaches to the underlying <dialog> element)
  useEffect(() => {
    if (activeTab !== 'compose' || submittedId !== null) return;
    const dialogEl = bodyAnchorRef.current?.closest('dialog');
    if (!dialogEl) return;

    const handleDragEnter = (event: DragEvent) => {
      if (submittingRef.current || !hasFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDraggingFiles(true);
    };

    const handleDragOver = (event: DragEvent) => {
      if (!hasFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = submittingRef.current ? 'none' : 'copy';
      }
    };

    const handleDragLeave = (event: DragEvent) => {
      if (!hasFileTransfer(event.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDraggingFiles(false);
      }
    };

    const handleDrop = (event: DragEvent) => {
      if (!hasFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current = 0;
      setDraggingFiles(false);
      if (submittingRef.current) return;
      const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
      if (files.length > 0) {
        void addFiles(files);
      }
    };

    dialogEl.addEventListener('dragenter', handleDragEnter);
    dialogEl.addEventListener('dragover', handleDragOver);
    dialogEl.addEventListener('dragleave', handleDragLeave);
    dialogEl.addEventListener('drop', handleDrop);
    return () => {
      dragDepthRef.current = 0;
      setDraggingFiles(false);
      dialogEl.removeEventListener('dragenter', handleDragEnter);
      dialogEl.removeEventListener('dragover', handleDragOver);
      dialogEl.removeEventListener('dragleave', handleDragLeave);
      dialogEl.removeEventListener('drop', handleDrop);
    };
  }, [activeTab, submittedId, addFiles]);

  const handleClose = () => {
    if (submittingRef.current) return;
    onClose();
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files ? Array.from(event.target.files) : [];
    if (files.length > 0) {
      void addFiles(files);
    }
    event.target.value = '';
  };

  const handleRemoveImage = (id: string) => {
    if (submittingRef.current) return;
    const target = attachmentsRef.current.find(item => item.id === id);
    if (target) URL.revokeObjectURL(target.url);
    const next = attachmentsRef.current.filter(item => item.id !== id);
    attachmentsRef.current = next;
    setAttachments(next);
    setPreviewIndex(index => index === null || !next.length ? null : Math.min(index, next.length - 1));
    setImageNotice('');
  };

  const handleSubmit = async () => {
    if (submittingRef.current || pendingImages.current.length) return;

    const trimmedDescription = description.trim();
    if (!trimmedDescription) {
      setDescriptionError('请填写问题描述');
      bodyAnchorRef.current?.querySelector<HTMLTextAreaElement>('[data-feedback-description]')?.focus();
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setDescriptionError('');
    setSubmitError('');
    setPreviewIndex(null);

    const payload: FeedbackForm = {
      type,
      description: trimmedDescription.slice(0, MAX_DESCRIPTION_LENGTH),
      contact: contact.trim().slice(0, MAX_CONTACT_LENGTH),
      images: attachmentsRef.current.map((item) => item.file),
      includeSave: Boolean(save && includeSave),
      includeLog: Boolean(hasLogs && includeLog),
      includeContext: Boolean(hasContext && includeContext),
    };

    try {
      const ticketId = await onSubmit(payload);
      if (!mountedRef.current) return;
      for (const item of attachmentsRef.current) {
        URL.revokeObjectURL(item.url);
      }
      attachmentsRef.current = [];
      setAttachments([]);
      setDescription('');
      setContact('');
      setIncludeSave(false);
      setIncludeLog(false);
      setIncludeContext(false);
      setImageNotice('');
      setDescriptionError('');
      setHistoryPage(1);
      setHistoryTotal(0);
      setHistoryItems([]);
      setHistoryHasLoaded(false);
      setSubmittedId(ticketId);
      setCopyState('idle');
      setPreviewIndex(null);
    } catch (error) {
      if (!mountedRef.current) return;
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : typeof error === 'string' && error.trim()
            ? error.trim()
            : '提交失败，请稍后重试。';
      setSubmitError(message);
    } finally {
      submittingRef.current = false;
      if (mountedRef.current) {
        setSubmitting(false);
      }
    }
  };

  const handleDescriptionKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      void handleSubmit();
    }
  };

  const handleCopyTicket = async () => {
    if (submittedId === null) return;
    const dialogEl = bodyAnchorRef.current?.closest('dialog') ?? null;
    const ok = await copyText(submittedId, dialogEl);
    if (!mountedRef.current) return;
    setCopyState(ok ? 'copied' : 'failed');
    window.clearTimeout(copyTimerRef.current);
    if (ok) {
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopyState('idle');
      }, 2000);
    }
  };

  const handleCopyHistoryTicket = async (ticketId: string) => {
    const dialogEl = bodyAnchorRef.current?.closest('dialog') ?? null;
    const ok = await copyText(ticketId, dialogEl);
    if (!mountedRef.current || !ok) return;
    setCopiedHistoryId(ticketId);
    window.clearTimeout(historyCopyTimerRef.current);
    historyCopyTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setCopiedHistoryId(null);
    }, 2000);
  };

  const showUnread = () => {
    const first = unread.entries().next().value;
    void loadHistory(first?.[1] ?? historyPage, true, first?.[0]);
  };

  const handleTabChange = (next: FeedbackDialogTab) => {
    if (submittingRef.current || next === activeTab) return;
    if (next === 'history') {
      if (submittedId) void loadHistory(1, true);
      else showUnread();
      setSubmittedId(null);
      setCopyState('idle');
    } else {
      historySeqRef.current++;
    }
    setActiveTab(next);
    bodyAnchorRef.current?.closest('.air-dialog__body')?.scrollTo({ top: 0 });
  };

  const handleComposeAnother = () => {
    setSubmittedId(null);
    setCopyState('idle');
    setActiveTab('compose');
  };

  const typeOptions = useMemo(
    () => FEEDBACK_TYPES.map((item) => ({ ...item, disabled: submitting })),
    [submitting],
  );

  const tabOptions = useMemo(
    () => [
      { value: 'compose' as const, label: '提交反馈', disabled: submitting },
      {
        value: 'history' as const,
        label: <span className="feedback-history-label">我的反馈<FeedbackBadge count={unread.size} /></span>,
        disabled: submitting,
      },
    ],
    [submitting, unread.size],
  );

  const isHistory = activeTab === 'history';
  const isSubmitted = !isHistory && submittedId !== null;
  const historyTotalPages = feedbackHistoryPageCount(historyTotal);
  const showHistoryPagination = historyTotal > FEEDBACK_HISTORY_PAGE_SIZE || historyPage > 1;
  const hasDraftContent = Boolean(description || contact || attachments.length);
  const descriptionLength = description.length;
  const descriptionCounterClass =
    descriptionLength >= MAX_DESCRIPTION_LENGTH
      ? 'feedback-meta-hint feedback-meta-hint--limit'
      : descriptionLength >= MAX_DESCRIPTION_LENGTH - 200
        ? 'feedback-meta-hint feedback-meta-hint--warn'
        : 'feedback-meta-hint';

  const dialogHeader = (
    <div className="feedback-dialog-header">
      <h3 className="air-dialog__title">{isSubmitted ? '反馈已提交' : '意见反馈'}</h3>
      <SegmentedControl
        size="sm"
        value={activeTab}
        options={tabOptions}
        ariaLabel="反馈视图切换"
        className="feedback-tab-control"
        onChange={handleTabChange}
      />
    </div>
  );

  const footer = isHistory ? (
    <div className="feedback-footer-row">
      {showHistoryPagination ? (
        <div className="feedback-pagination" aria-label="我的反馈分页">
          <Button
            size="sm"
            variant="secondary"
            disabled={historyLoading || historyPage <= 1}
            onClick={() => void loadHistory(historyPage - 1, true)}
          >
            上一页
          </Button>
          <span className="feedback-pagination-info">
            第 {historyPage} / {historyTotalPages} 页
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={historyLoading || historyPage >= historyTotalPages}
            onClick={() => void loadHistory(historyPage + 1, true)}
          >
            下一页
          </Button>
        </div>
      ) : (
        <span className="feedback-retention">
          <ShieldCheck size={13} aria-hidden="true" />
          清除应用数据后，将无法查看原有反馈
        </span>
      )}
      <div className="feedback-footer-actions" data-air-density="default">
        <Button variant="secondary" onClick={handleClose}>
          关闭
        </Button>
      </div>
    </div>
  ) : isSubmitted ? (
    <div className="feedback-footer-row">
      <span className="feedback-retention">
        <ShieldCheck size={13} aria-hidden="true" />
        附件仅用于排查，30 天后自动删除
      </span>
      <div className="feedback-footer-actions" data-air-density="default">
        <Button variant="secondary" onClick={() => handleTabChange('history')}>
          查看我的反馈
        </Button>
        <Button variant="primary" onClick={handleClose}>
          完成
        </Button>
      </div>
    </div>
  ) : (
    <>
      {submitError && (
        <NoticeBanner tone="danger" title="提交失败" onDismiss={() => setSubmitError('')}>
          {submitError}
        </NoticeBanner>
      )}
      <div className="feedback-footer-row">
        <span className="feedback-retention">
          <ShieldCheck size={13} aria-hidden="true" />
          {submitting ? '正在提交，请勿关闭窗口…' : '附件仅用于排查，30 天后自动删除'}
        </span>
        <div className="feedback-footer-actions" data-air-density="default">
          <Button variant="secondary" disabled={submitting} onClick={handleClose}>
            取消
          </Button>
          <Button
            variant="primary"
            loading={submitting}
            disabled={submitting || processingImages}
            onClick={() => void handleSubmit()}
          >
            {submitting ? '提交中…' : '提交反馈'}
          </Button>
        </div>
      </div>
    </>
  );

  return (
    <>
      <Dialog
        open
        onClose={handleClose}
        dismissible={!submitting}
        closeOnBackdrop={!submitting && !processingImages && (isSubmitted || !hasDraftContent)}
        keepMounted={false}
        header={dialogHeader}
        ariaLabel={isHistory ? '我的反馈' : isSubmitted ? '反馈已提交' : '意见反馈'}
        initialFocus={isHistory ? undefined : '[data-feedback-description]'}
        className="feedback-dialog"
        footer={footer}
      >
        <div ref={bodyAnchorRef}>
          {isHistory ? (
            <FeedbackHistoryPanel
              items={historyItems}
              unread={unread}
              onRead={onRead}
              onShowUnread={showUnread}
              page={historyPage}
              loading={historyLoading}
              hasLoaded={historyHasLoaded}
              error={historyError}
              copiedTicketId={copiedHistoryId}
              onRefresh={() => void loadHistory(historyPage)}
              onRetry={() => void loadHistory(historyRetryPage)}
              onCopyTicket={(ticketId) => void handleCopyHistoryTicket(ticketId)}
              onGoCompose={() => handleTabChange('compose')}
              onGoFirstPage={() => void loadHistory(1, true)}
            />
          ) : isSubmitted ? (
            <div className="feedback-success" role="status">
              <div className="feedback-success-icon" aria-hidden="true">
                <CheckCircle2 size={24} />
              </div>
              <h4>感谢你的反馈</h4>
              <p>可在「我的反馈」查看处理进度和开发者回复。</p>
              <div className="feedback-ticket-card">
                <div className="feedback-ticket-meta">
                  <span>反馈编号</span>
                  <code className="feedback-ticket-code">{submittedId}</code>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  leftIcon={copyState === 'copied' ? <Check size={14} /> : <Copy size={14} />}
                  onClick={() => void handleCopyTicket()}
                >
                  {copyState === 'copied' ? '已复制' : '复制编号'}
                </Button>
              </div>
              {copyState === 'failed' && (
                <span role="alert" className="feedback-copy-error">
                  未能写入剪贴板，请直接选中编号复制
                </span>
              )}
              <Button size="sm" variant="ghost" onClick={handleComposeAnother}>
                继续提交新反馈
              </Button>
            </div>
          ) : (
            <div className="feedback-form">
              <div className="feedback-section">
                <div className="feedback-label-row">
                  <span className="feedback-label">反馈类型</span>
                </div>
                <SegmentedControl
                  value={type}
                  options={typeOptions}
                  ariaLabel="反馈类型"
                  className="feedback-type-control"
                  onChange={(next) => {
                    if (!submitting) setType(next);
                  }}
                />
              </div>

              <div className="feedback-section">
                <div className="feedback-label-row">
                  <label htmlFor={descriptionId} className="feedback-label">
                    问题描述
                    <span className="feedback-req" aria-hidden="true">
                      *
                    </span>
                  </label>
                  <span className={descriptionCounterClass}>
                    {descriptionLength} / {MAX_DESCRIPTION_LENGTH}
                  </span>
                </div>
                <Textarea
                  id={descriptionId}
                  data-feedback-description=""
                  rows={4}
                  maxLength={MAX_DESCRIPTION_LENGTH}
                  disabled={submitting}
                  invalid={Boolean(descriptionError)}
                  placeholder={DESCRIPTION_PLACEHOLDERS[type]}
                  value={description}
                  onKeyDown={handleDescriptionKeyDown}
                  onChange={(event) => {
                    const next = event.target.value.slice(0, MAX_DESCRIPTION_LENGTH);
                    setDescription(next);
                    if (descriptionError && next.trim()) {
                      setDescriptionError('');
                    }
                  }}
                />
                {descriptionError && (
                  <span role="alert" className="feedback-field-error">
                    {descriptionError}
                  </span>
                )}
              </div>

              <div className="feedback-section">
                <div className="feedback-label-row">
                  <span className="feedback-label">
                    截图附件
                    <span className="feedback-label-optional">（选填）</span>
                  </span>
                  <span className="feedback-meta-hint" role="status">
                    {processingImages ? '正在本地处理截图…' : attachments.length > 0
                      ? `${attachments.some(item => item.compressed) ? '已压缩 · ' : ''}${attachments.length} / ${MAX_IMAGES} 张 · ${formatBytes(totalImageBytes)} · 每张 ≤ ${MAX_IMAGE_MIB} MiB`
                      : `最多 ${MAX_IMAGES} 张 · PNG/JPEG/WebP · 本地压缩 · 每张 ≤ ${MAX_IMAGE_MIB} MiB`}
                  </span>
                </div>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept={IMAGE_ACCEPT_ATTR}
                  multiple
                  hidden
                  disabled={submitting}
                  onChange={handleFileChange}
                />

                {attachments.length === 0 ? (
                  <button
                    type="button"
                    className="feedback-drop-bar"
                    disabled={submitting}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <ImagePlus size={15} aria-hidden="true" />
                    <span>选择图片，或直接拖拽到弹窗 / Ctrl+V 粘贴截图</span>
                  </button>
                ) : (
                  <div className="feedback-thumb-grid">
                    {attachments.map((item, idx) => {
                      const label = item.file.name || `粘贴截图 ${idx + 1}`;
                      return (
                        <div key={item.id} className="feedback-thumb">
                          <button
                            type="button"
                            className="feedback-thumb-trigger"
                            aria-label={`放大查看 ${label}`}
                            title={`${label} (${formatBytes(item.file.size)})${item.compressed ? ' · 已在本地压缩' : ''}`}
                            onClick={() => setPreviewIndex(idx)}
                          >
                            <img src={item.url} alt={label} />
                            <span className="feedback-thumb-zoom" aria-hidden="true">
                              <ZoomIn size={16} />
                            </span>
                          </button>
                          <button
                            type="button"
                            className="feedback-thumb-remove"
                            disabled={submitting}
                            aria-label={`删除截图 ${label}`}
                            title="删除截图"
                            onClick={(event) => {
                              event.stopPropagation();
                              handleRemoveImage(item.id);
                            }}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </div>
                      );
                    })}
                    {attachments.length < MAX_IMAGES && (
                      <button
                        type="button"
                        className="feedback-thumb-add"
                        disabled={submitting}
                        aria-label="继续添加截图"
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <ImagePlus size={16} aria-hidden="true" />
                        <span>添加</span>
                      </button>
                    )}
                  </div>
                )}

                {imageNotice && (
                  <div role="alert" className="feedback-inline-alert">
                    <span>{imageNotice}</span>
                    <button
                      type="button"
                      className="feedback-inline-alert-close"
                      aria-label="关闭提示"
                      onClick={() => setImageNotice('')}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>

              <div className="feedback-section">
                <div className="feedback-label-row">
                  <label htmlFor={contactId} className="feedback-label">
                    联系方式
                    <span className="feedback-label-optional">（选填）</span>
                  </label>
                  {contact.length > 0 && (
                    <span className="feedback-meta-hint">
                      {contact.length} / {MAX_CONTACT_LENGTH}
                    </span>
                  )}
                </div>
                <Input
                  id={contactId}
                  size="sm"
                  maxLength={MAX_CONTACT_LENGTH}
                  disabled={submitting}
                  placeholder="QQ、邮箱或其他便于回复的方式"
                  value={contact}
                  onChange={(event) => setContact(event.target.value.slice(0, MAX_CONTACT_LENGTH))}
                />
              </div>

              <div className="feedback-section">
                <div className="feedback-label-row">
                  <span className="feedback-label">排查信息</span>
                  <span className="feedback-meta-hint">存档、日志和观星现场均需单独勾选</span>
                </div>

                <div className="feedback-diagnostics">
                  {/* 1. 基础信息：自动附带，可展开 */}
                  <div className="feedback-diag-row">
                    <div className="feedback-diag-head">
                      <div className="feedback-diag-title">
                        <span>基础信息</span>
                        <Badge tone="neutral">自动附带</Badge>
                      </div>
                      <div className="feedback-diag-actions">
                        <span className="feedback-meta-hint">共 {infoEntries.length} 项</span>
                        <button
                          type="button"
                          className="feedback-disclosure-btn"
                          aria-expanded={infoExpanded}
                          onClick={() => setInfoExpanded((prev) => !prev)}
                        >
                          {infoExpanded ? '收起' : '展开'}
                          {infoExpanded ? (
                            <ChevronDown size={13} aria-hidden="true" />
                          ) : (
                            <ChevronRight size={13} aria-hidden="true" />
                          )}
                        </button>
                      </div>
                    </div>
                    {infoExpanded &&
                      (infoEntries.length > 0 ? (
                        <dl className="feedback-info-grid">
                          {infoEntries.map(([key, value]) => (
                            <div key={key} className="feedback-info-item">
                              <dt>{key}</dt>
                              <dd>{value}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : (
                        <p className="feedback-info-empty">暂无基础环境信息</p>
                      ))}
                  </div>

                  {/* 2. 观星现场 context：有才显示，且展示具体内容再同意 */}
                  {hasContext && context && (
                    <div className="feedback-diag-row">
                      <div className="feedback-context-block">
                        <div className="feedback-context-head">
                          <span className="feedback-context-caption">
                            观星现场（如勾选，将随反馈正文保留）
                          </span>
                          {contextIsLong && (
                            <button
                              type="button"
                              className="feedback-disclosure-btn"
                              aria-expanded={contextExpanded}
                              onClick={() => setContextExpanded((prev) => !prev)}
                            >
                              {contextExpanded ? '收起视图' : '展开更多'}
                              {contextExpanded ? (
                                <ChevronDown size={13} aria-hidden="true" />
                              ) : (
                                <ChevronRight size={13} aria-hidden="true" />
                              )}
                            </button>
                          )}
                        </div>
                        <pre
                          className={
                            contextExpanded
                              ? 'feedback-pre-box feedback-pre-box--tall'
                              : 'feedback-pre-box'
                          }
                          tabIndex={0}
                        >
                          {context}
                        </pre>
                        <Checkbox
                          size="sm"
                          checked={includeContext}
                          disabled={submitting}
                          label="我已查看以上观星现场内容，同意随反馈附带"
                          onChange={setIncludeContext}
                        />
                      </div>
                    </div>
                  )}

                  {/* 3. 当前存档：选填，展示槽位/大小/修改时间及完整存档风险提示 */}
                  <div className="feedback-diag-row">
                    <div className="feedback-diag-head">
                      <Checkbox
                        size="sm"
                        checked={Boolean(save && includeSave)}
                        disabled={submitting || !save}
                        label="附带当前存档"
                        onChange={setIncludeSave}
                      />
                      {!save && <span className="feedback-meta-hint">{saveChanged ? '存档已变化，请重新加载后再附带' : '无可附带的当前存档'}</span>}
                    </div>
                    {save && (
                      <div className="feedback-diag-sub">
                        <div className="feedback-save-meta">
                          {save.slot.startsWith('SAVEDATA') ? '槽位 ' + save.slot : save.slot} · {formatBytes(save.size)} · 修改于{' '}
                          {formatFeedbackTime(save.modifiedAt)}
                        </div>
                        <div className="feedback-save-warning">
                          <Info size={13} aria-hidden="true" />
                          <span>
                            将上传完整存档文件（可能含角色进度与账号关联信息），不包含未写入的暂存更改。
                          </span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* 4. 应用诊断日志：选填，可看完整详情 */}
                  <div className="feedback-diag-row">
                    <div className="feedback-diag-head">
                      <Checkbox
                        size="sm"
                        checked={Boolean(hasLogs && includeLog)}
                        disabled={submitting || !hasLogs}
                        label="附带应用诊断日志（近 24 小时）"
                        onChange={setIncludeLog}
                      />
                      <div className="feedback-diag-actions">
                        <span className="feedback-meta-hint">{logSummary}</span>
                        {hasLogs && (
                          <button
                            type="button"
                            className="feedback-disclosure-btn"
                            aria-expanded={logExpanded}
                            onClick={() => setLogExpanded((prev) => !prev)}
                          >
                            {logExpanded ? '收起详情' : '查看完整详情'}
                            {logExpanded ? (
                              <ChevronDown size={13} aria-hidden="true" />
                            ) : (
                              <ChevronRight size={13} aria-hidden="true" />
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                    {hasLogs && logExpanded && (
                      <>
                        {logPages > 1 && (
                          <div className="feedback-diag-actions">
                            <Button size="sm" disabled={!logPage} onClick={() => setLogPage(logPage - 1)}>上一页</Button>
                            {logPage + 1} / {logPages}
                            <Button size="sm" disabled={logPage + 1 >= logPages} onClick={() => setLogPage(logPage + 1)}>下一页</Button>
                          </div>
                        )}
                        <pre key={logPage} className="feedback-pre-box feedback-pre-box--tall" tabIndex={0}>
                          {logs.slice(logPage * logPageSize, (logPage + 1) * logPageSize)}
                        </pre>
                      </>
                    )}
                  </div>
                </div>
              </div>

              <div className="feedback-identity-note">
                <ShieldCheck size={14} aria-hidden="true" />
                <span>
                  提交时会附带本机生成的匿名设备 ID，用于关联反馈和查看回复，无需注册账号。
                </span>
              </div>
            </div>
          )}
        </div>

        {draggingFiles && !isHistory && !isSubmitted && !submitting && (
          <div className="feedback-drag-overlay" aria-hidden="true">
            <Upload size={26} />
            <strong>松开即可添加截图</strong>
            <span>支持 PNG、JPEG、WebP，最多 {MAX_IMAGES} 张，每张 ≤ {MAX_IMAGE_MIB} MiB</span>
          </div>
        )}
      </Dialog>

      {previewIndex !== null && attachments[previewIndex] && (
        <ImagePreview
          images={previewUrls}
          index={previewIndex}
          alt={`${attachments[previewIndex].file.name || `截图 ${previewIndex + 1}`} (${previewIndex + 1}/${attachments.length})`}
          onChange={setPreviewIndex}
          onClose={() => setPreviewIndex(null)}
        />
      )}
    </>
  );
};
