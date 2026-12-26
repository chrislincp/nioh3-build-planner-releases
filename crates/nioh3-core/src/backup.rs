//! Rolling timestamped backup manager, quiescence reader, atomic NTFS file replacement,
//! and verified one-click rollback for Nioh 3 `SAVEDATA.BIN`.

use crate::checksum::verify_user_checksum;
use crate::crypto::{decrypt_user_save, CryptoError, USER_SAVE_SIZE};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use thiserror::Error;

pub const DEFAULT_MAX_BACKUPS: usize = 25;

#[derive(Debug, Error)]
pub enum BackupError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("crypto error: {0}")]
    Crypto(#[from] CryptoError),
    #[error("checksum error: {0}")]
    Checksum(#[from] crate::checksum::ChecksumError),
    #[error("save file changed during quiescence check (game may still be writing); please retry in 1 second")]
    FileChangingDuringRead,
    #[error("写入前存档已变化，已取消操作，请刷新后核对")]
    StaleSave,
    #[error("存档已替换，但磁盘复核失败。请停止写入并检查当前文件和写前备份")]
    ReadBackFailed,
    #[error("备份存档的版本或物品标识无法验证，已取消回滚")]
    UnsupportedBackup,
    #[error("备份来自游戏 Build {0}，与当前版本不同，已取消回滚")]
    BuildMismatch(String),
    #[error("backup `{0}` not found")]
    BackupNotFound(String),
    #[error("backup `{id}` integrity check failed: expected sha256 {expected}, got {actual}")]
    IntegrityMismatch {
        id: String,
        expected: String,
        actual: String,
    },
    #[error("backup `{0}` failed checksum validation; refusing to rollback")]
    InvalidBackupChecksum(String),
    #[error("target save file is locked by another process (close menu / return to Title Screen): {0}")]
    TargetLocked(String),
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupMeta {
    pub id: String,
    pub created_at_ms: u64,
    pub reason: String,
    pub source_path: String,
    #[serde(default)]
    pub game_build: Option<String>,
    pub sha256: String,
    pub size_bytes: usize,
    pub changes_count: usize,
    pub changes_summary: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollbackOutcome {
    pub restored_backup_id: String,
    pub pre_rollback_backup_id: String,
    pub target_path: String,
    pub restored_sha256: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:X}", hasher.finalize())
}

/// Derive a short deterministic folder key for a save path (without exposing Steam IDs).
pub fn save_scope_key(save_path: &Path) -> String {
    let norm = save_path.to_string_lossy().to_lowercase();
    sha256_hex(norm.as_bytes())[..12].to_string()
}

/// Read a save file and ensure it is quiescent (unchanged across `wait_ms`) before patching.
pub fn quiescence_read_save(path: &Path, wait_ms: u64) -> Result<(Vec<u8>, String), BackupError> {
    let b1 = fs::read(path)?;
    let h1 = sha256_hex(&b1);
    if wait_ms > 0 {
        std::thread::sleep(Duration::from_millis(wait_ms));
        let b2 = fs::read(path)?;
        let h2 = sha256_hex(&b2);
        if h1 != h2 {
            return Err(BackupError::FileChangingDuringRead);
        }
    }
    Ok((b1, h1))
}

#[cfg(windows)]
fn atomic_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    const MOVEFILE_REPLACE_EXISTING: u32 = 0x1;
    const MOVEFILE_WRITE_THROUGH: u32 = 0x8;
    extern "system" {
        fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    }
    let mut src_w: Vec<u16> = src.as_os_str().encode_wide().collect();
    src_w.push(0);
    let mut dst_w: Vec<u16> = dst.as_os_str().encode_wide().collect();
    dst_w.push(0);
    let ok = unsafe {
        MoveFileExW(
            src_w.as_ptr(),
            dst_w.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}

#[cfg(not(windows))]
fn atomic_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::rename(src, dst)
}

/// Atomically write verified `0x9001B0`-byte save bytes via same-directory temp file + sync + replace.
pub fn atomic_write_save(
    target_path: &Path,
    expected_sha: &str,
    bytes: &[u8],
) -> Result<Vec<u8>, BackupError> {
    write_with_replace(target_path, expected_sha, bytes, atomic_replace)
}

fn write_with_replace(
    target_path: &Path,
    expected_sha: &str,
    bytes: &[u8],
    replace: impl FnOnce(&Path, &Path) -> std::io::Result<()>,
) -> Result<Vec<u8>, BackupError> {
    if bytes.len() != USER_SAVE_SIZE {
        return Err(BackupError::Crypto(CryptoError::InvalidSize {
            expected: USER_SAVE_SIZE,
            actual: bytes.len(),
        }));
    }
    let parent = target_path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "target path has no parent")
    })?;
    let tmp_name = format!(
        "{}.nioh3planner.{}.tmp",
        target_path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("SAVEDATA.BIN"),
        now_ms()
    );
    let tmp_path = parent.join(tmp_name);
    let mut temp = fs::OpenOptions::new().write(true).create_new(true).open(&tmp_path)?;
    let commit = (|| -> Result<(), BackupError> {
        temp.write_all(bytes)?;
        temp.sync_all()?;
        drop(temp);
        // Verify the source again after preparing both backup and replacement.
        if sha256_hex(&fs::read(target_path)?) != expected_sha {
            return Err(BackupError::StaleSave);
        }
        replace(&tmp_path, target_path)
            .map_err(|e| BackupError::TargetLocked(e.to_string()))
    })();
    if let Err(e) = commit {
        let _ = fs::remove_file(&tmp_path);
        return Err(e);
    }
    let actual = fs::read(target_path).map_err(|_| BackupError::ReadBackFailed)?;
    if actual != bytes {
        return Err(BackupError::ReadBackFailed);
    }
    Ok(actual)
}

