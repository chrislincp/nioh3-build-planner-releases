//! Nioh 3 PC user-save stream cipher (clean Rust implementation).
//!
//! Format details (documented in MIT-licensed `pawREP/Nioh-Savedata-Decryption-Tool`):
//! - USR save size: `0x9001B0` bytes = `0x158` header + `0x900058` body.
//! - Symmetric counter-XOR stream using Nioh's custom AES-128 variant (custom S-box,
//!   word-reversed initial round key, column-major ShiftRows permutation).
//! - Two independent XOR passes over header (`[0, 0x158)`) and block-aligned body
//!   (`[0x158, 0x9001A8)`); the final 8 bytes are preserved untouched.

use thiserror::Error;

pub const BLOCK_SIZE: usize = 16;
pub const HEADER_SIZE: usize = 0x158;
pub const USR_BODY_SIZE: usize = 0x900058;
pub const USR_BODY_CRYPTO_SIZE: usize = (USR_BODY_SIZE / BLOCK_SIZE) * BLOCK_SIZE; // 0x900050
pub const USER_SAVE_SIZE: usize = HEADER_SIZE + USR_BODY_SIZE; // 0x9001B0

#[derive(Debug, Error)]
pub enum CryptoError {
    #[error("unexpected user save size: expected {expected:#x} bytes, got {actual:#x}")]
    InvalidSize { expected: usize, actual: usize },
    #[error("decrypted buffer does not start with RNNUSR magic")]
    InvalidMagic,
    #[error("input buffer is not decrypted (expected RNNUSR magic)")]
    NotPlaintext,
}

const SBOX: [u8; 256] = [
    0x1C, 0x2F, 0x03, 0x53, 0xA3, 0x01, 0x49, 0xDA, 0xA6, 0xCD, 0xE0, 0x8A, 0x19, 0xA7, 0x04, 0xD4,
    0x06, 0x1A, 0xDA, 0x49, 0x08, 0xE2, 0xF6, 0xB2, 0x9E, 0xE1, 0x22, 0x49, 0xCE, 0x7B, 0x7E, 0x5E,
    0xA0, 0x09, 0x2A, 0x63, 0xAF, 0x49, 0xCE, 0x70, 0x7B, 0x3C, 0x23, 0x80, 0xFA, 0x17, 0x47, 0xF2,
    0x62, 0x62, 0x6C, 0x59, 0x10, 0xCC, 0x29, 0x9C, 0xB5, 0x46, 0x58, 0xC7, 0x44, 0x13, 0xE7, 0x38,
    0xD5, 0xAF, 0x27, 0x83, 0xD4, 0xD5, 0xA0, 0x9E, 0xE3, 0x76, 0x3B, 0x85, 0x04, 0xD9, 0xD6, 0x98,
    0x60, 0x66, 0xD4, 0x78, 0x53, 0xEA, 0xCA, 0x0E, 0x8D, 0x56, 0x53, 0x44, 0xE2, 0xEF, 0xBD, 0xA9,
    0x9B, 0x10, 0x0A, 0xA1, 0x13, 0x93, 0xF0, 0x43, 0x0B, 0x7C, 0x39, 0x8A, 0x47, 0xDF, 0xD3, 0xC5,
    0x0E, 0x34, 0x31, 0xA6, 0xAE, 0x5A, 0xB8, 0xE7, 0xE6, 0x31, 0x43, 0xC0, 0xAA, 0x0F, 0xE0, 0x82,
    0x12, 0x4C, 0xD1, 0xDF, 0x8B, 0xA5, 0xAC, 0x70, 0xC5, 0x3D, 0x1B, 0x8E, 0x93, 0x17, 0x4D, 0x79,
    0x4E, 0xCE, 0x63, 0xC4, 0x33, 0x0E, 0x14, 0x57, 0xF0, 0xD8, 0x19, 0x5B, 0x9B, 0x61, 0x71, 0xF2,
    0x2B, 0x33, 0x7E, 0xFD, 0x2C, 0x0B, 0xB6, 0x23, 0x20, 0xB9, 0xD4, 0x91, 0x19, 0x94, 0x04, 0xA4,
    0x30, 0x13, 0x8A, 0xF1, 0xD0, 0x05, 0xEC, 0x5E, 0xAC, 0x4A, 0xD4, 0xD6, 0xA5, 0x17, 0x7F, 0xF9,
    0xE5, 0xF6, 0x00, 0x29, 0xD7, 0x93, 0x2D, 0x5E, 0x2C, 0xF1, 0x81, 0xA3, 0xB7, 0x63, 0x39, 0x57,
    0xC2, 0x33, 0x87, 0x2D, 0xA8, 0x3F, 0x02, 0xCC, 0x08, 0x67, 0x74, 0x60, 0xD8, 0xF0, 0xDA, 0x67,
    0x40, 0x64, 0x87, 0x55, 0xBB, 0x7F, 0xF2, 0x10, 0xC9, 0x03, 0x14, 0xB5, 0x80, 0x66, 0xCB, 0x91,
    0xF6, 0x1F, 0x79, 0x58, 0x88, 0xBC, 0x95, 0xC2, 0x06, 0x5F, 0xE9, 0x09, 0x32, 0xED, 0x9B, 0x85,
];

