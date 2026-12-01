//! Media asset embeddings — Ollama EmbeddingGemma 2 for semantic search + coarse auto-tags.
//!
//! Vectors live in media-assets.db (`asset_embeddings`). Config: userData/media_embed_config.json.
//! Optional image caption via Ollama VLM (`captionModel`); search does not depend on it.

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use reqwest::blocking::Client;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::media_assets::{
    ensure_tag, get_asset, init_schema, load_tags, open_db, set_asset_caption, MediaAsset,
};

const CONFIG_FILENAME: &str = "media_embed_config.json";
const EMBED_DIMS: usize = 768;
const QUERY_PREFIX: &str = "task: search result | query: ";
const MIN_SEMANTIC_SCORE: f32 = 0.18;

// ──────────────────────────────────────────────────
// Config
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaEmbedConfig {
    #[serde(default = "default_enabled")]
    pub enabled: bool,
    /// ollama | dashscope_multimodal | openai_compatible
    #[serde(default = "default_provider")]
    pub provider: String,
    /// 云端向量接口地址（百炼多模态默认 https://dashscope.aliyuncs.com，OpenAI 兼容填 .../v1）
    #[serde(default = "default_api_base_url")]
    pub api_base_url: String,
    /// 云端向量 API Key（仅存本机配置文件，由用户在 UI 填写）
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_base_url")]
    pub ollama_base_url: String,
    #[serde(default = "default_model")]
    pub model: String,
    /// When true, after indexing derive tags from nearest labeled neighbors.
    #[serde(default = "default_auto_tag")]
    pub auto_tag: bool,
    /// openai_compatible | ollama
    #[serde(default = "default_caption_provider")]
    pub caption_provider: String,
    #[serde(default)]
    pub caption_base_url: String,
    #[serde(default)]
    pub caption_api_key: String,
    #[serde(default = "default_caption_model")]
    pub caption_model: String,
    #[serde(default)]
    pub caption_enabled: bool,
}

fn default_enabled() -> bool {
    true
}
fn default_provider() -> String {
    "summary_only".into()
}
fn default_api_base_url() -> String {
    "https://dashscope.aliyuncs.com".into()
}
fn default_base_url() -> String {
    "http://127.0.0.1:11434".into()
}
fn default_model() -> String {
    "embeddinggemma-2".into()
}
fn default_auto_tag() -> bool {
    true
}
fn default_caption_provider() -> String {
    "openai_compatible".into()
}
fn default_caption_model() -> String {
    "qwen3.8-flash".into()
}

impl Default for MediaEmbedConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            provider: default_provider(),
            api_base_url: default_api_base_url(),
            api_key: String::new(),
            ollama_base_url: default_base_url(),
            model: default_model(),
            auto_tag: true,
            caption_provider: default_caption_provider(),
            caption_base_url: String::new(),
            caption_api_key: String::new(),
            caption_model: default_caption_model(),
            caption_enabled: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaEmbedConfigSave {
    pub enabled: Option<bool>,
    pub provider: Option<String>,
    pub api_base_url: Option<String>,
    pub api_key: Option<String>,
    pub ollama_base_url: Option<String>,
    pub model: Option<String>,
    pub auto_tag: Option<bool>,
    pub caption_provider: Option<String>,
    pub caption_base_url: Option<String>,
    pub caption_api_key: Option<String>,
    pub caption_model: Option<String>,
    pub caption_enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionProviderOverride {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

fn config_path(user_data: &Path) -> PathBuf {
    user_data.join(CONFIG_FILENAME)
}

pub fn load_config(user_data: &Path) -> MediaEmbedConfig {
    let path = config_path(user_data);
    match fs::read_to_string(&path) {
        Ok(s) => serde_json::from_str(&s).unwrap_or_default(),
        Err(_) => MediaEmbedConfig::default(),
    }
}

fn save_config(user_data: &Path, cfg: &MediaEmbedConfig) -> Result<(), String> {
    if let Some(parent) = config_path(user_data).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let s = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(config_path(user_data), s).map_err(|e| e.to_string())
}

// ──────────────────────────────────────────────────
// State
// ──────────────────────────────────────────────────

#[derive(Debug, Clone)]
pub struct CaptionJob {
    pub status: String, // running | error
    pub error: Option<String>,
    pub started_at: i64,
}

pub struct MediaEmbedState {
    pub user_data_dir: PathBuf,
    pub indexing: AtomicBool,
    pub cancel_index: AtomicBool,
    pub caption_jobs: Mutex<HashMap<String, CaptionJob>>,
}

pub type SharedMediaEmbedState = Arc<MediaEmbedState>;

pub fn init(app: &AppHandle) -> SharedMediaEmbedState {
    let data_dir = app.path().app_data_dir().unwrap_or_else(|_| {
        dirs::data_dir()
            .map(|d| d.join("com.xiyangxie.eva"))
            .unwrap_or_else(|| PathBuf::from("./"))
    });
    let user_data = data_dir.join("userData");
    let _ = fs::create_dir_all(&user_data);
    // Ensure schema has embeddings table
    if let Ok(conn) = open_db(&user_data) {
        let _ = init_schema(&conn);
        let _ = ensure_embed_schema(&conn);
    }
    Arc::new(MediaEmbedState {
        user_data_dir: user_data,
        indexing: AtomicBool::new(false),
        cancel_index: AtomicBool::new(false),
        caption_jobs: Mutex::new(HashMap::new()),
    })
}

pub fn ensure_embed_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS asset_embeddings (
            asset_id     TEXT PRIMARY KEY,
            model        TEXT NOT NULL,
            dims         INTEGER NOT NULL,
            embedding    BLOB NOT NULL,
            indexed_at   INTEGER NOT NULL,
            status       TEXT NOT NULL DEFAULT 'ok',
            error_msg    TEXT,
            FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_asset_embeddings_status ON asset_embeddings(status);

        CREATE TABLE IF NOT EXISTS embed_queue (
            asset_id    TEXT PRIMARY KEY,
            enqueued_at INTEGER NOT NULL,
            attempts    INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE CASCADE
        );
        ",
    )
    .map_err(|e| e.to_string())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

// ──────────────────────────────────────────────────
// Vector helpers
// ──────────────────────────────────────────────────

fn f32_vec_to_bytes(v: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 4);
    for x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
    out
}

fn bytes_to_f32_vec(bytes: &[u8]) -> Vec<f32> {
    bytes
        .chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

fn l2_normalize(v: &mut [f32]) {
    let mut sum = 0.0f32;
    for x in v.iter() {
        sum += *x * *x;
    }
    let norm = sum.sqrt();
    if norm > 1e-12 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

fn cosine(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    let mut dot = 0.0f32;
    for i in 0..n {
        dot += a[i] * b[i];
    }
    dot
}

// ──────────────────────────────────────────────────
// Ollama client
// ──────────────────────────────────────────────────

fn http_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())
}

#[derive(Debug, Deserialize)]
struct EmbedResponse {
    embeddings: Vec<Vec<f32>>,
}

/// Parse float vector from JSON array and L2-normalize.
fn parse_and_normalize_vec(arr: &[Value]) -> Result<Vec<f32>, String> {
    let mut vec: Vec<f32> = arr
        .iter()
        .filter_map(|x| x.as_f64().map(|f| f as f32))
        .collect();
    if vec.len() < 32 {
        return Err(format!("embedding 维度异常: {}", vec.len()));
    }
    l2_normalize(&mut vec);
    Ok(vec)
}

/// DashScope 多模态向量（支持 tongyi-embedding-vision-flash / qwen3-vl-embedding 等）
fn dashscope_multimodal_embed(cfg: &MediaEmbedConfig, content: Value) -> Result<Vec<f32>, String> {
    let api_key = cfg.api_key.trim();
    if api_key.is_empty() {
        return Err("请先在「智能」设置中填写百炼 API Key".into());
    }
    let client = http_client()?;
    let base = cfg.api_base_url.trim().trim_end_matches('/');
    let url = if base.ends_with("/multimodal-embedding") {
        base.to_string()
    } else if base.ends_with("/api/v1") {
        format!("{}/services/embeddings/multimodal-embedding/multimodal-embedding", base)
    } else {
        format!("{}/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding", base)
    };
    let model = if cfg.model.trim().is_empty() {
        "tongyi-embedding-vision-flash"
    } else {
        cfg.model.trim()
    };
    let body = json!({
        "model": model,
        "input": {
            "contents": [content]
        }
    });
    let resp = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .map_err(|e| format!("百炼多模态向量请求失败: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let t = resp.text().unwrap_or_default();
        return Err(format!("百炼多模态向量 HTTP {status}: {t}"));
    }
    let val: Value = resp
        .json()
        .map_err(|e| format!("百炼多模态向量响应解析失败: {e}"))?;
    let arr = val
        .pointer("/output/embeddings/0/embedding")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("百炼多模态向量返回格式异常: {val}"))?;
    parse_and_normalize_vec(arr)
}

/// 通用 OpenAI 兼容文本向量（支持百炼 qwen3.7-text-embedding-flash / text-embedding-v4、OpenAI 等）
fn openai_compatible_embed_text(cfg: &MediaEmbedConfig, text: &str) -> Result<Vec<f32>, String> {
    let api_key = cfg.api_key.trim();
    if api_key.is_empty() {
        return Err("请先在「智能」设置中填写 Embedding API Key".into());
    }
    let client = http_client()?;
    let base = cfg.api_base_url.trim().trim_end_matches('/');
    let url = if base.ends_with("/embeddings") {
        base.to_string()
    } else {
        format!("{}/embeddings", base)
    };
    let model = if cfg.model.trim().is_empty() {
        "qwen3.7-text-embedding-flash"
    } else {
        cfg.model.trim()
    };
    let body = json!({
        "model": model,
        "input": text,
    });
    let resp = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&body)
        .send()
        .map_err(|e| format!("Embedding API 请求失败: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let t = resp.text().unwrap_or_default();
        return Err(format!("Embedding API HTTP {status}: {t}"));
    }
    let val: Value = resp
        .json()
        .map_err(|e| format!("Embedding API 响应解析失败: {e}"))?;
    let arr = val
        .pointer("/data/0/embedding")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("Embedding API 返回格式异常: {val}"))?;
    parse_and_normalize_vec(arr)
}

