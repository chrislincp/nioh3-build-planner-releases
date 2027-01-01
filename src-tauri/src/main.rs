#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod codex;
use nioh3_core::stat_cap_planner::effect_sources;
mod compat_manifest;
mod compatibility;
mod feeds;
mod updates;
mod diagnostics;
mod feedback;
mod save_paths;
mod save_profiles;
use compat_manifest::Feature;
use save_paths::{collect_save_candidates, is_live_steam_save_path};

use nioh3_core::backup::{
    atomic_write_save, create_rolling_backup, list_backups, quiescence_read_save,
    rollback_to_backup, save_scope_key, BackupMeta, RollbackOutcome,
    DEFAULT_MAX_BACKUPS,
};
use nioh3_core::equipment_planner::{
    inspect_equipment, plan_equipment_grace_route, EquipmentGracePlanRequest,
    EquipmentGracePlanResponse, EquipmentInspectPayload,
};
use nioh3_core::ledger::LockLedger;
use nioh3_core::lfmb::{EffectTemplateDef, GameCatalog, SetBonusDef};
use nioh3_core::parser::{parse_user_save, SaveSnapshot, TemperContext};
use nioh3_core::patch::{
    apply_staged_patches, AppliedLockChange, AppliedTransferChange, LockPatchOp, StagedTransferOp,
};
use nioh3_core::scroll_sim::{
    predict_round, ScrollAction, ScrollPoolOption, ScrollRules, ScrollSimState,
};
use nioh3_core::scroll_solver::{
    finishing_grace_preview, format_candidate, format_slots, plan_scroll_route,
    preview_scroll_round, FormattedCandidate, FormattedSlot, ScrollPlanRequest, ScrollPlanResponse,
    ScrollTrial,
};
use nioh3_core::soul_core_planner::{
    inspect_soul_core, plan_soul_core_route, SoulCoreInspectPayload, SoulCorePlanRequest,
    SoulCorePlanResponse,
};
use nioh3_core::stat_cap_planner::{
    list_stat_cap_targets, solve_stat_cap_build, StatCapRequest, StatCapResponse,
    StatCapTargetOption,
};
use nioh3_core::temper_rules::TemperRules;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

struct CachedCatalog {
    build: Option<String>,
    data: GameCatalog,
}

#[derive(Default)]
struct AppState {
    #[cfg(test)]
    test_build: Option<&'static str>,
    policy: Mutex<compatibility::Policy>,
    session_report: Mutex<Option<compatibility::Report>>,
    rule_check: Mutex<compatibility::RuleCheck>,
    update_task: tauri::async_runtime::Mutex<()>,
    update_download: updates::DownloadControl,
    save_task: Mutex<()>,
    catalog: Mutex<Option<CachedCatalog>>,
    scroll_cancel: Mutex<Option<Arc<AtomicBool>>>,
    temper_cancel: Mutex<Option<Arc<AtomicBool>>>,
    snapshot: Mutex<Option<SaveSnapshot>>,
    current_save_path: Mutex<Option<PathBuf>>,
    current_scope: Mutex<Option<String>>,
    watch_enabled: Arc<AtomicBool>,
    watch_stop: Mutex<Option<Arc<AtomicBool>>>,
    last_known_sha256: Arc<Mutex<Option<String>>>,
}

impl AppState {
    fn begin_save_task(&self) -> Result<std::sync::MutexGuard<'_, ()>, String> {
        self.save_task.try_lock().map_err(|err| match err {
            std::sync::TryLockError::WouldBlock => "正在处理存档，请稍后再试".to_string(),
            std::sync::TryLockError::Poisoned(_) => "上次存档任务异常中断，请重启应用后核对存档".to_string(),
        })
    }
}

#[derive(Debug, Serialize)]
struct DetectedPaths {
    game_archive_dir: Option<String>,
    unpacked_dir: Option<String>,
    has_embedded_catalog: bool,
    save_candidates: Vec<SaveCandidate>,
    recovery_backups: Vec<SaveCandidate>,
}

#[derive(Debug, Serialize)]
struct SaveCandidate {
    label: String,
    path: String,
}

#[derive(Debug, Serialize)]
struct CodexPayload {
    source: String,
    sets: Vec<SetBonusDef>,
    effects: Vec<EffectTemplateDef>,
    effect_sources: effect_sources::Index,
    consumables: Vec<String>,
    enhanced_martial_arts: Vec<nioh3_core::stat_cap_planner::EnhancedMartialArtDef>,
    item_count: usize,
    variant_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
enum OpenResult {
    Loaded(Box<LoadedSnapshotPayload>),
    Choose(save_profiles::Choice),
}

#[derive(Debug, Serialize)]
struct LoadedSnapshotPayload {
    is_backup_copy: bool,
    compatibility: compatibility::Report,
    snapshot: SaveSnapshot,
    codex: CodexPayload,
    elapsed_ms: u128,
    save_path: Option<String>,
    save_scope: String,
    read_only_reason: Option<String>,
    is_live_steam_save: bool,
    ledger: LockLedger,
    backups: Vec<BackupMeta>,
}

#[derive(Debug, Serialize)]
struct GameStatusPayload {
    nioh3_running: bool,
    is_live_steam_save: bool,
    current_save_path: Option<String>,
    watch_enabled: bool,
}

#[derive(Debug, Deserialize)]
struct ApplyStagedRequest {
    save_scope: String,
    #[serde(default)]
    workshop_locks: HashMap<u32, String>,
    #[serde(default)]
    cleanup_uids: std::collections::HashSet<u32>,
    #[serde(default)]
    bulk_unlock: bool,
    lock_ops: Vec<LockPatchOp>,
    transfer_ops: Vec<StagedTransferOp>,
    #[serde(default)]
    delete_native_set_indices: Vec<usize>,
    #[serde(default)]
    native_edits: Vec<nioh3_core::native_sets::NativeEdit>,
    expected_fingerprint_sha256: String,
}

#[derive(Debug, Serialize)]
struct ApplyStagedResult {
    profile_saved: bool,
    compatibility: compatibility::Report,
    snapshot: SaveSnapshot,
    ledger: LockLedger,
    backups: Vec<BackupMeta>,
    backup_created: BackupMeta,
    ledger_saved: bool,
    lock_changes: Vec<AppliedLockChange>,
    transfer_changes: Vec<AppliedTransferChange>,
    deleted_native_sets: Vec<(usize, String)>,
    old_checksum: u32,
    new_checksum: u32,
    total_changed_plaintext_bytes: usize,
}

#[derive(Debug, Serialize)]
struct RollbackResultPayload {
    profile_saved: bool,
    outcome: RollbackOutcome,
    compatibility: compatibility::Report,
    snapshot: SaveSnapshot,
    ledger: LockLedger,
    backups: Vec<BackupMeta>,
}

#[derive(Debug, Clone, Serialize)]
struct SaveChangedEvent {
    path: String,
    sha256: String,
    detected_at_ms: u64,
}

#[cfg(test)]
fn planner_local_root() -> PathBuf {
    thread_local! {
        static ROOT: tempfile::TempDir = tempfile::tempdir().unwrap();
    }
    ROOT.with(|dir| dir.path().to_owned())
}

#[cfg(not(test))]
fn planner_local_root() -> PathBuf {
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string());
    PathBuf::from(home).join("Nioh3PlannerLocal")
}

