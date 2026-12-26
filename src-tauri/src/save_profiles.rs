// The file hash identifies a version, not a character. For new versions check
// inventory continuity within this path only. There is no verified character ID.
use super::{backup_dir, ledger_path, planner_local_root, save_scope_key};
use nioh3_core::ledger::LockLedger;
use nioh3_core::parser::{InventoryItem, ItemLocation, SaveSnapshot};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Deserialize)]
pub struct Binding {
    pub fingerprint: String,
    pub scope: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Choice {
    pub save_path: String,
    pub fingerprint: String,
    pub level: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub profiles: Vec<Profile>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct Profile {
    pub scope: String,
    pub level: Option<u32>,
    last_seen: u64,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    fingerprints: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sample: Vec<ItemKey>,
}

// Exclude mutable fields such as level, lock state, location and slot.
type ItemKey = (u32, u16, u32);

fn item_key(item: &InventoryItem) -> Option<ItemKey> {
    (item.location != ItemLocation::Scrolls && !matches!(item.item_seed, 0 | u32::MAX)).then_some((
        item.uid,
        item.item_id,
        item.item_seed,
    ))
}

fn inventory_sample(items: &[InventoryItem]) -> Vec<ItemKey> {
    const LIMIT: usize = 64;
    let mut keys: Vec<_> = items.iter().filter_map(item_key).collect();
    keys.sort_unstable();
    if keys.len() <= LIMIT {
        return keys;
    }
    // Spread the sample across older and newer drops, independent of bag order.
    (0..LIMIT).map(|i| keys[i * keys.len() / LIMIT]).collect()
}

impl Profile {
    fn matches_inventory(&self, items: &[InventoryItem]) -> bool {
        if items.is_empty() {
            return false;
        }
        if !self.sample.is_empty() {
            let hits = items
                .iter()
                .filter_map(item_key)
                .filter(|key| self.sample.binary_search(key).is_ok())
                .count();
            return hits >= 4 && hits * 4 >= self.sample.len();
        }
        // Profiles predating inventory samples may only have a lock ledger.
        // V1 recorded the displayed name instead of the numeric item ID.
        let ledger = LockLedger::load_or_default(&ledger_path(&self.scope));
        let hits = items
            .iter()
            .filter(|item| item.location != ItemLocation::Scrolls)
            .filter(|item| {
                ledger.entries.get(&item.uid).is_some_and(|entry| {
                    entry.uid == item.uid
                        && entry.inv_index == item.inv_index
                        && match entry.item_id {
                            Some(id) => id == item.item_id,
                            None => !entry.item_name.is_empty() && entry.item_name == item.name,
                        }
                })
            })
            .count();
        hits >= 8 && hits * 4 >= ledger.entries.len()
    }
}

pub struct Version<'a> {
    pub fingerprint: &'a str,
    pub level: Option<u32>,
    pub items: &'a [InventoryItem],
}

impl<'a> From<&'a SaveSnapshot> for Version<'a> {
    fn from(snapshot: &'a SaveSnapshot) -> Self {
        let stats = &snapshot.stats;
        let trusted = snapshot.checksum_valid
            && stats.unique_uid_verified
            && snapshot.capabilities.inventory_error.is_none();
        Self {
            fingerprint: &snapshot.fingerprint_sha256,
            level: snapshot.character.as_ref().map(|c| c.level),
            items: if trusted { &snapshot.items } else { &[] },
        }
    }
}

pub enum Resolution {
    Open(String),
    Ask(Choice),
}

struct Registry {
    path: PathBuf,
    profiles: Vec<Profile>,
}

impl Registry {
    fn read(path: &Path, legacy_scopes: &[String]) -> Result<Self, String> {
        let key = save_scope_key(path);
        // Legacy scope IDs lowercased every path. New bindings must also work on
        // case-sensitive volumes where A/SAVEDATA.BIN and a/SAVEDATA.BIN coexist.
        let path_id = if cfg!(windows) {
            key.clone()
        } else {
            nioh3_core::backup::sha256_hex(path.to_string_lossy().as_bytes())
        };
        let registry = planner_local_root()
            .join("profiles")
            .join(format!("{path_id}.json"));
        let mut profiles: Vec<Profile> = match std::fs::read(&registry) {
            Ok(data) => serde_json::from_slice(&data)
                .map_err(|_| "本地角色记录损坏，已保留原文件，请检查 profiles 目录".to_string())?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            Err(e) => return Err(format!("无法读取本地角色记录：{e}")),
        };
        for profile in &profiles {
            let suffix = profile.scope.strip_prefix(&format!("{key}-"));
            if profile.scope != key
                && !suffix
                    .is_some_and(|id| id.len() == 24 && id.bytes().all(|b| b.is_ascii_hexdigit()))
            {
                return Err("本地角色记录与存档路径不符".into());
            }
        }
        if !profiles.iter().any(|p| p.scope == key)
            && (legacy_scopes.contains(&key)
                || ledger_path(&key).exists()
                || backup_dir(&key).exists())
        {
            profiles.push(Profile {
                scope: key,
                level: None,
                last_seen: 0,
                fingerprints: vec![],
                sample: vec![],
            });
        }
        Ok(Self {
            path: registry,
            profiles,
        })
    }

