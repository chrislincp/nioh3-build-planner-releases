use crate::planner_local_root;
use std::{
    fs,
    io::{self, Write},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
};
use time::{OffsetDateTime, PrimitiveDateTime};

const DAY: i64 = 24 * 3600;
const WEEK: i64 = 7 * DAY;
const LOG_TIME: &[time::format_description::BorrowedFormatItem<'static>] =
    time::macros::format_description!("[year]-[month]-[day] [hour]:[minute]:[second]");
const LIMIT: usize = 10 * 1024 * 1024;
static LAST_TRIM: Mutex<i64> = Mutex::new(0);
static LAST_PANIC: AtomicBool = AtomicBool::new(false);

fn recent(path: &Path, now: i64, limit: usize) -> io::Result<String> {
    if !path.exists() {
        return Ok(String::new());
    }
    let text = fs::read_to_string(path)?;
    let mut remaining = limit;
    let mut keep = Vec::new();
    for line in text.split_inclusive('\n').rev() {
        let Some(ts) = line
            .split_once(' ')
            .and_then(|(s, _)| s.parse::<i64>().ok())
        else {
            continue;
        };
        if ts <= now - WEEK || ts > now || !line.ends_with('\n') {
            continue;
        }
        if line.len() > remaining {
            break;
        }
        remaining -= line.len();
        keep.push(line);
    }
    keep.reverse();
    let trimmed = keep.concat();
    if trimmed.len() != text.len() {
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        tmp.write_all(trimmed.as_bytes())?;
        tmp.persist(path)?;
    }
    Ok(trimmed)
}

// Event strings originate only from static labels or numeric game metadata. Never log IPC payloads.
fn append(event: &str) -> io::Result<()> {
    let mut last = LAST_TRIM
        .lock()
        .map_err(|_| io::Error::other("diagnostics busy"))?;
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let dir = planner_local_root().join("diagnostics");
    fs::create_dir_all(&dir)?;
    let path = dir.join("events.log");
    let line = format!("{now} {event}\n");
    let full = path
        .metadata()
        .is_ok_and(|m| m.len() as usize + line.len() > LIMIT);
    if full || now - *last >= 3600 {
        recent(&path, now, if full { LIMIT * 9 / 10 } else { LIMIT })?;
        *last = now;
    }
    fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)?
        .write_all(line.as_bytes())
}

pub fn preview() -> String {
    let Ok(_guard) = LAST_TRIM.lock() else {
        return String::new();
    };
    let path = planner_local_root().join("diagnostics/events.log");
    preview_at(&path, OffsetDateTime::now_utc().unix_timestamp())
}

fn within_last_day(ts: i64, now: i64) -> bool {
    ts > now - DAY && ts <= now
}

fn preview_at(path: &Path, now: i64) -> String {
    let text = recent(path, now, LIMIT).unwrap_or_default();
    let mut lines = vec![];
    let mut remaining = LIMIT;
    for line in text.lines().rev() {
        let Some((ts, message)) = line.split_once(' ') else {
            continue;
        };
        let Ok(ts) = ts.parse::<i64>() else {
            continue;
        };
        if !within_last_day(ts, now) {
            continue;
        }
        let Ok(time) = OffsetDateTime::from_unix_timestamp(ts) else {
            continue;
        };
        let Ok(stamp) = time.format(LOG_TIME) else {
            continue;
        };
        let entry = format!("{stamp} UTC {message}\n");
        if entry.len() > remaining {
            break;
        }
        remaining -= entry.len();
        lines.push(entry);
    }
    lines.reverse();
    lines.concat()
}

// The dialog can stay open for hours. Only remove expired lines from the approved preview.
pub fn for_upload(preview: &str, now: i64) -> String {
    preview
        .split_inclusive('\n')
        .filter(|line| {
            let Some((stamp, _)) = line.split_once(" UTC ") else {
                return false;
            };
            let Ok(time) = PrimitiveDateTime::parse(stamp, LOG_TIME) else {
                return false;
            };
            within_last_day(time.assume_utc().unix_timestamp(), now)
        })
        .collect()
}

