use crate::{doc, model, sidecar, watcher};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};

fn emit_progress(app: &AppHandle, stage: &str, message: &str) {
    let _ = app.emit(
        "data-progress",
        serde_json::json!({ "stage": stage, "message": message }),
    );
}

// ---------- P0 探针 ----------

#[derive(Debug, Serialize)]
pub struct PingResult {
    pub pong: bool,
    pub ts: String,
}

/// P0 握手探针：证明 UI → Rust IPC 通道可用。
#[tauri::command]
pub fn ping() -> PingResult {
    PingResult {
        pong: true,
        ts: chrono::Local::now().to_rfc3339(),
    }
}

#[derive(Debug, Serialize)]
pub struct SidecarHelloResult {
    pub ok: bool,
    pub payload: serde_json::Value,
    pub error: Option<String>,
}

/// P0 握手探针：Rust 起 Python sidecar，发 hello，验证 JSON-RPC 往返。
/// 异步 + 阻塞线程执行，避免起 Python 进程卡住 UI 线程。
#[tauri::command]
pub async fn sidecar_hello() -> SidecarHelloResult {
    tauri::async_runtime::spawn_blocking(|| {
        match sidecar::call("hello", serde_json::json!({ "who": "rust" })) {
            Ok(payload) => SidecarHelloResult {
                ok: true,
                payload,
                error: None,
            },
            Err(e) => SidecarHelloResult {
                ok: false,
                payload: serde_json::Value::Null,
                error: Some(e),
            },
        }
    })
    .await
    .unwrap_or_else(|e| SidecarHelloResult {
        ok: false,
        payload: serde_json::Value::Null,
        error: Some(format!("sidecar 线程失败: {e}")),
    })
}

// ---------- P1 文档包命令 ----------

/// 文档命令统一返回信封，携带 ok/error，便于 UI 一致处理。
#[derive(Debug, Serialize)]
pub struct DocResult {
    pub ok: bool,
    pub document: Option<model::Document>,
    pub error: Option<String>,
}

impl DocResult {
    fn success(document: model::Document) -> Self {
        DocResult {
            ok: true,
            document: Some(document),
            error: None,
        }
    }
    fn failure(msg: String) -> Self {
        DocResult {
            ok: false,
            document: None,
            error: Some(msg),
        }
    }
}

/// 新建空白文档。canvas 接受 "slide-16x9" / "print-a4"。
#[tauri::command]
pub async fn doc_new(path: String, canvas: String, title: String) -> DocResult {
    let canvas = match model::Canvas::parse(&canvas) {
        Some(c) => c,
        None => return DocResult::failure(format!("未知画布类型: {canvas}")),
    };
    tauri::async_runtime::spawn_blocking(move || {
        match doc::create(canvas, &title, &PathBuf::from(&path)) {
            Ok(d) => DocResult::success(d),
            Err(e) => DocResult::failure(e.to_string()),
        }
    })
    .await
    .unwrap_or_else(|e| DocResult::failure(format!("新建线程失败: {e}")))
}

/// 打开并解析 .hb 文档。
#[tauri::command]
pub async fn doc_open(path: String) -> DocResult {
    tauri::async_runtime::spawn_blocking(move || match doc::open(Path::new(&path)) {
        Ok(d) => DocResult::success(d),
        Err(e) => DocResult::failure(e.to_string()),
    })
    .await
    .unwrap_or_else(|e| DocResult::failure(format!("打开线程失败: {e}")))
}