/// 统一文本向量入口（根据 cfg.provider 分发）
pub fn provider_embed_text(cfg: &MediaEmbedConfig, text: &str, is_query: bool) -> Result<Vec<f32>, String> {
    match cfg.provider.as_str() {
        "dashscope_multimodal" => dashscope_multimodal_embed(cfg, json!({ "text": text })),
        "openai_compatible" => openai_compatible_embed_text(cfg, text),
        _ => {
            let input = if is_query {
                format!("{}{}", QUERY_PREFIX, text)
            } else {
                text.to_string()
            };
            ollama_embed_text(cfg, &input)
        }
    }
}

/// 统一图片向量入口（根据 cfg.provider 分发）
pub fn provider_embed_image(
    cfg: &MediaEmbedConfig,
    image_bytes: &[u8],
    hint: &str,
) -> Result<Vec<f32>, String> {
    match cfg.provider.as_str() {
        "dashscope_multimodal" => {
            let data_uri = format!("data:image/jpeg;base64,{}", B64.encode(image_bytes));
            dashscope_multimodal_embed(cfg, json!({ "image": data_uri }))
        }
        "openai_compatible" => Err("openai_compatible is text-only".into()),
        _ => ollama_embed_image(cfg, image_bytes, hint),
    }
}

/// Embed text via Ollama /api/embed.
pub fn ollama_embed_text(cfg: &MediaEmbedConfig, text: &str) -> Result<Vec<f32>, String> {
    let client = http_client()?;
    let url = format!(
        "{}/api/embed",
        cfg.ollama_base_url.trim_end_matches('/')
    );
    let body = json!({
        "model": cfg.model,
        "input": text,
        "dimensions": EMBED_DIMS,
    });
    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .map_err(|e| format!("ollama embed request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let t = resp.text().unwrap_or_default();
        return Err(format!("ollama embed HTTP {status}: {t}"));
    }
    let parsed: EmbedResponse = resp
        .json()
        .map_err(|e| format!("ollama embed parse: {e}"))?;
    let mut vec = parsed
        .embeddings
        .into_iter()
        .next()
        .ok_or_else(|| "ollama returned empty embeddings".to_string())?;
    if vec.len() > EMBED_DIMS {
        vec.truncate(EMBED_DIMS);
    }
    if vec.len() != EMBED_DIMS {
        return Err(format!(
            "unexpected embedding dims: got {}, want {}",
            vec.len(),
            EMBED_DIMS
        ));
    }
    l2_normalize(&mut vec);
    Ok(vec)
}

/// Try multimodal image embed. Ollama may accept `images` on /api/embed; if not, fall back to
/// a text descriptor from filename (weak) — caller should prefer real image paths.
pub fn ollama_embed_image(
    cfg: &MediaEmbedConfig,
    image_bytes: &[u8],
    _hint: &str,
) -> Result<Vec<f32>, String> {
    let client = http_client()?;
    let url = format!(
        "{}/api/embed",
        cfg.ollama_base_url.trim_end_matches('/')
    );
    let b64 = B64.encode(image_bytes);

    // Ollama multimodal embed: require <|image|> placeholder + images[] (empty input yields 0-dim).
    let body = json!({
        "model": cfg.model,
        "input": "<|image|>",
        "images": [b64],
        "dimensions": EMBED_DIMS,
    });
    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .map_err(|e| format!("ollama image embed request failed: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let t = resp.text().unwrap_or_default();
        return Err(format!("ollama image embed HTTP {status}: {t}"));
    }
    let parsed: EmbedResponse = resp
        .json()
        .map_err(|e| format!("ollama image embed parse: {e}"))?;
    let mut vec = parsed
        .embeddings
        .into_iter()
        .next()
        .ok_or_else(|| "ollama returned empty image embeddings".to_string())?;
    if vec.len() > EMBED_DIMS {
        vec.truncate(EMBED_DIMS);
    }
    if vec.len() != EMBED_DIMS {
        return Err(format!(
            "unexpected image embedding dims: got {}, want {}",
            vec.len(),
            EMBED_DIMS
        ));
    }
    l2_normalize(&mut vec);
    Ok(vec)
}

fn read_bytes_from_path(path: &Path) -> Result<Vec<u8>, String> {
    let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}

fn download_bytes(url: &str) -> Result<Vec<u8>, String> {
    let client = http_client()?;
    let resp = client
        .get(url)
        .send()
        .map_err(|e| format!("download failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("download HTTP {}", resp.status()));
    }
    // Cap ~8MB for embed thumbs
    let bytes = resp.bytes().map_err(|e| e.to_string())?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("image too large for embed (>8MB)".into());
    }
    Ok(bytes.to_vec())
}

fn shrink_image_jpeg(bytes: &[u8], max_side: u32) -> Result<Vec<u8>, String> {
    let img = image::load_from_memory(bytes).map_err(|e| e.to_string())?;
    let img = img.thumbnail(max_side, max_side);
    let mut out = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut out);
    img.write_to(&mut cursor, image::ImageFormat::Jpeg)
        .map_err(|e| e.to_string())?;
    Ok(out)
}

// ──────────────────────────────────────────────────
// Queue / index
// ──────────────────────────────────────────────────

pub fn enqueue_asset(user_data: &Path, asset_id: &str) -> Result<(), String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;
    conn.execute(
        "INSERT INTO embed_queue (asset_id, enqueued_at, attempts) VALUES (?1, ?2, 0)
         ON CONFLICT(asset_id) DO UPDATE SET enqueued_at = excluded.enqueued_at",
        params![asset_id, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn store_embedding(
    conn: &Connection,
    asset_id: &str,
    model: &str,
    vec: &[f32],
) -> Result<(), String> {
    let blob = f32_vec_to_bytes(vec);
    conn.execute(
        "INSERT INTO asset_embeddings (asset_id, model, dims, embedding, indexed_at, status, error_msg)
         VALUES (?1, ?2, ?3, ?4, ?5, 'ok', NULL)
         ON CONFLICT(asset_id) DO UPDATE SET
           model = excluded.model,
           dims = excluded.dims,
           embedding = excluded.embedding,
           indexed_at = excluded.indexed_at,
           status = 'ok',
           error_msg = NULL",
        params![asset_id, model, vec.len() as i64, blob, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    let _ = conn.execute("DELETE FROM embed_queue WHERE asset_id = ?1", params![asset_id]);
    Ok(())
}

fn store_embed_error(conn: &Connection, asset_id: &str, model: &str, err: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO asset_embeddings (asset_id, model, dims, embedding, indexed_at, status, error_msg)
         VALUES (?1, ?2, 0, X'', ?3, 'error', ?4)
         ON CONFLICT(asset_id) DO UPDATE SET
           status = 'error',
           error_msg = excluded.error_msg,
           indexed_at = excluded.indexed_at,
           model = excluded.model",
        params![asset_id, model, now_ms(), err],
    )
    .map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE embed_queue SET attempts = attempts + 1 WHERE asset_id = ?1",
        params![asset_id],
    )
    .ok();
    Ok(())
}

/// Index one asset: optional VLM caption (when caption_enabled) → image/text embedding → optional auto-tag.
pub fn index_asset(user_data: &Path, asset_id: &str) -> Result<IndexOneResult, String> {
    index_asset_with_override(user_data, asset_id, None)
}

pub fn index_asset_with_override(
    user_data: &Path,
    asset_id: &str,
    ai_provider: Option<&CaptionProviderOverride>,
) -> Result<IndexOneResult, String> {
    let cfg = load_config(user_data);
    if !cfg.enabled {
        return Err("media embed is disabled in settings".into());
    }
    let mut asset = get_asset(user_data, asset_id)?.ok_or_else(|| "asset not found".to_string())?;
    let started = Instant::now();

    // 仅 AI 总结模式：无需向量引擎，图片走视觉模型生成 1~2 句中文描述后即标记已索引
    if cfg.provider == "summary_only" {
        let is_image = asset.media_kind == "image"
            || asset.mime_type.to_lowercase().starts_with("image/");
        if is_image
            && asset
                .caption
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
        {
            if let Err(e) = generate_caption_with_override(user_data, asset_id, ai_provider) {
                let conn = open_db(user_data)?;
                ensure_embed_schema(&conn)?;
                store_embed_error(&conn, asset_id, "summary-only", &e)?;
                return Ok(IndexOneResult {
                    asset_id: asset_id.to_string(),
                    ok: false,
                    modality: "summary".into(),
                    elapsed_ms: started.elapsed().as_millis() as i64,
                    tags_added: vec![],
                    error: Some(e),
                });
            }
        }
        let conn = open_db(user_data)?;
        init_schema(&conn)?;
        ensure_embed_schema(&conn)?;
        let model_label = if cfg.caption_model.trim().is_empty() {
            "summary-only".to_string()
        } else {
            format!("summary:{}", cfg.caption_model.trim())
        };
        store_embedding(&conn, asset_id, &model_label, &[])?;
        return Ok(IndexOneResult {
            asset_id: asset_id.to_string(),
            ok: true,
            modality: "summary".into(),
            elapsed_ms: started.elapsed().as_millis() as i64,
            tags_added: vec![],
            error: None,
        });
    }

    // 若开启了视觉总结，索引图片时顺手生成中文描述（失败不阻断向量索引）
    let is_image = asset.media_kind == "image"
        || asset.mime_type.to_lowercase().starts_with("image/");
    if cfg.caption_enabled
        && is_image
        && asset
            .caption
            .as_deref()
            .map(|s| s.trim().is_empty())
            .unwrap_or(true)
    {
        if let Err(e) = generate_caption_with_override(user_data, asset_id, ai_provider) {
            log::warn!("[MediaEmbed] auto caption skipped for {}: {}", asset_id, e);
        } else if let Ok(Some(refreshed)) = get_asset(user_data, asset_id) {
            asset = refreshed;
        }
    }

    let used_modality: String;
    let vec = match embed_asset_vector(&cfg, &asset) {
        Ok((v, modality)) => {
            used_modality = modality;
            v
        }
        Err(e) => {
            let conn = open_db(user_data)?;
            ensure_embed_schema(&conn)?;
            store_embed_error(&conn, asset_id, &cfg.model, &e)?;
            return Ok(IndexOneResult {
                asset_id: asset_id.to_string(),
                ok: false,
                modality: "none".into(),
                elapsed_ms: started.elapsed().as_millis() as i64,
                tags_added: vec![],
                error: Some(e),
            });
        }
    };

    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;
    store_embedding(&conn, asset_id, &cfg.model, &vec)?;

    let mut tags_added = Vec::new();
    if cfg.auto_tag {
        tags_added = auto_tag_from_neighbors(&conn, asset_id, &vec, 5)?;
    }

    Ok(IndexOneResult {
        asset_id: asset_id.to_string(),
        ok: true,
        modality: used_modality,
        elapsed_ms: started.elapsed().as_millis() as i64,
        tags_added,
        error: None,
    })
}

fn embed_asset_vector(
    cfg: &MediaEmbedConfig,
    asset: &MediaAsset,
) -> Result<(Vec<f32>, String), String> {
    let is_image = asset.media_kind == "image"
        || asset.mime_type.to_lowercase().starts_with("image/");
    let supports_image_embed = cfg.provider != "openai_compatible";

    if is_image && supports_image_embed {
        // 1) local_path
        if let Some(ref lp) = asset.local_path {
            let p = Path::new(lp);
            if p.is_file() {
                if let Ok(raw) = read_bytes_from_path(p) {
                    let jpeg = shrink_image_jpeg(&raw, 512).unwrap_or(raw);
                    if let Ok(v) = provider_embed_image(cfg, &jpeg, &asset.filename) {
                        return Ok((v, "image".into()));
                    }
                }
            }
        }
        // 2) cdn_url download
        if let Some(ref url) = asset.cdn_url {
            if let Ok(raw) = download_bytes(url) {
                let jpeg = shrink_image_jpeg(&raw, 512).unwrap_or(raw);
                if let Ok(v) = provider_embed_image(cfg, &jpeg, &asset.filename) {
                    return Ok((v, "image".into()));
                }
            }
        }
    }

    // 富文本向量（包含文件名、目录、标签、AI 描述、摘要、提示词、备注）
    let tag_names: Vec<String> = asset.tags.iter().map(|t| t.name.clone()).collect();
    let mut parts: Vec<String> = Vec::new();
    parts.push(asset.filename.clone());
    if let Some(ref rp) = asset.rel_path {
        if !rp.trim().is_empty() {
            parts.push(rp.clone());
        }
    }
    if let Some(ref cap) = asset.caption {
        if !cap.trim().is_empty() {
            parts.push(cap.clone());
        }
    }
    if let Some(ref sum) = asset.summary {
        if !sum.trim().is_empty() {
            parts.push(sum.clone());
        }
    }
    if let Some(ref pr) = asset.prompt {
        if !pr.trim().is_empty() {
            parts.push(pr.clone());
        }
    }
    if let Some(ref notes) = asset.notes {
        if !notes.trim().is_empty() {
            parts.push(notes.clone());
        }
    }
    if !tag_names.is_empty() {
        parts.push(tag_names.join(" "));
    }
    let text = parts.join(" | ");
    let v = provider_embed_text(cfg, text.trim(), false)?;
    Ok((v, "text".into()))
}

fn auto_tag_from_neighbors(
    conn: &Connection,
    asset_id: &str,
    query: &[f32],
    k: usize,
) -> Result<Vec<String>, String> {
    // Skip if asset already has any tags
    let existing = load_tags(conn, asset_id);
    if !existing.is_empty() {
        return Ok(vec![]);
    }

    let mut stmt = conn
        .prepare(
            "SELECT asset_id, embedding FROM asset_embeddings WHERE status = 'ok' AND asset_id != ?1",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![asset_id], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
        })
        .map_err(|e| e.to_string())?;

    let mut scored: Vec<(String, f32)> = Vec::new();
    for row in rows.flatten() {
        let (id, blob) = row;
        let v = bytes_to_f32_vec(&blob);
        if v.len() != query.len() {
            continue;
        }
        scored.push((id, cosine(query, &v)));
    }
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    scored.truncate(k.max(1));

    use std::collections::HashMap;
    let mut tag_votes: HashMap<String, f32> = HashMap::new();
    for (nid, score) in &scored {
        if *score < 0.35 {
            continue;
        }
        for t in load_tags(conn, nid) {
            if t.kind == "purpose" && t.name == "piclist" {
                continue;
            }
            *tag_votes.entry(t.name).or_insert(0.0) += score;
        }
    }
    let mut ranked: Vec<(String, f32)> = tag_votes.into_iter().collect();
    ranked.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let picks: Vec<String> = ranked
        .into_iter()
        .take(5)
        .map(|(n, _)| n)
        .collect();
    if picks.is_empty() {
        return Ok(vec![]);
    }

    for name in &picks {
        if let Ok(tag_id) = ensure_tag(conn, name, "auto") {
            let _ = conn.execute(
                "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                params![asset_id, tag_id],
            );
        }
    }
    // Refresh FTS tags
    let all_tags = load_tags(conn, asset_id);
    let tag_str = all_tags
        .iter()
        .map(|t| t.name.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let (filename, prompt, notes): (String, String, String) = conn
        .query_row(
            "SELECT filename, COALESCE(prompt,''), COALESCE(notes,'') FROM assets WHERE id = ?1",
            params![asset_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .unwrap_or_default();
    let _ = conn.execute("DELETE FROM assets_fts WHERE id = ?1", params![asset_id]);
    let _ = conn.execute(
        "INSERT INTO assets_fts (id, filename, prompt, notes, tags) VALUES (?1,?2,?3,?4,?5)",
        params![asset_id, filename, prompt, notes, tag_str],
    );

    Ok(picks)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexOneResult {
    pub asset_id: String,
    pub ok: bool,
    pub modality: String,
    pub elapsed_ms: i64,
    pub tags_added: Vec<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexBatchResult {
    pub processed: i64,
    pub succeeded: i64,
    pub failed: i64,
    pub remaining: i64,
    pub results: Vec<IndexOneResult>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbedStats {
    pub total_assets: i64,
    pub indexed: i64,
    pub errors: i64,
    pub queued: i64,
    pub model: String,
    pub enabled: bool,
    /// Background index worker is running.
    pub indexing: bool,
}

pub fn embed_stats(user_data: &Path) -> Result<EmbedStats, String> {
    embed_stats_ex(user_data, false)
}

pub fn embed_stats_ex(user_data: &Path, indexing: bool) -> Result<EmbedStats, String> {
    let cfg = load_config(user_data);
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM assets", [], |r| r.get(0))
        .unwrap_or(0);
    let indexed: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM asset_embeddings WHERE status = 'ok'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let errors: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM asset_embeddings WHERE status = 'error'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let queued: i64 = conn
        .query_row("SELECT COUNT(*) FROM embed_queue", [], |r| r.get(0))
        .unwrap_or(0);
    Ok(EmbedStats {
        total_assets: total,
        indexed,
        errors,
        queued,
        model: cfg.model,
        enabled: cfg.enabled,
        indexing,
    })
}

/// Enqueue all assets (or assets under folder_prefix) missing a successful embedding.
pub fn enqueue_missing(user_data: &Path) -> Result<i64, String> {
    enqueue_missing_in_folder(user_data, None)
}

pub fn enqueue_missing_in_folder(
    user_data: &Path,
    folder_prefix: Option<&str>,
) -> Result<i64, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;

    let trimmed_prefix = folder_prefix
        .map(|s| s.trim().trim_matches('/').to_string())
        .filter(|s| !s.is_empty());

    let ids: Vec<String> = if let Some(ref prefix) = trimmed_prefix {
        // 按指定目录建索引时，先清空旧队列避免顺带索引到其他私密目录
        let _ = conn.execute("DELETE FROM embed_queue", []);
        let like_pat = format!("{}/%", prefix);
        let mut stmt = conn
            .prepare(
                "SELECT a.id FROM assets a
                 LEFT JOIN asset_embeddings e ON e.asset_id = a.id AND e.status = 'ok'
                 WHERE e.asset_id IS NULL
                   AND (a.rel_path = ?1 OR a.rel_path LIKE ?2)
                 ORDER BY a.created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![prefix, like_pat], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    } else {
        let mut stmt = conn
            .prepare(
                "SELECT a.id FROM assets a
                 LEFT JOIN asset_embeddings e ON e.asset_id = a.id AND e.status = 'ok'
                 WHERE e.asset_id IS NULL
                 ORDER BY a.created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let n = ids.len() as i64;
    let base = now_ms();
    for (i, id) in ids.into_iter().enumerate() {
        let ts = base - i as i64;
        let _ = conn.execute(
            "INSERT INTO embed_queue (asset_id, enqueued_at, attempts) VALUES (?1, ?2, 0)
             ON CONFLICT(asset_id) DO NOTHING",
            params![id, ts],
        );
    }
    Ok(n)
}

pub fn process_queue(user_data: &Path, limit: i64) -> Result<IndexBatchResult, String> {
    process_queue_with_override(user_data, limit, None)
}

pub fn process_queue_with_override(
    user_data: &Path,
    limit: i64,
    ai_provider: Option<&CaptionProviderOverride>,
) -> Result<IndexBatchResult, String> {
    let cfg = load_config(user_data);
    if !cfg.enabled {
        return Err("media embed is disabled".into());
    }
    let conn = open_db(user_data)?;
    ensure_embed_schema(&conn)?;
    let lim = limit.max(1).min(50);
    // Prefer newest assets first (join created_at), not oldest enqueued.
    let mut stmt = conn
        .prepare(
            "SELECT q.asset_id FROM embed_queue q
             INNER JOIN assets a ON a.id = q.asset_id
             ORDER BY a.created_at DESC, q.enqueued_at DESC
             LIMIT ?1",
        )
        .map_err(|e| e.to_string())?;
    let ids: Vec<String> = stmt
        .query_map(params![lim], |r| r.get(0))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);
    drop(conn);

    let mut results = Vec::new();
    let mut ok = 0i64;
    let mut fail = 0i64;
    for id in ids {
        match index_asset_with_override(user_data, &id, ai_provider) {
            Ok(r) => {
                if r.ok {
                    ok += 1;
                } else {
                    fail += 1;
                }
                results.push(r);
            }
            Err(e) => {
                fail += 1;
                results.push(IndexOneResult {
                    asset_id: id,
                    ok: false,
                    modality: "none".into(),
                    elapsed_ms: 0,
                    tags_added: vec![],
                    error: Some(e),
                });
            }
        }
    }
    let remaining = {
        let conn = open_db(user_data)?;
        conn.query_row("SELECT COUNT(*) FROM embed_queue", [], |r| r.get(0))
            .unwrap_or(0)
    };
    Ok(IndexBatchResult {
        processed: (ok + fail),
        succeeded: ok,
        failed: fail,
        remaining,
        results,
    })
}

// ──────────────────────────────────────────────────
// Semantic search
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticHit {
    pub asset: MediaAsset,
    pub score: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSearchResult {
    pub items: Vec<SemanticHit>,
    pub total: i64,
    pub elapsed_ms: i64,
}

/// 无向量模式：直接让 AI 阅读资源库的 1~2 句中文描述来挑出最匹配的文件（透明、精准、走 Token Plan）
fn llm_summary_search(
    user_data: &Path,
    cfg: &MediaEmbedConfig,
    query: &str,
    limit: i64,
    media_kind: Option<&str>,
    cloud_filter: Option<&str>,
    ai_provider: Option<&CaptionProviderOverride>,
) -> Result<SemanticSearchResult, String> {
    let started = Instant::now();
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;

    let kind_filter = media_kind
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "all");
    let cf = cloud_filter.map(|s| s.trim().to_string()).unwrap_or_default();

    let mut stmt = conn
        .prepare(
            "SELECT id, filename, media_kind, COALESCE(cdn_url, ''), COALESCE(rel_path, ''),
                    COALESCE(caption, ''), COALESCE(summary, ''), COALESCE(notes, '')
             FROM assets
             ORDER BY created_at DESC
             LIMIT 1000",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, String>(6)?,
                r.get::<_, String>(7)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut catalog_lines: Vec<String> = Vec::new();
    let mut valid_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
    for (id, filename, kind, cdn_url, rel_path, caption, summary, notes) in rows.flatten() {
        if let Some(ref k) = kind_filter {
            if &kind != k {
                continue;
            }
        }
        if cf == "cloud" && cdn_url.trim().is_empty() {
            continue;
        }
        if cf == "local" && !cdn_url.trim().is_empty() {
            continue;
        }
        let desc = if !caption.trim().is_empty() {
            caption.trim().to_string()
        } else if !summary.trim().is_empty() {
            summary.trim().to_string()
        } else if !notes.trim().is_empty() {
            notes.trim().to_string()
        } else {
            String::new()
        };
        let short_desc: String = desc.chars().take(120).collect();
        let line = if short_desc.is_empty() {
            format!("{} | {} | {}", id, filename, rel_path)
        } else {
            format!("{} | {} | {} | {}", id, filename, rel_path, short_desc)
        };
        valid_ids.insert(id);
        catalog_lines.push(line);
    }

    if catalog_lines.is_empty() {
        return Ok(SemanticSearchResult {
            items: vec![],
            total: 0,
            elapsed_ms: started.elapsed().as_millis() as i64,
        });
    }

    // 决定调用的对话模型配置（复用 EVA 当前激活的 AI 供应商）
    let (base_url, api_key, model) = if !cfg.caption_api_key.trim().is_empty()
        && !cfg.caption_base_url.trim().is_empty()
    {
        (
            cfg.caption_base_url.trim().to_string(),
            cfg.caption_api_key.trim().to_string(),
            if cfg.caption_model.trim().is_empty() {
                "qwen3.8-flash".to_string()
            } else {
                cfg.caption_model.trim().to_string()
            },
        )
    } else if let Some(ov) = ai_provider {
        if ov.api_key.trim().is_empty() || ov.base_url.trim().is_empty() {
            return Err("请先在「设置 → AI 供应商」配置 API Key".into());
        }
        let m = if !cfg.caption_model.trim().is_empty() {
            cfg.caption_model.trim().to_string()
        } else {
            ov.model.trim().to_string()
        };
        (ov.base_url.trim().to_string(), ov.api_key.trim().to_string(), m)
    } else {
        return Err("请先在「设置 → AI 供应商」配置 API Key，即可使用 AI 读描述找文件".into());
    };

    let lim = limit.max(1).min(50);
    let prompt = format!(
        "你是资源库搜索助手。下面每行是一个素材：`id | 文件名 | 目录 | AI描述`。\n\
        请根据用户的查找意图，挑出最相关的素材 id（最多 {} 条，按相关度从高到低排序；如果不相关不要硬凑）。\n\
        只输出严格的 JSON 字符串数组，例如 [\"id1\",\"id2\"]，不要任何解释或代码块。\n\n\
        【用户查找】：{}\n\n\
        【素材清单】：\n{}",
        lim,
        query,
        catalog_lines.join("\n")
    );

    let client = http_client()?;
    let base = base_url.trim_end_matches('/');
    let url = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{}/chat/completions", base)
    };
    let body = json!({
        "model": model,
        "temperature": 0.1,
        "messages": [
            { "role": "system", "content": "只输出匹配到的素材 id 的 JSON 字符串数组。" },
            { "role": "user", "content": prompt }
        ]
    });
    let resp = client
        .post(&url)
        .bearer_auth(&api_key)
        .json(&body)
        .send()
        .map_err(|e| format!("AI 检索请求失败: {e}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let t = resp.text().unwrap_or_default();
        return Err(format!("AI 检索 HTTP {status}: {t}"));
    }
    let val: Value = resp.json().map_err(|e| format!("AI 检索解析失败: {e}"))?;
    let mut content = val
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();
    if let Some(idx) = content.rfind("</think>") {
        content = content[idx + "</think>".len()..].trim().to_string();
    }

    let picked_ids: Vec<String> = if let (Some(s), Some(e)) = (content.find('['), content.rfind(']')) {
        if e > s {
            serde_json::from_str::<Vec<String>>(&content[s..=e]).unwrap_or_default()
        } else {
            vec![]
        }
    } else {
        vec![]
    };

    let mut items = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (idx, id) in picked_ids.into_iter().enumerate() {
        if !valid_ids.contains(&id) || !seen.insert(id.clone()) {
            continue;
        }
        if let Ok(Some(asset)) = get_asset(user_data, &id) {
            items.push(SemanticHit {
                asset,
                score: 1.0 - (idx as f32) * 0.01,
            });
        }
    }
    let total = items.len() as i64;
    Ok(SemanticSearchResult {
        items,
        total,
        elapsed_ms: started.elapsed().as_millis() as i64,
    })
}

pub fn semantic_search(
    user_data: &Path,
    query: &str,
    limit: i64,
    media_kind: Option<&str>,
    cloud_filter: Option<&str>,
) -> Result<SemanticSearchResult, String> {
    semantic_search_with_override(user_data, query, limit, media_kind, cloud_filter, None)
}

pub fn semantic_search_with_override(
    user_data: &Path,
    query: &str,
    limit: i64,
    media_kind: Option<&str>,
    cloud_filter: Option<&str>,
    ai_provider: Option<&CaptionProviderOverride>,
) -> Result<SemanticSearchResult, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("query is empty".into());
    }
    let cfg = load_config(user_data);
    if !cfg.enabled {
        return Err("media embed is disabled".into());
    }
    if cfg.provider == "summary_only" {
        return llm_summary_search(user_data, &cfg, q, limit, media_kind, cloud_filter, ai_provider);
    }
    let started = Instant::now();
    let qvec = provider_embed_text(&cfg, q, true)?;

    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;

    let kind_filter = media_kind
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "all");
    let cf = cloud_filter.map(|s| s.trim().to_string()).unwrap_or_default();

    // 1. 向量检索（仅保留高于阈值 MIN_SEMANTIC_SCORE 的候选）
    let mut stmt = conn
        .prepare(
            "SELECT e.asset_id, e.embedding, a.media_kind, COALESCE(a.cdn_url, '')
             FROM asset_embeddings e
             INNER JOIN assets a ON a.id = e.asset_id
             WHERE e.status = 'ok'",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, Vec<u8>>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;

    let mut vec_scored: Vec<(String, f32)> = Vec::new();
    for row in rows.flatten() {
        let (id, blob, kind, cdn_url) = row;
        if let Some(ref k) = kind_filter {
            if &kind != k {
                continue;
            }
        }
        if cf == "cloud" && cdn_url.trim().is_empty() {
            continue;
        }
        if cf == "local" && !cdn_url.trim().is_empty() {
            continue;
        }
        let v = bytes_to_f32_vec(&blob);
        if v.len() != qvec.len() {
            continue;
        }
        let sim = cosine(&qvec, &v);
        if sim >= MIN_SEMANTIC_SCORE {
            vec_scored.push((id, sim));
        }
    }
    vec_scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    // 2. FTS5 关键词召回（与语义结果做 RRF 混合融合）
    let fts_q = if q.contains(' ') {
        format!("\"{}\"", q.replace('"', ""))
    } else {
        format!("{}*", q.replace('"', ""))
    };
    let mut fts_ids: Vec<String> = Vec::new();
    if let Ok(mut fstmt) = conn.prepare(
        "SELECT f.id, a.media_kind, COALESCE(a.cdn_url, '')
         FROM assets_fts f
         INNER JOIN assets a ON a.id = f.id
         WHERE assets_fts MATCH ?1
         LIMIT 50",
    ) {
        if let Ok(frows) = fstmt.query_map(params![fts_q], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        }) {
            for (id, kind, cdn_url) in frows.flatten() {
                if let Some(ref k) = kind_filter {
                    if &kind != k {
                        continue;
                    }
                }
                if cf == "cloud" && cdn_url.trim().is_empty() {
                    continue;
                }
                if cf == "local" && !cdn_url.trim().is_empty() {
                    continue;
                }
                fts_ids.push(id);
            }
        }
    }

    // 3. RRF 融合排序
    let mut rrf: HashMap<String, f32> = HashMap::new();
    for (rank, (id, sim)) in vec_scored.iter().take(100).enumerate() {
        let bonus = 1.0 / (60.0 + (rank as f32) + 1.0) + sim * 0.05;
        *rrf.entry(id.clone()).or_insert(0.0) += bonus;
    }
    for (rank, id) in fts_ids.iter().enumerate() {
        let bonus = 1.2 / (60.0 + (rank as f32) + 1.0);
        *rrf.entry(id.clone()).or_insert(0.0) += bonus;
    }

    let mut scored: Vec<(String, f32)> = rrf.into_iter().collect();
    scored.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let total = scored.len() as i64;
    let lim = limit.max(1).min(100) as usize;
    scored.truncate(lim);

    let mut items = Vec::new();
    for (id, score) in scored {
        if let Ok(Some(asset)) = get_asset(user_data, &id) {
            items.push(SemanticHit { asset, score });
        }
    }

    Ok(SemanticSearchResult {
        items,
        total,
        elapsed_ms: started.elapsed().as_millis() as i64,
    })
}

pub fn test_ollama(user_data: &Path) -> Result<Value, String> {
    let cfg = load_config(user_data);
    if cfg.provider == "summary_only" {
        return Ok(json!({
            "ok": true,
            "provider": "summary_only",
            "model": cfg.caption_model,
            "baseUrl": "EVA AI Provider",
            "dims": 0,
            "elapsedMs": 0,
        }));
    }
    let started = Instant::now();
    let vec = provider_embed_text(&cfg, "ping semantic search", true)?;
    Ok(json!({
        "ok": true,
        "provider": cfg.provider,
        "model": cfg.model,
        "baseUrl": if cfg.provider == "ollama" { cfg.ollama_base_url } else { cfg.api_base_url },
        "dims": vec.len(),
        "elapsedMs": started.elapsed().as_millis() as i64,
    }))
}

// ──────────────────────────────────────────────────
// Asset embed status + caption
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetEmbedInfo {
    pub asset_id: String,
    /// `ok` | `error` | `pending`
    pub status: String,
    pub model: Option<String>,
    pub indexed_at: Option<i64>,
    pub error_msg: Option<String>,
    pub dims: Option<i64>,
    pub caption: Option<String>,
    pub queued: bool,
    /// Background caption job: `running` | `error` | null when idle.
    pub caption_status: Option<String>,
    pub caption_error: Option<String>,
}

fn load_embed_info(conn: &Connection, asset_id: &str) -> AssetEmbedInfo {
    let queued: bool = conn
        .query_row(
            "SELECT 1 FROM embed_queue WHERE asset_id = ?1",
            params![asset_id],
            |_| Ok(true),
        )
        .unwrap_or(false);

    let row = conn.query_row(
        "SELECT status, model, indexed_at, error_msg, dims FROM asset_embeddings WHERE asset_id = ?1",
        params![asset_id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, i64>(4)?,
            ))
        },
    );

    let caption: Option<String> = conn
        .query_row(
            "SELECT caption FROM assets WHERE id = ?1",
            params![asset_id],
            |r| r.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty());

    match row {
        Ok((status, model, indexed_at, error_msg, dims)) => AssetEmbedInfo {
            asset_id: asset_id.to_string(),
            status: if status == "ok" {
                "ok".into()
            } else if status == "error" {
                "error".into()
            } else {
                "pending".into()
            },
            model: Some(model),
            indexed_at: Some(indexed_at),
            error_msg,
            dims: if dims > 0 { Some(dims) } else { None },
            caption,
            queued,
            caption_status: None,
            caption_error: None,
        },
        Err(_) => AssetEmbedInfo {
            asset_id: asset_id.to_string(),
            status: "pending".into(),
            model: None,
            indexed_at: None,
            error_msg: None,
            dims: None,
            caption,
            queued,
            caption_status: None,
            caption_error: None,
        },
    }
}

pub fn get_asset_embed_info(user_data: &Path, asset_id: &str) -> Result<AssetEmbedInfo, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;
    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM assets WHERE id = ?1",
            params![asset_id],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !exists {
        return Err("asset not found".into());
    }
    Ok(load_embed_info(&conn, asset_id))
}

/// Lightweight status map for grid badges. Keys = asset ids in current DB.
pub fn list_embed_statuses(user_data: &Path) -> Result<Vec<AssetEmbedInfo>, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    ensure_embed_schema(&conn)?;

    let mut stmt = conn
        .prepare(
            "SELECT a.id,
                CASE
                  WHEN e.status = 'ok' THEN 'ok'
                  WHEN e.status = 'error' THEN 'error'
                  ELSE 'pending'
                END AS st,
                e.model,
                e.indexed_at,
                e.error_msg,
                e.dims,
                a.caption,
                CASE WHEN q.asset_id IS NOT NULL THEN 1 ELSE 0 END AS queued
             FROM assets a
             LEFT JOIN asset_embeddings e ON e.asset_id = a.id
             LEFT JOIN embed_queue q ON q.asset_id = a.id",
        )
        .map_err(|e| e.to_string())?;

    let rows = stmt
        .query_map([], |r| {
            let caption: Option<String> = r.get(6)?;
            Ok(AssetEmbedInfo {
                asset_id: r.get(0)?,
                status: r.get(1)?,
                model: r.get(2)?,
                indexed_at: r.get(3)?,
                error_msg: r.get(4)?,
                dims: {
                    let d: Option<i64> = r.get(5)?;
                    d.filter(|x| *x > 0)
                },
                caption: caption.filter(|s| !s.trim().is_empty()),
                queued: r.get::<_, i64>(7)? != 0,
                caption_status: None,
                caption_error: None,
            })
        })
        .map_err(|e| e.to_string())?;

    Ok(rows.filter_map(|r| r.ok()).collect())
}

fn load_image_bytes_for_vlm(asset: &MediaAsset) -> Result<Vec<u8>, String> {
    if let Some(ref lp) = asset.local_path {
        let p = Path::new(lp);
        if p.is_file() {
            if let Ok(raw) = read_bytes_from_path(p) {
                return shrink_image_jpeg(&raw, 1024).or(Ok(raw));
            }
        }
    }
    if let Some(ref url) = asset.cdn_url {
        let raw = download_bytes(url)?;
        return shrink_image_jpeg(&raw, 1024).or(Ok(raw));
    }
    Err("no local file or cdn url for caption".into())
}

/// Generate a short Chinese caption (including key visible text for screenshots) via OpenAI-compatible VLM or Ollama VLM.
pub fn generate_caption(user_data: &Path, asset_id: &str) -> Result<AssetEmbedInfo, String> {
    generate_caption_with_override(user_data, asset_id, None)
}

pub fn generate_caption_with_override(
    user_data: &Path,
    asset_id: &str,
    override_provider: Option<&CaptionProviderOverride>,
) -> Result<AssetEmbedInfo, String> {
    let cfg = load_config(user_data);
    let asset = get_asset(user_data, asset_id)?.ok_or_else(|| "asset not found".to_string())?;
    let is_image = asset.media_kind == "image"
        || asset.mime_type.to_lowercase().starts_with("image/");
    if !is_image {
        return Err("caption is only supported for images".into());
    }

    let jpeg = load_image_bytes_for_vlm(&asset)?;
    let b64 = B64.encode(&jpeg);
    let client = http_client()?;
    let prompt_text = "请用中文简要描述这张图片的主要内容、主体和风格；如果是截图、表格、文档或界面，请把图中最关键的中文标题/文字信息一并概括出来（一到三句）。只输出描述本身，不要前缀。";

    let mut text = if cfg.caption_provider == "ollama" {
        let model = {
            let m = cfg.caption_model.trim();
            if m.is_empty() {
                "qwen3-vl:8b".to_string()
            } else {
                m.to_string()
            }
        };
        let url = format!("{}/api/chat", cfg.ollama_base_url.trim_end_matches('/'));
        let body = json!({
            "model": model,
            "stream": false,
            "messages": [{
                "role": "user",
                "content": prompt_text,
                "images": [b64],
            }],
        });
        let resp = client
            .post(&url)
            .json(&body)
            .send()
            .map_err(|e| format!("ollama chat request failed: {e}"))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let t = resp.text().unwrap_or_default();
            return Err(format!("ollama chat HTTP {status}: {t}"));
        }
        let parsed: Value = resp
            .json()
            .map_err(|e| format!("ollama chat parse: {e}"))?;
        parsed
            .pointer("/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    } else {
        // 通用 OpenAI 兼容视觉接口（优先自身配置，留空则自动复用 EVA 当前激活的 AI 供应商）
        let (base_url, api_key, model) = if !cfg.caption_api_key.trim().is_empty()
            && !cfg.caption_base_url.trim().is_empty()
        {
            (
                cfg.caption_base_url.trim().to_string(),
                cfg.caption_api_key.trim().to_string(),
                if cfg.caption_model.trim().is_empty() {
                    "qwen3.8-flash".to_string()
                } else {
                    cfg.caption_model.trim().to_string()
                },
            )
        } else if let Some(ov) = override_provider {
            if ov.api_key.trim().is_empty() || ov.base_url.trim().is_empty() {
                return Err("请先在「设置 → AI 供应商」配置 API Key，或在「智能」弹窗切换到本地 Ollama".into());
            }
            let m = if !cfg.caption_model.trim().is_empty() {
                cfg.caption_model.trim().to_string()
            } else {
                ov.model.trim().to_string()
            };
            (ov.base_url.trim().to_string(), ov.api_key.trim().to_string(), m)
        } else {
            return Err("请先在「设置 → AI 供应商」配置 API Key，或在「智能」弹窗填写视觉模型配置".into());
        };

        let base = base_url.trim_end_matches('/');
        let url = if base.ends_with("/chat/completions") {
            base.to_string()
        } else {
            format!("{}/chat/completions", base)
        };
        let data_uri = format!("data:image/jpeg;base64,{b64}");
        let body = json!({
            "model": model,
            "temperature": 0.2,
            "messages": [{
                "role": "user",
                "content": [
                    { "type": "text", "text": prompt_text },
                    { "type": "image_url", "image_url": { "url": data_uri } }
                ]
            }]
        });
        let resp = client
            .post(&url)
            .bearer_auth(&api_key)
            .json(&body)
            .send()
            .map_err(|e| format!("视觉模型请求失败: {e}"))?;
        if !resp.status().is_success() {
            let status = resp.status();
            let t = resp.text().unwrap_or_default();
            return Err(format!("视觉模型 HTTP {status}: {t}"));
        }
        let parsed: Value = resp
            .json()
            .map_err(|e| format!("视觉模型响应解析失败: {e}"))?;
        parsed
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    };

    if let Some(idx) = text.rfind("</think>") {
        text = text[idx + "</think>".len()..].trim().to_string();
    }
    if text.is_empty() {
        return Err("视觉模型返回了空描述".into());
    }
    set_asset_caption(user_data, asset_id, &text)?;
    get_asset_embed_info(user_data, asset_id)
}


// ──────────────────────────────────────────────────
// Tauri commands
// ──────────────────────────────────────────────────

fn user_data_from_embed(state: &State<SharedMediaEmbedState>) -> PathBuf {
    state.user_data_dir.clone()
}

fn apply_caption_job(state: &MediaEmbedState, info: &mut AssetEmbedInfo) {
    if let Ok(jobs) = state.caption_jobs.lock() {
        if let Some(j) = jobs.get(&info.asset_id) {
            info.caption_status = Some(j.status.clone());
            info.caption_error = j.error.clone();
        }
    }
}

#[tauri::command]
pub fn media_embed_get_config(
    state: State<SharedMediaEmbedState>,
) -> Result<MediaEmbedConfig, String> {
    Ok(load_config(&user_data_from_embed(&state)))
}

#[tauri::command]
pub fn media_embed_save_config(
    state: State<SharedMediaEmbedState>,
    config: MediaEmbedConfigSave,
) -> Result<MediaEmbedConfig, String> {
    let ud = user_data_from_embed(&state);
    let mut cfg = load_config(&ud);
    if let Some(v) = config.enabled {
        cfg.enabled = v;
    }
    if let Some(v) = config.provider {
        if matches!(v.as_str(), "summary_only" | "ollama" | "dashscope_multimodal" | "openai_compatible") {
            cfg.provider = v;
        }
    }
    if let Some(v) = config.api_base_url {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.api_base_url = t;
        }
    }
    if let Some(v) = config.api_key {
        cfg.api_key = v.trim().to_string();
    }
    if let Some(v) = config.ollama_base_url {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.ollama_base_url = t;
        }
    }
    if let Some(v) = config.model {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.model = t;
        }
    }
    if let Some(v) = config.auto_tag {
        cfg.auto_tag = v;
    }
    if let Some(v) = config.caption_provider {
        if matches!(v.as_str(), "openai_compatible" | "ollama") {
            cfg.caption_provider = v;
        }
    }
    if let Some(v) = config.caption_base_url {
        cfg.caption_base_url = v.trim().to_string();
    }
    if let Some(v) = config.caption_api_key {
        cfg.caption_api_key = v.trim().to_string();
    }
    if let Some(v) = config.caption_model {
        cfg.caption_model = v;
    }
    if let Some(v) = config.caption_enabled {
        cfg.caption_enabled = v;
    }
    save_config(&ud, &cfg)?;
    Ok(cfg)
}

