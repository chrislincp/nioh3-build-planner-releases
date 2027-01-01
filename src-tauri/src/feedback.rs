use super::{
    compatibility, diagnostics, find_game_archive_dir, quiescence_read_save, run_save_task,
    save_paths, AppState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use nioh3_core::EmbeddedBuild;
use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::Path,
    time::{Duration, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};
mod identity;
use identity::Identity;

pub fn initialize(app: &AppHandle) {
    let root = app.path().app_local_data_dir().ok();
    let dev = LOCAL_DEV || option_env!("NIOH3_RELEASE_REPOSITORY") == Some("nioh3-test/local-only");
    app.manage(Identity::initialize(root.as_deref(), dev));
}

const LOCAL_DEV: bool = cfg!(debug_assertions) && tauri::is_dev();

// Rehearsal packages use release optimizations too. Check their channel before any request.
fn feedback_endpoint(local_dev: bool, repository: Option<&str>) -> Result<&'static str, String> {
    match repository {
        Some("nioh3-test/local-only") => Err("演练包已停用意见反馈，请使用开发窗口联调。".into()),
        _ if local_dev => Ok("http://127.0.0.1:3100/feedback"),
        _ => Ok("https://api.lincp94.com/feedback"),
    }
}

const CHANGED: &str = "当前存档已变化或不可用，请重新加载并确认存档，或取消附带存档。";
const NETWORK: &str = "暂时无法连接反馈服务，请稍后再试。";
const MB: usize = 1024 * 1024;
const MAX_IMAGES: usize = 5;
const SAVE_BYTES: std::ops::RangeInclusive<u64> = MB as u64..=(30 * MB) as u64;

#[derive(Deserialize, Serialize, PartialEq, Debug, Clone)]
pub struct Selection {
    path: String,
    scope: String,
    fingerprint: String,
}

#[derive(Deserialize, Serialize, PartialEq, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct Save {
    selection: Selection,
    slot: String,
    size: u64,
    modified_ns: String,
}

// Only the active backend session supplies a filesystem path. The webview's copy is a guard.
fn selected(state: &AppState, selection: &Selection) -> Option<Save> {
    let path = state.current_save_path.lock().ok()?.clone()?;
    if path != Path::new(&selection.path)
        || state.current_scope.lock().ok()?.as_deref()? != selection.scope
        || state.last_known_sha256.lock().ok()?.as_deref()? != selection.fingerprint
        || state.snapshot.lock().ok()?.as_ref()?.fingerprint_sha256 != selection.fingerprint
        || !path
            .file_name()?
            .to_str()?
            .eq_ignore_ascii_case("SAVEDATA.BIN")
        || save_paths::is_backup_copy(&path)
        || save_paths::is_backup_copy(&path.canonicalize().ok()?)
    {
        return None;
    }
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || !SAVE_BYTES.contains(&meta.len()) {
        return None;
    }
    let slot = path
        .parent()?
        .file_name()?
        .to_str()
        .filter(|s| save_paths::is_slot(s))
        .unwrap_or("手动选择的存档")
        .to_owned();
    Some(Save {
        selection: selection.clone(),
        slot,
        size: meta.len(),
        modified_ns: meta
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos()
            .to_string(),
    })
}

fn read_confirmed(state: &AppState, save: &Save) -> Result<Vec<u8>, String> {
    let check = || selected(state, &save.selection).as_ref() == Some(save);
    if !check() {
        return Err(CHANGED.into());
    }
    let path = state
        .current_save_path
        .lock()
        .unwrap()
        .clone()
        .ok_or(CHANGED)?;
    let (raw, hash) = quiescence_read_save(&path, 150).map_err(|_| CHANGED)?;
    if hash != save.selection.fingerprint || !check() {
        return Err(CHANGED.into());
    }
    Ok(raw)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    save: Option<Save>,
    build: Option<String>,
    game_version: Option<&'static str>,
    logs: String,
}

#[tauri::command]
pub async fn feedback_preview(
    app: AppHandle,
    selection: Option<Selection>,
    build: Option<String>,
) -> Result<Preview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let save = state
            .begin_save_task()
            .ok()
            .and_then(|_guard| selected(&state, selection.as_ref()?));
        let build = build.or_else(|| {
            find_game_archive_dir().and_then(|dir| compatibility::installed_build(&dir))
        });
        let game_version =
            build
                .as_deref()
                .and_then(EmbeddedBuild::for_steam_id)
                .map(|b| match b {
                    EmbeddedBuild::V3020 => "v3.0.2.0",
                    EmbeddedBuild::V3110 => "v3.1.1.0",
                });
        Preview {
            save,
            build,
            game_version,
            logs: diagnostics::preview(),
        }
    })
    .await
    .map_err(|_| "无法读取反馈信息".into())
}