const RCON: [u8; 11] = [0x8D, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1B, 0x36];

const ROOT_CRYPTO_BLOB: [u8; 148] = [
    0x54, 0x19, 0x31, 0x3E, 0xF4, 0x6B, 0xE4, 0x24, 0xCD, 0xA7, 0x96, 0x6F, 0xAB, 0xF0, 0x69, 0xCA,
    0x00, 0x00, 0x80, 0xBF, 0xEC, 0x3B, 0x9D, 0xA1, 0x46, 0x0C, 0xDD, 0x33, 0xF3, 0xD2, 0x58, 0xE0,
    0xC0, 0x9F, 0xC7, 0xD4, 0xF6, 0xEF, 0xDC, 0x70, 0x92, 0x6F, 0x52, 0xD8, 0xF1, 0xBD, 0x54, 0x36,
    0xA2, 0xCB, 0xAC, 0xA3, 0x99, 0xFC, 0xC8, 0xD2, 0xA9, 0x61, 0x72, 0x6B, 0xD7, 0x8D, 0x15, 0xB8,
    0x80, 0xAC, 0xA0, 0xB5, 0x9A, 0xA0, 0xEE, 0x1E, 0x8B, 0xF5, 0xD9, 0xDA, 0x2C, 0x92, 0xAE, 0xB4,
    0x9D, 0x92, 0xE0, 0x79, 0xAA, 0x76, 0x55, 0x31, 0xBC, 0xE3, 0x02, 0x00, 0x7A, 0xB9, 0x53, 0x7F,
    0xE2, 0x60, 0xF5, 0x26, 0x2B, 0x1E, 0x7D, 0xA7, 0x5D, 0xD1, 0xBD, 0x84, 0x23, 0x3B, 0xE4, 0x32,
    0x33, 0x03, 0xA4, 0x81, 0x84, 0x98, 0x97, 0xAB, 0x63, 0x7A, 0x82, 0x25, 0x39, 0x9F, 0xC0, 0x73,
    0x49, 0x63, 0x94, 0xFD, 0xD8, 0xDE, 0xA8, 0xC8, 0xB0, 0x36, 0x52, 0xCD, 0x07, 0xD6, 0xA2, 0x0A,
    0xF2, 0x00, 0x8C, 0x62,
];

struct NiohAes {
    round_keys: [[u8; 16]; 11],
}

