import { lastSavePath, legacyScopes } from './storage/saveSessions';
import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type {
  ApplyStagedRequest,
  ApplyStagedResult,
  BackupMeta,
  CodexPayload,
  CompatibilityReport,
  SaveSnapshot,
  DetectedPaths,
  GameStatusPayload,
  LoadedSnapshotPayload,
  ProfileBinding,
  ProfileChoice,
  RollbackResultPayload,
  SaveChangedEvent,
  ScrollAction,
  ScrollTrial,
  ScrollInspectPayload,
  ScrollPlanRequest,
  ScrollPlanResponse,
  SoulCoreInspectPayload,
  SoulCorePlanRequest,
  SoulCorePlanResponse,
  EquipmentInspectPayload,
  EquipmentGracePlanRequest,
  EquipmentGracePlanResponse,
  StatCapRequest,
  StatCapResponse,
  StatCapTargetOption,
  InventoryItem,
} from './types';

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function diagnostic(event: string) {
  if (isTauriRuntime()) void invoke('diagnostic_event', { event }).catch(() => {});
}

export function previousPanic() {
  return isTauriRuntime() ? invoke<boolean>('previous_panic').catch(() => false) : Promise.resolve(false);
}

async function tracePlanner<T>(event: string, task: Promise<T>, hasRoute?: (result: T) => boolean) {
  diagnostic(event);
  try {
    const result = await task;
    if (hasRoute) diagnostic(hasRoute(result) ? '找到路线' : '未返回路线');
    return result;
  } catch (error) {
    diagnostic(hasRoute ? '规划失败' : '候选读取失败');
    throw error;
  }
}

export async function autoDetectPaths(): Promise<DetectedPaths> {
  if (!isTauriRuntime()) {
    return {
      game_archive_dir: null,
      unpacked_dir: null,
      has_embedded_catalog: false,
      save_candidates: [],
      recovery_backups: [],
    };
  }
  return invoke<DetectedPaths>('auto_detect_paths', { lastPath: lastSavePath() });
}

export function readSlotLevels() {
  return invoke<Record<string, number | null>>('read_slot_levels');
}

export async function getOfflineCodex(): Promise<CodexPayload | null> {
  if (!isTauriRuntime()) return null;
  return invoke<CodexPayload>('get_offline_codex');
}

export async function pickSaveFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>('pick_save_file');
}

export async function pickCatalogDir(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return invoke<string | null>('pick_catalog_dir');
}

export async function loadSnapshot(
  savePath: string,
  catalogDir?: string | null,
  binding?: ProfileBinding,
): Promise<LoadedSnapshotPayload | ProfileChoice> {
  return invoke('load_snapshot', {
    legacyScopes: legacyScopes(), binding: binding ?? null,
    savePath,
    catalogDir: catalogDir ?? null,
  });
}

export async function reloadCurrentSnapshot(): Promise<LoadedSnapshotPayload | ProfileChoice> {
  return invoke('reload_current_snapshot');
}

export async function closeSessionBackend(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('close_session');
}

export async function checkGameStatus(): Promise<GameStatusPayload> {
  if (!isTauriRuntime()) {
    return {
      nioh3_running: false,
      is_live_steam_save: false,
      current_save_path: null,
      watch_enabled: false,
    };
  }
  return invoke<GameStatusPayload>('check_game_status');
}

export async function toggleWatchSave(enabled: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return enabled;
  return invoke<boolean>('toggle_watch_save', { enabled });
}

export async function applyStagedEdits(request: ApplyStagedRequest): Promise<ApplyStagedResult> {
  return invoke<ApplyStagedResult>('apply_staged_edits', { request });
}

export async function listSaveBackups(): Promise<BackupMeta[]> {
  if (!isTauriRuntime()) return [];
  return invoke<BackupMeta[]>('list_save_backups');
}

export async function rollbackSaveBackup(backupId: string, saveScope: string, expectedSha: string): Promise<RollbackResultPayload> {
  return invoke<RollbackResultPayload>('rollback_save_backup', { backupId, saveScope, expectedSha });
}