#[derive(Deserialize)]
struct Image {
    mime: String,
    data: String,
}

#[derive(Deserialize, Serialize)]
struct Metadata {
    r#type: String,
    description: String,
    contact: String,
    info: BTreeMap<String, String>,
    context: Option<String>,
}

#[derive(Deserialize)]
pub struct Submission {
    metadata: Metadata,
    images: Vec<Image>,
    save: Option<Save>,
    logs: Option<String>,
}

fn multipart(
    metadata: Metadata,
    images: Vec<Image>,
    logs: Option<String>,
    save: Option<Vec<u8>>,
) -> Result<Form, String> {
    let mut fields = serde_json::to_value(metadata).map_err(|_| "反馈信息无效")?;
    fields["project"] = "nioh3".into();
    fields["deviceHistory"] = true.into();
    let mut form = Form::new().text("metadata", fields.to_string());
    if images.len() > MAX_IMAGES {
        return Err(format!("最多添加 {MAX_IMAGES} 张截图"));
    }
    for image in images {
        let name = match image.mime.as_str() {
            "image/png" => "screenshot.png",
            "image/jpeg" => "screenshot.jpg",
            "image/webp" => "screenshot.webp",
            _ => return Err("截图格式无效".into()),
        };
        let data = STANDARD.decode(image.data).map_err(|_| "无法读取截图")?;
        if data.len() > 10 * MB {
            return Err("每张截图最多 10 MiB".into());
        }
        form = form.part(
            "image",
            Part::bytes(data)
                .file_name(name)
                .mime_str(&image.mime)
                .map_err(|_| "截图格式无效")?,
        );
    }
    if let Some(data) = logs {
        if data.len() > 10 * MB {
            return Err("日志超过大小限制".into());
        }
        let data = diagnostics::for_upload(&data, time::OffsetDateTime::now_utc().unix_timestamp());
        if data.is_empty() {
            return Err("预览中已无近 24 小时的日志，请取消勾选或重新打开反馈窗口。".into());
        }
        form = form.part(
            "log",
            Part::bytes(data.into_bytes())
                .file_name("diagnostics.txt")
                .mime_str("text/plain")
                .unwrap(),
        );
    }
    if let Some(data) = save {
        if !SAVE_BYTES.contains(&(data.len() as u64)) {
            return Err("存档大小应为 1 至 30 MiB".into());
        }
        form = form.part(
            "save",
            Part::bytes(data)
                .file_name("SAVEDATA.BIN")
                .mime_str("application/octet-stream")
                .unwrap(),
        );
    }
    Ok(form)
}

const HISTORY: &str = "x-feedback-history";
const REPLY_COUNTS: &str = "x-feedback-reply-counts";

async fn ready_client(endpoint: &str, capability: &str) -> Result<reqwest::Client, String> {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let builder = reqwest::Client::builder();
    let builder = if LOCAL_DEV {
        builder.no_proxy()
    } else {
        builder.https_only(true)
    };
    let client = builder
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|_| NETWORK)?;
    // Never send player data to an old deployment or follow a redirect with the body.
    let ready = client
        .get(format!("{endpoint}/ready"))
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if ready.status() != 204 {
        return Err("反馈服务暂未开放，请稍后重试。".into());
    }
    if ready
        .headers()
        .get(capability)
        .and_then(|v| v.to_str().ok())
        != Some("1")
    {
        return Err("反馈服务正在升级，请稍后重试。".into());
    }
    Ok(client)
}

const INVALID_IDENTITY: &str =
    "本机反馈凭证验证失败，无法访问反馈，请检查是否恢复了原来的应用数据。";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    message: String,
    created_at: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Ticket {
    id: String,
    r#type: String,
    description: String,
    created_at: String,
    status: String,
    replies: Vec<Reply>,
}

#[derive(Deserialize, Serialize)]
pub struct History {
    total: usize,
    items: Vec<Ticket>,
}