#[tauri::command]
pub fn media_embed_test(state: State<SharedMediaEmbedState>) -> Result<Value, String> {
    let ud = user_data_from_embed(&state);
    test_ollama(&ud)
}

#[tauri::command]
pub fn media_embed_stats(state: State<SharedMediaEmbedState>) -> Result<EmbedStats, String> {
    let ud = user_data_from_embed(&state);
    let indexing = state.indexing.load(Ordering::SeqCst);
    embed_stats_ex(&ud, indexing)
}

#[tauri::command]
pub fn media_embed_enqueue_missing(
    state: State<SharedMediaEmbedState>,
) -> Result<i64, String> {
    let ud = user_data_from_embed(&state);
    enqueue_missing(&ud)
}

/// Process one batch synchronously (kept for diagnostics). Prefer `media_embed_start_indexing`.
#[tauri::command]
pub fn media_embed_process_queue(
    state: State<SharedMediaEmbedState>,
    limit: Option<i64>,
) -> Result<IndexBatchResult, String> {
    let ud = user_data_from_embed(&state);
    process_queue(&ud, limit.unwrap_or(8))
}

/// Start a background worker that enqueues missing assets (optionally scoped to folder_prefix) and processes until empty or cancelled.
/// Returns immediately so the UI stays responsive; poll `media_embed_stats` or listen for events.
#[tauri::command]
pub fn media_embed_start_indexing(
    app: AppHandle,
    state: State<SharedMediaEmbedState>,
    batch_size: Option<i64>,
    folder_prefix: Option<String>,
    ai_provider: Option<CaptionProviderOverride>,
) -> Result<Value, String> {
    let ud = user_data_from_embed(&state);
    let cfg = load_config(&ud);
    if !cfg.enabled {
        return Err("media embed is disabled".into());
    }
    if state.indexing.swap(true, Ordering::SeqCst) {
        return Ok(json!({
            "started": false,
            "alreadyRunning": true,
            "indexing": true,
        }));
    }
    state.cancel_index.store(false, Ordering::SeqCst);
    let enqueued = match enqueue_missing_in_folder(&ud, folder_prefix.as_deref()) {
        Ok(n) => n,
        Err(e) => {
            state.indexing.store(false, Ordering::SeqCst);
            return Err(e);
        }
    };
    if enqueued == 0 {
        state.indexing.store(false, Ordering::SeqCst);
        return Ok(json!({
            "started": false,
            "enqueued": 0,
            "indexing": false,
        }));
    }
    let batch = batch_size.unwrap_or(8).max(1).min(50);
    let rt: SharedMediaEmbedState = Arc::clone(&state);
    let ud_bg = ud.clone();
    std::thread::spawn(move || {
        log::info!("[MediaEmbed] index worker started (batch={batch}, enqueued≈{enqueued})");
        loop {
            if rt.cancel_index.load(Ordering::SeqCst) {
                log::info!("[MediaEmbed] index worker cancelled");
                break;
            }
            match process_queue_with_override(&ud_bg, batch, ai_provider.as_ref()) {
                Ok(res) => {
                    let stats = embed_stats_ex(&ud_bg, true).ok();
                    let _ = app.emit(
                        "media-embed://index-progress",
                        json!({ "batch": res, "stats": stats }),
                    );
                    if res.remaining <= 0 || res.processed == 0 {
                        break;
                    }
                }
                Err(e) => {
                    log::warn!("[MediaEmbed] index loop error: {e}");
                    let _ = app.emit("media-embed://index-error", json!({ "error": e }));
                    break;
                }
            }
        }
        rt.indexing.store(false, Ordering::SeqCst);
        rt.cancel_index.store(false, Ordering::SeqCst);
        let stats = embed_stats_ex(&ud_bg, false).ok();
        let _ = app.emit("media-embed://index-done", json!({ "stats": stats }));
        log::info!("[MediaEmbed] index worker finished");
    });
    Ok(json!({
        "started": true,
        "enqueued": enqueued,
        "indexing": true,
    }))
}