fn backup_dir(scope: &str) -> PathBuf {
    planner_local_root().join("backups").join(scope)
}

fn ledger_path(scope: &str) -> PathBuf {
    planner_local_root().join("sidecar").join(format!("ledger_{scope}.json"))
}

fn is_nioh3_running() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let out = std::process::Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq Nioh3.exe", "/NH"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
        if let Ok(o) = out {
            let text = String::from_utf8_lossy(&o.stdout).to_lowercase();
            return text.contains("nioh3.exe");
        }
        false
    }
    #[cfg(not(windows))]
    {
        false
    }
}

fn find_game_archive_dir() -> Option<PathBuf> {
    let common_roots = [
        r"F:\SteamLibrary",
        r"E:\SteamLibrary",
        r"D:\SteamLibrary",
        r"C:\Program Files (x86)\Steam",
        r"C:\SteamLibrary",
        r"G:\SteamLibrary",
    ];
    let mut roots = Vec::new();
    #[cfg(windows)]
    if let Ok(steam) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey(r"Software\Valve\Steam")
        .and_then(|key| key.get_value::<String, _>("SteamPath"))
    {
        roots.push(PathBuf::from(steam));
    }
    roots.extend(common_roots.map(PathBuf::from));
    let mut libraries = Vec::new();
    for root in &roots {
        if let Ok(text) = std::fs::read_to_string(root.join("steamapps/libraryfolders.vdf")) {
            libraries.extend(steam_libraries(&text));
        }
    }
    libraries.into_iter().chain(roots)
        .map(|root| root.join("steamapps/common/Nioh3/archive"))
        .find(|dir| dir.join("archive_03.bin").is_file() && dir.join("archive_17.bin").is_file())
}

fn steam_libraries(text: &str) -> impl Iterator<Item = PathBuf> + '_ {
    text.lines().filter_map(|line| {
        let mut fields = line.split('"');
        if fields.nth(1)? != "path" { return None; }
        Some(PathBuf::from(fields.nth(1)?.replace(r"\\", r"\")))
    })
}

fn manifest_build(text: &str) -> Option<&str> {
    let field = |key: &str| text.lines().find_map(|line| {
        let mut fields = line.split('"');
        if fields.nth(1)? != key { return None; }
        fields.nth(1)
    });
    if !field("installdir")?.eq_ignore_ascii_case("Nioh3") {
        return None;
    }
    field("buildid")
}

fn find_unpacked_research_dir() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    for base in [cwd.as_path(), cwd.parent().unwrap_or(cwd.as_path())] {
        let rdir = base.join("research");
        if let Ok(entries) = std::fs::read_dir(&rdir) {
            for e in entries.flatten() {
                let p = e.path();
                if p.is_dir()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.starts_with("unpacked-"))
                    && p.join("archive_03").join("0282.bin").is_file()
                {
                    return Some(p);
                }
            }
        }
    }
    None
}

fn build_codex_payload(cat: &GameCatalog) -> CodexPayload {
    let mut effects: Vec<EffectTemplateDef> = cat
        .effect_templates
        .values()
        .filter(|e| !e.name.is_empty() && e.name != "备用")
        .map(codex::display_effect)
        .collect();
    effects.sort_by(|a, b| a.name.cmp(&b.name));

    CodexPayload {
        source: cat.source.clone(),
        sets: cat.sets.clone(),
        effects,
        effect_sources: effect_sources::for_catalog(cat),
        consumables: cat.shortcut_items.clone(),
        enhanced_martial_arts: nioh3_core::stat_cap_planner::list_enhanced_martial_arts(),
        item_count: cat.items.len(),
        variant_count: cat.effect_variants.len(),
    }
}

fn load_or_resolve_catalog(
    state: &AppState,
    catalog_dir: Option<String>,
) -> Result<GameCatalog, String> {
    let game_dir = find_game_archive_dir();
    let build = game_dir.as_deref().and_then(compatibility::installed_build);
    if catalog_dir.is_none() {
        if let Some(existing) = state.catalog.lock().unwrap().as_ref().filter(|c| c.build == build) {
            return Ok(existing.data.clone());
        }
    }
    let resolved = if let Some(dir) = catalog_dir {
        let p = PathBuf::from(&dir);
        if p.join("archive_03.bin").is_file() {
            GameCatalog::load_from_game_archive_dir(&p).map_err(|e| e.to_string())?
        } else if p.join("archive_03").join("0282.bin").is_file() {
            GameCatalog::load_from_unpacked_dir(&p).map_err(|e| e.to_string())?
        } else {
            return Err(format!("所选目录不含 archive_03.bin 或已解包表: {dir}"));
        }
    } else if let Some(game_dir) = game_dir {
        GameCatalog::load_from_game_archive_dir(&game_dir)
            .or_else(|_| {
                let version = build
                    .as_deref()
                    .and_then(nioh3_core::EmbeddedBuild::for_steam_id)
                    .unwrap_or(nioh3_core::EmbeddedBuild::LATEST);
                GameCatalog::load_embedded(version)
            })
            .map_err(|e| e.to_string())?
    } else if let Some(unpacked) = find_unpacked_research_dir() {
        GameCatalog::load_from_unpacked_dir(&unpacked)
            .or_else(|_| GameCatalog::load_embedded_default())
            .map_err(|e| e.to_string())?
    } else {
        GameCatalog::load_embedded_default().map_err(|e| e.to_string())?
    };

    *state.catalog.lock().unwrap() = Some(CachedCatalog { build, data: resolved.clone() });
    Ok(resolved)
}

