import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import appIconDarkUrl from './assets/app-icon-dark.png';
import appIconLightUrl from './assets/app-icon-light.png';
import {
  Activity,
  BookOpen,
  FolderOpen,
  History,
  Home,
  Layers,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Swords,
  Undo2,
} from 'lucide-react';
import { SaveSessionDialog, SaveTarget, saveKind, type SessionAction } from './components/SaveSessionDialog';
import { lastSavePath, startupPaths, rememberSave, saveCandidates, savePathKey, levelLabel, templatesKey, readTemplates, importableTemplates } from './storage/saveSessions';
import { Dialog } from './components/Dialog';
import { CompatibilityBadge } from './components/CompatibilityBadge';
import { DesktopUpdates } from './components/DesktopUpdates';
import { nativeCapacity, NATIVE_SET_LIMIT, type BuildLibrary } from './storage/builds';
import {
  applyStagedEdits,
  autoDetectPaths,
  checkGameStatus,
  closeSessionBackend,
  getOfflineCodex,
  listenSaveChanged,
  loadSnapshot,
  isTauriRuntime,
  pickSaveFile,
  readSlotLevels,
  reloadCurrentSnapshot,
  refreshCompatibility,
  rollbackSaveBackup,
  toggleWatchSave,
} from './api';
import { BuildWorkshopView } from './components/BuildWorkshopView';
import { CodexView } from './components/CodexView';
import { CommandPalette, type CommandItem } from './components/CommandPalette';
import type { WarehouseTemplate } from './components/warehouseFilters';
import { QuickCleanupDialog } from './components/QuickCleanupDialog';
import { bulkUnlockProtection, cleanupReferences } from './storage/cleanup';
import { WarehouseView } from './components/WarehouseView';
import {
  applyResolvedTheme,
  readThemePreference,
  resolveTheme,
  saveThemePreference,
  subscribeSystemTheme,
  type ResolvedTheme,
  type ThemePreference,
} from './storage/theme';
import type {
  BackupMeta,
  CodexPayload,
  DetectedPaths,
  GameStatusPayload,
  InventoryItem,
  LoadedSnapshotPayload,
  NativeEdit,
  ProfileBinding,
  StagedLock,
  SaveChangedEvent,
  SnapshotStats,
  TemplateScope,
  TransferDirection,
} from './types';

type PageId = 'workbench' | 'warehouse' | 'builds' | 'codex';

const nativeLabels = { create: '新增', overwrite: '覆盖', rename: '重命名' };
const isMacPlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);

function formatTimeMs(ms: number): string {
  try {
    return new Date(ms).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return String(ms);
  }
}

function formatBackupReason(reason: string): string {
  if (reason === 'rule_lock') return '规则批量锁定';
  if (reason === 'manual_toggle') return '锁定/解锁变更';
  if (reason === 'transfer_to_storehouse') return '批量移入仓库';
  if (reason === 'transfer_to_backpack') return '批量移入背包';
  if (reason === 'transfer_batch') return '仓库/背包批量转移';
  if (reason === 'delete_native_set') return '删除原生战斗准备';
  if (reason === 'staged_batch') return '统一写入（混合变更）';
  if (reason === 'pre_rollback') return '回滚前保护快照';
  return reason;
}

