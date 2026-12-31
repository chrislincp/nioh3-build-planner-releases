import assert from 'node:assert/strict';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});

try {
  let request;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke: async (command, args) => {
        assert.equal(command, 'submit_feedback');
        request = args.request;
        return 'N3-test';
      },
    },
  };
  const { screenshotMime, sendFeedback } = await vite.ssrLoadModule('/src/feedback.ts');
  const { MAX_IMAGES, MAX_IMAGE_MIB, prepareScreenshot } = await vite.ssrLoadModule('/src/feedbackImages.ts');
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
  console.log('Feedback image limits, MIME and all eight consent combinations passed.');
} finally {
  delete globalThis.window;
  await vite.close();
}