fn stop_watcher(state: &AppState) {
    if let Some(flag) = state.watch_stop.lock().unwrap().take() {
        flag.store(true, Ordering::Release);
    }
}

#[derive(Default)]
struct SaveWatcher {
    signature: Option<(SystemTime, u64)>,
    last_check: Option<std::time::Instant>,
}

impl SaveWatcher {
    fn poll(&mut self, path: &Path, state: &AppState, stopped: &AtomicBool) -> Option<SaveChangedEvent> {
        let enabled = || !stopped.load(Ordering::Acquire) && state.watch_enabled.load(Ordering::Acquire);
        if !enabled() {
            self.signature = None;
            return None;
        }
        let signature = || {
            let meta = std::fs::metadata(path).ok()?;
            Some((meta.modified().ok()?, meta.len()))
        };
        let Some(sig) = signature() else {
            self.signature = None;
            return None;
        };
        // Periodically recheck even if a cloud restore preserved both mtime and length.
        if self.signature == Some(sig)
            && self.last_check.is_some_and(|last| last.elapsed() < Duration::from_secs(12))
        {
            return None;
        }
        let baseline = state.last_known_sha256.lock().unwrap().clone();
        self.signature = None;
        let (_, hash) = quiescence_read_save(path, 150).ok()?;
        // Never publish an observation spanning a save, rollback or session switch.
        let _guard = state.save_task.try_lock().ok()?;
        if !enabled() || signature() != Some(sig) {
            return None;
        }
        let mut known = state.last_known_sha256.lock().unwrap();
        if *known != baseline {
            return None;
        }
        self.signature = Some(sig);
        self.last_check = Some(std::time::Instant::now());
        if known.as_deref() == Some(&hash) {
            return None;
        }
        *known = Some(hash.clone());
        Some(SaveChangedEvent {
            path: path.display().to_string(),
            sha256: hash,
            detected_at_ms: SystemTime::now().duration_since(UNIX_EPOCH)
                .unwrap_or_default().as_millis() as u64,
        })
    }
}

fn start_watcher(app: AppHandle, state: &AppState, path: PathBuf) {
    stop_watcher(state);
    let stopped = Arc::new(AtomicBool::new(false));
    *state.watch_stop.lock().unwrap() = Some(stopped.clone());
    std::thread::spawn(move || {
        let mut watcher = SaveWatcher::default();
        loop {
            std::thread::sleep(Duration::from_millis(1200));
            if stopped.load(Ordering::Acquire) {
                break;
            }
            if let Some(event) = watcher.poll(&path, &app.state::<AppState>(), &stopped) {
                let _ = app.emit("save-file-changed", event);
            }
        }
    });
}

fn load_save_path_internal(
    save_path: &Path,
    binding: Option<save_profiles::Binding>,
    legacy_scopes: &[String],
    catalog_dir: Option<String>,
    state: &AppState,
) -> Result<OpenResult, String> {
    let t0 = std::time::Instant::now();
    let catalog = load_or_resolve_catalog(state, catalog_dir)?;
    let (raw, sha) = quiescence_read_save(save_path, 150).map_err(|e| e.to_string())?;
    let label = save_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("SAVEDATA.BIN")
        .to_string();
    let mut snapshot = parse_user_save(&raw, label, &catalog).map_err(|e| e.to_string())?;
    if !snapshot.checksum_valid && state.current_save_path.lock().unwrap().is_some() {
        return Err("文件校验失败，当前存档和暂存修改已保留。".into());
    }
    if save_paths::is_managed_backup(save_path) {
        save_paths::verify_backup_copy(save_path, &sha)?;
    }
    let compatibility = compatibility::evaluate(state, &snapshot, save_path);
    let read_only_reason = compatibility.reason.clone();
    let scope = match save_profiles::resolve(
        save_path, (&snapshot).into(), binding, legacy_scopes,
    )? {
        save_profiles::Resolution::Ask(mut choice) => {
            let layout_or_version_changed = snapshot.character.is_none()
                || !snapshot.checksum_valid
                || !snapshot.stats.unique_uid_verified
                || snapshot.capabilities.inventory_error.is_some()
                || !compatibility.verified;
            if layout_or_version_changed {
                choice.reason = Some(
                    "游戏版本或存档结构变化，建议先检查工坊更新。如果确定仍是同一角色，也可先沿用下方资料；更换角色或无法确定时，请新建独立资料。".into(),
                );
            }
            return Ok(OpenResult::Choose(choice));
        }
        save_profiles::Resolution::Open(scope) => scope,
    };
    let codex = build_codex_payload(&catalog);

    // Keep the lock ledger outside the game directory.
    let ledger_path = ledger_path(&scope);
    let mut ledger = LockLedger::load_or_default(&ledger_path);
    ledger.reconcile_with_snapshot(&snapshot.items);
    if compatibility.require(Feature::Locks).is_ok() {
        let _ = ledger.save_to_path(&ledger_path);
    }

    let backups = list_backups(&backup_dir(&scope));

    *state.snapshot.lock().unwrap() = Some(snapshot.clone());
    *state.current_save_path.lock().unwrap() = Some(save_path.to_path_buf());
    *state.last_known_sha256.lock().unwrap() = Some(sha);
    *state.current_scope.lock().unwrap() = Some(scope.clone());

    compatibility::project(state, &mut snapshot, &compatibility);
    diagnostics::loaded(compatibility.build.as_deref(), snapshot.temper_context.as_ref().map(|ctx| ctx.difficulty));
    Ok(OpenResult::Loaded(Box::new(LoadedSnapshotPayload {
        compatibility,
        is_backup_copy: save_paths::is_backup_copy(save_path),
        snapshot,
        codex,
        elapsed_ms: t0.elapsed().as_millis(),
        save_path: Some(save_path.display().to_string()),
        save_scope: scope,
        read_only_reason,
        is_live_steam_save: is_live_steam_save_path(save_path),
        ledger,
        backups,
    })))
}

