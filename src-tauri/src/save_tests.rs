use super::*;
use nioh3_core::native_sets::{NativeChange, NativeEdit, NativeLoadout};
use nioh3_core::parser::ItemLocation;
use std::fs;

#[test]
fn steam_build_is_specific_to_nioh3() {
    let folders = r#""path" "H:\\My Games"
        "apps" "other"
        "path" "D:\\Steam""#;
    assert_eq!(steam_libraries(folders).collect::<Vec<_>>(),
        [PathBuf::from(r"H:\My Games"), PathBuf::from(r"D:\Steam")]);
    let acf = "\"installdir\" \"Nioh3\"\n\"buildid\" \"27435997\"";
    assert_eq!(manifest_build(acf), Some("27435997"));
    assert_eq!(manifest_build(&acf.replace("Nioh3", "other")), None);
    assert_eq!(manifest_build(&acf.replace("27435997", "27649325")), Some("27649325"));
}

#[test]
fn isolated_native_slots_write_and_rollback_on_synthetic_copy() {
    use nioh3_core::{
        checksum::patch_user_checksum,
        crypto::{decrypt_user_save, encrypt_user_save},
        fixtures::{build_synthetic_encrypted_save, synthetic_catalog},
        native_sets::NativeSlotIssue,
        parser::SET_STRIDE,
    };

    let catalog = synthetic_catalog();
    let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
    let header = 0x7abea8 - 0x2ef0 - 12;
    let start = header + 57 + 12;
    let slot = |i: usize| start + i * SET_STRIDE..start + (i + 1) * SET_STRIDE;
    let name = |i| slot(i).start + 0x2ef0;
    plain.copy_within(header..header + 12 + 20 * SET_STRIDE, header + 57);
    plain[header..header + 57].fill(0);
    plain[0x28..0x2c].copy_from_slice(&1u32.to_le_bytes());
    for (offset, tag) in [(0x3ddfddusize, 0x607e11ffu32), (0x3ddfdd + 40, 0x614d187e)] {
        for (i, x) in [tag, 32, 7, 6, 5, 5, 5, 5, 5, 5].iter().enumerate() {
            plain[offset + 4 * i..offset + 4 * i + 4].copy_from_slice(&x.to_le_bytes());
        }
    }
    // Leave only a name-only vacancy and an unknown inactive record.
    for i in 1..18 {
        plain.copy_within(slot(0), slot(i).start);
    }
    plain[name(1) + 0x1ed0] = 99;
    plain[name(18)..name(18) + 2].copy_from_slice(&('旧' as u16).to_le_bytes());
    plain[slot(19).end - 1] = 77;
    patch_user_checksum(&mut plain).unwrap();
    let raw = encrypt_user_save(&plain).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("SAVEDATA.BIN");
    fs::write(&path, &raw).unwrap();
    let snap = parse_user_save(&raw, "simulation", &catalog).unwrap();
    assert_eq!(snap.native_sets.len(), 18);
    assert_eq!(snap.native_empty_slots, [18]);
    assert_eq!(snap.native_sets[1].write_issue, Some(NativeSlotIssue::Attributes));
    assert!(snap.capabilities.write_lock_enabled && snap.capabilities.native_set_write_enabled);
    let scope = save_scope_key(&path);
    let state = AppState {
        test_build: Some("27649325"),
        current_save_path: Mutex::new(Some(path.clone())),
        current_scope: Mutex::new(Some(scope.clone())),
        catalog: Mutex::new(Some(CachedCatalog { build: Some("27649325".into()), data: catalog.clone() })),
        snapshot: Mutex::new(Some(snap.clone())),
        ..Default::default()
    };
    let loadout = Box::new(NativeLoadout {
        samurai: Default::default(),
        ninja: Default::default(),
        soul_cores: Default::default(),
        attributes: [6, 5, 5, 5, 5, 5, 5],
        shortcuts: Default::default(),
        samurai_guardian_spirit_id: None,
        ninja_guardian_spirit_id: None,
    });
    let create = |index, base_index| NativeEdit {
        index, name: "新增".into(),
        change: NativeChange::Create { base_index, loadout: loadout.clone() },
    };
    let overwrite = |index| NativeEdit {
        index, name: "覆盖".into(),
        change: NativeChange::Overwrite { loadout: loadout.clone() },
    };
    let rename = NativeEdit { index: 1, name: "只改名".into(), change: NativeChange::Rename };
    let submit = |edits: Vec<NativeEdit>, deletes: Vec<usize>| {
        let request = serde_json::from_value(serde_json::json!({
            "save_scope": scope, "expected_fingerprint_sha256": snap.fingerprint_sha256,
            "lock_ops": [], "transfer_ops": [],
            "native_edits": edits, "delete_native_set_indices": deletes,
        })).unwrap();
        write_staged_edits(request, &state)
    };
    for bad in [create(19, 0), create(18, 1), overwrite(1)] {
        assert!(submit(vec![overwrite(2), bad], vec![]).is_err());
    }
    assert!(submit(vec![create(1, 0)], vec![1]).is_err());
    assert!(list_backups(&backup_dir(&scope)).is_empty());
    assert!(fs::read(&path).unwrap() == raw);
    let written = submit(vec![overwrite(0), rename, create(18, 0)], vec![2]).unwrap();
    assert_eq!(written.backups.len(), 1);
    assert!(submit(vec![overwrite(0)], vec![]).unwrap_err().contains("已变化"));
    let bytes = fs::read(&path).unwrap();
    let after = decrypt_user_save(&bytes).unwrap();
    let fresh = parse_user_save(&bytes, "restart", &catalog).unwrap();
    assert!(fresh.checksum_valid && fresh.capabilities.write_lock_enabled);
    assert_eq!(fresh.native_empty_slots, [2]);
    assert_eq!(fresh.native_sets[0].name, "覆盖");
    assert_eq!(fresh.native_sets[1].name, "只改名");
    assert_eq!(fresh.native_sets[1].write_issue, Some(NativeSlotIssue::Attributes));
    assert_eq!(fresh.native_sets.last().unwrap().name, "新增");
    for range in [slot(1).start..name(1), name(1) + 64..slot(1).end, slot(3).start..slot(17).end, slot(19)] {
        assert!(plain[range.clone()] == after[range]);
    }
    restore_save_backup(written.backup_created.id, &scope, &fresh.fingerprint_sha256, &state).unwrap();
    assert!(fs::read(&path).unwrap() == raw);
}

