use crate::compat_manifest::{self, Feature, Manifest, Status, MAX_BYTES};
use crate::{find_game_archive_dir, manifest_build, planner_local_root, save_paths, AppState};
use nioh3_core::{
    parser::SaveSnapshot, scroll_sim::ScrollRules, temper_rules::TemperRules, EmbeddedBuild,
};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    io::Write,
    path::{Path, PathBuf},
    time::SystemTime,
};
use tauri::Manager;

const BUNDLED: &str = include_str!(concat!(env!("OUT_DIR"), "/compatibility.json"));
const PUBLIC_KEY: &str = match option_env!("NIOH3_UPDATER_PUBLIC_KEY") {
    Some(key) => key,
    None => "",
};
const FEATURES: [Feature; 7] = [
    Feature::Locks,
    Feature::Transfer,
    Feature::Native,
    Feature::Rollback,
    Feature::Equipment,
    Feature::SoulCore,
    Feature::Scroll,
];

pub struct Policy {
    manifest: Manifest,
    source: &'static str,
}

fn cache_path() -> PathBuf {
    planner_local_root().join("compatibility.json")
}

impl Default for Policy {
    fn default() -> Self {
        Self::load(BUNDLED, PUBLIC_KEY, &cache_path())
    }
}

impl Policy {
    fn load(bundled: &str, key: &str, path: &Path) -> Self {
        let mut policy = Self {
            manifest: compat_manifest::parse(bundled).expect("invalid embedded compatibility.json"),
            source: "bundled",
        };
        if !key.is_empty() && path.metadata().is_ok_and(|m| m.len() <= MAX_BYTES as u64) {
            if let Ok(bytes) = std::fs::read(path) {
                let _ = policy.accept(&bytes, key, None);
            }
        }
        policy
    }

    fn validate(&self, bytes: &[u8], key: &str) -> Result<Manifest, String> {
        let (next, _) = compat_manifest::verify(bytes, key)?;
        if next.revision < self.manifest.revision {
            return Err("远程配置较旧，已保留当前版本".into());
        }
        next.is_newer_than(&self.manifest)?;
        Ok(next)
    }

    fn accept(&mut self, bytes: &[u8], key: &str, cache: Option<&Path>) -> Result<(), String> {
        let next = self.validate(bytes, key)?;
        if next.revision == self.manifest.revision {
            return Ok(());
        }
        self.manifest = next;
        self.source = if cache.is_some() { "remote" } else { "cache" };
        if let Some(path) = cache {
            persist(path, bytes).map_err(|_| "配置已生效，但未能保存离线缓存")?;
        }
        Ok(())
    }
}

fn persist(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().unwrap();
    std::fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

async fn download(app: &tauri::AppHandle) -> Result<Vec<u8>, String> {
    if PUBLIC_KEY.is_empty() || cfg!(debug_assertions) {
        return Err("开发版使用内置配置".into());
    }
    crate::feeds::fetch("compatibility.json", |bytes| {
        // Reject an invalid or stale source before giving up on the backup.
        // accept() rechecks under the save lock in case another refresh won.
        app.state::<AppState>()
            .policy
            .lock()
            .unwrap()
            .validate(bytes, PUBLIC_KEY)?;
        Ok(bytes.to_vec())
    })
    .await
}

#[derive(Serialize)]
pub struct Refresh {
    message: String,
    session: Option<Projection>,
}

#[derive(Serialize)]
struct Projection {
    scope: String,
    snapshot: SaveSnapshot,
    compatibility: Report,
}

#[tauri::command]
pub async fn refresh_compatibility(app: tauri::AppHandle) -> Result<Refresh, String> {
    // Never hold the save lock during a network request. Publish the policy and
    // the new projection as a unit, without reopening the file or losing drafts.
    let downloaded = download(&app).await;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let _save = state.save_task.lock().map_err(|_| "存档任务异常")?;
        let result = downloaded.and_then(|bytes| {
            state
                .policy
                .lock()
                .unwrap()
                .accept(&bytes, PUBLIC_KEY, Some(&cache_path()))
        });
        let message = result.err().unwrap_or_else(|| "已核对在线兼容配置".into());
        let scope = state.current_scope.lock().unwrap().clone();
        let path = state.current_save_path.lock().unwrap().clone();
        let guard = state.snapshot.lock().unwrap();
        let session = if let (Some(scope), Some(path), Some(raw)) = (scope, path, guard.as_ref()) {
            let compatibility = evaluate_session(&state, raw, &path);
            let unchanged = state.session_report.lock().unwrap().as_ref() == Some(&compatibility);
            // Most checks have no effect. Avoid sending the full inventory again.
            if unchanged {
                None
            } else {
                let mut snapshot = raw.clone();
                project(&state, &mut snapshot, &compatibility);
                Some(Projection {
                    scope,
                    snapshot,
                    compatibility,
                })
            }
        } else {
            None
        };
        Ok(Refresh { message, session })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Debug, Serialize, Clone, PartialEq)]
