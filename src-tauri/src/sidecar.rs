use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};

/// Windows 下隐藏子进程控制台窗口（CREATE_NO_WINDOW = 0x08000000）。
/// 否则每次调 Python sidecar 都会闪一下命令行窗口。
#[cfg(windows)]
fn hide_console(cmd: &mut Command) -> &mut Command {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW)
}

#[cfg(not(windows))]
fn hide_console(cmd: &mut Command) -> &mut Command {
    cmd
}

/// 打包后的资源根候选：Tauri 2 Windows 产物把 resources 放在 exe 同级 resources/ 下；
/// 同时兜底 exe 同级（若 bundler 展平目录）。
fn bundled_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            roots.push(dir.join("resources"));
            roots.push(dir.to_path_buf());
        }
    }
    roots
}

/// 定位 sidecar 脚本与配套的内嵌 Python。
/// 优先级：环境变量 HUOBAN_SIDECAR_PY > 打包资源 resources/sidecar/main.py > 开发期项目根 sidecar/main.py。
fn resolve_sidecar() -> (PathBuf, Option<PathBuf>) {
    if let Ok(p) = std::env::var("HUOBAN_SIDECAR_PY") {
        return (PathBuf::from(p), None);
    }
    for root in bundled_roots() {
        let script = root.join("sidecar").join("main.py");
        if script.exists() {
            let py = find_bundled_python(&script);
            return (script, py);
        }
    }
    // 开发期：src-tauri 的上级即项目根
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let script = manifest_dir
        .parent()
        .unwrap_or(&manifest_dir)
        .join("sidecar")
        .join("main.py");
    // 若已执行 tools/prepare_bundle.py（或开发期 Tauri 已拷资源），也优先用内嵌运行时
    let py = find_bundled_python(&script);
    (script, py)
}

/// 在 sidecar 脚本周边找内嵌 Python 解释器：
///   <script_dir>/../python/python.exe（resources/sidecar + resources/python）
///   <script_dir>/python/python.exe（扁平布局）
///   exe 同级 resources/python/ 或 python/
fn find_bundled_python(script: &PathBuf) -> Option<PathBuf> {
    let exe_name = if cfg!(windows) { "python.exe" } else { "python3" };
    let mut cands: Vec<PathBuf> = Vec::new();
    if let Some(dir) = script.parent() {
        cands.push(dir.join("..").join("python").join(exe_name));
        cands.push(dir.join("python").join(exe_name));
    }
    for root in bundled_roots() {
        cands.push(root.join("python").join(exe_name));
    }
    cands.into_iter().find(|p| p.exists())
}

fn python_exe(bundled: Option<&PathBuf>) -> String {
    if let Ok(p) = std::env::var("HUOBAN_PYTHON") {
        return p;
    }
    if let Some(py) = bundled {
        return py.to_string_lossy().into_owned();
    }
    "python".to_string()
}

