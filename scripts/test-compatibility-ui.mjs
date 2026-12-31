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
  const { CompatibilityBadge } = await vite.ssrLoadModule('/src/components/CompatibilityBadge.tsx');
  const render = (report) => renderToStaticMarkup(createElement(CompatibilityBadge, {
    report: { planner_warnings: {}, source: 'bundled', revision: 1, latest_verified: '27435997', ...report },
    checking: false, message: '', onRefresh: () => {},
  }));
  const verified = { mode: 'verified', verified: true, build: '27435997', disabled: {} };
  assert.match(render(verified), /data-mode="verified".*已适配/);
  const partial = render({ ...verified, mode: 'compatible', disabled: { native: '表位置待核对' } });
  assert.match(partial, /兼容模式/);
  assert.match(partial, /表位置待核对/);
  assert.doesNotMatch(partial, /未实机验证/);
  const disabled = { locks: '禁写', transfer: '禁写', native: '禁写', rollback: '禁写' };
  const unknown = { mode: 'compatible', verified: false, build: '27649325', disabled };
  const preview = render(unknown);
  assert.match(preview, /兼容模式/);
  assert.match(preview, /存档写入和回滚已停用/);
  assert.equal(preview.match(/自动校验通过（未实机验证）/g)?.length, 3);
  assert.doesNotMatch(preview, /lucide-check|已适配/);
  const warned = render({ ...unknown, planner_warnings: { scroll:'请核对绘卷候选' } });
  assert.match(warned, /可用 · 请核对绘卷候选/);
  assert.match(warned, /存档写入和回滚已停用/);
  const blocked = render({ ...unknown, mode: 'read_only', reason: '版本受限',
    disabled: { ...disabled, equipment: '禁用', soul_core: '禁用', scroll: '禁用' } });
  assert.match(blocked, /仅可浏览/);
  assert.doesNotMatch(blocked, /自动校验通过/);
  console.log('Compatibility badge and feature statuses passed.');
} finally {
  await vite.close();
}
