//! .hb 文档包读写：本质是 zip，含 5 个 JSON + 资源字节。

use crate::model::{
    Document, Canvas, Sources, Annotations, LayoutCfg, Content, Manifest,
    FILE_MANIFEST, FILE_CONTENT, FILE_ANNOTATIONS, FILE_SOURCES, FILE_LAYOUT,
    FILE_REFERENCES, FILE_LAYOUTS, FORMAT, FORMAT_VERSION,
};
use std::fs::File;
use std::io::{Cursor, Read, Write};
use std::path::{Path, PathBuf};
use thiserror::Error;
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

#[derive(Debug, Error)]
pub enum DocError {
    #[error("文件不存在: {0}")]
    NotFound(String),
    #[error("不是有效的 .hb 文档包: {0}")]
    InvalidPackage(String),
    #[error("格式不受支持: 期望 {expected}, 实际 {actual}")]
    WrongFormat { expected: String, actual: String },
    #[error("版本不兼容: 文档 v{actual}, 支持 v{supported}")]
    WrongVersion { actual: u32, supported: u32 },
    #[error("缺少必需文件: {0}")]
    MissingEntry(String),
    #[error("JSON 解析失败 {entry}: {msg}")]
    Json { entry: String, msg: String },
    #[error("IO 错误: {0}")]
    Io(#[from] std::io::Error),
    #[error("zip 错误: {0}")]
    Zip(#[from] zip::result::ZipError),
}

const JSON_ENTRIES: [&str; 5] = [
    FILE_MANIFEST,
    FILE_CONTENT,
    FILE_ANNOTATIONS,
    FILE_SOURCES,
    FILE_LAYOUT,
];

fn to_json<T: serde::Serialize>(value: &T, entry: &str) -> Result<Vec<u8>, DocError> {
    serde_json::to_vec_pretty(value).map_err(|e| DocError::Json {
        entry: entry.to_string(),
        msg: e.to_string(),
    })
}

fn from_json<T: serde::de::DeserializeOwned>(bytes: &[u8], entry: &str) -> Result<T, DocError> {
    serde_json::from_slice(bytes).map_err(|e| DocError::Json {
        entry: entry.to_string(),
        msg: e.to_string(),
    })
}

/// 打开并解析 .hb 文档包。
pub fn open(path: &Path) -> Result<Document, DocError> {
    if !path.exists() {
        return Err(DocError::NotFound(path.display().to_string()));
    }
    let file = File::open(path)?;
    let mut archive = ZipArchive::new(file)
        .map_err(|e| DocError::InvalidPackage(e.to_string()))?;

    let mut entries: std::collections::HashMap<String, Vec<u8>> = std::collections::HashMap::new();
    for name in JSON_ENTRIES {
        let mut f = archive
            .by_name(name)
            .map_err(|_| DocError::MissingEntry(name.to_string()))?;
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)?;
        entries.insert(name.to_string(), buf);
    }

    let manifest: Manifest = from_json(&entries[FILE_MANIFEST], FILE_MANIFEST)?;
    if manifest.format != FORMAT {
        return Err(DocError::WrongFormat {
            expected: FORMAT.to_string(),
            actual: manifest.format.clone(),
        });
    }
    if manifest.format_version != FORMAT_VERSION {
        return Err(DocError::WrongVersion {
            actual: manifest.format_version,
            supported: FORMAT_VERSION,
        });
    }
    // 画布枚举校验（允许 print-a4 存在但 MVP 不渲染）
    if Canvas::parse(&manifest.canvas).is_none() {
        return Err(DocError::InvalidPackage(format!("未知画布类型: {}", manifest.canvas)));
    }

    let content: Content = from_json(&entries[FILE_CONTENT], FILE_CONTENT)?;
    let annotations: Annotations = from_json(&entries[FILE_ANNOTATIONS], FILE_ANNOTATIONS)?;
    let sources: Sources = from_json(&entries[FILE_SOURCES], FILE_SOURCES)?;
    let layout: LayoutCfg = from_json(&entries[FILE_LAYOUT], FILE_LAYOUT)?;

    // U7a：可选 references.json（旧文档/未启用文献库时不存在）
    let references: Option<serde_json::Value> = match archive.by_name(FILE_REFERENCES) {
        Ok(mut f) => {
            let mut buf = Vec::new();
            f.read_to_end(&mut buf)?;
            Some(from_json(&buf, FILE_REFERENCES)?)
        }
        Err(zip::result::ZipError::FileNotFound) => None,
        Err(e) => return Err(DocError::InvalidPackage(e.to_string())),
    };

    // V5 W1：可选 layouts.json（旧包无该条目 → None）
    let layouts: Option<serde_json::Value> = match archive.by_name(FILE_LAYOUTS) {
        Ok(mut f) => {
            let mut buf = Vec::new();
            f.read_to_end(&mut buf)?;
            Some(from_json(&buf, FILE_LAYOUTS)?)
        }
        Err(zip::result::ZipError::FileNotFound) => None,
        Err(e) => return Err(DocError::InvalidPackage(e.to_string())),
    };

    // 读取包内其余资源（cache/scripts/assets 等；references.json / layouts.json 不落 extras）
    let mut extras = std::collections::BTreeMap::new();
    for i in 0..archive.len() {
        let mut f = archive.by_index(i)?;
        if f.is_dir() {
            continue;
        }
        let name = f.name().to_string();
        if JSON_ENTRIES.contains(&name.as_str()) || name == FILE_REFERENCES || name == FILE_LAYOUTS {
            continue;
        }
        let mut buf = Vec::new();
        f.read_to_end(&mut buf)?;
        extras.insert(name, buf);
    }

    Ok(Document {
        manifest,
        content,
        annotations,
        sources,
        layout,
        references,
        layouts,
        extras,
    })
}

/// 将文档写为 zip 字节（内存态），便于原子写与单元测试。
pub fn to_zip_bytes(doc: &Document) -> Result<Vec<u8>, DocError> {
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        let opts = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);

