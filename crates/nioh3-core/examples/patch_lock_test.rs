//! S0-05 live-game minimal byte-patch verification helper.
//!
//! Usage:
//!   cargo run -p nioh3-core --example patch_lock_test -- <save_path> <unpacked_catalog_dir> <uid_hex> <inv_hex> <lock|unlock> [--apply]

use nioh3_core::lfmb::GameCatalog;
use nioh3_core::patch::{apply_lock_patches, LockPatchOp};
use std::env;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

fn parse_u32_hex(s: &str) -> u32 {
    let trimmed = s.trim_start_matches("0x").trim_start_matches("0X");
    u32::from_str_radix(trimmed, 16).expect("valid hex u32")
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

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 6 {
        eprintln!(
            "Usage: {} <save_path> <unpacked_catalog_dir> <uid_hex> <inv_hex> <lock|unlock> [--apply]",
            args[0]
        );
        std::process::exit(2);
    }
    let save_path = PathBuf::from(&args[1]);
    let catalog_dir = PathBuf::from(&args[2]);
    let uid = parse_u32_hex(&args[3]);
    let inv_index = parse_u32_hex(&args[4]);
    let set_locked = match args[5].as_str() {
        "lock" => true,
        "unlock" => false,
        other => panic!("expected lock|unlock, got {other}"),
    };
    let do_apply = args.iter().any(|a| a == "--apply");

    let catalog = GameCatalog::load_from_unpacked_dir(&catalog_dir).expect("load catalog");
    let raw = fs::read(&save_path).expect("read save");

    let out = apply_lock_patches(
        &raw,
        &[LockPatchOp {
            uid,
            inv_index,
            set_locked,
        }],
        &catalog,
    )
    .expect("apply_lock_patches failed");

    println!("Verification PASSED (independent decrypt + zero-extraneous-diff asserted).");
    println!("  old_checksum : {:#010x}", out.old_checksum);
    println!("  new_checksum : {:#010x}", out.new_checksum);
    println!("  changed_bytes: {}", out.total_changed_plaintext_bytes);
    for ch in &out.changes {
        println!(
            "  change       : {} ({:?}[{}]) uid={:#010x} inv={:#06x} off={:#x} flags1: {:#04x} -> {:#04x}",
            ch.name,
            ch.location,
            ch.slot_index,
            ch.uid,
            ch.inv_index,
            ch.flags_file_offset,
            ch.flags_before,
            ch.flags_after
        );
    }

    if !do_apply {
        println!("Dry-run complete (no file modified; pass --apply to write).");
        return;
    }

    let parent = save_path.parent().expect("save parent dir");
    let tmp_path = parent.join("SAVEDATA.BIN.nioh3planner.tmp");
    {
        let mut f = fs::File::create(&tmp_path).expect("create staged temp file");
        f.write_all(&out.encrypted_bytes).expect("write staged temp");
        f.sync_all().expect("sync staged temp");
    }

    match atomic_replace(&tmp_path, &save_path) {
        Ok(()) => {
            println!("LIVE ATOMIC REPLACE SUCCEEDED (no exclusive file lock held by Nioh3.exe at Title Screen).");
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            eprintln!("LIVE WRITE BLOCKED BY OS/GAME LOCK: {e}");
            std::process::exit(10);
        }
    }
}