impl NiohAes {
    fn new(key: &[u8; 16]) -> Self {
        let mut rk = [0u8; 176];
        for i in 0..4 {
            rk[i * 4] = key[i * 4 + 3];
            rk[i * 4 + 1] = key[i * 4 + 2];
            rk[i * 4 + 2] = key[i * 4 + 1];
            rk[i * 4 + 3] = key[i * 4];
        }
        for i in 4..44 {
            let mut temp = [
                rk[(i - 1) * 4],
                rk[(i - 1) * 4 + 1],
                rk[(i - 1) * 4 + 2],
                rk[(i - 1) * 4 + 3],
            ];
            if i % 4 == 0 {
                temp = [
                    SBOX[temp[1] as usize] ^ RCON[i / 4],
                    SBOX[temp[2] as usize],
                    SBOX[temp[3] as usize],
                    SBOX[temp[0] as usize],
                ];
            }
            for j in 0..4 {
                rk[i * 4 + j] = rk[(i - 4) * 4 + j] ^ temp[j];
            }
        }
        let mut round_keys = [[0u8; 16]; 11];
        for r in 0..11 {
            round_keys[r].copy_from_slice(&rk[r * 16..(r + 1) * 16]);
        }
        Self { round_keys }
    }

    #[inline(always)]
    fn xtime(x: u8) -> u8 {
        (x << 1) ^ if (x & 0x80) != 0 { 0x1B } else { 0 }
    }

    #[inline(always)]
    fn encrypt_block(&self, block: &[u8; 16]) -> [u8; 16] {
        let mut s = [0u8; 16];
        for i in 0..16 {
            s[i] = block[i] ^ self.round_keys[0][i];
        }
        for round in 1..10 {
            // SubBytes + ShiftRows
            let t = [
                SBOX[s[0] as usize],
                SBOX[s[5] as usize],
                SBOX[s[10] as usize],
                SBOX[s[15] as usize],
                SBOX[s[4] as usize],
                SBOX[s[9] as usize],
                SBOX[s[14] as usize],
                SBOX[s[3] as usize],
                SBOX[s[8] as usize],
                SBOX[s[13] as usize],
                SBOX[s[2] as usize],
                SBOX[s[7] as usize],
                SBOX[s[12] as usize],
                SBOX[s[1] as usize],
                SBOX[s[6] as usize],
                SBOX[s[11] as usize],
            ];
            // MixColumns + AddRoundKey
            let rk = &self.round_keys[round];
            for c in 0..4 {
                let b = c * 4;
                let (t0, t1, t2, t3) = (t[b], t[b + 1], t[b + 2], t[b + 3]);
                let tmp = t0 ^ t1 ^ t2 ^ t3;
                s[b] = (t0 ^ Self::xtime(t0 ^ t1) ^ tmp) ^ rk[b];
                s[b + 1] = (t1 ^ Self::xtime(t1 ^ t2) ^ tmp) ^ rk[b + 1];
                s[b + 2] = (t2 ^ Self::xtime(t2 ^ t3) ^ tmp) ^ rk[b + 2];
                s[b + 3] = (t3 ^ Self::xtime(t3 ^ t0) ^ tmp) ^ rk[b + 3];
            }
        }
        // Final round (SubBytes + ShiftRows + AddRoundKey)
        let rk = &self.round_keys[10];
        [
            SBOX[s[0] as usize] ^ rk[0],
            SBOX[s[5] as usize] ^ rk[1],
            SBOX[s[10] as usize] ^ rk[2],
            SBOX[s[15] as usize] ^ rk[3],
            SBOX[s[4] as usize] ^ rk[4],
            SBOX[s[9] as usize] ^ rk[5],
            SBOX[s[14] as usize] ^ rk[6],
            SBOX[s[3] as usize] ^ rk[7],
            SBOX[s[8] as usize] ^ rk[8],
            SBOX[s[13] as usize] ^ rk[9],
            SBOX[s[2] as usize] ^ rk[10],
            SBOX[s[7] as usize] ^ rk[11],
            SBOX[s[12] as usize] ^ rk[12],
            SBOX[s[1] as usize] ^ rk[13],
            SBOX[s[6] as usize] ^ rk[14],
            SBOX[s[11] as usize] ^ rk[15],
        ]
    }
}

fn flip_u32_words(buf: &mut [u8; 16]) {
    for chunk in buf.chunks_exact_mut(4) {
        chunk.reverse();
    }
}

#[inline(always)]
fn increment_be_counter(counter: &mut [u8; 16]) {
    for b in counter.iter_mut().rev() {
        let (v, carry) = b.overflowing_add(1);
        *b = v;
        if !carry {
            break;
        }
    }
}

