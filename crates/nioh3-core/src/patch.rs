//! Minimal in-place byte-patch engine for Nioh 3 PC `SAVEDATA.BIN` lock flags.
//!
//! Safety invariants (Golden Rule):
//! 1. Never deserialize and re-serialize unknown regions.
//! 2. Verify original checksum before patching; abort if invalid.
//! 3. Locate every target dynamically by `(uid, inv_index)` and double-check raw
//!    bytes at `+0x28` (`uid`) and `+0x1C` (`inv_index`) before mutating `+0x18` bit `0x04`.
//! 4. Recompute ONLY the 4-byte checksum at `0x900194..0x900198`.
//! 5. Re-encrypt, then independently decrypt the encrypted output, verify checksum,
//!    and assert byte-for-byte that ZERO bytes outside `{target_offset + 0x18}` and
//!    `0x900194..0x900198` changed across the entire `0x9001B0`-byte save.

use crate::checksum::{patch_user_checksum, verify_user_checksum, ChecksumError, VALUE_OFFSET};
use crate::crypto::{decrypt_user_save, encrypt_user_save, CryptoError, USER_SAVE_SIZE};
use crate::lfmb::{GameCatalog, ItemKind};
use crate::parser::{
    build_empty_bag_record_f0, build_empty_item_record_e8, parse_user_save, transfer_vacancy,
    ItemLocation, ParseError, BAG_SLOTS, BAG_STRIDE,
    STOREHOUSE_SLOTS, STOREHOUSE_STRIDE,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use thiserror::Error;

pub const LOCK_FLAG_OFFSET: usize = 0x18;
pub const LOCK_FLAG_BIT: u8 = 0x04;
/// In-game Nioh 3 carrying limit for Backpack (equipment + soul cores).
pub const BACKPACK_CAPACITY_LIMIT: usize = 2000;
/// In-game Nioh 3 Storehouse capacity limit.
pub const STOREHOUSE_CAPACITY_LIMIT: usize = STOREHOUSE_SLOTS; // 4000

#[derive(Debug, Error)]
pub enum PatchError {
    #[error("parse error: {0}")]
    Parse(#[from] ParseError),
    #[error("crypto error: {0}")]
    Crypto(#[from] CryptoError),
    #[error("checksum error: {0}")]
    Checksum(#[from] ChecksumError),
    #[error("source save checksum is invalid (stored={stored:#010x}, computed={computed:#010x}); refusing to patch")]
    InvalidSourceChecksum { stored: u32, computed: u32 },
    #[error("snapshot failed uniqueness check (uid={unique_uid}, inv_index={unique_inv_index}); refusing to patch")]
    NonUniqueIdentifiers {
        unique_uid: bool,
        unique_inv_index: bool,
    },
    #[error("target item not found or ambiguous (uid={uid:#010x}, inv_index={inv_index:#010x}, matches={matches})")]
    TargetNotUnique {
        uid: u32,
        inv_index: u32,
        matches: usize,
    },
    #[error("target item is in unsupported location {0:?} (only Backpack/Storehouse may be lock-patched)")]
    UnsupportedLocation(ItemLocation),
    #[error("raw header sanity check failed at offset {offset:#x} for uid={uid:#010x} inv_index={inv_index:#010x}")]
    RawHeaderMismatch {
        offset: usize,
        uid: u32,
        inv_index: u32,
    },
    #[error("storehouse region anchor was not found in this save")]
    StorehouseAnchorMissing,
    #[error("native equipment sets anchor was not found in this save")]
    EquipmentSetsAnchorMissing,
    #[error("native equipment set slot #{0} does not exist or is already empty")]
    NativeSetNotFound(usize),
    #[error("战斗准备：{0}")]
    NativeEdit(String),
    #[error("item `{name}` cannot be transferred: {reason}")]
    TransferNotAllowed { name: String, reason: String },
    #[error("{target_label}空间不足：当前已有 {current}/{limit} 件，拟移入 {requested} 件，超出上限 {overflow} 件")]
    CapacityExceeded {
        target_label: String,
        current: usize,
        limit: usize,
        requested: usize,
        overflow: usize,
    },
    #[error("{0}可安全写入的空位不足，请减少转移数量")]
    InsufficientWritableSlots(&'static str),
    #[error("存档结构与已验证版本不匹配，只允许读取")]
    UnsupportedLayout,
    #[error("物品含未识别字段，不能用于本次写入：{0}")]
    Unrecognized(String),
    #[error("物品正在使用或已被战斗准备引用，无法解锁：{0}")]
    InUse(String),
    #[error("同一物品的操作重复或冲突，请重新暂存")]
    DuplicateOperation,
    #[error("post-patch verification failed: {0}")]
    VerificationFailed(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct LockPatchOp {
    pub uid: u32,
    pub inv_index: u32,
    pub set_locked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppliedLockChange {
    pub uid: u32,
    pub inv_index: u32,
    pub name: String,
    pub location: ItemLocation,
    pub slot_index: usize,
    pub flags_file_offset: usize,
    pub flags_before: u8,
    pub flags_after: u8,
}

#[derive(Debug, Clone)]
pub struct PatchedSaveOutput {
    pub encrypted_bytes: Vec<u8>,
    pub changes: Vec<AppliedLockChange>,
    pub old_checksum: u32,
    pub new_checksum: u32,
    pub total_changed_plaintext_bytes: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransferDirection {
    ToStorehouse,
    ToBackpack,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TransferItemRef {
    pub uid: u32,
    pub inv_index: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppliedTransferChange {
    pub uid: u32,
    pub inv_index: u32,
    pub name: String,
    pub from_location: ItemLocation,
    pub from_slot: usize,
    pub to_location: ItemLocation,
    pub to_slot: usize,
}

#[derive(Debug, Clone)]
pub struct TransferredSaveOutput {
    pub encrypted_bytes: Vec<u8>,
    pub changes: Vec<AppliedTransferChange>,
    pub old_checksum: u32,
    pub new_checksum: u32,
    pub total_changed_plaintext_bytes: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct StagedTransferOp {
    pub uid: u32,
    pub inv_index: u32,
    pub direction: TransferDirection,
}

#[derive(Debug, Clone)]
pub struct StagedSaveOutput {
    pub encrypted_bytes: Vec<u8>,
    pub lock_changes: Vec<AppliedLockChange>,
    pub transfer_changes: Vec<AppliedTransferChange>,
    pub deleted_native_sets: Vec<(usize, String)>,
    pub old_checksum: u32,
    pub new_checksum: u32,
    pub total_changed_plaintext_bytes: usize,
}

// Use clean slots first, then previously supported tagged slots, then known residuals.
fn transfer_destinations(
    plain: &[u8],
    bag_base: usize,
    sh_base: usize,
    direction: TransferDirection,
    count: usize,
) -> Result<Vec<usize>, PatchError> {
    let (base, slots, stride, label) = match direction {
        TransferDirection::ToBackpack => (bag_base, BAG_SLOTS, BAG_STRIDE, "背包"),
        TransferDirection::ToStorehouse => (sh_base, STOREHOUSE_SLOTS, STOREHOUSE_STRIDE, "仓库"),
    };
    if count == 0 {
        return Ok(Vec::new());
    }
    let mut vacancies: Vec<_> = plain[base..base + slots * stride]
        .chunks_exact(stride)
        .enumerate()
        .filter_map(|(index, record)| transfer_vacancy(record).map(|kind| (kind, index)))
        .collect();
    if vacancies.len() < count {
        return Err(PatchError::InsufficientWritableSlots(label));
    }
    vacancies.sort_unstable();
    Ok(vacancies.into_iter().take(count).map(|(_, index)| index).collect())
}

/// Transfer selected equipment items between Backpack (`0xF0`) and Storehouse (`0xE8`)
/// using canonical byte-exact slot moves + independent zero-extraneous-diff verification.
pub fn apply_transfer_patches(
    original_raw: &[u8],
    items_to_move: &[TransferItemRef],
    direction: TransferDirection,
    catalog: &GameCatalog,
) -> Result<TransferredSaveOutput, PatchError> {
    let original_plain = decrypt_user_save(original_raw)?;
    let src_cs = verify_user_checksum(&original_plain)?;
    if !src_cs.valid {
        return Err(PatchError::InvalidSourceChecksum {
            stored: src_cs.stored,
            computed: src_cs.computed,
        });
    }

    let snapshot = parse_user_save(&original_plain, "<transfer-source>", catalog)?;
    if !snapshot.stats.unique_uid_verified {
        return Err(PatchError::NonUniqueIdentifiers {
            unique_uid: snapshot.stats.unique_uid_verified,
            unique_inv_index: snapshot.stats.unique_inv_index_verified,
        });
    }
    if !snapshot.capabilities.transfer_enabled {
        return Err(PatchError::UnsupportedLayout);
    }

    let bag_base = snapshot.anchors.backpack_offset;
    let sh_base = snapshot
        .anchors
        .storehouse_offset
        .ok_or(PatchError::StorehouseAnchorMissing)?;

    let expected_src = match direction {
        TransferDirection::ToStorehouse => ItemLocation::Backpack,
        TransferDirection::ToBackpack => ItemLocation::Storehouse,
    };

    // Deduplicate & validate all requested items first
    let mut seen: HashSet<(u32, u32)> = HashSet::new();
    let mut validated = Vec::new();
    for req in items_to_move {
        if !seen.insert((req.uid, req.inv_index)) {
            continue;
        }
        let matches: Vec<_> = snapshot
            .items
            .iter()
            .filter(|it| it.uid == req.uid && it.inv_index == req.inv_index)
            .collect();
        if matches.len() != 1 {
            return Err(PatchError::TargetNotUnique {
                uid: req.uid,
                inv_index: req.inv_index,
                matches: matches.len(),
            });
        }
        let it = matches[0];
        if it.has_unknown_fields {
            return Err(PatchError::Unrecognized(it.name.clone()));
        }
        if it.location != expected_src {
            return Err(PatchError::TransferNotAllowed {
                name: it.name.clone(),
                reason: "物品不在当前来源区域".to_string(),
            });
        }
        if matches!(it.kind, ItemKind::SoulCore | ItemKind::Scroll) {
            return Err(PatchError::TransferNotAllowed {
                name: it.name.clone(),
                reason: "魂核与绘卷不支持在背包与仓库间转移".to_string(),
            });
        }
        if it.equipped_samurai_slot.is_some()
            || it.equipped_ninja_slot.is_some()
            || it.equipped_onmyo_seat.is_some()
        {
            return Err(PatchError::TransferNotAllowed {
                name: it.name.clone(),
                reason: "当前穿戴中的装备不可移入仓库".to_string(),
            });
        }
        validated.push(it);
    }

    if validated.is_empty() {
        return Err(PatchError::VerificationFailed(
            "没有可转移的有效装备".to_string(),
        ));
    }

    // Check target capacity limits strictly
    let bag_occupied = snapshot.stats.backpack_equipment + snapshot.stats.backpack_soul_cores;
    let sh_occupied = snapshot.stats.storehouse_equipment;
    let req_count = validated.len();

    match direction {
        TransferDirection::ToStorehouse => {
            if sh_occupied + req_count > STOREHOUSE_CAPACITY_LIMIT {
                return Err(PatchError::CapacityExceeded {
                    target_label: "仓库".to_string(),
                    current: sh_occupied,
                    limit: STOREHOUSE_CAPACITY_LIMIT,
                    requested: req_count,
                    overflow: sh_occupied + req_count - STOREHOUSE_CAPACITY_LIMIT,
                });
            }
        }
        TransferDirection::ToBackpack => {
            if bag_occupied + req_count > BACKPACK_CAPACITY_LIMIT {
                return Err(PatchError::CapacityExceeded {
                    target_label: "背包".to_string(),
                    current: bag_occupied,
                    limit: BACKPACK_CAPACITY_LIMIT,
                    requested: req_count,
                    overflow: bag_occupied + req_count - BACKPACK_CAPACITY_LIMIT,
                });
            }
        }
    }

    let free_dst_slots = transfer_destinations(&original_plain, bag_base, sh_base, direction, req_count)?;
    let mut patched_plain = original_plain.clone();
    let empty_e8 = build_empty_item_record_e8();
    let empty_f0 = build_empty_bag_record_f0();
    let mut allowed_ranges: Vec<(usize, usize)> = Vec::with_capacity(req_count * 2 + 1);
    let mut changes: Vec<AppliedTransferChange> = Vec::with_capacity(req_count);

    for (it, dst_slot) in validated.into_iter().zip(free_dst_slots.into_iter()) {
        let src_off = it.file_offset;
        // Double-check raw UID & inv_index at source offset before moving
        let raw_uid = u32::from_le_bytes(patched_plain[src_off + 0x28..src_off + 0x2C].try_into().unwrap());
        let raw_inv = u32::from_le_bytes(patched_plain[src_off + 0x1C..src_off + 0x20].try_into().unwrap());
        if raw_uid != it.uid || raw_inv != it.inv_index {
            return Err(PatchError::RawHeaderMismatch {
                offset: src_off,
                uid: it.uid,
                inv_index: it.inv_index,
            });
        }

        let mut payload_e8 = [0u8; STOREHOUSE_STRIDE];
        payload_e8.copy_from_slice(&patched_plain[src_off..src_off + STOREHOUSE_STRIDE]);

        match direction {
            TransferDirection::ToStorehouse => {
                let dst_off = sh_base + dst_slot * STOREHOUSE_STRIDE;
                patched_plain[dst_off..dst_off + STOREHOUSE_STRIDE].copy_from_slice(&payload_e8);
                patched_plain[src_off..src_off + BAG_STRIDE].copy_from_slice(&empty_f0);
                allowed_ranges.push((src_off, src_off + BAG_STRIDE));
                allowed_ranges.push((dst_off, dst_off + STOREHOUSE_STRIDE));
                changes.push(AppliedTransferChange {
                    uid: it.uid,
                    inv_index: it.inv_index,
                    name: it.name.clone(),
                    from_location: ItemLocation::Backpack,
                    from_slot: it.slot_index,
                    to_location: ItemLocation::Storehouse,
                    to_slot: dst_slot,
                });
            }
            TransferDirection::ToBackpack => {
                let dst_off = bag_base + dst_slot * BAG_STRIDE;
                patched_plain[dst_off..dst_off + STOREHOUSE_STRIDE].copy_from_slice(&payload_e8);
                patched_plain[dst_off + STOREHOUSE_STRIDE..dst_off + BAG_STRIDE]
                    .copy_from_slice(&[0x11, 0, 0, 0, 0x11, 0, 0, 0]);
                patched_plain[src_off..src_off + STOREHOUSE_STRIDE].copy_from_slice(&empty_e8);
                allowed_ranges.push((src_off, src_off + STOREHOUSE_STRIDE));
                allowed_ranges.push((dst_off, dst_off + BAG_STRIDE));
                changes.push(AppliedTransferChange {
                    uid: it.uid,
                    inv_index: it.inv_index,
                    name: it.name.clone(),
                    from_location: ItemLocation::Storehouse,
                    from_slot: it.slot_index,
                    to_location: ItemLocation::Backpack,
                    to_slot: dst_slot,
                });
            }
        }
    }

    let new_cs = patch_user_checksum(&mut patched_plain)?;
    let encrypted_bytes = encrypt_user_save(&patched_plain)?;

    // Independent re-read verification + strict zero-extraneous-byte-diff assertion
    let verified_plain = decrypt_user_save(&encrypted_bytes)?;
    let verified_cs = verify_user_checksum(&verified_plain)?;
    if !verified_cs.valid || verified_cs.stored != new_cs.computed {
        return Err(PatchError::VerificationFailed(format!(
            "re-decrypted checksum invalid: stored={:#010x}, computed={:#010x}",
            verified_cs.stored, verified_cs.computed
        )));
    }

    let mut total_diff = 0usize;
    for i in 0..USER_SAVE_SIZE {
        if original_plain[i] == verified_plain[i] {
            continue;
        }
        total_diff += 1;
        if (VALUE_OFFSET..VALUE_OFFSET + 4).contains(&i) {
            continue;
        }
        let in_allowed = allowed_ranges.iter().any(|&(s, e)| i >= s && i < e);
        if !in_allowed {
            return Err(PatchError::VerificationFailed(format!(
                "extraneous byte changed during transfer at {i:#x}"
            )));
        }
    }

    Ok(TransferredSaveOutput {
        encrypted_bytes,
        changes,
        old_checksum: src_cs.stored,
        new_checksum: new_cs.computed,
        total_changed_plaintext_bytes: total_diff,
    })
}

/// Atomically apply a combined batch of staged lock/unlock ops, bidirectional
/// Backpack <-> Storehouse transfers, AND Native Equipment Set edits in ONE
/// single checksum update, ONE independent zero-extraneous-diff verification,
/// and ONE atomic file write.
pub fn apply_staged_patches(
    original_raw: &[u8],
    lock_ops: &[LockPatchOp],
    transfer_ops: &[StagedTransferOp],
    delete_native_set_indices: &[usize],
    native_edits: &[crate::native_sets::NativeEdit],
    catalog: &GameCatalog,
) -> Result<StagedSaveOutput, PatchError> {
    let original_plain = decrypt_user_save(original_raw)?;
    let src_cs = verify_user_checksum(&original_plain)?;
    if !src_cs.valid {
        return Err(PatchError::InvalidSourceChecksum {
            stored: src_cs.stored,
            computed: src_cs.computed,
        });
    }

    let snapshot = parse_user_save(&original_plain, "<staged-source>", catalog)?;
    if !snapshot.stats.unique_uid_verified {
        return Err(PatchError::NonUniqueIdentifiers {
            unique_uid: snapshot.stats.unique_uid_verified,
            unique_inv_index: snapshot.stats.unique_inv_index_verified,
        });
    }
    if snapshot.capabilities.inventory_error.is_some() || !snapshot.capabilities.record_headers_valid
        || (!lock_ops.is_empty() && !snapshot.capabilities.write_lock_enabled)
        || (!transfer_ops.is_empty() && !snapshot.capabilities.transfer_enabled)
        || ((!native_edits.is_empty() || !delete_native_set_indices.is_empty())
            && !snapshot.capabilities.native_set_write_enabled)
    {
        return Err(PatchError::UnsupportedLayout);
    }

    let mut patched_plain = original_plain.clone();
    let mut allowed_ranges: Vec<(usize, usize)> = Vec::new();
    let mut lock_changes: Vec<AppliedLockChange> = Vec::new();
    let mut transfer_changes: Vec<AppliedTransferChange> = Vec::new();


    // Phase 1: Apply lock flag mutations in-place BEFORE any slot transfers
    // (so an item that is both locked AND transferred carries its updated lock flag!)
    let mut seen_locks: HashSet<(u32, u32)> = HashSet::new();
    for op in lock_ops {
        if !seen_locks.insert((op.uid, op.inv_index)) {
            return Err(PatchError::DuplicateOperation);
        }
        let matches: Vec<_> = snapshot
            .items
            .iter()
            .filter(|it| it.uid == op.uid && it.inv_index == op.inv_index)
            .collect();
        if matches.len() != 1 {
            return Err(PatchError::TargetNotUnique {
                uid: op.uid,
                inv_index: op.inv_index,
                matches: matches.len(),
            });
        }
        let item = matches[0];
        if item.has_unknown_fields {
            return Err(PatchError::Unrecognized(item.name.clone()));
        }
        if !matches!(item.location, ItemLocation::Backpack | ItemLocation::Storehouse) {
            return Err(PatchError::UnsupportedLocation(item.location));
        }
        if !op.set_locked && item.locked && (!item.can_bulk_unlock()
            || native_edits.iter().any(|edit| edit.references_inventory_uid(op.uid)))
        {
            return Err(PatchError::InUse(item.name.clone()));
        }
        let off = item.file_offset;
        let raw_uid = u32::from_le_bytes(patched_plain[off + 0x28..off + 0x2C].try_into().unwrap());
        let raw_inv = u32::from_le_bytes(patched_plain[off + 0x1C..off + 0x20].try_into().unwrap());
        if raw_uid != op.uid || raw_inv != op.inv_index {
            return Err(PatchError::RawHeaderMismatch {
                offset: off,
                uid: op.uid,
                inv_index: op.inv_index,
            });
        }
        let flags_off = off + LOCK_FLAG_OFFSET;
        let before = patched_plain[flags_off];
        let after = if op.set_locked {
            before | LOCK_FLAG_BIT
        } else {
            before & !LOCK_FLAG_BIT
        };
        if before != after {
            patched_plain[flags_off] = after;
            allowed_ranges.push((flags_off, flags_off + 1));
            lock_changes.push(AppliedLockChange {
                uid: op.uid,
                inv_index: op.inv_index,
                name: item.name.clone(),
                location: item.location,
                slot_index: item.slot_index,
                flags_file_offset: flags_off,
                flags_before: before,
                flags_after: after,
            });
        }
    }

    // Copy inventory records after lock changes but before any slot moves.
    let native_source = (!native_edits.is_empty() && !lock_changes.is_empty()).then(|| patched_plain.clone());
    let deleted_native_sets = crate::native_sets::apply(
        native_source.as_deref().unwrap_or(&original_plain), &mut patched_plain, &snapshot,
        catalog, native_edits, delete_native_set_indices, &mut allowed_ranges,
    )?;

    // Phase 2: Validate & execute bidirectional transfers (vacate all sources first, then allocate destinations)
    if !transfer_ops.is_empty() {
        let bag_base = snapshot.anchors.backpack_offset;
        let sh_base = snapshot
            .anchors
            .storehouse_offset
            .ok_or(PatchError::StorehouseAnchorMissing)?;

        let mut seen_tx: HashSet<(u32, u32)> = HashSet::new();
        let mut to_sh = Vec::new();
        let mut to_bag = Vec::new();

        for op in transfer_ops {
            if !seen_tx.insert((op.uid, op.inv_index)) {
                return Err(PatchError::DuplicateOperation);
            }
            let matches: Vec<_> = snapshot
                .items
                .iter()
                .filter(|it| it.uid == op.uid && it.inv_index == op.inv_index)
                .collect();
            if matches.len() != 1 {
                return Err(PatchError::TargetNotUnique {
                    uid: op.uid,
                    inv_index: op.inv_index,
                    matches: matches.len(),
                });
            }
            let it = matches[0];
            if it.has_unknown_fields {
                return Err(PatchError::Unrecognized(it.name.clone()));
            }
            if matches!(it.kind, ItemKind::SoulCore | ItemKind::Scroll) {
                return Err(PatchError::TransferNotAllowed {
                    name: it.name.clone(),
                    reason: "魂核与绘卷不支持在背包与仓库间转移".to_string(),
                });
            }
            if it.equipped_samurai_slot.is_some()
                || it.equipped_ninja_slot.is_some()
                || it.equipped_onmyo_seat.is_some()
            {
                return Err(PatchError::TransferNotAllowed {
                    name: it.name.clone(),
                    reason: "当前穿戴中的装备不可移入仓库".to_string(),
                });
            }
            match (op.direction, it.location) {
                (TransferDirection::ToStorehouse, ItemLocation::Backpack) => to_sh.push(it),
                (TransferDirection::ToBackpack, ItemLocation::Storehouse) => to_bag.push(it),
                _ => continue, // Already in desired location (no-op)
            }
        }

        // Net capacity check after simultaneous swaps
        let bag_occ = snapshot.stats.backpack_equipment + snapshot.stats.backpack_soul_cores;
        let sh_occ = snapshot.stats.storehouse_equipment;
        let final_sh = sh_occ + to_sh.len() - to_bag.len();
        let final_bag = bag_occ + to_bag.len() - to_sh.len();

        if final_sh > STOREHOUSE_CAPACITY_LIMIT {
            return Err(PatchError::CapacityExceeded {
                target_label: "仓库".to_string(),
                current: sh_occ,
                limit: STOREHOUSE_CAPACITY_LIMIT,
                requested: to_sh.len(),
                overflow: final_sh - STOREHOUSE_CAPACITY_LIMIT,
            });
        }
        if final_bag > BACKPACK_CAPACITY_LIMIT {
            return Err(PatchError::CapacityExceeded {
                target_label: "背包".to_string(),
                current: bag_occ,
                limit: BACKPACK_CAPACITY_LIMIT,
                requested: to_bag.len(),
                overflow: final_bag - BACKPACK_CAPACITY_LIMIT,
            });
        }

        let empty_e8 = build_empty_item_record_e8();
        let empty_f0 = build_empty_bag_record_f0();

        // Extract payloads (including any Phase-1 lock flag updates!) & vacate source slots
        let mut out_to_sh: Vec<(&crate::parser::InventoryItem, [u8; STOREHOUSE_STRIDE])> =
            Vec::with_capacity(to_sh.len());
        for it in to_sh {
            let src_off = it.file_offset;
            let mut payload = [0u8; STOREHOUSE_STRIDE];
            payload.copy_from_slice(&patched_plain[src_off..src_off + STOREHOUSE_STRIDE]);
            patched_plain[src_off..src_off + BAG_STRIDE].copy_from_slice(&empty_f0);
            allowed_ranges.push((src_off, src_off + BAG_STRIDE));
            out_to_sh.push((it, payload));
        }

        let mut out_to_bag: Vec<(&crate::parser::InventoryItem, [u8; STOREHOUSE_STRIDE])> =
            Vec::with_capacity(to_bag.len());
        for it in to_bag {
            let src_off = it.file_offset;
            let mut payload = [0u8; STOREHOUSE_STRIDE];
            payload.copy_from_slice(&patched_plain[src_off..src_off + STOREHOUSE_STRIDE]);
            patched_plain[src_off..src_off + STOREHOUSE_STRIDE].copy_from_slice(&empty_e8);
            allowed_ranges.push((src_off, src_off + STOREHOUSE_STRIDE));
            out_to_bag.push((it, payload));
        }

        // Allocate after vacating both sources so a full inventory can still swap.
        let sh_slots = transfer_destinations(
            &patched_plain, bag_base, sh_base, TransferDirection::ToStorehouse, out_to_sh.len(),
        )?;
        let bag_slots = transfer_destinations(
            &patched_plain, bag_base, sh_base, TransferDirection::ToBackpack, out_to_bag.len(),
        )?;
        for ((it, payload), dst_slot) in out_to_sh.into_iter().zip(sh_slots) {
            let dst_off = sh_base + dst_slot * STOREHOUSE_STRIDE;
            patched_plain[dst_off..dst_off + STOREHOUSE_STRIDE].copy_from_slice(&payload);
            allowed_ranges.push((dst_off, dst_off + STOREHOUSE_STRIDE));
            transfer_changes.push(AppliedTransferChange {
                uid: it.uid,
                inv_index: it.inv_index,
                name: it.name.clone(),
                from_location: ItemLocation::Backpack,
                from_slot: it.slot_index,
                to_location: ItemLocation::Storehouse,
                to_slot: dst_slot,
            });
        }

        for ((it, payload), dst_slot) in out_to_bag.into_iter().zip(bag_slots) {
            let dst_off = bag_base + dst_slot * BAG_STRIDE;
            patched_plain[dst_off..dst_off + STOREHOUSE_STRIDE].copy_from_slice(&payload);
            patched_plain[dst_off + STOREHOUSE_STRIDE..dst_off + BAG_STRIDE]
                .copy_from_slice(&[0x11, 0, 0, 0, 0x11, 0, 0, 0]);
            allowed_ranges.push((dst_off, dst_off + BAG_STRIDE));
            transfer_changes.push(AppliedTransferChange {
                uid: it.uid,
                inv_index: it.inv_index,
                name: it.name.clone(),
                from_location: ItemLocation::Storehouse,
                from_slot: it.slot_index,
                to_location: ItemLocation::Backpack,
                to_slot: dst_slot,
            });
        }
    }

    let new_cs = patch_user_checksum(&mut patched_plain)?;
    let encrypted_bytes = encrypt_user_save(&patched_plain)?;

    // Independent re-read verification + strict zero-extraneous-byte-diff assertion
    let verified_plain = decrypt_user_save(&encrypted_bytes)?;
    let verified_cs = verify_user_checksum(&verified_plain)?;
    if !verified_cs.valid || verified_cs.stored != new_cs.computed {
        return Err(PatchError::VerificationFailed(format!(
            "re-decrypted checksum invalid: stored={:#010x}, computed={:#010x}",
            verified_cs.stored, verified_cs.computed
        )));
    }

    let mut total_diff = 0usize;
    for i in 0..USER_SAVE_SIZE {
        if original_plain[i] == verified_plain[i] {
            continue;
        }
        total_diff += 1;
        if (VALUE_OFFSET..VALUE_OFFSET + 4).contains(&i) {
            continue;
        }
        let in_allowed = allowed_ranges.iter().any(|&(s, e)| i >= s && i < e);
        if !in_allowed {
            return Err(PatchError::VerificationFailed(format!(
                "extraneous byte changed during staged patch at {i:#x}"
            )));
        }
    }

    let after = parse_user_save(&verified_plain, "<staged-verify>", catalog)?;
    if after.capabilities.inventory_error.is_some() || !after.capabilities.record_headers_valid
        || after.items.len() != snapshot.items.len()
        || (snapshot.capabilities.transfer_enabled && !after.capabilities.transfer_enabled)
        || (snapshot.capabilities.write_lock_enabled && !after.capabilities.write_lock_enabled)
        || (snapshot.capabilities.native_set_write_enabled && !after.capabilities.native_set_write_enabled)
    {
        return Err(PatchError::VerificationFailed("写入后物品数量或标识异常".into()));
    }
    let live: HashMap<_, _> = after.items.iter()
        .filter(|it| it.location != ItemLocation::Scrolls)
        .map(|it| ((it.uid, it.inv_index), it)).collect();
    for op in lock_ops {
        if !live.get(&(op.uid, op.inv_index)).is_some_and(|it| it.locked == op.set_locked) {
            return Err(PatchError::VerificationFailed("锁定状态重读不一致".into()));
        }
    }
    for change in &transfer_changes {
        if !live.get(&(change.uid, change.inv_index)).is_some_and(|it|
            it.location == change.to_location && it.slot_index == change.to_slot)
        {
            return Err(PatchError::VerificationFailed("转仓位置重读不一致".into()));
        }
    }
    crate::native_sets::verify(&snapshot, &after, native_edits, delete_native_set_indices)?;

    Ok(StagedSaveOutput {
        encrypted_bytes,
        lock_changes,
        transfer_changes,
        deleted_native_sets,
        old_checksum: src_cs.stored,
        new_checksum: new_cs.computed,
        total_changed_plaintext_bytes: total_diff,
    })
}

/// Apply minimal lock-flag byte patches to an encrypted (or plaintext) Nioh 3 user save
/// and return verified encrypted bytes ready to be written atomically.
pub fn apply_lock_patches(
    original_raw: &[u8],
    ops: &[LockPatchOp],
    catalog: &GameCatalog,
) -> Result<PatchedSaveOutput, PatchError> {
    let original_plain = decrypt_user_save(original_raw)?;
    let src_cs = verify_user_checksum(&original_plain)?;
    if !src_cs.valid {
        return Err(PatchError::InvalidSourceChecksum {
            stored: src_cs.stored,
            computed: src_cs.computed,
        });
    }

    let snapshot = parse_user_save(&original_plain, "<patch-source>", catalog)?;
    if !snapshot.stats.unique_uid_verified {
        return Err(PatchError::NonUniqueIdentifiers {
            unique_uid: snapshot.stats.unique_uid_verified,
            unique_inv_index: snapshot.stats.unique_inv_index_verified,
        });
    }
    if !snapshot.capabilities.write_lock_enabled {
        return Err(PatchError::UnsupportedLayout);
    }

    let mut patched_plain = original_plain.clone();
    let mut allowed_lock_offsets: HashMap<usize, (u8, u8)> = HashMap::new();
    let mut seen_targets: HashSet<(u32, u32)> = HashSet::new();
    let mut changes: Vec<AppliedLockChange> = Vec::new();

    for op in ops {
        if !seen_targets.insert((op.uid, op.inv_index)) {
            continue;
        }
        let matches: Vec<_> = snapshot
            .items
            .iter()
            .filter(|it| it.uid == op.uid && it.inv_index == op.inv_index)
            .collect();
        if matches.len() != 1 {
            return Err(PatchError::TargetNotUnique {
                uid: op.uid,
                inv_index: op.inv_index,
                matches: matches.len(),
            });
        }
        let item = matches[0];
        if item.has_unknown_fields {
            return Err(PatchError::Unrecognized(item.name.clone()));
        }
        if !matches!(item.location, ItemLocation::Backpack | ItemLocation::Storehouse) {
            return Err(PatchError::UnsupportedLocation(item.location));
        }

        let off = item.file_offset;
        if off + 0x30 > USER_SAVE_SIZE {
            return Err(PatchError::RawHeaderMismatch {
                offset: off,
                uid: op.uid,
                inv_index: op.inv_index,
            });
        }
        let raw_uid = u32::from_le_bytes(patched_plain[off + 0x28..off + 0x2C].try_into().unwrap());
        let raw_inv = u32::from_le_bytes(patched_plain[off + 0x1C..off + 0x20].try_into().unwrap());
        if raw_uid != op.uid || raw_inv != op.inv_index {
            return Err(PatchError::RawHeaderMismatch {
                offset: off,
                uid: op.uid,
                inv_index: op.inv_index,
            });
        }

        let flags_off = off + LOCK_FLAG_OFFSET;
        let before = patched_plain[flags_off];
        let after = if op.set_locked {
            before | LOCK_FLAG_BIT
        } else {
            before & !LOCK_FLAG_BIT
        };

        if before != after {
            patched_plain[flags_off] = after;
            allowed_lock_offsets.insert(flags_off, (before, after));
            changes.push(AppliedLockChange {
                uid: op.uid,
                inv_index: op.inv_index,
                name: item.name.clone(),
                location: item.location,
                slot_index: item.slot_index,
                flags_file_offset: flags_off,
                flags_before: before,
                flags_after: after,
            });
        }
    }

    // Recompute ONLY the 4-byte checksum at 0x900194..0x900198.
    let new_cs = patch_user_checksum(&mut patched_plain)?;
    let encrypted_bytes = encrypt_user_save(&patched_plain)?;

    // Independent re-read verification: decrypt back, verify checksum, and assert
    // zero extraneous byte diffs across the entire 0x9001B0 save.
    let verified_plain = decrypt_user_save(&encrypted_bytes)?;
    let verified_cs = verify_user_checksum(&verified_plain)?;
    if !verified_cs.valid || verified_cs.stored != new_cs.computed {
        return Err(PatchError::VerificationFailed(format!(
            "re-decrypted checksum invalid: stored={:#010x}, computed={:#010x}",
            verified_cs.stored, verified_cs.computed
        )));
    }

    let mut total_diff = 0usize;
    for i in 0..USER_SAVE_SIZE {
        let a = original_plain[i];
        let b = verified_plain[i];
        if a == b {
            continue;
        }
        total_diff += 1;
        if (VALUE_OFFSET..VALUE_OFFSET + 4).contains(&i) {
            continue;
        }
        match allowed_lock_offsets.get(&i) {
            Some(&(exp_before, exp_after)) => {
                if a != exp_before || b != exp_after || (a ^ b) != LOCK_FLAG_BIT {
                    return Err(PatchError::VerificationFailed(format!(
                        "unexpected lock byte delta at {i:#x}: {a:#04x} -> {b:#04x}"
                    )));
                }
            }
            None => {
                return Err(PatchError::VerificationFailed(format!(
                    "extraneous byte changed at {i:#x}: {a:#04x} -> {b:#04x}"
                )));
            }
        }
    }

    // Also confirm every planned lock change actually manifested in verified_plain.
    for (&off, &(_, exp_after)) in &allowed_lock_offsets {
        if verified_plain[off] != exp_after {
            return Err(PatchError::VerificationFailed(format!(
                "planned lock byte at {off:#x} did not persist"
            )));
        }
    }

    Ok(PatchedSaveOutput {
        encrypted_bytes,
        changes,
        old_checksum: src_cs.stored,
        new_checksum: new_cs.computed,
        total_changed_plaintext_bytes: total_diff,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fixtures::{build_synthetic_encrypted_save, synthetic_catalog};

    #[test]
    fn staged_batch_rejects_unknown_items_duplicates_and_unverified_layout() {
        let mut cat = synthetic_catalog();
        let enc = build_synthetic_encrypted_save();
        let snap = parse_user_save(&enc, "syn", &cat).unwrap();
        let locked = snap.items.iter().find(|i| i.inv_index == 0x1001).unwrap();
        let other = snap.items.iter().find(|i| i.inv_index == 0x1002).unwrap();
        let unlock = LockPatchOp { uid: locked.uid, inv_index: locked.inv_index, set_locked: false };
        let lock = LockPatchOp { uid: other.uid, inv_index: other.inv_index, set_locked: true };
        let apply = |source: &[u8], ops: &[LockPatchOp], catalog: &GameCatalog| {
            apply_staged_patches(source, ops, &[], &[], &[], catalog)
        };
        assert!(matches!(apply(&enc, &[lock.clone(), lock.clone()], &cat), Err(PatchError::DuplicateOperation)));
        let mut plain = decrypt_user_save(&enc).unwrap();
        plain[crate::parser::V302_SETS_HINT - 0x2ef0 - 12] ^= 1;
        patch_user_checksum(&mut plain).unwrap();
        let altered = encrypt_user_save(&plain).unwrap();
        assert!(matches!(apply(&altered, std::slice::from_ref(&lock), &cat), Err(PatchError::UnsupportedLayout)));
        assert!(matches!(apply(&enc, &[lock, unlock], &cat), Err(PatchError::InUse(_))));
        cat.items.remove(&locked.item_id);
        assert!(matches!(apply(&enc, &[lock, unlock], &cat), Err(PatchError::Unrecognized(_))));
    }

    #[test]
    fn minimal_lock_patch_changes_only_lock_bit_and_checksum() {
        let cat = synthetic_catalog();
        let enc = build_synthetic_encrypted_save();
        let snap_before = parse_user_save(&enc, "syn", &cat).unwrap();
        let target = snap_before
            .items
            .iter()
            .find(|it| !it.locked && it.location == ItemLocation::Backpack)
            .expect("unlocked backpack item");

        let out = apply_lock_patches(
            &enc,
            &[LockPatchOp {
                uid: target.uid,
                inv_index: target.inv_index,
                set_locked: true,
            }],
            &cat,
        )
        .expect("apply lock patch");

        assert_eq!(out.changes.len(), 1);
        assert_eq!(out.changes[0].flags_before ^ out.changes[0].flags_after, LOCK_FLAG_BIT);
        // 1 lock byte + up to 4 checksum bytes
        assert!(out.total_changed_plaintext_bytes >= 1 && out.total_changed_plaintext_bytes <= 5);

        let snap_after = parse_user_save(&out.encrypted_bytes, "syn-patched", &cat).unwrap();
        assert!(snap_after.checksum_valid);
        let target_after = snap_after
            .items
            .iter()
            .find(|it| it.uid == target.uid && it.inv_index == target.inv_index)
            .unwrap();
        assert!(target_after.locked);

        // Unlocking back restores exact original plaintext & checksum
        let restored = apply_lock_patches(
            &out.encrypted_bytes,
            &[LockPatchOp {
                uid: target.uid,
                inv_index: target.inv_index,
                set_locked: false,
            }],
            &cat,
        )
        .expect("unlock patch");
        assert_eq!(restored.new_checksum, out.old_checksum);
        assert_eq!(restored.encrypted_bytes, enc);
    }

    #[test]
    fn transfer_paths_use_standard_before_residual_and_refuse_unknown_slots() {
        let cat = synthetic_catalog();
        let mut plain = decrypt_user_save(&build_synthetic_encrypted_save()).unwrap();
        let snap = parse_user_save(&plain, "synthetic", &cat).unwrap();
        let bag = snap.anchors.backpack_offset;
        let direction = TransferDirection::ToBackpack;
        let incoming: Vec<_> = snap.items.iter()
            .filter(|i| i.location == ItemLocation::Storehouse)
            .map(|i| TransferItemRef { uid: i.uid, inv_index: i.inv_index })
            .collect();
        let staged: Vec<_> = incoming.iter().map(|i| StagedTransferOp {
            uid: i.uid, inv_index: i.inv_index, direction,
        }).collect();

        // Only the last slot is standard. The two lowest residuals have different formats.
        let first = bag + 7 * BAG_STRIDE;
        let last = bag + (BAG_SLOTS - 1) * BAG_STRIDE;
        let mut residual = build_empty_bag_record_f0();
        residual[0x0E] = 3;
        for record in plain[first..last].chunks_exact_mut(BAG_STRIDE) {
            record.copy_from_slice(&residual);
        }
        plain[first + BAG_STRIDE + 0x0E] = 0;
        plain[first + BAG_STRIDE + 0x18] = 0;
        plain[first + BAG_STRIDE + 0x43] = 0xB7;
        plain[last..last + BAG_STRIDE].copy_from_slice(&build_empty_bag_record_f0());
        patch_user_checksum(&mut plain).unwrap();
        let direct = |raw: &[u8]| apply_transfer_patches(raw, &incoming, direction, &cat);
        let batch = |raw: &[u8]| apply_staged_patches(raw, &[], &staged, &[], &[], &cat);
        let single = direct(&plain).unwrap();
        let combined = batch(&plain).unwrap();
        for (bytes, changes) in [
            (single.encrypted_bytes, single.changes),
            (combined.encrypted_bytes, combined.transfer_changes),
        ] {
            assert_eq!(changes.iter().map(|c| c.to_slot).collect::<Vec<_>>(), [BAG_SLOTS - 1, 7, 8]);
            let after = decrypt_user_save(&bytes).unwrap();
            assert!(after[first + 2 * BAG_STRIDE..last] == plain[first + 2 * BAG_STRIDE..last]);
            assert!(parse_user_save(&bytes, "after", &cat).unwrap().capabilities.transfer_enabled);
        }

        plain[first + 0x0E] = 2;
        patch_user_checksum(&mut plain).unwrap();
        assert!(matches!(direct(&plain), Err(PatchError::UnsupportedLayout)));
        assert!(matches!(batch(&plain), Err(PatchError::UnsupportedLayout)));
    }

    #[test]
    fn storehouse_prefers_standard_then_tagged_then_verified_residuals() {
        let mut store = vec![0u8; STOREHOUSE_STRIDE * STOREHOUSE_SLOTS];
        let mut residual = build_empty_item_record_e8();
        residual[0x18] = 0;
        residual[0x36] = 0xAE;
        residual[0xD7] = 0xFF;
        for record in store.chunks_exact_mut(STOREHOUSE_STRIDE) {
            record.copy_from_slice(&residual);
        }
        store[STOREHOUSE_STRIDE + 0x18] = 2;
        store[3 * STOREHOUSE_STRIDE..4 * STOREHOUSE_STRIDE].fill(0);
        let select = |n| transfer_destinations(&store, 0, 0, TransferDirection::ToStorehouse, n);
        assert_eq!(select(1).unwrap(), [3]);
        assert_eq!(select(4).unwrap(), [3, 1, 0, 2]);
        assert!(matches!(select(STOREHOUSE_SLOTS + 1), Err(PatchError::InsufficientWritableSlots(_))));
    }

    #[test]
    fn transfer_between_backpack_and_storehouse_preserves_uid_and_checksum() {
        let cat = synthetic_catalog();
        let enc = build_synthetic_encrypted_save();
        let snap0 = parse_user_save(&enc, "syn", &cat).unwrap();
        let bag_item = snap0
            .items
            .iter()
            .find(|i| i.inv_index == 0x1002 && i.location == ItemLocation::Backpack)
            .unwrap();

        // 1. Move Backpack -> Storehouse
        let to_sh = apply_transfer_patches(
            &enc,
            &[TransferItemRef {
                uid: bag_item.uid,
                inv_index: bag_item.inv_index,
            }],
            TransferDirection::ToStorehouse,
            &cat,
        )
        .expect("move to storehouse");
        assert_eq!(to_sh.changes.len(), 1);
        assert_eq!(to_sh.changes[0].to_location, ItemLocation::Storehouse);

        let snap1 = parse_user_save(&to_sh.encrypted_bytes, "syn1", &cat).unwrap();
        assert!(snap1.checksum_valid);
        assert_eq!(snap1.stats.backpack_equipment, snap0.stats.backpack_equipment - 1);
        assert_eq!(snap1.stats.storehouse_equipment, snap0.stats.storehouse_equipment + 1);
        let moved = snap1
            .items
            .iter()
            .find(|i| i.uid == bag_item.uid && i.inv_index == bag_item.inv_index)
            .expect("item still present after move");
        assert_eq!(moved.location, ItemLocation::Storehouse);
        assert_eq!(moved.effects.len(), bag_item.effects.len());

        // 2. Move back Storehouse -> Backpack
        let to_bag = apply_transfer_patches(
            &to_sh.encrypted_bytes,
            &[TransferItemRef {
                uid: bag_item.uid,
                inv_index: bag_item.inv_index,
            }],
            TransferDirection::ToBackpack,
            &cat,
        )
        .expect("move back to backpack");
        let snap2 = parse_user_save(&to_bag.encrypted_bytes, "syn2", &cat).unwrap();
        assert!(snap2.checksum_valid);
        assert_eq!(snap2.stats.backpack_equipment, snap0.stats.backpack_equipment);
        assert_eq!(snap2.stats.storehouse_equipment, snap0.stats.storehouse_equipment);

        // 3. Equipped item must be rejected
        let eq_item = snap0.items.iter().find(|i| i.equipped_samurai_slot.is_some()).unwrap();
        let err = apply_transfer_patches(
            &enc,
            &[TransferItemRef {
                uid: eq_item.uid,
                inv_index: eq_item.inv_index,
            }],
            TransferDirection::ToStorehouse,
            &cat,
        )
        .unwrap_err();
        assert!(matches!(err, PatchError::TransferNotAllowed { .. }));
    }

    #[test]
    fn staged_patch_combines_lock_and_transfer_on_same_item_atomically() {
        let cat = synthetic_catalog();
        let enc = build_synthetic_encrypted_save();
        let snap0 = parse_user_save(&enc, "syn", &cat).unwrap();
        let bag_item = snap0
            .items
            .iter()
            .find(|i| i.inv_index == 0x1002 && i.location == ItemLocation::Backpack)
            .unwrap();
        let sh_item = snap0
            .items
            .iter()
            .find(|i| i.location == ItemLocation::Storehouse)
            .unwrap();

        let out = apply_staged_patches(
            &enc,
            &[LockPatchOp {
                uid: bag_item.uid,
                inv_index: bag_item.inv_index,
                set_locked: true,
            }],
            &[
                StagedTransferOp {
                    uid: bag_item.uid,
                    inv_index: bag_item.inv_index,
                    direction: TransferDirection::ToStorehouse,
                },
                StagedTransferOp {
                    uid: sh_item.uid,
                    inv_index: sh_item.inv_index,
                    direction: TransferDirection::ToBackpack,
                },
            ],
            &[0],
            &[],
            &cat,
        )
        .expect("combined staged patch");

        assert_eq!(out.lock_changes.len(), 1);
        assert_eq!(out.transfer_changes.len(), 2);
        assert_eq!(out.deleted_native_sets.len(), 1);

        let snap1 = parse_user_save(&out.encrypted_bytes, "syn1", &cat).unwrap();
        assert!(snap1.checksum_valid);
        assert_eq!(snap1.native_sets.len(), 0, "native set #0 must be deleted");
        let moved_bag = snap1
            .items
            .iter()
            .find(|i| i.uid == bag_item.uid)
            .expect("bag_item moved to storehouse");
        assert_eq!(moved_bag.location, ItemLocation::Storehouse);
        assert!(moved_bag.locked, "lock change must persist through transfer");

        let moved_sh = snap1
            .items
            .iter()
            .find(|i| i.uid == sh_item.uid)
            .expect("sh_item moved to backpack");
        assert_eq!(moved_sh.location, ItemLocation::Backpack);
    }
}