export async function listenSaveChanged(
  handler: (ev: SaveChangedEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<SaveChangedEvent>('save-file-changed', (event) => {
    handler(event.payload);
  });
}

export async function inspectScrollPlanner(
  item: InventoryItem,
): Promise<ScrollInspectPayload> {
  if (!isTauriRuntime()) {
    throw new Error('绘卷洗词条规划需要桌面端运行环境。');
  }
  return tracePlanner('打开绘卷观星', invoke<ScrollInspectPayload>('inspect_scroll_planner', { item }));
}

export async function previewScrollRound(
  item: InventoryItem,
  actions: ScrollAction[],
  protectedSlots: number[],
) {
  return invoke<ScrollTrial>('preview_scroll_round_cmd', { item, actions, protectedSlots });
}

export async function planScrollRoute(
  item: InventoryItem,
  request: ScrollPlanRequest,
): Promise<ScrollPlanResponse> {
  if (!isTauriRuntime()) {
    throw new Error('绘卷洗词条规划需要桌面端运行环境。');
  }
  return tracePlanner('计算绘卷路线',
    invoke<ScrollPlanResponse>('plan_scroll_route_cmd', { item, request }),
    result => result.routes.length > 0);
}

export async function cancelScrollPlan(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_scroll_plan');
}

export async function inspectSoulCorePlanner(
  item: InventoryItem,
): Promise<SoulCoreInspectPayload> {
  if (!isTauriRuntime()) {
    throw new Error('魂核洗词条规划需要桌面端运行环境。');
  }
  return tracePlanner('打开魂核观星', invoke<SoulCoreInspectPayload>('inspect_soul_core_planner', { item }));
}

export async function planSoulCoreRoute(
  item: InventoryItem,
  request: SoulCorePlanRequest,
): Promise<SoulCorePlanResponse> {
  if (!isTauriRuntime()) {
    throw new Error('魂核洗词条规划需要桌面端运行环境。');
  }
  return tracePlanner('计算魂核路线',
    invoke<SoulCorePlanResponse>('plan_soul_core_route_cmd', { item, request }),
    result => result.routes.length > 0);
}

export async function cancelSoulCorePlan(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_soul_core_plan');
}

export async function inspectEquipmentPlanner(
  item: InventoryItem,
): Promise<EquipmentInspectPayload> {
  if (!isTauriRuntime()) {
    throw new Error('装备洗词条规划需要桌面端运行环境。');
  }
  return tracePlanner('打开装备观星', invoke<EquipmentInspectPayload>('inspect_equipment_planner', { item }));
}

export async function planEquipmentGraceRoute(
  item: InventoryItem,
  request: EquipmentGracePlanRequest,
): Promise<EquipmentGracePlanResponse> {
  if (!isTauriRuntime()) {
    throw new Error('装备洗词条规划需要桌面端运行环境。');
  }
  return tracePlanner('计算装备恩宠路线',
    invoke<EquipmentGracePlanResponse>('plan_equipment_grace_route_cmd', { item, request }),
    result => result.moves.length > 0);
}

export async function cancelEquipmentPlan(): Promise<void> {
  if (!isTauriRuntime()) return;
  await invoke('cancel_equipment_plan');
}

export async function listStatCapTargets(): Promise<StatCapTargetOption[]> {
  if (!isTauriRuntime()) return [];
  return invoke<StatCapTargetOption[]>('list_stat_cap_targets_cmd');
}

export async function solveStatCapBuild(
  request: StatCapRequest,
): Promise<StatCapResponse> {
  if (!isTauriRuntime()) {
    throw new Error('单属性极限配装需要桌面端运行环境。');
  }
  return invoke<StatCapResponse>('solve_stat_cap_build_cmd', { request });
}

export function refreshCompatibility() {
  return invoke<{
    message: string;
    session: { scope: string; snapshot: SaveSnapshot; compatibility: CompatibilityReport } | null;
  }>('refresh_compatibility');
}

export async function buildTemperLimits() {
  if (!isTauriRuntime()) return {};
  return invoke<Record<string, number>>('build_temper_limits');
}