pub struct Report {
    pub build: Option<String>,
    pub latest_verified: Option<String>,
    pub verified: bool,
    pub revision: u32,
    pub source: &'static str,
    pub mode: &'static str,
    pub disabled: BTreeMap<Feature, String>,
    pub planner_warnings: BTreeMap<Feature, &'static str>,
    pub reason: Option<String>,
    #[serde(skip)]
    reload_required: bool,
}

impl Report {
    pub fn check_batch(&self, request: &crate::ApplyStagedRequest) -> Result<(), String> {
        if !request.lock_ops.is_empty() {
            self.require(Feature::Locks)?;
        }
        if !request.transfer_ops.is_empty() {
            self.require(Feature::Transfer)?;
        }
        if !request.native_edits.is_empty() || !request.delete_native_set_indices.is_empty() {
            self.require(Feature::Native)?;
        }
        Ok(())
    }

    pub fn require(&self, feature: Feature) -> Result<(), String> {
        if let Some(reason) = self.disabled.get(&feature) {
            return Err(format!("{reason}。请在顶部查看兼容状态。"));
        }
        Ok(())
    }
}

pub(super) fn installed_build(archive: &Path) -> Option<String> {
    let steamapps = archive.ancestors().nth(3)?;
    let text = std::fs::read_to_string(steamapps.join("appmanifest_3681010.acf")).ok()?;
    manifest_build(&text)
        .filter(|id| {
            id.parse::<u64>()
                .is_ok_and(|n| n.to_string() == *id && n > 0)
        })
        .map(str::to_owned)
}

#[derive(PartialEq)]
struct RuleStamp {
    build: Option<String>,
    archive: Option<(PathBuf, SystemTime, u64)>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
enum RuleSource {
    Matched,
    Local,
    #[default]
    Embedded,
}

#[derive(Default)]
pub struct RuleCheck {
    stamp: Option<RuleStamp>,
    temper: Option<TemperRules>,
    scroll: Option<ScrollRules>,
    temper_source: RuleSource,
    scroll_source: RuleSource,
}

// Comparison determines confidence only. Prefer usable local tables even if
// the game has changed, and fall back independently for each rule family.
fn resolve_table<T: PartialEq>(
    build: Option<EmbeddedBuild>,
    local: Option<T>,
    embedded: fn(EmbeddedBuild) -> Option<T>,
    label: fn(&mut T) -> &mut String,
) -> (Option<T>, RuleSource) {
    let Some(mut local) = local else {
        return (
            embedded(build.unwrap_or(EmbeddedBuild::LATEST)),
            RuleSource::Embedded,
        );
    };
    let candidates: &[EmbeddedBuild] = match build.as_ref() {
        Some(known) => std::slice::from_ref(known),
        None => &[EmbeddedBuild::V3110, EmbeddedBuild::V3020],
    };
    // game_build is export metadata, not part of archive_03.bin.
    let local_label = label(&mut local).clone();
    for &version in candidates {
        let Some(mut base) = embedded(version) else {
            continue;
        };
        label(&mut local).clone_from(label(&mut base));
        if local == base {
            return (Some(local), RuleSource::Matched);
        }
    }
    *label(&mut local) = local_label;
    (Some(local), RuleSource::Local)
}

impl RuleCheck {
    fn check(&mut self, dir: Option<&Path>, build: Option<&str>) {
        let archive = dir.and_then(|dir| {
            let file = dir.join("archive_03.bin");
            let meta = file.metadata().ok()?;
            Some((file, meta.modified().ok()?, meta.len()))
        });
        let stamp = RuleStamp {
            build: build.map(str::to_owned),
            archive,
        };
        if self.stamp.as_ref() == Some(&stamp) {
            return;
        }
        let data = stamp
            .archive
            .as_ref()
            .and_then(|(file, ..)| std::fs::read(file).ok());
        self.resolve_tables(
            build,
            data.as_deref()
                .and_then(|data| TemperRules::load_from_archive(data).ok()),
            data.as_deref()
                .and_then(|data| ScrollRules::load_from_archive(data).ok()),
        );
        self.stamp = Some(stamp);
    }

    fn resolve_tables(
        &mut self,
        build: Option<&str>,
        temper: Option<TemperRules>,
        scroll: Option<ScrollRules>,
    ) {
        let version = build.and_then(EmbeddedBuild::for_steam_id);
        (self.temper, self.temper_source) = resolve_table(
            version,
            temper.filter(|r| !r.items.is_empty() && !r.effects.is_empty()),
            |v| TemperRules::load_embedded(v).ok(),
            |r| &mut r.game_build,
        );
        (self.scroll, self.scroll_source) = resolve_table(
            version,
            scroll.filter(|r| !r.scroll_items.is_empty() && !r.effects.is_empty()),
            |v| ScrollRules::load_embedded(v).ok(),
            |r| &mut r.game_build,
        );
    }

    pub(super) fn scroll_for(&self, build: Option<&str>) -> Option<&ScrollRules> {
        self.stamp
            .as_ref()
            .filter(|s| s.build.as_deref() == build)?;
        self.scroll.as_ref()
    }

