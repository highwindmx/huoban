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
            name: String::new(),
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

// ---------- U3：数据源工作台（预览 / 导入刷新） + 脚本表格 ----------

#[derive(Debug, Serialize)]
pub struct SourcePreviewResult {
    pub ok: bool,
    pub columns: Vec<String>,
    pub rows: Vec<serde_json::Value>,
    pub schema: serde_json::Value,
    pub row_count: usize,
    pub error: Option<String>,
}

impl SourcePreviewResult {
    fn fail(msg: String) -> Self {
        SourcePreviewResult {
            ok: false,
            columns: vec![],
            rows: vec![],
            schema: serde_json::Value::Null,
            row_count: 0,
            error: Some(msg),
        }
    }
}

/// 预览 CSV：调 sidecar ingest 解析到临时缓存，返回列、前 50 行、推断类型与总行数。
#[tauri::command]
pub async fn source_preview(path: String, encoding: Option<String>) -> SourcePreviewResult {
    let encoding = encoding.unwrap_or_else(|| "utf-8-sig".to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let tmp = std::env::temp_dir().join(format!("huoban_srcprev_{}", uuid::Uuid::new_v4().simple()));
        if let Err(e) = std::fs::create_dir_all(&tmp) {
            return SourcePreviewResult::fail(format!("创建临时目录失败: {e}"));
        }
        let cache_path = tmp.join("cache.json");
        let cache_str = cache_path.to_string_lossy().replace('\\', "/");
        let out = sidecar::call(
            "ingest",
            serde_json::json!({
                "source_id": "preview",
                "path": path,
                "encoding": encoding,
                "cache_path": cache_str,
            }),
        );
        let res = match out {
            Ok(_) => {
                let bytes = std::fs::read(&cache_path).unwrap_or_default();
                let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
                let columns = v
                    .get("columns")
                    .and_then(|c| c.as_array())
                    .map(|a| a.iter().map(|x| x.as_str().unwrap_or("").to_string()).collect::<Vec<_>>())
                    .unwrap_or_default();
                let all_rows = v.get("rows").and_then(|r| r.as_array()).cloned().unwrap_or_default();
                let row_count = all_rows.len();
                let rows: Vec<serde_json::Value> = all_rows.into_iter().take(50).collect();
                let schema = v.get("schema").cloned().unwrap_or(serde_json::Value::Null);
                if columns.is_empty() {
                    SourcePreviewResult::fail("CSV 为空或没有表头列".to_string())
                } else {
                    SourcePreviewResult {
                        ok: true,
                        columns,
                        rows,
                        schema,
                        row_count,
                        error: None,
                    }
                }
            }
            Err(e) => SourcePreviewResult::fail(format!("解析失败: {e}")),
        };
        let _ = std::fs::remove_dir_all(&tmp);
        res
    })
    .await
    .unwrap_or_else(|e| SourcePreviewResult::fail(format!("预览线程失败: {e}")))
}

#[derive(Debug, Serialize)]
pub struct SourceImportResult {
    pub ok: bool,
    pub document: Option<model::Document>,
    pub data_view: Option<serde_json::Value>,
    pub error: Option<String>,
}

impl SourceImportResult {
    fn fail(msg: String) -> Self {
        SourceImportResult {
            ok: false,
            document: None,
            data_view: None,
            error: Some(msg),
        }
    }
}

