//! U1 应用级本地状态：app_state.json（编辑器 UI 状态）与 recent.json（最近文档）。
//! 存应用配置目录（app_config_dir），**不写进 .hb**，避免把个人界面状态带给协作者。
//!
//! 文件缺失/损坏时静默回退为空状态，不阻塞启动；写入采用临时文件 + 替换的原子方式。

use serde::Serialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub const APP_STATE_FILE: &str = "app_state.json";
pub const RECENT_FILE: &str = "recent.json";

#[derive(Debug, Serialize)]
pub struct StateSaveResult {
    pub ok: bool,
    pub error: Option<String>,
}

impl StateSaveResult {
    fn ok() -> Self {
        StateSaveResult { ok: true, error: None }
    }
    fn fail(msg: String) -> Self {
        StateSaveResult { ok: false, error: Some(msg) }
    }
}

fn config_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok()
}

fn read_json(dir: &Path, name: &str) -> Value {
    let path = dir.join(name);
    match std::fs::read(&path) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        Err(_) => Value::Null,
    }
}

/// 原子写 JSON：临时文件 → rename（Windows 上覆盖已存在文件需先移除）。
fn write_json(dir: &Path, name: &str, value: &Value) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败: {e}"))?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| format!("序列化失败: {e}"))?;
    let target = dir.join(name);
    let tmp = dir.join(format!(".{name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, &bytes).map_err(|e| format!("写入临时文件失败: {e}"))?;
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("替换 {name} 失败: {e}"));
    }
    Ok(())
}

/// 给最近文档条目补上 exists 字段（文件被移动/删除时仍保留条目，由 UI 置灰提示）。
fn mark_exists(mut items: Vec<Value>) -> Vec<Value> {
    for item in &mut items {
        let path = item.get("path").and_then(|p| p.as_str()).unwrap_or("");
        let exists = !path.is_empty() && Path::new(path).exists();
        if let Some(obj) = item.as_object_mut() {
            obj.insert("exists".to_string(), Value::Bool(exists));
        }
    }
    items
}

fn load_recent(dir: &Path) -> Vec<Value> {
    match read_json(dir, RECENT_FILE) {
        Value::Array(items) => mark_exists(
            items
                .into_iter()
                .filter(|v| v.get("path").and_then(|p| p.as_str()).map(|s| !s.is_empty()).unwrap_or(false))
                .take(8)
                .collect(),
        ),
        _ => Vec::new(),
    }
}

// ---------- 命令 ----------

/// 读取编辑器 UI 状态（缺省为 {}）。
#[tauri::command]
pub fn app_state_load(app: AppHandle) -> Value {
    match config_dir(&app) {
        Some(dir) => match read_json(&dir, APP_STATE_FILE) {
            Value::Object(map) => Value::Object(map),
            _ => json!({}),
        },
        None => json!({}),
    }
}

/// 整体覆盖写入 UI 状态（前端合并后调用，量小，不做增量）。
#[tauri::command]
pub fn app_state_save(app: AppHandle, state: Value) -> StateSaveResult {
    let Some(dir) = config_dir(&app) else {
        return StateSaveResult::fail("无法定位应用配置目录".to_string());
    };
    if !state.is_object() {
        return StateSaveResult::fail("app_state 必须为 JSON 对象".to_string());
    }
    match write_json(&dir, APP_STATE_FILE, &state) {
        Ok(()) => StateSaveResult::ok(),
        Err(e) => StateSaveResult::fail(e),
    }
}

/// 读取最近文档（最多 8 条，带 exists 标记）。
#[tauri::command]
pub fn recent_load(app: AppHandle) -> Vec<Value> {
    match config_dir(&app) {
        Some(dir) => load_recent(&dir),
        None => Vec::new(),
    }
}

/// 保存最近文档列表（前端负责去重/截断，这里再兜底截断 8 条）。
#[tauri::command]
pub fn recent_save(app: AppHandle, items: Vec<Value>) -> StateSaveResult {
    let Some(dir) = config_dir(&app) else {
        return StateSaveResult::fail("无法定位应用配置目录".to_string());
    };
    let cleaned: Vec<Value> = items
        .into_iter()
        .filter(|v| v.get("path").and_then(|p| p.as_str()).map(|s| !s.is_empty()).unwrap_or(false))
        .take(8)
        .collect();
    match write_json(&dir, RECENT_FILE, &Value::Array(cleaned)) {
        Ok(()) => StateSaveResult::ok(),
        Err(e) => StateSaveResult::fail(e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("huoban_state_{name}_{}", uuid::Uuid::new_v4().simple()))
    }

    #[test]
    fn app_state_roundtrip_and_missing_file() {
        let dir = temp_dir("state");
        assert_eq!(read_json(&dir, APP_STATE_FILE), Value::Null);
        let state = json!({ "uiTheme": "dark", "pane": "data", "leftWidth": 208 });
        write_json(&dir, APP_STATE_FILE, &state).unwrap();
        assert_eq!(read_json(&dir, APP_STATE_FILE), state);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn recent_marks_missing_files_and_caps_eight() {
        let dir = temp_dir("recent");
        let existing = std::env::temp_dir().join(format!("huoban_recent_{}.hb", uuid::Uuid::new_v4().simple()));
        std::fs::write(&existing, b"x").unwrap();
        let items: Vec<Value> = (0..10)
            .map(|i| json!({ "path": if i == 0 { existing.to_string_lossy().to_string() } else { format!("Z:/nope/{i}.hb") }, "title": format!("文档{i}"), "openedAt": "2026-12-18T08:00:00+08:00" }))
            .collect();
        write_json(&dir, RECENT_FILE, &Value::Array(items)).unwrap();
        let loaded = load_recent(&dir);
        assert_eq!(loaded.len(), 8);
        assert_eq!(loaded[0]["exists"], Value::Bool(true));
        assert_eq!(loaded[1]["exists"], Value::Bool(false));
        let _ = std::fs::remove_file(&existing);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_state_falls_back_to_empty() {
        let dir = temp_dir("corrupt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(APP_STATE_FILE), b"{not json").unwrap();
        std::fs::write(dir.join(RECENT_FILE), b"not-an-array").unwrap();
        assert_eq!(read_json(&dir, APP_STATE_FILE), Value::Null);
        assert!(load_recent(&dir).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