    pub(super) fn temper_for(&self, build: Option<&str>) -> Option<&TemperRules> {
        self.stamp
            .as_ref()
            .filter(|s| s.build.as_deref() == build)?;
        self.temper.as_ref()
    }
}

pub fn evaluate(state: &AppState, snapshot: &SaveSnapshot, path: &Path) -> Report {
    let archive = find_game_archive_dir();
    let build = archive.as_deref().and_then(installed_build);
    #[cfg(test)]
    let build = state.test_build.map(str::to_owned).or(build);
    let mut rules = state.rule_check.lock().unwrap();
    rules.check(archive.as_deref(), build.as_deref());
    let policy = state.policy.lock().unwrap();
    let blocked = if save_paths::is_managed_backup(path) {
        Some("滚动备份仅供查看，请在原存档的工作台回滚")
    } else {
        None
    };
    assess(&policy, snapshot, build, blocked, &rules)
}

fn assess(
    policy: &Policy,
    snapshot: &SaveSnapshot,
    build: Option<String>,
    blocked: Option<&str>,
    rules: &RuleCheck,
) -> Report {
    use Feature::*;
    let caps = &snapshot.capabilities;
    let manifest = &policy.manifest;
    let rule = build.as_ref().and_then(|id| manifest.builds.get(id));
    let verified = rule.is_some_and(|r| r.status == Status::Verified);
    let client = semver::Version::parse(env!("CARGO_PKG_VERSION")).unwrap();
    let latest_verified = manifest
        .builds
        .iter()
        .filter(|(_, r)| r.status == Status::Verified)
        .max_by_key(|(id, _)| id.parse::<u64>().unwrap())
        .map(|(id, _)| id.clone());
    let mut reason = blocked
        .or(caps
            .inventory_error
            .as_deref()
            .filter(|_| !caps.relocated_inventory_valid))
        .map(str::to_owned);
    if !caps.record_headers_valid {
        reason.get_or_insert("背包或仓库物品记录格式异常".into());
    }

    // Version gates apply to every disk mutation, including rollback. Explicit
    // feature stops and save structure checks still apply to read-only planners.
    let write_block = match rule {
        None if build.is_none() => Some("无法确认 Steam 游戏版本".to_owned()),
        None => Some("此游戏版本尚未验证".to_owned()),
        Some(r) if r.status == Status::Blocked => Some("此游戏版本暂不支持写入".to_owned()),
        Some(r) if r.min_client > client => {
            Some(format!("请升级至工坊 {} 或更高版本", r.min_client))
        }
        _ => caps.inventory_error.clone(),
    };
    let mut disabled = rule.map(|r| r.disabled.clone()).unwrap_or_default();
    let mut disable = |feature, message: &str| {
        disabled
            .entry(feature)
            .or_insert_with(|| message.to_owned());
    };
    if let Some(message) = &write_block {
        for feature in [Locks, Transfer, Native, Rollback] {
            disable(feature, message);
        }
    }
    if !caps.write_lock_enabled {
        disable(Locks, "无法核对战斗准备中的物品引用");
    }
    if !caps.transfer_enabled {
        disable(Transfer, "背包或仓库槽位未通过校验");
    }
    if !caps.native_set_write_enabled {
        disable(Native, "战斗准备表、槽位引用或绘卷区未通过写入校验");
    }
    if build.is_some() {
        // Existing sets can have different shortcut banks. Validate the requested
        // loadout in NativeLoadout::write instead of rejecting unrelated slots.
        if snapshot.character.is_none() {
            disable(Native, "角色等级或初始属性未通过复核");
        }
        if snapshot.anchors.onmyo_box_offset.is_none() {
            disable(Locks, "无法核对阴阳箱占用");
        }
    }
    if !caps.scroll_layout_valid {
        disable(Scroll, "绘卷区布局不符");
    }
    if snapshot.temper_context.is_none() {
        disable(Equipment, "未识别锻造铺进度");
        disable(SoulCore, "未识别魂核加工进度");
    }
    if !caps.smith_permissions_valid {
        disable(Equipment, "未识别锻造铺加工权限表");
    }
    if !caps.soul_permissions_valid {
        disable(SoulCore, "未识别魂核加工权限表");
    }
    if rules.temper.is_none() {
        disable(Equipment, "无法读取锻造铺规则");
        disable(SoulCore, "无法读取魂核规则");
    }
    if rules.scroll.is_none() {
        disable(Scroll, "无法读取绘卷规则");
    }
    if let Some(error) = &reason {
        disabled = FEATURES.into_iter().map(|f| (f, error.clone())).collect();
    }
    let mut planner_warnings = BTreeMap::new();
    for (feature, source) in [
        (Equipment, rules.temper_source),
        (SoulCore, rules.temper_source),
        (Scroll, rules.scroll_source),
    ] {
        if disabled.contains_key(&feature) {
            continue;
        }
        let warning = match source {
            RuleSource::Embedded => "未能读取本机规则，已使用内置规则",
            RuleSource::Local => "本机规则与内置规则有差异",
            RuleSource::Matched if caps.relocated_inventory_valid => "当前存档布局未经实机验证",
            RuleSource::Matched if !verified || write_block.is_some() => "当前游戏版本未经验证",
            RuleSource::Matched => continue,
        };
        planner_warnings.insert(feature, warning);
    }
    let mode = if disabled.len() == FEATURES.len() {
        reason.get_or_insert("所有写入和规划功能均已停用，请查看兼容详情".into());
        "read_only"
    } else if verified && disabled.is_empty() && planner_warnings.is_empty() {
        "verified"
    } else {
        "compatible"
    };
    Report {
        build,
        latest_verified,
        verified,
        revision: manifest.revision,
        source: policy.source,
        mode,
        disabled,
        planner_warnings,
        reason,
        reload_required: false,
    }
}

pub fn project(state: &AppState, snapshot: &mut SaveSnapshot, report: &Report) {
    use Feature::*;
    *state.session_report.lock().unwrap() = Some(report.clone());
    let allowed = |feature| !report.disabled.contains_key(&feature);
    let caps = &mut snapshot.capabilities;
    caps.write_lock_enabled = allowed(Locks);
    caps.bulk_unlock_enabled = allowed(Locks);
    caps.native_set_write_enabled = allowed(Native);
    caps.transfer_enabled = allowed(Transfer);
    caps.read_only = ![Locks, Transfer, Native, Rollback].into_iter().any(allowed);
    caps.lock_bit_verified_live &= report.verified;
    if allowed(Scroll) {
        if let Some(catalog) = state.catalog.lock().unwrap().as_ref() {
            let rules = state.rule_check.lock().unwrap();
            if let Some(scroll) = rules.scroll_for(report.build.as_deref()) {
                crate::add_scroll_previews(snapshot, scroll, &catalog.data);
            }
        }
    }
}

pub fn current(state: &AppState) -> Result<Report, String> {
    let path = state
        .current_save_path
        .lock()
        .unwrap()
        .clone()
        .ok_or("请先加载存档")?;
    let guard = state.snapshot.lock().unwrap();
    let snapshot = guard.as_ref().ok_or("请先加载存档")?;
    Ok(evaluate_session(state, snapshot, &path))
}

// Refreshing the manifest can change permissions for the current Build, but
// must never bind an already-open snapshot to a newly installed game.
fn evaluate_session(state: &AppState, snapshot: &SaveSnapshot, path: &Path) -> Report {
    let mut report = evaluate(state, snapshot, path);
    if state
        .session_report
        .lock()
        .unwrap()
        .as_ref()
        .is_some_and(|last| last.reload_required || last.build != report.build)
    {
        let message = "检测到游戏版本变化，请重新读取存档后再操作";
        report.disabled = FEATURES
            .into_iter()
            .map(|f| (f, message.to_owned()))
            .collect();
        report.planner_warnings.clear();
        report.reason = Some(message.to_owned());
        report.mode = "read_only";
        report.reload_required = true;
    }
    report
}

// Keep historical regression scenarios independent of future channel revisions.
#[cfg(test)]
pub(crate) fn sample_policy() -> Policy {
    let manifest = compat_manifest::parse(r#"{
          "schema":1, "revision":3, "builds":{
            "27435997":{"status":"verified","min_client":"0.1.0"},
            "101":{"status":"blocked","min_client":"0.1.0"},
            "102":{"status":"verified","min_client":"99.0.0"},
            "103":{"status":"compatible","min_client":"0.1.0","disabled":{"transfer":"转仓待核对","scroll":"绘卷未验证"}}
          }
        }"#).unwrap();
    Policy {
        manifest,
        source: "bundled",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nioh3_core::{
        fixtures::{build_synthetic_encrypted_save, synthetic_catalog},
        parser::{parse_user_save, CharacterStats, TemperContext},
    };

    fn snapshot() -> SaveSnapshot {
        let mut s = parse_user_save(
            &build_synthetic_encrypted_save(),
            "copy",
            &synthetic_catalog(),
        )
        .unwrap();
        s.character = Some(CharacterStats {
            level: 1,
            attributes: [5; 7],
            initial_attributes: [5; 7],
            amrita: None,
            max_reachable_level: 1,
            samurai_guardian_spirit_id: None,
            ninja_guardian_spirit_id: None,
            guardian_spirits: Vec::new(),
        });
        s.native_sets.clear();
        s.anchors.onmyo_box_offset = Some(123);
        s.temper_context = Some(TemperContext::default());
        s.capabilities.smith_permissions_valid = true;
        s.capabilities.soul_permissions_valid = true;
        s
    }

    fn assess_build(s: &SaveSnapshot, id: &str) -> Report {
        assess(
            &sample_policy(),
            s,
            Some(id.into()),
            None,
            &RuleCheck {
                stamp: None,
                temper_source: RuleSource::Matched,
                scroll_source: RuleSource::Matched,
                temper: Some(TemperRules::load_embedded_default().unwrap()),
                scroll: Some(ScrollRules::load_embedded_default().unwrap()),
            },
        )
    }

    #[test]
    fn three_modes_unknown_build_write_lockout_and_independent_local_guards() {
        let mut s = snapshot();
        assert_eq!(assess_build(&s, "27435997").mode, "verified");
        // Unknown build: writes and rollback are disabled by default; verified-rule planners stay open.
        let unknown = assess_build(&s, "27649325");
        assert_eq!(unknown.mode, "compatible");
        assert_eq!(
            unknown.disabled.keys().copied().collect::<Vec<_>>(),
            [
                Feature::Locks,
                Feature::Transfer,
                Feature::Native,
                Feature::Rollback
            ]
        );
        assert!(unknown.require(Feature::Equipment).is_ok());
        assert!(unknown.require(Feature::SoulCore).is_ok());
        assert!(unknown.require(Feature::Scroll).is_ok());
        for id in ["101", "102"] {
            let restricted = assess_build(&s, id);
            assert_eq!(restricted.mode, "compatible");
            assert!(restricted.disabled.keys().eq(unknown.disabled.keys()));
            assert_eq!(restricted.planner_warnings.len(), 3);
        }
        assert!(assess_build(&s, "102").disabled[&Feature::Native].contains("99.0.0"));
        // Verified build with a single disabled capability degrades to compatible mode.
        s.capabilities.smith_permissions_valid = false;
        let partial = assess_build(&s, "27435997");
        assert_eq!(partial.mode, "compatible");
        assert_eq!(
            partial.disabled.keys().copied().collect::<Vec<_>>(),
            [Feature::Equipment]
        );
        // Native-set failure disables Native without locking out Locks or Rollback.
        s.capabilities.native_set_write_enabled = false;
        let guarded = assess_build(&s, "27435997");
        assert!(guarded.require(Feature::Native).is_err());
        assert!(guarded.require(Feature::Locks).is_ok());
        assert!(guarded.require(Feature::Rollback).is_ok());
        // Dual-style shortcut mismatch on an existing native set does not block Native writes.
        let mut with_set = snapshot();
        with_set.native_sets = parse_user_save(
            &build_synthetic_encrypted_save(),
            "copy",
            &synthetic_catalog(),
        )
        .unwrap()
        .native_sets;
        with_set.native_sets[0].attributes = None;
        with_set.native_sets[0].shortcuts = None;
        assert_eq!(assess_build(&with_set, "27435997").mode, "verified");
        with_set.character = None;
        assert!(assess_build(&with_set, "27435997")
            .require(Feature::Native)
            .is_err());
        s.capabilities.inventory_error = Some("UID 冲突".into());
        let bad = assess_build(&s, "27435997");
        assert_eq!(bad.mode, "read_only");
        assert!(FEATURES.iter().all(|f| bad.require(*f).is_err()));
    }

    #[test]
    fn unknown_build_never_projects_writes_and_archive_checks_are_independent() {
        use Feature::*;
        let mut s = snapshot();
        let policy = Policy::default();
        let rules = RuleCheck {
            temper: Some(TemperRules::load_embedded_default().unwrap()),
            scroll: None,
            ..Default::default()
        };
        let absent = assess(&policy, &s, None, None, &rules);
        assert_eq!(absent.mode, "compatible");
        assert!(absent.require(Equipment).is_ok() && absent.require(SoulCore).is_ok());
        assert!(absent.require(Scroll).is_err());

        let unknown = assess(&policy, &s, Some("99999999999".into()), None, &rules);
        assert!(unknown.require(Equipment).is_ok() && unknown.require(SoulCore).is_ok());
        assert!(unknown.require(Scroll).is_err());
        assert_eq!(unknown.mode, "compatible");
        let state = AppState::default();
        project(&state, &mut s, &unknown);
        let caps = &s.capabilities;
        assert!(caps.read_only && !caps.transfer_enabled && !caps.native_set_write_enabled);
        assert!(
            !caps.write_lock_enabled && !caps.bulk_unlock_enabled && !caps.lock_bit_verified_live
        );
        assert!(unknown.require(Rollback).is_err());
        let no_rules = assess(&policy, &s, unknown.build, None, &RuleCheck::default());
        assert_eq!(no_rules.mode, "read_only");
    }

    #[test]
    fn save_only_planning_uses_cached_bundles_and_preserves_local_guards() {
        use Feature::*;
        let mut rules = RuleCheck::default();
        let policy = sample_policy();
        let mut s = snapshot();
        for id in [None, Some("99999999"), Some("27435997"), None] {
            rules.check(None, id);
            let version = id
                .and_then(EmbeddedBuild::for_steam_id)
                .unwrap_or(EmbeddedBuild::LATEST);
            assert_eq!(
                rules.temper_for(id).unwrap().game_build,
                TemperRules::load_embedded(version).unwrap().game_build
            );
            assert_eq!(
                rules.scroll_for(id).unwrap().game_build,
                ScrollRules::load_embedded(version).unwrap().game_build
            );
            assert!(rules.temper_for(Some("other")).is_none());
            assert!(rules.scroll_for(Some("other")).is_none());
            let report = assess(&policy, &s, id.map(str::to_owned), None, &rules);
            assert_eq!(report.mode, "compatible");
            assert!(report.reason.is_none());
            for f in [Equipment, SoulCore, Scroll] {
                assert!(report.require(f).is_ok());
                assert!(report.planner_warnings[&f].contains("内置规则"));
            }
            for f in [Locks, Transfer, Native, Rollback] {
                assert_eq!(report.require(f).is_ok(), id == Some("27435997"));
            }
        }

        let backup = assess(&policy, &s, None, Some("滚动备份"), &rules);
        assert!(FEATURES.iter().all(|f| backup.require(*f).is_err()));
        s.capabilities.scroll_layout_valid = false;
        s.capabilities.soul_permissions_valid = false;
        let partial = assess(&policy, &s, None, None, &rules);
        assert!(partial.require(Scroll).is_err() && partial.require(SoulCore).is_err());
        assert!(partial.require(Equipment).is_ok());
        s.temper_context = None;
        let missing_context = assess(&policy, &s, None, None, &rules);
        assert_eq!(missing_context.mode, "read_only");
        assert!(missing_context.planner_warnings.is_empty());
        let mut bad = snapshot();
        bad.capabilities.record_headers_valid = false;
        let invalid = assess(&policy, &bad, None, None, &rules);
        assert!(FEATURES.iter().all(|f| invalid.require(*f).is_err()));
    }

    #[test]
    fn tagged_legacy_arrays_allow_predictions_but_never_writes() {
        use nioh3_core::{checksum::patch_user_checksum, crypto::decrypt_user_save};
        use Feature::*;
        let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
        let start = 0x176F6E - 12;
        plain.copy_within(start..0x310000, start - 0x2A0);
        let parse = |data: &[u8]| parse_user_save(data, "legacy", &synthetic_catalog()).unwrap();
        patch_user_checksum(&mut plain).unwrap();
        let mut s = parse(&plain);
        assert!(s.capabilities.relocated_inventory_valid);
        assert!(s.capabilities.inventory_error.is_some());
        assert!(s.capabilities.read_only && !s.capabilities.native_set_write_enabled);
        s.temper_context = Some(TemperContext::default());
        s.capabilities.smith_permissions_valid = true;
        s.capabilities.soul_permissions_valid = true;
        let report = assess_build(&s, "27435997");
        assert!(report
            .planner_warnings
            .keys()
            .copied()
            .eq([Equipment, SoulCore, Scroll]));
        assert!([Locks, Transfer, Native, Rollback]
            .iter()
            .all(|&f| report.require(f).is_err()));

        // Empty storehouses are still identifiable from the array header.
        plain[0x18D75A..0x270066 - 12].fill(0);
        patch_user_checksum(&mut plain).unwrap();
        let empty = parse(&plain);
        assert!(empty.capabilities.relocated_inventory_valid);
        assert!(empty.capabilities.read_only);
        assert!(assess_build(&empty, "27435997").require(Scroll).is_ok());

        plain[start - 0x2A0] ^= 1;
        assert_eq!(assess_build(&parse(&plain), "27435997").mode, "read_only");
        patch_user_checksum(&mut plain).unwrap();
        assert!(!parse(&plain).capabilities.scroll_layout_valid);
        plain[0x270066 - 12] ^= 1;
        patch_user_checksum(&mut plain).unwrap();
        assert_eq!(assess_build(&parse(&plain), "27435997").mode, "read_only");
    }

    #[test]
    fn unknown_build_resolves_all_planner_commands_without_authorizing_a_batch() {
        use Feature::*;
        let state = AppState {
            test_build: Some("99999999"),
            policy: std::sync::Mutex::new(sample_policy()),
            snapshot: std::sync::Mutex::new(Some(snapshot())),
            current_save_path: std::sync::Mutex::new(Some(PathBuf::from("copy"))),
            ..Default::default()
        };
        for feature in [Equipment, SoulCore] {
            assert!(crate::load_or_resolve_temper_rules(&state, feature).is_ok());
        }
        assert!(crate::load_or_resolve_scroll_rules(&state).is_ok());
        let report = current(&state).unwrap();
        let request = serde_json::from_value(serde_json::json!({
            "save_scope":"copy", "expected_fingerprint_sha256":"test",
            "lock_ops":[{"uid":1, "inv_index":2, "set_locked":true}],
            "transfer_ops":[{"uid":2, "inv_index":3, "direction":"to_storehouse"}]
        }))
        .unwrap();
        assert!(report.check_batch(&request).is_err());
        assert!(report.require(Rollback).is_err());
    }

    #[test]
    fn refresh_after_build_change_cannot_reauthorize_an_old_session() {
        let mut s = snapshot();
        let state = AppState {
            test_build: Some("27435997"),
            policy: std::sync::Mutex::new(sample_policy()),
            ..Default::default()
        };
        let old = assess_build(&s, "27649325");
        project(&state, &mut s, &old);
        let path = Path::new("copy");
        let mut raw = snapshot();
        let refresh = evaluate_session(&state, &raw, path);
        assert!(refresh.reload_required);
        project(&state, &mut s, &refresh);
        let repeated = evaluate_session(&state, &raw, path);
        assert!(FEATURES.iter().all(|f| repeated.require(*f).is_err()));
        let reopened = evaluate(&state, &raw, path);
        project(&state, &mut raw, &reopened);
        assert!(evaluate_session(&state, &raw, path)
            .require(Feature::Rollback)
            .is_ok());
    }

    #[test]
    #[ignore = "requires NIOH3_TEST_COPY with a relocated table and empty storehouse, read only"]
    fn shifted_save_uses_read_only_planners_on_new_build() {
        use Feature::*;
        let bytes = std::fs::read(std::env::var_os("NIOH3_TEST_COPY").unwrap()).unwrap();
        let catalog = nioh3_core::lfmb::GameCatalog::load_embedded_default().unwrap();
        let mut s = parse_user_save(&bytes, "copy", &catalog).unwrap();
        assert!(s.character.as_ref().unwrap().amrita.is_some());
        assert_eq!(s.stats.storehouse_equipment, 0);
        assert!(!s.native_sets.is_empty());
        assert!(s
            .native_sets
            .iter()
            .all(|set| set.missing_count == 0 && set.shortcuts.is_some()));
        assert!(s.stats.unknown_count > 0);
        let verified = assess_build(&s, "27435997");
        assert_eq!(verified.mode, "verified");
        assert!(verified.require(Native).is_ok());
        // Model matching archive rules, without using the player's installed game.
        let unknown = assess_build(&s, "27649325");
        assert_eq!(unknown.mode, "compatible");
        assert!([Equipment, SoulCore, Scroll]
            .iter()
            .all(|&f| unknown.require(f).is_ok()));
        assert!([Locks, Transfer, Native, Rollback]
            .iter()
            .all(|&f| unknown.require(f).is_err()));
        project(&AppState::default(), &mut s, &unknown);
        assert!(s.capabilities.read_only);
    }

    #[test]
    fn blocked_component_rejects_whole_batch_and_preview() {
        let mut s = snapshot();
        let report = assess_build(&s, "103");
        let mut request: crate::ApplyStagedRequest = serde_json::from_value(serde_json::json!({
            "save_scope":"copy", "expected_fingerprint_sha256":"test",
            "lock_ops":[{"uid":1, "inv_index":2, "set_locked":true}],
            "transfer_ops":[{"uid":2, "inv_index":3, "direction":"to_storehouse"}]
        }))
        .unwrap();
        assert!(report.check_batch(&request).unwrap_err().contains("转仓"));
        request.transfer_ops.clear();
        assert!(report.check_batch(&request).is_ok());
        assert!(report.require(Feature::Scroll).is_err());
        project(&AppState::default(), &mut s, &report);
        assert!(!s.capabilities.transfer_enabled && s.capabilities.write_lock_enabled);
        assert!(!s.capabilities.lock_bit_verified_live);
        request.delete_native_set_indices.push(0);
        s.capabilities.native_set_write_enabled = false;
        assert!(assess_build(&s, "103").check_batch(&request).is_err());
    }

    #[test]
    fn offline_boot_uses_newest_authenticated_revision() {
        // Public test vectors only, signed with a discarded temporary key.
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../test-data/compatibility.json")).unwrap();
        let key = fixtures["pubkey"].as_str().unwrap();
        let bundled = fixtures["10"]["payload"].as_str().unwrap();
        let newer = fixtures["11"].to_string();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("compatibility.json");
        let boot = || Policy::load(bundled, key, &path);
        let mut policy = boot();
        assert_eq!(policy.source, "bundled");
        policy.accept(newer.as_bytes(), key, Some(&path)).unwrap();
        assert_eq!(policy.source, "remote");
        let mut offline = boot();
        assert_eq!(offline.source, "cache");
        assert_eq!(offline.manifest.revision, 11);
        assert!(offline
            .accept(fixtures["10"].to_string().as_bytes(), key, Some(&path))
            .is_err());
        assert_eq!(boot().manifest.revision, 11);
        let newer_installer = Policy::load(&bundled.replace("10,", "12,"), key, &path);
        assert_eq!(newer_installer.manifest.revision, 12);
        std::fs::write(&path, newer.replace("27435997", "27649325")).unwrap();
        assert_eq!(boot().manifest.revision, 10);
    }

    #[test]
    fn bundled_versions_select_exact_rules_and_gate_unverified_writes() {
        use EmbeddedBuild::*;
        use Feature::*;
        let s = snapshot();
        let policy = Policy {
            manifest: compat_manifest::parse(include_str!("../../compatibility.json")).unwrap(),
            source: "bundled",
        };
        let mut rules = RuleCheck::default();
        let temper = |v| Some(TemperRules::load_embedded(v).unwrap());
        let scroll = |v| Some(ScrollRules::load_embedded(v).unwrap());
        let report = |id: &str, r: &RuleCheck| assess(&policy, &s, Some(id.into()), None, r);
        rules.resolve_tables(Some("27435997"), temper(V3020), scroll(V3020));
        assert_eq!(report("27435997", &rules).mode, "verified");
        rules.resolve_tables(Some("27649325"), temper(V3110), scroll(V3110));
        let current = report("27649325", &rules);
        assert_eq!(current.mode, "verified");
        assert_eq!(current.latest_verified.as_deref(), Some("27649325"));
        assert!(current.verified);
        assert!(current.disabled.is_empty());
        assert_eq!(
            rules.scroll.as_ref().unwrap().game_build,
            nioh3_core::LATEST_RULES_BUILD
        );

        rules.resolve_tables(Some("27649325"), temper(V3020), scroll(V3110));
        let partial = report("27649325", &rules);
        assert!(partial.disabled.is_empty());
        assert_eq!(partial.mode, "compatible");
        assert!(partial
            .planner_warnings
            .keys()
            .copied()
            .eq([Equipment, SoulCore]));
        assert_eq!(rules.temper_source, RuleSource::Local);
        assert_eq!(rules.scroll_source, RuleSource::Matched);
        rules.resolve_tables(Some("27649325"), temper(V3110), scroll(V3020));
        let partial = report("27649325", &rules);
        assert!(partial.disabled.is_empty());
        assert!(partial.planner_warnings.keys().copied().eq([Scroll]));
        rules.resolve_tables(Some("27435997"), temper(V3110), scroll(V3110));
        assert_eq!(rules.temper_source, RuleSource::Local);
        assert_eq!(rules.scroll_source, RuleSource::Local);

        for version in [V3020, V3110] {
            rules.resolve_tables(Some("99999999"), temper(version), scroll(version));
            assert_eq!(report("99999999", &rules).disabled.len(), 4);
        }
        let mut changed = scroll(V3110).unwrap();
        changed.effects[0].val_base ^= 1;
        for id in [None, Some("99999999")] {
            rules.resolve_tables(id, None, Some(changed.clone()));
            assert_eq!(rules.scroll.as_ref(), Some(&changed));
            assert_eq!(rules.scroll_source, RuleSource::Local);
            assert_eq!(rules.temper_source, RuleSource::Embedded);
            let unknown = assess(&policy, &s, id.map(str::to_owned), None, &rules);
            assert_eq!(unknown.disabled.len(), 4);
            assert_eq!(unknown.planner_warnings.len(), 3);
            assert!(unknown.require(Scroll).is_ok());
        }
    }

    #[test]
    #[ignore = "requires a Steam installation or NIOH3_ARCHIVE_DIR, reads archive_03.bin only"]
    fn installed_rules_match_embedded_baseline() {
        let dir = std::env::var_os("NIOH3_ARCHIVE_DIR")
            .map(PathBuf::from)
            .or_else(find_game_archive_dir)
            .expect("找不到游戏归档目录");
        let build = installed_build(&dir).unwrap_or_else(|| "未检测到".into());
        let mut rules = RuleCheck::default();
        rules.check(Some(&dir), Some(&build));
        println!(
            "Build {build} 装备与魂核 {}，绘卷 {}",
            rules.temper_source == RuleSource::Matched,
            rules.scroll_source == RuleSource::Matched
        );
        assert!(
            rules.temper_source == RuleSource::Matched
                && rules.scroll_source == RuleSource::Matched,
            "归档不可读或存在规则差异，请逐项核对后再标记适配"
        );
        assert!(rules.temper_for(Some("other")).is_none());
        assert!(rules.scroll_for(Some("other")).is_none());
    }

    #[test]
    #[ignore = "requires Steam Build 27649325, reads archive_03.bin and archive_17.bin"]
    fn installed_v3110_catalog_matches_embedded() {
        use nioh3_core::lfmb::GameCatalog;
        let dir = std::env::var_os("NIOH3_ARCHIVE_DIR")
            .map(PathBuf::from)
            .or_else(find_game_archive_dir)
            .expect("找不到游戏归档目录");
        assert_eq!(installed_build(&dir).as_deref(), Some("27649325"));
        let mut actual = GameCatalog::load_from_game_archive_dir(&dir).unwrap();
        let bundled = GameCatalog::load_embedded(EmbeddedBuild::V3110).unwrap();
        actual.source.clone_from(&bundled.source);
        assert!(serde_json::to_value(actual).unwrap() == serde_json::to_value(bundled).unwrap());
    }

    #[test]
    fn invalid_cache_is_rejected_and_truncated_archive_uses_embedded_rules() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("archive_03.bin");
        let mut data = [0u8; 32];
        data[..4].copy_from_slice(b"LFMB");
        data[8..16].copy_from_slice(&2048u64.to_le_bytes());
        std::fs::write(&file, data).unwrap();
        let mut rules = RuleCheck::default();
        rules.check(Some(dir.path()), Some("27435997"));
        assert_eq!(rules.temper_source, RuleSource::Embedded);
        assert_eq!(rules.scroll_source, RuleSource::Embedded);
        assert!(rules.temper.is_some() && rules.scroll.is_some());
        let mut policy = Policy::default();
        let rev = policy.manifest.revision;
        let cache = dir.path().join("cached.json");
        persist(&cache, b"previous").unwrap();
        assert!(policy.accept(BUNDLED.as_bytes(), "", Some(&cache)).is_err());
        assert_eq!(policy.manifest.revision, rev);
        assert_eq!(std::fs::read(&cache).unwrap(), b"previous");
        persist(&cache, b"next").unwrap();
        assert_eq!(std::fs::read(cache).unwrap(), b"next");
    }
}