/// 导入/刷新一个 CSV 数据源：ingest 到包内 cache/<source_id>.json，更新 sources.json 元数据。
#[tauri::command]
pub async fn source_import(
    mut document: model::Document,
    source_id: String,
    path: String,
    encoding: Option<String>,
    watch: Option<bool>,
    name: Option<String>,
) -> SourceImportResult {
    let encoding = encoding.unwrap_or_else(|| "utf-8-sig".to_string());
    let watch = watch.unwrap_or(true);
    let name = name.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        let sid = source_id.trim().to_string();
        if sid.is_empty() {
            return SourceImportResult::fail("源 ID 不能为空".to_string());
        }
        let tmp = std::env::temp_dir().join(format!("huoban_srcimp_{}", uuid::Uuid::new_v4().simple()));
        if let Err(e) = std::fs::create_dir_all(&tmp) {
            return SourceImportResult::fail(format!("创建临时目录失败: {e}"));
        }
        let cache_path = tmp.join("cache.json");
        let cache_str = cache_path.to_string_lossy().replace('\\', "/");
        let out = match sidecar::call(
            "ingest",
            serde_json::json!({
                "source_id": sid,
                "path": path,
                "encoding": encoding,
                "cache_path": cache_str,
            }),
        ) {
            Ok(v) => v,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return SourceImportResult::fail(format!("数据源解析失败: {e}"));
            }
        };
        let cache_bytes = match std::fs::read(&cache_path) {
            Ok(b) => b,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return SourceImportResult::fail(format!("读取数据缓存失败: {e}"));
            }
        };
        let cache_val: serde_json::Value = serde_json::from_slice(&cache_bytes).unwrap_or(serde_json::Value::Null);
        let columns = cache_val.get("columns").cloned().unwrap_or(serde_json::Value::Null);
        let rows = cache_val.get("rows").cloned().unwrap_or(serde_json::Value::Null);
        let row_count = cache_val.get("row_count").and_then(|x| x.as_u64()).unwrap_or(0);
        let checksum = out
            .get("checksum_sha256")
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string();
        let now = chrono::Local::now().to_rfc3339();
        if let Some(src) = document.sources.sources.iter_mut().find(|s| s.id == sid) {
            if !name.trim().is_empty() {
                src.name = name.trim().to_string();
            }
            src.source_type = "csv".to_string();
            src.path = path.clone();
            src.encoding = encoding.clone();
            src.checksum_sha256 = checksum;
            src.watch = watch;
            src.last_loaded = now;
            src.cache = format!("cache/{sid}.json");
        } else {
            document.sources.sources.push(model::Source {
                id: sid.clone(),
                name: name.trim().to_string(),
                source_type: "csv".to_string(),
                path: path.clone(),
                encoding: encoding.clone(),
                checksum_sha256: checksum,
                watch,
                last_loaded: now,
                cache: format!("cache/{sid}.json"),
            });
        }
        document.extras.insert(format!("cache/{sid}.json"), cache_bytes);
        document.touch();
        let _ = std::fs::remove_dir_all(&tmp);
        SourceImportResult {
            ok: true,
            document: Some(document.clone()),
            data_view: Some(serde_json::json!({
                "source_id": sid,
                "columns": columns,
                "rows": rows,
                "row_count": row_count,
            })),
            error: None,
        }
    })
    .await
    .unwrap_or_else(|e| SourceImportResult::fail(format!("导入线程失败: {e}")))
}

#[derive(Debug, Serialize)]
pub struct TableRefreshResult {
    pub ok: bool,
    pub document: Option<model::Document>,
    pub table: Option<serde_json::Value>,
    pub error: Option<String>,
}

impl TableRefreshResult {
    fn fail(msg: String) -> Self {
        TableRefreshResult {
            ok: false,
            document: None,
            table: None,
            error: Some(msg),
        }
    }
}