#[tauri::command]
pub fn media_embed_stop_indexing(state: State<SharedMediaEmbedState>) -> Result<Value, String> {
    if !state.indexing.load(Ordering::SeqCst) {
        return Ok(json!({ "stopping": false, "indexing": false }));
    }
    state.cancel_index.store(true, Ordering::SeqCst);
    Ok(json!({ "stopping": true, "indexing": true }))
}

#[tauri::command]
pub fn media_embed_index_one(
    state: State<SharedMediaEmbedState>,
    asset_id: String,
) -> Result<IndexOneResult, String> {
    let ud = user_data_from_embed(&state);
    index_asset(&ud, &asset_id)
}

#[tauri::command]
pub fn media_embed_semantic_search(
    state: State<SharedMediaEmbedState>,
    query: String,
    limit: Option<i64>,
    media_kind: Option<String>,
    cloud_filter: Option<String>,
    ai_provider: Option<CaptionProviderOverride>,
) -> Result<SemanticSearchResult, String> {
    let ud = user_data_from_embed(&state);
    semantic_search_with_override(
        &ud,
        &query,
        limit.unwrap_or(60),
        media_kind.as_deref(),
        cloud_filter.as_deref(),
        ai_provider.as_ref(),
    )
}

#[tauri::command]
pub fn media_embed_list_statuses(
    state: State<SharedMediaEmbedState>,
) -> Result<Vec<AssetEmbedInfo>, String> {
    let ud = user_data_from_embed(&state);
    let mut list = list_embed_statuses(&ud)?;
    if let Ok(jobs) = state.caption_jobs.lock() {
        for info in &mut list {
            if let Some(j) = jobs.get(&info.asset_id) {
                info.caption_status = Some(j.status.clone());
                info.caption_error = j.error.clone();
            }
        }
    }
    Ok(list)
}

