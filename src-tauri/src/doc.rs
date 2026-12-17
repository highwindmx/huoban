//! .hb 文档包读写：本质是 zip，含 5 个 JSON + 资源字节。

use crate::model::{
    Document, Canvas, Sources, Annotations, LayoutCfg, Content, Manifest,
    FILE_MANIFEST, FILE_CONTENT, FILE_ANNOTATIONS, FILE_SOURCES, FILE_LAYOUT,
    FORMAT, FORMAT_VERSION,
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

    // 读取包内其余资源（cache/scripts/assets 等）
    let mut extras = std::collections::BTreeMap::new();
    for i in 0..archive.len() {
        let mut f = archive.by_index(i)?;
        if f.is_dir() {
            continue;
        }
        let name = f.name().to_string();
        if JSON_ENTRIES.contains(&name.as_str()) {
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
}
