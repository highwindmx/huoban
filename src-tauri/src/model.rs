//! 活板文档数据模型，字段与 docs/活板-技术设计-V2.md 第 4 章 schema 对齐；
//! V3 §14 的增量字段（theme 对象 / canvas / block.locked / manifest.capabilities）
//! 均为可选并带缺省值：旧文档照常读取，缺省时不写出，保持 v0.0.1 包往返稳定。

use serde::{Deserialize, Serialize};
use serde::ser::SerializeStruct;

pub const FORMAT: &str = "hb";
pub const FORMAT_VERSION: u32 = 1;
pub const APP_VERSION: &str = "0.0.4";

pub const FILE_MANIFEST: &str = "manifest.json";
pub const FILE_CONTENT: &str = "content.json";
pub const FILE_ANNOTATIONS: &str = "annotations.json";
pub const FILE_SOURCES: &str = "sources.json";
pub const FILE_LAYOUT: &str = "layout.json";
/// U7a：可选参考文献库（CSL-JSON 快照 + 来源信息），缺省不写出。
pub const FILE_REFERENCES: &str = "references.json";
/// V5 W1：可选母版/版式部件（masters/layouts），缺省视为内置单母版 + 空白版式。
pub const FILE_LAYOUTS: &str = "layouts.json";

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
    /// V3 §14.2：能力标记（如 ["theme-tokens","table-block"]），缺省不写。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capabilities: Option<Vec<String>>,
    /// V5 W2：可选物理页面尺寸（id/width_px/height_px），缺省 16:9、不写出。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_size: Option<serde_json::Value>,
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

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct BlockBinding {
    #[serde(default)]
    pub source: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub script: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub output: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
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
    /// V3 §14.2：锁定块不可拖动/缩放/编辑，缺省 false 不写出。
    #[serde(default, skip_serializing_if = "is_false")]
    pub locked: bool,
    pub content: serde_json::Value,
    // ---- V5 W1/W2：以下均为可选，缺省值不写出，旧包零迁移 ----
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder: Option<String>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub rotate: f64,
    #[serde(default, skip_serializing_if = "is_false")]
    pub flip_h: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub flip_v: bool,
    #[serde(default = "default_one", skip_serializing_if = "is_one")]
    pub opacity: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shadow: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
}

fn is_false(v: &bool) -> bool {
    !*v
}
fn is_zero(v: &f64) -> bool {
    v.abs() < 1e-9
}
fn default_one() -> f64 {
    1.0
}
fn is_one(v: &f64) -> bool {
    (*v - 1.0).abs() < 1e-9
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Slide {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub notes: String,
    pub blocks: Vec<Block>,
    /// V5 W1：页面所用版式（缺省 blank），块 placeholder 继承用。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layout_id: Option<String>,
    /// V5 W6：隐藏页（本轮仅存储与导出跳过，演示跳过待 W6 开放）。
    #[serde(default, skip_serializing_if = "is_false")]
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    /// 审阅画笔：手写批注笔迹数组（归一化坐标；缺省不写出，旧包零迁移）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ink: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Content {
    pub slides: Vec<Slide>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Source {
    pub id: String,
    /// U3：界面显示名称（缺省为空，前端回退文件名/源 ID）。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    /// 内嵌表（type=inline）在脚本中的变量名（默认 df1/df2…；运行时以 pandas.read_csv 读入）
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub variable: String,
    #[serde(rename = "type")]
    pub source_type: String,
    /// 冻结快照源（模板内置数据）可无外部路径。
    #[serde(default)]
    pub path: String,
    #[serde(default = "default_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub checksum_sha256: String,
    #[serde(default)]
    pub watch: bool,
    #[serde(default)]
    pub last_loaded: String,
    #[serde(default)]
    pub cache: String,
}

fn default_encoding() -> String {
    "utf-8-sig".to_string()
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
    /// U3：规则启用开关，缺省 true（不写出，旧文件往返不变）；停用写 false。
    #[serde(default = "default_true", skip_serializing_if = "is_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

fn is_true(v: &bool) -> bool {
    *v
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

/// V3 §14.1 文档主题配色；`series` 为 6 色数据色板。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PaletteCfg {
    pub primary: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub series: Vec<String>,
}

/// V3 §14.1 文档主题：缺省为内置「墨纸」。
/// 旧文档 `layout.theme` 是字符串 id，这里读取时归一为仅 id；
/// 没有任何覆盖项时仍序列化成字符串，保证旧包往返语义不变。
#[derive(Debug, Clone, PartialEq)]
pub struct ThemeCfg {
    pub id: String,
    pub title_font: Option<String>,
    pub body_font: Option<String>,
    pub palette: Option<PaletteCfg>,
}

impl Default for ThemeCfg {
    fn default() -> Self {
        Self {
            id: "paper-ink".to_string(),
            title_font: None,
            body_font: None,
            palette: None,
        }
    }
}

impl ThemeCfg {
    pub fn is_plain_id(&self) -> bool {
        self.title_font.is_none() && self.body_font.is_none() && self.palette.is_none()
    }
}

impl Serialize for ThemeCfg {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.is_plain_id() {
            return serializer.serialize_str(&self.id);
        }
        let mut st = serializer.serialize_struct("ThemeCfg", 4)?;
        st.serialize_field("id", &self.id)?;
        if let Some(v) = &self.title_font {
            st.serialize_field("title_font", v)?;
        }
        if let Some(v) = &self.body_font {
            st.serialize_field("body_font", v)?;
        }
        if let Some(v) = &self.palette {
            st.serialize_field("palette", v)?;
        }
        st.end()
    }
}

impl<'de> Deserialize<'de> for ThemeCfg {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Full {
            id: String,
            #[serde(default)]
            title_font: Option<String>,
            #[serde(default)]
            body_font: Option<String>,
            #[serde(default)]
            palette: Option<PaletteCfg>,
        }
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Repr {
            Id(String),
            Full(Full),
        }
        match Repr::deserialize(deserializer)? {
            Repr::Id(id) => Ok(ThemeCfg {
                id,
                title_font: None,
                body_font: None,
                palette: None,
            }),
            Repr::Full(f) => Ok(ThemeCfg {
                id: f.id,
                title_font: f.title_font,
                body_font: f.body_font,
                palette: f.palette,
            }),
        }
    }
}

/// V3 §14.1 画布外观（背景 / 网格）；缺省即白底无网格，不写出。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CanvasCfg {
    #[serde(default = "default_canvas_bg")]
    pub background: String,
    #[serde(default)]
    pub show_grid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid: Option<GridCfg>,
}