#[tauri::command]
pub async fn feedback_history(app: AppHandle, page: u32) -> Result<History, String> {
    let endpoint = feedback_endpoint(LOCAL_DEV, option_env!("NIOH3_RELEASE_REPOSITORY"))?;
    let auth = app.state::<Identity>().authorization()?;
    let client = ready_client(endpoint, HISTORY).await?;
    get_feedback(&client, &format!("{endpoint}?page={page}"), auth).await
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyCount {
    id: String,
    reply_count: u32,
}

#[tauri::command]
pub async fn feedback_reply_counts(app: AppHandle) -> Result<Vec<ReplyCount>, String> {
    let endpoint = feedback_endpoint(LOCAL_DEV, option_env!("NIOH3_RELEASE_REPOSITORY"))?;
    let auth = app.state::<Identity>().authorization()?;
    load_reply_counts(endpoint, auth).await
}

async fn load_reply_counts(
    endpoint: &str,
    auth: reqwest::header::HeaderValue,
) -> Result<Vec<ReplyCount>, String> {
    // Older servers ignore the view parameter and would return a full page of tickets.
    let client = ready_client(endpoint, REPLY_COUNTS).await?;
    get_feedback(&client, &format!("{endpoint}?view=reply-counts"), auth).await
}

async fn get_feedback<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
    auth: reqwest::header::HeaderValue,
) -> Result<T, String> {
    let response = client
        .get(url)
        .header(reqwest::header::AUTHORIZATION, auth)
        .timeout(Duration::from_secs(15))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    match response.status().as_u16() {
        200 => {}
        401 => return Err(INVALID_IDENTITY.into()),
        _ => return Err(NETWORK.into()),
    }
    let bytes = response.bytes().await.map_err(|_| NETWORK)?;
    serde_json::from_slice(&bytes).map_err(|_| NETWORK.into())
}

#[tauri::command]
pub async fn submit_feedback(app: AppHandle, request: Submission) -> Result<String, String> {
    let endpoint = feedback_endpoint(LOCAL_DEV, option_env!("NIOH3_RELEASE_REPOSITORY"))?;
    let auth = app.state::<Identity>().authorization()?;
    let client = ready_client(endpoint, HISTORY).await?;
    let raw = match request.save {
        Some(save) => Some(run_save_task(app, move |_, state| read_confirmed(state, &save)).await?),
        None => None,
    };
    let form = multipart(request.metadata, request.images, request.logs, raw)?;
    post_feedback(&client, endpoint, auth, form).await
}

