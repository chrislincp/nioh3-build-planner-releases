import assert from 'node:assert/strict';
import { createServer } from 'vite';

const storage = new Map();
globalThis.localStorage = {
  get length() { return storage.size; },
  key: i => [...storage.keys()][i],
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
};
const server = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, hmr: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const {
    lastSavePath, startupPaths, rememberSave, saveCandidates, savePathKey, levelLabel,
    legacyScopes, templatesKey, readTemplates, importableTemplates,
  } = await server.ssrLoadModule('/src/storage/saveSessions.ts');
  const {
    loadBuildLibrary, saveBuildLibrary, importableBuilds, createEmptyDraft,
  } = await server.ssrLoadModule('/src/storage/builds.ts');
  const a = 'C:/Steam/A/SAVEDATA00/SAVEDATA.BIN', b = 'C:/Steam/A/SAVEDATA01/SAVEDATA.BIN';
  const alternate = a.replaceAll('/', '\\').toLowerCase();
  const backup = '/copy/SAVEDATA.BIN';
  storage.set('nioh3_recent_saves_v1', JSON.stringify([{ path: backup }, { path: alternate }]));
  const detected = [{ path: a }, { path: b }, { path: alternate }];
  assert.deepEqual(startupPaths(null, []), []);
  assert.deepEqual(startupPaths(backup, []), []);
  assert.deepEqual(startupPaths(backup, detected), [a, b]);
  assert.deepEqual(startupPaths(b.toLowerCase(), detected), [b, a]);
  assert.deepEqual(startupPaths(alternate, detected), [a, b]);
  assert.equal(savePathKey(a), savePathKey(alternate));
  assert.notEqual(savePathKey('/A/SAVEDATA.BIN'), savePathKey('/a/SAVEDATA.BIN'));
  assert.deepEqual(saveCandidates(detected).map(c => c.path), [a, b]);
  assert.equal(levelLabel(512), 'Lv.512');
  assert.equal(levelLabel(1), 'Lv.1');
  assert.equal(levelLabel(null), '等级未知');
  const opened = { is_live_steam_save: true, is_backup_copy: false };
  for (const path of [a, b, a]) rememberSave({ ...opened, save_path: path });
  assert.equal(lastSavePath(), a);
  rememberSave({ ...opened, save_path: backup, is_backup_copy: true });
  rememberSave({ ...opened, save_path: backup, is_live_steam_save: false });
  assert.equal(lastSavePath(), a);

  const legacy = '123456789ABC';
  const scope = legacy + '-new';
  const old = [{ id: 'tpl-ethereal-star2' }, { id: 'custom', name: '我的模板', scope: 'equipment', grace_or_set_any: [], must_effects: [] }];
  storage.set(templatesKey, JSON.stringify(old));
  storage.set(templatesKey + ':' + legacy, JSON.stringify(old));
  storage.set('nioh3_cleanup_v1:' + legacy + ':防具', '{}');
  assert.deepEqual(legacyScopes(), [legacy]);
  assert.deepEqual(readTemplates(templatesKey + ':' + scope), []);
  assert.deepEqual(importableTemplates([]), [old[1]]);
  assert.deepEqual(importableTemplates([old[1]]), []);
  assert.equal(storage.get(templatesKey), JSON.stringify(old));
  storage.set(templatesKey + ':' + scope, '[{"filters":{}}]');
  assert.throws(() => readTemplates(templatesKey + ':' + scope));
  storage.set(templatesKey + ':' + scope, '{');
  assert.throws(() => readTemplates(templatesKey + ':' + scope));
  assert.equal(storage.get(templatesKey + ':' + scope), '{');

  const draft = createEmptyDraft('旧配装');
  draft.samurai.main_weapon = 42;
  draft.soulCores.yang_1 = 11;
  draft.samuraiScrollKey = 'scrolls:1:2';
  draft.identities = { 42: '3:16' };
  const original = { draft, saved: draft };
  assert.ok(saveBuildLibrary({ plans: [original], activeId: draft.id }));
  const imported = importableBuilds([]);
  assert.equal(imported[0].draft.samurai.main_weapon, -1);
  assert.equal(imported[0].saved.soulCores.yang_1, -1);
  assert.equal(imported[0].saved.samuraiScrollKey, 'missing');
  assert.equal(imported[0].draft.identities, undefined);
  assert.equal(importableBuilds(imported).length, 0);
  assert.ok(saveBuildLibrary({ plans: imported, activeId: draft.id }, scope));
  assert.equal(loadBuildLibrary().plans[0].draft.samurai.main_weapon, 42);
  assert.equal(loadBuildLibrary(legacy).plans.length, 0);
  assert.equal(loadBuildLibrary(scope).plans.length, 1);
  console.log('Steam slot deduplication, levels, restart, isolation and legacy import checks passed.');
} finally {
  await server.close();
}