fn deconstruct_root_pair(header: bool) -> ([u8; 16], [u8; 16]) {
    let b = &ROOT_CRYPTO_BLOB;
    let mut buf = [0u8; 32];
    if header {
        for i in 0..4 {
            let (c1, c2, c3, c4) = (b[8 + i], b[i], b[12 + i], b[4 + i]);
            buf[i] = c1 ^ b[20 + i];
            buf[4 + i] = c2 ^ b[24 + i];
            buf[8 + i] = c3 ^ b[28 + i];
            buf[12 + i] = c4 ^ b[32 + i];
            buf[16 + i] = c1 ^ b[36 + i];
            buf[20 + i] = c2 ^ b[40 + i];
            buf[24 + i] = c3 ^ b[44 + i];
            buf[28 + i] = c4 ^ b[48 + i];
        }
        let mut root_key: [u8; 16] = buf[0..16].try_into().unwrap();
        let root_iv: [u8; 16] = buf[16..32].try_into().unwrap();
        flip_u32_words(&mut root_key);
        (root_key, root_iv)
    } else {
        for i in 0..4 {
            let (c1, c2, c3, c4, c5, c6, c7) = (
                b[i],
                b[8 + i],
                b[12 + i],
                b[56 + i],
                b[52 + i],
                b[60 + i],
                b[4 + i],
            );
            buf[i] = c2 ^ b[68 + i];
            buf[4 + i] = c1 ^ b[72 + i];
            buf[8 + i] = c3 ^ b[76 + i];
            buf[12 + i] = c7 ^ b[80 + i];
            buf[16 + i] = c2 ^ c5;
            buf[20 + i] = c1 ^ c4;
            buf[24 + i] = c3 ^ c6;
            buf[28 + i] = c7 ^ b[64 + i];
        }
        let root_iv: [u8; 16] = buf[0..16].try_into().unwrap();
        let mut root_key: [u8; 16] = buf[16..32].try_into().unwrap();
        flip_u32_words(&mut root_key);
        (root_key, root_iv)
    }
}

fn derive_key_pairs(header: bool, clear_header: Option<&[u8]>) -> ([u8; 16], [u8; 16], [u8; 16], [u8; 16]) {
    let (s_key_1, s_iv_1, s_key_2, s_iv_2): ([u8; 16], [u8; 16], [u8; 16], [u8; 16]) = if header {
        (
            ROOT_CRYPTO_BLOB[84..100].try_into().unwrap(),
            ROOT_CRYPTO_BLOB[116..132].try_into().unwrap(),
            ROOT_CRYPTO_BLOB[100..116].try_into().unwrap(),
            ROOT_CRYPTO_BLOB[132..148].try_into().unwrap(),
        )
    } else {
        let ch = clear_header.expect("clear header required for body key setup");
        (
            ch[0x49..0x59].try_into().unwrap(),
            ch[0x59..0x69].try_into().unwrap(),
            ch[0x69..0x79].try_into().unwrap(),
            ch[0x79..0x89].try_into().unwrap(),
        )
    };

    let (root_key, root_iv) = deconstruct_root_pair(header);
    let root_aes = NiohAes::new(&root_key);
    let root_out = root_aes.encrypt_block(&root_iv);

    let mut key1 = s_key_1;
    let mut iv1 = s_iv_1;
    for i in 0..16 {
        key1[i] ^= root_out[i];
        iv1[i] ^= root_out[i];
    }
    flip_u32_words(&mut key1);

    let sub_aes = NiohAes::new(&key1);
    let sub_out = sub_aes.encrypt_block(&iv1);

    let mut key2 = s_key_2;
    let mut iv2 = s_iv_2;
    for i in 0..16 {
        key2[i] ^= sub_out[i];
        iv2[i] ^= sub_out[i];
    }
    flip_u32_words(&mut key2);

    (key1, iv1, key2, iv2)
}

fn xor_stream(target: &mut [u8], key: &[u8; 16], iv_start: &[u8; 16]) {
    let aes = NiohAes::new(key);
    let mut counter = *iv_start;
    for chunk in target.chunks_mut(BLOCK_SIZE) {
        let ks = aes.encrypt_block(&counter);
        for (dst, src) in chunk.iter_mut().zip(ks.iter()) {
            *dst ^= *src;
        }
        increment_be_counter(&mut counter);
    }
}

