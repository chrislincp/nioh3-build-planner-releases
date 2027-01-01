use std::{
    fs,
    io::{self, Write},
    path::Path,
};

use reqwest::header::HeaderValue;
use tempfile::NamedTempFile;

const UNAVAILABLE: &str = "无法读取或保存本机反馈凭证，请检查应用数据目录权限后重启工坊。";

// Only the Rust HTTP client receives this value. Never include it in diagnostics or IPC.
pub struct Identity(Option<HeaderValue>);

impl Identity {
    pub fn initialize(directory: Option<&Path>, development: bool) -> Self {
        let value = directory.and_then(|root| {
            let file = if development {
                "feedback-dev.bin"
            } else {
                "feedback.bin"
            };
            load_or_create(root, file).ok()
        });
        // Feedback failures must not block the offline planner.
        Self(value)
    }

    pub fn authorization(&self) -> Result<HeaderValue, String> {
        self.0.clone().ok_or_else(|| UNAVAILABLE.into())
    }
}

fn load_or_create(root: &Path, name: &str) -> io::Result<HeaderValue> {
    let path = root.join(name);
    let read = || -> io::Result<Vec<u8>> {
        if fs::metadata(&path)?.len() > 4096 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        protect(fs::read(&path)?, false)
    };
    let data = match read() {
        Ok(data) => data,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::create_dir_all(root)?;
            let mut bytes = vec![0; 48];
            getrandom::fill(&mut bytes).map_err(|_| io::ErrorKind::Other)?;
            let mut pending = NamedTempFile::new_in(root)?;
            pending.write_all(&protect(bytes, true)?)?;
            pending.as_file().sync_all()?;
            // If two windows start together, both must use the winner's identity.
            match pending.persist_noclobber(&path) {
                Ok(_) => {}
                Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.error),
            }
            read()?
        }
        Err(error) => return Err(error),
    };
    if data.len() != 48 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let id = uuid::Builder::from_random_bytes(data[..16].try_into().unwrap()).into_uuid();
    let token = hex::encode(&data[16..]);
    let mut value = HeaderValue::from_str(&format!("Bearer {id}.{token}"))
        .map_err(|_| io::ErrorKind::InvalidData)?;
    value.set_sensitive(true);
    Ok(value)
}

#[cfg(windows)]
fn protect(mut bytes: Vec<u8>, encrypt: bool) -> io::Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let input = CRYPT_INTEGER_BLOB {
        cbData: bytes.len() as u32,
        pbData: bytes.as_mut_ptr(),
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    // DPAPI scopes the file to the current Windows user. The input lives through
    // the call and the system-owned output is copied before releasing it.
    unsafe {
        let flags = CRYPTPROTECT_UI_FORBIDDEN;
        let ok = if encrypt {
            CryptProtectData(&input, null(), null(), null(), null(), flags, &mut output)
        } else {
            CryptUnprotectData(
                &input,
                null_mut(),
                null(),
                null(),
                null(),
                flags,
                &mut output,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        if output.pbData.is_null() {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let result = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        LocalFree(output.pbData.cast());
        Ok(result)
    }
}

#[cfg(not(windows))]
fn protect(bytes: Vec<u8>, _: bool) -> io::Result<Vec<u8>> {
    // Local development uses the owner-only permissions of NamedTempFile.
    Ok(bytes)
}

#[test]
fn identity_survives_restart_and_never_overwrites_unreadable_data() {
    let dir = tempfile::tempdir().unwrap();
    let load = || Identity::initialize(Some(dir.path()), false).authorization();
    let original = load().unwrap();
    assert!(original.is_sensitive());
    assert_eq!(original, load().unwrap());
    assert_ne!(
        original,
        Identity::initialize(Some(dir.path()), true)
            .authorization()
            .unwrap()
    );
    let file = dir.path().join("feedback.bin");
    std::fs::write(&file, b"corrupt").unwrap();
    assert!(load().is_err());
    assert_eq!(std::fs::read(&file).unwrap(), b"corrupt");
    std::fs::remove_file(file).unwrap();
    assert_ne!(original, load().unwrap());
    assert!(Identity::initialize(None, false).authorization().is_err());
}

#[test]
fn concurrent_startup_reuses_one_identity() {
    let dir = tempfile::tempdir().unwrap();
    std::thread::scope(|s| {
        let workers: Vec<_> = (0..8)
            .map(|_| {
                s.spawn(|| {
                    Identity::initialize(Some(dir.path()), false)
                        .authorization()
                        .unwrap()
                })
            })
            .collect();
        let expected = Identity::initialize(Some(dir.path()), false)
            .authorization()
            .unwrap();
        for worker in workers {
            assert_eq!(worker.join().unwrap(), expected);
        }
    });
}