/// Create a timestamped rolling backup before writing to `source_path`.
pub fn create_rolling_backup(
    backup_root: &Path,
    source_path: &Path,
    raw_bytes: &[u8],
    reason: &str,
    changes_count: usize,
    changes_summary: Vec<String>,
    max_keep: usize,
    build: &str,
) -> Result<BackupMeta, BackupError> {
    fs::create_dir_all(backup_root)?;
    let ts = now_ms();
    let slug: String = reason
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .take(24)
        .collect();
    let id = format!("{ts}_{slug}");
    let slot_dir = backup_root.join(&id);
    fs::create_dir(&slot_dir)?;

    let sha = sha256_hex(raw_bytes);
    let bin_path = slot_dir.join("SAVEDATA.BIN");
    {
        let mut f = fs::File::create(&bin_path)?;
        f.write_all(raw_bytes)?;
        f.sync_all()?;
    }

    if fs::read(&bin_path)? != raw_bytes {
        return Err(BackupError::InvalidBackupChecksum(id));
    }
    let meta = BackupMeta {
        id: id.clone(),
        created_at_ms: ts,
        reason: reason.to_string(),
        source_path: source_path.display().to_string(),
        game_build: Some(build.to_owned()),
        sha256: sha,
        size_bytes: raw_bytes.len(),
        changes_count,
        changes_summary,
    };
    let meta_json = serde_json::to_string_pretty(&meta)
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
    let mut meta_file = fs::File::create(slot_dir.join("meta.json"))?;
    meta_file.write_all(meta_json.as_bytes())?;
    meta_file.sync_all()?;

    prune_old_backups(backup_root, max_keep);
    Ok(meta)
}

fn prune_old_backups(backup_root: &Path, max_keep: usize) {
    if max_keep == 0 {
        return;
    }
    let mut entries = list_backups(backup_root);
    if entries.len() <= max_keep {
        return;
    }
    // `list_backups` is sorted newest-first; remove older tail
    for old in entries.drain(max_keep..) {
        let dir = backup_root.join(&old.id);
        let _ = fs::remove_dir_all(dir);
    }
}

/// List all valid backups under `backup_root`, sorted newest-first.
pub fn list_backups(backup_root: &Path) -> Vec<BackupMeta> {
    let mut out = Vec::new();
    let Ok(rd) = fs::read_dir(backup_root) else {
        return out;
    };
    for ent in rd.flatten() {
        let dir = ent.path();
        if !dir.is_dir() {
            continue;
        }
        let meta_path = dir.join("meta.json");
        let bin_path = dir.join("SAVEDATA.BIN");
        if !meta_path.is_file() || !bin_path.is_file() {
            continue;
        }
        if let Ok(text) = fs::read_to_string(&meta_path) {
            if let Ok(meta) = serde_json::from_str::<BackupMeta>(&text) {
                if dir.file_name() == Some(std::ffi::OsStr::new(&meta.id)) {
                    out.push(meta);
                }
            }
        }
    }
    out.sort_by(|a, b| b.created_at_ms.cmp(&a.created_at_ms).then_with(|| b.id.cmp(&a.id)));
    out
}