/// Returns true if the buffer does not start with a plaintext save header (`RNNUSR` or `NIOH`).
pub fn is_encrypted(data: &[u8]) -> bool {
    !(data.starts_with(b"RNNUSR") || data.starts_with(b"NIOH"))
}

/// Decrypt a `0x9001B0`-byte encrypted (or already-plaintext) Nioh 3 USR save.
pub fn decrypt_user_save(data: &[u8]) -> Result<Vec<u8>, CryptoError> {
    if data.len() != USER_SAVE_SIZE {
        return Err(CryptoError::InvalidSize {
            expected: USER_SAVE_SIZE,
            actual: data.len(),
        });
    }
    if !is_encrypted(data) {
        return Ok(data.to_vec());
    }
    let mut out = data.to_vec();
    let (hk1, hiv1, hk2, hiv2) = derive_key_pairs(true, None);
    xor_stream(&mut out[..HEADER_SIZE], &hk2, &hiv2);
    xor_stream(&mut out[..HEADER_SIZE], &hk1, &hiv1);

    let clear_header = out[..HEADER_SIZE].to_vec();
    let (bk1, biv1, bk2, biv2) = derive_key_pairs(false, Some(&clear_header));
    xor_stream(
        &mut out[HEADER_SIZE..HEADER_SIZE + USR_BODY_CRYPTO_SIZE],
        &bk2,
        &biv2,
    );
    xor_stream(
        &mut out[HEADER_SIZE..HEADER_SIZE + USR_BODY_CRYPTO_SIZE],
        &bk1,
        &biv1,
    );

    if !out.starts_with(b"RNNUSR") {
        return Err(CryptoError::InvalidMagic);
    }
    Ok(out)
}

/// Encrypt a `0x9001B0`-byte plaintext `RNNUSR` user save.
pub fn encrypt_user_save(plain: &[u8]) -> Result<Vec<u8>, CryptoError> {
    if plain.len() != USER_SAVE_SIZE {
        return Err(CryptoError::InvalidSize {
            expected: USER_SAVE_SIZE,
            actual: plain.len(),
        });
    }
    if !plain.starts_with(b"RNNUSR") {
        return Err(CryptoError::NotPlaintext);
    }
    let mut out = plain.to_vec();
    let (bk1, biv1, bk2, biv2) = derive_key_pairs(false, Some(&plain[..HEADER_SIZE]));
    xor_stream(
        &mut out[HEADER_SIZE..HEADER_SIZE + USR_BODY_CRYPTO_SIZE],
        &bk2,
        &biv2,
    );
    xor_stream(
        &mut out[HEADER_SIZE..HEADER_SIZE + USR_BODY_CRYPTO_SIZE],
        &bk1,
        &biv1,
    );

    let (hk1, hiv1, hk2, hiv2) = derive_key_pairs(true, None);
    xor_stream(&mut out[..HEADER_SIZE], &hk2, &hiv2);
    xor_stream(&mut out[..HEADER_SIZE], &hk1, &hiv1);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_synthetic_save() {
        let mut plain = vec![0u8; USER_SAVE_SIZE];
        plain[..6].copy_from_slice(b"RNNUSR");
        for (i, b) in plain[0x49..0x89].iter_mut().enumerate() {
            *b = (i as u8).wrapping_mul(17).wrapping_add(3);
        }
        plain[0x270306..0x270316].copy_from_slice(b"SYNTHETIC_ITEM01");
        plain[USER_SAVE_SIZE - 8..].copy_from_slice(&[1, 2, 3, 4, 5, 6, 7, 8]);

        let enc = encrypt_user_save(&plain).expect("encrypt");
        assert!(is_encrypted(&enc));
        assert_eq!(&enc[USER_SAVE_SIZE - 8..], &[1, 2, 3, 4, 5, 6, 7, 8]);

        let dec = decrypt_user_save(&enc).expect("decrypt");
        assert_eq!(dec, plain);
    }
}