    fn remember(mut self, scope: &str, version: Version<'_>) -> Result<(), String> {
        let Version {
            fingerprint,
            level,
            items,
        } = version;
        if self
            .profiles
            .iter()
            .any(|p| p.scope != scope && p.fingerprints.iter().any(|f| f == fingerprint))
        {
            return Err("该版本已关联其他本地角色，请重新打开存档".into());
        }
        let mut profile = match self.profiles.iter().position(|p| p.scope == scope) {
            Some(i) => self.profiles.remove(i),
            None => Profile {
                scope: scope.into(),
                level,
                last_seen: 0,
                fingerprints: vec![],
                sample: vec![],
            },
        };
        profile.last_seen = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        if level.is_some() {
            profile.level = level;
        }
        if !items.is_empty() {
            profile.sample = inventory_sample(items);
        }
        profile.fingerprints.retain(|f| f != fingerprint);
        profile.fingerprints.insert(0, fingerprint.to_string());
        profile.fingerprints.truncate(32);
        self.profiles.insert(0, profile);

        let parent = self.path.parent().unwrap();
        let write = || -> std::io::Result<()> {
            std::fs::create_dir_all(parent)?;
            let mut file = tempfile::NamedTempFile::new_in(parent)?;
            serde_json::to_writer(&mut file, &self.profiles)?;
            file.as_file().sync_all()?;
            file.persist(&self.path)?;
            Ok(())
        };
        write().map_err(|e| format!("无法保存本地角色记录：{e}"))
    }
}

pub fn resolve(
    path: &Path,
    version: Version<'_>,
    binding: Option<Binding>,
    legacy_scopes: &[String],
) -> Result<Resolution, String> {
    let fingerprint = version.fingerprint;
    let mut registry = Registry::read(path, legacy_scopes)?;
    if binding
        .as_ref()
        .is_some_and(|b| b.fingerprint != fingerprint)
    {
        return Err("确认期间存档再次发生变化，请重新打开".into());
    }
    if let Some(existing) = registry
        .profiles
        .iter()
        .find(|p| p.fingerprints.iter().any(|f| f == fingerprint))
    {
        if binding.is_some_and(|b| b.scope.as_ref() != Some(&existing.scope)) {
            return Err("该存档已有其他关联，请重新打开".into());
        }
        let scope = existing.scope.clone();
        if existing.sample.is_empty() && version.items.iter().any(|item| item_key(item).is_some()) {
            registry.remember(&scope, version)?;
        }
        return Ok(Resolution::Open(scope));
    }
    if binding.is_none() && !registry.profiles.is_empty() {
        let mut matches = registry
            .profiles
            .iter()
            .filter(|p| p.matches_inventory(version.items));
        if let (Some(profile), None) = (matches.next(), matches.next()) {
            let scope = profile.scope.clone();
            registry.remember(&scope, version)?;
            return Ok(Resolution::Open(scope));
        }
        for profile in &mut registry.profiles {
            profile.fingerprints.clear();
            profile.sample.clear();
        }
        return Ok(Resolution::Ask(Choice {
            save_path: path.display().to_string(),
            fingerprint: fingerprint.into(),
            level: version.level,
            reason: None,
            profiles: registry.profiles,
        }));
    }
    let scope = match binding.and_then(|b| b.scope) {
        Some(scope) if registry.profiles.iter().any(|p| p.scope == scope) => scope,
        Some(_) => return Err("此角色不属于当前存档路径".into()),
        None => format!(
            "{}-{}",
            save_scope_key(path),
            &nioh3_core::backup::sha256_hex(
                &SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
                    .to_le_bytes()
            )[..24]
        ),
    };
    registry.remember(&scope, version)?;
    Ok(Resolution::Open(scope))
}

pub fn record_change(path: &Path, scope: &str, snapshot: &SaveSnapshot) -> bool {
    Registry::read(path, &[])
        .and_then(|registry| registry.remember(scope, snapshot.into()))
        .is_ok()
}