#[tauri::command]
fn auto_detect_paths(last_path: Option<String>) -> DetectedPaths {
    DetectedPaths {
        game_archive_dir: find_game_archive_dir().map(|p| p.display().to_string()),
        unpacked_dir: find_unpacked_research_dir().map(|p| p.display().to_string()),
        has_embedded_catalog: true,
        save_candidates: collect_save_candidates(),
        recovery_backups: save_paths::recovery_backups(last_path.as_deref()),
    }
}

#[tauri::command]
async fn read_slot_levels(state: State<'_, AppState>) -> Result<HashMap<String, Option<u32>>, String> {
    let current = state.current_save_path.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || {
        collect_save_candidates().into_iter()
            .filter(|slot| current.as_deref() != Some(Path::new(&slot.path)))
            .map(|slot| {
                let level = save_paths::slot_level(Path::new(&slot.path));
                (slot.path, level)
            })
            .collect()
    }).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn get_offline_codex(state: State<'_, AppState>) -> Result<CodexPayload, String> {
    let cat = load_or_resolve_catalog(&state, None)?;
    Ok(build_codex_payload(&cat))
}

#[tauri::command]
fn pick_save_file() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("选择仁王 3 存档 (SAVEDATA.BIN)")
        .add_filter("Nioh 3 Save (*.BIN)", &["BIN", "bin"])
        .pick_file()
        .map(|p| p.display().to_string())
}

#[tauri::command]
fn pick_catalog_dir() -> Option<String> {
    rfd::FileDialog::new()
        .set_title("选择 Nioh3/archive 目录或本地解包目录")
        .pick_folder()
        .map(|p| p.display().to_string())
}

// 存档任务在后台执行，互斥保护覆盖从读取到更新快照的整个过程。
async fn run_save_task<T: Send + 'static>(
    app: AppHandle,
    task: impl FnOnce(&AppHandle, &AppState) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _guard = state.begin_save_task()?;
        task(&app, &state)
    })
    .await
    .map_err(|e| format!("存档任务失败：{e}"))?
}

