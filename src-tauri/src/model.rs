//! 活板文档数据模型，字段与 docs/活板-技术设计-V2.md 第 4 章 schema 对齐。

use serde::{Deserialize, Serialize};

pub const FORMAT: &str = "hb";
pub const FORMAT_VERSION: u32 = 1;
pub const APP_VERSION: &str = "0.1.0";

pub const FILE_MANIFEST: &str = "manifest.json";
pub const FILE_CONTENT: &str = "content.json";
pub const FILE_ANNOTATIONS: &str = "annotations.json";
pub const FILE_SOURCES: &str = "sources.json";
pub const FILE_LAYOUT: &str = "layout.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Canvas {
    Slide16x9,
    PrintA4,
}

impl Canvas {
    pub fn as_str(&self) -> &'static str {
        match self {
            Canvas::Slide16x9 => "slide-16x9",
            Canvas::PrintA4 => "print-a4",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "slide-16x9" => Some(Canvas::Slide16x9),
            "print-a4" => Some(Canvas::PrintA4),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Manifest {
    pub format: String,
    pub format_version: u32,
    pub doc_id: String,
    pub title: String,
    pub canvas: String,
    pub cache_format: String,
    pub created_at: String,
    pub updated_at: String,
    pub app_version: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Layer {
    Layout,
    Data,
    Annotation,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct BlockBinding {
    pub source: String,
    pub script: String,
    pub output: String,
    pub refresh: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Block {
    pub id: String,
    #[serde(rename = "type")]
    pub block_type: String,
    pub layer: Layer,
    pub rect: Rect,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub binding: Option<BlockBinding>,
    pub content: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Slide {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub notes: String,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Content {
    pub slides: Vec<Slide>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Source {
    pub id: String,
    #[serde(rename = "type")]
    pub source_type: String,
    pub path: String,
    pub encoding: String,
    pub checksum_sha256: String,
    pub watch: bool,
    pub last_loaded: String,
    pub cache: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Sources {
    pub sources: Vec<Source>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct DoAction {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shape: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Rule {
    pub id: String,
    pub target: String,
    pub scope: String,
    pub when: String,
    #[serde(rename = "do")]
    pub action: DoAction,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Annotations {
    pub rules: Vec<Rule>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FontCfg {
    pub family: String,
    pub h1: u32,
    pub body: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GridCfg {
    pub cols: u32,
    pub gap: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ColorsCfg {
    pub primary: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct HeaderCfg {
    pub text: String,
    pub show_page: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FooterCfg {
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct LayoutCfg {
    pub theme: String,
    pub font: FontCfg,
    pub grid: GridCfg,
    pub colors: ColorsCfg,
    pub header: HeaderCfg,
    pub footer: FooterCfg,
}

/// 文档完整内存态：5 个 JSON + 包内资源字节。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Document {
    pub manifest: Manifest,
    pub content: Content,
    pub annotations: Annotations,
    pub sources: Sources,
    pub layout: LayoutCfg,
    /// 包内其他文件（cache/scripts/assets），路径 -> 字节
    pub extras: std::collections::BTreeMap<String, Vec<u8>>,
}

impl Document {
    /// 按画布类型创建一个空白文档（1 页，无块）。
    pub fn new(canvas: Canvas, title: &str) -> Self {
        let now = chrono::Utc::now().to_rfc3339();
        let doc_id = uuid::Uuid::new_v4().to_string();
        let canvas_str = canvas.as_str().to_string();

        Document {
            manifest: Manifest {
                format: FORMAT.to_string(),
                format_version: FORMAT_VERSION,
                doc_id,
                title: title.to_string(),
                canvas: canvas_str,
                cache_format: "json".to_string(),
                created_at: now.clone(),
                updated_at: now,
                app_version: APP_VERSION.to_string(),
            },
            content: Content {
                slides: vec![Slide {
                    id: "s1".to_string(),
                    name: "第 1 页".to_string(),
                    notes: String::new(),
                    blocks: vec![],
                }],
            },
            annotations: Annotations { rules: vec![] },
            sources: Sources { sources: vec![] },
            layout: LayoutCfg {
                theme: "default".to_string(),
                font: FontCfg {
                    family: "system-ui".to_string(),
                    h1: 48,
                    body: 24,
                },
                grid: GridCfg { cols: 12, gap: 0.02 },
                colors: ColorsCfg {
                    primary: "#1F6FEB".to_string(),
                    text: "#24292F".to_string(),
                },
                header: HeaderCfg {
                    text: String::new(),
                    show_page: false,
                },
                footer: FooterCfg { text: String::new() },
            },
            extras: std::collections::BTreeMap::new(),
        }
    }

    pub fn touch(&mut self) {
        self.manifest.updated_at = chrono::Utc::now().to_rfc3339();
    }
}