// The supplied file is read only. All operations below target a newly created temporary copy.
#[test]
#[ignore = "requires NIOH3_TEST_COPY with a known-layout save and at least one battle preparation"]
fn save_copy_roundtrip() {
    let raw = fs::read(std::env::var_os("NIOH3_TEST_COPY").unwrap()).unwrap();
    let dir = std::env::temp_dir().join(format!("nioh3-copy-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("SAVEDATA.BIN");
    fs::write(&path, &raw).unwrap();
    let catalog = GameCatalog::load_embedded(nioh3_core::EmbeddedBuild::V3020).unwrap();
    let snap = parse_user_save(&raw, "copy", &catalog).unwrap();
    assert!(snap.capabilities.write_lock_enabled);
    let set = snap.native_sets.first().unwrap();
    let index = set.index;
    let item = snap
        .items
        .iter()
        .find(|it| !it.locked && !it.has_unknown_fields && it.location != ItemLocation::Scrolls)
        .unwrap();
    let uid = item.uid;
    let auto = snap
        .items
        .iter()
        .find(|it| {
            it.uid != uid
                && it.location != ItemLocation::Scrolls
                && !it.locked
                && !it.has_unknown_fields
                && it.referenced_by_sets.is_empty()
                && !it.is_favourite
                && it.equipped_ninja_slot.is_none()
                && it.equipped_samurai_slot.is_none()
                && it.equipped_onmyo_seat.is_none()
        })
        .unwrap();
    let unknown = snap.items.iter().find(|it| it.can_bulk_unlock()).unwrap();
    let protected = snap
        .items
        .iter()
        .find(|it| it.locked && !it.referenced_by_sets.is_empty() && !it.has_unknown_fields)
        .unwrap();
    let scope = save_scope_key(&path);
    let edit = NativeEdit {
        index,
        name: "副本测试".into(),
        change: NativeChange::Create {
            base_index: index,
            loadout: Box::new(NativeLoadout {
                samurai: Default::default(),
                ninja: Default::default(),
                soul_cores: Default::default(),
                attributes: snap.character.as_ref().unwrap().attributes,
                shortcuts: Default::default(),
                samurai_guardian_spirit_id: None,
                ninja_guardian_spirit_id: None,
            }),
        },
    };
    let request = serde_json::json!({
        "save_scope": scope,
        "expected_fingerprint_sha256": snap.fingerprint_sha256,
        "workshop_locks": {(uid.to_string()): "测试方案"},
        "cleanup_uids": [auto.uid],
        "lock_ops": [
            {"uid": uid, "inv_index": item.inv_index, "set_locked": true},
            {"uid": auto.uid, "inv_index": auto.inv_index, "set_locked": true}
        ],
        "transfer_ops": [],
        "delete_native_set_indices": [index],
        "native_edits": [edit],
    });
    let state = AppState {
        policy: Mutex::new(compatibility::sample_policy()),
        test_build: Some("27435997"),
        current_save_path: Mutex::new(Some(path.clone())),
        current_scope: Mutex::new(Some(scope.clone())),
        catalog: Mutex::new(Some(CachedCatalog { build: Some("27435997".into()), data: catalog })),
        snapshot: Mutex::new(Some(snap.clone())),
        ..Default::default()
    };
    let mut single: ApplyStagedRequest = serde_json::from_value(request.clone()).unwrap();
    single.lock_ops = vec![LockPatchOp {
        uid: protected.uid,
        inv_index: protected.inv_index,
        set_locked: false,
    }];
    single.cleanup_uids.clear();
    assert!(write_staged_edits(single, &state)
        .unwrap_err()
        .contains("解锁目标"));
    let submit = || write_staged_edits(serde_json::from_value(request.clone()).unwrap(), &state);
    let mut stale: ApplyStagedRequest = serde_json::from_value(request.clone()).unwrap();
    stale.save_scope = "other".into();
    assert!(write_staged_edits(stale, &state).is_err());
    assert_eq!(fs::read(&path).unwrap(), raw);
    let mut blocked: ApplyStagedRequest = serde_json::from_value(request.clone()).unwrap();
    blocked.cleanup_uids = [protected.uid].into();
    blocked.lock_ops = vec![LockPatchOp {
        uid: protected.uid,
        inv_index: protected.inv_index,
        set_locked: false,
    }];
    assert!(write_staged_edits(blocked, &state)
        .err()
        .unwrap()
        .contains("解锁目标"));
    assert_eq!(fs::read(&path).unwrap(), raw);
    // An external save must never be overwritten from an older snapshot.
    let mut external = raw.clone();
    external[100] ^= 1;
    fs::write(&path, &external).unwrap();
    assert!(submit().unwrap_err().contains("已变化"));
    assert_eq!(fs::read(&path).unwrap(), external);
    fs::write(&path, &raw).unwrap();

    // Simulate backup destination failure without relying on OS permissions.
    let root = backup_dir(&scope);
    fs::create_dir_all(root.parent().unwrap()).unwrap();
    fs::write(&root, b"occupied").unwrap();
    assert!(submit().unwrap_err().contains("写前备份失败"));
    assert_eq!(fs::read(&path).unwrap(), raw);
    fs::remove_file(&root).unwrap();
    let result = submit().unwrap();
    assert!(result.ledger.entries[&auto.uid].is_rule_only());
    assert!(result.ledger_saved);
    assert_eq!(result.snapshot.native_sets.len(), snap.native_sets.len());
    assert_eq!(result.snapshot.native_sets[0].name, "副本测试");
    assert!(matches!(
        result.ledger.entries[&uid].origins.last(),
        Some(nioh3_core::ledger::LockOrigin::Workshop { .. })
    ));
    assert!(submit().is_err());
    let id = result.backup_created.id;
    let unlock = serde_json::json!({
        "save_scope": scope, "expected_fingerprint_sha256": result.snapshot.fingerprint_sha256,
        "cleanup_uids": [auto.uid, unknown.uid],
        "lock_ops": [
            {"uid": auto.uid, "inv_index": auto.inv_index, "set_locked": false},
            {"uid": unknown.uid, "inv_index": unknown.inv_index, "set_locked": false}
        ],
        "transfer_ops": [],
    });
    assert!(result.ledger.entries[&unknown.uid]
        .origins
        .contains(&nioh3_core::ledger::LockOrigin::Unknown));
    let unlocked = write_staged_edits(serde_json::from_value(unlock).unwrap(), &state).unwrap();
    assert!(!unlocked.ledger.entries.contains_key(&auto.uid));
    assert!(!unlocked.ledger.entries.contains_key(&unknown.uid));
    assert!(
        !unlocked
            .snapshot
            .items
            .iter()
            .find(|it| it.uid == unknown.uid)
            .unwrap()
            .locked
    );
    let sha = &unlocked.snapshot.fingerprint_sha256;
    assert!(restore_save_backup(id.clone(), "wrong", sha, &state).is_err());
    let slot = root.join(&id).join("SAVEDATA.BIN");
    fs::write(&slot, b"damaged backup").unwrap();
    let original_disk = fs::read(&path).unwrap();
    assert!(restore_save_backup(id.clone(), &scope, sha, &state).is_err());
    assert_eq!(fs::read(&path).unwrap(), original_disk);
    fs::write(&slot, &raw).unwrap();
    let restored = restore_save_backup(id, &scope, sha, &state).unwrap();
    assert_eq!(
        restored.snapshot.fingerprint_sha256,
        snap.fingerprint_sha256
    );
    assert_eq!(fs::read(&path).unwrap(), raw);
    fs::remove_dir_all(dir).unwrap();
}

// Reconstruct a workshop import using current inventory indices.
fn copy_loadout(set: &nioh3_core::parser::NativeEquipmentSet) -> NativeLoadout {
    use nioh3_core::native_sets::NativeItem;
    let mut loadout = NativeLoadout {
        samurai: Default::default(),
        ninja: Default::default(),
        soul_cores: Default::default(),
        attributes: set.attributes.unwrap(),
        shortcuts: set.shortcuts.clone().unwrap(),
        samurai_guardian_spirit_id: set.samurai_guardian_spirit_id,
        ninja_guardian_spirit_id: set.ninja_guardian_spirit_id,
    };
    for (refs, soul) in [(&set.items, false), (&set.soul_cores, true)] {
        for r in refs {
            let slot = if soul {
                &mut loadout.soul_cores[r.set_slot]
            } else if r.set_slot < 11 {
                &mut loadout.samurai[r.set_slot]
            } else {
                &mut loadout.ninja[r.set_slot - 12]
            };
            *slot = Some(NativeItem {
                uid: r.uid,
                inv_index: r.resolved_inv_index.unwrap(),
                item_id: r.item_id,
            });
        }
    }
    loadout
}

#[test]
#[ignore = "requires NIOH3_TEST_COPY with the four v3.0.2.0 preparations"]
fn full_mixed_copy_roundtrip() {
    use nioh3_core::crypto::decrypt_user_save;
    use nioh3_core::parser::{
        SET_EQ_TO_SC_OFFSET, SET_NAME_TO_EQ_OFFSET, SET_STRIDE,
        STOREHOUSE_STRIDE,
    };

    let raw = fs::read(std::env::var_os("NIOH3_TEST_COPY").unwrap()).unwrap();
    let dir = std::env::temp_dir().join(format!("nioh3-mixed-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let path = dir.join("SAVEDATA.BIN");
    fs::write(&path, &raw).unwrap();
    let catalog = GameCatalog::load_embedded(nioh3_core::EmbeddedBuild::V3020).unwrap();
    let snap = parse_user_save(&raw, "copy", &catalog).unwrap();
    let sets = &snap.native_sets;
    assert_eq!(
        sets.iter().map(|s| s.missing_count).collect::<Vec<_>>(),
        [3, 3, 0, 0]
    );
    let mut recovered = 0;
    for set in sets {
        for r in set.items.iter().chain(&set.soul_cores) {
            if let Some(index) = r.resolved_inv_index {
                let target = snap
                    .items
                    .iter()
                    .find(|it| it.uid == r.uid && it.item_id == r.item_id && it.inv_index == index)
                    .unwrap();
                assert!(target.referenced_by_sets.contains(&set.name));
                assert!(!target.can_bulk_unlock());
                recovered += usize::from(index != r.inv_index);
            }
        }
    }
    assert_eq!(recovered, 12);
    let full = copy_loadout(&sets[2]);
    let mut partial = copy_loadout(&sets[3]);
    partial.soul_cores[7] = None;
    partial.shortcuts[2] = Default::default();
    let bag = snap
        .items
        .iter()
        .find(|i| {
            i.location == ItemLocation::Backpack
                && !i.locked
                && !i.has_unknown_fields
                && i.referenced_by_sets.is_empty()
                && i.equipped_samurai_slot.is_none()
                && i.equipped_ninja_slot.is_none()
                && i.kind == nioh3_core::lfmb::ItemKind::Accessory
        })
        .unwrap();
    let store = snap
        .items
        .iter()
        .find(|i| i.location == ItemLocation::Storehouse && i.can_bulk_unlock())
        .unwrap();
    let edits = [
        NativeEdit {
            index: 0,
            name: "覆盖".into(),
            change: NativeChange::Overwrite {
                loadout: Box::new(partial.clone()),
            },
        },
        NativeEdit {
            index: 1,
            name: format!("{}🐱", "测".repeat(30)),
            change: NativeChange::Rename,
        },
        NativeEdit {
            index: 4,
            name: "新增甲".into(),
            change: NativeChange::Create {
                base_index: 2,
                loadout: Box::new(full),
            },
        },
        NativeEdit {
            index: 19,
            name: "新增乙".into(),
            change: NativeChange::Create {
                base_index: 3,
                loadout: Box::new(partial),
            },
        },
    ];
    let scope = save_scope_key(&path);
    let request = serde_json::json!({
        "save_scope": scope, "expected_fingerprint_sha256": snap.fingerprint_sha256,
        "bulk_unlock": true,
        "lock_ops": [
            {"uid": bag.uid, "inv_index": bag.inv_index, "set_locked": true},
            {"uid": store.uid, "inv_index": store.inv_index, "set_locked": false}
        ],
        "transfer_ops": [
            {"uid": bag.uid, "inv_index": bag.inv_index, "direction": "to_storehouse"},
            {"uid": store.uid, "inv_index": store.inv_index, "direction": "to_backpack"}
        ],
        "delete_native_set_indices": [2], "native_edits": edits,
    });
    let state = AppState {
        policy: Mutex::new(compatibility::sample_policy()),
        test_build: Some("27435997"),
        current_save_path: Mutex::new(Some(path.clone())),
        current_scope: Mutex::new(Some(scope.clone())),
        catalog: Mutex::new(Some(CachedCatalog { build: Some("27435997".into()), data: catalog.clone() })),
        snapshot: Mutex::new(Some(snap.clone())),
        ..Default::default()
    };
    let submit = |json| write_staged_edits(serde_json::from_value(json).unwrap(), &state);
    let backups = backup_dir(&scope);
    let incoming: Vec<_> = snap.items.iter().filter(|i| i.location == ItemLocation::Storehouse && !i.has_unknown_fields)
        .take(nioh3_core::patch::BACKPACK_CAPACITY_LIMIT + 1 - snap.stats.backpack_equipment - snap.stats.backpack_soul_cores)
        .map(|i| serde_json::json!({"uid": i.uid, "inv_index": i.inv_index, "direction":"to_backpack"}))
        .collect();
    let mut overflow = request.clone();
    overflow["transfer_ops"] = incoming.into();
    let message = submit(overflow).unwrap_err();
    assert!(message.contains("背包"), "{message}");
    let mut bad = request.clone();
    bad["native_edits"][2]["loadout"]["samurai"][0]["inv_index"] = 0.into();
    assert!(submit(bad).is_err());
    assert!(list_backups(&backups).is_empty());
    assert_eq!(fs::read(&path).unwrap(), raw);
    let result = submit(request.clone()).unwrap();
    assert_eq!(result.backups.len(), 1);
    assert_eq!(result.backup_created.changes_count, 9);
    assert!(submit(request).is_err());
    let disk = fs::read(&path).unwrap();
    let fresh = parse_user_save(&disk, "restart", &catalog).unwrap();
    let live = &fresh.native_sets;
    assert_eq!(
        live.iter().map(|s| s.index).collect::<Vec<_>>(),
        [0, 1, 3, 4, 19]
    );
    assert_eq!(live[0].soul_cores.len(), 7);
    assert!(live[0].shortcuts.as_ref().unwrap()[2]
        .iter()
        .all(Option::is_none));
    assert_eq!(live[3].items.len(), 22);
    assert_eq!(live[3].soul_cores.len(), 8);
    assert_eq!(live[3].attributes, sets[2].attributes);
    assert_eq!(live[3].shortcuts, sets[2].shortcuts);
    assert_eq!(live[3].missing_count, 0);
    assert_eq!(live[1].name, edits[1].name);
    for (item, to, locked) in [
        (bag, ItemLocation::Storehouse, true),
        (store, ItemLocation::Backpack, false),
    ] {
        let moved = fresh
            .items
            .iter()
            .find(|i| i.uid == item.uid && i.item_id == item.item_id)
            .unwrap();
        assert_eq!(
            (moved.location, moved.locked, moved.inv_index),
            (to, locked, item.inv_index)
        );
    }

    // Check every opaque byte in the two different bases, overwritten and adjacent slots.
    let before = decrypt_user_save(&raw).unwrap();
    let after = decrypt_user_save(&disk).unwrap();
    let base = sets[0].file_offset;
    let start = |i: usize| base + i * SET_STRIDE - 0x2ef0;
    for (src, dst) in [(0, 0), (1, 1), (3, 3), (2, 4), (3, 19)] {
        for off in 0..SET_STRIDE {
            if let Some(rel) = off.checked_sub(0x2ef0) {
                if dst != 3 && rel < 64 {
                    continue;
                }
                if dst != 1 && dst != 3 {
                    let eq = SET_NAME_TO_EQ_OFFSET;
                    let core = eq + SET_EQ_TO_SC_OFFSET;
                    if (eq..eq + 11 * STOREHOUSE_STRIDE).contains(&rel)
                        || (eq + 12 * STOREHOUSE_STRIDE..eq + 23 * STOREHOUSE_STRIDE).contains(&rel)
                        || (core..core + 8 * STOREHOUSE_STRIDE).contains(&rel)
                        || (0x1688..0x1708).contains(&rel)
                        || (0x1ed0..0x1ef0).contains(&rel)
                    {
                        continue;
                    }
                }
            }
            assert_eq!(
                before[start(src) + off],
                after[start(dst) + off],
                "slot {dst} +{off:#x}"
            );
        }
    }
    assert!(after[start(2)..start(3)].iter().all(|b| *b == 0));
    let rollback = restore_save_backup(
        result.backup_created.id,
        &scope,
        &fresh.fingerprint_sha256,
        &state,
    )
    .unwrap();
    assert_eq!(fs::read(&path).unwrap(), raw);
    assert_eq!(rollback.backups.len(), 2);
    assert_eq!(
        fs::read(
            backups
                .join(rollback.outcome.pre_rollback_backup_id)
                .join("SAVEDATA.BIN")
        )
        .unwrap(),
        disk
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn watcher_handles_pause_replacement_switch_and_own_writes() {
    use nioh3_core::backup::sha256_hex;
    let dir = std::env::temp_dir().join(format!("nioh3-watch-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let a = dir.join("A.BIN");
    let b = dir.join("B.BIN");
    fs::write(&a, b"start").unwrap();
    fs::write(&b, b"other").unwrap();
    let state = AppState::default();
    state.watch_enabled.store(true, Ordering::Release);
    *state.last_known_sha256.lock().unwrap() = Some(sha256_hex(b"start"));
    let flag = Arc::new(AtomicBool::new(false));
    *state.watch_stop.lock().unwrap() = Some(flag.clone());
    let mut watcher = SaveWatcher::default();
    assert!(watcher.poll(&a, &state, &flag).is_none());
    state.watch_enabled.store(false, Ordering::Release);
    fs::write(&a, b"pause").unwrap();
    assert!(watcher.poll(&a, &state, &flag).is_none());
    state.watch_enabled.store(true, Ordering::Release);
    assert_eq!(
        watcher.poll(&a, &state, &flag).unwrap().sha256,
        sha256_hex(b"pause")
    );
    assert!(watcher.poll(&a, &state, &flag).is_none());

    // Replacement preserving name, size and modification time.
    let timestamp = fs::metadata(&a).unwrap().modified().unwrap();
    fs::write(&a, b"cloud").unwrap();
    fs::File::options()
        .write(true)
        .open(&a)
        .unwrap()
        .set_modified(timestamp)
        .unwrap();
    watcher.last_check = None;
    assert_eq!(
        watcher.poll(&a, &state, &flag).unwrap().sha256,
        sha256_hex(b"cloud")
    );
    let task = state.begin_save_task().unwrap();
    assert!(state.begin_save_task().is_err());
    fs::write(&a, b"internal").unwrap();
    assert!(watcher.poll(&a, &state, &flag).is_none());
    *state.last_known_sha256.lock().unwrap() = Some(sha256_hex(b"internal"));
    drop(task);
    assert!(watcher.poll(&a, &state, &flag).is_none());

    fs::remove_file(&a).unwrap();
    assert!(watcher.poll(&a, &state, &flag).is_none());
    fs::write(&a, b"restored").unwrap();
    assert_eq!(
        watcher.poll(&a, &state, &flag).unwrap().sha256,
        sha256_hex(b"restored")
    );
    stop_watcher(&state);
    *state.last_known_sha256.lock().unwrap() = Some(sha256_hex(b"other"));
    fs::write(&a, b"stale session").unwrap();
    assert!(watcher.poll(&a, &state, &flag).is_none());
    let new_flag = AtomicBool::new(false);
    fs::write(&b, b"first change before initial poll").unwrap();
    let event = SaveWatcher::default().poll(&b, &state, &new_flag).unwrap();
    assert_eq!(event.path, b.display().to_string());
    assert_eq!(
        event.sha256,
        sha256_hex(b"first change before initial poll")
    );
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn profiles_require_confirmation_and_reject_wrong_path_or_stale_choice() {
    use save_profiles::{Binding, Resolution, Version};
    let resolve = |path: &Path, fingerprint: &str, level, binding, legacy: &[String]| {
        let version = Version {
            fingerprint,
            level,
            items: &[],
        };
        save_profiles::resolve(path, version, binding, legacy)
    };
    let tmp = tempfile::tempdir().unwrap();
    let a = tmp.path().join("A/SAVEDATA.BIN");
    let b = tmp.path().join("B/SAVEDATA.BIN");
    let legacy = save_scope_key(&a);
    let old = vec![legacy.clone()];
    let bind = |sha: &str, scope| {
        Some(Binding {
            fingerprint: sha.into(),
            scope,
        })
    };
    assert!(matches!(
        resolve(&a, "old", Some(100), None, &old).unwrap(),
        Resolution::Ask(_)
    ));
    assert!(resolve(
        &a,
        "new",
        Some(100),
        bind("old", Some(legacy.clone())),
        &old
    )
    .is_err());
    assert!(resolve(
        &b,
        "old",
        Some(100),
        bind("old", Some(legacy.clone())),
        &old
    )
    .is_err());
    let Resolution::Open(scope) = resolve(
        &a,
        "old",
        Some(100),
        bind("old", Some(legacy.clone())),
        &old,
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(scope, legacy);
    #[cfg(not(windows))]
    {
        let lower = tmp.path().join("a/SAVEDATA.BIN");
        let Resolution::Open(other) = resolve(&lower, "old", Some(100), None, &[]).unwrap() else {
            panic!()
        };
        assert_ne!(other, scope);
    }
    assert!(matches!(
        resolve(&a, "new", Some(100), None, &[]).unwrap(),
        Resolution::Ask(_)
    ));
    let Resolution::Open(next) = resolve(&a, "new", Some(100), bind("new", None), &[]).unwrap()
    else {
        panic!()
    };
    assert_ne!(next, scope);
    let Resolution::Open(same) = resolve(
        &a,
        "levelUp",
        Some(101),
        bind("levelUp", Some(next.clone())),
        &[],
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(next, same);
    for (version, expected) in [("old", &legacy), ("new", &next), ("levelUp", &next)] {
        let Resolution::Open(actual) = resolve(&a, version, None, None, &[]).unwrap() else {
            panic!()
        };
        assert_eq!(&actual, expected);
    }
}

#[test]
fn profile_matches_progress_but_not_sparse_or_ambiguous_inventory() {
    use save_profiles::{resolve, Binding, Resolution, Version};
    let path = planner_local_root().join("slot/SAVEDATA.BIN");
    let mut item: nioh3_core::parser::InventoryItem = serde_json::from_value(serde_json::json!({
        "uid": 1, "inv_index": 1, "location": "backpack", "slot_index": 0, "file_offset": 0,
        "item_id": 12, "appearance_id": 0, "name": "test", "category_id": 1, "category": "",
        "kind": "armor", "level": 1, "plus_value": 0, "rarity": 1, "rarity_name": "",
        "familiarity_raw": 0, "flags1": 0, "flags2": 0, "locked": false, "is_new": false,
        "is_favourite": false, "is_crucible": false, "referenced_by_sets": [], "effects": [],
        "star_count": 0, "affix_slot_count": 0, "stat_reqs": [0, 0, 0, 0, 0, 0, 0], "has_unknown_fields": false
    })).unwrap();
    let mut items: Vec<_> = (1..=128)
        .map(|id| {
            item.uid = id;
            item.inv_index = id;
            item.item_seed = 1000 + id;
            item.clone()
        })
        .collect();
    let open = |fingerprint: &str, level, items: &[_], binding| {
        let version = Version {
            fingerprint,
            level: Some(level),
            items,
        };
        resolve(&path, version, binding, &[]).unwrap()
    };
    let Resolution::Open(scope) = open("start", 100, &items, None) else {
        panic!()
    };
    items.reverse();
    items.truncate(80);
    for entry in &mut items {
        entry.location = ItemLocation::Storehouse;
        entry.locked = true;
    }
    let Resolution::Open(next) = open("progress", 101, &items, None) else {
        panic!()
    };
    assert_eq!(scope, next);
    assert!(matches!(
        open("sparse", 101, &items[..3], None),
        Resolution::Ask(_)
    ));
    let binding = Binding {
        fingerprint: "fork".into(),
        scope: None,
    };
    let Resolution::Open(other) = open("fork", 101, &items, Some(binding)) else {
        panic!()
    };
    assert_ne!(scope, other);
    let Resolution::Ask(choice) = open("uncertain", 101, &items, None) else {
        panic!()
    };
    let json = serde_json::to_string(&choice).unwrap();
    assert!(!json.contains("sample") && !json.contains("fingerprints"));
    let Resolution::Open(known) = open("progress", 101, &items, None) else {
        panic!()
    };
    assert_eq!(known, scope);

    // When character level cannot be read after a game layout shift, valid inventory
    // must still match the existing profile automatically without clearing saved level.
    let single_path = planner_local_root().join("slot-shift/SAVEDATA.BIN");
    let Resolution::Open(shifted_scope) = resolve(
        &single_path,
        Version {
            fingerprint: "v1",
            level: Some(512),
            items: &items,
        },
        None,
        &[],
    )
    .unwrap() else {
        panic!()
    };
    let Resolution::Open(matched_no_char) = resolve(
        &single_path,
        Version {
            fingerprint: "v2-shifted",
            level: None,
            items: &items,
        },
        None,
        &[],
    )
    .unwrap() else {
        panic!("valid inventory should auto-match even when character section is unreadable")
    };
    assert_eq!(matched_no_char, shifted_scope);
    let Resolution::Ask(unreadable) = resolve(
        &single_path,
        Version {
            fingerprint: "v3-unreadable",
            level: None,
            items: &[],
        },
        None,
        &[],
    )
    .unwrap() else {
        panic!()
    };
    assert_eq!(unreadable.profiles[0].level, Some(512));
}

#[test]
#[ignore = "requires NIOH3_TEST_PROGRESS, a path list of saves from one character, read only"]
fn profile_follows_game_resaves_from_legacy_ledger() {
    use save_profiles::{resolve, Resolution};
    let files = std::env::var_os("NIOH3_TEST_PROGRESS").unwrap();
    let catalog = GameCatalog::load_embedded_default().unwrap();
    let path = planner_local_root().join("slot/SAVEDATA.BIN");
    let scope = save_scope_key(&path);
    let mut seen = std::collections::HashSet::new();
    for file in std::env::split_paths(&files) {
        let snapshot = parse_user_save(&fs::read(file).unwrap(), "progress", &catalog).unwrap();
        if seen.is_empty() {
            let mut ledger = LockLedger::new();
            ledger.reconcile_with_snapshot(&snapshot.items);
            ledger.version = 1;
            for entry in ledger.entries.values_mut() {
                entry.item_id = None;
            }
            ledger.save_to_path(&ledger_path(&scope)).unwrap();
        }
        let Resolution::Open(actual) = resolve(&path, (&snapshot).into(), None, &[]).unwrap()
        else {
            panic!("unexpected prompt after {} versions", seen.len());
        };
        assert_eq!(actual, scope);
        if seen.is_empty() {
            fs::remove_file(ledger_path(&scope)).unwrap();
        }
        seen.insert(snapshot.fingerprint_sha256);
    }
    assert!(seen.len() >= 2);
}

#[test]
#[ignore = "requires NIOH3_TEST_COPY, reads source only"]
fn multiple_save_copies_and_same_path_replacement() {
    let tmp = tempfile::tempdir().unwrap();
    let original = fs::read(std::env::var_os("NIOH3_TEST_COPY").unwrap()).unwrap();
    let a = tmp.path().join("A/SAVEDATA.BIN");
    let b = tmp.path().join("B/SAVEDATA.BIN");
    for path in [&a, &b] {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, &original).unwrap();
    }
    let state = AppState {
        policy: Mutex::new(compatibility::sample_policy()),
        test_build: Some("27435997"),
        ..Default::default()
    };
    let load = |path: &Path, binding| load_save_path_internal(path, binding, &[], None, &state);
    let open = |path: &Path, binding| match load(path, binding).unwrap() {
        OpenResult::Loaded(data) => data,
        _ => panic!("unexpected choice"),
    };
    let first = open(&a, None);
    assert_eq!(
        save_paths::slot_level(&a),
        first.snapshot.character.as_ref().map(|c| c.level)
    );
    let scope = &first.save_scope;
    let item = first
        .snapshot
        .items
        .iter()
        .find(|it| !it.locked && !it.has_unknown_fields && it.location != ItemLocation::Scrolls)
        .unwrap();
    let request = serde_json::json!({
        "save_scope": scope, "expected_fingerprint_sha256": first.snapshot.fingerprint_sha256,
        "lock_ops": [{"uid": item.uid, "inv_index": item.inv_index, "set_locked": true}], "transfer_ops": []
    });
    let submit = || write_staged_edits(serde_json::from_value(request.clone()).unwrap(), &state);
    let other = open(&b, None);
    assert_ne!(scope, &other.save_scope);
    assert!(submit().is_err()); // identical SHA and UID, different target
    assert_eq!(fs::read(&b).unwrap(), original);
    let mut damaged = original.clone();
    damaged[0x40000] ^= 1;
    fs::write(&a, damaged).unwrap();
    assert_eq!(save_paths::slot_level(&a), None);
    assert!(load(&a, None).is_err());
    fs::write(&a, b"broken").unwrap();
    assert!(load(&a, None).is_err());
    fs::remove_file(&a).unwrap();
    assert!(load(&a, None).is_err());
    assert_eq!(
        state.current_scope.lock().unwrap().as_ref(),
        Some(&other.save_scope)
    );
    fs::write(&a, &original).unwrap();
    assert_eq!(&open(&a, None).save_scope, scope);
    let written = submit().unwrap();
    assert!(written.profile_saved);
    let changed = fs::read(&a).unwrap();
    assert_ne!(changed, original);
    assert_eq!(&open(&a, None).save_scope, scope);
    assert_eq!(open(&a, None).backups.len(), 1);
    assert!(open(&b, None).backups.is_empty());
    fs::write(&b, &changed).unwrap();
    // A lock change outside the app is still the same character.
    assert_eq!(open(&b, None).save_scope, other.save_scope);
    // A different inventory at the same level must still prompt. Simulate
    // the previous character on a third path without altering the source.
    let c = tmp.path().join("C/SAVEDATA.BIN");
    fs::create_dir_all(c.parent().unwrap()).unwrap();
    let mut prior = first.snapshot.clone();
    for item in &mut prior.items {
        item.item_seed ^= 1;
    }
    let save_profiles::Resolution::Open(prior_scope) =
        save_profiles::resolve(&c, (&prior).into(), None, &[]).unwrap()
    else {
        panic!()
    };
    fs::write(&c, &changed).unwrap();
    let OpenResult::Choose(choice) = load(&c, None).unwrap() else {
        panic!()
    };
    assert_eq!(
        state.current_scope.lock().unwrap().as_ref(),
        Some(&other.save_scope)
    );
    let second = open(
        &c,
        Some(save_profiles::Binding {
            fingerprint: choice.fingerprint,
            scope: None,
        }),
    );
    assert_ne!(second.save_scope, prior_scope);
    assert!(second.backups.is_empty());
    assert_ne!(ledger_path(&second.save_scope), ledger_path(&prior_scope));
    let id = written.backup_created.id;
    assert!(restore_save_backup(
        id.clone(),
        scope,
        &second.snapshot.fingerprint_sha256,
        &state
    )
    .is_err());
    assert_eq!(fs::read(&c).unwrap(), changed);
    fs::write(&b, &original).unwrap();
    assert_eq!(open(&b, None).save_scope, other.save_scope);
    let active = open(&a, None);
    assert!(
        restore_save_backup(id, scope, &active.snapshot.fingerprint_sha256, &state)
            .unwrap()
            .profile_saved
    );
    assert_eq!(open(&a, None).save_scope, *scope);
    assert_eq!(fs::read(&a).unwrap(), original);
    assert_eq!(fs::read(&b).unwrap(), original);
    fs::remove_file(&a).unwrap();
    let recovered = save_paths::recovery_backups(a.to_str());
    assert_eq!(recovered.len(), 2);
    let read_only = open(Path::new(&recovered[0].path), None);
    assert!(!read_only.snapshot.capabilities.write_lock_enabled);
    assert!(read_only.is_backup_copy);
    assert!(!a.exists());
    fs::write(&recovered[0].path, &original).unwrap();
    assert!(load(Path::new(&recovered[0].path), None).is_err());
}

#[test]
#[ignore = "requires NIOH3_TEST_COPY with one relocated preparation; only writes a temporary copy"]
fn shifted_native_copy_roundtrip() {
    use nioh3_core::{checksum::VALUE_OFFSET, crypto::decrypt_user_save, parser::SET_STRIDE};

    let source = std::env::var_os("NIOH3_TEST_COPY").unwrap();
    let raw = fs::read(&source).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("SAVEDATA.BIN");
    fs::write(&path, &raw).unwrap();
    let catalog = GameCatalog::load_embedded_default().unwrap();
    let snap = parse_user_save(&raw, "copy", &catalog).unwrap();
    let original = &snap.native_sets[0];
    assert_eq!(
        (
            snap.native_sets.len(),
            original.index,
            original.missing_count
        ),
        (1, 0, 0)
    );
    assert_eq!((original.items.len(), original.soul_cores.len()), (22, 8));
    assert_eq!(snap.native_empty_slots.len(), 19);
    let name = original.file_offset;
    assert_eq!(name, 0x7abee1);
    let start = name - 0x2ef0;
    let scope = save_scope_key(&path);
    let mut state = AppState {
        policy: Mutex::new(compatibility::sample_policy()),
        test_build: Some("27649325"),
        current_save_path: Mutex::new(Some(path.clone())),
        current_scope: Mutex::new(Some(scope.clone())),
        catalog: Mutex::new(Some(CachedCatalog { build: Some("27649325".into()), data: catalog.clone() })),
        snapshot: Mutex::new(Some(snap.clone())),
        ..Default::default()
    };
    let request = |hash: &str, edits: Vec<NativeEdit>, deletes: Vec<usize>| {
        serde_json::from_value(serde_json::json!({
            "save_scope": scope, "expected_fingerprint_sha256": hash,
            "lock_ops": [], "transfer_ops": [],
            "native_edits": edits, "delete_native_set_indices": deletes,
        }))
        .unwrap()
    };
    let first = || {
        request(
            &snap.fingerprint_sha256,
            vec![NativeEdit {
                index: 0,
                name: "偏移改名".into(),
                change: NativeChange::Rename,
            }],
            vec![],
        )
    };
    assert!(write_staged_edits(first(), &state)
        .unwrap_err()
        .contains("暂禁"));
    state.test_build = Some("27435997");
    let create = |loadout| NativeEdit {
        index: 19,
        name: "末槽新增".into(),
        change: NativeChange::Create {
            base_index: 0,
            loadout: Box::new(loadout),
        },
    };
    let mut loadout = copy_loadout(original);
    let unsafe_copy = request(
        &snap.fingerprint_sha256,
        vec![create(loadout.clone())],
        vec![],
    );
    assert!(write_staged_edits(unsafe_copy, &state)
        .unwrap_err()
        .contains("未识别字段"));
    assert!(fs::read(&path).unwrap() == raw);
    assert!(list_backups(&backup_dir(&scope)).is_empty());

    // Preserve the actual write policy. Only the test draft substitutes known items.
    let mut protected = 0;
    for entry in loadout
        .samurai
        .iter_mut()
        .chain(&mut loadout.ninja)
        .flatten()
    {
        let item = snap
            .items
            .iter()
            .find(|i| {
                i.uid == entry.uid && i.item_id == entry.item_id && i.inv_index == entry.inv_index
            })
            .unwrap();
        if !item.has_unknown_fields {
            continue;
        }
        let other = snap
            .items
            .iter()
            .find(|i| {
                !i.has_unknown_fields
                    && i.kind == item.kind
                    && i.category == item.category
                    && i.style_hint == item.style_hint
            })
            .unwrap();
        entry.item_id = other.item_id;
        entry.uid = other.uid;
        entry.inv_index = other.inv_index;
        protected += 1;
    }
    assert_eq!(protected, 2);

    // Optional Windows handoff. Only retain test outputs after the entire run passes.
    let export = (std::env::var("NIOH3_KEEP_TEST_STAGES").as_deref() == Ok("1")).then(|| {
        tempfile::Builder::new()
            .prefix("nioh3-stages-")
            .tempdir()
            .unwrap()
    });
    let submit = |stage: &str, req, allowed: std::ops::Range<usize>| {
        let previous = fs::read(&path).unwrap();
        let result = write_staged_edits(req, &state).unwrap();
        let backup = backup_dir(&scope)
            .join(&result.backup_created.id)
            .join("SAVEDATA.BIN");
        assert!(fs::read(backup).unwrap() == previous);
        let disk = fs::read(&path).unwrap();
        let before = decrypt_user_save(&previous).unwrap();
        let after = decrypt_user_save(&disk).unwrap();
        assert!(before[allowed.clone()] != after[allowed.clone()]);
        assert!(before[..allowed.start] == after[..allowed.start]);
        assert!(before[allowed.end..VALUE_OFFSET] == after[allowed.end..VALUE_OFFSET]);
        assert!(before[VALUE_OFFSET + 4..] == after[VALUE_OFFSET + 4..]);
        let fresh = parse_user_save(&disk, "disk", &catalog).unwrap();
        assert!(fresh.checksum_valid && fresh.capabilities.native_set_write_enabled);
        assert_eq!(fresh.anchors.equipment_sets_offset, Some(name));
        assert!(fresh.native_sets.iter().all(|s| s.missing_count == 0));
        assert_eq!(fresh.fingerprint_sha256, result.snapshot.fingerprint_sha256);
        if let Some(dir) = &export {
            let target = dir.path().join(stage);
            fs::create_dir(&target).unwrap();
            fs::write(target.join("SAVEDATA.BIN"), &disk).unwrap();
        }
        println!(
            "{stage}: {} sets, {} empty, {} changed bytes",
            fresh.native_sets.len(),
            fresh.native_empty_slots.len(),
            result.total_changed_plaintext_bytes
        );
        (fresh, result.backup_created.id)
    };
    let (renamed, initial) = submit("01-rename", first(), name..name + 64);
    assert_eq!(renamed.native_sets[0].name, "偏移改名");
    assert!(write_staged_edits(first(), &state)
        .unwrap_err()
        .contains("已变化"));
    let last = start + 19 * SET_STRIDE..start + 20 * SET_STRIDE;
    let (created, _) = submit(
        "02-create",
        request(
            &renamed.fingerprint_sha256,
            vec![create(loadout.clone())],
            vec![],
        ),
        last.clone(),
    );
    let new_set = &created.native_sets[1];
    assert_eq!(new_set.index, 19);
    assert_eq!((new_set.items.len(), new_set.soul_cores.len()), (22, 8));
    assert_eq!(new_set.attributes, original.attributes);
    assert_eq!(new_set.shortcuts, original.shortcuts);
    loadout.soul_cores[7] = None;
    loadout.shortcuts = Default::default();
    loadout.samurai[1] = None;
    let edit = NativeEdit {
        index: 0,
        name: "首槽覆盖".into(),
        change: NativeChange::Overwrite {
            loadout: Box::new(loadout),
        },
    };
    let (updated, _) = submit(
        "03-overwrite",
        request(&created.fingerprint_sha256, vec![edit], vec![]),
        name..name + 0x1ef0,
    );
    let set = &updated.native_sets[0];
    assert_eq!((set.items.len(), set.soul_cores.len()), (21, 7));
    assert!(set
        .shortcuts
        .as_ref()
        .unwrap()
        .iter()
        .flatten()
        .all(Option::is_none));
    let (deleted, _) = submit(
        "04-delete-last",
        request(&updated.fingerprint_sha256, vec![], vec![19]),
        last,
    );
    assert_eq!(deleted.native_sets[0].name, "首槽覆盖");
    assert!(deleted.native_empty_slots.contains(&19));
    let (empty, _) = submit(
        "05-empty",
        request(&deleted.fingerprint_sha256, vec![], vec![0]),
        start..start + SET_STRIDE,
    );
    assert_eq!(empty.native_empty_slots.len(), 20);
    assert!(empty.native_sets.is_empty());
    let pending = fs::read(&path).unwrap();
    let restored = restore_save_backup(initial, &scope, &empty.fingerprint_sha256, &state).unwrap();
    let recovery = backup_dir(&scope)
        .join(restored.outcome.pre_rollback_backup_id)
        .join("SAVEDATA.BIN");
    assert!(fs::read(recovery).unwrap() == pending);
    assert!(fs::read(&path).unwrap() == raw);
    assert!(fs::read(source).unwrap() == raw);
    if let Some(dir) = export {
        println!("Windows test stages: {}", dir.keep().display());
    }
}

#[test]
fn build_scroll_slots_keep_stamina_and_special_effects() {
    let slot = FormattedSlot {
        slot: 1, prefix: 14097, name: "武之深奥".into(), effect_id: 2,
        is_star: true, is_fixed: false, is_special_pool: false, is_grace: false,
        raw_value: 150, formatted_value: String::new(), roll: 0, matched_target: false,
    };
    assert!(available_build_scroll_slot(&slot));
    assert!(available_build_scroll_slot(&FormattedSlot { prefix: 63669, name: "体之深奥".into(), ..slot.clone() }));
    for protected in [
        FormattedSlot { prefix: 17193, name: "刚之深奥".into(), ..slot.clone() },
        FormattedSlot { prefix: 60609, ..slot.clone() },
        FormattedSlot { prefix: 46078, ..slot.clone() },
        FormattedSlot { is_fixed: true, ..slot.clone() },
        FormattedSlot { is_grace: true, ..slot.clone() },
        FormattedSlot { is_special_pool: true, ..slot.clone() },
        FormattedSlot { effect_id: 1, ..slot.clone() },
        FormattedSlot { name: "通往修罗道的指引".into(), ..slot },
    ] {
        assert!(!available_build_scroll_slot(&protected));
    }
}

#[test]
fn warehouse_seventh_affix_uses_the_planners_post_unlock_round() {
    use nioh3_core::fixtures::{build_synthetic_encrypted_save, synthetic_catalog};
    use nioh3_core::scroll_sim::{PAINTED_FLAG_BIT, UNFINISHED_MASTERPIECE_EID};

    let rules = ScrollRules::load_embedded_default().unwrap();
    let catalog = GameCatalog::load_embedded_default().unwrap();
    let mut snap = parse_user_save(&build_synthetic_encrypted_save(), "test", &synthetic_catalog()).unwrap();
    let mut scroll = snap.items.iter().find(|it| it.scroll_unlocked == Some(false)).unwrap().clone();
    scroll.scroll_seed = Some(957_651_848 | (3 << 28));
    scroll.scroll_revision = Some(2);
    scroll.scroll_pity = Some(0);
    scroll.scroll_remaining_attempts = Some(0);
    scroll.scroll_raw_flags = Some(0);
    let effect = scroll.effects[1].clone();
    // Replace the synthetic scroll's existing Grace before adding a masterpiece.
    scroll.effects[2] = nioh3_core::parser::ItemEffect { slot: 2, ..effect.clone() };
    for slot in 3..6 {
        scroll.effects.push(nioh3_core::parser::ItemEffect { slot, ..effect.clone() });
    }
    scroll.affix_slot_count = 6;
    let mut masterpiece = scroll.clone();
    masterpiece.effects[5].effect_id = UNFINISHED_MASTERPIECE_EID as u16;
    masterpiece.effects[5].prefix = 1;
    masterpiece.effects[5].roll_percent = 0;
    let mut painted = masterpiece.clone();
    painted.scroll_raw_flags = Some(PAINTED_FLAG_BIT);
    painted.scroll_painted = Some(true);
    let mut five = masterpiece.clone();
    five.effects.remove(4);
    five.effects[4].slot = 4;
    five.affix_slot_count = 5;
    five.scroll_clear_count = Some(0);
    let mut seven = scroll.clone();
    seven.effects.push(nioh3_core::parser::ItemEffect { slot: 6, ..effect });
    seven.affix_slot_count = 7;
    seven.rarity = 5;
    let mut ethereal = scroll.clone();
    ethereal.rarity = 5;
    snap.items = vec![scroll, masterpiece, painted, five, seven, ethereal];
    add_scroll_previews(&mut snap, &rules, &catalog);
    let rounds: Vec<_> = snap.items.iter().map(|it| it.scroll_seventh_affix_round).collect();
    assert_eq!(rounds, [None, Some(3), None, Some(3), None, Some(1)]);
    assert_eq!(snap.items[3].affix_slot_count, 5);
    assert_eq!(snap.items[3].effects.len(), 5);
    assert_eq!(snap.items[3].effects[4].effect_id, UNFINISHED_MASTERPIECE_EID as u16);
    snap.items[3].scroll_unlocked = Some(true);
    add_scroll_previews(&mut snap, &rules, &catalog);
    assert_eq!(snap.items[3].scroll_seventh_affix_round, None);
    assert!(snap.items[1].effects[5].finishing_grace_name.is_some());
    assert_eq!(snap.items[1].effects.len(), 6);
}
