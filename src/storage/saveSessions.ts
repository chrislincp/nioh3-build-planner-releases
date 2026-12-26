import type { LoadedSnapshotPayload, SaveCandidate } from '../types';
import type { WarehouseTemplate } from '../components/warehouseFilters';

const lastKey = 'nioh3_planner_last_save_path_v1';
export const templatesKey = 'nioh3_planner_templates_v1';

export function lastSavePath() {
  try {
    return localStorage.getItem(lastKey)?.trim() || null;
  } catch {
    return null;
  }
}

// Compare Windows paths consistently without altering the actual paths used for I/O.
export function savePathKey(path?: string | null) {
  if (!path) return '';
  return /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path;
}

export function rememberSave(save: LoadedSnapshotPayload) {
  const path = save.save_path;
  if (!path || !save.is_live_steam_save || save.is_backup_copy) return;
  try {
    localStorage.setItem(lastKey, path);
  } catch {
    // Reading the file still works if local storage is unavailable.
  }
}

export function saveCandidates(detected: SaveCandidate[]) {
  const slots = new Map<string, SaveCandidate>();
  for (const slot of detected) {
    const key = savePathKey(slot.path);
    if (key && !slots.has(key)) slots.set(key, slot);
  }
  return [...slots.values()];
}

export function startupPaths(last: string | null, candidates: SaveCandidate[]) {
  const paths = saveCandidates(candidates).map(slot => slot.path);
  const index = paths.findIndex(path => savePathKey(path) === savePathKey(last));
  if (index > 0) paths.unshift(...paths.splice(index, 1));
  return paths;
}

export function levelLabel(level: number | null | undefined) {
  return level === undefined ? '读取等级中…' : level === null ? '等级未知' : `Lv.${level}`;
}

// Only send legacy path keys. No plans, inventory data or template contents leave the webview.
export function legacyScopes() {
  const scopes = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const match = localStorage.key(i)?.match(/^(?:nioh3_build_plans_v2|nioh3_planner_templates_v1|nioh3_cleanup_v1):([A-F0-9]{12})(?::|$)/);
      if (match) scopes.add(match[1]);
    }
  } catch { /* The backend can still detect local backups and ledgers. */ }
  return [...scopes];
}

const retiredIds = new Set(['tpl-ethereal-star2', 'tpl-yasakani-grace-top2', 'tpl-plus-fodder-top3', 'tpl-soulcore-top2']);

export function readTemplates(key: string): WarehouseTemplate[] {
  const data = JSON.parse(localStorage.getItem(key) ?? '[]');
  if (!Array.isArray(data)) throw new Error('模板数据损坏');
  const templates = data.filter(t => !retiredIds.has(t?.id));
  for (const t of templates) {
    const search = t?.filters?.search;
    const valid = search
      ? Array.isArray(search.selectedGraces) && Array.isArray(search.selectedEffects) && typeof search.nameSearch === 'string'
      : !t?.filters && Array.isArray(t?.grace_or_set_any) && Array.isArray(t?.must_effects);
    if (!valid || typeof t.id !== 'string' || typeof t.name !== 'string') throw new Error('模板格式异常');
  }
  return templates;
}

export function importableTemplates(current: WarehouseTemplate[]) {
  const ids = new Set(current.map(t => t.id));
  return readTemplates(templatesKey).filter(t => !ids.has(t.id));
}
