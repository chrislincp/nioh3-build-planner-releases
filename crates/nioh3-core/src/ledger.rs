//! Lock provenance and current equipment usage are tracked separately.
//!
//! Stored strictly outside the game's Steam `SAVEDATA00/` directory so we never
//! pollute game save folders or interfere with Steam Cloud sync.

use crate::parser::InventoryItem;
use crate::patch::AppliedLockChange;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LockOrigin {
    Manual,
    Unknown,
    Workshop { name: String },
    Rule { templates: Vec<String> },
    Loadout { sources: Vec<String> },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerEntry {
    pub uid: u32,
    pub inv_index: u32,
    #[serde(default)]
    pub item_id: Option<u16>,
    pub item_name: String,
    pub origins: Vec<LockOrigin>,
    pub updated_at_ms: u64,
}

impl LedgerEntry {
    pub fn has_manual(&self) -> bool {
        self.origins.iter().any(|o| matches!(o, LockOrigin::Manual))
    }

    pub fn has_loadout(&self) -> bool {
        self.origins.iter().any(|o| matches!(o, LockOrigin::Loadout { .. }))
    }

    pub fn has_rule(&self) -> bool {
        self.origins.iter().any(|o| matches!(o, LockOrigin::Rule { .. }))
    }

    /// True ONLY if locked solely by automated rules (safe for rule-managed unlock in future).
    pub fn is_rule_only(&self) -> bool {
        !self.origins.is_empty() && self.origins.iter().all(|o| matches!(o, LockOrigin::Rule { .. }))
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LockLedger {
    pub version: u32,
    pub entries: BTreeMap<u32, LedgerEntry>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl LockLedger {
    pub fn new() -> Self {
        Self {
            version: 2,
            entries: BTreeMap::new(),
        }
    }

    pub fn load_or_default(path: &Path) -> Self {
        if let Ok(text) = fs::read_to_string(path) {
            if let Ok(parsed) = serde_json::from_str::<LockLedger>(&text) {
                return parsed;
            }
        }
        Self::new()
    }

    pub fn save_to_path(&self, path: &Path) -> std::io::Result<()> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))?;
        fs::write(path, json)
    }

    /// Reconcile ledger against a freshly parsed save snapshot:
    /// - Untracked or conflicting identities are never assumed to have been locked by us.
    /// - Unlocked items are removed from the ledger.
    /// - Equipped / Onmyo Box / Native Set locked items also carry a `Loadout` origin tag.
    pub fn reconcile_with_snapshot(&mut self, items: &[InventoryItem]) {
        let ts = now_ms();
        self.version = 2;
        let mut live_locked_uids = std::collections::HashSet::new();

        for it in items {
            if !it.locked || it.location == crate::parser::ItemLocation::Scrolls {
                continue;
            }
            live_locked_uids.insert(it.uid);

            let mut loadout_sources = Vec::new();
            if let Some(s) = &it.equipped_samurai_slot {
                loadout_sources.push(format!("武士·{s}"));
            }
            if let Some(s) = &it.equipped_ninja_slot {
                loadout_sources.push(format!("忍者·{s}"));
            }
            if let Some(s) = &it.equipped_onmyo_seat {
                loadout_sources.push(format!("阴阳箱·{s}"));
            }
            for set_name in &it.referenced_by_sets {
                loadout_sources.push(format!("战斗准备·{set_name}"));
            }

            let entry = self.entries.entry(it.uid).or_insert_with(|| LedgerEntry {
                uid: it.uid,
                inv_index: it.inv_index,
                item_id: Some(it.item_id),
                item_name: it.name.clone(),
                origins: vec![LockOrigin::Unknown],
                updated_at_ms: ts,
            });
            if entry.uid != it.uid || entry.inv_index != it.inv_index || entry.item_id != Some(it.item_id) {
                entry.origins = vec![LockOrigin::Unknown];
                entry.uid = it.uid;
                entry.item_id = Some(it.item_id);
                entry.updated_at_ms = ts;
            }
            entry.inv_index = it.inv_index;
            entry.item_name = it.name.clone();

            // Refresh Loadout origin tag cleanly
            entry.origins.retain(|o| !matches!(o, LockOrigin::Loadout { .. }));
            if entry.origins.is_empty() {
                entry.origins.push(LockOrigin::Unknown);
            }
            if !loadout_sources.is_empty() {
                entry.origins.push(LockOrigin::Loadout {
                    sources: loadout_sources,
                });
            }
        }

        self.entries.retain(|uid, _| live_locked_uids.contains(uid));
    }

    /// Record only locks actually changed by the confirmed batch, after disk verification.
    pub fn record_applied_changes(
        &mut self,
        changes: &[AppliedLockChange],
        workshop: &std::collections::HashMap<u32, String>,
        cleanup: &std::collections::HashSet<u32>,
    ) {
        for change in changes {
            if change.flags_after & crate::patch::LOCK_FLAG_BIT == 0 {
                continue;
            }
            if let Some(entry) = self.entries.get_mut(&change.uid) {
                entry.origins.retain(|o| matches!(o, LockOrigin::Loadout { .. }));
                let source = match workshop.get(&change.uid) {
                    Some(name) => LockOrigin::Workshop { name: name.clone() },
                    None if cleanup.contains(&change.uid) => LockOrigin::Rule {
                        templates: vec!["快速清理".into()],
                    },
                    None => LockOrigin::Manual,
                };
                entry.origins.push(source);
                entry.updated_at_ms = now_ms();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::{build_synthetic_encrypted_save, synthetic_catalog};
    use crate::parser::{parse_user_save, ItemLocation};
    use crate::patch::{apply_lock_patches, LockPatchOp};

    #[test]
    fn ledger_distinguishes_untracked_manual_and_workshop_locks() {
        let cat = synthetic_catalog();
        let enc = build_synthetic_encrypted_save();
        let snap = parse_user_save(&enc, "syn", &cat).unwrap();

        let mut ledger = LockLedger::new();
        ledger.reconcile_with_snapshot(&snap.items);

        // Existing game locks have no verifiable provenance.
        let bag0 = snap.items.iter().find(|i| i.inv_index == 0x1001).unwrap();
        let e0 = ledger.entries.get(&bag0.uid).expect("bag0 in ledger");
        assert!(!bag0.can_bulk_unlock());
        assert!(e0.has_loadout());
        assert!(!e0.is_rule_only());

        // Lock an item from the workshop, then simulate a reused UID.
        let bag1 = snap.items.iter().find(|i| i.inv_index == 0x1002 && i.location == ItemLocation::Backpack).unwrap();
        let patched = apply_lock_patches(
            &enc,
            &[LockPatchOp {
                uid: bag1.uid,
                inv_index: bag1.inv_index,
                set_locked: true,
            }],
            &cat,
        )
        .unwrap();

        let mut after = parse_user_save(&patched.encrypted_bytes, "after", &cat).unwrap();
        ledger.reconcile_with_snapshot(&after.items);
        ledger.record_applied_changes(&patched.changes, &Default::default(), &Default::default());
        let item = after.items.iter_mut().find(|i| i.uid == bag1.uid).unwrap();
        assert!(ledger.entries[&item.uid].has_manual());
        let manual = &ledger.entries[&item.uid];
        assert_eq!(item.can_bulk_unlock(), !manual.has_loadout());
        item.has_unknown_fields = true;
        assert!(!item.can_bulk_unlock());
        item.has_unknown_fields = false;
        ledger.record_applied_changes(&patched.changes, &Default::default(), &[item.uid].into());
        assert!(ledger.entries[&item.uid].has_rule());
        ledger.record_applied_changes(&patched.changes, &[(item.uid, "测试配装".into())].into(), &Default::default());
        ledger.reconcile_with_snapshot(&after.items);
        let item = after.items.iter_mut().find(|i| i.uid == bag1.uid).unwrap();
        let entry = &ledger.entries[&item.uid];
        assert!(entry.origins.iter().any(|o| matches!(o, LockOrigin::Workshop { .. })));
        assert_eq!(item.can_bulk_unlock(), !entry.has_loadout());
        item.inv_index += 100;
        ledger.reconcile_with_snapshot(&after.items);
        assert!(ledger.entries[&bag1.uid].origins.contains(&LockOrigin::Unknown));
    }
}
