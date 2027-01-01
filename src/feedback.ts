import { invoke } from '@tauri-apps/api/core';
import { version } from '../package.json';
import { isTauriRuntime } from './api';
import type { FeedbackForm } from './components/FeedbackDialog';
import type { LoadedSnapshotPayload } from './types';

export const pages = {
  workbench: '工作台', warehouse: '仓库清理', builds: '配装工坊', codex: '图鉴与规则',
} as const;
const modes = { verified: '已适配', compatible: '兼容模式', read_only: '仅可浏览' };

export type FeedbackType = 'bug' | 'data' | 'suggestion' | 'other';
export type FeedbackStatus = 'pending' | 'investigating' | 'needs_info' | 'fixed' | 'closed';

export const FEEDBACK_TYPE_LABELS: Record<FeedbackType, string> = {
  bug: '功能异常',
  data: '数据错误',
  suggestion: '功能建议',
  other: '其他',
};

export function formatFeedbackTime(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '未知时间';
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return trimmed;
  return new Date(parsed).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export interface FeedbackReply {
  message: string;
  createdAt: string;
}

export interface FeedbackHistoryItem {
  id: string;
  type: FeedbackType;
  description: string;
  createdAt: string;
  status: FeedbackStatus;
  replies: FeedbackReply[];
}

export interface FeedbackHistoryPage {
  total: number;
  items: FeedbackHistoryItem[];
}

export const FEEDBACK_HISTORY_PAGE_SIZE = 20;

export function feedbackHistoryPageCount(total: number): number {
  return Math.max(1, Math.ceil(total / FEEDBACK_HISTORY_PAGE_SIZE));
}

interface Preview {
  save?: {
    slot: string;
    size: number;
    modifiedNs: string;
    selection: { path: string; scope: string; fingerprint: string };
  };
  logs: string;
  build?: string;
  gameVersion?: string;
}

export interface FeedbackDraft {
  preview: Preview;
  info: Record<string, string>;
  context?: string;
}

export async function prepareFeedback(payload: LoadedSnapshotPayload | null, module: string, context?: string): Promise<FeedbackDraft> {
  const selection = payload?.save_path && !payload.is_backup_copy ? {
    path: payload.save_path, scope: payload.save_scope, fingerprint: payload.snapshot.fingerprint_sha256,
  } : null;
  const preview = isTauriRuntime()
    ? await invoke<Preview>('feedback_preview', { selection, build: payload?.compatibility.build ?? null })
    : { logs: '', build: undefined, gameVersion: undefined };
  const info = {
    项目名称: '仁王3 · 配装工坊',
    客户端版本: 'v' + version,
    游戏版本: preview.gameVersion ?? '未识别',
    'Steam Build': preview.build ?? '未识别',
    当前功能模块: module,
    兼容状态: payload ? modes[payload.compatibility.mode] : '未加载存档',
    反馈时间: new Date().toLocaleString('zh-CN', { hour12: false }),
  };
  return { preview, info, context };
}

export function screenshotMime({ type, name }: Pick<File, 'type' | 'name'>) {
  const mime = type.trim().toLowerCase();
  if (mime) return ['image/png', 'image/jpeg', 'image/webp'].includes(mime) ? mime : '';
  const ext = name.match(/\.(png|jpe?g|webp)$/i)?.[1].toLowerCase();
  return ext ? 'image/' + (ext === 'jpg' ? 'jpeg' : ext) : '';
}

function encodeImage(file: File) {
  return new Promise<{ mime: string; data: string }>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('截图读取失败，请重新添加'));
    reader.onload = () => resolve({ mime: screenshotMime(file), data: String(reader.result).split(',')[1] });
    reader.readAsDataURL(file);
  });
}

export async function sendFeedback({ info, preview, context }: FeedbackDraft, form: FeedbackForm) {
  if (!isTauriRuntime()) throw new Error('请在桌面客户端提交反馈。');
  if (form.includeSave && !preview.save) throw new Error('请重新确认当前存档。');
  const request = {
    metadata: {
      type: form.type, description: form.description.trim(), contact: form.contact.trim(), info,
      context: form.includeContext ? context : null,
    },
    images: await Promise.all(form.images.map(encodeImage)),
    save: form.includeSave ? preview.save : null,
    logs: form.includeLog ? preview.logs : null,
  };
  try {
    return await invoke<string>('submit_feedback', { request });
  } catch (error) {
    throw new Error(String(error));
  }
}

interface FeedbackReplyCount {
  id: string;
  replyCount: number;
}

export async function fetchFeedbackReplyCounts() {
  if (!isTauriRuntime()) throw new Error('请在桌面客户端查看我的反馈。');
  return invoke<FeedbackReplyCount[]>('feedback_reply_counts');
}

export async function fetchFeedbackHistory(page = 1): Promise<FeedbackHistoryPage> {
  if (!isTauriRuntime()) throw new Error('请在桌面客户端查看我的反馈。');
  const safePage = Number.isFinite(page) ? Math.max(1, Math.trunc(page)) : 1;
  try {
    return await invoke<FeedbackHistoryPage>('feedback_history', { page: safePage });
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  }
}