        zip.start_file(FILE_MANIFEST, opts)?;
        zip.write_all(&to_json(&doc.manifest, FILE_MANIFEST)?)?;
        zip.start_file(FILE_CONTENT, opts)?;
        zip.write_all(&to_json(&doc.content, FILE_CONTENT)?)?;
        zip.start_file(FILE_ANNOTATIONS, opts)?;
        zip.write_all(&to_json(&doc.annotations, FILE_ANNOTATIONS)?)?;
        zip.start_file(FILE_SOURCES, opts)?;
        zip.write_all(&to_json(&doc.sources, FILE_SOURCES)?)?;
        zip.start_file(FILE_LAYOUT, opts)?;
        zip.write_all(&to_json(&doc.layout, FILE_LAYOUT)?)?;

        // U7a：references.json 原样 JSON 走独立入口（不进 extras）
        if let Some(references) = &doc.references {
            zip.start_file(FILE_REFERENCES, opts)?;
            zip.write_all(&to_json(references, FILE_REFERENCES)?)?;
        }
        // V5 W1：layouts.json 原样 JSON 走独立入口（不进 extras）
        if let Some(layouts) = &doc.layouts {
            zip.start_file(FILE_LAYOUTS, opts)?;
            zip.write_all(&to_json(layouts, FILE_LAYOUTS)?)?;
        }

        for (name, bytes) in &doc.extras {
            zip.start_file(name.as_str(), opts)?;
            zip.write_all(bytes)?;
        }
        zip.finish()?;
    }
    Ok(cursor.into_inner())
}

/// 原子保存：写临时文件 → fsync → rename 覆盖目标。
pub fn save(doc: &Document, path: &Path) -> Result<(), DocError> {
    let bytes = to_zip_bytes(doc)?;
    let target = path.to_path_buf();
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let tmp: PathBuf = parent.join(format!(
        ".{}.{}.tmp",
        target.file_name().unwrap_or_default().to_string_lossy(),
        uuid::Uuid::new_v4().simple()
    ));

    {
        let mut f = File::create(&tmp)?;
        f.write_all(&bytes)?;
        f.sync_all()?;
    }

    // Windows 上 rename 无法覆盖已存在文件，需先移除
    if target.exists() {
        std::fs::remove_file(&target)?;
    }
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(())
}