#[tauri::command]
async fn load_snapshot(
    app: AppHandle,
    save_path: String,
    catalog_dir: Option<String>,
    binding: Option<save_profiles::Binding>,
    legacy_scopes: Option<Vec<String>>,
) -> Result<OpenResult, String> {
    run_save_task(app, move |app, state| {
        let result = load_save_path_internal(
            Path::new(&save_path), binding, &legacy_scopes.unwrap_or_default(), catalog_dir, state,
        )?;
        if matches!(result, OpenResult::Loaded(_)) {
            start_watcher(app.clone(), state, PathBuf::from(save_path));
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
async fn reload_current_snapshot(app: AppHandle) -> Result<OpenResult, String> {
    run_save_task(app, |app, state| {
        let path = state
            .current_save_path
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| "当前未打开磁盘存档文件".to_string())?;
        let result = load_save_path_internal(&path, None, &[], None, state)?;
        if matches!(result, OpenResult::Loaded(_)) {
            start_watcher(app.clone(), state, path);
        }
        Ok(result)
    })
    .await
}

#[tauri::command]
fn close_session(state: State<'_, AppState>) -> Result<(), String> {
    let _guard = state.begin_save_task()?;
    stop_watcher(&state);
    *state.snapshot.lock().unwrap() = None;
    *state.session_report.lock().unwrap() = None;
    *state.current_save_path.lock().unwrap() = None;
    *state.current_scope.lock().unwrap() = None;
    *state.last_known_sha256.lock().unwrap() = None;
    Ok(())
}

#[tauri::command]
fn check_game_status(state: State<'_, AppState>) -> GameStatusPayload {
    let path = state.current_save_path.lock().unwrap().clone();
    GameStatusPayload {
        nioh3_running: is_nioh3_running(),
        is_live_steam_save: path.as_deref().is_some_and(is_live_steam_save_path),
        current_save_path: path.map(|p| p.display().to_string()),
        watch_enabled: state.watch_enabled.load(Ordering::Relaxed),
    }
}

#[tauri::command]
fn toggle_watch_save(enabled: bool, state: State<'_, AppState>) -> bool {
    state.watch_enabled.store(enabled, Ordering::Release);
    enabled
}

#[tauri::command]
async fn apply_staged_edits(
    request: ApplyStagedRequest,
    app: AppHandle,
) -> Result<ApplyStagedResult, String> {
    run_save_task(app, move |_, state| write_staged_edits(request, state)).await
}

fn write_staged_edits(
    request: ApplyStagedRequest,
    state: &AppState,
) -> Result<ApplyStagedResult, String> {
    if request.lock_ops.is_empty()
        && request.transfer_ops.is_empty()
        && request.delete_native_set_indices.is_empty()
        && request.native_edits.is_empty()
    {
        return Err("当前没有待写入的变更".to_string());
    }
    let save_path = state
        .current_save_path
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "当前未打开磁盘存档文件".to_string())?;
    let catalog = state
        .catalog
        .lock()
        .unwrap()
        .as_ref().map(|c| c.data.clone())
        .ok_or_else(|| "词典尚未初始化".to_string())?;

    let (raw, live_sha) = quiescence_read_save(&save_path, 250).map_err(|e| e.to_string())?;
    let policy = compatibility::current(state)?;
    policy.check_batch(&request)?;
    let scope = state.current_scope.lock().unwrap().clone().ok_or("请重新加载存档")?;
    let ledger_path = ledger_path(&scope);
    let mut ledger = LockLedger::load_or_default(&ledger_path);
    {
        let guard = state.snapshot.lock().unwrap();
        let snapshot = guard.as_ref().ok_or("请重新加载存档")?;
        if request.save_scope != scope
            || live_sha != request.expected_fingerprint_sha256
            || live_sha != snapshot.fingerprint_sha256
        {
            return Err("当前存档或内容已变化，已拒绝写入。请刷新后重试。".into());
        }
        let unlocks: Vec<_> = request.lock_ops.iter().filter(|op| !op.set_locked).collect();
        // Active references are protected even for one item from the comparison panel.
        if !unlocks.is_empty() {
            let bulk = request.bulk_unlock || unlocks.len() > 1
                || unlocks.iter().any(|op| request.cleanup_uids.contains(&op.uid));
            let inventory: HashMap<_, _> = snapshot.items.iter()
                .filter(|it| it.location != nioh3_core::parser::ItemLocation::Scrolls)
                .map(|it| (it.uid, it)).collect();
            for op in unlocks {
                let eligible = inventory.get(&op.uid).is_some_and(|it| {
                    it.inv_index == op.inv_index && it.can_bulk_unlock()
                });
                if (bulk && !snapshot.capabilities.bulk_unlock_enabled) || !eligible
                    || request.native_edits.iter().any(|edit| edit.references_inventory_uid(op.uid))
                {
                    return Err("解锁目标已变化、正在使用或含未识别字段，请刷新后重新选择。".into());
                }
            }
        }
    }

    let out = apply_staged_patches(
        &raw,
        &request.lock_ops,
        &request.transfer_ops,
        &request.delete_native_set_indices,
        &request.native_edits,
        &catalog,
    )
    .map_err(|e| e.to_string())?;

    if out.total_changed_plaintext_bytes == 0 {
        return Err("所有待写入变更均与磁盘当前状态一致，无需改动文件".to_string());
    }

    let total_ops =
        out.lock_changes.len() + out.transfer_changes.len() + out.deleted_native_sets.len() + request.native_edits.len();
    let mut summary_lines: Vec<String> = Vec::new();
    for ch in out.lock_changes.iter().take(5) {
        let act = if (ch.flags_after & 0x04) != 0 { "锁定" } else { "解锁" };
        summary_lines.push(format!("{act} {}", ch.name));
    }
    for ch in out.transfer_changes.iter().take(5) {
        let dir = match ch.to_location {
            nioh3_core::parser::ItemLocation::Storehouse => "移入仓库",
            _ => "移入背包",
        };
        summary_lines.push(format!("{dir} {}", ch.name));
    }
    for (_, name) in out.deleted_native_sets.iter().take(4) {
        summary_lines.push(format!("删除战斗准备：{name}"));
    }

    for edit in &request.native_edits {
        summary_lines.push(format!("{}战斗准备 #{}：{}", edit.label(), edit.index + 1, edit.name));
    }

    let reason = if !request.native_edits.is_empty() {
        "staged_batch"
    } else if !out.deleted_native_sets.is_empty()
        && out.lock_changes.is_empty()
        && out.transfer_changes.is_empty()
    {
        "delete_native_set"
    } else if !out.lock_changes.is_empty()
        && out.transfer_changes.is_empty()
        && out.deleted_native_sets.is_empty()
    {
        "manual_toggle"
    } else if out.lock_changes.is_empty()
        && !out.transfer_changes.is_empty()
        && out.deleted_native_sets.is_empty()
    {
        "transfer_batch"
    } else {
        "staged_batch"
    };

    let bak_root = backup_dir(&scope);
    let backup_created = create_rolling_backup(
        &bak_root,
        &save_path,
        &raw,
        reason,
        total_ops,
        summary_lines,
        DEFAULT_MAX_BACKUPS,
        policy.build.as_deref().ok_or("无法确认 Steam 游戏版本")?,
    )
    .map_err(|e| format!("写前备份失败，已中止写入: {e}"))?;

    // Steam may have changed the installation while the batch was being verified.
    compatibility::current(state)?.check_batch(&request)?;
    let disk = atomic_write_save(&save_path, &live_sha, &out.encrypted_bytes)
        .map_err(|e| format!("{e}（写前备份 {}）", backup_created.id))?;
    let label = save_path.file_name().unwrap_or_default().to_string_lossy();
    let mut new_snapshot = parse_user_save(&disk, label, &catalog)
        .map_err(|e| format!("存档已替换但重读失败，请核对备份 {}：{e}", backup_created.id))?;

    *state.last_known_sha256.lock().unwrap() = Some(new_snapshot.fingerprint_sha256.clone());
    ledger.reconcile_with_snapshot(&new_snapshot.items);
    ledger.record_applied_changes(&out.lock_changes, &request.workshop_locks, &request.cleanup_uids);
    let ledger_saved = ledger.save_to_path(&ledger_path).is_ok();

    let backups = list_backups(&bak_root);
    *state.snapshot.lock().unwrap() = Some(new_snapshot.clone());

    let compatibility = compatibility::evaluate(state, &new_snapshot, &save_path);
    compatibility::project(state, &mut new_snapshot, &compatibility);
    Ok(ApplyStagedResult {
        compatibility,
        profile_saved: save_profiles::record_change(&save_path, &scope, &new_snapshot),
        ledger_saved,
        snapshot: new_snapshot,
        ledger,
        backups,
        backup_created,
        lock_changes: out.lock_changes,
        transfer_changes: out.transfer_changes,
        deleted_native_sets: out.deleted_native_sets,
        old_checksum: out.old_checksum,
        new_checksum: out.new_checksum,
        total_changed_plaintext_bytes: out.total_changed_plaintext_bytes,
    })
}

#[tauri::command]
fn list_save_backups(state: State<'_, AppState>) -> Vec<BackupMeta> {
    let Some(scope) = state.current_scope.lock().unwrap().clone() else {
        return Vec::new();
    };
    list_backups(&backup_dir(&scope))
}

#[tauri::command]
async fn rollback_save_backup(
    backup_id: String,
    save_scope: String,
    expected_sha: String,
    app: AppHandle,
) -> Result<RollbackResultPayload, String> {
    run_save_task(app, move |_, state| restore_save_backup(backup_id, &save_scope, &expected_sha, state)).await
}

fn restore_save_backup(
    backup_id: String,
    scope: &str,
    expected_sha: &str,
    state: &AppState,
) -> Result<RollbackResultPayload, String> {
    let save_path = state
        .current_save_path
        .lock()
        .unwrap()
        .clone()
        .ok_or_else(|| "当前未打开磁盘存档".to_string())?;
    let catalog = state
        .catalog
        .lock()
        .unwrap()
        .as_ref().map(|c| c.data.clone())
        .ok_or_else(|| "词典尚未初始化".to_string())?;

    if state.current_scope.lock().unwrap().as_deref() != Some(scope) || !state.snapshot.lock().unwrap().as_ref()
        .is_some_and(|s| s.fingerprint_sha256 == expected_sha) {
        return Err("当前存档已切换，请重新选择备份。".into());
    }
    if save_paths::is_managed_backup(&save_path) {
        return Err("不能覆盖滚动备份".into());
    }
    let bak_root = backup_dir(scope);
    let policy = compatibility::current(state)?;
    policy.require(Feature::Rollback)?;
    let build = policy.build.as_deref().ok_or("无法确认 Steam 游戏版本")?;
    let outcome = rollback_to_backup(&bak_root, &backup_id, &save_path, expected_sha, &catalog, build)
        .map_err(|e| e.to_string())?;

    let restored_raw = std::fs::read(&save_path).map_err(|e| e.to_string())?;

    let label = save_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("SAVEDATA.BIN")
        .to_string();
    let mut snapshot = parse_user_save(&restored_raw, label, &catalog).map_err(|e| e.to_string())?;
    if snapshot.fingerprint_sha256 != outcome.restored_sha256 {
        return Err("回滚后文件再次变化，请刷新并核对保护快照。".into());
    }
    *state.last_known_sha256.lock().unwrap() = Some(snapshot.fingerprint_sha256.clone());

    let ledger_path = ledger_path(scope);
    // A backup contains game data only. Do not attribute its locks to the newer session.
    let mut ledger = LockLedger::new();
    ledger.reconcile_with_snapshot(&snapshot.items);
    let _ = ledger.save_to_path(&ledger_path);

    let backups = list_backups(&bak_root);
    *state.snapshot.lock().unwrap() = Some(snapshot.clone());

    let compatibility = compatibility::evaluate(state, &snapshot, &save_path);
    compatibility::project(state, &mut snapshot, &compatibility);
    Ok(RollbackResultPayload {
        compatibility,
        profile_saved: save_profiles::record_change(&save_path, scope, &snapshot),
        outcome,
        snapshot,
        ledger,
        backups,
    })
}

#[derive(Debug, Serialize)]
struct ScrollInspectPayload {
    game_build: String,
    supported: bool,
    unsupported_reason: Option<String>,
    unlocked: bool,
    painted: bool,
    remaining_attempts: u8,
    clear_count: u16,
    pity: u8,
    seed_hex: String,
    painting_eligible: bool,
    painting_clears_needed: Option<u16>,
    unlock_added_slot: Option<usize>,
    finishing_clears_needed: Option<u16>,
    finishing_grace_name: Option<String>,
    finishing_new_rarity: Option<u8>,
    start_slots: Vec<FormattedSlot>,
    next_round_preview: Vec<FormattedCandidate>,
    eligible_targets: Vec<ScrollPoolOption>,
}

fn load_or_resolve_scroll_rules(state: &AppState) -> Result<ScrollRules, String> {
    let report = compatibility::current(state)?;
    report.require(Feature::Scroll)?;
    state.rule_check.lock().unwrap().scroll_for(report.build.as_deref())
        .cloned().ok_or_else(|| "游戏归档已变化，请重新读取存档".into())
}

// Use the same resolved rules for finishing previews and route planning.
fn add_scroll_previews(snapshot: &mut SaveSnapshot, rules: &ScrollRules, catalog: &GameCatalog) {
    for item in snapshot.items.iter_mut().filter(|it| it.scroll_seed.is_some()) {
        let Ok(sim) = ScrollSimState::from_inventory_item(item) else { continue };
        item.scroll_seventh_affix_round = if !sim.is_painted()
            && matches!(sim.occupied_count(), 5 | 6)
            && ScrollRules::playthrough(sim.item_id).is_ok()
            && rules.mode_from_seed(sim.revision, sim.seed).is_ok()
        {
            sim.reroll_start(rules).ok()
                .filter(|start| start.occupied_count() == 6)
                .and_then(|start| start.forecast(rules).ok()?.painting_clears_needed)
        } else {
            None
        };
        let Some(slot) = sim.unfinished_masterpiece_slot() else { continue };
        if let Some(effect) = item.effects.iter_mut().find(|e| usize::from(e.slot) == slot) {
            effect.finishing_grace_name =
                finishing_grace_preview(rules, &sim, catalog).map(|(_, name)| name);
        }
    }
}

#[tauri::command]
fn inspect_scroll_planner(
    item: nioh3_core::parser::InventoryItem,
    state: State<'_, AppState>,
) -> Result<ScrollInspectPayload, String> {
    let rules = load_or_resolve_scroll_rules(&state)?;
    let catalog = load_or_resolve_catalog(&state, None)?;
    let sim = match ScrollSimState::from_inventory_item(&item) {
        Ok(s) => s,
        Err(reason) => {
            return Ok(ScrollInspectPayload {
                game_build: rules.game_build,
                supported: false,
                unsupported_reason: Some(reason),
                unlocked: item.scroll_unlocked.unwrap_or(false),
                painted: item.scroll_painted.unwrap_or(false),
                remaining_attempts: item.scroll_remaining_attempts.unwrap_or(0),
                clear_count: item.scroll_clear_count.unwrap_or(0),
                pity: item.scroll_pity.unwrap_or(0),
                seed_hex: item
                    .scroll_seed
                    .map(|s| format!("{s:#010X}"))
                    .unwrap_or_default(),
                painting_eligible: false,
                painting_clears_needed: None,
                unlock_added_slot: None,
                finishing_clears_needed: None,
                finishing_grace_name: None,
                finishing_new_rarity: None,
                start_slots: Vec::new(),
                next_round_preview: Vec::new(),
                eligible_targets: Vec::new(),
            });
        }
    };

    if let Err(reason) = ScrollRules::playthrough(sim.item_id) {
        return Ok(ScrollInspectPayload {
            game_build: rules.game_build,
            supported: false,
            unsupported_reason: Some(reason),
            unlocked: sim.unlocked,
            painted: sim.is_painted(),
            remaining_attempts: sim.remaining_attempts,
            clear_count: sim.counter,
            pity: sim.pity,
            seed_hex: format!("{:#010X}", sim.seed),
            painting_eligible: false,
            painting_clears_needed: None,
            unlock_added_slot: None,
            finishing_clears_needed: None,
            finishing_grace_name: None,
            finishing_new_rarity: None,
            start_slots: format_slots(&sim, &[], &catalog),
            next_round_preview: Vec::new(),
            eligible_targets: Vec::new(),
        });
    }

    let start = sim.reroll_start(&rules)?;
    let unlock_added_slot = sim.unfinished_masterpiece_slot()
        .filter(|_| start.occupied_count() > sim.occupied_count());
    let pred = predict_round(&rules, &start)?;
    let forecast = start.forecast(&rules)?;
    let finishing_grace_name = finishing_grace_preview(&rules, &start, &catalog).map(|(_, name)| name);
    let format = |c: &_| format_candidate(c, &catalog);
    let next_round_preview = pred.candidates.iter().map(format).collect();
    let eligible_targets = rules.planning_targets(&start, &forecast, &catalog)?;

    Ok(ScrollInspectPayload {
        game_build: rules.game_build,
        supported: true,
        unsupported_reason: None,
        unlocked: sim.unlocked,
        painted: sim.is_painted(),
        remaining_attempts: sim.remaining_attempts,
        clear_count: sim.counter,
        pity: sim.pity,
        seed_hex: format!("{:#010X}", sim.seed),
        painting_eligible: forecast.painting_clears_needed.is_some(),
        painting_clears_needed: forecast.painting_clears_needed,
        unlock_added_slot,
        finishing_clears_needed: forecast.finishing_clears_needed,
        finishing_grace_name,
        finishing_new_rarity: forecast.finishing_new_rarity,
        start_slots: format_slots(&start, &[], &catalog),
        next_round_preview,
        eligible_targets,
    })
}

#[tauri::command]
fn preview_scroll_round_cmd(
    item: nioh3_core::parser::InventoryItem,
    actions: Vec<ScrollAction>,
    protected_slots: Vec<usize>,
    state: State<'_, AppState>,
) -> Result<ScrollTrial, String> {
    let rules = load_or_resolve_scroll_rules(&state)?;
    let catalog = load_or_resolve_catalog(&state, None)?;
    let sim = ScrollSimState::from_inventory_item(&item)?;
    preview_scroll_round(&rules, &sim, &actions, &protected_slots, &catalog)
}

#[tauri::command]
async fn plan_scroll_route_cmd(
    item: nioh3_core::parser::InventoryItem,
    request: ScrollPlanRequest,
    state: State<'_, AppState>,
) -> Result<ScrollPlanResponse, String> {
    let rules = load_or_resolve_scroll_rules(&state)?;
    let catalog = load_or_resolve_catalog(&state, None)?;
    let sim = ScrollSimState::from_inventory_item(&item)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state.scroll_cancel.lock().unwrap();
        if let Some(prev) = guard.replace(Arc::clone(&cancel)) {
            prev.store(true, Ordering::Relaxed);
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        plan_scroll_route(&rules, &sim, &request, &catalog, &cancel)
    })
    .await
    .map_err(|e| format!("规划任务异常中断: {e}"))?
}

#[tauri::command]
fn cancel_scroll_plan(state: State<'_, AppState>) {
    if let Some(flag) = state.scroll_cancel.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

fn load_or_resolve_temper_rules(state: &AppState, feature: Feature) -> Result<TemperRules, String> {
    let report = compatibility::current(state)?;
    report.require(feature)?;
    state.rule_check.lock().unwrap().temper_for(report.build.as_deref())
        .cloned().ok_or_else(|| "游戏归档已变化，请重新读取存档".into())
}

fn current_temper_context(state: &AppState) -> Result<TemperContext, String> {
    state.snapshot.lock().unwrap().as_ref().and_then(|s| s.temper_context.clone())
        .ok_or_else(|| "无法确认当前存档的加工进度".into())
}

#[tauri::command]
fn inspect_soul_core_planner(
    item: nioh3_core::parser::InventoryItem,
    state: State<'_, AppState>,
) -> Result<SoulCoreInspectPayload, String> {
    let rules = load_or_resolve_temper_rules(&state, Feature::SoulCore)?;
    let catalog = load_or_resolve_catalog(&state, None)?;
    let ctx = current_temper_context(&state)?;
    Ok(inspect_soul_core(&rules, &item, &ctx, &catalog))
}

#[tauri::command]
async fn plan_soul_core_route_cmd(
    item: nioh3_core::parser::InventoryItem,
    request: SoulCorePlanRequest,
    state: State<'_, AppState>,
) -> Result<SoulCorePlanResponse, String> {
    let rules = load_or_resolve_temper_rules(&state, Feature::SoulCore)?;
    let catalog = load_or_resolve_catalog(&state, None)?;
    let ctx = current_temper_context(&state)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state.temper_cancel.lock().unwrap();
        if let Some(prev) = guard.replace(Arc::clone(&cancel)) {
            prev.store(true, Ordering::Relaxed);
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        plan_soul_core_route(&rules, &item, &ctx, &request, &catalog, &cancel)
    })
    .await
    .map_err(|e| format!("魂核规划任务异常中断: {e}"))?
}

#[tauri::command]
fn cancel_soul_core_plan(state: State<'_, AppState>) {
    if let Some(flag) = state.temper_cancel.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
fn inspect_equipment_planner(
    item: nioh3_core::parser::InventoryItem,
    state: State<'_, AppState>,
) -> Result<EquipmentInspectPayload, String> {
    let rules = load_or_resolve_temper_rules(&state, Feature::Equipment)?;
    let catalog = load_or_resolve_catalog(&state, None)?;
    let ctx = current_temper_context(&state)?;
    Ok(inspect_equipment(&rules, &item, &ctx, &catalog))
}

#[tauri::command]
async fn plan_equipment_grace_route_cmd(
    item: nioh3_core::parser::InventoryItem,
    request: EquipmentGracePlanRequest,
    state: State<'_, AppState>,
) -> Result<EquipmentGracePlanResponse, String> {
    let rules = load_or_resolve_temper_rules(&state, Feature::Equipment)?;
    let catalog = load_or_resolve_catalog(&state, None)?;
    let ctx = current_temper_context(&state)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = state.temper_cancel.lock().unwrap();
        if let Some(prev) = guard.replace(Arc::clone(&cancel)) {
            prev.store(true, Ordering::Relaxed);
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        plan_equipment_grace_route(&rules, &item, &ctx, &request, &catalog, &cancel)
    })
    .await
    .map_err(|e| format!("装备恩宠规划任务异常中断: {e}"))?
}

#[tauri::command]
fn cancel_equipment_plan(state: State<'_, AppState>) {
    if let Some(flag) = state.temper_cancel.lock().unwrap().as_ref() {
        flag.store(true, Ordering::Relaxed);
    }
}

// 仅供按套装配装估算普通槽。已计入面板的词条和特殊槽不能重复利用。
fn available_build_scroll_slot(slot: &FormattedSlot) -> bool {
    !slot.is_fixed && !slot.is_grace && !slot.is_special_pool
        && slot.effect_id != 1 && !slot.name.contains("指引")
        && !matches!(slot.prefix, 17193 | 60609 | 46078)
}

#[tauri::command]
async fn build_temper_limits(state: State<'_, AppState>) -> Result<HashMap<String, i32>, String> {
    let catalog = load_or_resolve_catalog(&state, None)?;
    let temper = load_or_resolve_temper_rules(&state, Feature::Equipment).ok();
    let scroll = load_or_resolve_scroll_rules(&state).ok();
    let snapshot = state.snapshot.lock().unwrap().clone().ok_or("请先载入存档")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut limits = HashMap::new();
        if temper.is_none() { limits.insert("missing/armor".to_owned(), 1); }
        if scroll.is_none() { limits.insert("missing/scroll".to_owned(), 1); }
        for item in &snapshot.items {
            if item.base_toughness.is_some() && !item.effects.iter().any(|e| e.prefix == 60609) {
                let Some(rules) = &temper else { continue };
                let value = nioh3_core::stat_cap_planner::armor_menu_toughness(item, rules, &snapshot) as i32;
                limits.insert(item.uid.to_string(), value);
            } else if item.scroll_unlocked == Some(true) {
                let Some(rules) = &scroll else { continue };
                let Ok(sim) = ScrollSimState::from_inventory_item(item) else { continue };
                let Ok(options) = rules.eligible_targets_for_scroll(
                    sim.item_id, sim.rarity, sim.level, sim.has_special_pool_slot(), &catalog,
                ) else { continue };
                let key = format!("scrolls:{}:{}", item.slot_index, item.uid);
                let free = format_slots(&sim, &[], &catalog).iter()
                    .filter(|s| available_build_scroll_slot(s)).count() as i32;
                limits.insert(format!("{key}/slots"), free);
                for opt in options {
                    if opt.prefix == 60609 && free > 0 {
                        limits.insert(key.clone(), opt.max_raw_value);
                        limits.insert(format!("{key}/min"), opt.min_raw_value);
                    }
                    if opt.prefix == 17193 && free > 0 {
                        limits.insert(format!("{key}/ultimate"), 1);
                    }
                }
            }
        }
        limits
    }).await.map_err(|e| e.to_string())
}