fn default_canvas_bg() -> String {
    "#FFFFFF".to_string()
}

impl Default for CanvasCfg {
    fn default() -> Self {
        Self {
            background: default_canvas_bg(),
            show_grid: false,
            grid: None,
        }
    }
}

impl CanvasCfg {
    pub fn is_default(&self) -> bool {
        self == &CanvasCfg::default()
    }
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
    #[serde(default)]
    pub theme: ThemeCfg,
    pub font: FontCfg,
    pub grid: GridCfg,
    pub colors: ColorsCfg,
    pub header: HeaderCfg,
    pub footer: FooterCfg,
    /// V3 §14.1 画布背景/网格；缺省（白底无网格）时不写出。
    #[serde(default, skip_serializing_if = "CanvasCfg::is_default")]
    pub canvas: CanvasCfg,
}

/// 文档完整内存态：5 个 JSON + 包内资源字节。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Document {
    pub manifest: Manifest,
    pub content: Content,
    pub annotations: Annotations,
    pub sources: Sources,
    pub layout: LayoutCfg,
    /// U7a：可选参考文献库（references.json，原样 JSON 值）；无该条目时为 None 且不写出。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub references: Option<serde_json::Value>,
    /// V5 W1：可选母版/版式（layouts.json，原样 JSON 值）；无该条目时用内置默认母版。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layouts: Option<serde_json::Value>,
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
                capabilities: None,
                page_size: None,
            },
            content: Content {
                slides: vec![Slide {
                    id: "s1".to_string(),
                    name: "第 1 页".to_string(),
                    notes: String::new(),
                    blocks: vec![],
                    layout_id: None,
                    hidden: false,
                    section: None,
                    ink: None,
                }],
            },
            annotations: Annotations { rules: vec![] },
            sources: Sources { sources: vec![] },
            layout: LayoutCfg {
                theme: ThemeCfg::default(),
                font: FontCfg {
                    family: "system-ui".to_string(),
                    h1: 48,
                    body: 24,
                },
                grid: GridCfg { cols: 12, gap: 0.02 },
                colors: ColorsCfg {
                    primary: "#B4372A".to_string(),
                    text: "#1F2328".to_string(),
                },
                header: HeaderCfg {
                    text: String::new(),
                    show_page: false,
                },
                footer: FooterCfg { text: String::new() },
                canvas: CanvasCfg::default(),
            },
            references: None,
            layouts: None,
            extras: std::collections::BTreeMap::new(),
        }
    }

    pub fn touch(&mut self) {
        self.manifest.updated_at = chrono::Utc::now().to_rfc3339();
    }
}
