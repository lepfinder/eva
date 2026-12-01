//! Media Assets — 自用素材库（与「文件库」设计分离）
//!
//! 路径：userData/media-assets.db
//! 入库来源：PicList 钩子 / 手动 / Grok 等；Phase A 不做向量检索与稿件反查。

use flate2::read::GzDecoder;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

const DB_FILENAME: &str = "media-assets.db";

// ──────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaAsset {
    pub id: String,
    pub filename: String,
    pub mime_type: String,
    pub media_kind: String,
    pub local_path: Option<String>,
    pub cdn_url: Option<String>,
    pub content_hash: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub duration_ms: Option<i64>,
    pub file_size: Option<i64>,
    pub prompt: Option<String>,
    pub source: String,
    pub source_ref: Option<String>,
    pub cdn_provider: Option<String>,
    pub favorite: bool,
    pub notes: Option<String>,
    /// AI / VLM image caption (Chinese or other). Optional.
    #[serde(default)]
    pub caption: Option<String>,
    /// 相对 LibraryRoot 的路径（用于目录树浏览与迁移）
    #[serde(default)]
    pub rel_path: Option<String>,
    /// 收纳整理前的原始路径
    #[serde(default)]
    pub origin_path: Option<String>,
    /// 本地缩略图绝对路径（userData/media-thumbs/）
    #[serde(default)]
    pub thumb_path: Option<String>,
    /// AI 分类摘要/说明
    #[serde(default)]
    pub summary: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub tags: Vec<MediaTag>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaTag {
    pub id: String,
    pub name: String,
    pub kind: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestRequest {
    pub cdn_url: Option<String>,
    pub local_path: Option<String>,
    pub filename: Option<String>,
    pub mime_type: Option<String>,
    pub media_kind: Option<String>,
    pub content_hash: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub duration_ms: Option<i64>,
    pub file_size: Option<i64>,
    pub prompt: Option<String>,
    pub source: Option<String>,
    /// External source id (e.g. PicList gallery item id). Never store secrets here.
    pub source_ref: Option<String>,
    /// Image-bed provider id (e.g. aliyun_oss). Not credentials.
    pub cdn_provider: Option<String>,
    pub favorite: Option<bool>,
    pub notes: Option<String>,
    #[serde(default)]
    pub rel_path: Option<String>,
    #[serde(default)]
    pub origin_path: Option<String>,
    #[serde(default)]
    pub thumb_path: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    /// Preserve original upload time (ms since epoch) when importing.
    pub created_at: Option<i64>,
    /// 通用标签名
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub purpose_tags: Vec<String>,
    #[serde(default)]
    pub style_tags: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAssetRequest {
    pub filename: Option<String>,
    pub prompt: Option<String>,
    pub notes: Option<String>,
    pub caption: Option<String>,
    #[serde(default)]
    pub summary: Option<String>,
    #[serde(default)]
    pub cdn_url: Option<String>,
    #[serde(default)]
    pub cdn_provider: Option<String>,
    #[serde(default)]
    pub local_path: Option<String>,
    #[serde(default)]
    pub rel_path: Option<String>,
    #[serde(default)]
    pub thumb_path: Option<String>,
    pub favorite: Option<bool>,
    pub media_kind: Option<String>,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub purpose_tags: Option<Vec<String>>,
    #[serde(default)]
    pub style_tags: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetListResult {
    pub items: Vec<MediaAsset>,
    pub total: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestResult {
    pub asset: MediaAsset,
    pub created: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAssetResult {
    pub id: String,
    /// Whether a cloud DeleteObject was attempted and succeeded (or object already absent).
    pub cloud_deleted: bool,
    /// Whether a local_path file was removed from disk.
    pub local_file_deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPiclistFailure {
    pub id: Option<String>,
    pub img_url: Option<String>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPiclistResult {
    pub total: i64,
    pub inserted: i64,
    pub updated: i64,
    pub skipped: i64,
    pub failed: i64,
    pub failures: Vec<ImportPiclistFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetStats {
    pub total: i64,
    pub by_source: Vec<AssetStatBucket>,
    pub by_kind: Vec<AssetStatBucket>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetStatBucket {
    pub key: String,
    pub count: i64,
}

pub struct MediaAssetsState {
    pub db_path: PathBuf,
    pub user_data_dir: PathBuf,
}

pub type SharedMediaAssetsState = Arc<Mutex<MediaAssetsState>>;

// ──────────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────────

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn db_path(user_data: &Path) -> PathBuf {
    user_data.join(DB_FILENAME)
}

pub fn infer_media_kind(mime: &str, filename: &str) -> String {
    let m = mime.to_lowercase();
    let f = filename.to_lowercase();
    let ext = Path::new(&f)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    if m.starts_with("image/")
        || matches!(
            ext,
            "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "bmp" | "heic" | "heif" | "avif" | "ico" | "tif" | "tiff"
        )
    {
        return "image".into();
    }
    if m.starts_with("video/")
        || matches!(ext, "mp4" | "mov" | "webm" | "mkv" | "m4v" | "avi" | "flv" | "wmv")
    {
        return "video".into();
    }
    if m.starts_with("audio/")
        || matches!(ext, "mp3" | "wav" | "m4a" | "aac" | "flac" | "ogg" | "opus" | "wma")
    {
        return "audio".into();
    }
    if m == "application/pdf"
        || m.starts_with("text/markdown")
        || matches!(
            ext,
            "pdf" | "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "txt" | "md" | "rtf"
                | "csv" | "pages" | "numbers" | "key" | "epub" | "wps" | "odt" | "ods" | "odp"
        )
    {
        return "document".into();
    }
    if matches!(
        ext,
        "zip" | "rar" | "7z" | "tar" | "gz" | "tgz" | "bz2" | "xz" | "dmg" | "pkg" | "apk" | "iso"
    ) {
        return "archive".into();
    }
    if matches!(
        ext,
        "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "py" | "go" | "java" | "kt"
            | "swift" | "c" | "cpp" | "h" | "hpp" | "cs" | "rb" | "php" | "sh" | "zsh" | "bash"
            | "json" | "yaml" | "yml" | "toml" | "xml" | "html" | "htm" | "css" | "scss" | "sql"
            | "excalidraw"
    ) {
        return "code".into();
    }
    "other".into()
}

fn filename_from_path_or_url(local: &Option<String>, cdn: &Option<String>) -> String {
    if let Some(p) = local {
        if let Some(name) = Path::new(p).file_name().and_then(|s| s.to_str()) {
            if !name.is_empty() {
                return name.to_string();
            }
        }
    }
    if let Some(u) = cdn {
        if let Some(seg) = u.split('/').last() {
            let clean = seg.split('?').next().unwrap_or(seg);
            if !clean.is_empty() {
                return clean.to_string();
            }
        }
    }
    "untitled".into()
}

pub fn open_db(user_data: &Path) -> Result<Connection, String> {
    let path = db_path(user_data);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let conn = Connection::open(&path).map_err(|e| e.to_string())?;
    let _ = conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
    Ok(conn)
}

pub fn init_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "
        CREATE TABLE IF NOT EXISTS assets (
            id            TEXT PRIMARY KEY,
            filename      TEXT NOT NULL DEFAULT '',
            mime_type     TEXT NOT NULL DEFAULT '',
            media_kind    TEXT NOT NULL DEFAULT 'image',
            local_path    TEXT,
            cdn_url       TEXT,
            content_hash  TEXT,
            width         INTEGER,
            height        INTEGER,
            duration_ms   INTEGER,
            file_size     INTEGER,
            prompt        TEXT,
            source        TEXT NOT NULL DEFAULT 'manual',
            source_ref    TEXT,
            cdn_provider  TEXT,
            favorite      INTEGER NOT NULL DEFAULT 0,
            notes         TEXT,
            created_at    INTEGER NOT NULL,
            updated_at    INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_assets_created ON assets(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_assets_kind ON assets(media_kind);
        CREATE INDEX IF NOT EXISTS idx_assets_favorite ON assets(favorite);
        CREATE INDEX IF NOT EXISTS idx_assets_cdn ON assets(cdn_url);
        CREATE INDEX IF NOT EXISTS idx_assets_hash ON assets(content_hash);

        CREATE TABLE IF NOT EXISTS tags (
            id          TEXT PRIMARY KEY,
            name        TEXT NOT NULL UNIQUE,
            kind        TEXT NOT NULL DEFAULT 'general',
            created_at  INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS asset_tags (
            asset_id TEXT NOT NULL,
            tag_id   TEXT NOT NULL,
            PRIMARY KEY (asset_id, tag_id),
            FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE CASCADE,
            FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_asset_tags_tag ON asset_tags(tag_id);

        CREATE VIRTUAL TABLE IF NOT EXISTS assets_fts USING fts5(
            id UNINDEXED,
            filename,
            prompt,
            notes,
            tags
        );
        ",
    )
    .map_err(|e| e.to_string())?;
    ensure_column(conn, "assets", "source_ref", "TEXT")?;
    ensure_column(conn, "assets", "cdn_provider", "TEXT")?;
    ensure_column(conn, "assets", "caption", "TEXT")?;
    ensure_column(conn, "assets", "rel_path", "TEXT")?;
    ensure_column(conn, "assets", "origin_path", "TEXT")?;
    ensure_column(conn, "assets", "thumb_path", "TEXT")?;
    ensure_column(conn, "assets", "summary", "TEXT")?;
    conn.execute_batch(
        "
        CREATE INDEX IF NOT EXISTS idx_assets_rel_path ON assets(rel_path);
        CREATE TABLE IF NOT EXISTS ingest_batches (
            id          TEXT PRIMARY KEY,
            source_dir  TEXT NOT NULL,
            mode        TEXT NOT NULL,
            item_count  INTEGER NOT NULL,
            items_json  TEXT NOT NULL,
            undone      INTEGER NOT NULL DEFAULT 0,
            created_at  INTEGER NOT NULL
        );
        ",
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn ensure_column(conn: &Connection, table: &str, column: &str, decl: &str) -> Result<(), String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({})", table))
        .map_err(|e| e.to_string())?;
    let names: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    if !names.iter().any(|n| n == column) {
        conn.execute(
            &format!("ALTER TABLE {} ADD COLUMN {} {}", table, column, decl),
            [],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn init(app: &AppHandle) -> SharedMediaAssetsState {
    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| {
            dirs::data_dir()
                .map(|d| d.join("com.xiyangxie.eva"))
                .unwrap_or_else(|| PathBuf::from("./"))
        });
    let user_data = data_dir.join("userData");
    let _ = fs::create_dir_all(&user_data);
    let path = db_path(&user_data);

    match open_db(&user_data) {
        Ok(conn) => {
            if let Err(e) = init_schema(&conn) {
                log::error!("[MediaAssets] schema init failed: {}", e);
            } else {
                log::info!("[MediaAssets] DB ready at {}", path.display());
            }
        }
        Err(e) => log::error!("[MediaAssets] DB open failed: {}", e),
    }

    Arc::new(Mutex::new(MediaAssetsState {
        db_path: path,
        user_data_dir: user_data,
    }))
}

pub fn ensure_tag(conn: &Connection, name: &str, kind: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("empty tag".into());
    }
    let existing: Option<String> = conn
        .query_row(
            "SELECT id FROM tags WHERE name = ?1",
            params![trimmed],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(id) = existing {
        // keep kind if still general and new kind is more specific
        if kind != "general" {
            let _ = conn.execute(
                "UPDATE tags SET kind = ?1 WHERE id = ?2 AND kind = 'general'",
                params![kind, id],
            );
        }
        return Ok(id);
    }
    let id = Uuid::new_v4().to_string();
    conn.execute(
        "INSERT INTO tags (id, name, kind, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![id, trimmed, kind, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(id)
}

/// 统一刷新 FTS 索引，保留 notes + caption + summary + tags，避免更新后丢失全文搜索。
pub fn refresh_fts(conn: &Connection, asset_id: &str) {
    let row: Result<(String, String, String, String, String), _> = conn.query_row(
        "SELECT filename, COALESCE(prompt,''), COALESCE(notes,''), COALESCE(caption,''), COALESCE(summary,'') FROM assets WHERE id = ?1",
        params![asset_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
    );
    let (filename, prompt, notes, cap, summary) = match row {
        Ok(v) => v,
        Err(_) => return,
    };
    let tag_names: String = load_tags(conn, asset_id)
        .into_iter()
        .map(|t| t.name)
        .collect::<Vec<_>>()
        .join(" ");
    let mut extra = Vec::new();
    if !notes.trim().is_empty() {
        extra.push(notes);
    }
    if !cap.trim().is_empty() {
        extra.push(cap);
    }
    if !summary.trim().is_empty() {
        extra.push(summary);
    }
    let fts_notes = extra.join("\n");
    let _ = conn.execute("DELETE FROM assets_fts WHERE id = ?1", params![asset_id]);
    let _ = conn.execute(
        "INSERT INTO assets_fts (id, filename, prompt, notes, tags) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![asset_id, filename, prompt, fts_notes, tag_names],
    );
}

fn set_asset_tags(
    conn: &Connection,
    asset_id: &str,
    general: &[String],
    purpose: &[String],
    style: &[String],
) -> Result<(), String> {
    conn.execute("DELETE FROM asset_tags WHERE asset_id = ?1", params![asset_id])
        .map_err(|e| e.to_string())?;

    let mut all_names: Vec<(String, String)> = Vec::new();
    for t in purpose {
        all_names.push((t.clone(), "purpose".into()));
    }
    for t in style {
        all_names.push((t.clone(), "style".into()));
    }
    for t in general {
        all_names.push((t.clone(), "general".into()));
    }

    for (name, kind) in all_names {
        match ensure_tag(conn, &name, &kind) {
            Ok(tag_id) => {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO asset_tags (asset_id, tag_id) VALUES (?1, ?2)",
                    params![asset_id, tag_id],
                );
            }
            Err(_) => continue,
        }
    }

    refresh_fts(conn, asset_id);
    Ok(())
}

pub fn load_tags(conn: &Connection, asset_id: &str) -> Vec<MediaTag> {
    let mut stmt = match conn.prepare(
        "SELECT t.id, t.name, t.kind FROM tags t
         INNER JOIN asset_tags at ON at.tag_id = t.id
         WHERE at.asset_id = ?1
         ORDER BY t.kind, t.name",
    ) {
        Ok(s) => s,
        Err(_) => return vec![],
    };
    stmt.query_map(params![asset_id], |r| {
        Ok(MediaTag {
            id: r.get(0)?,
            name: r.get(1)?,
            kind: r.get(2)?,
        })
    })
    .map(|rows| rows.flatten().collect())
    .unwrap_or_default()
}

fn row_to_asset(conn: &Connection, r: &rusqlite::Row<'_>) -> Result<MediaAsset, rusqlite::Error> {
    let id: String = r.get(0)?;
    let favorite_i: i64 = r.get(15)?;
    Ok(MediaAsset {
        id: id.clone(),
        filename: r.get(1)?,
        mime_type: r.get(2)?,
        media_kind: r.get(3)?,
        local_path: r.get(4)?,
        cdn_url: r.get(5)?,
        content_hash: r.get(6)?,
        width: r.get(7)?,
        height: r.get(8)?,
        duration_ms: r.get(9)?,
        file_size: r.get(10)?,
        prompt: r.get(11)?,
        source: r.get(12)?,
        source_ref: r.get(13)?,
        cdn_provider: r.get(14)?,
        favorite: favorite_i != 0,
        notes: r.get(16)?,
        caption: r.get(19)?,
        rel_path: r.get(20)?,
        origin_path: r.get(21)?,
        thumb_path: r.get(22)?,
        summary: r.get(23)?,
        created_at: r.get(17)?,
        updated_at: r.get(18)?,
        tags: load_tags(conn, &id),
    })
}

const ASSET_SELECT: &str = "SELECT id, filename, mime_type, media_kind, local_path, cdn_url,
    content_hash, width, height, duration_ms, file_size, prompt, source, source_ref, cdn_provider,
    favorite, notes, created_at, updated_at, caption, rel_path, origin_path, thumb_path, summary FROM assets";

pub fn get_asset(user_data: &Path, id: &str) -> Result<Option<MediaAsset>, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    let mut stmt = conn
        .prepare(&format!("{} WHERE id = ?1", ASSET_SELECT))
        .map_err(|e| e.to_string())?;
    let asset = stmt
        .query_row(params![id], |r| row_to_asset(&conn, r))
        .optional()
        .map_err(|e| e.to_string())?;
    Ok(asset)
}

pub fn list_assets(
    user_data: &Path,
    limit: i64,
    offset: i64,
    q: Option<&str>,
    media_kind: Option<&str>,
    favorite_only: bool,
    tag: Option<&str>,
) -> Result<AssetListResult, String> {
    list_assets_ex(user_data, limit, offset, q, media_kind, favorite_only, tag, None, None)
}

pub fn list_assets_ex(
    user_data: &Path,
    limit: i64,
    offset: i64,
    q: Option<&str>,
    media_kind: Option<&str>,
    favorite_only: bool,
    tag: Option<&str>,
    folder_prefix: Option<&str>,
    cloud_filter: Option<&str>,
) -> Result<AssetListResult, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;

    let mut where_parts: Vec<String> = Vec::new();
    let mut bind_vals: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();

    if favorite_only {
        where_parts.push("a.favorite = 1".into());
    }
    if let Some(cf) = cloud_filter {
        match cf.trim() {
            "cloud" => where_parts.push("a.cdn_url IS NOT NULL AND TRIM(a.cdn_url) != ''".into()),
            "local" => where_parts.push("(a.cdn_url IS NULL OR TRIM(a.cdn_url) = '')".into()),
            _ => {}
        }
    }
    if let Some(kind) = media_kind {
        if !kind.is_empty() && kind != "all" {
            where_parts.push(format!("a.media_kind = ?{}", bind_vals.len() + 1));
            bind_vals.push(Box::new(kind.to_string()));
        }
    }
    if let Some(t) = tag {
        if !t.is_empty() {
            where_parts.push(format!(
                "EXISTS (SELECT 1 FROM asset_tags at INNER JOIN tags tg ON tg.id = at.tag_id WHERE at.asset_id = a.id AND tg.name = ?{})",
                bind_vals.len() + 1
            ));
            bind_vals.push(Box::new(t.to_string()));
        }
    }
    if let Some(fp) = folder_prefix {
        let trimmed = fp.trim().trim_matches('/');
        if !trimmed.is_empty() {
            where_parts.push(format!(
                "(a.rel_path = ?{} OR a.rel_path LIKE ?{})",
                bind_vals.len() + 1,
                bind_vals.len() + 2
            ));
            bind_vals.push(Box::new(trimmed.to_string()));
            bind_vals.push(Box::new(format!("{}/%", trimmed)));
        }
    }

    let query = q.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let use_fts = query.as_ref().map(|s| !s.is_empty()).unwrap_or(false);

    let (from_sql, extra_where) = if use_fts {
        let qstr = query.unwrap();
        // 同时支持 FTS5 和中文子串 LIKE，避免默认 unicode61 分词器漏掉任意中文短语
        let fts_q = if qstr.contains(' ') {
            format!("\"{}\"", qstr.replace('"', ""))
        } else {
            format!("{}*", qstr.replace('"', ""))
        };
        let like_q = format!("%{}%", qstr);
        let p_fts = bind_vals.len() + 1;
        let p_like = bind_vals.len() + 2;
        where_parts.push(format!(
            "(a.id IN (SELECT id FROM assets_fts WHERE assets_fts MATCH ?{p_fts}) \
              OR a.filename LIKE ?{p_like} \
              OR COALESCE(a.caption,'') LIKE ?{p_like} \
              OR COALESCE(a.summary,'') LIKE ?{p_like} \
              OR COALESCE(a.notes,'') LIKE ?{p_like} \
              OR COALESCE(a.rel_path,'') LIKE ?{p_like})"
        ));
        bind_vals.push(Box::new(fts_q));
        bind_vals.push(Box::new(like_q));
        ("assets a", where_parts)
    } else {
        ("assets a", where_parts)
    };

    let where_sql = if extra_where.is_empty() {
        String::new()
    } else {
        format!(" WHERE {}", extra_where.join(" AND "))
    };

    let count_sql = format!("SELECT COUNT(*) FROM {}{}", from_sql, where_sql);
    let params_ref: Vec<&dyn rusqlite::types::ToSql> = bind_vals.iter().map(|b| b.as_ref()).collect();
    let total: i64 = conn
        .query_row(&count_sql, params_ref.as_slice(), |r| r.get(0))
        .unwrap_or(0);

    let list_sql = format!(
        "SELECT a.id, a.filename, a.mime_type, a.media_kind, a.local_path, a.cdn_url,
         a.content_hash, a.width, a.height, a.duration_ms, a.file_size, a.prompt, a.source, a.source_ref, a.cdn_provider,
         a.favorite, a.notes, a.created_at, a.updated_at, a.caption, a.rel_path, a.origin_path, a.thumb_path, a.summary
         FROM {}{} ORDER BY a.created_at DESC LIMIT ?{} OFFSET ?{}",
        from_sql,
        where_sql,
        bind_vals.len() + 1,
        bind_vals.len() + 2
    );

    let mut stmt = conn.prepare(&list_sql).map_err(|e| e.to_string())?;
    let mut all_params: Vec<&dyn rusqlite::types::ToSql> = bind_vals.iter().map(|b| b.as_ref()).collect();
    let lim = limit.max(1).min(200);
    let off = offset.max(0);
    all_params.push(&lim);
    all_params.push(&off);

    let rows = stmt
        .query_map(all_params.as_slice(), |r| row_to_asset(&conn, r))
        .map_err(|e| e.to_string())?;
    let items: Vec<MediaAsset> = rows.flatten().collect();

    Ok(AssetListResult { items, total })
}

pub fn ingest_asset(user_data: &Path, req: IngestRequest) -> Result<IngestResult, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;

    let cdn = req
        .cdn_url
        .as_ref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let hash = req
        .content_hash
        .as_ref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let local = req
        .local_path
        .as_ref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if cdn.is_none() && local.is_none() && hash.is_none() {
        return Err("cdnUrl, localPath or contentHash is required".into());
    }

    let existing_id: Option<String> = if let Some(ref url) = cdn {
        conn.query_row(
            "SELECT id FROM assets WHERE cdn_url = ?1 LIMIT 1",
            params![url],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    } else {
        None
    };
    let existing_id = if existing_id.is_some() {
        existing_id
    } else if let Some(ref h) = hash {
        conn.query_row(
            "SELECT id FROM assets WHERE content_hash = ?1 LIMIT 1",
            params![h],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    } else {
        None
    };

    let filename = req
        .filename
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| filename_from_path_or_url(&local, &cdn));
    let mime = req.mime_type.clone().unwrap_or_default();
    let kind = req
        .media_kind
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| infer_media_kind(&mime, &filename));
    let source = req
        .source
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "manual".into());
    let source_ref = req
        .source_ref
        .as_ref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let cdn_provider = req
        .cdn_provider
        .as_ref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let ts = now_ms();
    let created_at = req
        .created_at
        .filter(|v| *v > 0)
        .unwrap_or(ts);

    let (id, created) = if let Some(eid) = existing_id {
        conn.execute(
            "UPDATE assets SET
                filename = COALESCE(NULLIF(?1, ''), filename),
                mime_type = COALESCE(NULLIF(?2, ''), mime_type),
                media_kind = COALESCE(NULLIF(?3, ''), media_kind),
                local_path = COALESCE(?4, local_path),
                cdn_url = COALESCE(?5, cdn_url),
                content_hash = COALESCE(?6, content_hash),
                width = COALESCE(?7, width),
                height = COALESCE(?8, height),
                duration_ms = COALESCE(?9, duration_ms),
                file_size = COALESCE(?10, file_size),
                prompt = COALESCE(?11, prompt),
                source = COALESCE(NULLIF(?12, ''), source),
                source_ref = COALESCE(?13, source_ref),
                cdn_provider = COALESCE(?14, cdn_provider),
                favorite = COALESCE(?15, favorite),
                notes = COALESCE(?16, notes),
                created_at = CASE WHEN ?17 > 0 THEN ?17 ELSE created_at END,
                updated_at = ?18,
                rel_path = COALESCE(?19, rel_path),
                origin_path = COALESCE(?20, origin_path),
                thumb_path = COALESCE(?21, thumb_path),
                summary = COALESCE(?22, summary)
             WHERE id = ?23",
            params![
                filename,
                mime,
                kind,
                local,
                cdn,
                hash,
                req.width,
                req.height,
                req.duration_ms,
                req.file_size,
                req.prompt,
                source,
                source_ref,
                cdn_provider,
                req.favorite.map(|b| if b { 1 } else { 0 }),
                req.notes,
                req.created_at.unwrap_or(0),
                ts,
                req.rel_path,
                req.origin_path,
                req.thumb_path,
                req.summary,
                eid,
            ],
        )
        .map_err(|e| e.to_string())?;
        (eid, false)
    } else {
        let id = Uuid::new_v4().to_string();
        conn.execute(
            "INSERT INTO assets (
                id, filename, mime_type, media_kind, local_path, cdn_url, content_hash,
                width, height, duration_ms, file_size, prompt, source, source_ref, cdn_provider,
                favorite, notes, created_at, updated_at, rel_path, origin_path, thumb_path, summary
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)",
            params![
                id,
                filename,
                mime,
                kind,
                local,
                cdn,
                hash,
                req.width,
                req.height,
                req.duration_ms,
                req.file_size,
                req.prompt,
                source,
                source_ref,
                cdn_provider,
                if req.favorite.unwrap_or(false) { 1 } else { 0 },
                req.notes,
                created_at,
                ts,
                req.rel_path,
                req.origin_path,
                req.thumb_path,
                req.summary,
            ],
        )
        .map_err(|e| e.to_string())?;
        (id, true)
    };

    // Always merge tags on ingest when provided
    if !req.tags.is_empty() || !req.purpose_tags.is_empty() || !req.style_tags.is_empty() {
        // On update, merge with existing tag names
        let mut general = req.tags.clone();
        let purpose = req.purpose_tags.clone();
        let style = req.style_tags.clone();
        if !created {
            let existing = load_tags(&conn, &id);
            for t in existing {
                if t.kind == "general" && !general.iter().any(|x| x == &t.name) {
                    general.push(t.name);
                }
            }
        }
        set_asset_tags(&conn, &id, &general, &purpose, &style)?;
    } else {
        refresh_fts(&conn, &id);
    }

    let asset = get_asset(user_data, &id)?.ok_or_else(|| "asset missing after ingest".to_string())?;
    Ok(IngestResult { asset, created })
}

pub fn update_asset(
    user_data: &Path,
    id: &str,
    req: UpdateAssetRequest,
) -> Result<MediaAsset, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;

    let exists: bool = conn
        .query_row(
            "SELECT 1 FROM assets WHERE id = ?1",
            params![id],
            |_| Ok(true),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(false);
    if !exists {
        return Err("asset not found".into());
    }

    let ts = now_ms();
    conn.execute(
        "UPDATE assets SET
            filename = COALESCE(?1, filename),
            prompt = COALESCE(?2, prompt),
            notes = COALESCE(?3, notes),
            caption = COALESCE(?4, caption),
            favorite = COALESCE(?5, favorite),
            media_kind = COALESCE(?6, media_kind),
            summary = COALESCE(?7, summary),
            cdn_url = COALESCE(?8, cdn_url),
            cdn_provider = COALESCE(?9, cdn_provider),
            local_path = COALESCE(?10, local_path),
            rel_path = COALESCE(?11, rel_path),
            thumb_path = COALESCE(?12, thumb_path),
            updated_at = ?13
         WHERE id = ?14",
        params![
            req.filename,
            req.prompt,
            req.notes,
            req.caption,
            req.favorite.map(|b| if b { 1 } else { 0 }),
            req.media_kind,
            req.summary,
            req.cdn_url,
            req.cdn_provider,
            req.local_path,
            req.rel_path,
            req.thumb_path,
            ts,
            id,
        ],
    )
    .map_err(|e| e.to_string())?;

    if req.tags.is_some() || req.purpose_tags.is_some() || req.style_tags.is_some() {
        let general = req.tags.unwrap_or_default();
        let purpose = req.purpose_tags.unwrap_or_default();
        let style = req.style_tags.unwrap_or_default();
        set_asset_tags(&conn, id, &general, &purpose, &style)?;
    } else {
        refresh_fts(&conn, id);
    }

    get_asset(user_data, id)?.ok_or_else(|| "asset missing after update".into())
}

/// Persist AI caption and fold it into FTS notes for keyword search.
pub fn set_asset_caption(user_data: &Path, id: &str, caption: &str) -> Result<MediaAsset, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    let ts = now_ms();
    let n = conn
        .execute(
            "UPDATE assets SET caption = ?1, updated_at = ?2 WHERE id = ?3",
            params![caption, ts, id],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("asset not found".into());
    }
    refresh_fts(&conn, id);
    get_asset(user_data, id)?.ok_or_else(|| "asset missing after caption update".into())
}

/// Delete an asset: optional cloud object first (if delete_cloud && cdn_url), then DB row (+ FTS / tags) and optional local file (prefer macOS Trash).
/// If cloud delete fails, the local DB row is left untouched.
pub fn delete_asset(user_data: &Path, id: &str) -> Result<DeleteAssetResult, String> {
    delete_asset_ex(user_data, id, true)
}

pub fn delete_asset_ex(
    user_data: &Path,
    id: &str,
    delete_cloud: bool,
) -> Result<DeleteAssetResult, String> {
    let asset = get_asset(user_data, id)?.ok_or_else(|| format!("Asset not found: {}", id))?;

    let mut cloud_deleted = false;
    if delete_cloud {
        if let Some(ref url) = asset.cdn_url {
            let url = url.trim();
            if !url.is_empty() {
                crate::cdn::delete_public_url(user_data, url).map_err(|e| {
                    format!("云端删除失败，本地记录未删除: {}", e)
                })?;
                cloud_deleted = true;
            }
        }
    }

    let mut local_file_deleted = false;
    if let Some(ref p) = asset.local_path {
        let path = Path::new(p);
        if path.exists() {
            if crate::media_library::move_to_trash(path).is_ok() {
                local_file_deleted = true;
            } else if path.is_file() {
                match fs::remove_file(path) {
                    Ok(()) => local_file_deleted = true,
                    Err(e) => log::warn!("[MediaAssets] remove local file {} failed: {}", p, e),
                }
            }
        }
    }
    if let Some(ref tp) = asset.thumb_path {
        let _ = fs::remove_file(tp);
    }

    let conn = open_db(user_data)?;
    let _ = conn.execute("DELETE FROM assets_fts WHERE id = ?1", params![id]);
    // asset_tags cascade via FK when foreign_keys=ON
    let n = conn
        .execute("DELETE FROM assets WHERE id = ?1", params![id])
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err(format!("Asset not found: {}", id));
    }

    Ok(DeleteAssetResult {
        id: id.to_string(),
        cloud_deleted,
        local_file_deleted,
    })
}

pub fn list_all_tags(user_data: &Path) -> Result<Vec<MediaTag>, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    let mut stmt = conn
        .prepare("SELECT id, name, kind FROM tags ORDER BY kind, name")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(MediaTag {
                id: r.get(0)?,
                name: r.get(1)?,
                kind: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}


fn mime_from_extname(ext: &str, mime: Option<&str>) -> String {
    if let Some(m) = mime {
        let t = m.trim();
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let e = ext.trim().trim_start_matches('.').to_lowercase();
    match e.as_str() {
        "png" => "image/png".into(),
        "jpg" | "jpeg" => "image/jpeg".into(),
        "gif" => "image/gif".into(),
        "webp" => "image/webp".into(),
        "svg" => "image/svg+xml".into(),
        "bmp" => "image/bmp".into(),
        "mp4" => "video/mp4".into(),
        "mov" => "video/quicktime".into(),
        "webm" => "video/webm".into(),
        "mp3" => "audio/mpeg".into(),
        "wav" => "audio/wav".into(),
        "m4a" => "audio/mp4".into(),
        _ => String::new(),
    }
}

fn map_piclist_provider(t: &str) -> String {
    match t.trim().to_lowercase().as_str() {
        "aliyun" | "aliyun_oss" => "aliyun_oss".into(),
        "s3" | "aws" | "aws_s3" => "s3".into(),
        "tcyun" | "qcloud" | "cos" => "tcyun".into(),
        "qiniu" => "qiniu".into(),
        "upyun" => "upyun".into(),
        "github" => "github".into(),
        "local" => "local".into(),
        other if !other.is_empty() => other.to_string(),
        _ => "unknown".into(),
    }
}

fn piclist_db_path() -> Result<PathBuf, String> {
    let home = dirs::home_dir().ok_or_else(|| "无法定位用户主目录".to_string())?;
    Ok(home.join("Library/Application Support/piclist/piclist.db"))
}

/// Read PicList gallery JSON (gzip-compressed). Never returns or logs item `config` (secrets).
fn read_piclist_gallery_items() -> Result<Vec<Value>, String> {
    let path = piclist_db_path()?;
    if !path.exists() {
        return Err(format!("未找到 PicList 相册: {}", path.display()));
    }
    let raw = fs::read(&path).map_err(|e| format!("读取 PicList 相册失败: {}", e))?;
    let json_bytes = if raw.len() >= 2 && raw[0] == 0x1f && raw[1] == 0x8b {
        let mut dec = GzDecoder::new(&raw[..]);
        let mut out = Vec::new();
        dec.read_to_end(&mut out)
            .map_err(|e| format!("解压 PicList 相册失败: {}", e))?;
        out
    } else {
        raw
    };
    let obj: Value = serde_json::from_slice(&json_bytes)
        .map_err(|e| format!("解析 PicList 相册 JSON 失败: {}", e))?;
    let gallery = obj
        .get("gallery")
        .and_then(|g| g.as_array())
        .cloned()
        .unwrap_or_default();
    Ok(gallery)
}

/// Import all PicList gallery items into the media library.
/// HARD RULE: never read/copy/log item `config` (contains AccessKey/Secret).
pub fn import_piclist_gallery(user_data: &Path) -> Result<ImportPiclistResult, String> {
    let gallery = read_piclist_gallery_items()?;
    let total = gallery.len() as i64;
    let mut inserted = 0i64;
    let mut updated = 0i64;
    let skipped = 0i64;
    let mut failed = 0i64;
    let mut failures: Vec<ImportPiclistFailure> = Vec::new();

    for item in gallery {
        // IMPORTANT: never touch item["config"] — it holds image-bed secrets.
        let id = item.get("id").and_then(|v| v.as_str()).map(|s| s.to_string());
        let img_url = item
            .get("imgUrl")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());

        let img_url = match img_url {
            Some(u) => u,
            None => {
                failed += 1;
                if failures.len() < 50 {
                    failures.push(ImportPiclistFailure {
                        id,
                        img_url: None,
                        reason: "missing imgUrl".into(),
                    });
                }
                continue;
            }
        };

        let file_name = item
            .get("fileName")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let extname = item
            .get("extname")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let mime_opt = item.get("mimeType").and_then(|v| v.as_str());
        let mime = mime_from_extname(extname, mime_opt);
        let width = item.get("width").and_then(|v| v.as_i64()).or_else(|| {
            item.get("width")
                .and_then(|v| v.as_f64())
                .map(|f| f as i64)
        });
        let height = item.get("height").and_then(|v| v.as_i64()).or_else(|| {
            item.get("height")
                .and_then(|v| v.as_f64())
                .map(|f| f as i64)
        });
        let created_at = item.get("createdAt").and_then(|v| v.as_i64()).filter(|v| *v > 0);
        let provider_raw = item.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let cdn_provider = map_piclist_provider(provider_raw);

        let local_path = item
            .get("filePath")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .filter(|s| Path::new(s).is_file());

        let filename = file_name.clone().unwrap_or_else(|| {
            filename_from_path_or_url(&local_path, &Some(img_url.clone()))
        });
        let media_kind = infer_media_kind(&mime, &filename);

        let req = IngestRequest {
            cdn_url: Some(img_url.clone()),
            local_path,
            filename: Some(filename),
            mime_type: if mime.is_empty() { None } else { Some(mime) },
            media_kind: Some(media_kind),
            content_hash: None,
            width,
            height,
            duration_ms: None,
            file_size: None,
            prompt: None,
            source: Some("piclist-import".into()),
            source_ref: id.clone(),
            cdn_provider: Some(cdn_provider),
            favorite: None,
            notes: None,
            created_at,
            tags: vec![],
            purpose_tags: vec!["piclist".into()],
            style_tags: vec![],
            ..Default::default()
        };

        match ingest_asset(user_data, req) {
            Ok(res) => {
                if res.created {
                    inserted += 1;
                } else {
                    updated += 1;
                }
            }
            Err(e) => {
                failed += 1;
                if failures.len() < 50 {
                    failures.push(ImportPiclistFailure {
                        id,
                        img_url: Some(img_url),
                        reason: e,
                    });
                }
            }
        }
    }

    Ok(ImportPiclistResult {
        total,
        inserted,
        updated,
        skipped,
        failed,
        failures,
    })
}

pub fn asset_stats(user_data: &Path) -> Result<AssetStats, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    let total: i64 = conn
        .query_row("SELECT COUNT(*) FROM assets", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;

    let by_source = {
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(NULLIF(source, ''), 'unknown') AS k, COUNT(*) FROM assets GROUP BY k ORDER BY COUNT(*) DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(AssetStatBucket {
                    key: r.get(0)?,
                    count: r.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };

    let by_kind = {
        let mut stmt = conn
            .prepare(
                "SELECT COALESCE(NULLIF(media_kind, ''), 'other') AS k, COUNT(*) FROM assets GROUP BY k ORDER BY COUNT(*) DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(AssetStatBucket {
                    key: r.get(0)?,
                    count: r.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.filter_map(|r| r.ok()).collect()
    };

    Ok(AssetStats {
        total,
        by_source,
        by_kind,
    })
}


// ──────────────────────────────────────────────────
// Tauri commands
// ──────────────────────────────────────────────────

#[tauri::command]
pub fn media_assets_list(
    state: State<SharedMediaAssetsState>,
    limit: Option<i64>,
    offset: Option<i64>,
    q: Option<String>,
    media_kind: Option<String>,
    favorite_only: Option<bool>,
    tag: Option<String>,
    folder_prefix: Option<String>,
    cloud_filter: Option<String>,
) -> Result<AssetListResult, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    list_assets_ex(
        &user_data,
        limit.unwrap_or(60),
        offset.unwrap_or(0),
        q.as_deref(),
        media_kind.as_deref(),
        favorite_only.unwrap_or(false),
        tag.as_deref(),
        folder_prefix.as_deref(),
        cloud_filter.as_deref(),
    )
}

#[tauri::command]
pub fn media_assets_get(
    state: State<SharedMediaAssetsState>,
    id: String,
) -> Result<Option<MediaAsset>, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    get_asset(&user_data, &id)
}

#[tauri::command]
pub fn media_assets_ingest(
    state: State<SharedMediaAssetsState>,
    payload: IngestRequest,
) -> Result<IngestResult, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    let result = ingest_asset(&user_data, payload)?;
    crate::media_embed::enqueue_after_ingest(&user_data, &result.asset.id);
    Ok(result)
}

#[tauri::command]
pub fn media_assets_update(
    state: State<SharedMediaAssetsState>,
    id: String,
    payload: UpdateAssetRequest,
) -> Result<MediaAsset, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    update_asset(&user_data, &id, payload)
}

#[tauri::command]
pub fn media_assets_list_tags(
    state: State<SharedMediaAssetsState>,
) -> Result<Vec<MediaTag>, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    list_all_tags(&user_data)
}

#[tauri::command]
pub fn media_assets_delete(
    state: State<SharedMediaAssetsState>,
    id: String,
    delete_cloud: Option<bool>,
) -> Result<DeleteAssetResult, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    delete_asset_ex(&user_data, &id, delete_cloud.unwrap_or(true))
}


#[tauri::command]
pub fn media_assets_import_piclist(
    state: State<SharedMediaAssetsState>,
) -> Result<ImportPiclistResult, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    import_piclist_gallery(&user_data)
}

#[tauri::command]
pub fn media_assets_stats(
    state: State<SharedMediaAssetsState>,
) -> Result<AssetStats, String> {
    let user_data = {
        let g = state.lock().map_err(|e| e.to_string())?;
        g.user_data_dir.clone()
    };
    asset_stats(&user_data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    fn temp_user_data() -> PathBuf {
        let dir = env::temp_dir().join(format!("eva-media-assets-test-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn ingest_upsert_by_cdn_url() {
        let ud = temp_user_data();
        let r1 = ingest_asset(
            &ud,
            IngestRequest {
                cdn_url: Some("https://cdn.example.com/a.png".into()),
                local_path: None,
                filename: Some("a.png".into()),
                mime_type: Some("image/png".into()),
                media_kind: None,
                content_hash: Some("hash1".into()),
                width: Some(100),
                height: Some(80),
                duration_ms: None,
                file_size: Some(1234),
                prompt: Some("cat".into()),
                source: Some("piclist".into()),
                source_ref: None,
                cdn_provider: None,
                favorite: None,
                notes: None,
                created_at: Some(1_700_000_000_000),
                tags: vec!["配图".into()],
                purpose_tags: vec![],
                style_tags: vec!["扁平".into()],
                ..Default::default()
            },
        )
        .unwrap();
        assert!(r1.created);

        let r2 = ingest_asset(
            &ud,
            IngestRequest {
                cdn_url: Some("https://cdn.example.com/a.png".into()),
                local_path: Some("/tmp/a.png".into()),
                filename: None,
                mime_type: None,
                media_kind: None,
                content_hash: Some("hash1".into()),
                width: None,
                height: None,
                duration_ms: None,
                file_size: None,
                prompt: Some("cat v2".into()),
                source: Some("piclist".into()),
                source_ref: Some("pic-1".into()),
                cdn_provider: Some("aliyun_oss".into()),
                favorite: Some(true),
                notes: None,
                created_at: Some(1_700_000_000_000),
                tags: vec![],
                purpose_tags: vec![],
                style_tags: vec![],
                ..Default::default()
            },
        )
        .unwrap();
        assert!(!r2.created);
        assert_eq!(r1.asset.id, r2.asset.id);
        assert_eq!(r2.asset.prompt.as_deref(), Some("cat v2"));
        assert!(r2.asset.favorite);

        let listed = list_assets(&ud, 10, 0, None, Some("image"), false, None).unwrap();
        assert_eq!(listed.total, 1);
        assert_eq!(listed.items[0].tags.len(), 2);
        assert_eq!(r1.asset.created_at, 1_700_000_000_000);
        assert_eq!(r2.asset.created_at, 1_700_000_000_000);

        let _ = fs::remove_dir_all(&ud);
    }

    #[test]
    fn delete_local_only_asset_no_cdn() {
        let ud = temp_user_data();
        let r = ingest_asset(
            &ud,
            IngestRequest {
                cdn_url: None,
                local_path: None,
                filename: Some("local-only.png".into()),
                mime_type: Some("image/png".into()),
                media_kind: Some("image".into()),
                content_hash: Some("testdeletehash001".into()),
                width: Some(1),
                height: Some(1),
                duration_ms: None,
                file_size: Some(12),
                prompt: None,
                source: Some("test".into()),
                source_ref: None,
                cdn_provider: None,
                favorite: None,
                notes: None,
                created_at: None,
                tags: vec![],
                purpose_tags: vec![],
                style_tags: vec![],
                ..Default::default()
            },
        )
        .unwrap();
        assert!(r.created);
        let id = r.asset.id.clone();
        let del = delete_asset(&ud, &id).unwrap();
        assert_eq!(del.id, id);
        assert!(!del.cloud_deleted);
        assert!(get_asset(&ud, &id).unwrap().is_none());
        let _ = fs::remove_dir_all(&ud);
    }
}