/// 保存文档（原子写）。
#[derive(Debug, Serialize)]
pub struct SaveResult {
    pub ok: bool,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn doc_save(path: String, mut document: model::Document) -> SaveResult {
    tauri::async_runtime::spawn_blocking(move || {
        document.touch();
        match doc::save(&document, Path::new(&path)) {
            Ok(()) => SaveResult { ok: true, error: None },
            Err(e) => SaveResult {
                ok: false,
                error: Some(e.to_string()),
            },
        }
    })
    .await
    .unwrap_or_else(|e| SaveResult {
        ok: false,
        error: Some(format!("保存线程失败: {e}")),
    })
}

// ---------- P4 文件监听 ----------

#[tauri::command]
pub fn watch_set(
    app: AppHandle,
    state: State<'_, watcher::WatchState>,
    entries: Vec<watcher::WatchEntry>,
) -> watcher::WatchResult {
    match watcher::set_watch(&app, &state, entries) {
        Ok(watching) => watcher::WatchResult {
            ok: true,
            watching,
            error: None,
        },
        Err(e) => watcher::WatchResult {
            ok: false,
            watching: vec![],
            error: Some(e),
        },
    }
}

#[tauri::command]
pub fn watch_stop(state: State<'_, watcher::WatchState>) -> watcher::WatchResult {
    let _ = watcher::stop_watch(&state);
    watcher::WatchResult {
        ok: true,
        watching: vec![],
        error: None,
    }
}

// ---------- P3 数据管线 ----------

#[derive(Debug, Serialize)]
pub struct DataRefreshResult {
    pub ok: bool,
    pub changed: bool,
    pub document: Option<model::Document>,
    pub data_view: Option<serde_json::Value>,
    pub asset: Option<String>,
    pub error: Option<String>,
}

impl DataRefreshResult {
    fn fail(msg: String) -> Self {
        DataRefreshResult {
            ok: false,
            changed: false,
            document: None,
            data_view: None,
            asset: None,
            error: Some(msg),
        }
    }
}

/// 串起 sidecar pipeline（单进程完成 ingest → render(svg-native) → data_view）。
/// 临时目录只做管线中转；SVG 直接写入 document.extras，.hb 仍是唯一权威存储。
/// 异步 + spawn_blocking：起 Python 进程与渲染不占用 UI 线程。
/// only_if_changed=true（watch 自动触发用）：sha256 与已存校验和相同则直接返回 changed=false。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn data_refresh(
    app: AppHandle,
    mut document: model::Document,
    source_path: String,
    asset_name: String,
    chart_type: String,
    label_column: String,
    value_column: String,
    source_id: String,
    script: Option<String>,
    only_if_changed: Option<bool>,
) -> DataRefreshResult {
    let only_if_changed = only_if_changed.unwrap_or(false);
    let script = script.unwrap_or_default();
    emit_progress(&app, "start", "正在运行数据管线（解析 CSV → 生成图表 → 整理数据视图）…");

    let app_c = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        run_pipeline(
            &app_c,
            &mut document,
            &source_path,
            &asset_name,
            &chart_type,
            &label_column,
            &value_column,
            &source_id,
            &script,
            only_if_changed,
        )
    })
    .await;

    let out = match result {
        Ok(r) => r,
        Err(e) => DataRefreshResult::fail(format!("数据管线线程失败: {e}")),
    };
    if out.ok {
        emit_progress(
            &app,
            "done",
            if out.changed { "数据已更新" } else { "数据未变化，跳过刷新" },
        );
    } else {
        emit_progress(&app, "error", out.error.as_deref().unwrap_or("数据管线失败"));
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn run_pipeline(
    app: &AppHandle,
    document: &mut model::Document,
    source_path: &str,
    asset_name: &str,
    chart_type: &str,
    label_column: &str,
    value_column: &str,
    source_id: &str,
    script: &str,
    only_if_changed: bool,
) -> DataRefreshResult {
    let tmp = std::env::temp_dir().join(format!("huoban_p4_{}", uuid::Uuid::new_v4().simple()));
    if let Err(e) = std::fs::create_dir_all(&tmp) {
        return DataRefreshResult::fail(format!("创建临时目录失败: {e}"));
    }
    let cache_path = tmp.join("cache.json");
    let to_str = |p: &Path| p.to_string_lossy().replace('\\', "/");

    // 已有校验和（自动刷新时的比对基准）
    let expect_checksum = document
        .sources
        .sources
        .iter()
        .find(|s| s.id == source_id)
        .map(|s| s.checksum_sha256.clone())
        .unwrap_or_default();

    let mut params = serde_json::json!({
        "source_id": source_id,
        "path": source_path,
        "encoding": "utf-8-sig",
        "cache_path": to_str(&cache_path),
        "chart_type": chart_type,
        "label_column": label_column,
        "value_column": value_column,
        "title": document.manifest.title.clone(),
        "only_if_changed": only_if_changed,
        "expect_checksum": expect_checksum,
    });

    // P7a：指定了包内脚本（scripts/*.py）则走 Python 脚本引擎；否则用内置 svg-native
    let script_rel = script.trim();
    if !script_rel.is_empty() {
        let Some(bytes) = document.extras.get(script_rel) else {
            let _ = std::fs::remove_dir_all(&tmp);
            return DataRefreshResult::fail(format!(
                "脚本不存在：{script_rel}（请先在「脚本与模板」插入模板或保存脚本）"
            ));
        };
        let script_file = tmp.join("script.py");
        if let Err(e) = std::fs::write(&script_file, bytes) {
            let _ = std::fs::remove_dir_all(&tmp);
            return DataRefreshResult::fail(format!("写入临时脚本失败: {e}"));
        }
        let out_file = tmp.join("render.svg");
        params["engine"] = serde_json::json!("python");
        params["script_path"] = serde_json::json!(to_str(&script_file));
        params["output_rel"] = serde_json::json!(to_str(&out_file));
    }

    emit_progress(app, "pipeline", "正在解析数据并生成图表…");
    let out = match sidecar::call("pipeline", params) {
        Ok(v) => v,
        Err(e) => {
            let _ = std::fs::remove_dir_all(&tmp);
            return DataRefreshResult::fail(format!("数据管线失败: {e}"));
        }
    };

    // sha256 相同 → 重复写入，不重新渲染、不改文档
    if out.get("unchanged").and_then(|v| v.as_bool()).unwrap_or(false) {
        let _ = std::fs::remove_dir_all(&tmp);
        return DataRefreshResult {
            ok: true,
            changed: false,
            document: Some(document.clone()),
            data_view: None,
            asset: None,
            error: None,
        };
    }

    let svg = out
        .get("render")
        .and_then(|r| r.get("asset_svg"))
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    if svg.is_empty() {
        let _ = std::fs::remove_dir_all(&tmp);
        return DataRefreshResult::fail("render 未产出 SVG".to_string());
    }
    emit_progress(app, "apply", "正在写入图表与数据视图…");
    document.extras.insert(asset_name.to_string(), svg.into_bytes());

    let checksum = out
        .get("ingest")
        .and_then(|i| i.get("checksum_sha256"))
        .and_then(|c| c.as_str())
        .unwrap_or("")
        .to_string();
    let now = chrono::Local::now().to_rfc3339();
    if let Some(src) = document.sources.sources.iter_mut().find(|s| s.id == source_id) {
        src.path = source_path.to_string();
        src.checksum_sha256 = checksum.clone();
        src.last_loaded = now;
        src.watch = true;
    } else {
        document.sources.sources.push(model::Source {
            id: source_id.to_string(),
            source_type: "csv".to_string(),
            path: source_path.to_string(),
            encoding: "utf-8-sig".to_string(),
            checksum_sha256: checksum,
            watch: true,
            last_loaded: now,
            cache: format!("cache/{source_id}.json"),
        });
    }
    document.touch();

    // 缓存快照一并写入包内（cache/<source_id>.json），离线打开也能重算标注（P5）
    if let Ok(cache_bytes) = std::fs::read(&cache_path) {
        document
            .extras
            .insert(format!("cache/{source_id}.json"), cache_bytes);
    }

    let data_view = out.get("data_view").cloned().unwrap_or(serde_json::Value::Null);
    let _ = std::fs::remove_dir_all(&tmp);
    DataRefreshResult {
        ok: true,
        changed: true,
        document: Some(document.clone()),
        data_view: Some(data_view),
        asset: Some(asset_name.to_string()),
        error: None,
    }
}

// ---------- P7 导出 ----------

#[derive(Debug, Serialize)]
pub struct ExportResult {
    pub ok: bool,
    pub path: Option<String>,
    pub slides: Option<u32>,
    pub notes: Option<u32>,
    pub media: Option<u32>,
    pub bytes: Option<u64>,
    pub error: Option<String>,
}

impl ExportResult {
    fn fail(msg: String) -> Self {
        ExportResult {
            ok: false,
            path: None,
            slides: None,
            notes: None,
            media: None,
            bytes: None,
            error: Some(msg),
        }
    }
}

/// P7：导出 PPTX。前端先把文档归一化成版面模型（文字已编译、图表/图片已栅格化为 PNG），
/// Rust 交给 sidecar（纯标准库 OOXML）写文件。异步 + spawn_blocking 不阻塞 UI。
#[tauri::command]
pub async fn export_pptx(
    path: String,
    payload: serde_json::Value,
) -> ExportResult {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let params = serde_json::json!({ "path": path, "model": payload });
        sidecar::call("export_pptx", params)
    })
    .await;

    match result {
        Ok(Ok(v)) => ExportResult {
            ok: true,
            path: v.get("path").and_then(|x| x.as_str()).map(String::from),
            slides: v.get("slides").and_then(|x| x.as_u64()).map(|n| n as u32),
            notes: v.get("notes").and_then(|x| x.as_u64()).map(|n| n as u32),
            media: v.get("media").and_then(|x| x.as_u64()).map(|n| n as u32),
            bytes: v.get("bytes").and_then(|x| x.as_u64()),
            error: None,
        },
        Ok(Err(e)) => ExportResult::fail(format!("导出 PPTX 失败: {e}")),
        Err(e) => ExportResult::fail(format!("导出线程失败: {e}")),
    }
}

// ---------- P8 示例文档 ----------

/// 返回内置示例 demo.hb 的路径（打包后在 resources/examples/，开发期在项目 examples/）。
#[tauri::command]
pub fn demo_path() -> Option<String> {
    sidecar::demo_path().map(|p| p.to_string_lossy().replace('\\', "/"))
}