#[tauri::command]
pub fn media_embed_get_asset_info(
    state: State<SharedMediaEmbedState>,
    asset_id: String,
) -> Result<AssetEmbedInfo, String> {
    let ud = user_data_from_embed(&state);
    let mut info = get_asset_embed_info(&ud, &asset_id)?;
    apply_caption_job(&state, &mut info);
    Ok(info)
}

/// Blocking caption (legacy). Prefer `media_embed_start_caption` for UI.
#[tauri::command]
pub fn media_embed_generate_caption(
    state: State<SharedMediaEmbedState>,
    asset_id: String,
) -> Result<AssetEmbedInfo, String> {
    let ud = user_data_from_embed(&state);
    generate_caption(&ud, &asset_id)
}

/// Start caption generation on a background thread; returns immediately.
/// Listen for `media-embed://caption-done` / `media-embed://caption-error`, or poll get_asset_info.
#[tauri::command]
pub fn media_embed_start_caption(
    app: AppHandle,
    state: State<SharedMediaEmbedState>,
    asset_id: String,
    ai_provider: Option<CaptionProviderOverride>,
) -> Result<Value, String> {
    let ud = user_data_from_embed(&state);
    let asset = get_asset(&ud, &asset_id)?.ok_or_else(|| "asset not found".to_string())?;
    let is_image = asset.media_kind == "image"
        || asset.mime_type.to_lowercase().starts_with("image/");
    if !is_image {
        return Err("caption is only supported for images".into());
    }
    {
        let mut jobs = state
            .caption_jobs
            .lock()
            .map_err(|e| e.to_string())?;
        if let Some(j) = jobs.get(&asset_id) {
            if j.status == "running" {
                return Ok(json!({
                    "started": false,
                    "alreadyRunning": true,
                    "assetId": asset_id,
                }));
            }
        }
        jobs.insert(
            asset_id.clone(),
            CaptionJob {
                status: "running".into(),
                error: None,
                started_at: now_ms(),
            },
        );
    }
    let rt: SharedMediaEmbedState = Arc::clone(&state);
    let id = asset_id.clone();
    let ud_bg = ud.clone();
    std::thread::spawn(move || {
        log::info!("[MediaEmbed] caption job started for {id}");
        match generate_caption_with_override(&ud_bg, &id, ai_provider.as_ref()) {
            Ok(info) => {
                if let Ok(mut jobs) = rt.caption_jobs.lock() {
                    jobs.remove(&id);
                }
                let _ = app.emit("media-embed://caption-done", &info);
                log::info!("[MediaEmbed] caption job done for {id}");
            }
            Err(e) => {
                if let Ok(mut jobs) = rt.caption_jobs.lock() {
                    jobs.insert(
                        id.clone(),
                        CaptionJob {
                            status: "error".into(),
                            error: Some(e.clone()),
                            started_at: now_ms(),
                        },
                    );
                }
                let _ = app.emit(
                    "media-embed://caption-error",
                    json!({ "assetId": id, "error": e }),
                );
                log::warn!("[MediaEmbed] caption job failed: {}", id);
            }
        }
    });
    Ok(json!({ "started": true, "assetId": asset_id }))
}

/// Called after ingest — 仅在本地 Ollama 模式下自动后台索引；云端模式严格等待用户按目录/全库显式触发，保护隐私。
pub fn enqueue_after_ingest(user_data: &Path, asset_id: &str) {
    let cfg = load_config(user_data);
    if !cfg.enabled || cfg.provider != "ollama" {
        return;
    }
    if let Err(e) = enqueue_asset(user_data, asset_id) {
        log::warn!("[MediaEmbed] enqueue after ingest failed: {}", e);
        return;
    }
    let ud = user_data.to_path_buf();
    let id = asset_id.to_string();
    std::thread::spawn(move || {
        match index_asset(&ud, &id) {
            Ok(r) if r.ok => log::info!(
                "[MediaEmbed] indexed {} via {} in {}ms",
                id,
                r.modality,
                r.elapsed_ms
            ),
            Ok(r) => log::warn!(
                "[MediaEmbed] index {} failed: {:?}",
                id,
                r.error
            ),
            Err(e) => log::warn!("[MediaEmbed] index {} error: {}", id, e),
        }
    });
}

// Re-export helpers used by media_assets if needed — keep ensure_tag/load_tags accessible.
// media_assets must expose ensure_tag + load_tags as pub(crate) or pub.