export default function App() {
  const [page, setPage] = useState<PageId>('workbench');
  const [detected, setDetected] = useState<DetectedPaths | null>(null);
  const [offlineCodex, setOfflineCodex] = useState<CodexPayload | null>(null);
  const [payload, setPayload] = useState<LoadedSnapshotPayload | null>(null);
  const [sessionAction, setSessionAction] = useState<SessionAction | null>(null);
  const candidates = useMemo(() => saveCandidates(detected?.save_candidates ?? []), [detected]);
  const [slotLevels, setSlotLevels] = useState<Record<string, number | null> | null>(null);
  const currentKey = savePathKey(payload?.save_path);
  const currentSlot = candidates.find(c => savePathKey(c.path) === currentKey);
  const recoveryBackups = !payload || (payload.read_only_reason && !payload.backups.length)
    ? detected?.recovery_backups ?? [] : [];
  const [legacyTemplates, setLegacyTemplates] = useState<WarehouseTemplate[]>([]);
  const [templatesInvalid, setTemplatesInvalid] = useState(false);
  const saveScope = payload?.save_scope;
  const templateKey = saveScope ? `${templatesKey}:${saveScope}` : templatesKey;
  const [templates, setTemplates] = useState<WarehouseTemplate[]>([]);
  const [scope, setScope] = useState<TemplateScope>('equipment');
  const [loadingMessage, setLoadingMessage] = useState('');
  const loading = Boolean(loadingMessage);
  const loadingDialogRef = useRef<HTMLDialogElement>(null);
  const isMountedRef = useRef(true);
  const startupStartedRef = useRef(false);
  const [startupReady, setStartupReady] = useState(false);
  const [checkingCompatibility, setCheckingCompatibility] = useState(false);
  const [compatibilityMessage, setCompatibilityMessage] = useState('');
  const [warnedBuild, setWarnedBuild] = useState<string>();
  const checkCompatibility = useCallback(async () => {
    setCheckingCompatibility(true);
    try {
      const { session, message } = await refreshCompatibility();
      setCompatibilityMessage(message);
      if (session) setPayload(prev => {
        if (!prev || prev.save_scope !== session.scope ||
            prev.snapshot.fingerprint_sha256 !== session.snapshot.fingerprint_sha256 ||
            prev.compatibility.revision > session.compatibility.revision) return prev;
        return { ...prev, snapshot: session.snapshot, compatibility: session.compatibility,
          read_only_reason: session.compatibility.reason };
      });
    } catch {
      setCompatibilityMessage('读取失败，继续使用本地配置');
    } finally {
      setCheckingCompatibility(false);
    }
  }, []);
  const [pendingDraft, setPendingDraft] = useState(false);
  const [workshopSessionToken, setWorkshopSessionToken] = useState(0);
  const [workshopSession, setWorkshopSession] = useState<{
    token: number;
    scope: string | undefined;
    library: BuildLibrary;
  } | null>(null);
  const [saveError, setSaveError] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [themePreference, setThemePreference] = useState<ThemePreference>(readThemePreference);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveTheme(readThemePreference()),
  );
  const [watchEnabled, setWatchEnabled] = useState(true);
  const [externalChange, setExternalChange] = useState<SaveChangedEvent | null>(null);

  // Local staged edits (zero disk writes until user clicks 「写入存档」!)
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [codexGraceFilter, setCodexGraceFilter] = useState<{ name: string; token: number } | null>(null);
  const [codexEnhancedArtFilter, setCodexEnhancedArtFilter] = useState<{
    weaponCategory: string;
    style: 'samurai' | 'ninja';
    artName: string;
    token: number;
  } | null>(null);
  const [stagedLocks, setStagedLocks] = useState<Record<number, StagedLock>>({});
  const [stagedTransfers, setStagedTransfers] = useState<Record<number, TransferDirection>>({});
  const [nativeEdits, setNativeEdits] = useState<NativeEdit[]>([]);
  const [stagedDeleteNativeSets, setStagedDeleteNativeSets] = useState<number[]>([]);

  // Unified Commit Dialog state
  const [showAllChanges, setShowAllChanges] = useState(false);
  const [commitDialogOpen, setCommitDialogOpen] = useState(false);
  const [commitGameStatus, setCommitGameStatus] = useState<GameStatusPayload | null>(null);
  const commitDialogRef = useRef<HTMLDialogElement>(null);

  // Rollback confirmation dialog state
  const [rollbackTarget, setRollbackTarget] = useState<BackupMeta | null>(null);
  const [rollbackGameStatus, setRollbackGameStatus] = useState<GameStatusPayload | null>(null);
  const rollbackDialogRef = useRef<HTMLDialogElement>(null);

  const updateThemePreference = useCallback((next: ThemePreference) => {
    setThemePreference(next);
    saveThemePreference(next);
    const resolved = resolveTheme(next);
    setResolvedTheme(resolved);
    applyResolvedTheme(resolved);
  }, []);

  useEffect(() => {
    const resolved = resolveTheme(themePreference);
    setResolvedTheme(resolved);
    applyResolvedTheme(resolved);
    if (themePreference !== 'system') return;
    return subscribeSystemTheme((nextResolved) => {
      setResolvedTheme(nextResolved);
      applyResolvedTheme(nextResolved);
    });
  }, [themePreference]);

  useLayoutEffect(() => {
    if (!loading) return;
    const dialog = loadingDialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, [loading]);

  useEffect(() => {
    if (!notice || notice.error) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!loading && !document.querySelector('dialog[open]:not(.command-palette-dialog)')) setCommandOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [loading]);

  const clearStagedEdits = useCallback(() => {
    setCleanupOpen(false);
    setStagedLocks({});
    setStagedTransfers({});
    setStagedDeleteNativeSets([]);
    setNativeEdits([]);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    setRollbackTarget(null);
    setCommitDialogOpen(false);
    setTemplates([]);
    setLegacyTemplates([]);
    setTemplatesInvalid(false);
    let current: WarehouseTemplate[];
    try {
      current = readTemplates(templateKey);
      setTemplates(current);
    } catch {
      setTemplatesInvalid(true);
      setNotice({ text: '当前模板无法读取，已保留原数据并暂停保存模板。', error: true });
      return;
    }
    if (saveScope) {
      try {
        setLegacyTemplates(importableTemplates(current));
      } catch {
        setNotice({ text: '旧版模板无法读取，原数据已保留。', error: true });
      }
    }
  }, [saveScope, templateKey]);

  // Do not clear the old session until the backend has accepted the new one.
  const openSave = useCallback(async function open(path: string, mode: 'auto' | 'open' | 'reload', binding?: ProfileBinding) {
    setSessionAction(null);
    setLoadingMessage('正在加载存档…');
    setNotice(null);
    try {
      const res = mode === 'reload' && !binding ? await reloadCurrentSnapshot() : await loadSnapshot(path, null, binding);
      if (!isMountedRef.current) return;
      if ('profiles' in res) {
        if (mode === 'auto') {
          getOfflineCodex().then(codex => {
            if (isMountedRef.current) setOfflineCodex(codex);
          }).catch(() => {});
        }
        setSessionAction({
          kind: 'profile', choice: res,
          select: scope => void open(path, mode, { scope, fingerprint: res.fingerprint }),
        });
        return;
      }
      rememberSave(res);
      clearStagedEdits();
      setWorkshopSessionToken((t) => t + 1);
      setWorkshopSession(null);
      setPendingDraft(false);
      setSaveError('');
      setExternalChange(null);
      setPayload(res);
      setOfflineCodex(res.codex);
      if (mode !== 'reload') {
        setPage('warehouse');
        setScope('equipment');
        setCodexGraceFilter(null);
      }
      const label = saveKind(res.is_live_steam_save, res.is_backup_copy);
      if (!res.read_only_reason) setNotice({
        text: `${mode === 'auto' ? '已自动加载' : mode === 'reload' ? '已刷新' : '已加载'}${label} · ${res.snapshot.stats.total_items} 件物品`,
      });
    } catch (e) {
      if (mode === 'auto' && !binding) throw e;
      setNotice({ text: `未切换存档，${String(e)}`, error: true });
    } finally {
      if (isMountedRef.current) setLoadingMessage('');
    }
  }, [clearStagedEdits]);

  useEffect(() => {
    if (startupStartedRef.current) return;
    startupStartedRef.current = true;
    if (isTauriRuntime()) setLoadingMessage('正在检测存档…');
    void (async () => {
      const paths = await autoDetectPaths().catch(() => null);
      if (!isMountedRef.current) return;
      setDetected(paths);
      if (isTauriRuntime()) {
        const last = lastSavePath();
        const ordered = startupPaths(last, paths?.save_candidates ?? []);
        let failure = '';
        for (const path of ordered) {
          try {
            await openSave(path, 'auto');
            if (failure) setNotice({ text: `原存档读取失败，请核对当前文件及读写状态：${path}`, error: true });
            return;
          } catch (e) {
            failure = String(e);
          }
        }
        if (failure || !paths) setNotice({ text: `自动读档失败，可手动选择存档。 ${failure}`, error: true });
      }
      const codex = await getOfflineCodex().catch(() => null);
      if (isMountedRef.current) setOfflineCodex(codex);
    })().finally(() => {
      if (isMountedRef.current) {
        setLoadingMessage('');
        setStartupReady(true);
        if (isTauriRuntime()) void checkCompatibility();
      }
    });
  }, [openSave, checkCompatibility]);

  useEffect(() => {
    if (!startupReady || !candidates.some(c => savePathKey(c.path) !== currentKey)) return;
    let cancelled = false;
    setSlotLevels(null);
    readSlotLevels().catch(() => ({})).then(levels => {
      if (!cancelled) setSlotLevels(levels);
    });
    return () => { cancelled = true; };
  }, [startupReady, candidates, currentKey]);

  const onSaveChanged = useEffectEvent((ev: SaveChangedEvent) => {
    if (ev.path !== payload?.save_path) return;
    const changed = ev.sha256 !== payload.snapshot.fingerprint_sha256;
    setExternalChange(changed ? ev : null);
    if (changed) {
      setCommitDialogOpen(false);
      setRollbackTarget(null);
      setCleanupOpen(false);
    }
  });

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    listenSaveChanged(ev => { if (!disposed) onSaveChanged(ev); })
      .then(fn => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        if (!disposed) setNotice({ text: '存档监测连接失败，请手动刷新存档。', error: true });
      });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const dlg = rollbackDialogRef.current;
    if (!dlg) return;
    if (rollbackTarget && !dlg.open) {
      dlg.showModal();
      checkGameStatus().then(setRollbackGameStatus).catch(() => {});
    }
    if (!rollbackTarget && dlg.open) dlg.close();
  }, [rollbackTarget]);

  useEffect(() => {
    const dlg = commitDialogRef.current;
    if (!dlg) return;
    if (commitDialogOpen && !dlg.open) {
      setShowAllChanges(false);
      dlg.showModal();
      checkGameStatus().then(setCommitGameStatus).catch(() => {});
    }
    if (!commitDialogOpen && dlg.open) dlg.close();
  }, [commitDialogOpen]);

  const handleTemplatesChange = useCallback((next: WarehouseTemplate[]) => {
    if (templatesInvalid) {
      setNotice({ text: '模板损坏，已阻止覆盖，请先恢复原数据。', error: true });
      return false;
    }
    try {
      localStorage.setItem(templateKey, JSON.stringify(next));
      setTemplates(next);
      return true;
    } catch {
      setNotice({ text: '模板保存失败，请检查本地存储空间。', error: true });
      return false;
    }
  }, [templateKey, templatesInvalid]);

  // Original items lookup by uid
  const originalByUid = useMemo(() => {
    const m = new Map<number, InventoryItem>();
    for (const it of payload?.snapshot.items ?? []) {
      if (it.location !== 'scrolls') m.set(it.uid, it);
    }
    return m;
  }, [payload]);

  // Projected effective items & stats incorporating local staged edits
  const effectiveItems = useMemo<InventoryItem[]>(() => {
    const base = payload?.snapshot.items ?? [];
    if (Object.keys(stagedLocks).length === 0 && Object.keys(stagedTransfers).length === 0) {
      return base;
    }
    return base.map((it) => {
      if (it.location === 'scrolls') return it;
      const lockOverride = stagedLocks[it.uid];
      const txOverride = stagedTransfers[it.uid];
      if (lockOverride === undefined && txOverride === undefined) return it;
      const nextLoc =
        txOverride === 'to_storehouse'
          ? 'storehouse'
          : txOverride === 'to_backpack'
            ? 'backpack'
            : it.location;
      return {
        ...it,
        locked: lockOverride?.locked ?? it.locked,
        location: nextLoc,
      };
    });
  }, [payload, stagedLocks, stagedTransfers]);

  const effectiveStats = useMemo<SnapshotStats | null>(() => {
    const base = payload?.snapshot.stats;
    if (!base) return null;
    if (Object.keys(stagedLocks).length === 0 && Object.keys(stagedTransfers).length === 0) {
      return base;
    }
    let backpack_equipment = 0;
    let backpack_soul_cores = 0;
    let storehouse_equipment = 0;
    let locked_count = 0;
    for (const it of effectiveItems) {
      if (it.locked) locked_count++;
      if (it.location === 'backpack') {
        if (it.kind === 'soul_core') backpack_soul_cores++;
        else backpack_equipment++;
      } else if (it.location === 'storehouse') {
        storehouse_equipment++;
      }
    }
    return {
      ...base,
      backpack_equipment,
      backpack_soul_cores,
      storehouse_equipment,
      locked_count,
    };
  }, [payload, effectiveItems, stagedLocks, stagedTransfers]);

  // Detailed lists of pending staged edits for UI & unified commit
  const stagedLockDetails = useMemo(() => {
    const out: { item: InventoryItem; setLocked: boolean }[] = [];
    for (const [uidStr, { locked: setLocked }] of Object.entries(stagedLocks)) {
      const orig = originalByUid.get(Number(uidStr));
      if (orig && orig.locked !== setLocked) {
        out.push({ item: orig, setLocked });
      }
    }
    return out;
  }, [stagedLocks, originalByUid]);

  const stagedTransferDetails = useMemo(() => {
    const out: { item: InventoryItem; direction: TransferDirection }[] = [];
    for (const [uidStr, direction] of Object.entries(stagedTransfers)) {
      const orig = originalByUid.get(Number(uidStr));
      if (!orig) continue;
      if (
        (direction === 'to_storehouse' && orig.location === 'backpack') ||
        (direction === 'to_backpack' && orig.location === 'storehouse')
      ) {
        out.push({ item: orig, direction });
      }
    }
    return out;
  }, [stagedTransfers, originalByUid]);

  const stagedUnlocks = useMemo(() => new Set(
    stagedLockDetails.filter(d => !d.setLocked).map(d => d.item.uid),
  ), [stagedLockDetails]);

  const stagedUidSet = useMemo(() => {
    const s = new Set<number>();
    for (const d of stagedLockDetails) s.add(d.item.uid);
    for (const d of stagedTransferDetails) s.add(d.item.uid);
    return s;
  }, [stagedLockDetails, stagedTransferDetails]);

  const stagedDeleteNativeSetDetails = useMemo(() => {
    const sets = payload?.snapshot.native_sets ?? [];
    return stagedDeleteNativeSets
      .map((idx) => sets.find((s) => s.index === idx))
      .filter((s): s is NonNullable<typeof s> => Boolean(s));
  }, [stagedDeleteNativeSets, payload?.snapshot.native_sets]);

  const stagedDeleteNativeSetSet = useMemo(
    () => new Set(stagedDeleteNativeSets),
    [stagedDeleteNativeSets],
  );

  const capacity = nativeCapacity(payload?.snapshot.native_sets.length ?? 0,
    payload?.snapshot.native_empty_slots ?? [], stagedDeleteNativeSetSet, nativeEdits);
  const nativeCount = capacity.count;
  const nativeSummary = (['create', 'overwrite', 'rename'] as const).flatMap((action) => {
    const count = nativeEdits.filter((edit) => edit.action === action).length;
    return count ? [`${nativeLabels[action]}战斗准备 ${count} 套`] : [];
  }).join(' · ');

  const pendingTotal =
    stagedLockDetails.length + stagedTransferDetails.length + stagedDeleteNativeSetDetails.length + nativeEdits.length;

  const handleToggleDeleteNativeSet = useCallback((setIndex: number) => {
    if (!payload?.snapshot.capabilities.native_set_write_enabled || nativeEdits.some(edit => edit.index === setIndex)) return;
    setStagedDeleteNativeSets((prev) =>
      prev.includes(setIndex) ? prev.filter((i) => i !== setIndex) : [...prev, setIndex],
    );
  }, [nativeEdits, payload]);

  // Local staging handlers (instant, zero disk writes!)
  const handleStageLocks = useCallback(
    (targets: InventoryItem[], setLocked: boolean, bulk = false, workshop?: string) => {
      if (!payload?.snapshot.capabilities.write_lock_enabled) return;
      const batch = !setLocked && (bulk || targets.length > 1 || stagedUnlocks.size > 0);
      const refs = setLocked ? null : cleanupReferences(payload.save_scope, nativeEdits);
      if ((!setLocked && !refs) || (batch && !payload.snapshot.capabilities.bulk_unlock_enabled)) {
        setNotice({ text: '当前存档不可批量解锁或无法核对本地配装。', error: true });
        return;
      }
      const next = { ...stagedLocks };
      let skipped = 0;
      for (const it of targets) {
        const orig = originalByUid.get(it.uid);
        if (!orig || orig.has_unknown_fields || it.location === 'scrolls') continue;
        if (orig.locked === setLocked) delete next[it.uid];
        else if (refs && bulkUnlockProtection(orig, refs)) skipped++;
        else next[it.uid] = { locked: setLocked, workshop, bulk: batch };
      }
      if (refs && [...stagedUnlocks].some(uid => {
        const item = originalByUid.get(uid);
        return item && bulkUnlockProtection(item, refs);
      })) {
        setNotice({ text: '暂存的解锁物品已被配装引用，请撤销后重新选择。', error: true });
        return;
      }
      setStagedLocks(next);
      if (skipped) setNotice({ text: `已跳过 ${skipped} 件使用中或被配装引用的物品。` });
    },
    [originalByUid, payload, stagedLocks, stagedUnlocks, nativeEdits],
  );

  const stageCleanup = (lock: InventoryItem[], unlock: InventoryItem[]) => {
    if (!payload?.snapshot.capabilities.write_lock_enabled || externalChange) return;
    const next = { ...stagedLocks };
    for (const item of lock) {
      const orig = originalByUid.get(item.uid);
      if (!orig || orig.has_unknown_fields || orig.location === 'scrolls') continue;
      if (orig.locked) delete next[item.uid];
      else next[item.uid] = { locked: true, cleanup: true };
    }
    for (const item of unlock) {
      const orig = originalByUid.get(item.uid);
      if (!orig || orig.has_unknown_fields || orig.location === 'scrolls') continue;
      if (!orig.locked) delete next[item.uid];
      else next[item.uid] = { locked: false, cleanup: true };
    }
    setStagedLocks(next);
    setNotice({ text: `快速清理已暂存锁定 ${lock.length} 件、解锁 ${unlock.length} 件。确认写入后生效。` });
  };

  const handleStageTransfers = useCallback(
    (targets: InventoryItem[], direction: TransferDirection) => {
      if (!payload?.snapshot.capabilities.transfer_enabled) return;
      setStagedTransfers((prev) => {
        const next = { ...prev };
        for (const it of targets) {
          if (it.has_unknown_fields || it.kind === 'soul_core' || it.kind === 'scroll') continue;
          if (it.equipped_samurai_slot || it.equipped_ninja_slot || it.equipped_onmyo_seat) continue;
          const orig = originalByUid.get(it.uid);
          if (!orig) continue;
          const matchesOriginal =
            (direction === 'to_storehouse' && orig.location === 'storehouse') ||
            (direction === 'to_backpack' && orig.location === 'backpack');
          if (matchesOriginal) {
            delete next[it.uid];
          } else {
            next[it.uid] = direction;
          }
        }
        return next;
      });
    },
    [originalByUid, payload],
  );

  const requestSessionChange = useCallback((action: () => void, path?: string) => {
    if (!pendingTotal) return action();
    setSessionAction({ kind: 'discard', path, action: () => {
      setSessionAction(null);
      action();
    } });
  }, [pendingTotal]);

  const handleLoadCandidate = useCallback((path: string) => {
    requestSessionChange(() => void openSave(path, 'open'), path);
  }, [openSave, requestSessionChange]);

  const handleReloadCurrent = useCallback(() => {
    const path = payload?.save_path;
    if (path) requestSessionChange(() => void openSave(path, 'reload'), path);
  }, [openSave, requestSessionChange, payload?.save_path]);

  const handlePickAndLoad = useCallback(async () => {
    try {
      const picked = await pickSaveFile();
      if (picked) handleLoadCandidate(picked);
    } catch (e) {
      setNotice({ text: String(e), error: true });
    }
  }, [handleLoadCandidate]);

  const handleCloseSession = () => requestSessionChange(async () => {
    setLoadingMessage('正在关闭存档…');
    try {
      await closeSessionBackend();
      clearStagedEdits();
      setWorkshopSessionToken((t) => t + 1);
      setWorkshopSession(null);
      setPendingDraft(false);
      setPayload(null);
      setExternalChange(null);
      setPage('workbench');
      await autoDetectPaths().then(setDetected).catch(() => {});
      setNotice({ text: '已关闭当前存档快照，热监测已停止。' });
    } catch (e) {
      setNotice({ text: String(e), error: true });
    } finally {
      setLoadingMessage('');
    }
  });

  const handleToggleWatch = useCallback(async () => {
    const next = !watchEnabled;
    const actual = await toggleWatchSave(next).catch(() => null);
    if (actual == null) {
      setNotice({ text: '切换存档监测失败，请重试。', error: true });
      return;
    }
    setWatchEnabled(actual);
    setNotice({ text: actual ? '已开启存档热监测（游戏参拜/存盘后自动提示刷新）。' : '已暂停存档热监测。' });
  }, [watchEnabled]);

  const snap = payload?.snapshot ?? null;
  const loaded = Boolean(payload?.save_path);
  const ready = Boolean(loaded && !externalChange);
  const canWriteLock = ready && !!snap?.capabilities.write_lock_enabled;
  const canTransfer = ready && !!snap?.capabilities.transfer_enabled;
  const canNative = ready && !!snap?.capabilities.native_set_write_enabled;
  const canRollback = ready && !payload?.compatibility.disabled.rollback;
  const canCommit = ready && (!stagedLockDetails.length || canWriteLock)
    && (!stagedTransferDetails.length || canTransfer)
    && (!(nativeEdits.length || stagedDeleteNativeSetDetails.length) || canNative);
  const planDisabledReason = (kind: InventoryItem['kind'] | 'equipment') =>
    payload?.compatibility.disabled[kind === 'soul_core' || kind === 'scroll' ? kind : 'equipment'];
  const canPlan = (kind: InventoryItem['kind'] | 'equipment') => loaded && !planDisabledReason(kind);
  const buildKey = payload?.compatibility.build ?? 'unknown';
  const compatibilityWarning = payload && !payload.compatibility.verified && warnedBuild !== buildKey && (
    <div className="warning-box">当前游戏版本尚未完成实机验证。首次写入前，建议另存一份完整存档备份。</div>
  );

  const handleConfirmCommitStaged = useCallback(async () => {
    if (!canCommit || !payload?.snapshot || pendingTotal === 0) return;
    setLoadingMessage('正在写入存档…');
    setSaveError('');
    setNotice(null);
    try {
      const cleanup = stagedLockDetails.filter(d => stagedLocks[d.item.uid].cleanup);
      // Re-read local drafts here in case a plan changed after staging.
      const unlocks = stagedLockDetails.filter(d => !d.setLocked);
      const bulkUnlock = unlocks.length > 1 || unlocks.some(({ item }) => {
        const op = stagedLocks[item.uid];
        return op.bulk || op.cleanup;
      });
      if (unlocks.length) {
        const refs = cleanupReferences(payload.save_scope, nativeEdits);
        if (!refs || unlocks.some(d => bulkUnlockProtection(d.item, refs))) {
          setSaveError('无法核对配装或解锁目标已被引用，请撤销后重新选择。');
          return;
        }
      }
      const res = await applyStagedEdits({
        bulk_unlock: bulkUnlock,
        cleanup_uids: cleanup.map(d => d.item.uid),
        save_scope: payload.save_scope,
        workshop_locks: Object.fromEntries(Object.entries(stagedLocks)
          .flatMap(([uid, lock]) => lock.workshop !== undefined ? [[uid, lock.workshop]] : [])),
        lock_ops: stagedLockDetails.map((d) => ({
          uid: d.item.uid,
          inv_index: d.item.inv_index,
          set_locked: d.setLocked,
        })),
        transfer_ops: stagedTransferDetails.map((d) => ({
          uid: d.item.uid,
          inv_index: d.item.inv_index,
          direction: d.direction,
        })),
        native_edits: nativeEdits,
        delete_native_set_indices: stagedDeleteNativeSetDetails.map((s) => s.index),
        expected_fingerprint_sha256: payload.snapshot.fingerprint_sha256,
      });
      setWarnedBuild(buildKey);
      setPayload((prev) =>
        prev
          ? {
              ...prev,
              snapshot: res.snapshot,
              compatibility: res.compatibility,
              read_only_reason: res.compatibility.reason,
              ledger: res.ledger,
              backups: res.backups,
            }
          : prev,
      );
      clearStagedEdits();
      setExternalChange(null);
      setCommitDialogOpen(false);
      const parts: string[] = [];
      if (res.lock_changes.length > 0) parts.push(`锁定/解锁 ${res.lock_changes.length} 件`);
      if (res.transfer_changes.length > 0) parts.push(`转移 ${res.transfer_changes.length} 件`);
      if (nativeSummary) parts.push(nativeSummary);
      if (res.deleted_native_sets.length > 0) parts.push(`删除战斗准备 ${res.deleted_native_sets.length} 套`);
      if (!res.profile_saved) {
        setNotice({ text: '存档已写入，角色记录保存失败。下次打开时请确认所属角色。', error: true });
        return;
      }
      if (!res.ledger_saved) {
        setNotice({ text: '存档已写入并校验，但本地锁定记录保存失败。', error: true });
        return;
      }
      setNotice({
        text: `已统一写入存档：${parts.join('、')}（校验和 0x${res.old_checksum.toString(16)} → 0x${res.new_checksum.toString(16)}，写前备份已保存）。请在游戏中重载核对。`,
      });
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setLoadingMessage('');
    }
  }, [canCommit, buildKey, payload, pendingTotal, stagedLocks, stagedLockDetails, stagedTransferDetails, stagedDeleteNativeSetDetails, nativeEdits, nativeSummary, clearStagedEdits]);

  const handleConfirmRollback = useCallback(async () => {
    if (!canRollback || !rollbackTarget || !payload) return;
    setLoadingMessage('正在回滚备份…');
    setSaveError('');
    setNotice(null);
    try {
      const res = await rollbackSaveBackup(rollbackTarget.id, payload.save_scope, payload.snapshot.fingerprint_sha256);
      setWarnedBuild(buildKey);
      setPayload((prev) =>
        prev
          ? {
              ...prev,
              snapshot: res.snapshot,
              compatibility: res.compatibility,
              read_only_reason: res.compatibility.reason,
              ledger: res.ledger,
              backups: res.backups,
            }
          : prev,
      );
      clearStagedEdits();
      setExternalChange(null);
      setRollbackTarget(null);
      if (!res.profile_saved) {
        setNotice({ text: '已回滚，角色记录保存失败。下次打开时请确认所属角色。', error: true });
        return;
      }
      setNotice({
        text: `已一键回滚至备份 ${res.outcome.restored_backup_id}（回滚前原文件已另存保护快照 ${res.outcome.pre_rollback_backup_id}）。`,
      });
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setLoadingMessage('');
    }
  }, [canRollback, buildKey, rollbackTarget, payload, clearStagedEdits]);

  const stagedSummaryText = useMemo(
    () =>
      [
        stagedLockDetails.length > 0 ? `锁定/解锁 ${stagedLockDetails.length} 件` : null,
        stagedTransferDetails.length > 0 ? `背包/仓库转移 ${stagedTransferDetails.length} 件` : null,
        nativeSummary,
        stagedDeleteNativeSetDetails.length > 0 ? `删除战斗准备 ${stagedDeleteNativeSetDetails.length} 套` : null,
      ]
        .filter(Boolean)
        .join(' · '),
    [stagedLockDetails.length, stagedTransferDetails.length, nativeSummary, stagedDeleteNativeSetDetails.length],
  );

  const commands = useMemo<CommandItem[]>(
    () => [
      { id: 'nav-workbench', label: '前往：工作台', hint: '导入与滚动备份回滚', action: () => setPage('workbench') },
      { id: 'nav-warehouse', label: '前往：仓库清理', hint: '筛选 / 锁定 / 转移', action: () => setPage('warehouse') },
      { id: 'nav-builds', label: '前往：配装工坊', hint: '原生战斗准备', action: () => setPage('builds') },
      { id: 'nav-codex', label: '前往：图鉴与规则', hint: '套装与词条词典', action: () => setPage('codex') },
      ...(snap
        ? [
            { id: 'act-cleanup', label: '打开：快速清理', hint: '饰品 / 装备 / 魂核去重', action: () => { setPage('warehouse'); setCleanupOpen(true); } },
            { id: 'scope-equip', label: '仓库切换：装备', hint: `${snap.stats.backpack_equipment + snap.stats.storehouse_equipment} 件`, action: () => { setPage('warehouse'); setScope('equipment'); } },
            { id: 'scope-core', label: '仓库切换：魂核', hint: `${snap.stats.backpack_soul_cores} 件`, action: () => { setPage('warehouse'); setScope('soul_cores'); } },
            { id: 'scope-scroll', label: '仓库切换：绘卷', hint: `${snap.stats.scrolls} 件`, action: () => { setPage('warehouse'); setScope('scrolls'); } },
          ]
        : []),
      ...(snap && pendingTotal > 0 && canCommit
        ? [{ id: 'act-commit', label: `写入存档 (${pendingTotal})`, hint: stagedSummaryText, action: () => { setSaveError(''); setCommitDialogOpen(true); } }]
        : []),
      ...(isTauriRuntime()
        ? [{ id: 'act-open', label: '导入存档 (.BIN)', hint: '选择文件', action: () => void handlePickAndLoad() }]
        : []),
      ...(payload?.save_path
        ? [{ id: 'act-reload', label: '重新读取当前存档', hint: '刷新快照', action: () => void handleReloadCurrent() }]
        : []),
      { id: 'theme-system', label: '外观：跟随系统（自动）', action: () => updateThemePreference('system') },
      { id: 'theme-light', label: '外观：浅色模式', action: () => updateThemePreference('light') },
      { id: 'theme-dark', label: '外观：深色模式', action: () => updateThemePreference('dark') },
    ],
    [handlePickAndLoad, handleReloadCurrent, payload?.save_path, updateThemePreference, snap, pendingTotal, canCommit, stagedSummaryText],
  );

  return (
    <div className="app-shell">
      {/* Left Navigation Rail */}
      <aside className="rail" aria-label="主导航">
        <div className="brand">
          <div className="brand-glyph" aria-hidden="true">
            <img src={resolvedTheme === 'dark' ? appIconDarkUrl : appIconLightUrl} alt="" />
          </div>
          <div>
            <span>NIOH 3</span>
            <strong>配装工坊</strong>
          </div>
        </div>

        <nav>
          <span className="nav-section-label">工作区</span>
          <button
            type="button"
            aria-current={page === 'workbench' ? 'page' : undefined}
            onClick={() => setPage('workbench')}
          >
            <Home size={15} />
            工作台
            {payload && payload.backups.length > 0 && (
              <span className="nav-badge nav-badge-count">{payload.backups.length}</span>
            )}
          </button>
          <button
            type="button"
            aria-current={page === 'warehouse' ? 'page' : undefined}
            onClick={() => setPage('warehouse')}
          >
            <Layers size={15} />
            仓库清理
            {snap && <span className="nav-badge nav-badge-count">{snap.stats.total_items}</span>}
          </button>
          <button
            type="button"
            aria-current={page === 'builds' ? 'page' : undefined}
            onClick={() => setPage('builds')}
          >
            <Swords size={15} />
            配装工坊
            {snap && nativeCount > 0 && (
              <span className="nav-badge nav-badge-count">{nativeCount}</span>
            )}
          </button>

          <span className="nav-divider" aria-hidden="true" />
          <span className="nav-section-label">资料参考</span>
          <button
            type="button"
            aria-current={page === 'codex' ? 'page' : undefined}
            onClick={() => setPage('codex')}
          >
            <BookOpen size={15} />
            图鉴与规则
          </button>
        </nav>

        <footer className="rail-footer">
          <div className="theme-segmented rail-theme" role="group" aria-label="外观模式">
            {(
              [
                ['system', '自动'],
                ['light', '浅色'],
                ['dark', '深色'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={themePreference === value}
                onClick={() => updateThemePreference(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <DesktopUpdates
            busy={!startupReady || loading || !!sessionAction || commandOpen || commitDialogOpen || !!rollbackTarget}
            blockedReason={pendingTotal ? '请先写入或撤销暂存操作。' : pendingDraft ? '请先保存或处理工坊中的临时方案和未保存修改。' : ''}
          />
        </footer>
      </aside>

      {/* Main Stage */}
      <div className="app-stage">
        <header className="topbar">
          <div className="topbar-left">
            <button
              type="button"
              className="topbar-command-btn"
              onClick={() => setCommandOpen(true)}
              aria-label={`快速搜索或跳转（${isMacPlatform ? '⌘K' : 'Ctrl+K'}）`}
            >
              <Search size={13} />
              <span>搜索或跳转…</span>
              <kbd className="command-kbd">{isMacPlatform ? '⌘K' : 'Ctrl K'}</kbd>
            </button>
            {snap && (
              <span
                className="tag topbar-save-tag"
                data-tone={payload?.is_live_steam_save ? 'accent' : 'muted'}
                title={payload?.save_path ?? snap.source_label}
              >
                {snap.source_label}
              </span>
            )}
            {payload && <CompatibilityBadge report={payload.compatibility} checking={checkingCompatibility}
              message={compatibilityMessage} onRefresh={checkCompatibility} />}
          </div>

          <div className="session-controls">
            {snap && pendingTotal > 0 && (
              <div className="topbar-staged-pill" role="status" title={stagedSummaryText}>
                <span className="staged-badge-dot" aria-hidden="true" />
                <span className="topbar-staged-summary">{stagedSummaryText}</span>
                <button
                  type="button"
                  className="quiet danger-quiet sm"
                  disabled={loading}
                  onClick={clearStagedEdits}
                  title="撤销全部暂存修改"
                >
                  <Undo2 size={12} /> 撤销
                </button>
                <button
                  type="button"
                  className="primary sm"
                  disabled={!canCommit || loading}
                  onClick={() => {
                    setSaveError('');
                    setCommitDialogOpen(true);
                  }}
                  title={!canCommit ? '部分暂存操作不可写入，请查看兼容详情' : '写前自动备份并一次性写入存档'}
                >
                  <Save size={12} /> 写入存档 ({pendingTotal})
                </button>
              </div>
            )}

            {snap ? (
              <>
                {payload?.save_path && (
                  <>
                    <button
                      type="button"
                      className="sm"
                      onClick={() => void handleToggleWatch()}
                      title="监测游戏在参拜神社或退回标题画面时的自动存档变更"
                    >
                      <Activity size={12} style={{ color: watchEnabled ? 'var(--success)' : 'var(--subtle)' }} />
                      {watchEnabled ? '热监测中' : '监测已停'}
                    </button>
                    <button
                      type="button"
                      className="sm"
                      disabled={loading}
                      onClick={() => void handleReloadCurrent()}
                      title="重新从磁盘读取最新存档"
                    >
                      <RefreshCw size={12} />
                      刷新
                    </button>
                  </>
                )}
                <button type="button" className="quiet sm" onClick={() => void handleCloseSession()}>
                  关闭存档
                </button>
              </>
            ) : (
              <span className="tag" data-tone="muted">
                未导入存档
              </span>
            )}
          </div>
        </header>

        <main className="stage-main">
          {payload?.read_only_reason && <div className="danger-box" role="alert">{payload.read_only_reason}</div>}

          {externalChange && (
            <div className="watcher-banner" role="status">
              <div>
                <strong>检测到游戏存档刚刚更新</strong>（{formatTimeMs(externalChange.detected_at_ms)}）·
                {pendingTotal > 0 ? '刷新将会清空当前未写入的本地暂存修改。' : '刷新前已暂停写入和回滚。'}
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="primary sm"
                  disabled={loading}
                  onClick={() => void handleReloadCurrent()}
                >
                  <RefreshCw size={12} /> 立即刷新快照
                </button>
              </div>
            </div>
          )}

          {page === 'workbench' && (
            <>
              <div className="page-header" style={{ marginBottom: '0.9rem' }}>
                <h1 style={{ margin: 0 }}>工作台</h1>
                {isTauriRuntime() && (
                  <button type="button" className="primary" disabled={loading} onClick={() => void handlePickAndLoad()}>
                    <FolderOpen size={14} />
                    选择存档文件
                  </button>
                )}
              </div>

              <div className="workbench-grid">
                <section className="panel">
                  <div className="session-actions" style={{ justifyContent: 'space-between', marginTop: 0 }}>
                    <h2>Steam 正式存档</h2>
                    {isTauriRuntime() && <button className="sm" onClick={() => void autoDetectPaths().then(setDetected)
                      .catch(() => setNotice({ text: '重新检测失败，请手动选档。', error: true }))}>重新检测</button>}
                  </div>

                  {candidates.length > 0 ? (
                    <div className="candidate-list">
                      {candidates.map((c) => {
                        const isCurrent = currentKey === savePathKey(c.path);
                        const level = isCurrent ? snap?.character?.level ?? null
                          : slotLevels ? slotLevels[c.path] ?? null : undefined;
                        return (
                          <div key={c.path} className="candidate-row" data-current={isCurrent ? 'true' : undefined}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 600, flexWrap: 'wrap' }}>
                                <span>{c.label}</span>
                                <span className="tag" data-tone={level == null ? 'muted' : 'accent'}>
                                  {levelLabel(level)}
                                </span>
                                {isCurrent && (
                                  <span className="tag" data-tone="success">
                                    当前已打开
                                  </span>
                                )}
                              </div>
                              <div className="candidate-path">{c.path}</div>
                            </div>
                            <button
                              type="button"
                              className={isCurrent ? 'sm' : 'primary sm'}
                              disabled={loading}
                              onClick={() => void (isCurrent ? handleReloadCurrent() : handleLoadCandidate(c.path))}
                            >
                              {isCurrent ? '重新读取' : '打开'}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p style={{ color: 'var(--muted)', fontSize: '0.84rem' }}>
                      {isTauriRuntime()
                        ? '未发现 Steam 正式存档。可通过右上角「选择存档文件」手动打开存档或独立副本。'
                        : '浏览器预览不支持读取存档，请在桌面端打开 SAVEDATA.BIN。'}
                    </p>
                  )}
                </section>

                <section className="panel">
                  <h2>{snap ? '当前存档' : '写入说明'}</h2>
                  {snap && effectiveStats ? (
                    <>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                        <span className="tag" data-tone="accent">
                          {currentSlot?.label ?? snap.source_label}
                        </span>
                        {payload && <span className="tag" data-tone="muted">
                          {saveKind(payload.is_live_steam_save, payload.is_backup_copy)} · {levelLabel(snap.character?.level ?? null)}
                        </span>}
                      </div>
                      <div className="candidate-path">{payload?.save_path}</div>
                      {legacyTemplates.length > 0 && (
                        <button type="button" className="sm" onClick={() => {
                          const existing = new Set(templates.map(t => t.id));
                          const imported = legacyTemplates.filter(t => !existing.has(t.id));
                          if (handleTemplatesChange([...templates, ...imported])) {
                            setLegacyTemplates([]);
                            setNotice({ text: `已导入 ${imported.length} 个旧版模板，原件保留。` });
                          }
                        }}>导入旧版仓库模板 ({legacyTemplates.length})</button>
                      )}
                      <div className="stat-tiles">
                        <div className="stat-tile">
                          <div className="stat-tile-label">背包装备</div>
                          <div className="stat-tile-value">{effectiveStats.backpack_equipment}</div>
                        </div>
                        <div className="stat-tile">
                          <div className="stat-tile-label">仓库物品</div>
                          <div className="stat-tile-value">{effectiveStats.storehouse_equipment}</div>
                        </div>
                        <div className="stat-tile">
                          <div className="stat-tile-label">背包魂核</div>
                          <div className="stat-tile-value">{effectiveStats.backpack_soul_cores}</div>
                        </div>
                        <div className="stat-tile">
                          <div className="stat-tile-label">战斗准备</div>
                          <div className="stat-tile-value">{nativeCount}</div>
                        </div>
                        <div className="stat-tile">
                          <div className="stat-tile-label">穿戴/阴阳箱</div>
                          <div className="stat-tile-value">{effectiveStats.equipped_count}</div>
                        </div>
                        <div className="stat-tile">
                          <div className="stat-tile-label">已锁定</div>
                          <div className="stat-tile-value">{effectiveStats.locked_count}</div>
                        </div>
                      </div>
                      <div style={{ marginTop: '0.9rem', display: 'flex', gap: '0.5rem' }}>
                        <button type="button" className="primary" onClick={() => setPage('warehouse')}>
                          进入仓库清理 →
                        </button>
                        <button type="button" onClick={() => setPage('builds')}>
                          查看战斗准备
                        </button>
                      </div>
                    </>
                  ) : (
                    <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.84rem', lineHeight: 1.7 }}>
                      锁定、转仓与战斗准备变更均先在本地暂存；确认写入前自动留存滚动备份，随时可一键回滚。
                    </p>
                  )}
                </section>
              </div>

              {(payload?.save_path || recoveryBackups.length > 0) && (
                <section className="panel" style={{ marginTop: '1rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.7rem' }}>
                    <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                      <History size={15} />
                      自动备份与回滚
                    </h2>
                    <span className="tag" data-tone="muted">
                      {recoveryBackups.length ? '上次存档 · 只读查看' : `共 ${payload?.backups.length ?? 0} 份 · 最多保留 25 份`}
                    </span>
                  </div>

                  {recoveryBackups.length > 0 ? (
                    <div className="backup-list">
                      {recoveryBackups.map(b => (
                        <div key={b.path} className="backup-row">
                          <div style={{ minWidth: 0 }}>
                            <strong>{b.label}</strong>
                            <div className="candidate-path">{b.path}</div>
                          </div>
                          <button className="sm" disabled={loading || currentKey === savePathKey(b.path)}
                            onClick={() => handleLoadCandidate(b.path)}>
                            {currentKey === savePathKey(b.path) ? '当前已打开' : '只读查看'}
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : !payload?.backups.length ? (
                    <p style={{ margin: 0, color: 'var(--muted)', fontSize: '0.83rem' }}>
                      暂无备份，首次写入存档前将自动生成。
                    </p>
                  ) : (
                    <div className="backup-list">
                      {payload.backups.map((b) => (
                        <div key={b.id} className="backup-row">
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                              <strong style={{ fontSize: '0.85rem' }}>{formatTimeMs(b.created_at_ms)}</strong>
                              <span className="tag" data-tone={b.reason === 'pre_rollback' ? 'warning' : 'accent'}>
                                {formatBackupReason(b.reason)}
                              </span>
                              {b.game_build && b.game_build !== payload.compatibility.build && (
                                <span className="tag" data-tone="warning">来自 Build {b.game_build}</span>
                              )}
                              {b.changes_count > 0 && (
                                <span className="tag" data-tone="muted">
                                  变更 {b.changes_count} 件
                                </span>
                              )}
                            </div>
                            {b.changes_summary.length > 0 && (
                              <div className="backup-summary-chips">
                                {b.changes_summary.slice(0, 5).map((s, i) => (
                                  <span key={i} className="tag" data-tone="muted">
                                    {s}
                                  </span>
                                ))}
                                {b.changes_summary.length > 5 && (
                                  <span className="tag" data-tone="muted">
                                    +{b.changes_summary.length - 5} 项
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                          <button
                            type="button"
                            className="sm"
                            disabled={loading || !canRollback || (!!b.game_build && b.game_build !== payload.compatibility.build)}
                            onClick={() => {
                              setSaveError('');
                              setRollbackTarget(b);
                            }}
                          >
                            <RotateCcw size={12} /> 回滚到此备份
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}

          {page === 'warehouse' &&
            (snap && effectiveStats ? (
              <WarehouseView
                key={saveScope}
                writable={canWriteLock}
                canTransfer={canTransfer}
                canPlan={canPlan}
                planDisabledReason={planDisabledReason}
                items={effectiveItems}
                stats={effectiveStats}
                nativeSets={snap.native_sets}
                codex={payload?.codex ?? null}
                templates={templates}
                onTemplatesChange={handleTemplatesChange}
                scope={scope}
                onScopeChange={setScope}
                ledger={payload?.ledger ?? null}
                stagedUidSet={stagedUidSet}
                stagedLocks={stagedLocks}
                onQuickCleanup={() => setCleanupOpen(true)}
                externalGraceFilter={codexGraceFilter}
                externalEnhancedArtFilter={codexEnhancedArtFilter}
                onStageLocks={handleStageLocks}
                onStageTransfers={handleStageTransfers}
              />
            ) : (
              <section className="panel">
                <h1>仓库清理</h1>
                <p style={{ color: 'var(--muted)' }}>请先在桌面端的工作台导入存档。</p>
                <button type="button" className="primary" onClick={() => setPage('workbench')}>
                  前往工作台
                </button>
              </section>
            ))}

          {cleanupOpen && payload && snap && (
            <QuickCleanupDialog
              items={effectiveItems}
              nativeSets={snap.native_sets}
              nativeEdits={nativeEdits}
              codex={payload.codex}
              scope={payload.save_scope}
              startKind={scope === 'soul_cores' ? '魂核' : '饰品'}
              staged={stagedUidSet}
              pendingTotal={pendingTotal}
              writable={canWriteLock}
              bulkEnabled={snap.capabilities.bulk_unlock_enabled}
              stagedUnlocks={stagedUnlocks}
              onStage={stageCleanup}
              onOpenCommit={() => {
                setCleanupOpen(false);
                setSaveError('');
                setCommitDialogOpen(true);
              }}
              onClose={() => setCleanupOpen(false)}
            />
          )}

          {page === 'builds' && (
            <BuildWorkshopView
              key={`${saveScope ?? 'offline'}:${workshopSessionToken}`}
              saveScope={saveScope}
              sessionLibrary={
                workshopSession &&
                workshopSession.token === workshopSessionToken &&
                workshopSession.scope === saveScope
                  ? workshopSession.library
                  : null
              }
              onSessionLibraryChange={(library) =>
                setWorkshopSession({ token: workshopSessionToken, scope: saveScope, library })
              }
              capacity={capacity}
              onPendingDraftChange={setPendingDraft}
              items={effectiveItems}
              nativeSets={snap?.native_sets ?? []}
              codex={payload?.codex ?? offlineCodex}
              character={snap?.character ?? null}
              currentShortcuts={snap?.current_shortcuts ?? null}
              hasSaveLoaded={Boolean(snap)}
              nativeWritable={canNative}
              canWriteLock={canWriteLock}
              canTransfer={canTransfer}
              canPlan={canPlan}
              nativeEdits={nativeEdits}
              onStageNative={(edit) => canNative && setNativeEdits((prev) => [...prev.filter((e) => e.index !== edit.index), edit])}
              onUndoNative={(index) => setNativeEdits((prev) => prev.filter((edit) => edit.index !== index))}
              stagedDeleteNativeSetIndices={stagedDeleteNativeSetSet}
              onToggleDeleteNativeSet={handleToggleDeleteNativeSet}
              onStageLocks={(targets, locked, workshop) => handleStageLocks(targets, locked, false, workshop)}
              onStageTransfers={handleStageTransfers}
            />
          )}

          {page === 'codex' && (
            <CodexView
              codex={payload?.codex ?? offlineCodex}
              items={snap ? effectiveItems : undefined}
              onFilterInWarehouse={snap ? (setName) => {
                setScope('equipment');
                setCodexGraceFilter({ name: setName, token: Date.now() });
                setPage('warehouse');
              } : undefined}
              onFilterEnhancedArtInWarehouse={snap ? (weaponCategory, style, artName) => {
                setScope('equipment');
                setCodexEnhancedArtFilter({ weaponCategory, style, artName, token: Date.now() });
                setPage('warehouse');
              } : undefined}
              onGoWorkbench={() => setPage('workbench')}
            />
          )}
        </main>
      </div>

      {notice && (
        <div className="toast-notice" data-error={notice.error ? 'true' : undefined}>
          <span role={notice.error ? 'alert' : 'status'}>{notice.text}</span>
          <button type="button" className="quiet sm" onClick={() => setNotice(null)} aria-label="关闭提示">
            ×
          </button>
        </div>
      )}

      <dialog
        ref={loadingDialogRef}
        className="panel snapshot-loading"
        aria-labelledby="snapshot-loading-message"
        onCancel={(event) => event.preventDefault()}
      >
        <LoaderCircle size={24} aria-hidden="true" />
        <strong id="snapshot-loading-message" role="status">{loadingMessage}</strong>
      </dialog>

      {/* Unified Staged Edits Commit Confirmation Dialog */}
      <Dialog
        ref={commitDialogRef}
        className="panel"
        onDismiss={() => setCommitDialogOpen(false)}
      >
        <h2>确认统一写入存档（共 {pendingTotal} 项变更）</h2>

        {payload && <SaveTarget save={payload} />}
        {compatibilityWarning}
        {commitGameStatus?.nioh3_running && payload?.is_live_steam_save && (
          <div className="warning-box">
            <strong>检测到 Nioh3.exe 正在运行：</strong>
            请先在游戏内<strong>「返回标题画面」</strong>再点击确认写入；写入完成后无需重启游戏，直接点「继续游戏」即可生效。
          </div>
        )}

        {(nativeEdits.length > 0 || stagedDeleteNativeSetDetails.length > 0) && (
          <div className="warning-box">
            写入后战斗准备 {nativeCount}/{NATIVE_SET_LIMIT} 套。原生战斗准备写入尚待 Windows 实机验证，建议先使用存档副本测试。
          </div>
        )}
        {stagedLockDetails.length > 0 && (
          <p className="page-desc">锁定 {stagedLockDetails.length - stagedUnlocks.size} 件 · 解锁 {stagedUnlocks.size} 件</p>
        )}
        <div className="write-preview-list">
          {stagedLockDetails.slice(0, showAllChanges ? undefined : 40).map(({ item, setLocked }) => (
            <div key={`lk-${item.uid}`} className="write-preview-row">
              <div style={{ minWidth: 0 }}>
                <span className={`item-name r-text-${Math.min(5, item.rarity)}`}>{item.name}</span>{' '}
                <span style={{ color: 'var(--muted)' }}>
                  Lv.{item.level}
                  {item.plus_value > 0 ? ` (+${item.plus_value})` : ''}
                </span>
              </div>
              <span className="tag" data-tone={setLocked ? 'success' : 'warning'}>
                {stagedLocks[item.uid].cleanup && '快速清理 · '}{setLocked ? '锁定' : '解锁'}
              </span>
            </div>
          ))}
          {stagedTransferDetails.slice(0, showAllChanges ? undefined : 40).map(({ item, direction }) => (
            <div key={`tx-${item.uid}`} className="write-preview-row">
              <div style={{ minWidth: 0 }}>
                <span className={`item-name r-text-${Math.min(5, item.rarity)}`}>{item.name}</span>{' '}
                <span style={{ color: 'var(--muted)' }}>
                  Lv.{item.level}
                  {item.plus_value > 0 ? ` (+${item.plus_value})` : ''} · {item.category}
                </span>
              </div>
              <span className="tag" data-tone="accent">
                {direction === 'to_storehouse' ? '背包 → 仓库' : '仓库 → 背包'}
              </span>
            </div>
          ))}
          {nativeEdits.map((edit) => {
            const old = snap?.native_sets.find((s) => s.index === edit.index);
            return (
              <div className="write-preview-row" key={edit.index}>
                <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  槽位 #{edit.index + 1} · {old && old.name !== edit.name && `${old.name} → `}<strong>{edit.name}</strong>
                  {edit.action !== 'rename' && (
                    <div className="page-desc">
                      装备 {[...edit.loadout.samurai, ...edit.loadout.ninja].filter(Boolean).length} · 魂核 {edit.loadout.soul_cores.filter(Boolean).length} · 快捷键 {edit.loadout.shortcuts.flat().filter(Boolean).length}
                      {edit.action === 'create' && ` · 底版 #${edit.base_index + 1}`}
                    </div>
                  )}
                </div>
                <span className="tag" data-tone={edit.action === 'overwrite' ? 'warning' : 'accent'}>{nativeLabels[edit.action]}战斗准备</span>
              </div>
            );
          })}
          {stagedDeleteNativeSetDetails.map((ns) => (
            <div key={`del-ns-${ns.index}`} className="write-preview-row">
              <div style={{ minWidth: 0 }}>
                <strong style={{ color: 'var(--error)' }}>{ns.name}</strong>{' '}
                <span style={{ color: 'var(--muted)' }}>槽位 #{ns.index + 1}</span>
              </div>
              <span className="tag" data-tone="danger">
                删除战斗准备
              </span>
            </div>
          ))}
          {!showAllChanges && (stagedLockDetails.length > 40 || stagedTransferDetails.length > 40) && (
            <button className="sm" onClick={() => setShowAllChanges(true)}>
              展开其余 {Math.max(0, stagedLockDetails.length - 40) + Math.max(0, stagedTransferDetails.length - 40)} 项变更
            </button>
          )}
        </div>

        <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: 'var(--muted)' }}>
          写入前会自动生成备份。{canRollback && '可在工作台回滚。'}
        </p>
        {saveError && <div className="danger-box" role="alert">{saveError}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" disabled={loading} onClick={() => setCommitDialogOpen(false)}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={loading || !canCommit}
            onClick={() => void handleConfirmCommitStaged()}
          >
            <Save size={13} /> 确认统一写入
          </button>
        </div>
      </Dialog>

      {/* Rollback Confirmation Dialog */}
      <Dialog
        ref={rollbackDialogRef}
        className="panel"
        onDismiss={() => setRollbackTarget(null)}
      >
        <h2>确认一键回滚存档</h2>
        {payload && <SaveTarget save={payload} />}
        {compatibilityWarning}
        {pendingTotal > 0 && <p className="warning-box">回滚成功将撤销 {pendingTotal} 项暂存修改。</p>}
        {rollbackTarget && (
          <>
            {!rollbackTarget.game_build && (
              <p className="warning-box">这份旧备份没有记录游戏版本，请确认与当前版本兼容后再回滚。</p>
            )}
            {rollbackGameStatus?.nioh3_running && rollbackGameStatus.is_live_steam_save && (
              <div className="warning-box">
                <strong>检测到 Nioh3.exe 正在运行：</strong>请确认游戏已处于「标题画面」再执行回滚；回滚完成后直接点「继续游戏」即可重新加载。
              </div>
            )}
            <p style={{ fontSize: '0.84rem', color: 'var(--text)', lineHeight: 1.6 }}>
              即将把当前存档恢复为 <strong>{formatTimeMs(rollbackTarget.created_at_ms)}</strong> 的备份（
              {formatBackupReason(rollbackTarget.reason)}）。
            </p>
            <p style={{ margin: '0 0 0.75rem', fontSize: '0.8rem', color: 'var(--muted)' }}>
              回滚前会校验备份完整性，并自动保留当前存档快照。
            </p>
            {saveError && <div className="danger-box" role="alert">{saveError}</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" disabled={loading} onClick={() => setRollbackTarget(null)}>
                取消
              </button>
              <button type="button" className="primary" disabled={loading || !canRollback} onClick={() => void handleConfirmRollback()}>
                <RotateCcw size={13} /> 确认回滚
              </button>
            </div>
          </>
        )}
      </Dialog>

      {sessionAction && <SaveSessionDialog action={sessionAction} count={pendingTotal} onDismiss={() => setSessionAction(null)} />}
      <CommandPalette open={commandOpen} commands={commands} onClose={() => setCommandOpen(false)} />
    </div>
  );
}
