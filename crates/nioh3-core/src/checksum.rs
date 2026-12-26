//! Nioh 3 user-save 32-bit folded block checksum (`[0x190, 0x900190)`).

use thiserror::Error;

pub const BODY_START: usize = 0x190;
pub const BODY_END: usize = 0x900190;
pub const BODY_SIZE: usize = BODY_END - BODY_START; // 0x900000
pub const SEED_OFFSET: usize = 0x900190;
pub const VALUE_OFFSET: usize = 0x900194;
const BLOCK_SIZE: usize = 0x400;

#[derive(Debug, Error)]
pub enum ChecksumError {
    #[error("buffer too small for user-save checksum (len={0:#x})")]
    BufferTooSmall(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChecksumReport {
    pub seed: u32,
    pub stored: u32,
    pub computed: u32,
    pub valid: bool,
}

/// Compute the 32-bit folded checksum over `[0x190, 0x900190)` using `seed`.
pub fn compute_body_checksum(body: &[u8], seed: u32) -> u32 {
    debug_assert_eq!(body.len(), BODY_SIZE);
    let seed64 = seed as u64;
    let mut total: u64 = 0;

    for block in body.chunks_exact(BLOCK_SIZE) {
        let mut block_sum: u64 = 0;
        for word in block.chunks_exact(8) {
            let v = i64::from_le_bytes(word.try_into().unwrap()) as u64;
            block_sum = block_sum.wrapping_add(v);
        }
        total = total.wrapping_add(block_sum) ^ seed64;
    }

    let folded = (total / 0xFFFF_FFFFu64).wrapping_add(total & 0xFFFF_FFFFu64);
    folded as u32
}

/// Verify the checksum stored at `0x900194` against the plaintext body.
pub fn verify_user_checksum(plain: &[u8]) -> Result<ChecksumReport, ChecksumError> {
    if plain.len() < VALUE_OFFSET + 4 {
        return Err(ChecksumError::BufferTooSmall(plain.len()));
    }
    let seed = u32::from_le_bytes(plain[SEED_OFFSET..SEED_OFFSET + 4].try_into().unwrap());
    let stored = u32::from_le_bytes(plain[VALUE_OFFSET..VALUE_OFFSET + 4].try_into().unwrap());
    let computed = compute_body_checksum(&plain[BODY_START..BODY_END], seed);
    Ok(ChecksumReport {
        seed,
        stored,
        computed,
        valid: stored == computed,
    })
}

/// Recompute and patch the checksum in place (for future S2 minimal-patch tests and synthetic fixtures).
pub fn patch_user_checksum(plain: &mut [u8]) -> Result<ChecksumReport, ChecksumError> {
    let report = verify_user_checksum(plain)?;
    plain[VALUE_OFFSET..VALUE_OFFSET + 4].copy_from_slice(&report.computed.to_le_bytes());
    Ok(ChecksumReport {
        seed: report.seed,
        stored: report.computed,
        computed: report.computed,
        valid: true,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::USER_SAVE_SIZE;

    #[test]
    fn checksum_patch_and_verify() {
        let mut buf = vec![0u8; USER_SAVE_SIZE];
        buf[SEED_OFFSET..SEED_OFFSET + 4].copy_from_slice(&0x0000_0975u32.to_le_bytes());
        buf[0x270306..0x27030A].copy_from_slice(&[0xBA, 0x8F, 0xBA, 0x8F]);
        let patched = patch_user_checksum(&mut buf).unwrap();
        assert!(patched.valid);
        let verified = verify_user_checksum(&buf).unwrap();
        assert!(verified.valid);
        assert_eq!(verified.stored, patched.computed);

        // Mutating 1 byte must invalidate the checksum.
        buf[0x27031E] ^= 0x04;
        assert!(!verify_user_checksum(&buf).unwrap().valid);
    }
}