/// 打包后的示例文档路径（resources/examples/demo.hb）；开发期回退项目根 examples/demo.hb。
pub fn demo_path() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("HUOBAN_DEMO") {
        let pb = PathBuf::from(p);
        if pb.exists() {
            return Some(pb);
        }
    }
    for root in bundled_roots() {
        let cand = root.join("examples").join("demo.hb");
        if cand.exists() {
            return Some(cand);
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let dev = manifest_dir.parent()?.join("examples").join("demo.hb");
    dev.exists().then_some(dev)
}

/// 向 sidecar 发一次 JSON-RPC 请求并读取一行响应。
/// P0 采用「一次调用起一个进程」的最简模型；常驻进程预热留到 P8。
pub fn call(method: &str, params: serde_json::Value) -> Result<serde_json::Value, String> {
    let (script, bundled_py) = resolve_sidecar();
    if !script.exists() {
        return Err(format!("SIDECAR_SPAWN: sidecar 脚本不存在: {}", script.display()));
    }

    let mut cmd = Command::new(python_exe(bundled_py.as_ref()));
    cmd.arg(&script)
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("SIDECAR_SPAWN: 启动 sidecar 失败: {e}"))?;

    let mut stdin = child.stdin.take().ok_or("无法获取 sidecar stdin")?;
    let request = serde_json::json!({
        "id": 1,
        "method": method,
        "params": params,
    });
    writeln!(stdin, "{}", request.to_string())
        .map_err(|e| format!("SIDECAR_WRITE: 写入请求失败: {e}"))?;
    drop(stdin);

    let stdout = child.stdout.take().ok_or("无法获取 sidecar stdout")?;
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    reader
        .read_line(&mut line)
        .map_err(|e| format!("SIDECAR_READ: 读取响应失败: {e}"))?;
    if line.trim().is_empty() {
        let mut stderr_buf = String::new();
        if let Some(mut se) = child.stderr.take() {
            use std::io::Read;
            let _ = se.read_to_string(&mut stderr_buf);
        }
        let _ = child.wait();
        let tail = stderr_buf.trim();
        let tail = if tail.len() > 600 { &tail[tail.len() - 600..] } else { tail };
        return Err(if tail.is_empty() {
            "SIDECAR_CRASH: sidecar 无响应输出（可能启动失败或崩溃）".to_string()
        } else {
            format!("SIDECAR_CRASH: sidecar 无响应输出: {tail}")
        });
    }

    let response: serde_json::Value =
        serde_json::from_str(line.trim()).map_err(|e| format!("SIDECAR_ENCODING: 解析响应失败: {e}, 原始: {line}"))?;

    if response.get("ok") == Some(&serde_json::Value::Bool(true)) {
        Ok(response.get("result").cloned().unwrap_or(serde_json::Value::Null))
    } else {
        let err_obj = response.get("error");
        let code = err_obj
            .and_then(|e| e.get("code"))
            .and_then(|c| c.as_str())
            .unwrap_or("SIDECAR_ERROR");
        let msg = err_obj
            .and_then(|e| e.get("message"))
            .and_then(|m| m.as_str())
            .unwrap_or("sidecar 返回错误（无 message）");
        let detail = err_obj
            .and_then(|e| e.get("detail"))
            .and_then(|d| d.as_str())
            .unwrap_or("");
        if detail.trim().is_empty() {
            Err(format!("[{code}] {msg}"))
        } else {
            Err(format!("[{code}] {msg}\n{detail}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// P3：验证 Rust ↔ Python sidecar 三方法往返（ingest → render → data_view）。
    /// 依赖本机 python 可用；若不可用则跳过，不误报失败。
    #[test]
    fn p3_pipeline_via_sidecar() {
        if which_python().is_none() {
            eprintln!("跳过：本机无可用 python");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("hb_p3_rs_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let csv = tmp.join("sales.csv");
        std::fs::write(&csv, "region,revenue\n华东,428\n华北,356\n").unwrap();
        let cache = tmp.join("cache.json");
        let s = |p: &PathBuf| p.to_string_lossy().replace('\\', "/");

        // ingest
        let ing = call("ingest", serde_json::json!({
            "source_id": "src1", "path": s(&csv),
            "encoding": "utf-8-sig", "cache_path": s(&cache),
        })).expect("ingest 应成功");
        assert_eq!(ing["rows"], 2);
        assert_eq!(ing["schema"][1]["type"], "float");

        // render
        let ren = call("render", serde_json::json!({
            "engine": "svg-native", "chart_type": "bar",
            "cache_path": s(&cache), "label_column": "region", "value_column": "revenue",
        })).expect("render 应成功");
        let svg = ren["asset_svg"].as_str().unwrap();
        assert!(svg.starts_with("<svg"), "应是 SVG");
        assert!(svg.contains("华东"), "应含数据标签");

        // data_view
        let dv = call("data_view", serde_json::json!({ "cache_path": s(&cache) }))
            .expect("data_view 应成功");
        assert_eq!(dv["row_count"], 2);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// P4：pipeline 单进程管线 + only_if_changed 校验和比对（重复写不重复刷新）。
    #[test]
    fn p4_pipeline_only_if_changed() {
        if which_python().is_none() {
            eprintln!("跳过：本机无可用 python");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("hb_p4_rs_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let csv = tmp.join("d.csv");
        std::fs::write(&csv, "region,revenue\nA,1\nB,2\n").unwrap();
        let cache = tmp.join("cache.json");
        let s = |p: &PathBuf| p.to_string_lossy().replace('\\', "/");

        let params = serde_json::json!({
            "source_id": "src1", "path": s(&csv), "encoding": "utf-8-sig",
            "cache_path": s(&cache), "chart_type": "bar",
            "label_column": "region", "value_column": "revenue", "title": "t",
            "only_if_changed": false, "expect_checksum": "",
        });
        let first = call("pipeline", params.clone()).expect("pipeline 应成功");
        assert_eq!(first["unchanged"], false);
        assert_eq!(first["ingest"]["rows"], 2);
        assert!(first["render"]["asset_svg"].as_str().unwrap().starts_with("<svg"));
        let checksum = first["ingest"]["checksum_sha256"].as_str().unwrap().to_string();

        // 同内容再跑 + only_if_changed -> unchanged
        let mut p2 = params.clone();
        p2["only_if_changed"] = serde_json::json!(true);
        p2["expect_checksum"] = serde_json::json!(checksum);
        let second = call("pipeline", p2).expect("pipeline 二次应成功");
        assert_eq!(second["unchanged"], true);
        assert!(second.get("render").is_none(), "未变化不应渲染");

        // 改内容 -> 校验和变化 -> 重新渲染
        std::fs::write(&csv, "region,revenue\nA,1\nB,3\nC,9\n").unwrap();
        let mut p3 = params;
        p3["only_if_changed"] = serde_json::json!(true);
        p3["expect_checksum"] = serde_json::json!(checksum);
        let third = call("pipeline", p3).expect("pipeline 三次应成功");
        assert_eq!(third["unchanged"], false);
        assert_eq!(third["ingest"]["rows"], 3);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// P7：export_pptx 生成可解包的 PPTX（含幻灯片文本与演讲者备注页）。
    #[test]
    fn p7_export_pptx_via_sidecar() {
        if which_python().is_none() {
            eprintln!("跳过：本机无可用 python");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("hb_p7_rs_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let out = tmp.join("out.pptx");
        let model = serde_json::json!({
            "title": "导出测试",
            "slides": [{
                "notes": "第一页备注",
                "blocks": [
                    { "kind": "text", "rect": {"x":0.05,"y":0.05,"w":0.9,"h":0.1}, "anchor": "ctr",
                      "paragraphs": [{ "align": "l", "runs": [{ "text": "导出标题", "fontPx": 76, "bold": true, "color": "24292F" }] }] },
                    { "kind": "rect", "rect": {"x":0.05,"y":0.2,"w":0.9,"h":0.003}, "fill": "D0D7DE" }
                ]
            }]
        });
        let v = call("export_pptx", serde_json::json!({
            "path": out.to_string_lossy().replace('\\', "/"), "model": model,
        })).expect("export_pptx 应成功");
        assert_eq!(v["slides"], 1);
        assert_eq!(v["notes"], 1);
        assert!(v["bytes"].as_u64().unwrap_or(0) > 1000);

        let mut zip = zip::ZipArchive::new(std::fs::File::open(&out).unwrap()).unwrap();
        let mut slide = String::new();
        std::io::Read::read_to_string(&mut zip.by_name("ppt/slides/slide1.xml").unwrap(), &mut slide).unwrap();
        assert!(slide.contains("导出标题"), "slide1 应包含标题文字");
        let mut notes = String::new();
        std::io::Read::read_to_string(&mut zip.by_name("ppt/notesSlides/notesSlide1.xml").unwrap(), &mut notes).unwrap();
        assert!(notes.contains("第一页备注"), "notesSlide1 应包含备注");
        assert!(zip.by_name("ppt/presentation.xml").is_ok());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    /// P7a：pipeline(engine=python) 执行用户脚本，读 cache、写 SVG 并回传。
    #[test]
    fn p7a_script_pipeline_via_sidecar() {
        if which_python().is_none() {
            eprintln!("跳过：本机无可用 python");
            return;
        }
        let tmp = std::env::temp_dir().join(format!("hb_p7a_rs_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&tmp).unwrap();
        let csv = tmp.join("d.csv");
        std::fs::write(&csv, "region,revenue\nA,1\nB,2\n").unwrap();
        let script = tmp.join("script.py");
        std::fs::write(
            &script,
            "import json, os\n\
             data = json.load(open(os.environ['HUOBAN_INPUT'], encoding='utf-8'))\n\
             lab = ','.join(r[0] for r in data['rows'])\n\
             open(os.environ['HUOBAN_OUTPUT'], 'w', encoding='utf-8').write(\n\
             f'<svg xmlns=\"http://www.w3.org/2000/svg\"><text>script-ok:{lab}:{os.environ.get(\"HUOBAN_TITLE\", \"\")}</text></svg>')\n",
        )
        .unwrap();
        let cache = tmp.join("cache.json");
        let out_svg = tmp.join("render.svg");
        let s = |p: &PathBuf| p.to_string_lossy().replace('\\', "/");
        let v = call("pipeline", serde_json::json!({
            "source_id": "src1", "path": s(&csv), "encoding": "utf-8-sig",
            "cache_path": s(&cache), "chart_type": "bar",
            "label_column": "region", "value_column": "revenue", "title": "脚本标题",
            "only_if_changed": false, "expect_checksum": "",
            "engine": "python", "script_path": s(&script), "output_rel": s(&out_svg),
        })).expect("pipeline(engine=python) 应成功");
        assert_eq!(v["unchanged"], false);
        let svg = v["render"]["asset_svg"].as_str().unwrap();
        assert!(svg.contains("script-ok:A,B:脚本标题"), "脚本应读 cache 与 HUOBAN_TITLE，实际: {svg}");
        assert_eq!(v["data_view"]["row_count"], 2);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    fn which_python() -> Option<String> {
        let candidates = [python_exe(None), "python".to_string(), "python3".to_string()];
        for c in candidates {
            let mut cmd = Command::new(&c);
            cmd.arg("-c").arg("pass")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null());
            hide_console(&mut cmd);
            if cmd.status().map(|s| s.success()).unwrap_or(false) {
                return Some(c);
            }
        }
        None
    }
}