/// 运行脚本表格（V4 §17.2）：脚本输出 table JSON → 校验 → 快照写 extras["cache/tables/<block_id>.json"]。
/// 失败时不改文档（保留上次快照，由前端提示「脚本出错，显示上次结果」）。
#[tauri::command]
pub async fn data_refresh_table(
    mut document: model::Document,
    block_id: String,
    source_path: String,
    source_id: String,
    script: String,
) -> TableRefreshResult {
    tauri::async_runtime::spawn_blocking(move || {
        let Some((slide_idx, block_idx)) = document
            .content
            .slides
            .iter()
            .enumerate()
            .find_map(|(si, s)| {
                s.blocks
                    .iter()
                    .position(|b| b.id == block_id && b.block_type == "table")
                    .map(|bi| (si, bi))
            })
        else {
            return TableRefreshResult::fail(format!("找不到表格块：{block_id}"));
        };
        let script_rel = if script.trim().is_empty() {
            document.content.slides[slide_idx].blocks[block_idx]
                .binding
                .as_ref()
                .map(|b| b.script.clone())
                .unwrap_or_default()
        } else {
            script.clone()
        };
        if script_rel.trim().is_empty() {
            return TableRefreshResult::fail("该表格块未绑定脚本".to_string());
        }
        let Some(script_bytes) = document.extras.get(&script_rel).cloned() else {
            return TableRefreshResult::fail(format!("脚本不存在：{script_rel}"));
        };
        let path_trim = source_path.trim();
        if path_trim.is_empty() {
            return TableRefreshResult::fail("数据源没有外部文件（已固化快照或未设置路径），无法运行脚本表格".to_string());
        }
        let tmp = std::env::temp_dir().join(format!("huoban_tbl_{}", uuid::Uuid::new_v4().simple()));
        if let Err(e) = std::fs::create_dir_all(&tmp) {
            return TableRefreshResult::fail(format!("创建临时目录失败: {e}"));
        }
        let script_file = tmp.join("script.py");
        if let Err(e) = std::fs::write(&script_file, &script_bytes) {
            let _ = std::fs::remove_dir_all(&tmp);
            return TableRefreshResult::fail(format!("写入临时脚本失败: {e}"));
        }
        let cache_path = tmp.join("cache.json");
        let out_file = tmp.join("table.json");
        let to_str = |p: &Path| p.to_string_lossy().replace('\\', "/");
        let title = document.content.slides[slide_idx].blocks[block_idx]
            .content
            .get("title")
            .and_then(|t| t.as_str())
            .unwrap_or("")
            .to_string();
        let params = serde_json::json!({
            "producer": "table",
            "source_id": source_id,
            "path": path_trim,
            "encoding": "utf-8-sig",
            "cache_path": to_str(&cache_path),
            "script_rel": to_str(&script_file),
            "output_rel": to_str(&out_file),
            "block_id": block_id,
            "script_name": script_rel,
            "title": if title.is_empty() { document.manifest.title.clone() } else { title },
            "only_if_changed": false,
            "expect_checksum": "",
        });
        let out = match sidecar::call("pipeline", params) {
            Ok(v) => v,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return TableRefreshResult::fail(format!("运行脚本表格失败: {e}"));
            }
        };
        let table = out.get("table").cloned().unwrap_or(serde_json::Value::Null);
        let raw = match std::fs::read(&out_file) {
            Ok(b) => b,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return TableRefreshResult::fail(format!("读取表格输出失败: {e}"));
            }
        };
        let table_rel = format!("cache/tables/{block_id}.json");
        document.extras.insert(table_rel.clone(), raw);
        {
            let blk = &mut document.content.slides[slide_idx].blocks[block_idx];
            if blk.binding.is_none() {
                blk.binding = Some(model::BlockBinding::default());
            }
            if let Some(b) = blk.binding.as_mut() {
                b.script = script_rel.clone();
                b.output = table_rel;
                if b.source.is_empty() {
                    b.source = source_id.clone();
                }
                if b.refresh.is_empty() {
                    b.refresh = "on_source_change".to_string();
                }
            }
            if blk.content.get("mode").and_then(|m| m.as_str()) == Some("static") {
                if let Some(obj) = blk.content.as_object_mut() {
                    obj.insert("mode".to_string(), serde_json::json!("source"));
                }
            }
        }
        let checksum = out
            .get("ingest")
            .and_then(|i| i.get("checksum_sha256"))
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string();
        let now = chrono::Local::now().to_rfc3339();
        if let Some(src) = document.sources.sources.iter_mut().find(|s| s.id == source_id) {
            src.path = path_trim.to_string();
            src.checksum_sha256 = checksum;
            src.last_loaded = now;
            src.watch = true;
        }
        if let Ok(cache_bytes) = std::fs::read(&cache_path) {
            document.extras.insert(format!("cache/{source_id}.json"), cache_bytes);
        }
        document.touch();
        let _ = std::fs::remove_dir_all(&tmp);
        TableRefreshResult {
            ok: true,
            document: Some(document.clone()),
            table: Some(table),
            error: None,
        }
    })
    .await
    .unwrap_or_else(|e| TableRefreshResult::fail(format!("表格刷新线程失败: {e}")))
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

// ---------- U5 导出中心 / 双屏演讲者视图 ----------

#[derive(Debug, serde::Deserialize)]
pub struct ExportFile {
    pub path: String,
    pub data_b64: String,
}

#[derive(Debug, Serialize)]
pub struct SaveFilesResult {
    pub ok: bool,
    pub count: usize,
    pub bytes: u64,
    pub dir: String,
    pub error: Option<String>,
}

fn decode_b64(s: &str) -> Result<Vec<u8>, String> {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let clean: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace() && *b != b'=').collect();
    if clean.len() % 4 == 1 {
        return Err("非法 base64 长度".into());
    }
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let mut acc: u32 = 0;
        let mut bits = 0;
        for &b in chunk {
            let idx = TABLE.iter().position(|&x| x == b).ok_or("非法 base64 字符")? as u32;
            acc = (acc << 6) | idx;
            bits += 6;
        }
        let nbytes = chunk.len() - 1;
        for i in (0..nbytes).rev() {
            out.push(((acc >> (6 * (nbytes - 1 - i))) & 0xFF) as u8);
        }
        let _ = bits;
    }
    Ok(out)
}

