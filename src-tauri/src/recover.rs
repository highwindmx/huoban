//! U6 草稿恢复：未保存文档的周期快照（`<app_config_dir>/recover/<doc_id>.hb` + `index.json`）。
//!
//! 与 app_state.json 同思路：不写进 .hb 文档包；正常保存或关闭脏标签时由前端调用 `recover_discard` 清除。
//! 快照本身是标准 .hb zip 包（复用 `doc::save` / `doc::open`），异常退出后 `recover_load` 原样还原。
//! 索引仅存元数据（标题 / 原路径 / 时间），列表过滤掉文件已丢失的条目。

use crate::doc;
use crate::model::Document;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const RECOVER_DIR: &str = "recover";
const INDEX_FILE: &str = "index.json";
const MAX_SNAPSHOTS: usize = 20;
const MAX_DOC_ID_LEN: usize = 128;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RecoverEntry {
    doc_id: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    path: String,
    updated_at: String,
}

/// doc_id 只允许 ASCII 字母、数字、`-`、`_`，避免路径穿越。
fn valid_doc_id(doc_id: &str) -> bool {
    !doc_id.is_empty()
        && doc_id.len() <= MAX_DOC_ID_LEN
        && doc_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn entry_path(dir: &Path, doc_id: &str) -> PathBuf {
    dir.join(format!("{doc_id}.hb"))
}

fn read_index(dir: &Path) -> Vec<RecoverEntry> {
    let bytes = match std::fs::read(dir.join(INDEX_FILE)) {
        Ok(b) => b,
        Err(_) => return Vec::new(),
    };
    serde_json::from_slice::<Vec<RecoverEntry>>(&bytes).unwrap_or_default()
}

/// 原子写索引：临时文件 → 移旧 → rename（Windows 上 rename 不能覆盖已存在文件）。
fn write_index(dir: &Path, entries: &[RecoverEntry]) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建草稿目录失败: {e}"))?;
    let bytes = serde_json::to_vec_pretty(entries).map_err(|e| format!("序列化草稿索引失败: {e}"))?;
    let target = dir.join(INDEX_FILE);
    let tmp = dir.join(format!(".{INDEX_FILE}.{}.tmp", uuid::Uuid::new_v4().simple()));
    std::fs::write(&tmp, &bytes).map_err(|e| format!("写入草稿索引失败: {e}"))?;
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("替换草稿索引失败: {e}"));
    }
    Ok(())
}

/// 保存一份草稿快照，返回 updated_at（RFC3339）。同一 doc_id 覆盖；超过上限淘汰最旧。
pub fn save_into(dir: &Path, doc_id: &str, document: &Value, path: &str) -> Result<String, String> {
    if !valid_doc_id(doc_id) {
        return Err(format!("非法文档 ID：{doc_id}"));
    }
    let doc: Document =
        serde_json::from_value(document.clone()).map_err(|e| format!("草稿不是有效文档：{e}"))?;
    std::fs::create_dir_all(dir).map_err(|e| format!("创建草稿目录失败: {e}"))?;
    let target = entry_path(dir, doc_id);
    doc::save(&doc, &target).map_err(|e| e.to_string())?;

    let updated_at = chrono::Utc::now().to_rfc3339();
    let mut entries = read_index(dir);
    let prev_path = entries
        .iter()
        .find(|e| e.doc_id == doc_id)
        .map(|e| e.path.clone())
        .unwrap_or_default();
    entries.retain(|e| e.doc_id != doc_id);
    entries.insert(
        0,
        RecoverEntry {
            doc_id: doc_id.to_string(),
            title: doc.manifest.title.clone(),
            path: if path.is_empty() { prev_path } else { path.to_string() },
            updated_at: updated_at.clone(),
        },
    );
    // 超过上限：淘汰尾部并删除对应快照文件
    while entries.len() > MAX_SNAPSHOTS {
        if let Some(old) = entries.pop() {
            let _ = std::fs::remove_file(entry_path(dir, &old.doc_id));
        }
    }
    write_index(dir, &entries)?;
    Ok(updated_at)
}

