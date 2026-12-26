// Shared by the desktop client and the release verifier. Only signed, complete
// snapshots cross the network. A revision always identifies one immutable policy.
use base64::prelude::*;
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const MAX_BYTES: usize = 128 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Feature {
    Locks,
    Transfer,
    Native,
    Rollback,
    Equipment,
    SoulCore,
    Scroll,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Verified,
    Compatible,
    Blocked,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub status: Status,
    pub min_client: Version,
    #[serde(default)]
    pub disabled: BTreeMap<Feature, String>,
}

#[derive(Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    pub schema: u32,
    pub revision: u32,
    pub builds: BTreeMap<String, Rule>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Signed {
    payload: String,
    signature: String,
}

pub fn parse(payload: &str) -> Result<Manifest, String> {
    let policy: Manifest = serde_json::from_str(payload).map_err(|e| e.to_string())?;
    if payload.len() > MAX_BYTES
        || policy.schema != 1
        || policy.revision == 0
        || policy.builds.is_empty()
        || policy.builds.iter().any(|(id, rule)| {
            id.parse::<u64>().is_err()
                || id.starts_with('0')
                || !id.bytes().all(|c| c.is_ascii_digit())
                || rule
                    .disabled
                    .values()
                    .any(|s| s.trim().is_empty() || s.chars().count() > 120)
        })
    {
        return Err("兼容配置格式或版本无效".into());
    }
    Ok(policy)
}

pub fn verify(bytes: &[u8], key: &str) -> Result<(Manifest, String), String> {
    if bytes.len() > MAX_BYTES {
        return Err("兼容配置过大".into());
    }
    let signed: Signed = serde_json::from_slice(bytes).map_err(|_| "兼容配置文件格式错误")?;
    let decode = |v: &str| {
        let raw = BASE64_STANDARD
            .decode(v.trim())
            .map_err(|_| "签名编码错误")?;
        String::from_utf8(raw).map_err(|_| "签名文本错误")
    };
    let key = PublicKey::decode(&decode(key)?).map_err(|_| "兼容配置公钥无效")?;
    let sig = Signature::decode(&decode(&signed.signature)?).map_err(|_| "兼容配置签名无效")?;
    key.verify(signed.payload.as_bytes(), &sig, true)
        .map_err(|_| "兼容配置验签失败")?;
    Ok((parse(&signed.payload)?, signed.payload))
}

impl Manifest {
    pub fn is_newer_than(&self, current: &Self) -> Result<bool, String> {
        if self.revision == current.revision && self != current {
            return Err("相同修订号的兼容配置内容冲突".into());
        }
        Ok(self.revision > current.revision)
    }
}
