//! P4 文件监听：notify 监听外部数据源 → 400ms 防抖 → 发 data-changed 事件。
//! 校验和（sha256）比对在 data_refresh 的 pipeline 里做（只对 changed 的自动刷新生效），
//! 避免在监听线程里重复读大文件。

use notify::{recommended_watcher, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};

/// 防抖窗口：等待最后一次写入事件后 400ms 再触发（Excel 保存会连发多个事件）。
pub const DEBOUNCE_MS: u64 = 400;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchEntry {
    pub source_id: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
pub struct WatchResult {
    pub ok: bool,
    pub watching: Vec<String>,
    pub error: Option<String>,
}

#[derive(Default)]
struct WatchInner {
    watcher: Option<RecommendedWatcher>,
    paths: Vec<String>,
}

#[derive(Default)]
pub struct WatchState {
    inner: Mutex<WatchInner>,
}

/// 路径归一化：用于比较事件路径与登记路径（大小写、分隔符、\\?\ 前缀差异）。
fn norm_path(p: &Path) -> String {
    let canonical = std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    let s = canonical.to_string_lossy().replace('\\', "/");
    s.strip_prefix("//?/").unwrap_or(&s).to_lowercase()
}

/// 启动/替换监听。任何失败都回滚为“不再监听”，避免半监听状态。
pub fn set_watch(app: &AppHandle, state: &WatchState, entries: Vec<WatchEntry>) -> Result<Vec<String>, String> {
    let mut inner = state.inner.lock().map_err(|_| "监听状态锁定失败".to_string())?;
    // 先停旧监听（drop 旧 watcher → 旧 worker 的 channel 断开后自动退出）
    inner.watcher = None;
    inner.paths.clear();
    if entries.is_empty() {
        return Ok(vec![]);
    }

    let mut map: Vec<(String, String, String)> = Vec::new(); // (norm, 原始 path, sourceId)
    for e in &entries {
        let p = Path::new(&e.path);
        if !p.exists() {
            return Err(format!("数据源不存在: {}", e.path));
        }
        map.push((norm_path(p), e.path.clone(), e.source_id.clone()));
    }
    let map = Arc::new(map);
    let (tx, rx) = channel::<usize>();

    let map_c = map.clone();
    let mut watcher = recommended_watcher(move |res: notify::Result<Event>| {
        let Ok(ev) = res else { return };
        if matches!(ev.kind, EventKind::Access(_)) {
            return;
        }
        for p in ev.paths {
            let key = norm_path(&p);
            for (i, (k, _, _)) in map_c.iter().enumerate() {
                if *k == key {
                    let _ = tx.send(i);
                }
            }
        }
    })
    .map_err(|e| format!("创建文件监听失败: {e}"))?;

    // 监听父目录（编辑器/Excel 常以“写临时文件再替换”的方式保存，直接监听文件会丢事件）
    let mut dirs: HashSet<PathBuf> = HashSet::new();
    for (_, disp, _) in map.iter() {
        if let Some(parent) = Path::new(disp).parent() {
            dirs.insert(parent.to_path_buf());
        }
    }
    for d in dirs {
        watcher
            .watch(&d, RecursiveMode::NonRecursive)
            .map_err(|e| format!("监听目录失败 {}: {e}", d.display()))?;
    }

    // 防抖 worker：收到事件后等 400ms 静默，把这一批合并去重后 emit
    let app_c = app.clone();
    let map_w = map.clone();
    std::thread::spawn(move || loop {
        let first = match rx.recv() {
            Ok(i) => i,
            Err(_) => break,
        };
        let mut pending: HashSet<usize> = HashSet::new();
        pending.insert(first);
        loop {
            match rx.recv_timeout(Duration::from_millis(DEBOUNCE_MS)) {
                Ok(i) => {
                    pending.insert(i);
                }
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => {
                    emit_batch(&app_c, &map_w, &pending);
                    return;
                }
            }
        }
        emit_batch(&app_c, &map_w, &pending);
    });

    let paths: Vec<String> = map.iter().map(|(_, disp, _)| disp.clone()).collect();
    inner.watcher = Some(watcher);
    inner.paths = paths.clone();
    Ok(paths)
}

fn emit_batch(app: &AppHandle, map: &[(String, String, String)], pending: &HashSet<usize>) {
    for &i in pending {
        if let Some((_, disp, sid)) = map.get(i) {
            let _ = app.emit(
                "data-changed",
                serde_json::json!({ "path": disp, "sourceId": sid }),
            );
        }
    }
}

pub fn stop_watch(state: &WatchState) -> Vec<String> {
    let Ok(mut inner) = state.inner.lock() else {
        return vec![];
    };
    inner.watcher = None;
    let old = std::mem::take(&mut inner.paths);
    old
}