/// Verify backup integrity & checksum, take a pre-rollback safety snapshot of `target_path`,
/// and atomically restore the selected backup.
pub fn rollback_to_backup(
    backup_root: &Path,
    backup_id: &str,
    target_path: &Path,
    expected_sha: &str,
    catalog: &crate::lfmb::GameCatalog,
    build: &str,
) -> Result<RollbackOutcome, BackupError> {
    if backup_id.is_empty() || !backup_id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_') {
        return Err(BackupError::BackupNotFound(backup_id.to_owned()));
    }
    let slot_dir: PathBuf = backup_root.join(backup_id);
    let meta_path = slot_dir.join("meta.json");
    let bin_path = slot_dir.join("SAVEDATA.BIN");
    if !meta_path.is_file() || !bin_path.is_file() {
        return Err(BackupError::BackupNotFound(backup_id.to_string()));
    }
    let meta: BackupMeta = serde_json::from_str(&fs::read_to_string(&meta_path)?)
        .map_err(|_| BackupError::BackupNotFound(backup_id.to_string()))?;

    if meta.id != backup_id || save_scope_key(Path::new(&meta.source_path)) != save_scope_key(target_path) {
        return Err(BackupError::BackupNotFound(backup_id.to_owned()));
    }
    if let Some(source) = meta.game_build {
        if source != build {
            return Err(BackupError::BuildMismatch(source));
        }
    }
    let backup_bytes = fs::read(&bin_path)?;
    let actual_sha = sha256_hex(&backup_bytes);
    if actual_sha != meta.sha256 {
        return Err(BackupError::IntegrityMismatch {
            id: backup_id.to_string(),
            expected: meta.sha256,
            actual: actual_sha,
        });
    }

    // Verify decrypted checksum before touching live save
    let plain = decrypt_user_save(&backup_bytes)?;
    let cs = verify_user_checksum(&plain)?;
    if !cs.valid {
        return Err(BackupError::InvalidBackupChecksum(backup_id.to_string()));
    }

    if !crate::parser::parse_user_save(&plain, "backup", catalog)
        .is_ok_and(|snapshot| snapshot.capabilities.inventory_error.is_none()
            && snapshot.capabilities.record_headers_valid)
    {
        return Err(BackupError::UnsupportedBackup);
    }

    // Snapshot current live file before rolling back so rollback itself is reversible
    let (cur_bytes, current_sha) = quiescence_read_save(target_path, 150)?;
    if current_sha != expected_sha {
        return Err(BackupError::StaleSave);
    }
    let pre_meta = create_rolling_backup(
        backup_root,
        target_path,
        &cur_bytes,
        "pre_rollback",
        0,
        vec![format!("回滚至 {backup_id} 前的自动保护快照")],
        DEFAULT_MAX_BACKUPS,
        build,
    )?;

    atomic_write_save(target_path, expected_sha, &backup_bytes)?;

    Ok(RollbackOutcome {
        restored_backup_id: backup_id.to_string(),
        pre_rollback_backup_id: pre_meta.id,
        target_path: target_path.display().to_string(),
        restored_sha256: actual_sha,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::{build_synthetic_encrypted_save, synthetic_catalog};
    use crate::parser::parse_user_save;
    use crate::patch::{apply_lock_patches, LockPatchOp};

    #[test]
    fn replacement_failure_and_interrupted_readback() {
        let root = std::env::temp_dir().join(format!("nioh3-replace-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let save = root.join("SAVEDATA.BIN");
        let old = vec![1u8; USER_SAVE_SIZE];
        let new = vec![2u8; USER_SAVE_SIZE];
        fs::write(&save, &old).unwrap();
        let hash = sha256_hex(&old);
        let denied = write_with_replace(&save, &hash, &new, |_, _| {
            Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
        });
        assert!(matches!(denied, Err(BackupError::TargetLocked(_))));
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        assert_eq!(fs::read(&save).unwrap(), old);
        let raced = write_with_replace(&save, &hash, &new, |tmp, path| {
            atomic_replace(tmp, path)?;
            fs::write(path, b"third party")
        });
        assert!(matches!(raced, Err(BackupError::ReadBackFailed)));
        assert_eq!(fs::read(&save).unwrap(), b"third party");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rolling_retention_is_scoped_and_ignores_incomplete_backups() {
        let root = std::env::temp_dir().join(format!("nioh3-retain-{}", std::process::id()));
        let source = root.join("A.BIN");
        let dir = root.join(save_scope_key(&source));
        fs::create_dir_all(dir.join("interrupted")).unwrap();
        fs::write(dir.join("interrupted/SAVEDATA.BIN"), b"partial").unwrap();
        for i in 0..=DEFAULT_MAX_BACKUPS {
            create_rolling_backup(&dir, &source, &[i as u8], &format!("step_{i:02}"),
                1, vec![], DEFAULT_MAX_BACKUPS, "27435997").unwrap();
        }
        let entries = list_backups(&dir);
        assert_eq!(entries.len(), DEFAULT_MAX_BACKUPS);
        assert_eq!(entries[0].reason, "step_25");
        assert_eq!(entries.last().unwrap().reason, "step_01");
        let other = root.join("B.BIN");
        assert_ne!(save_scope_key(&source), save_scope_key(&other));
        assert!(matches!(rollback_to_backup(&dir, &entries[0].id, &other, "", &synthetic_catalog(), "27435997"),
            Err(BackupError::BackupNotFound(_))));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rollback_accepts_base_layout_without_native_write_capability() {
        let root = std::env::temp_dir().join(format!("nioh3-recovery-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let path = root.join("SAVEDATA.BIN");
        let backups = root.join("backups");
        let original = build_synthetic_encrypted_save();
        fs::write(&path, &original).unwrap();
        let mut plain = decrypt_user_save(&original).unwrap();
        plain[crate::parser::V302_SETS_HINT - 0x2ef0 - 12] ^= 1;
        crate::checksum::patch_user_checksum(&mut plain).unwrap();
        let backup = crate::crypto::encrypt_user_save(&plain).unwrap();
        let cat = synthetic_catalog();
        let snap = parse_user_save(&backup, "copy", &cat).unwrap();
        assert!(!snap.capabilities.native_set_write_enabled);
        let meta = create_rolling_backup(&backups, &path, &backup, "test", 0, vec![], 5, "27435997").unwrap();
        rollback_to_backup(&backups, &meta.id, &path, &sha256_hex(&original), &cat, "27435997").unwrap();
        assert_eq!(fs::read(&path).unwrap(), backup);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rolling_backup_atomic_patch_and_rollback_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("nioh3_bak_test_{}", now_ms()));
        let bak_root = tmp.join("backups");
        let save_path = tmp.join("SAVEDATA.BIN");
        fs::create_dir_all(&tmp).unwrap();

        let cat = synthetic_catalog();
        let orig = build_synthetic_encrypted_save();
        fs::write(&save_path, &orig).unwrap();

        let snap0 = parse_user_save(&orig, "t0", &cat).unwrap();
        let target = snap0.items.iter().find(|i| i.inv_index == 0x1002).unwrap();
        assert!(!target.locked);

        // 1. Backup original, then patch & atomic write
        let meta = create_rolling_backup(
            &bak_root,
            &save_path,
            &orig,
            "rule_lock",
            1,
            vec!["锁定 童子切安纲".to_string()],
            5,
            "27435997",
        )
        .unwrap();
        let patched = apply_lock_patches(
            &orig,
            &[LockPatchOp {
                uid: target.uid,
                inv_index: target.inv_index,
                set_locked: true,
            }],
            &cat,
        )
        .unwrap();
        assert!(matches!(atomic_write_save(&save_path, "stale", &patched.encrypted_bytes), Err(BackupError::StaleSave)));
        assert_eq!(fs::read(&save_path).unwrap(), orig);
        let actual = atomic_write_save(&save_path, &snap0.fingerprint_sha256, &patched.encrypted_bytes).unwrap();
        assert_eq!(actual, patched.encrypted_bytes);

        let after_bytes = fs::read(&save_path).unwrap();
        assert_eq!(after_bytes, patched.encrypted_bytes);

        assert!(matches!(
            rollback_to_backup(&bak_root, &meta.id, &save_path, &sha256_hex(&after_bytes), &cat, "27649325"),
            Err(BackupError::BuildMismatch(_))
        ));
        assert_eq!(fs::read(&save_path).unwrap(), after_bytes);
        // 2. Rollback to backup and verify byte-exact restoration
        assert!(matches!(rollback_to_backup(&bak_root, &meta.id, &save_path, &snap0.fingerprint_sha256, &cat, "27435997"), Err(BackupError::StaleSave)));
        assert!(rollback_to_backup(&bak_root, "../other", &save_path, &sha256_hex(&after_bytes), &cat, "27435997").is_err());
        let rb = rollback_to_backup(&bak_root, &meta.id, &save_path, &sha256_hex(&after_bytes), &cat, "27435997").unwrap();
        assert_eq!(rb.restored_backup_id, meta.id);
        let restored = fs::read(&save_path).unwrap();
        assert_eq!(restored, orig);

        // 3. Both original backup and pre-rollback snapshot should be listed
        let listed = list_backups(&bak_root);
        assert_eq!(listed.len(), 2);

        let _ = fs::remove_dir_all(&tmp);
    }
}