/// 列出草稿（最新在前），仅保留快照文件仍存在的条目。
pub fn list_in(dir: &Path) -> Vec<Value> {
    let entries = read_index(dir);
    entries
        .into_iter()
        .filter_map(|e| {
            let p = entry_path(dir, &e.doc_id);
            let meta = std::fs::metadata(&p).ok()?;
            Some(json!({
                "doc_id": e.doc_id,
                "title": e.title,
                "path": e.path,
                "updated_at": e.updated_at,
                "size": meta.len(),
            }))
        })
        .collect()
}

/// 读取一份草稿快照（标准 .hb 包）。
pub fn load_from(dir: &Path, doc_id: &str) -> Result<Document, String> {
    if !valid_doc_id(doc_id) {
        return Err(format!("非法文档 ID：{doc_id}"));
    }
    let p = entry_path(dir, doc_id);
    if !p.exists() {
        return Err(format!("草稿不存在：{doc_id}"));
    }
    doc::open(&p).map_err(|e| e.to_string())
}

/// 丢弃一份草稿（删除快照并从索引移除）；返回是否确实删除了文件或索引项。
pub fn discard_in(dir: &Path, doc_id: &str) -> Result<bool, String> {
    if !valid_doc_id(doc_id) {
        return Err(format!("非法文档 ID：{doc_id}"));
    }
    let p = entry_path(dir, doc_id);
    let had_file = p.exists();
    if had_file {
        std::fs::remove_file(&p).map_err(|e| format!("删除草稿失败: {e}"))?;
    }
    let mut entries = read_index(dir);
    let before = entries.len();
    entries.retain(|e| e.doc_id != doc_id);
    if entries.len() != before {
        write_index(dir, &entries)?;
        return Ok(true);
    }
    Ok(had_file)
}

fn recover_root(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join(RECOVER_DIR))
}

// ---------- 命令 ----------

