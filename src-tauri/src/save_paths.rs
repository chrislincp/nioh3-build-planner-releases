use super::{list_backups, planner_local_root, SaveCandidate};
use std::path::{Path, PathBuf};

fn steam_root() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|dir| {
        PathBuf::from(dir)
            .join("KoeiTecmo")
            .join("NIOH3")
            .join("Savedata")
    })
}

pub(super) fn is_slot(name: &str) -> bool {
    name.len() == 10
        && name.to_ascii_uppercase().starts_with("SAVEDATA")
        && name.as_bytes()[8..].iter().all(u8::is_ascii_digit)
}

fn in_directory(path: &Path, dir: &Path) -> bool {
    if cfg!(windows) {
        return Path::new(&path.to_string_lossy().to_lowercase())
            .starts_with(dir.to_string_lossy().to_lowercase());
    }
    path.starts_with(dir)
}

pub fn is_live_steam_save_path(path: &Path) -> bool {
    steam_root().is_some_and(|root| in_directory(path, &root))
}

pub fn is_managed_backup(path: &Path) -> bool {
    in_directory(path, &planner_local_root().join("backups"))
}

pub fn is_backup_copy(path: &Path) -> bool {
    is_managed_backup(path)
        || (in_directory(path, &planner_local_root())
            && path
                .ancestors()
                .any(|dir| dir.file_name().is_some_and(|s| s == "original")))
}

fn slots(root: &Path) -> Vec<SaveCandidate> {
    let mut entries = Vec::new();
    for account in std::fs::read_dir(root).into_iter().flatten().flatten() {
        for slot in std::fs::read_dir(account.path())
            .into_iter()
            .flatten()
            .flatten()
        {
            let name = slot.file_name().to_string_lossy().into_owned();
            let path = slot.path().join("SAVEDATA.BIN");
            if !is_slot(&name) || !path.is_file() {
                continue;
            }
            entries.push(SaveCandidate {
                path: path.display().to_string(),
                label: name,
            });
        }
    }
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    entries
}

pub fn verify_backup_copy(path: &Path, sha: &str) -> Result<(), String> {
    let slot = path.parent().ok_or("备份路径无效")?;
    let root = slot.parent().ok_or("备份目录无效")?;
    if !list_backups(root)
        .iter()
        .any(|b| slot == root.join(&b.id) && b.sha256 == sha)
    {
        return Err("备份元数据缺失或校验失败，请选择其他备份".into());
    }
    Ok(())
}

pub fn collect_save_candidates() -> Vec<SaveCandidate> {
    steam_root().map(|root| slots(&root)).unwrap_or_default()
}

pub fn slot_level(path: &Path) -> Option<u32> {
    if std::fs::metadata(path).ok()?.len() != nioh3_core::crypto::USER_SAVE_SIZE as u64 {
        return None;
    }
    nioh3_core::parser::preview_character_level(&std::fs::read(path).ok()?)
}

pub fn recovery_backups(last: Option<&str>) -> Vec<SaveCandidate> {
    let mut out = Vec::new();
    // Offer verified copies of the last file even if it was moved or became unreadable.
    if let Some(source) = last.filter(|path| !is_managed_backup(Path::new(path))) {
        let mut backups = Vec::new();
        for entry in std::fs::read_dir(planner_local_root().join("backups"))
            .into_iter()
            .flatten()
            .flatten()
        {
            let root = entry.path();
            for meta in list_backups(&root)
                .into_iter()
                .filter(|b| b.source_path == source)
                .take(3)
            {
                let path = root.join(&meta.id).join("SAVEDATA.BIN");
                backups.push((
                    meta.created_at_ms,
                    SaveCandidate {
                        label: meta.id,
                        path: path.display().to_string(),
                    },
                ));
            }
        }
        backups.sort_by_key(|(time, _)| std::cmp::Reverse(*time));
        out.extend(backups.into_iter().map(|(_, candidate)| candidate));
    }
    out
}

#[test]
fn enumerates_accounts_and_real_slots() {
    let root = tempfile::tempdir().unwrap();
    for name in [
        "A/SAVEDATA00",
        "A/SAVEDATA01",
        "B/SAVEDATA09",
        "B/SAVEDATA00.bak",
        "B/SAVEDATAxx",
    ] {
        let dir = root.path().join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SAVEDATA.BIN"), b"fixture").unwrap();
    }
    let live = slots(root.path());
    assert_eq!(live.len(), 3);
    assert_eq!(live[1].label, "SAVEDATA01");
    assert_eq!(slot_level(Path::new(&live[0].path)), None);
}