/// U5 PNG 导出：前端把每页栅格化为 PNG base64，Rust 落盘到所选文件夹。
#[tauri::command]
pub async fn save_files(dir: String, files: Vec<ExportFile>) -> SaveFilesResult {
    let dir_for_result = dir.clone();
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<SaveFilesResult, String> {
        let dir_p = PathBuf::from(&dir);
        std::fs::create_dir_all(&dir_p).map_err(|e| format!("创建输出文件夹失败: {e}"))?;
        let mut bytes = 0u64;
        for f in &files {
            let data = decode_b64(&f.data_b64)?;
            let path = Path::new(&f.path);
            if path.is_absolute() {
                std::fs::write(path, &data).map_err(|e| format!("写入失败 {}: {e}", f.path))?;
            } else {
                std::fs::write(dir_p.join(path), &data).map_err(|e| format!("写入失败 {}: {e}", f.path))?;
            }
            bytes += data.len() as u64;
        }
        Ok(SaveFilesResult { ok: true, count: files.len(), bytes, dir, error: None })
    })
    .await;
    match result {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => SaveFilesResult { ok: false, count: 0, bytes: 0, dir: dir_for_result.clone(), error: Some(e) },
        Err(e) => SaveFilesResult { ok: false, count: 0, bytes: 0, dir: dir_for_result, error: Some(e.to_string()) },
    }
}

#[tauri::command]
pub fn reveal_path(path: String) -> serde_json::Value {
    let p = PathBuf::from(&path);
    let is_dir = p.is_dir();
    let target = if is_dir { p.clone() } else { p.parent().unwrap_or(Path::new(".")).to_path_buf() };
    let res = if cfg!(windows) {
        let mut cmd = std::process::Command::new("explorer");
        if is_dir {
            cmd.arg(&target);
        } else {
            cmd.arg(format!("/select,\"{}\"", path.replace('/', "\\")));
        }
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    } else {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string())
    };
    match res {
        Ok(()) => serde_json::json!({ "ok": true }),
        Err(e) => serde_json::json!({ "ok": false, "error": e }),
    }
}

#[tauri::command]
pub fn display_info(app: AppHandle) -> serde_json::Value {
    use tauri::Manager;
    let count = app
        .get_webview_window("main")
        .and_then(|w| w.available_monitors().ok())
        .map(|m| m.len())
        .unwrap_or(1);
    serde_json::json!({ "count": count, "extended": count >= 2 })
}

/// U5 演讲者视图：多屏时在副屏建第二个窗口；单屏或创建失败时返回失败，前端回退单屏 HUD。
#[tauri::command]
pub fn presenter_open(app: AppHandle) -> serde_json::Value {
    use tauri::Manager;
    let main = app.get_webview_window("main");
    let monitors = main.as_ref().and_then(|w| w.available_monitors().ok()).unwrap_or_default();
    let count = monitors.len();
    if count < 2 {
        return serde_json::json!({ "ok": false, "reason": "未检测到第二显示器", "count": count });
    }
    if let Some(win) = app.get_webview_window("presenter") {
        let _ = win.set_focus();
        return serde_json::json!({ "ok": true, "reused": true, "count": count });
    }
    let scale = main.as_ref().and_then(|w| w.scale_factor().ok()).unwrap_or(1.0);
    let mon = &monitors[1];
    let x = mon.position().x as f64 / scale;
    let y = mon.position().y as f64 / scale;
    let w = mon.size().width as f64 / scale;
    let h = mon.size().height as f64 / scale;
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        "presenter",
        tauri::WebviewUrl::App("presenter.html".into()),
    )
    .title("活板 · 演讲者视图")
    .inner_size(w.max(640.0), h.max(480.0))
    .position(x, y)
    .resizable(true);
    match builder.build() {
        Ok(_) => serde_json::json!({ "ok": true, "reused": false, "count": count }),
        Err(e) => serde_json::json!({ "ok": false, "reason": format!("创建演讲者窗口失败: {e}"), "count": count }),
    }
}

#[tauri::command]
pub fn presenter_update(app: AppHandle, payload: serde_json::Value) -> serde_json::Value {
    let _ = app.emit("hb-presenter-state", payload);
    serde_json::json!({ "ok": true })
}

#[tauri::command]
pub fn presenter_close(app: AppHandle) -> serde_json::Value {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window("presenter") {
        let _ = win.close();
    }
    serde_json::json!({ "ok": true })
}
