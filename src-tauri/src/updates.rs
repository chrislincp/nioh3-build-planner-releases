use nioh3_core::backup::sha256_hex;
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Serialize)]
pub struct Offer {
    version: String,
    notes: String,
    token: String,
}

#[derive(Serialize)]
#[serde(tag = "phase", rename_all = "lowercase")]
pub enum Progress {
    Downloading { downloaded: u64, total: Option<u64> },
    Installing,
}

// Never accept an endpoint, executable path or public key from the webview.
pub(crate) fn download_root(repo: &str) -> Result<String, String> {
    let parts: Vec<_> = repo.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|part| {
            matches!(*part, "" | "." | "..")
                || !part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        })
    {
        return Err("更新仓库配置无效。".into());
    }
    Ok(format!("https://github.com/{repo}/releases/download"))
}

fn valid_asset(root: &str, version: &str, url: &str) -> bool {
    version.split('.').count() == 3
        && version
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit()))
        && url
            == format!(
                "{root}/desktop-v{version}/nioh3-build-planner-{version}-windows-x64-setup.exe"
            )
}

async fn available(app: &AppHandle) -> Result<Option<Update>, String> {
    let key = option_env!("NIOH3_UPDATER_PUBLIC_KEY").unwrap_or("").trim();
    if cfg!(debug_assertions) || key.is_empty() {
        return Err("此构建未启用在线更新，请使用带更新签名的正式安装包。".into());
    }
    let root = download_root(option_env!("NIOH3_RELEASE_REPOSITORY").unwrap_or(""))?;
    let feed = format!("{root}/desktop-stable/latest.json")
        .parse()
        .map_err(|_| "更新清单地址无效。")?;
    let update = app
        .updater_builder()
        .pubkey(key)
        .endpoints(vec![feed])
        .map_err(|_| "更新地址必须使用 HTTPS。")?
        .timeout(Duration::from_secs(20))
        .restart_after_install(true)
        .build()
        .map_err(|_| "无法初始化更新服务。")?
        .check()
        .await
        .map_err(|_| "无法读取 GitHub 更新清单，请稍后重试。")?;
    if let Some(next) = &update {
        if !valid_asset(&root, &next.version, next.download_url.as_str())
            || next.signature.trim().is_empty()
            || next.body.as_deref().unwrap_or_default().chars().count() > 2400
        {
            return Err("更新清单中的安装包地址、签名或说明无效。".into());
        }
    }
    Ok(update)
}

// Bind the installation confirmation to the exact offer, including release notes.
fn offer_token(update: &Update) -> String {
    sha256_hex(update.raw_json.to_string().as_bytes())
}

#[tauri::command]
pub async fn check_desktop_update(app: AppHandle) -> Result<Option<Offer>, String> {
    Ok(available(&app).await?.map(|update| Offer {
        token: offer_token(&update),
        version: update.version,
        notes: update.body.unwrap_or_default(),
    }))
}

#[tauri::command]
pub async fn install_desktop_update(
    app: AppHandle,
    token: String,
    on_progress: Channel<Progress>,
) -> Result<(), String> {
    let state = app.state::<crate::AppState>();
    let _install = state
        .update_task
        .try_lock()
        .map_err(|_| "正在更新，请勿重复操作。")?;
    let mut update = available(&app)
        .await?
        .filter(|update| offer_token(update) == token)
        .ok_or("版本或更新内容已变化，请重新检查。")?;
    update.timeout = Some(Duration::from_secs(300));
    let mut downloaded = 0u64;
    let mut last = Instant::now();
    on_progress
        .send(Progress::Downloading {
            downloaded,
            total: None,
        })
        .map_err(|_| "更新窗口已关闭。")?;
    // The updater verifies the installer signature and its signed version before returning.
    let bytes = update
        .download(
            |size, total| {
                downloaded += size as u64;
                if last.elapsed() >= Duration::from_millis(100) || total == Some(downloaded) {
                    let _ = on_progress.send(Progress::Downloading { downloaded, total });
                    last = Instant::now();
                }
            },
            || {},
        )
        .await
        .map_err(|_| "下载或签名校验失败，已停止安装。请重新检查更新。")?;

    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<crate::AppState>();
        // NSIS exits this process on successful launch. Hold the same lock as write/rollback.
        let _save = state.begin_save_task()?;
        on_progress
            .send(Progress::Installing)
            .map_err(|_| "更新窗口已关闭。")?;
        std::thread::sleep(Duration::from_millis(800));
        update
            .install(bytes)
            .map_err(|_| "无法启动安装程序，请稍后重试。".to_string())
    })
    .await
    .map_err(|_| "安装任务中断。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_accept_versioned_nsis_assets_from_our_repository() {
        let root = download_root("studio/app-releases").unwrap();
        for repo in ["", "../foo", "a/b/c", "a/b?x", "a/@b", "/foo", "a/.."] {
            assert!(download_root(repo).is_err());
        }
        let url = format!("{root}/desktop-v1.2.3/nioh3-build-planner-1.2.3-windows-x64-setup.exe");
        assert!(valid_asset(&root, "1.2.3", &url));
        assert!(!valid_asset(&root, "1.2.4", &url));
        assert!(!valid_asset(
            &root,
            "1.2.3",
            &url.replace("https:", "http:")
        ));
        assert!(!valid_asset(
            &root,
            "1.2.3",
            &url.replace("studio", "other")
        ));
        assert!(!valid_asset(&root, "1.2.3", &format!("{url}?file=other")));
    }
}