async fn post_feedback(
    client: &reqwest::Client,
    endpoint: &str,
    auth: reqwest::header::HeaderValue,
    form: Form,
) -> Result<String, String> {
    let response = client
        .post(endpoint)
        .header(reqwest::header::AUTHORIZATION, auth)
        .multipart(form)
        .send()
        .await
        .map_err(|_| NETWORK)?;
    match response.status().as_u16() {
        201 => {}
        401 => return Err(INVALID_IDENTITY.into()),
        400 | 413 | 415 => return Err("请检查描述长度、截图和附件格式或大小。".into()),
        429 => return Err("提交频繁，请稍后再试。".into()),
        507 => return Err("反馈存储空间已满，请稍后再试。".into()),
        _ => return Err(NETWORK.into()),
    }
    let bytes = response.bytes().await.map_err(|_| NETWORK)?;
    let body: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| NETWORK)?;
    body["id"]
        .as_str()
        .filter(|id| {
            id.starts_with("N3-")
                && id.len() <= 40
                && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        .map(String::from)
        .ok_or(NETWORK.into())
}

#[test]
fn feedback_build_channels() {
    let test_repo = Some("nioh3-test/local-only");
    assert!(feedback_endpoint(false, test_repo).is_err());
    assert!(feedback_endpoint(true, test_repo).is_err());
    assert_eq!(
        feedback_endpoint(true, None).unwrap(),
        "http://127.0.0.1:3100/feedback"
    );
    assert_eq!(
        feedback_endpoint(false, Some("chrislincp/nioh3-build-planner-releases")).unwrap(),
        "https://api.lincp94.com/feedback"
    );
}

#[test]
fn feedback_attachment_limits() {
    let metadata = || Metadata {
        r#type: "data".into(),
        description: "附件边界".into(),
        contact: String::new(),
        info: BTreeMap::new(),
        context: None,
    };
    let images = |count, size| {
        (0..count)
            .map(|_| Image {
                mime: "image/png".into(),
                data: STANDARD.encode(vec![0; size]),
            })
            .collect()
    };
    assert!(multipart(metadata(), images(5, 5 * MB), None, Some(vec![0; 30 * MB])).is_ok());
    assert!(multipart(metadata(), images(6, 1), None, None).is_err());
    assert!(multipart(metadata(), images(1, 10 * MB), None, None).is_ok());
    assert!(multipart(metadata(), images(1, 10 * MB + 1), None, None).is_err());
    assert!(multipart(metadata(), vec![], None, Some(vec![0; 30 * MB + 1])).is_err());
    assert!(multipart(metadata(), vec![], None, Some(vec![0; MB - 1])).is_err());
}

#[test]
fn confirmed_save_is_read_only_and_bound_to_session_and_bytes() {
    use nioh3_core::{
        fixtures::{build_synthetic_encrypted_save, synthetic_catalog},
        parser::parse_user_save,
    };
    let dir = tempfile::tempdir().unwrap();
    let slot = dir.path().join("SAVEDATA01");
    std::fs::create_dir(&slot).unwrap();
    let path = slot.join("SAVEDATA.BIN");
    let mut raw = build_synthetic_encrypted_save();
    std::fs::write(&path, &raw).unwrap();
    let snapshot = parse_user_save(&raw, "test", &synthetic_catalog()).unwrap();
    let selection = Selection {
        path: path.display().to_string(),
        scope: "one".into(),
        fingerprint: snapshot.fingerprint_sha256.clone(),
    };
    let state = AppState::default();
    *state.current_save_path.lock().unwrap() = Some(path.clone());
    *state.current_scope.lock().unwrap() = Some(selection.scope.clone());
    *state.snapshot.lock().unwrap() = Some(snapshot);
    *state.last_known_sha256.lock().unwrap() = Some("changed".into());
    assert!(selected(&state, &selection).is_none());
    *state.last_known_sha256.lock().unwrap() = Some(selection.fingerprint.clone());
    let save = selected(&state, &selection).unwrap();
    assert_eq!(save.slot, "SAVEDATA01");
    assert_eq!(read_confirmed(&state, &save).unwrap(), raw);
    assert_eq!(std::fs::read(&path).unwrap(), raw);
    *state.current_scope.lock().unwrap() = Some("two".into());
    assert!(read_confirmed(&state, &save).is_err());
    *state.current_scope.lock().unwrap() = Some(selection.scope.clone());
    let modified = path.metadata().unwrap().modified().unwrap();
    raw[123] ^= 1;
    std::fs::write(&path, &raw).unwrap();
    std::fs::File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    assert!(read_confirmed(&state, &save).is_err());
    let backup = crate::planner_local_root().join("backups/SAVEDATA.BIN");
    std::fs::create_dir_all(backup.parent().unwrap()).unwrap();
    std::fs::write(&backup, &raw).unwrap();
    *state.current_save_path.lock().unwrap() = Some(backup.clone());
    assert!(selected(
        &state,
        &Selection {
            path: backup.display().to_string(),
            ..selection
        }
    )
    .is_none());
}

// Sends one synthetic ticket to an explicitly selected local test instance.
#[test]
#[ignore = "requires FEEDBACK_TEST_PORT with a local api-server"]
fn feedback_loopback_multipart() {
    let port: u16 = std::env::var("FEEDBACK_TEST_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let metadata = Metadata {
        r#type: "data".into(),
        description: "【本地联调测试】装备观星 · 合成存档、截图和日志".into(),
        contact: String::new(),
        info: BTreeMap::from([("当前功能模块".into(), "装备观星".into())]),
        context: Some("合成测试 · 当前周目 3".into()),
    };
    let image = Image {
        mime: "image/png".into(),
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=".into(),
    };
    let save = nioh3_core::fixtures::build_synthetic_encrypted_save();
    diagnostics::diagnostic_event("打开装备观星".into());
    let form = multipart(
        metadata,
        vec![image],
        Some(diagnostics::preview()),
        Some(save),
    )
    .unwrap();
    tauri::async_runtime::block_on(async move {
        let endpoint = format!("http://127.0.0.1:{port}/feedback");
        if port == 3100 {
            assert_eq!(endpoint, feedback_endpoint(LOCAL_DEV, None).unwrap());
        }
        let client = ready_client(&endpoint, HISTORY).await.unwrap();
        let dir = tempfile::tempdir().unwrap();
        let auth = || {
            Identity::initialize(Some(dir.path()), true)
                .authorization()
                .unwrap()
        };
        let id = post_feedback(&client, &endpoint, auth(), form)
            .await
            .unwrap();
        let counts = load_reply_counts(&endpoint, auth()).await.unwrap();
        assert_eq!(counts.len(), 1);
        assert_eq!(counts[0].id, id);
        assert_eq!(counts[0].reply_count, 0);
        let history: History = get_feedback(&client, &format!("{endpoint}?page=1"), auth())
            .await
            .unwrap();
        assert_eq!(history.total, 1);
        assert_eq!(history.items[0].id, id);
        assert_eq!(
            history.items[0].description,
            "【本地联调测试】装备观星 · 合成存档、截图和日志"
        );
        assert!(history.items[0].replies.is_empty());
        println!("本地测试反馈编号 {id}");
    });
}