pub fn init() {
    let marker = planner_local_root().join("diagnostics/panic");
    if fs::remove_file(&marker).is_ok() {
        LAST_PANIC.store(true, Ordering::Release);
        let _ = append("上次运行发生应用异常");
    }
    let _ = append(&format!(
        "启动客户端 v{} · {} {}",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS,
        std::env::consts::ARCH
    ));
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let _ = fs::write(&marker, b"panic");
        previous(info);
    }));
}

#[tauri::command]
pub fn previous_panic() -> bool {
    LAST_PANIC.load(Ordering::Acquire)
}

#[tauri::command]
pub fn diagnostic_event(event: String) {
    match event.as_str() {
        "前端异常"
        | "未处理的异步异常"
        | "打开工作台"
        | "打开仓库清理"
        | "打开图鉴与规则"
        | "打开配装工坊"
        | "打开快速清理"
        | "打开装备观星"
        | "打开绘卷观星"
        | "打开魂核观星"
        | "计算装备恩宠路线"
        | "计算魂核路线"
        | "计算绘卷路线"
        | "找到路线"
        | "未返回路线"
        | "规划失败"
        | "候选读取失败"
        | "存档加载失败"
        | "写入存档成功"
        | "写入存档失败"
        | "回滚成功"
        | "回滚失败"
        | "检测到外部存档变化" => {
            let _ = append(&event);
        }
        _ => {}
    }
}

pub fn loaded(build: Option<&str>, difficulty: Option<u8>) {
    let mut message = String::from("存档加载成功");
    if let Some(id) = build.filter(|id| id.len() <= 10 && id.bytes().all(|v| v.is_ascii_digit())) {
        message.push_str(&format!(" · Steam Build {id}"));
    }
    if let Some(level) = difficulty {
        message.push_str(&format!(" · 难度 {level}"));
    }
    let _ = append(&message);
}

#[test]
fn feedback_uses_rolling_day_without_trimming_local_history() {
    let path = planner_local_root().join("events.log");
    let now = 10 * DAY + 60;
    let cutoff = now - DAY;
    let history = format!(
        "{} older\n{cutoff} boundary\n{} expiring\n{} yesterday\n{now} current\n",
        cutoff - 1,
        cutoff + 1,
        now - 120
    );
    fs::write(&path, &history).unwrap();
    let snapshot = preview_at(&path, now);
    assert_eq!(fs::read_to_string(&path).unwrap(), history);
    assert_eq!(snapshot, "1970-01-10 00:01:01 UTC expiring\n1970-01-10 23:59:00 UTC yesterday\n1970-01-11 00:01:00 UTC current\n");
    assert_eq!(for_upload(&snapshot, now), snapshot);
    fs::write(&path, format!("{history}{} later\n", now + 1)).unwrap();
    assert_eq!(
        for_upload(&snapshot, now + 1),
        "1970-01-10 23:59:00 UTC yesterday\n1970-01-11 00:01:00 UTC current\n"
    );
    assert!(for_upload(&snapshot, now + DAY).is_empty());
    assert!(!for_upload(&snapshot, now - 1).contains("current"));
    assert!(for_upload("invalid UTC line\n", now).is_empty());
}

#[test]
fn only_recent_bounded_events_without_inputs() {
    let path = planner_local_root().join("events.log");
    fs::write(&path, "1 old\n604801 first\n604802 second\n").unwrap();
    assert_eq!(
        recent(&path, WEEK + 2, 100).unwrap(),
        "604801 first\n604802 second\n"
    );
    assert_eq!(recent(&path, WEEK + 2, 15).unwrap(), "604802 second\n");
    assert_eq!(fs::read_to_string(&path).unwrap(), "604802 second\n");
    diagnostic_event("C:\\private\\76561198000000000".into());
    diagnostic_event("前端异常".into());
    assert!(preview().contains("前端异常"));
    assert!(!preview().contains("private"));
}