#[tauri::command]
fn list_stat_cap_targets_cmd(
    state: State<'_, AppState>,
) -> Result<Vec<StatCapTargetOption>, String> {
    let catalog = load_or_resolve_catalog(&state, None)?;
    let temper = load_or_resolve_temper_rules(&state, Feature::Equipment)
        .or_else(|_| TemperRules::load_embedded(nioh3_core::EmbeddedBuild::LATEST).map_err(|e| e.to_string()))?;
    let scroll = load_or_resolve_scroll_rules(&state)
        .or_else(|_| ScrollRules::load_embedded(nioh3_core::EmbeddedBuild::LATEST).map_err(|e| e.to_string()))?;
    Ok(list_stat_cap_targets(&catalog, &temper, &scroll))
}

#[tauri::command]
async fn solve_stat_cap_build_cmd(
    request: StatCapRequest,
    state: State<'_, AppState>,
) -> Result<StatCapResponse, String> {
    let catalog = load_or_resolve_catalog(&state, None)?;
    let temper = load_or_resolve_temper_rules(&state, Feature::Equipment)
        .or_else(|_| TemperRules::load_embedded(nioh3_core::EmbeddedBuild::LATEST).map_err(|e| e.to_string()))?;
    let scroll = load_or_resolve_scroll_rules(&state)
        .or_else(|_| ScrollRules::load_embedded(nioh3_core::EmbeddedBuild::LATEST).map_err(|e| e.to_string()))?;
    let snapshot = state.snapshot.lock().unwrap().clone();
    tauri::async_runtime::spawn_blocking(move || {
        solve_stat_cap_build(&request, snapshot.as_ref(), &catalog, &temper, &scroll)
    })
    .await
    .map_err(|e| format!("极限配装计算异常中断: {e}"))?
}

