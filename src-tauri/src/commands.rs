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
    chart_options: Option<serde_json::Value>,
    value_columns: Option<Vec<String>>,
    inline_cache_json: Option<String>,
) -> DataRefreshResult {
    let only_if_changed = only_if_changed.unwrap_or(false);
    let script = script.unwrap_or_default();
    emit_progress(&app, "start", "正在运行数据管线（解析数据 → 生成图表 → 整理数据视图）…");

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
            chart_options,
            value_columns,
            inline_cache_json,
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
    chart_options: Option<serde_json::Value>,
    value_columns: Option<Vec<String>>,
    inline_cache_json: Option<String>,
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
    if let Some(opts) = chart_options {
        params["options"] = opts;
    }
    if let Some(cols) = value_columns {
        params["value_columns"] = serde_json::json!(cols);
    }
    // v0.0.3：内嵌数据表直接传 cache JSON，sidecar 跳过文件 ingest
    if let Some(cache_json) = inline_cache_json {
        params["cache_json"] = serde_json::json!(cache_json);
    }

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
        let lower_src = source_path.to_lowercase();
        let ptype = if lower_src.ends_with(".xlsx") {
            "xlsx"
        } else if lower_src.ends_with(".json") {
            "json"
        } else {
            "csv"
        };
        document.sources.sources.push(model::Source {
            id: source_id.to_string(),
            name: String::new(),
            variable: String::new(),
            source_type: ptype.to_string(),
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
        let lower_path = path.to_lowercase();
        let stype = if lower_path.ends_with(".xlsx") {
            "xlsx"
        } else if lower_path.ends_with(".json") {
            "json"
        } else {
            "csv"
        };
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
            src.source_type = stype.to_string();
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
                variable: String::new(),
                source_type: stype.to_string(),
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

// ---------- W8：无头 PDF 直出（WebView2 PrintToPdf，失败由前端回退 window.print） ----------

/// 调用 WebView2 的 `ICoreWebView2_7::PrintToPdf`，按当前文档的 `@media print` 规则
/// （仅 `#print-root` 可见）直接写出 PDF 文件。仅 Windows 实现；其他平台返回错误让前端回退。
#[tauri::command]
pub async fn export_pdf_headless(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<serde_json::Value, String> {
    #[cfg(windows)]
    {
        use std::sync::mpsc;
        use std::time::Duration;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            ICoreWebView2PrintSettings, ICoreWebView2_7,
        };
        use webview2_com::PrintToPdfCompletedHandler;
        use windows::core::{Interface, HSTRING};

        let target = path.clone();
        let (tx, rx) = mpsc::channel::<Result<(), String>>();
        let tx_start = tx.clone();
        window
            .with_webview(move |webview| {
                let start = (|| -> Result<(), String> {
                    let controller = webview.controller();
                    let core = unsafe { controller.CoreWebView2() }
                        .map_err(|e| format!("WebView2 未就绪：{e}"))?;
                    let wv: ICoreWebView2_7 = core
                        .cast()
                        .map_err(|e| format!("WebView2 版本不支持 PrintToPdf：{e}"))?;
                    let tx_done = tx_start.clone();
                    let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                        let r = if hr.is_ok() && ok {
                            Ok(())
                        } else {
                            Err(format!("WebView2 打印失败：{hr:?}"))
                        };
                        let _ = tx_done.send(r);
                        Ok(())
                    }));
                    let hpath = HSTRING::from(target.as_str());
                    unsafe {
                        wv.PrintToPdf(
                            &hpath,
                            None::<&ICoreWebView2PrintSettings>,
                            &handler,
                        )
                    }
                    .map_err(|e| format!("启动无头打印失败：{e}"))
                })();
                if let Err(e) = start {
                    let _ = tx_start.send(Err(e));
                }
            })
            .map_err(|e| format!("访问窗口失败：{e}"))?;

        match rx.recv_timeout(Duration::from_secs(60)) {
            Ok(Ok(())) => {
                let bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                if bytes == 0 {
                    return Err("无头打印完成但未生成文件".into());
                }
                Ok(serde_json::json!({
                    "ok": true,
                    "path": path,
                    "bytes": bytes,
                    "engine": "webview2-print-to-pdf",
                }))
            }
            Ok(Err(e)) => Err(e),
            Err(_) => Err("无头打印超时（60s）".into()),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (window, path);
        Err("当前平台暂不支持无头 PDF".into())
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
        let _ = win.show();
        let _ = win.unminimize();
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

/// 副窗自关入口：由 presenter.html 主动调用，走 Rust 主窗句柄销毁，绕开 WebView2 拒绝 window.close()
#[tauri::command]
pub fn presenter_self_close(app: AppHandle) -> serde_json::Value {
    destroy_presenter(&app, "self_close")
}

/// 销毁演讲者窗口（统一实现，destroy 失败回退 close）
pub fn destroy_presenter(app: &AppHandle, reason: &str) -> serde_json::Value {
    use tauri::Manager;
    let _ = app.emit("hb-presenter-exit", serde_json::json!({ "reason": reason }));
    if let Some(win) = app.get_webview_window("presenter") {
        match win.destroy() {
            Ok(()) => serde_json::json!({ "ok": true }),
            Err(e) => match win.close() {
                Ok(()) => serde_json::json!({ "ok": true, "fallback_close": true }),
                Err(ce) => serde_json::json!({ "ok": false, "error": format!("销毁演讲者窗口失败: {e}; close 失败: {ce}") }),
            },
        }
    } else {
        serde_json::json!({ "ok": true })
    }
}

#[tauri::command]
pub fn presenter_close(app: AppHandle) -> serde_json::Value {
    destroy_presenter(&app, "close")
}


// ---------- V5.1 R2：多窗口注册表 / 在其他窗口打开 / 合并文档 ----------

use std::sync::{Mutex, OnceLock};

static WINDOW_REG: OnceLock<Mutex<Vec<serde_json::Value>>> = OnceLock::new();
fn window_reg() -> &'static Mutex<Vec<serde_json::Value>> {
    WINDOW_REG.get_or_init(|| Mutex::new(Vec::new()))
}

#[tauri::command]
pub fn window_register(label: String, path: String, title: String) -> serde_json::Value {
    let mut list = window_reg().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(item) = list.iter_mut().find(|x| x.get("label").and_then(|v| v.as_str()) == Some(label.as_str())) {
        if let Some(o) = item.as_object_mut() {
            o.insert("path".into(), serde_json::json!(path));
            o.insert("title".into(), serde_json::json!(title));
        }
    } else {
        list.push(serde_json::json!({ "label": label, "path": path, "title": title }));
    }
    serde_json::json!({ "ok": true })
}

#[tauri::command]
pub fn window_unregister(label: String) -> serde_json::Value {
    let mut list = window_reg().lock().unwrap_or_else(|e| e.into_inner());
    list.retain(|x| x.get("label").and_then(|v| v.as_str()) != Some(label.as_str()));
    serde_json::json!({ "ok": true })
}

#[tauri::command]
pub fn window_list(exclude: String) -> serde_json::Value {
    let list = window_reg().lock().unwrap_or_else(|e| e.into_inner());
    let out: Vec<serde_json::Value> = list
        .iter()
        .filter(|x| x.get("label").and_then(|v| v.as_str()) != Some(exclude.as_str()))
        .cloned()
        .collect();
    serde_json::json!({ "ok": true, "windows": out })
}

#[tauri::command]
pub fn window_boot_doc(label: String) -> serde_json::Value {
    let mut list = window_reg().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(item) = list.iter_mut().find(|x| x.get("label").and_then(|v| v.as_str()) == Some(label.as_str())) {
        let pending = item.get("pendingPath").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if let Some(o) = item.as_object_mut() {
            o.remove("pendingPath");
        }
        return serde_json::json!({ "ok": true, "path": pending });
    }
    serde_json::json!({ "ok": true, "path": "" })
}

#[tauri::command]
pub fn window_send_doc(app: AppHandle, target_label: String, payload: serde_json::Value) -> serde_json::Value {
    use tauri::Emitter;
    match app.emit_to(target_label.as_str(), "hb-open-doc", payload) {
        Ok(()) => serde_json::json!({ "ok": true }),
        Err(e) => serde_json::json!({ "ok": false, "error": format!("发送文档失败: {e}") }),
    }
}

#[tauri::command]
pub fn window_focus(target_label: String, app: AppHandle) -> serde_json::Value {
    use tauri::Manager;
    if let Some(win) = app.get_webview_window(&target_label) {
        let _ = win.unminimize();
        let _ = win.set_focus();
        serde_json::json!({ "ok": true })
    } else {
        serde_json::json!({ "ok": false, "error": "窗口不存在" })
    }
}

#[tauri::command]
pub fn doc_open_window(app: AppHandle, path: String) -> serde_json::Value {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(1);
    let label = format!("doc-win-{}", SEQ.fetch_add(1, Ordering::SeqCst));
    {
        let mut list = window_reg().lock().unwrap_or_else(|e| e.into_inner());
        list.push(serde_json::json!({
            "label": label, "path": path, "title": "",
            "pendingPath": path,
        }));
    }
    let builder = tauri::WebviewWindowBuilder::new(
        &app,
        &label,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("活板")
    .inner_size(1440.0, 900.0);
    match builder.build() {
        Ok(_) => serde_json::json!({ "ok": true, "label": label }),
        Err(e) => {
            let mut list = window_reg().lock().unwrap_or_else(|e| e.into_inner());
            list.retain(|x| x.get("label").and_then(|v| v.as_str()) != Some(label.as_str()));
            serde_json::json!({ "ok": false, "error": format!("新建窗口失败: {e}") })
        }
    }
}

// ---------- U6：自绘标题栏开关与窗口控制（仅主窗口） ----------

use std::sync::atomic::{AtomicBool, Ordering};
static CUSTOM_TITLEBAR: AtomicBool = AtomicBool::new(false);

/// 开启自绘标题栏时去掉系统装饰；关闭时恢复。（可选实验特性，失败由前端回退）
#[tauri::command]
pub fn set_custom_titlebar(app: AppHandle, enabled: bool) -> serde_json::Value {
    use tauri::Manager;
    let Some(win) = app.get_webview_window("main") else {
        return serde_json::json!({ "ok": false, "error": "主窗口不存在" });
    };
    match win.set_decorations(!enabled) {
        Ok(()) => {
            CUSTOM_TITLEBAR.store(enabled, Ordering::Relaxed);
            serde_json::json!({ "ok": true, "custom": enabled })
        }
        Err(e) => serde_json::json!({ "ok": false, "error": format!("切换标题栏失败: {e}") }),
    }
}

/// 演示全屏：用 Tauri 原生全屏替代 WebView2 HTML Fullscreen，
/// 避免按 Esc 退出后系统最小化/最大化/关闭窗格不恢复。
#[tauri::command]
pub fn present_fullscreen(app: AppHandle, enabled: bool) -> serde_json::Value {
    use tauri::Manager;
    let Some(win) = app.get_webview_window("main") else {
        return serde_json::json!({ "ok": false, "error": "主窗口不存在" });
    };
    match win.set_fullscreen(enabled) {
        Ok(()) => {
            if !enabled {
                let _ = win.set_decorations(!CUSTOM_TITLEBAR.load(Ordering::Relaxed));
            }
            serde_json::json!({ "ok": true, "fullscreen": enabled })
        }
        Err(e) => serde_json::json!({ "ok": false, "error": format!("切换演示全屏失败: {e}") }),
    }
}

#[tauri::command]
pub fn win_minimize(app: AppHandle) -> serde_json::Value {
    use tauri::Manager;
    let Some(win) = app.get_webview_window("main") else {
        return serde_json::json!({ "ok": false, "error": "主窗口不存在" });
    };
    match win.minimize() {
        Ok(()) => serde_json::json!({ "ok": true }),
        Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
pub fn win_toggle_maximize(app: AppHandle) -> serde_json::Value {
    use tauri::Manager;
    let Some(win) = app.get_webview_window("main") else {
        return serde_json::json!({ "ok": false, "error": "主窗口不存在" });
    };
    let maximized = win.is_maximized().unwrap_or(false);
    let res = if maximized { win.unmaximize() } else { win.maximize() };
    match res {
        Ok(()) => serde_json::json!({ "ok": true, "maximized": !maximized }),
        Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
    }
}

#[tauri::command]
pub fn win_close(app: AppHandle) -> serde_json::Value {
    use tauri::Manager;
    let Some(win) = app.get_webview_window("main") else {
        return serde_json::json!({ "ok": false, "error": "主窗口不存在" });
    };
    match win.close() {
        Ok(()) => serde_json::json!({ "ok": true }),
        Err(e) => serde_json::json!({ "ok": false, "error": e.to_string() }),
    }
}

// ---------- U7a：参考文献文件读取 / Zotero 本机 API（实验） ----------

/// 读取 Better BibTeX 导出的 CSL JSON 文本（≤ 20 MB，去 BOM，返回 mtime 供「同步」判断变化）。
#[tauri::command]
pub fn read_refs_file(path: String) -> serde_json::Value {
    const MAX_BYTES: u64 = 20 * 1024 * 1024;
    let p = PathBuf::from(&path);
    let meta = match std::fs::metadata(&p) {
        Ok(m) => m,
        Err(e) => return serde_json::json!({ "ok": false, "error": format!("读取失败：{e}") }),
    };
    if meta.len() > MAX_BYTES {
        return serde_json::json!({
            "ok": false,
            "error": format!("文件过大（{} KB，上限 20 MB）", meta.len() / 1024)
        });
    }
    match std::fs::read(&p) {
        Ok(bytes) => {
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            let text = String::from_utf8_lossy(&bytes)
                .trim_start_matches('\u{feff}')
                .to_string();
            serde_json::json!({
                "ok": true,
                "path": path,
                "text": text,
                "size": bytes.len(),
                "mtime_ms": mtime_ms
            })
        }
        Err(e) => serde_json::json!({ "ok": false, "error": format!("读取失败：{e}") }),
    }
}

fn zotero_type_map(t: &str) -> &'static str {
    match t {
        "journalArticle" => "article-journal",
        "magazineArticle" => "article-magazine",
        "newspaperArticle" => "article-newspaper",
        "book" => "book",
        "bookSection" => "chapter",
        "conferencePaper" => "paper-conference",
        "thesis" => "thesis",
        "report" => "report",
        "webpage" | "blogPost" | "forumPost" => "webpage",
        "preprint" => "preprint",
        "patent" => "patent",
        "manuscript" => "manuscript",
        _ => "document",
    }
}

fn parse_date_parts(s: &str) -> Option<serde_json::Value> {
    let mut nums: Vec<i64> = Vec::new();
    let mut cur = String::new();
    for ch in s.chars() {
        if ch.is_ascii_digit() {
            cur.push(ch);
        } else if !cur.is_empty() {
            if let Ok(n) = cur.parse::<i64>() {
                nums.push(n);
            }
            cur.clear();
            if nums.len() >= 3 {
                break;
            }
        }
    }
    if !cur.is_empty() {
        if let Ok(n) = cur.parse::<i64>() {
            nums.push(n);
        }
    }
    if nums.is_empty() {
        return None;
    }
    // 优先取 4 位年份（比如 "May 2020" 只有 2020，也兼容 "2020-05-12"）
    let year_idx = nums.iter().position(|n| *n >= 1000 && *n <= 9999).unwrap_or(0);
    let mut parts = vec![nums[year_idx]];
    for n in nums.iter().skip(year_idx + 1).take(2) {
        parts.push(*n);
    }
    Some(serde_json::json!({ "date-parts": [parts] }))
}

/// Zotero 7 本机只读 API 单项 → CSL-JSON 最小字段映射（跳过附件/笔记/批注）。
pub fn map_zotero_item(v: &serde_json::Value) -> Option<serde_json::Value> {
    let data = v.get("data")?;
    let item_type = data.get("itemType").and_then(|x| x.as_str()).unwrap_or("");
    if matches!(item_type, "attachment" | "note" | "annotation") {
        return None;
    }
    let title = data.get("title").and_then(|x| x.as_str()).unwrap_or("").trim();
    if title.is_empty() {
        return None;
    }
    let key = data
        .get("key")
        .or_else(|| v.get("key"))
        .and_then(|x| x.as_str())
        .unwrap_or("");
    if key.is_empty() {
        return None;
    }
    let mut out = serde_json::Map::new();
    let citation_key = data
        .get("citationKey")
        .and_then(|x| x.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(key);
    out.insert("id".into(), serde_json::json!(key));
    out.insert("citation-key".into(), serde_json::json!(citation_key));
    out.insert("type".into(), serde_json::json!(zotero_type_map(item_type)));
    out.insert("title".into(), serde_json::json!(title));

    // creators → author（优先 author，否则全部）
    if let Some(creators) = data.get("creators").and_then(|x| x.as_array()) {
        let pick = |only_author: bool| -> Vec<serde_json::Value> {
            creators
                .iter()
                .filter(|c| !only_author || c.get("creatorType").and_then(|x| x.as_str()) == Some("author"))
                .filter_map(|c| {
                    let name = c.get("name").and_then(|x| x.as_str()).unwrap_or("").trim();
                    if !name.is_empty() {
                        return Some(serde_json::json!({ "literal": name }));
                    }
                    let family = c.get("lastName").and_then(|x| x.as_str()).unwrap_or("").trim();
                    let given = c.get("firstName").and_then(|x| x.as_str()).unwrap_or("").trim();
                    if family.is_empty() && given.is_empty() {
                        None
                    } else {
                        Some(serde_json::json!({ "family": family, "given": given }))
                    }
                })
                .collect()
        };
        let authors = pick(true);
        let list = if authors.is_empty() { pick(false) } else { authors };
        if !list.is_empty() {
            out.insert("author".into(), serde_json::Value::Array(list));
        }
    }
    if let Some(date) = data.get("date").and_then(|x| x.as_str()) {
        if let Some(issued) = parse_date_parts(date) {
            out.insert("issued".into(), issued);
        }
    }
    let copy = |from: &str, to: &str, out: &mut serde_json::Map<String, serde_json::Value>| {
        if let Some(s) = data.get(from).and_then(|x| x.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty()) {
            out.insert(to.to_string(), serde_json::json!(s));
        }
    };
    copy("publicationTitle", "container-title", &mut out);
    copy("volume", "volume", &mut out);
    copy("issue", "issue", &mut out);
    copy("pages", "page", &mut out);
    copy("DOI", "DOI", &mut out);
    copy("publisher", "publisher", &mut out);
    copy("place", "publisher-place", &mut out);
    copy("university", "publisher", &mut out);
    copy("reportNumber", "number", &mut out);
    copy("url", "URL", &mut out);
    copy("proceedingsTitle", "container-title", &mut out);
    copy("reponame", "archive", &mut out);
    Some(serde_json::Value::Object(out))
}

fn decode_chunked_bytes(body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut rest = body;
    loop {
        let Some(pos) = rest.windows(2).position(|w| w == b"\r\n") else { break };
        let size_line = String::from_utf8_lossy(&rest[..pos]);
        let size = usize::from_str_radix(size_line.split(';').next().unwrap_or("").trim(), 16).unwrap_or(0);
        if size == 0 {
            break;
        }
        let start = pos + 2;
        if rest.len() < start + size {
            break;
        }
        out.extend_from_slice(&rest[start..start + size]);
        let after = &rest[start + size..];
        rest = if after.starts_with(b"\r\n") { &after[2..] } else { after };
    }
    out
}

fn http_get_loopback(port: u16, path: &str) -> Result<(u16, String), String> {
    use std::io::{Read, Write};
    use std::net::{SocketAddr, TcpStream};
    use std::time::Duration;
    let addr: SocketAddr = ([127, 0, 0, 1], port).into();
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_millis(800))
        .map_err(|e| format!("无法连接 127.0.0.1:{port}：{e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(6)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(4)));
    let req = format!(
        "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nAccept: application/json\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("发送请求失败：{e}"))?;
    let mut buf = Vec::new();
    stream
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取响应失败：{e}"))?;
    let Some(split) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
        return Err("响应格式无效：缺少头部结束行".to_string());
    };
    let head = String::from_utf8_lossy(&buf[..split]).to_string();
    let status: u16 = head
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let chunked = head
        .lines()
        .any(|l| l.to_ascii_lowercase().starts_with("transfer-encoding:") && l.to_ascii_lowercase().contains("chunked"));
    let body = &buf[split + 4..];
    let body_bytes = if chunked { decode_chunked_bytes(body) } else { body.to_vec() };
    Ok((status, String::from_utf8_lossy(&body_bytes).to_string()))
}

/// U7a 档 2（实验性）：从 Zotero 7 本机只读 API 分页拉取（127.0.0.1:23119），最小字段映射。
/// 失败由前端回退到 Better BibTeX 导出文件。
#[tauri::command]
pub fn zotero_local_fetch() -> serde_json::Value {
    let mut all: Vec<serde_json::Value> = Vec::new();
    let mut start = 0usize;
    for _page in 0..10 {
        let path = format!("/api/users/0/items?limit=100&start={start}");
        let (status, body) = match http_get_loopback(23119, &path) {
            Ok(v) => v,
            Err(e) => {
                return serde_json::json!({
                    "ok": false,
                    "error": format!("{e}（需在 Zotero 7 设置→高级 中允许本机 API）")
                })
            }
        };
        if status != 200 {
            return serde_json::json!({
                "ok": false,
                "error": format!("Zotero 本机 API 返回 HTTP {status}（请确认 Zotero 7 已启动并允许本机 API）")
            });
        }
        let arr: Vec<serde_json::Value> = match serde_json::from_str(&body) {
            Ok(v) => v,
            Err(e) => {
                return serde_json::json!({ "ok": false, "error": format!("解析 Zotero 响应失败：{e}") })
            }
        };
        let got = arr.len();
        for it in arr {
            if let Some(mapped) = map_zotero_item(&it) {
                all.push(mapped);
            }
        }
        if got < 100 {
            break;
        }
        start += 100;
    }
    serde_json::json!({ "ok": true, "items": all, "total": all.len() })
}

// ---------- U7b/U7c：文档导入（sidecar 近似还原 + 降级报告） ----------

fn base64_decode(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in s.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    out
}

/// 把 sidecar 返回的 doc.extras_b64（{name: base64}）转成前端约定 extras（{name: byte[]}）。
pub fn convert_import_doc(mut doc: serde_json::Value) -> serde_json::Value {
    let map_opt = doc.get("extras_b64").and_then(|x| x.as_object()).cloned();
    if let Some(map) = map_opt {
        let mut extras = serde_json::Map::new();
        for (name, b64) in map {
            let bytes = b64.as_str().map(base64_decode).unwrap_or_default();
            let arr: Vec<serde_json::Value> = bytes.into_iter().map(|b| serde_json::Value::from(b as u64)).collect();
            extras.insert(name, serde_json::Value::Array(arr));
        }
        if let Some(obj) = doc.as_object_mut() {
            obj.remove("extras_b64");
            obj.entry("extras").or_insert(serde_json::Value::Object(extras));
        }
    }
    doc
}

/// 导入 PPTX / DOCX（kind: "pptx" | "docx"）：Rust 调 sidecar importer，返回新文档对象 + 降级报告。
#[tauri::command]
pub async fn import_document(path: String, kind: String) -> serde_json::Value {
    let result = tauri::async_runtime::spawn_blocking(move || {
        let params = serde_json::json!({ "path": path, "kind": kind });
        sidecar::call("import_document", params)
    })
    .await;
    match result {
        Ok(Ok(v)) => {
            let doc = convert_import_doc(v.get("doc").cloned().unwrap_or(serde_json::Value::Null));
            serde_json::json!({
                "ok": true,
                "document": doc,
                "report": v.get("report").cloned().unwrap_or(serde_json::Value::Null)
            })
        }
        Ok(Err(e)) => serde_json::json!({ "ok": false, "error": e }),
        Err(e) => serde_json::json!({ "ok": false, "error": format!("导入线程失败：{e}") }),
    }
}

// ---------- #12：统一内容来源——通用内容脚本 ----------

#[derive(Debug, Serialize)]
pub struct ContentScriptResult {
    pub ok: bool,
    pub document: Option<model::Document>,
    pub output: String,
    pub error: Option<String>,
}

impl ContentScriptResult {
    fn fail(msg: String) -> Self {
        ContentScriptResult { ok: false, document: None, output: String::new(), error: Some(msg) }
    }
}

/// 判断 Python 关键字（内嵌表变量名不可用）
fn is_py_keyword(s: &str) -> bool {
    matches!(s,
        "False" | "None" | "True" | "and" | "as" | "assert" | "async" | "await" | "break" | "class"
        | "continue" | "def" | "del" | "elif" | "else" | "except" | "finally" | "for" | "from"
        | "global" | "if" | "import" | "in" | "is" | "lambda" | "nonlocal" | "not" | "or" | "pass"
        | "raise" | "return" | "try" | "while" | "with" | "yield")
}

/// 校验/补齐内嵌表变量名：合法且去重；非法或重复按顺序回退 dfN
fn inline_var_for(src: &model::Source, seq: usize, used: &mut std::collections::HashSet<String>) -> String {
    let candidate = src.variable.trim();
    let valid = !candidate.is_empty()
        && candidate.chars().next().map(|c| c.is_ascii_alphabetic() || c == '_').unwrap_or(false)
        && candidate.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        && !is_py_keyword(candidate);
    if valid && !used.contains(candidate) {
        used.insert(candidate.to_string());
        return candidate.to_string();
    }
    let mut n = seq.max(1);
    let mut name = format!("df{n}");
    while used.contains(&name) {
        n += 1;
        name = format!("df{n}");
    }
    used.insert(name.clone());
    name
}

/// 执行脚本驱动块的内容脚本：脚本产物原样写入 extras[output]，文本/图片/表格各自解析。
/// 无数据源要求：可选传 source_id / source_path，脚本可读 HUOBAN_INPUT（无源时为空 JSON）。
/// 块勾选「使用内置数据表」时，把文档内嵌表（type=inline）按变量名传入运行时（pandas.read_csv）。
#[tauri::command]
pub async fn run_content_script(
    mut document: model::Document,
    block_id: String,
    script: String,
    output: String,
    source_id: String,
    _source_path: String,
) -> ContentScriptResult {
    tauri::async_runtime::spawn_blocking(move || {
        let (script_rel, block_type, use_inline) = {
            let mut found = None;
            for s in &document.content.slides {
                if let Some(b) = s.blocks.iter().find(|b| b.id == block_id) {
                    let sc = if script.trim().is_empty() {
                        b.content.get("source").and_then(|v| v.get("script")).and_then(|v| v.as_str()).unwrap_or("").to_string()
                    } else { script.clone() };
                    let inline = b.content.get("source").and_then(|v| v.get("useInline")).and_then(|v| v.as_bool()).unwrap_or(false);
                    found = Some((sc, b.block_type.clone(), inline));
                    break;
                }
            }
            match found { Some(v) => v, None => return ContentScriptResult::fail(format!("找不到块：{block_id}")) }
        };
        if script_rel.trim().is_empty() {
            return ContentScriptResult::fail("该块未绑定内容脚本".to_string());
        }
        let Some(script_bytes) = document.extras.get(&script_rel).cloned() else {
            return ContentScriptResult::fail(format!("脚本不存在：{script_rel}"));
        };
        let tmp = std::env::temp_dir().join(format!("huoban_content_{}", uuid::Uuid::new_v4().simple()));
        if let Err(e) = std::fs::create_dir_all(&tmp) {
            return ContentScriptResult::fail(format!("创建临时目录失败：{e}"));
        }
        let script_file = tmp.join("script.py");
        if let Err(e) = std::fs::write(&script_file, &script_bytes) {
            let _ = std::fs::remove_dir_all(&tmp);
            return ContentScriptResult::fail(format!("写入临时脚本失败：{e}"));
        }
        let out_file = tmp.join("output.txt");
        let mut cache_path = String::new();
        // 可选数据源：找到对应 cache JSON 作为 HUOBAN_INPUT
        if !source_id.trim().is_empty() {
            let rel = format!("cache/{source_id}.json");
            if let Some(bytes) = document.extras.get(&rel).cloned() {
                let p = tmp.join("input.json");
                if std::fs::write(&p, bytes).is_ok() {
                    cache_path = p.to_string_lossy().replace('\\', "/");
                }
            }
        }
        // 使用内置数据表：把全部内嵌表缓存复制到临时目录，按变量名交给 sidecar 读取
        let mut inline_tables: Vec<serde_json::Value> = Vec::new();
        if use_inline {
            let mut used: std::collections::HashSet<String> = std::collections::HashSet::new();
            for (i, src) in document.sources.sources.iter().enumerate() {
                if src.source_type != "inline" {
                    continue;
                }
                let var = inline_var_for(src, i + 1, &mut used);
                let rel = if src.cache.trim().is_empty() {
                    format!("cache/{}.json", src.id)
                } else {
                    src.cache.trim().to_string()
                };
                if let Some(bytes) = document.extras.get(&rel).cloned() {
                    let p = tmp.join(format!("inline_{var}.json"));
                    if std::fs::write(&p, bytes).is_ok() {
                        inline_tables.push(serde_json::json!({
                            "var": var,
                            "json_path": p.to_string_lossy().replace('\\', "/"),
                        }));
                    }
                }
            }
        }
        let params = serde_json::json!({
            "script_rel": script_file.to_string_lossy().replace('\\', "/"),
            "output_rel": out_file.to_string_lossy().replace('\\', "/"),
            "cache_path": cache_path,
            "block_type": block_type,
            "block_id": block_id,
            "script_name": script_rel,
            "inline_tables": inline_tables,
        });
        let out = match sidecar::call("run_content", params) {
            Ok(v) => v,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return ContentScriptResult::fail(format!("运行内容脚本失败：{e}"));
            }
        };
        let raw = match std::fs::read(&out_file) {
            Ok(b) => b,
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                return ContentScriptResult::fail(format!("读取脚本产物失败：{e}"));
            }
        };
        let out_rel = if output.trim().is_empty() {
            format!("cache/script-output/{}-{}.json", block_type, block_id)
        } else { output.trim().to_string() };
        document.extras.insert(out_rel.clone(), raw);
        // 同步 content.source.output
        for s in document.content.slides.iter_mut() {
            if let Some(b) = s.blocks.iter_mut().find(|b| b.id == block_id) {
                if let Some(obj) = b.content.as_object_mut() {
                    let mut src = obj.get("source").cloned().unwrap_or(serde_json::json!({}));
                    if let Some(m) = src.as_object_mut() {
                        m.insert("output".to_string(), serde_json::json!(out_rel));
                    }
                    obj.insert("source".to_string(), src);
                }
                break;
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
        ContentScriptResult { ok: out.get("ok").and_then(|v| v.as_bool()).unwrap_or(true), document: Some(document), output: out_rel, error: None }
    })
    .await
    .unwrap_or_else(|e| ContentScriptResult::fail(format!("执行线程失败：{e}")))
}

// ---------- #15：字体子集嵌入 ----------

#[derive(Debug, Serialize)]
pub struct FontSubsetResult {
    pub ok: bool,
    pub ttf_base64: String,
    pub orig_bytes: u64,
    pub subset_bytes: u64,
    pub error: Option<String>,
}

#[tauri::command]
pub async fn font_subset(font_path: String, text: String, extra_chars: String) -> FontSubsetResult {
    tauri::async_runtime::spawn_blocking(move || {
        let params = serde_json::json!({
            "font_path": font_path,
            "text": text,
            "extra_chars": extra_chars,
        });
        match sidecar::call("font_subset", params) {
            Ok(v) if v.get("ok").and_then(|b| b.as_bool()).unwrap_or(false) => FontSubsetResult {
                ok: true,
                ttf_base64: v.get("ttf_b64").and_then(|s| s.as_str()).unwrap_or("").to_string(),
                orig_bytes: v.get("orig_bytes").and_then(|n| n.as_u64()).unwrap_or(0),
                subset_bytes: v.get("subset_bytes").and_then(|n| n.as_u64()).unwrap_or(0),
                error: None,
            },
            Ok(v) => FontSubsetResult {
                ok: false, ttf_base64: String::new(), orig_bytes: 0, subset_bytes: 0,
                error: Some(v.get("error").map(|e| e.to_string()).unwrap_or_else(|| "子集化失败".into())),
            },
            Err(e) => FontSubsetResult {
                ok: false, ttf_base64: String::new(), orig_bytes: 0, subset_bytes: 0,
                error: Some(e),
            },
        }
    })
    .await
    .unwrap_or_else(|e| FontSubsetResult {
        ok: false, ttf_base64: String::new(), orig_bytes: 0, subset_bytes: 0,
        error: Some(format!("子集化线程失败：{e}")),
    })
}

// R36：枚举系统已安装字体（Windows 读注册表 Fonts 值 + 字体目录；失败回退扫描目录；非 Windows 走 fc-list）
#[derive(serde::Serialize, Clone, Debug)]
pub struct SystemFontInfo {
    pub family: String,
    pub display_name: String,
    pub path: String,
}

fn font_family_from_display(display: &str) -> String {
    // 注册表项通常形如「Microsoft YaHei & Microsoft YaHei UI (TrueType)」或「微软雅黑 (TrueType)」
    let mut s = display.trim().to_string();
    for suffix in ["(TrueType)", "(OpenType)", "(All res)"] {
        if let Some(pos) = s.rfind(suffix) {
            s = s[..pos].trim().to_string();
        }
    }
    // 多个变体取首个（去掉 & 后缀）
    if let Some(pos) = s.find(" & ") {
        s = s[..pos].trim().to_string();
    }
    s
}

/// 直接枚举注册表 Fonts 键（RegEnumValueW，UTF-16 原生名称）：
/// 不走 reg.exe 子进程，既消除启动时主线程阻塞，也避免 OEM 代码页把中文名解成乱码。
#[cfg(windows)]
fn registry_font_entries() -> Vec<(String, String)> {
    use windows::core::PWSTR;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegEnumValueW, RegOpenKeyExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ,
    };
    let mut out: Vec<(String, String)> = Vec::new();
    let sub: Vec<u16> = "SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts\0".encode_utf16().collect();
    let mut key = HKEY(std::ptr::null_mut());
    unsafe {
        if RegOpenKeyExW(HKEY_LOCAL_MACHINE, windows::core::PCWSTR(sub.as_ptr()), None, KEY_READ, &mut key).0 != 0 {
            return out;
        }
        let mut idx = 0u32;
        let mut name_buf = vec![0u16; 512];
        let mut data_buf = vec![0u16; 2048];
        loop {
            let mut name_len = name_buf.len() as u32;
            let mut data_len = (data_buf.len() * 2) as u32;
            let mut ty: u32 = 0;
            let rc = RegEnumValueW(
                key, idx,
                Some(PWSTR(name_buf.as_mut_ptr())), &mut name_len,
                None, Some(&mut ty),
                Some(data_buf.as_mut_ptr() as *mut u8), Some(&mut data_len),
            );
            if rc.0 != 0 { break; } // ERROR_NO_MORE_ITEMS
            idx += 1;
            if ty != 1 && ty != 2 { continue; } // 仅 REG_SZ / REG_EXPAND_SZ
            let name_s = String::from_utf16_lossy(&name_buf[..(name_len as usize).min(name_buf.len())]);
            let words = ((data_len as usize) / 2).min(data_buf.len());
            let file_s = String::from_utf16_lossy(&data_buf[..words]);
            let file_s = file_s.trim_end_matches('\0').trim().to_string();
            if !name_s.is_empty() && !file_s.is_empty() { out.push((name_s, file_s)); }
        }
        let _ = RegCloseKey(key);
    }
    out
}

#[cfg(windows)]
fn collect_system_fonts() -> Vec<SystemFontInfo> {
    use std::collections::BTreeMap;
    use std::path::PathBuf;
    let fonts_dir = std::env::var("WINDIR").unwrap_or_else(|_| "C:/Windows".to_string());
    let fonts_dir = PathBuf::from(fonts_dir).join("Fonts");
    let mut map: BTreeMap<String, SystemFontInfo> = BTreeMap::new();
    // 1) 注册表：HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Fonts（UTF-16 直读，中文名不乱码）
    for (display_raw, file_raw) in registry_font_entries() {
        let file = file_raw.trim();
        let lower = file.to_ascii_lowercase();
        if !(lower.ends_with(".ttf") || lower.ends_with(".otf") || lower.ends_with(".ttc")) {
            continue;
        }
        if display_raw.starts_with('@') {
            continue; // 竖排变体
        }
        let family = font_family_from_display(&display_raw);
        if family.is_empty() || map.contains_key(&family) {
            continue;
        }
        let path = if std::path::Path::new(file).is_absolute() {
            file.to_string()
        } else {
            fonts_dir.join(file).to_string_lossy().to_string()
        };
        let display_name = font_family_from_display(&display_raw);
        map.insert(family.clone(), SystemFontInfo { family, display_name, path });
    }
    // 2) 用户字体目录 %LOCALAPPDATA%\\Microsoft\\Windows\\Fonts（注册表未列出时补充）
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let dir = PathBuf::from(local).join("Microsoft").join("Windows").join("Fonts");
        if let Ok(rd) = std::fs::read_dir(&dir) {
            for ent in rd.flatten() {
                let p = ent.path();
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                if !(ext == "ttf" || ext == "otf" || ext == "ttc") { continue; }
                let stem = p.file_stem().and_then(|e| e.to_str()).unwrap_or("").to_string();
                if stem.is_empty() || map.contains_key(&stem) { continue; }
                map.insert(stem.clone(), SystemFontInfo { family: stem.clone(), display_name: stem, path: p.to_string_lossy().to_string() });
            }
        }
    }
    // 3) 兜底：扫描系统字体目录文件名
    if map.is_empty() {
        if let Ok(rd) = std::fs::read_dir(&fonts_dir) {
            for ent in rd.flatten() {
                let p = ent.path();
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                if !(ext == "ttf" || ext == "otf" || ext == "ttc") { continue; }
                let stem = p.file_stem().and_then(|e| e.to_str()).unwrap_or("").to_string();
                if stem.is_empty() || map.contains_key(&stem) { continue; }
                map.insert(stem.clone(), SystemFontInfo { family: stem.clone(), display_name: stem, path: p.to_string_lossy().to_string() });
            }
        }
    }
    map.into_values().collect()
}

#[cfg(not(windows))]
fn collect_system_fonts() -> Vec<SystemFontInfo> {
    let mut set = std::collections::BTreeSet::new();
    if let Ok(o) = std::process::Command::new("fc-list").args(["--format=%{family}\n"]).output() {
        if o.status.success() {
            for line in String::from_utf8_lossy(&o.stdout).lines() {
                for fam in line.split(',') {
                    let fam = fam.trim();
                    if !fam.is_empty() { set.insert(fam.to_string()); }
                }
            }
        }
    }
    set.into_iter().map(|f| SystemFontInfo { family: f.clone(), display_name: f, path: String::new() }).collect()
}

static SYSTEM_FONTS_CACHE: std::sync::OnceLock<serde_json::Value> = std::sync::OnceLock::new();

/// 异步 + 后台线程枚举 + 进程内缓存：首次调用不阻塞 Tauri 主线程（窗口可立即交互）。
#[tauri::command]
pub async fn list_system_fonts() -> serde_json::Value {
    if let Some(cached) = SYSTEM_FONTS_CACHE.get() {
        return cached.clone();
    }
    let fonts = tauri::async_runtime::spawn_blocking(collect_system_fonts)
        .await
        .unwrap_or_default();
    let value = serde_json::json!({ "ok": true, "fonts": fonts });
    let _ = SYSTEM_FONTS_CACHE.set(value.clone());
    value
}

#[cfg(test)]
mod u7_tests {
    use super::*;

    #[test]
    fn base64_decode_roundtrip_bytes() {
        assert_eq!(base64_decode("aGVsbG8="), b"hello");
        assert_eq!(base64_decode("AAEC/w=="), vec![0u8, 1, 2, 255]);
    }

    #[test]
    fn zotero_item_maps_minimal_fields_and_skips_attachments() {
        let att = serde_json::json!({ "key": "A1", "data": { "key": "A1", "itemType": "attachment", "title": "PDF" } });
        assert!(map_zotero_item(&att).is_none());
        let item = serde_json::json!({
            "key": "ABCD1234",
            "data": {
                "key": "ABCD1234", "citationKey": "smith2020kras", "itemType": "journalArticle",
                "title": "KRAS G12C inhibition", "date": "2020-05-12",
                "creators": [
                    { "creatorType": "author", "lastName": "Smith", "firstName": "John" },
                    { "creatorType": "editor", "lastName": "Ed", "firstName": "Itor" }
                ],
                "publicationTitle": "J Thorac Oncol", "volume": "15", "issue": "5", "pages": "712-724",
                "DOI": "10.1016/j.jtho.2020.01.001"
            }
        });
        let m = map_zotero_item(&item).unwrap();
        assert_eq!(m["id"], "ABCD1234");
        assert_eq!(m["citation-key"], "smith2020kras");
        assert_eq!(m["type"], "article-journal");
        assert_eq!(m["issued"]["date-parts"][0][0], 2020);
        assert_eq!(m["issued"]["date-parts"][0][1], 5);
        assert_eq!(m["author"].as_array().unwrap().len(), 1);
        assert_eq!(m["author"][0]["family"], "Smith");
        assert_eq!(m["container-title"], "J Thorac Oncol");
        assert_eq!(m["page"], "712-724");
    }

    #[test]
    fn import_doc_converts_extras_b64_to_byte_arrays() {
        let doc = serde_json::json!({ "manifest": { "title": "导入" }, "extras_b64": { "assets/import_1.png": "aGVsbG8=" } });
        let out = convert_import_doc(doc);
        assert!(out.get("extras_b64").is_none());
        assert_eq!(out["extras"]["assets/import_1.png"], serde_json::json!([104, 101, 108, 108, 111]));
    }
}