/// 保存草稿快照。`path` 为原文档路径（可为空），标题取自 `document.manifest.title`。
#[tauri::command]
pub fn recover_save(app: AppHandle, doc_id: String, document: Value, path: Option<String>) -> Value {
    let Some(dir) = recover_root(&app) else {
        return json!({ "ok": false, "error": "无法定位应用配置目录" });
    };
    match save_into(&dir, &doc_id, &document, path.as_deref().unwrap_or("")) {
        Ok(updated_at) => json!({ "ok": true, "doc_id": doc_id, "updated_at": updated_at }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

/// 列出全部草稿元数据（按最近更新在前）。
#[tauri::command]
pub fn recover_list(app: AppHandle) -> Vec<Value> {
    recover_root(&app).map(|d| list_in(&d)).unwrap_or_default()
}

/// 读取草稿快照，返回可直接载入的文档 JSON。
#[tauri::command]
pub fn recover_load(app: AppHandle, doc_id: String) -> Value {
    let Some(dir) = recover_root(&app) else {
        return json!({ "ok": false, "error": "无法定位应用配置目录" });
    };
    match load_from(&dir, &doc_id) {
        Ok(doc) => json!({ "ok": true, "document": doc }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

/// 丢弃草稿（保存成功 / 关闭脏标签 / 横幅点丢弃时调用）。
#[tauri::command]
pub fn recover_discard(app: AppHandle, doc_id: String) -> Value {
    let Some(dir) = recover_root(&app) else {
        return json!({ "ok": false, "error": "无法定位应用配置目录" });
    };
    match discard_in(&dir, &doc_id) {
        Ok(removed) => json!({ "ok": true, "removed": removed }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Canvas;

    fn temp_dir(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("huoban_recover_{name}_{}", uuid::Uuid::new_v4().simple()))
    }

    fn sample_doc(title: &str) -> Value {
        let mut d = Document::new(Canvas::Slide16x9, title);
        d.extras.insert("scripts/demo.py".to_string(), b"result = 1\n".to_vec());
        serde_json::to_value(&d).unwrap()
    }

    #[test]
    fn save_list_load_discard_roundtrip() {
        let dir = temp_dir("roundtrip");
        let doc_id = "doc-recover-1";
        let doc = sample_doc("草稿标题");
        let updated_at = save_into(&dir, doc_id, &doc, "D:/docs/a.hb").unwrap();
        assert!(!updated_at.is_empty());
        assert!(entry_path(&dir, doc_id).exists());

        let list = list_in(&dir);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["doc_id"], json!(doc_id));
        assert_eq!(list[0]["title"], json!("草稿标题"));
        assert_eq!(list[0]["path"], json!("D:/docs/a.hb"));
        assert!(list[0]["size"].as_u64().unwrap() > 0);

        let loaded = load_from(&dir, doc_id).unwrap();
        assert_eq!(loaded.manifest.title, "草稿标题");
        assert_eq!(loaded.extras.get("scripts/demo.py").unwrap(), b"result = 1\n");

        assert!(discard_in(&dir, doc_id).unwrap());
        assert!(!entry_path(&dir, doc_id).exists());
        assert!(list_in(&dir).is_empty());
        assert!(load_from(&dir, doc_id).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resave_replaces_entry_and_keeps_single_index_row() {
        let dir = temp_dir("replace");
        let doc = sample_doc("第一版");
        save_into(&dir, "same-id", &doc, "D:/a.hb").unwrap();
        let doc2 = sample_doc("第二版");
        save_into(&dir, "same-id", &doc2, "").unwrap();
        let list = list_in(&dir);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["title"], json!("第二版"));
        // 第二次 path 为空时沿用旧路径
        assert_eq!(list[0]["path"], json!("D:/a.hb"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_bad_id_and_non_document() {
        let dir = temp_dir("invalid");
        assert!(save_into(&dir, "../evil", &sample_doc("x"), "").is_err());
        assert!(save_into(&dir, "", &sample_doc("x"), "").is_err());
        assert!(save_into(&dir, "ok-id", &json!({ "hello": 1 }), "").is_err());
        assert!(load_from(&dir, "nope").is_err());
        assert!(discard_in(&dir, "../evil").is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn list_skips_entries_whose_snapshot_file_vanished() {
        let dir = temp_dir("vanish");
        save_into(&dir, "id-a", &sample_doc("A"), "").unwrap();
        save_into(&dir, "id-b", &sample_doc("B"), "").unwrap();
        std::fs::remove_file(entry_path(&dir, "id-a")).unwrap();
        let list = list_in(&dir);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0]["doc_id"], json!("id-b"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_index_falls_back_to_empty() {
        let dir = temp_dir("corrupt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join(INDEX_FILE), b"{not json").unwrap();
        assert!(list_in(&dir).is_empty());
        // 仍可重新写入索引并恢复
        save_into(&dir, "id-c", &sample_doc("C"), "").unwrap();
        assert_eq!(list_in(&dir).len(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn caps_snapshots_and_evicts_oldest() {
        let dir = temp_dir("cap");
        for i in 0..(MAX_SNAPSHOTS as u32 + 2) {
            save_into(&dir, &format!("id-{i}"), &sample_doc(&format!("D{i}")), "").unwrap();
        }
        let list = list_in(&dir);
        assert_eq!(list.len(), MAX_SNAPSHOTS);
        // 最新的在最前，最旧的两个被淘汰且文件被删除
        assert_eq!(list[0]["doc_id"], json!(format!("id-{}", MAX_SNAPSHOTS + 1)));
        assert!(!entry_path(&dir, "id-0").exists());
        assert!(!entry_path(&dir, "id-1").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