fn main() {
    diagnostics::init();
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            feedback::initialize(app.handle());
            Ok(())
        })
        .manage(AppState {
            watch_enabled: Arc::new(AtomicBool::new(true)),
            ..Default::default()
        })
        .invoke_handler(tauri::generate_handler![
            diagnostics::diagnostic_event,
            diagnostics::previous_panic,
            feedback::feedback_preview,
            feedback::submit_feedback,
            feedback::feedback_history,
            feedback::feedback_reply_counts,
            compatibility::refresh_compatibility,
            updates::check_desktop_update,
            updates::install_desktop_update,
            updates::cancel_desktop_update,
            updates::open_desktop_downloads,
            auto_detect_paths,
            read_slot_levels,
            get_offline_codex,
            pick_save_file,
            pick_catalog_dir,
            load_snapshot,
            reload_current_snapshot,
            close_session,
            check_game_status,
            toggle_watch_save,
            apply_staged_edits,
            list_save_backups,
            rollback_save_backup,
            inspect_scroll_planner,
            build_temper_limits,
            preview_scroll_round_cmd,
            plan_scroll_route_cmd,
            cancel_scroll_plan,
            inspect_soul_core_planner,
            plan_soul_core_route_cmd,
            cancel_soul_core_plan,
            inspect_equipment_planner,
            plan_equipment_grace_route_cmd,
            cancel_equipment_plan,
            list_stat_cap_targets_cmd,
            solve_stat_cap_build_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Nioh 3 Build Planner");
}

#[cfg(test)]
mod save_tests;
