import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});

try {
  let request;
  const historyCalls = [];
  const counts = [{ id: 'N3-20260501-001', replyCount: 2 }, { id: 'N3-20260501-002', replyCount: 0 }];
  let historyHandler = async ({ page }) => ({ total: 0, items: [], page });

  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (command, args) => {
        if (command === 'submit_feedback') {
          request = args.request;
          return 'N3-test';
        }
        if (command === 'feedback_reply_counts') return counts;
        if (command === 'feedback_history') {
          historyCalls.push(args);
          return historyHandler(args);
        }
        throw new Error(`Unexpected command: ${command}`);
      },
    },
  };

  const {
    FEEDBACK_HISTORY_PAGE_SIZE,
    feedbackHistoryPageCount,
    fetchFeedbackHistory,
    fetchFeedbackReplyCounts,
    screenshotMime,
    sendFeedback,
  } = await vite.ssrLoadModule('/src/feedback.ts');
  const { MAX_IMAGES, MAX_IMAGE_MIB, prepareScreenshot } = await vite.ssrLoadModule('/src/feedbackImages.ts');

  // 1. Existing image limits, MIME and all eight consent combinations
  assert.equal(MAX_IMAGES, 5);
  assert.equal(MAX_IMAGE_MIB, 10);
  await assert.rejects(prepareScreenshot(new File([], 'empty.png')), /PNG/);
  await assert.rejects(prepareScreenshot(new File(['x'], 'test.svg')), /PNG/);
  for (const [name, type, expected] of [
    ['test.WEBP', '', 'image/webp'], ['test.jpg', '', 'image/jpeg'], ['test.jpeg', '', 'image/jpeg'],
    ['test.PNG', '', 'image/png'], ['test.png', 'image/svg+xml', ''], ['test.bin', '', ''],
    ['clipboard', ' IMAGE/PNG ', 'image/png'],
  ]) assert.equal(screenshotMime({ name, type }), expected);

  const preview = { save: { selection: { fingerprint: 'local-only' } }, logs: '诊断内容' };
  const draft = { preview, info: { 当前功能模块: '装备观星' }, context: '现场内容' };
  const base = { description: ' 候选不同 ', type: 'data', contact: '', images: [] };
  for (let mask = 0; mask < 8; mask++) {
    const form = { ...base, includeSave: !!(mask & 1), includeLog: !!(mask & 2), includeContext: !!(mask & 4) };
    assert.equal(await sendFeedback(draft, form), 'N3-test');
    assert.deepEqual(request.save, form.includeSave ? preview.save : null);
    assert.equal(request.logs, form.includeLog ? preview.logs : null);
    assert.equal(request.metadata.context, form.includeContext ? draft.context : null);
    assert.equal(request.metadata.description, '候选不同');
    assert.doesNotMatch(JSON.stringify(request.metadata), /local-only|诊断内容/);
  }
  await assert.rejects(sendFeedback({ ...draft, preview: {} }, { ...base, includeSave: true }), /重新确认/);

  // 2. History invoke contract, pagination helper and error handling
  assert.equal(FEEDBACK_HISTORY_PAGE_SIZE, 20);
  for (const [total, expectedPages] of [
    [-5, 1], [0, 1], [1, 1], [20, 1], [21, 2], [40, 2], [41, 3],
  ]) {
    assert.equal(feedbackHistoryPageCount(total), expectedPages);
  }

  const sampleItems = [
    {
      id: 'N3-20260501-001',
      type: 'bug',
      description: '第一行完整问题描述\n第二行详细复现步骤与长文本保留验证',
      createdAt: '2026-05-01T08:30:00Z',
      status: 'needs_info',
      replies: [
        { message: '第一条回复：已收到，正在核对。', createdAt: '2026-05-01T09:00:00Z' },
        { message: '第二条回复：请确认游戏内周目与存档版本。', createdAt: '2026-05-01T10:15:00Z' },
      ],
    },
    {
      id: 'N3-20260501-002',
      type: 'data',
      description: '词条数值与游戏不一致',
      createdAt: '2026-05-02T11:00:00Z',
      status: 'investigating',
      replies: [],
    },
    {
      id: 'N3-20260501-003',
      type: 'suggestion',
      description: '希望支持快捷键',
      createdAt: '2026-05-03T12:00:00Z',
      status: 'fixed',
      replies: [{ message: '已在最新版本修复。', createdAt: '2026-05-04T06:00:00Z' }],
    },
    {
      id: 'N3-20260501-004',
      type: 'other',
      description: '补充说明',
      createdAt: '2026-05-04T07:00:00Z',
      status: 'pending',
      replies: [],
    },
    {
      id: 'N3-20260501-005',
      type: 'bug',
      description: '重复提交已关闭',
      createdAt: '2026-05-04T08:00:00Z',
      status: 'closed',
      replies: [],
    },
  ];

  historyHandler = async ({ page }) => {
    if (page === 1) return { total: 25, items: sampleItems };
    return { total: 25, items: [sampleItems[0]] };
  };

  assert.deepEqual(await fetchFeedbackReplyCounts(), counts);
  assert.equal(historyCalls.length, 0);
  const page1 = await fetchFeedbackHistory();
  assert.deepEqual(historyCalls.at(-1), { page: 1 });
  assert.equal(page1.total, 25);
  assert.equal(page1.items.length, 5);
  assert.equal(page1.items[0].replies.length, 2);

  const page2 = await fetchFeedbackHistory(2);
  assert.deepEqual(historyCalls.at(-1), { page: 2 });
  assert.equal(page2.items.length, 1);

  await fetchFeedbackHistory(0);
  assert.deepEqual(historyCalls.at(-1), { page: 1 });
  await fetchFeedbackHistory(-3);
  assert.deepEqual(historyCalls.at(-1), { page: 1 });

  historyHandler = async () => {
    throw '暂时无法连接反馈服务，请稍后再试。';
  };
  await assert.rejects(fetchFeedbackHistory(1), /暂时无法连接反馈服务/);

  // Non-Tauri runtime guard
  const savedWindow = globalThis.window;
  globalThis.window = {};
  await assert.rejects(fetchFeedbackHistory(1), /请在桌面客户端查看我的反馈/);
  await assert.rejects(fetchFeedbackReplyCounts(), /请在桌面客户端查看我的反馈/);
  globalThis.window = savedWindow;

  // 3. UI markup checks for compose identity notice, tab entry & history panel
  const { FeedbackDialog } = await vite.ssrLoadModule('/src/components/FeedbackDialog.tsx');
  const { FeedbackHistoryPanel } = await vite.ssrLoadModule('/src/components/FeedbackHistoryPanel.tsx');

  const { FeedbackBadge } = await vite.ssrLoadModule('/src/components/FeedbackBadge.tsx');
  const unread = new Map([['N3-20260501-001:0', 1], ['N3-20260501-001:1', 1]]);
  assert.equal(renderToStaticMarkup(createElement(FeedbackBadge, { count: 0 })), '');
  assert.match(renderToStaticMarkup(createElement(FeedbackBadge, { count: 103 })), /103 条未读回复.*>99\+</);

  const composeHtml = renderToStaticMarkup(createElement(FeedbackDialog, {
    info: { 客户端版本: 'v0.1.5' },
    logs: '',
    onClose: () => {},
    onSubmit: async () => 'N3-test',
    unread,
    onLoadHistory: async () => ({ total: 0, items: [] }),
  }));
  assert.match(composeHtml, /提交反馈/);
  assert.match(composeHtml, /我的反馈.*2 条未读回复/);
  assert.match(composeHtml, /本机生成的匿名设备 ID/);
  assert.match(composeHtml, /无需注册账号/);

  const renderHistory = (props = {}) => renderToStaticMarkup(createElement(FeedbackHistoryPanel, {
    unread: new Map(), items: [], page: 1, loading: false, hasLoaded: true, error: '', ...props,
  }));
  const historyHtml = renderHistory({ items: sampleItems });
  assert.doesNotMatch(historyHtml, /查看未读|新回复|data-reply-key/);
  const unreadHtml = renderHistory({ items: sampleItems, unread });
  assert.match(unreadHtml, /查看未读/);
  assert.equal(unreadHtml.match(/新回复/g)?.length, 2);
  assert.match(unreadHtml, /data-reply-key="N3-20260501-001:1"/);
  // Legacy version notice & refresh action
  assert.match(historyHtml, /旧版反馈未关联设备，无法查看/);
  assert.match(historyHtml, /刷新/);
  // All 5 statuses & 4 types
  for (const label of ['待处理', '排查中', '待补充', '已修复', '已关闭', '功能异常', '数据错误', '功能建议', '其他']) {
    assert.match(historyHtml, new RegExp(label));
  }
  // Full multi-line description, ticket IDs, and all replies readable
  assert.match(historyHtml, /第一行完整问题描述\n第二行详细复现步骤与长文本保留验证/);
  assert.match(historyHtml, /N3-20260501-001/);
  assert.match(historyHtml, /第一条回复：已收到，正在核对。/);
  assert.match(historyHtml, /第二条回复：请确认游戏内周目与存档版本。/);
  assert.match(historyHtml, /暂未收到回复/);
  // No follow-up textarea or registration UI in history panel
  assert.doesNotMatch(historyHtml, /<textarea|追问|发送回复|立即注册/);

  // Empty, overflow-page, error & loading states
  const emptyHtml = renderHistory();
  assert.match(emptyHtml, /暂无本机反馈记录/);
  assert.match(emptyHtml, /去提交反馈/);

  const overflowPageHtml = renderHistory({ page: 2 });
  assert.match(overflowPageHtml, /当前页暂无记录/);
  assert.match(overflowPageHtml, /返回第 1 页/);

  const errorHtml = renderHistory({ hasLoaded: false, error: '暂时无法连接反馈服务' });
  assert.match(errorHtml, /获取历史反馈失败/);
  assert.match(errorHtml, /暂时无法连接反馈服务/);
  assert.match(errorHtml, /重试/);

  const loadingHtml = renderHistory({ loading: true, hasLoaded: false });
  assert.match(loadingHtml, /正在加载我的反馈/);

  console.log('Feedback image limits, MIME, consent combinations, history invoke contract and UI states passed.');
} finally {
  delete globalThis.window;
  await vite.close();
}