/// 新建文档并写入磁盘（若目标已存在则拒绝覆盖）。
pub fn create(canvas: Canvas, title: &str, path: &Path) -> Result<Document, DocError> {
    if path.exists() {
        return Err(DocError::InvalidPackage(format!("目标已存在: {}", path.display())));
    }
    let doc = Document::new(canvas, title);
    save(&doc, path)?;
    Ok(doc)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Block, Layer, Rect};
    use serde_json::json;

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("huoban_test_{}_{}.hb", name, uuid::Uuid::new_v4().simple()))
    }

    #[test]
    fn create_open_roundtrip() {
        let path = temp_path("roundtrip");
        let mut doc = create(Canvas::Slide16x9, "往返测试", &path).unwrap();

        doc.content.slides[0].notes = "备注内容".to_string();
        doc.content.slides[0].blocks.push(Block {
            id: "b1".to_string(),
            block_type: "text".to_string(),
            layer: Layer::Layout,
            rect: Rect { x: 0.05, y: 0.04, w: 0.9, h: 0.1 },
            binding: None,
            locked: false,
            placeholder: None, rotate: 0.0, flip_h: false, flip_v: false,
            opacity: 1.0, shadow: None, link: None, hidden: false,
            content: json!({ "text": "年度营收概览", "style": "h1" }),
        });
        doc.extras.insert("assets/demo.svg".to_string(), b"<svg/>".to_vec());
        doc.touch();
        save(&doc, &path).unwrap();

        let loaded = open(&path).unwrap();
        assert_eq!(loaded.manifest.title, "往返测试");
        assert_eq!(loaded.manifest.canvas, "slide-16x9");
        assert_eq!(loaded.content.slides[0].notes, "备注内容");
        assert_eq!(loaded.content.slides[0].blocks.len(), 1);
        assert_eq!(loaded.content.slides[0].blocks[0].content["text"], "年度营收概览");
        assert_eq!(loaded.extras.get("assets/demo.svg").unwrap(), b"<svg/>");

        let _ = std::fs::remove_file(&path);
    }

    /// P2 验收：拖拽改 rect + 就地改 text + 加块 + 改备注 → 保存 → 重开全部一致。
    #[test]
    fn p2_wysiwyg_edit_roundtrip() {
        let path = temp_path("p2edit");
        let mut doc = create(Canvas::Slide16x9, "P2 编辑测试", &path).unwrap();

        // 模拟用户在画布上拖了一个文本块、双击改了文字
        doc.content.slides[0].blocks.push(Block {
            id: "t1".to_string(),
            block_type: "text".to_string(),
            layer: crate::model::Layer::Layout,
            rect: Rect { x: 0.05, y: 0.04, w: 0.9, h: 0.1 },
            binding: None,
            locked: false,
            placeholder: None, rotate: 0.0, flip_h: false, flip_v: false,
            opacity: 1.0, shadow: None, link: None, hidden: false,
            content: json!({ "text": "原标题", "style": "h1" }),
        });
        // 拖拽后位置
        doc.content.slides[0].blocks[0].rect = Rect {
            x: 0.1234, y: 0.5678, w: 0.9, h: 0.1,
        };
        // 就地编辑后的文字
        doc.content.slides[0].blocks[0].content["text"] = json!("改过的标题");
        // 加一个图片块
        doc.content.slides[0].blocks.push(Block {
            id: "img1".to_string(),
            block_type: "image".to_string(),
            layer: crate::model::Layer::Layout,
            rect: Rect { x: 0.5, y: 0.4, w: 0.3, h: 0.3 },
            binding: None,
            locked: false,
            placeholder: None, rotate: 0.0, flip_h: false, flip_v: false,
            opacity: 1.0, shadow: None, link: None, hidden: false,
            content: json!({ "asset": "assets/photo.png" }),
        });
        // 备注
        doc.content.slides[0].notes = "本机改的备注".to_string();
        doc.touch();
        save(&doc, &path).unwrap();

        let loaded = open(&path).unwrap();
        let s = &loaded.content.slides[0];
        assert_eq!(s.blocks.len(), 2, "块数量应保留");
        assert_eq!(s.blocks[0].rect.x, 0.1234, "拖拽后 x 应持久化");
        assert_eq!(s.blocks[0].rect.y, 0.5678, "拖拽后 y 不应丢失");
        assert_eq!(s.blocks[0].content["text"], "改过的标题");
        assert_eq!(s.blocks[1].block_type, "image", "新增图片块应在");
        assert_eq!(s.blocks[1].content["asset"], "assets/photo.png");
        assert_eq!(s.notes, "本机改的备注");

        let _ = std::fs::remove_file(&path);
    }

    /// P6 验收：页眉/页脚/图题/参考文献块 + layout 默认值 → 保存 → 重开内容一致。
    #[test]
    fn p6_layout_blocks_roundtrip() {
        let path = temp_path("p6layout");
        let mut doc = create(Canvas::Slide16x9, "P6 版式件", &path).unwrap();
        let mk = |id: &str, ty: &str, rect: Rect, content: serde_json::Value| Block {
            id: id.to_string(),
            block_type: ty.to_string(),
            layer: Layer::Layout,
            rect,
            binding: None,
            locked: false,
            placeholder: None, rotate: 0.0, flip_h: false, flip_v: false,
            opacity: 1.0, shadow: None, link: None, hidden: false,
            content,
        };
        doc.layout.header.text = "销售周报 · {title}".to_string();
        doc.layout.header.show_page = true;
        doc.layout.footer.text = "内部资料 · 第 {page} / {total} 页".to_string();
        let blocks = &mut doc.content.slides[0].blocks;
        blocks.push(mk(
            "hd1", "header",
            Rect { x: 0.05, y: 0.02, w: 0.9, h: 0.05 },
            json!({ "text": "销售周报 · {title}", "show_page": true }),
        ));
        blocks.push(mk(
            "ft1", "footer",
            Rect { x: 0.05, y: 0.935, w: 0.9, h: 0.045 },
            json!({ "text": "内部资料 · 第 {page} / {total} 页" }),
        ));
        blocks.push(mk(
            "cap1", "caption",
            Rect { x: 0.08, y: 0.78, w: 0.84, h: 0.05 },
            json!({ "text": "各区域年度营收", "prefix": "图", "number": true }),
        ));
        blocks.push(mk(
            "ref1", "refs",
            Rect { x: 0.05, y: 0.82, w: 0.9, h: 0.1 },
            json!({ "title": "参考文献", "items": ["文献甲. 2026.", "文献乙. 2025."] }),
        ));
        doc.touch();
        save(&doc, &path).unwrap();

        let loaded = open(&path).unwrap();
        let s = &loaded.content.slides[0];
        let types: Vec<&str> = s.blocks.iter().map(|b| b.block_type.as_str()).collect();
        assert_eq!(types, vec!["header", "footer", "caption", "refs"], "四类版式件块应持久化");
        assert_eq!(s.blocks[0].content["text"], "销售周报 · {title}", "占位符应原样保存（不写死页码/标题）");
        assert_eq!(s.blocks[0].content["show_page"], true);
        assert_eq!(s.blocks[2].content["prefix"], "图");
        assert_eq!(s.blocks[2].content["number"], true);
        assert_eq!(s.blocks[3].content["items"][1], "文献乙. 2025.");
        assert_eq!(loaded.layout.header.text, "销售周报 · {title}", "layout 默认页眉应持久化");
        assert!(loaded.layout.header.show_page);
        assert_eq!(loaded.layout.footer.text, "内部资料 · 第 {page} / {total} 页");

        let _ = std::fs::remove_file(&path);
    }

    fn zip_entry(path: &Path, name: &str) -> Vec<u8> {
        let file = File::open(path).unwrap();
        let mut archive = ZipArchive::new(file).unwrap();
        let mut f = archive.by_name(name).unwrap();
        let mut buf = Vec::new();
        f.read_to_end(&mut buf).unwrap();
        buf
    }

    /// V3 §14 增量字段：theme 对象 / canvas / block.locked / manifest.capabilities / table 绑定往返一致。
    #[test]
    fn v3_optional_fields_roundtrip() {
        let path = temp_path("v3fields");
        let mut doc = Document::new(Canvas::Slide16x9, "V3 兼容");
        doc.layout.theme = crate::model::ThemeCfg {
            id: "ink-vermilion".to_string(),
            title_font: Some("serif".to_string()),
            body_font: Some("sans".to_string()),
            palette: Some(crate::model::PaletteCfg {
                primary: "#B4372A".to_string(),
                text: "#1F2328".to_string(),
                series: vec!["#B4372A".to_string(), "#2F5DA8".to_string()],
            }),
        };
        doc.layout.canvas = crate::model::CanvasCfg {
            background: "#FBF9F4".to_string(),
            show_grid: true,
            grid: Some(crate::model::GridCfg { cols: 12, gap: 0.02 }),
        };
        doc.manifest.capabilities = Some(vec!["theme-tokens".to_string(), "table-block".to_string()]);
        doc.content.slides[0].blocks.push(Block {
            id: "tbl1".to_string(),
            block_type: "table".to_string(),
            layer: Layer::Data,
            rect: Rect { x: 0.08, y: 0.3, w: 0.84, h: 0.5 },
            binding: Some(crate::model::BlockBinding {
                source: "src1".to_string(),
                script: String::new(),
                output: String::new(),
                refresh: String::new(),
            }),
            locked: true,
            placeholder: None, rotate: 0.0, flip_h: false, flip_v: false,
            opacity: 1.0, shadow: None, link: None, hidden: false,
            content: json!({ "source_id": "src1", "columns": ["region", "revenue"], "max_rows": 20 }),
        });
        save(&doc, &path).unwrap();

        // 落盘 JSON 里应真实带出可选字段，而不是被静默丢弃
        let layout_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_LAYOUT)).unwrap();
        assert_eq!(layout_raw["theme"]["id"], "ink-vermilion");
        assert_eq!(layout_raw["theme"]["palette"]["series"][1], "#2F5DA8");
        assert_eq!(layout_raw["canvas"]["background"], "#FBF9F4");
        assert_eq!(layout_raw["canvas"]["show_grid"], true);
        let manifest_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_MANIFEST)).unwrap();
        assert_eq!(manifest_raw["capabilities"][1], "table-block");
        let content_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_CONTENT)).unwrap();
        let blk = &content_raw["slides"][0]["blocks"][0];
        assert_eq!(blk["locked"], true);
        assert_eq!(blk["binding"], json!({ "source": "src1" }), "空的 script/output/refresh 不应写出");

        let loaded = open(&path).unwrap();
        assert_eq!(loaded, doc, "V3 可选字段应完整往返");
        let _ = std::fs::remove_file(&path);
    }

    /// 旧文档兼容：layout.theme 是字符串、无 canvas / capabilities / locked 字段，仍可读取且不凭空写出新字段。
    #[test]
    fn legacy_layout_theme_string_preserved() {
        let path = temp_path("v3legacy");
        let mut doc = Document::new(Canvas::Slide16x9, "旧包兼容");
        doc.layout.theme = crate::model::ThemeCfg {
            id: "default".to_string(),
            title_font: None,
            body_font: None,
            palette: None,
        };
        doc.layout.canvas = crate::model::CanvasCfg::default();
        doc.content.slides[0].blocks.push(Block {
            id: "b1".to_string(),
            block_type: "text".to_string(),
            layer: Layer::Layout,
            rect: Rect { x: 0.05, y: 0.04, w: 0.9, h: 0.1 },
            binding: None,
            locked: false,
            placeholder: None, rotate: 0.0, flip_h: false, flip_v: false,
            opacity: 1.0, shadow: None, link: None, hidden: false,
            content: json!({ "text": "旧文档", "style": "h1" }),
        });
        save(&doc, &path).unwrap();

        let layout_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_LAYOUT)).unwrap();
        assert_eq!(layout_raw["theme"], json!("default"), "纯 id 主题仍写字符串，旧应用可读");
        assert!(layout_raw.get("canvas").is_none(), "默认画布不写出");
        let manifest_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_MANIFEST)).unwrap();
        assert!(manifest_raw.get("capabilities").is_none());
        let content_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_CONTENT)).unwrap();
        assert!(content_raw["slides"][0]["blocks"][0].get("locked").is_none(), "未锁定不写出");

        let loaded = open(&path).unwrap();
        assert_eq!(loaded.layout.theme.id, "default");
        assert_eq!(loaded.layout.theme.title_font, None);
        assert!(loaded.layout.canvas.is_default());
        assert_eq!(loaded.content.slides[0].blocks[0].locked, false);
        let _ = std::fs::remove_file(&path);
    }

    /// 旧包完全缺 theme 字段（更早期/手写包）→ 缺省「墨纸」；手写 layout.theme 对象也能读。
    #[test]
    fn theme_deserializes_string_or_object() {
        let plain: crate::model::ThemeCfg = serde_json::from_value(json!("default")).unwrap();
        assert_eq!(plain.id, "default");
        assert!(plain.is_plain_id());
        let full: crate::model::ThemeCfg = serde_json::from_value(json!({
            "id": "ink-vermilion",
            "title_font": "serif",
            "palette": { "primary": "#B4372A", "text": "#1F2328" }
        }))
        .unwrap();
        assert_eq!(full.title_font.as_deref(), Some("serif"));
        assert_eq!(full.palette.unwrap().primary, "#B4372A");
        // 更早期包缺 theme 字段 → 缺省「墨纸」
        let legacy_layout: LayoutCfg = serde_json::from_value(json!({
            "font": {"family": "system-ui", "h1": 48, "body": 24},
            "grid": {"cols": 12, "gap": 0.02},
            "colors": {"primary": "#1F6FEB", "text": "#24292F"},
            "header": {"text": "", "show_page": false},
            "footer": {"text": ""}
        }))
        .unwrap();
        assert_eq!(legacy_layout.theme.id, "paper-ink");
        assert!(legacy_layout.canvas.is_default());
    }

    #[test]
    fn rejects_wrong_format() {
        let path = temp_path("wrongfmt");
        let mut doc = Document::new(Canvas::Slide16x9, "坏格式");
        doc.manifest.format = "docx".to_string();
        save(&doc, &path).unwrap();
        let err = open(&path).unwrap_err();
        assert!(matches!(err, DocError::WrongFormat { .. }), "实际错误: {err:?}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn create_refuses_overwrite() {
        let path = temp_path("overwrite");
        create(Canvas::Slide16x9, "A", &path).unwrap();
        assert!(create(Canvas::Slide16x9, "B", &path).is_err());
        let _ = std::fs::remove_file(&path);
    }

    /// V5 W1/W2/W3：layouts.json 独立条目 + page_size + 块几何/富文本字段往返，
    /// 旧包缺失这些可选字段时全部落到缺省值且不会凭空写出。
    #[test]
    fn p0_optional_fields_roundtrip() {
        let path = temp_path("p0fields");
        let mut doc = create(Canvas::Slide16x9, "P0 测试", &path).unwrap();
        doc.manifest.page_size = Some(json!({ "id": "slide-16x9", "width_px": 1920, "height_px": 1080 }));
        doc.layouts = Some(json!({
            "schema": 1,
            "masters": [{ "id": "master-default", "name": "默认母版", "background": "#FFFFFF", "placeholders": [] }],
            "layouts": [{ "id": "layout-content", "name": "标题和内容", "master_id": "master-default", "placeholders": ["ph-title"] }]
        }));
        doc.content.slides[0].layout_id = Some("layout-content".to_string());
        doc.content.slides[0].section = Some("开篇".to_string());
        doc.content.slides[0].blocks.push(Block {
            id: "sh1".to_string(),
            block_type: "shape".to_string(),
            layer: Layer::Layout,
            rect: Rect { x: 0.1, y: 0.1, w: 0.2, h: 0.2 },
            binding: None, locked: false,
            placeholder: None, rotate: 30.0, flip_h: true, flip_v: false,
            opacity: 0.8, shadow: Some("soft".to_string()),
            link: Some(json!({ "type": "url", "target": "https://example.com" })), hidden: false,
            content: json!({
                "shape": "roundRect", "fill": "#B4372A", "stroke": { "color": "#FFFFFF", "width": 2 },
                "text": { "text": "重点", "runs": [{ "t": "重", "m": { "b": true } }, { "t": "点" }] }
            }),
        });
        doc.touch();
        save(&doc, &path).unwrap();

        let layouts_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_LAYOUTS)).unwrap();
        assert_eq!(layouts_raw["layouts"][0]["id"], "layout-content");
        let manifest_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_MANIFEST)).unwrap();
        assert_eq!(manifest_raw["page_size"]["width_px"], 1920);
        let content_raw: serde_json::Value = serde_json::from_slice(&zip_entry(&path, FILE_CONTENT)).unwrap();
        let blk = &content_raw["slides"][0]["blocks"][0];
        assert_eq!(blk["rotate"], 30.0);
        assert_eq!(blk["flip_h"], true);
        assert_eq!(blk["opacity"], 0.8);
        assert_eq!(blk["content"]["text"]["runs"][0]["m"]["b"], true);
        assert_eq!(content_raw["slides"][0]["layout_id"], "layout-content");

        let loaded = open(&path).unwrap();
        assert_eq!(loaded, doc, "P0 可选字段应完整往返");
        assert!(!loaded.extras.contains_key(FILE_LAYOUTS));
        let _ = std::fs::remove_file(&path);

        // 旧包：没有 layouts/page_size/几何字段 → 缺省，不写出
        let path2 = temp_path("p0legacy");
        let old = create(Canvas::Slide16x9, "旧包", &path2).unwrap();
        assert!(old.layouts.is_none() && old.manifest.page_size.is_none());
        assert_eq!(old.content.slides[0].blocks.len(), 0);
        save(&old, &path2).unwrap();
        let f = File::open(&path2).unwrap();
        let mut za = ZipArchive::new(f).unwrap();
        assert!(za.by_name(FILE_LAYOUTS).is_err());
        drop(za);
        let loaded2 = open(&path2).unwrap();
        assert!(loaded2.layouts.is_none());
        assert_eq!(loaded2.manifest.page_size, None);
        let _ = std::fs::remove_file(&path2);
    }

    /// U7a：references.json 往返保留原字段；无 references 的文档不写出该条目且可正常读取。
    #[test]
    fn references_roundtrip_preserves_raw_json() {
        let path = temp_path("refs");
        let mut doc = create(Canvas::Slide16x9, "文献测试", &path).unwrap();
        doc.references = Some(json!({
            "schema": "huoban-refs-1",
            "style": "gb-t-7714-2015-numeric",
            "source": { "kind": "zotero-bbt-json", "path": "D:/Zotero/bbt/refs.json", "synced_at": "2026-12-18T10:00:00+08:00" },
            "items": [
                {
                    "id": "smith2020kras",
                    "citation-key": "smith2020kras",
                    "type": "article-journal",
                    "title": "KRAS G12C inhibition in non-small cell lung cancer",
                    "author": [{ "family": "Smith", "given": "John" }],
                    "issued": { "date-parts": [[2020, 5]] },
                    "container-title": "Journal of Thoracic Oncology",
                    "volume": "15", "issue": "5", "page": "712-724",
                    "DOI": "10.1016/j.jtho.2020.01.001",
                    "custom-extra": { "nested": [1, 2, 3] }
                },
                { "id": "roe2021", "type": "book", "title": "Example Book" }
            ]
        }));
        doc.touch();
        save(&doc, &path).unwrap();

        // 包内确为独立条目 references.json，且不混入 extras
        let loaded = open(&path).unwrap();
        let refs = loaded.references.as_ref().expect("references 应读回");
        assert_eq!(refs["items"].as_array().unwrap().len(), 2);
        assert_eq!(refs["items"][0]["custom-extra"]["nested"][2], 3);
        assert_eq!(refs["source"]["synced_at"], "2026-12-18T10:00:00+08:00");
        assert!(!loaded.extras.contains_key(FILE_REFERENCES));

        // zip 中确含 references.json；无 references 的文档不写出
        let f = File::open(&path).unwrap();
        let mut za = ZipArchive::new(f).unwrap();
        assert!(za.by_name(FILE_REFERENCES).is_ok());
        drop(za);
        let path2 = temp_path("norefs");
        let doc2 = create(Canvas::Slide16x9, "无文献", &path2).unwrap();
        assert!(doc2.references.is_none());
        let f2 = File::open(&path2).unwrap();
        let mut za2 = ZipArchive::new(f2).unwrap();
        assert!(za2.by_name(FILE_REFERENCES).is_err());
        let _ = za2.by_name("manifest.json").map(|mut m| {
            let mut raw = String::new();
            m.read_to_string(&mut raw).unwrap();
            assert!(raw.find("references").is_none(), "缺省不应写出 references 字段: {raw}");
        });
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&path2);
    }
}
