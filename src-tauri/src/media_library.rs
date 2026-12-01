//! Media Library — 本地优先资源库与 AI 自动收纳整理引擎
//!
//! 职责：
//! - 唯一根目录（Library Root）与 `_inbox` 投递箱管理
//! - 全类型本地导入（默认不传图床）、本地缩略图生成、单条按需上传图床
//! - Finder 拖拽文件/文件夹的顶层体检（拆散 / 整包 / 保护跳过 / 敏感拦截）
//! - AI 目录树分类规划（EVA AI Provider -> 本地 Ollama -> 本地规则平滑回落）
//! - 原子移动、SHA-256 去重、macOS 废纸篓清理、批次日志与一键撤销

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use reqwest::blocking::Client;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use uuid::Uuid;

use crate::media_assets::{
    infer_media_kind, ingest_asset, init_schema, open_db, update_asset, IngestRequest, MediaAsset,
    SharedMediaAssetsState, UpdateAssetRequest,
};

const LIBRARY_CONFIG_FILE: &str = "media_library_config.json";
const THUMBS_DIR_NAME: &str = "media-thumbs";

// ──────────────────────────────────────────────────
// Config
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaLibraryConfig {
    pub root_dir: String,
    #[serde(default = "default_inbox_name")]
    pub inbox_dir_name: String,
    #[serde(default)]
    pub rename_on_organize: bool,
    #[serde(default = "default_true")]
    pub delete_origin_to_trash: bool,
    /// auto | provider | ollama | rule
    #[serde(default = "default_classifier_mode")]
    pub classifier_mode: String,
}

fn default_inbox_name() -> String {
    "_inbox".into()
}
fn default_true() -> bool {
    true
}
fn default_classifier_mode() -> String {
    "auto".into()
}

pub fn default_root_dir() -> PathBuf {
    if let Some(docs) = dirs::document_dir() {
        return docs.join("EVA-ResourceLibrary");
    }
    if let Some(home) = dirs::home_dir() {
        return home.join("Documents/EVA-ResourceLibrary");
    }
    PathBuf::from("./EVA-ResourceLibrary")
}

impl Default for MediaLibraryConfig {
    fn default() -> Self {
        Self {
            root_dir: default_root_dir().to_string_lossy().to_string(),
            inbox_dir_name: default_inbox_name(),
            rename_on_organize: false,
            delete_origin_to_trash: true,
            classifier_mode: default_classifier_mode(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaLibraryConfigSave {
    pub root_dir: Option<String>,
    pub inbox_dir_name: Option<String>,
    pub rename_on_organize: Option<bool>,
    pub delete_origin_to_trash: Option<bool>,
    pub classifier_mode: Option<String>,
}

fn config_path(user_data: &Path) -> PathBuf {
    user_data.join(LIBRARY_CONFIG_FILE)
}

pub fn load_config(user_data: &Path) -> MediaLibraryConfig {
    let path = config_path(user_data);
    let mut cfg: MediaLibraryConfig = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if cfg.root_dir.trim().is_empty() {
        cfg.root_dir = default_root_dir().to_string_lossy().to_string();
    }
    if cfg.inbox_dir_name.trim().is_empty() {
        cfg.inbox_dir_name = default_inbox_name();
    }
    cfg
}

pub fn save_config(user_data: &Path, cfg: &MediaLibraryConfig) -> Result<(), String> {
    if let Some(parent) = config_path(user_data).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let s = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(config_path(user_data), s).map_err(|e| e.to_string())
}

pub fn ensure_library_dirs(user_data: &Path) -> Result<(PathBuf, PathBuf, MediaLibraryConfig), String> {
    let cfg = load_config(user_data);
    let root = PathBuf::from(&cfg.root_dir);
    let inbox = root.join(&cfg.inbox_dir_name);
    fs::create_dir_all(&root).map_err(|e| format!("创建资源库根目录失败: {}", e))?;
    fs::create_dir_all(&inbox).map_err(|e| format!("创建 _inbox 目录失败: {}", e))?;
    Ok((root, inbox, cfg))
}

pub fn allow_root_in_asset_scope(app: &AppHandle, user_data: &Path) {
    let cfg = load_config(user_data);
    let root = PathBuf::from(&cfg.root_dir);
    let _ = fs::create_dir_all(&root);
    let _ = app.asset_protocol_scope().allow_directory(&root, true);
    let thumbs = user_data.join(THUMBS_DIR_NAME);
    let _ = fs::create_dir_all(&thumbs);
    let _ = app.asset_protocol_scope().allow_directory(&thumbs, true);
}

// ──────────────────────────────────────────────────
// Filesystem / Hash / Thumbnail / Trash helpers
// ──────────────────────────────────────────────────

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut f = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn guess_mime(filename: &str) -> String {
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "heic" => "image/heic",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "pdf" => "application/pdf",
        "md" => "text/markdown",
        "txt" => "text/plain",
        "json" => "application/json",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
    .into()
}

pub fn generate_thumbnail_from_path(user_data: &Path, src: &Path, key_hint: &str) -> Option<String> {
    let kind = infer_media_kind("", &src.to_string_lossy());
    if kind != "image" {
        return None;
    }
    let ext = src
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    // SVG 直接由前端加载原文件，不转 JPEG 缩略图
    if ext == "svg" {
        return None;
    }
    let raw = fs::read(src).ok()?;
    generate_thumbnail_from_bytes(user_data, &raw, key_hint)
}

pub fn generate_thumbnail_from_bytes(
    user_data: &Path,
    raw: &[u8],
    key_hint: &str,
) -> Option<String> {
    let img = image::load_from_memory(raw).ok()?;
    let thumb = img.thumbnail(480, 480);
    let thumbs_dir = user_data.join(THUMBS_DIR_NAME);
    fs::create_dir_all(&thumbs_dir).ok()?;
    let safe_key: String = key_hint
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect();
    let fname = if safe_key.is_empty() {
        format!("{}.jpg", Uuid::new_v4())
    } else {
        format!("{}.jpg", safe_key)
    };
    let out_path = thumbs_dir.join(fname);
    let mut buf = Vec::new();
    let mut cursor = std::io::Cursor::new(&mut buf);
    thumb.write_to(&mut cursor, image::ImageFormat::Jpeg).ok()?;
    fs::write(&out_path, &buf).ok()?;
    Some(out_path.to_string_lossy().to_string())
}

/// 将文件或目录移入 macOS 废纸篓（安全可撤销）
pub fn move_to_trash(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let abs = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let escaped = abs
            .to_string_lossy()
            .replace('\\', "\\\\")
            .replace('"', "\\\"");
        let script = format!(
            "tell application \"Finder\" to delete POSIX file \"{}\"",
            escaped
        );
        let status = Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| format!("调用 Finder 移入废纸篓失败: {}", e))?;
        if status.status.success() {
            return Ok(());
        }
        let stderr = String::from_utf8_lossy(&status.stderr);
        return Err(format!("移入废纸篓失败: {}", stderr.trim()));
    }
    #[cfg(not(target_os = "macos"))]
    {
        if path.is_dir() {
            fs::remove_dir_all(path).map_err(|e| e.to_string())
        } else {
            fs::remove_file(path).map_err(|e| e.to_string())
        }
    }
}

pub fn reveal_in_finder(path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Err(format!("路径不存在: {}", path.display()));
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &path.to_string_lossy()])
            .spawn()
            .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(not(target_os = "macos"))]
    {
        open::that(path.parent().unwrap_or(path)).map_err(|e| e.to_string())
    }
}

pub fn pick_folder_macos(prompt: &str) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let escaped = prompt.replace('"', "\\\"");
        let script = format!(
            "POSIX path of (choose folder with prompt \"{}\")",
            escaped
        );
        let output = Command::new("osascript")
            .args(["-e", &script])
            .output()
            .map_err(|e| format!("打开文件夹选择器失败: {}", e))?;
        if !output.status.success() {
            // 用户取消（error -128）
            return Ok(None);
        }
        let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let clean = s.trim_end_matches('/').to_string();
        if clean.is_empty() {
            Ok(None)
        } else {
            Ok(Some(clean))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = prompt;
        Err("当前系统暂不支持原生文件夹选择器，请手动输入路径".into())
    }
}

/// 规范化 AI 返回的相对子目录，防止路径穿越，最多保留 3 级
pub fn sanitize_rel_dir(raw: &str) -> String {
    let parts: Vec<String> = raw
        .replace('\\', "/")
        .split('/')
        .map(|seg| {
            seg.trim()
                .replace("..", "")
                .replace(':', "_")
                .trim_matches('.')
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty() && s != "_inbox")
        .take(3)
        .collect();
    if parts.is_empty() {
        "未分类".into()
    } else {
        parts.join("/")
    }
}

fn sanitize_filename(raw: &str, fallback: &str) -> String {
    let clean: String = raw
        .trim()
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '\0' | '\n' | '\r' => '_',
            _ => c,
        })
        .collect();
    let trimmed = clean.trim_matches('.').trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

pub fn unique_dest_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(filename);
    let stem = p
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(filename);
    let ext = p.extension().and_then(|s| s.to_str());
    for i in 2..10000 {
        let name = match ext {
            Some(e) if !e.is_empty() => format!("{}_{}.{}", stem, i, e),
            _ => format!("{}_{}", stem, i),
        };
        let c = dir.join(name);
        if !c.exists() {
            return c;
        }
    }
    dir.join(format!("{}_{}", Uuid::new_v4(), filename))
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            copy_dir_recursive(&from, &to)?;
        } else {
            fs::copy(&from, &to).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn move_path_safe(from: &Path, to: &Path) -> Result<(), String> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    if fs::rename(from, to).is_ok() {
        return Ok(());
    }
    // 跨磁盘回落：先复制再校验后删源
    if from.is_dir() {
        copy_dir_recursive(from, to)?;
        fs::remove_dir_all(from).map_err(|e| format!("清理源目录失败: {}", e))?;
    } else {
        let src_hash = sha256_file(from)?;
        fs::copy(from, to).map_err(|e| format!("复制文件失败: {}", e))?;
        let dst_hash = sha256_file(to)?;
        if src_hash != dst_hash {
            let _ = fs::remove_file(to);
            return Err("跨磁盘复制后 Hash 校验不一致，已中止移动".into());
        }
        fs::remove_file(from).map_err(|e| format!("删除源文件失败: {}", e))?;
    }
    Ok(())
}

fn current_yyyymm() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let days = secs / 86400;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{:04}{:02}", y, m)
}

/// 供外部 PicList 兼容 /upload 在上传图床的同时，自动落一份本地备份到 <Root>/图床上传/YYYYMM/
pub fn backup_uploaded_bytes_to_root(
    user_data: &Path,
    bytes: &[u8],
    filename: &str,
) -> Option<(String, String, String, Option<String>)> {
    let (root, _inbox, _cfg) = ensure_library_dirs(user_data).ok()?;
    let rel_dir = format!("图床上传/{}", current_yyyymm());
    let dir = root.join(&rel_dir);
    fs::create_dir_all(&dir).ok()?;
    let safe_name = sanitize_filename(filename, "upload.bin");
    let dest = unique_dest_path(&dir, &safe_name);
    fs::write(&dest, bytes).ok()?;
    let hash = sha256_bytes(bytes);
    let actual_name = dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&safe_name);
    let rel_path = format!("{}/{}", rel_dir, actual_name);
    let thumb = generate_thumbnail_from_bytes(user_data, bytes, &hash[..16]);
    Some((dest.to_string_lossy().to_string(), rel_path, hash, thumb))
}

// ──────────────────────────────────────────────────
// Folder tree & Inbox stats
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNode {
    pub rel_path: String,
    pub name: String,
    pub depth: usize,
    pub asset_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryFoldersResult {
    pub root_dir: String,
    pub inbox_dir: String,
    pub inbox_pending_count: i64,
    pub folders: Vec<FolderNode>,
}

fn collect_disk_dirs(root: &Path, current: &Path, depth: usize, inbox_name: &str, out: &mut Vec<String>) {
    if depth > 3 {
        return;
    }
    let entries = match fs::read_dir(current) {
        Ok(e) => e,
        Err(_) => return,
    };
    let mut dirs_here: Vec<PathBuf> = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || (depth == 1 && name == inbox_name) {
            continue;
        }
        dirs_here.push(p);
    }
    dirs_here.sort();
    for d in dirs_here {
        if let Ok(rel) = d.strip_prefix(root) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if !rel_str.is_empty() {
                out.push(rel_str);
            }
        }
        collect_disk_dirs(root, &d, depth + 1, inbox_name, out);
    }
}

pub fn list_library_folders(user_data: &Path) -> Result<LibraryFoldersResult, String> {
    let (root, inbox, cfg) = ensure_library_dirs(user_data)?;

    // 统计 _inbox 中当前待整理顶层项目数
    let inbox_pending_count = fs::read_dir(&inbox)
        .map(|rd| {
            rd.flatten()
                .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
                .count() as i64
        })
        .unwrap_or(0);

    let mut disk_dirs = Vec::new();
    collect_disk_dirs(&root, &root, 1, &cfg.inbox_dir_name, &mut disk_dirs);

    // 统计 DB 中各 rel_path 目录下的资产数量
    let mut counts: BTreeMap<String, i64> = BTreeMap::new();
    for d in &disk_dirs {
        counts.entry(d.clone()).or_insert(0);
    }
    if let Ok(conn) = open_db(user_data) {
        let _ = init_schema(&conn);
        if let Ok(mut stmt) = conn.prepare("SELECT rel_path FROM assets WHERE rel_path IS NOT NULL AND rel_path != ''") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for rp in rows.flatten() {
                    let clean = rp.trim_matches('/');
                    let segs: Vec<&str> = clean.split('/').collect();
                    if segs.len() >= 2 {
                        // 对每一级祖先目录计数（最多 3 级）
                        let max_d = (segs.len() - 1).min(3);
                        for d in 1..=max_d {
                            let prefix = segs[..d].join("/");
                            if prefix != cfg.inbox_dir_name {
                                *counts.entry(prefix).or_insert(0) += 1;
                            }
                        }
                    }
                }
            }
        }
    }

    let folders: Vec<FolderNode> = counts
        .into_iter()
        .map(|(rel_path, asset_count)| {
            let depth = rel_path.split('/').count();
            let name = rel_path
                .split('/')
                .last()
                .unwrap_or(&rel_path)
                .to_string();
            FolderNode {
                rel_path,
                name,
                depth,
                asset_count,
            }
        })
        .collect();

    Ok(LibraryFoldersResult {
        root_dir: root.to_string_lossy().to_string(),
        inbox_dir: inbox.to_string_lossy().to_string(),
        inbox_pending_count,
        folders,
    })
}

// ──────────────────────────────────────────────────
// Sensitive & Protected Guards + Triage Scan
// ──────────────────────────────────────────────────

pub fn detect_sensitive_reason(name: &str) -> Option<String> {
    let lower = name.to_lowercase();
    let ext = Path::new(&lower)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("");

    if matches!(ext, "pem" | "p12" | "pfx" | "cer" | "crt" | "key" | "certsigningrequest" | "ovpn" | "kdbx") {
        return Some(format!("证书/密钥文件 (.{})", ext));
    }
    let keywords = [
        ("1password", "1Password 敏感恢复资料"),
        ("emergency kit", "紧急恢复套件"),
        ("密码", "疑似密码导出文件"),
        ("password", "疑似密码文件"),
        ("验证码", "疑似备用验证码/安全码"),
        ("backup code", "疑似备用恢复码"),
        ("recovery", "疑似账号恢复文件"),
        ("client_secret", "OAuth/云服务密钥"),
        ("mfa_export", "MFA 双因素导出文件"),
        ("id_rsa", "SSH 私钥"),
        ("id_ed25519", "SSH 私钥"),
        ("openvpn", "VPN 凭据配置"),
        (".env", "环境变量密钥文件"),
        ("secret", "疑似密钥文件"),
        ("身份证", "疑似个人证件文件"),
        ("银行卡", "疑似金融敏感文件"),
    ];
    for (kw, reason) in keywords {
        if lower.contains(kw) {
            return Some(reason.into());
        }
    }
    None
}

pub fn detect_protected_dir_reason(path: &Path) -> Option<String> {
    let name = path.file_name()?.to_string_lossy();
    let lower = name.to_lowercase();

    let bundle_exts = [
        ".app",
        ".xcodeproj",
        ".xcworkspace",
        ".screenstudio",
        ".photoslibrary",
        ".bundle",
        ".framework",
        ".vmwarevm",
    ];
    for ext in bundle_exts {
        if lower.ends_with(ext) {
            return Some(format!("macOS 应用/工程包 ({})", ext));
        }
    }

    let protected_names = [
        "node_modules",
        ".git",
        "__pycache__",
        "google-cloud-sdk",
        "百度云同步盘",
        "nascache",
        "naszspace",
        "screen studio presets",
        "platformio",
        "bruno",
        "codex",
        "qoder",
        "mmkv",
    ];
    if protected_names.iter().any(|p| *p == lower) {
        return Some("软件数据/同步盘/SDK 目录，默认跳过保护".into());
    }
    if path.join(".git").exists() || path.join("package.json").exists() && path.join("node_modules").exists() {
        return Some("代码仓库目录，建议保留在工作区".into());
    }
    None
}

fn dir_stats_quick(dir: &Path, limit: usize) -> (usize, u64, Vec<String>, bool) {
    let mut count = 0usize;
    let mut bytes = 0u64;
    let mut sample_names = Vec::new();
    let mut truncated = false;
    let mut stack = vec![dir.to_path_buf()];

    while let Some(cur) = stack.pop() {
        let rd = match fs::read_dir(&cur) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let p = entry.path();
            if p.is_dir() {
                if detect_protected_dir_reason(&p).is_some() {
                    continue;
                }
                stack.push(p);
            } else {
                count += 1;
                if let Ok(m) = entry.metadata() {
                    bytes += m.len();
                }
                if sample_names.len() < 12 {
                    sample_names.push(name);
                }
                if count >= limit {
                    truncated = true;
                    return (count, bytes, sample_names, truncated);
                }
            }
        }
    }
    (count, bytes, sample_names, truncated)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriageItem {
    pub id: String,
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub file_count: usize,
    pub total_bytes: u64,
    pub media_kind: String,
    /// flatten | bundle | skip | sensitive
    pub recommended_action: String,
    pub reason: String,
    pub sensitive: bool,
    pub duplicate_of: Option<String>,
    pub sample_names: Vec<String>,
    pub truncated: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub source_label: String,
    pub source_dir: Option<String>,
    pub items: Vec<TriageItem>,
    pub existing_dirs: Vec<String>,
    pub root_dir: String,
}

fn find_duplicate_by_hash(user_data: &Path, hash: &str) -> Option<String> {
    let conn = open_db(user_data).ok()?;
    let _ = init_schema(&conn);
    conn.query_row(
        "SELECT COALESCE(rel_path, filename) FROM assets WHERE content_hash = ?1 LIMIT 1",
        params![hash],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .ok()
    .flatten()
}

pub fn scan_paths(user_data: &Path, raw_paths: Vec<String>) -> Result<ScanResult, String> {
    let (root, _inbox, cfg) = ensure_library_dirs(user_data)?;
    let mut existing_dirs = Vec::new();
    collect_disk_dirs(&root, &root, 1, &cfg.inbox_dir_name, &mut existing_dirs);

    // 如果只拖入了 1 个目录，则展开它的顶层条目进行体检（像桌面/下载/_inbox 那样）
    let mut source_dir: Option<String> = None;
    let source_label: String;
    let mut targets: Vec<PathBuf> = Vec::new();

    if raw_paths.len() == 1 {
        let p = PathBuf::from(&raw_paths[0]);
        if p.is_dir() {
            source_dir = Some(p.to_string_lossy().to_string());
            source_label = p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| p.to_string_lossy().to_string());
            let mut entries: Vec<PathBuf> = fs::read_dir(&p)
                .map_err(|e| format!("读取目录失败: {}", e))?
                .flatten()
                .map(|e| e.path())
                .filter(|ep| {
                    ep.file_name()
                        .map(|n| !n.to_string_lossy().starts_with('.'))
                        .unwrap_or(false)
                })
                .collect();
            entries.sort();
            targets = entries;
        } else {
            source_label = p
                .file_name()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "拖入文件".into());
            targets.push(p);
        }
    } else {
        source_label = format!("拖入的 {} 个项目", raw_paths.len());
        for s in raw_paths {
            let p = PathBuf::from(s);
            if p.exists() {
                targets.push(p);
            }
        }
    }

    let mut items = Vec::new();
    for p in targets {
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if name.is_empty() || name.starts_with('.') {
            continue;
        }

        if p.is_dir() {
            if let Some(reason) = detect_protected_dir_reason(&p) {
                items.push(TriageItem {
                    id: Uuid::new_v4().to_string(),
                    path: p.to_string_lossy().to_string(),
                    name,
                    is_dir: true,
                    file_count: 0,
                    total_bytes: 0,
                    media_kind: "folder".into(),
                    recommended_action: "skip".into(),
                    reason,
                    sensitive: false,
                    duplicate_of: None,
                    sample_names: vec![],
                    truncated: false,
                });
                continue;
            }
            if let Some(reason) = detect_sensitive_reason(&name) {
                items.push(TriageItem {
                    id: Uuid::new_v4().to_string(),
                    path: p.to_string_lossy().to_string(),
                    name,
                    is_dir: true,
                    file_count: 0,
                    total_bytes: 0,
                    media_kind: "folder".into(),
                    recommended_action: "sensitive".into(),
                    reason,
                    sensitive: true,
                    duplicate_of: None,
                    sample_names: vec![],
                    truncated: false,
                });
                continue;
            }

            let (file_count, total_bytes, sample_names, truncated) = dir_stats_quick(&p, 500);
            let (recommended_action, reason) = if truncated {
                (
                    "skip".to_string(),
                    "包含超过 500 个文件，疑似大型数据集/归档，默认跳过".to_string(),
                )
            } else if file_count == 0 {
                ("skip".to_string(), "空目录".to_string())
            } else if file_count <= 8 && (name.contains("截图") || name.contains("杂") || name.to_lowercase().contains("test")) {
                (
                    "flatten".to_string(),
                    format!("零散目录（{} 个文件），建议拆散分别归类", file_count),
                )
            } else {
                (
                    "bundle".to_string(),
                    format!("主题目录（{} 个文件），建议整包归档并建索引", file_count),
                )
            };

            items.push(TriageItem {
                id: Uuid::new_v4().to_string(),
                path: p.to_string_lossy().to_string(),
                name,
                is_dir: true,
                file_count,
                total_bytes,
                media_kind: "folder".into(),
                recommended_action,
                reason,
                sensitive: false,
                duplicate_of: None,
                sample_names,
                truncated,
            });
        } else {
            let size = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let kind = infer_media_kind("", &name);
            let sensitive_reason = detect_sensitive_reason(&name);
            let duplicate_of = if sensitive_reason.is_none() && size <= 100 * 1024 * 1024 {
                sha256_file(&p)
                    .ok()
                    .and_then(|h| find_duplicate_by_hash(user_data, &h))
            } else {
                None
            };

            let (recommended_action, reason, sensitive) = if let Some(sr) = sensitive_reason {
                ("sensitive".to_string(), sr, true)
            } else if let Some(ref dup) = duplicate_of {
                ("flatten".to_string(), format!("与库内 {} 内容重复", dup), false)
            } else {
                ("flatten".to_string(), "单文件，按内容/文件名归类".to_string(), false)
            };

            items.push(TriageItem {
                id: Uuid::new_v4().to_string(),
                path: p.to_string_lossy().to_string(),
                name,
                is_dir: false,
                file_count: 1,
                total_bytes: size,
                media_kind: kind,
                recommended_action,
                reason,
                sensitive,
                duplicate_of,
                sample_names: vec![],
                truncated: false,
            });
        }
    }

    Ok(ScanResult {
        source_label,
        source_dir,
        items,
        existing_dirs,
        root_dir: root.to_string_lossy().to_string(),
    })
}

// ──────────────────────────────────────────────────
// AI Classification Planner
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanAiProvider {
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanInputItem {
    pub path: String,
    /// flatten | bundle
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizePlanItem {
    pub id: String,
    pub source_path: String,
    pub display_name: String,
    pub is_bundle: bool,
    pub file_count: usize,
    pub media_kind: String,
    pub size_bytes: u64,
    pub duplicate_of: Option<String>,
    pub target_dir: String,
    pub suggested_name: String,
    pub tags: Vec<String>,
    pub summary: String,
    pub reason: String,
    pub checked: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanOrganizeResult {
    pub engine_used: String,
    pub fallback_reason: Option<String>,
    pub items: Vec<OrganizePlanItem>,
    pub existing_dirs: Vec<String>,
}

struct FeatureUnit {
    id: String,
    source_path: PathBuf,
    display_name: String,
    is_bundle: bool,
    file_count: usize,
    media_kind: String,
    size_bytes: u64,
    duplicate_of: Option<String>,
    snippet: String,
}

fn read_text_snippet(path: &Path, max_chars: usize) -> String {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !matches!(
        ext.as_str(),
        "txt" | "md" | "json" | "yaml" | "yml" | "toml" | "csv" | "xml" | "html" | "py" | "rs" | "ts" | "tsx" | "js" | "sh"
    ) {
        return String::new();
    }
    let mut f = match fs::File::open(path) {
        Ok(f) => f,
        Err(_) => return String::new(),
    };
    let mut buf = vec![0u8; 4096];
    let n = f.read(&mut buf).unwrap_or(0);
    buf.truncate(n);
    String::from_utf8_lossy(&buf)
        .chars()
        .take(max_chars)
        .collect::<String>()
        .replace('\n', " ")
        .trim()
        .to_string()
}

fn heuristic_classify(unit: &FeatureUnit) -> (String, Vec<String>, String, String) {
    let lower = unit.display_name.to_lowercase();
    if lower.starts_with("cleanshot") || lower.contains("screenshot") || lower.contains("截屏") || lower.contains("截图") {
        return (
            "图片与截图/日常截图".into(),
            vec!["截图".into()],
            "屏幕截图".into(),
            "规则匹配：截图文件".into(),
        );
    }
    if lower.contains("头像") || lower.contains("定妆") || lower.contains("形象") || lower.contains("avatar") {
        return (
            "角色与IP".into(),
            vec!["角色".into(), "形象".into()],
            "角色/IP 视觉素材".into(),
            "规则匹配：角色/形象关键词".into(),
        );
    }
    if lower.contains("发票") || lower.contains("receipt") || lower.contains("账单") {
        return (
            "财务与票据".into(),
            vec!["票据".into()],
            "票据/账单记录".into(),
            "规则匹配：财务关键词".into(),
        );
    }
    if lower.contains("教材") || lower.contains("英语") || lower.contains("学习") || lower.contains("教程") || lower.contains("知识点") {
        return (
            "学习与教程".into(),
            vec!["学习".into()],
            "学习与教程资料".into(),
            "规则匹配：学习关键词".into(),
        );
    }
    match unit.media_kind.as_str() {
        "image" => ("图片与截图/设计素材".into(), vec!["图片".into()], "图片素材".into(), "按文件类型归类".into()),
        "video" => ("视频素材".into(), vec!["视频".into()], "视频素材".into(), "按文件类型归类".into()),
        "audio" => ("音频素材".into(), vec!["音频".into()], "音频素材".into(), "按文件类型归类".into()),
        "document" => ("文档与资料".into(), vec!["文档".into()], "文档资料".into(), "按文件类型归类".into()),
        "archive" => ("安装包与压缩包".into(), vec!["压缩包".into()], "归档/安装包".into(), "按文件类型归类".into()),
        "code" => ("代码与配置".into(), vec!["代码".into()], "代码或配置文件".into(), "按文件类型归类".into()),
        _ if unit.is_bundle => ("专题目录".into(), vec!["合集".into()], "文件夹合集".into(), "整包目录默认归类".into()),
        _ => ("其他资源".into(), vec![], "其他本地文件".into(), "按文件类型归类".into()),
    }
}

fn build_classify_prompt(existing_dirs: &[String], batch: &[&FeatureUnit]) -> String {
    let dirs_desc = if existing_dirs.is_empty() {
        "(暂无，请创建清晰简洁的中文一级/二级目录，例如：角色与IP、视频素材、图片与截图/日常截图、文档与资料、学习与教程、安装包与压缩包)".to_string()
    } else {
        existing_dirs.join("\n- ")
    };

    let items_json: Vec<Value> = batch
        .iter()
        .map(|u| {
            json!({
                "id": u.id,
                "name": u.display_name,
                "isFolderBundle": u.is_bundle,
                "fileCount": u.file_count,
                "kind": u.media_kind,
                "sizeBytes": u.size_bytes,
                "snippet": u.snippet,
            })
        })
        .collect();

    format!(
        "你是一个专业的本地资源库整理助手。请把下面的文件或文件夹归类到用户的资源库根目录中。\n\
        要求：\n\
        1. 优先复用【已有子目录】；仅当现有目录不合适时才新建简明中文子目录，层级最多 2 级（如 `角色与IP/小暖`、`视频素材/成片`）。\n\
        2. 禁止输出绝对路径、`..` 或 `_inbox`。\n\
        3. 为每项给出 1-3 个简洁中文标签（tags）和一句简短说明（summary、reason）。\n\
        4. 只输出严格的 JSON 数组，不要 Markdown 代码块或任何多余解释，格式如下：\n\
        [{{\"id\":\"...\",\"targetDir\":\"一级目录/二级目录\",\"tags\":[\"标签1\"],\"summary\":\"简短描述\",\"reason\":\"分类理由\"}}]\n\n\
        【已有子目录】：\n- {}\n\n\
        【待整理项目】：\n{}",
        dirs_desc,
        serde_json::to_string(&items_json).unwrap_or_default()
    )
}

fn extract_json_array(raw: &str) -> Option<Vec<Value>> {
    let mut s = raw.trim().to_string();
    if let Some(idx) = s.rfind("</think>") {
        s = s[idx + "</think>".len()..].trim().to_string();
    }
    if let Some(start) = s.find('[') {
        if let Some(end) = s.rfind(']') {
            if end > start {
                let slice = &s[start..=end];
                if let Ok(arr) = serde_json::from_str::<Vec<Value>>(slice) {
                    return Some(arr);
                }
            }
        }
    }
    None
}

fn call_openai_provider(provider: &PlanAiProvider, prompt: &str) -> Result<Vec<Value>, String> {
    let client = Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let base = provider.base_url.trim_end_matches('/');
    let url = if base.ends_with("/chat/completions") {
        base.to_string()
    } else {
        format!("{}/chat/completions", base)
    };
    let body = json!({
        "model": provider.model,
        "temperature": 0.2,
        "messages": [
            { "role": "system", "content": "你是精准的文件分类整理助手，只输出严格 JSON 数组。" },
            { "role": "user", "content": prompt }
        ]
    });
    let resp = client
        .post(&url)
        .bearer_auth(provider.api_key.trim())
        .json(&body)
        .send()
        .map_err(|e| format!("AI Provider 请求失败: {}", e))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let text = resp.text().unwrap_or_default();
        return Err(format!("AI Provider HTTP {}: {}", status, text));
    }
    let val: Value = resp.json().map_err(|e| e.to_string())?;
    let content = val
        .pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    extract_json_array(content).ok_or_else(|| "AI 返回内容未能解析为 JSON 数组".into())
}

fn call_ollama_classifier(user_data: &Path, prompt: &str) -> Result<Vec<Value>, String> {
    let embed_cfg = crate::media_embed::load_config(user_data);
    let model = if !embed_cfg.caption_model.trim().is_empty() {
        embed_cfg.caption_model.clone()
    } else {
        "qwen3:8b".to_string()
    };
    let client = Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let url = format!("{}/api/chat", embed_cfg.ollama_base_url.trim_end_matches('/'));
    let body = json!({
        "model": model,
        "stream": false,
        "messages": [
            { "role": "user", "content": prompt }
        ]
    });
    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .map_err(|e| format!("Ollama 请求失败: {}", e))?;
    if !resp.status().is_success() {
        return Err(format!("Ollama HTTP {}", resp.status()));
    }
    let val: Value = resp.json().map_err(|e| e.to_string())?;
    let content = val
        .pointer("/message/content")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    extract_json_array(content).ok_or_else(|| "Ollama 返回内容未能解析为 JSON 数组".into())
}

pub fn plan_organize(
    user_data: &Path,
    inputs: Vec<PlanInputItem>,
    ai_provider: Option<PlanAiProvider>,
    send_text_snippet: bool,
) -> Result<PlanOrganizeResult, String> {
    let (root, _inbox, cfg) = ensure_library_dirs(user_data)?;
    let mut existing_dirs = Vec::new();
    collect_disk_dirs(&root, &root, 1, &cfg.inbox_dir_name, &mut existing_dirs);

    // 1. 展开输入为 FeatureUnit
    let mut units: Vec<FeatureUnit> = Vec::new();
    for inp in inputs {
        let p = PathBuf::from(&inp.path);
        if !p.exists() {
            continue;
        }
        let name = p
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        if name.is_empty() || name.starts_with('.') {
            continue;
        }
        // 二次安全拦截敏感文件
        if detect_sensitive_reason(&name).is_some() {
            continue;
        }

        if p.is_dir() && inp.mode == "bundle" {
            let (fc, sz, samples, _) = dir_stats_quick(&p, 500);
            units.push(FeatureUnit {
                id: Uuid::new_v4().to_string(),
                source_path: p,
                display_name: name,
                is_bundle: true,
                file_count: fc,
                media_kind: "folder".into(),
                size_bytes: sz,
                duplicate_of: None,
                snippet: format!("包含文件示例: {}", samples.join(", ")),
            });
        } else if p.is_dir() {
            // flatten 展开
            let mut stack = vec![p];
            while let Some(cur) = stack.pop() {
                let rd = match fs::read_dir(&cur) {
                    Ok(r) => r,
                    Err(_) => continue,
                };
                for entry in rd.flatten() {
                    let ep = entry.path();
                    let en = entry.file_name().to_string_lossy().to_string();
                    if en.starts_with('.') || detect_sensitive_reason(&en).is_some() {
                        continue;
                    }
                    if ep.is_dir() {
                        if detect_protected_dir_reason(&ep).is_none() {
                            stack.push(ep);
                        }
                    } else {
                        let sz = fs::metadata(&ep).map(|m| m.len()).unwrap_or(0);
                        let dup = if sz <= 100 * 1024 * 1024 {
                            sha256_file(&ep)
                                .ok()
                                .and_then(|h| find_duplicate_by_hash(user_data, &h))
                        } else {
                            None
                        };
                        let snippet = if send_text_snippet {
                            read_text_snippet(&ep, 400)
                        } else {
                            String::new()
                        };
                        units.push(FeatureUnit {
                            id: Uuid::new_v4().to_string(),
                            source_path: ep,
                            display_name: en.clone(),
                            is_bundle: false,
                            file_count: 1,
                            media_kind: infer_media_kind("", &en),
                            size_bytes: sz,
                            duplicate_of: dup,
                            snippet,
                        });
                    }
                }
            }
        } else {
            let sz = fs::metadata(&p).map(|m| m.len()).unwrap_or(0);
            let dup = if sz <= 100 * 1024 * 1024 {
                sha256_file(&p)
                    .ok()
                    .and_then(|h| find_duplicate_by_hash(user_data, &h))
            } else {
                None
            };
            let snippet = if send_text_snippet {
                read_text_snippet(&p, 400)
            } else {
                String::new()
            };
            units.push(FeatureUnit {
                id: Uuid::new_v4().to_string(),
                source_path: p,
                display_name: name.clone(),
                is_bundle: false,
                file_count: 1,
                media_kind: infer_media_kind("", &name),
                size_bytes: sz,
                duplicate_of: dup,
                snippet,
            });
        }
    }

    // 2. 分批调用 AI（仅对非重复项）
    let mut ai_map: std::collections::HashMap<String, (String, Vec<String>, String, String)> =
        std::collections::HashMap::new();
    let mut engine_used = "rule".to_string();
    let mut fallback_reason: Option<String> = None;

    let need_ai: Vec<&FeatureUnit> = units
        .iter()
        .filter(|u| u.duplicate_of.is_none())
        .collect();

    if !need_ai.is_empty() && cfg.classifier_mode != "rule" {
        let mut dynamic_dirs = existing_dirs.clone();
        for chunk in need_ai.chunks(25) {
            let prompt = build_classify_prompt(&dynamic_dirs, chunk);
            let res = if cfg.classifier_mode != "ollama" {
                if let Some(ref prov) = ai_provider {
                    if !prov.api_key.trim().is_empty() && !prov.base_url.trim().is_empty() {
                        match call_openai_provider(prov, &prompt) {
                            Ok(arr) => {
                                engine_used = format!("provider:{}", prov.model);
                                Ok(arr)
                            }
                            Err(e) => {
                                log::warn!("[MediaLibrary] AI provider classify failed: {}", e);
                                fallback_reason = Some(e.clone());
                                if cfg.classifier_mode == "auto" {
                                    call_ollama_classifier(user_data, &prompt).map(|arr| {
                                        engine_used = "ollama".into();
                                        fallback_reason = None;
                                        arr
                                    })
                                } else {
                                    Err(e)
                                }
                            }
                        }
                    } else if cfg.classifier_mode == "auto" {
                        fallback_reason = Some("EVA 设置未配置 AI 供应商 API Key".into());
                        call_ollama_classifier(user_data, &prompt).map(|arr| {
                            engine_used = "ollama".into();
                            fallback_reason = None;
                            arr
                        })
                    } else {
                        fallback_reason = Some("EVA 设置未配置 AI 供应商 API Key".into());
                        Err("未配置 AI Provider".into())
                    }
                } else if cfg.classifier_mode == "auto" {
                    fallback_reason = Some("EVA 设置未配置 AI 供应商 API Key".into());
                    call_ollama_classifier(user_data, &prompt).map(|arr| {
                        engine_used = "ollama".into();
                        fallback_reason = None;
                        arr
                    })
                } else {
                    fallback_reason = Some("EVA 设置未配置 AI 供应商 API Key".into());
                    Err("未配置 AI Provider".into())
                }
            } else {
                call_ollama_classifier(user_data, &prompt).map(|arr| {
                    engine_used = "ollama".into();
                    arr
                })
            };

            if let Ok(arr) = res {
                for obj in arr {
                    let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    if id.is_empty() {
                        continue;
                    }
                    let target_dir = sanitize_rel_dir(
                        obj.get("targetDir")
                            .and_then(|v| v.as_str())
                            .unwrap_or("未分类"),
                    );
                    if !dynamic_dirs.iter().any(|d| d == &target_dir) {
                        dynamic_dirs.push(target_dir.clone());
                    }
                    let tags: Vec<String> = obj
                        .get("tags")
                        .and_then(|v| v.as_array())
                        .map(|a| {
                            a.iter()
                                .filter_map(|x| x.as_str().map(|s| s.trim().to_string()))
                                .filter(|s| !s.is_empty())
                                .take(5)
                                .collect()
                        })
                        .unwrap_or_default();
                    let summary = obj
                        .get("summary")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    let reason = obj
                        .get("reason")
                        .and_then(|v| v.as_str())
                        .unwrap_or("AI 智能归类")
                        .trim()
                        .to_string();
                    ai_map.insert(id.to_string(), (target_dir, tags, summary, reason));
                }
            }
        }
    }

    // 3. 汇总计划
    let items: Vec<OrganizePlanItem> = units
        .into_iter()
        .map(|u| {
            let (target_dir, tags, summary, reason) = if let Some(ref dup) = u.duplicate_of {
                (
                    "(重复跳过)".into(),
                    vec![],
                    format!("与 {} 内容完全一致", dup),
                    "SHA-256 去重命中，将跳过复制".into(),
                )
            } else if let Some(hit) = ai_map.remove(&u.id) {
                hit
            } else {
                heuristic_classify(&u)
            };
            OrganizePlanItem {
                id: u.id,
                source_path: u.source_path.to_string_lossy().to_string(),
                display_name: u.display_name.clone(),
                is_bundle: u.is_bundle,
                file_count: u.file_count,
                media_kind: u.media_kind,
                size_bytes: u.size_bytes,
                duplicate_of: u.duplicate_of,
                target_dir,
                suggested_name: u.display_name,
                tags,
                summary,
                reason,
                checked: true,
            }
        })
        .collect();

    Ok(PlanOrganizeResult {
        engine_used,
        fallback_reason,
        items,
        existing_dirs,
    })
}

// ──────────────────────────────────────────────────
// Execute Organize & Batch Undo
// ──────────────────────────────────────────────────

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteOrganizeRequest {
    pub source_dir: Option<String>,
    pub mode: String,
    pub items: Vec<OrganizePlanItem>,
    pub move_files: bool,
    pub trash_empty_source: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchMovedEntry {
    pub asset_ids: Vec<String>,
    pub from_path: String,
    pub to_path: String,
    pub is_bundle: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteOrganizeResult {
    pub batch_id: String,
    pub moved_count: usize,
    pub duplicate_cleaned: usize,
    pub failed_count: usize,
    pub source_trashed: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestBatchSummary {
    pub id: String,
    pub source_dir: String,
    pub mode: String,
    pub item_count: i64,
    pub undone: bool,
    pub created_at: i64,
}

fn is_protected_source_dir(path: &Path, root: &Path, inbox: &Path) -> bool {
    if path == root || path == inbox {
        return true;
    }
    if let Some(home) = dirs::home_dir() {
        let protected = [
            home.clone(),
            home.join("Desktop"),
            home.join("Downloads"),
            home.join("Documents"),
            home.join("Pictures"),
            home.join("Movies"),
            home.join("Music"),
        ];
        if protected.iter().any(|p| p == path) {
            return true;
        }
    }
    false
}

fn dir_is_effectively_empty(dir: &Path) -> bool {
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return false,
    };
    for entry in rd.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name == ".DS_Store" || name == "Thumbs.db" {
            continue;
        }
        let p = entry.path();
        if p.is_dir() {
            if !dir_is_effectively_empty(&p) {
                return false;
            }
        } else {
            return false;
        }
    }
    true
}

fn index_local_file(
    user_data: &Path,
    root: &Path,
    dest_path: &Path,
    origin_path: &str,
    tags: &[String],
    summary: Option<&str>,
    source_tag: &str,
    generate_thumb: bool,
) -> Result<MediaAsset, String> {
    let filename = dest_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("untitled")
        .to_string();
    let mime = guess_mime(&filename);
    let kind = infer_media_kind(&mime, &filename);
    let size = fs::metadata(dest_path).ok().map(|m| m.len() as i64);
    // 大文件（>20MB）在批量整理时跳过全量 SHA-256 以保证毫秒级完成
    let hash = if size.unwrap_or(0) <= 20 * 1024 * 1024 {
        sha256_file(dest_path).ok()
    } else {
        None
    };
    let (width, height) = if kind == "image" {
        match image::image_dimensions(dest_path) {
            Ok((w, h)) => (Some(w as i64), Some(h as i64)),
            Err(_) => (None, None),
        }
    } else {
        (None, None)
    };
    let rel_path = dest_path
        .strip_prefix(root)
        .ok()
        .map(|r| r.to_string_lossy().replace('\\', "/"));
    let thumb_path = if generate_thumb {
        let thumb_key = hash
            .as_deref()
            .map(|h| &h[..h.len().min(16)])
            .unwrap_or(&filename);
        generate_thumbnail_from_path(user_data, dest_path, thumb_key)
    } else {
        None
    };

    let req = IngestRequest {
        cdn_url: None,
        local_path: Some(dest_path.to_string_lossy().to_string()),
        filename: Some(filename),
        mime_type: Some(mime),
        media_kind: Some(kind),
        content_hash: hash,
        width,
        height,
        duration_ms: None,
        file_size: size,
        prompt: None,
        source: Some(source_tag.into()),
        source_ref: None,
        cdn_provider: None,
        favorite: Some(false),
        notes: None,
        rel_path,
        origin_path: Some(origin_path.to_string()),
        thumb_path,
        summary: summary
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        created_at: None,
        tags: tags.to_vec(),
        purpose_tags: vec![],
        style_tags: vec![],
    };

    let res = ingest_asset(user_data, req)?;
    crate::media_embed::enqueue_after_ingest(user_data, &res.asset.id);
    Ok(res.asset)
}

pub fn execute_organize(
    user_data: &Path,
    req: ExecuteOrganizeRequest,
) -> Result<ExecuteOrganizeResult, String> {
    let (root, inbox, _cfg) = ensure_library_dirs(user_data)?;
    let batch_id = Uuid::new_v4().to_string();
    let mut moved_entries: Vec<BatchMovedEntry> = Vec::new();
    let mut moved_count = 0usize;
    let mut duplicate_cleaned = 0usize;
    let mut failed_count = 0usize;
    let mut errors: Vec<String> = Vec::new();
    let mut touched_parents: HashSet<PathBuf> = HashSet::new();

    for item in req.items.into_iter().filter(|i| i.checked) {
        let from = PathBuf::from(&item.source_path);
        if !from.exists() {
            failed_count += 1;
            errors.push(format!("源文件不存在: {}", item.display_name));
            continue;
        }
        if let Some(parent) = from.parent() {
            touched_parents.insert(parent.to_path_buf());
        }

        // 重复文件处理：不重复存，若 move_files=true 则移入废纸篓清理源
        if item.duplicate_of.is_some() {
            if req.move_files {
                match move_to_trash(&from) {
                    Ok(()) => duplicate_cleaned += 1,
                    Err(e) => {
                        failed_count += 1;
                        errors.push(format!("清理重复文件 {} 失败: {}", item.display_name, e));
                    }
                }
            } else {
                duplicate_cleaned += 1;
            }
            continue;
        }

        let target_rel_dir = sanitize_rel_dir(&item.target_dir);
        let dest_dir = root.join(&target_rel_dir);
        if let Err(e) = fs::create_dir_all(&dest_dir) {
            failed_count += 1;
            errors.push(format!("创建目标目录 {} 失败: {}", target_rel_dir, e));
            continue;
        }

        let dest_name = sanitize_filename(&item.suggested_name, &item.display_name);
        let dest_path = unique_dest_path(&dest_dir, &dest_name);

        let transfer_res = if req.move_files {
            move_path_safe(&from, &dest_path)
        } else if from.is_dir() {
            copy_dir_recursive(&from, &dest_path)
        } else {
            fs::copy(&from, &dest_path).map(|_| ()).map_err(|e| e.to_string())
        };

        if let Err(e) = transfer_res {
            failed_count += 1;
            errors.push(format!("移动 {} 失败: {}", item.display_name, e));
            continue;
        }

        // 写索引
        let mut created_ids = Vec::new();
        let summary_opt = if item.summary.trim().is_empty() {
            None
        } else {
            Some(item.summary.as_str())
        };
        if item.is_bundle && dest_path.is_dir() {
            let mut stack = vec![dest_path.clone()];
            while let Some(cur) = stack.pop() {
                let rd = match fs::read_dir(&cur) {
                    Ok(r) => r,
                    Err(_) => continue,
                };
                for entry in rd.flatten() {
                    let ep = entry.path();
                    if entry.file_name().to_string_lossy().starts_with('.') {
                        continue;
                    }
                    if ep.is_dir() {
                        stack.push(ep);
                    } else if let Ok(asset) = index_local_file(
                        user_data,
                        &root,
                        &ep,
                        &item.source_path,
                        &item.tags,
                        summary_opt,
                        "ai-organize",
                        false,
                    ) {
                        created_ids.push(asset.id);
                    }
                }
            }
        } else if let Ok(asset) = index_local_file(
            user_data,
            &root,
            &dest_path,
            &item.source_path,
            &item.tags,
            summary_opt,
            "ai-organize",
            false,
        ) {
            created_ids.push(asset.id);
        }

        moved_count += 1;
        moved_entries.push(BatchMovedEntry {
            asset_ids: created_ids,
            from_path: item.source_path,
            to_path: dest_path.to_string_lossy().to_string(),
            is_bundle: item.is_bundle,
        });
    }

    // 清理已清空的源目录（绝不删除受保护的系统顶层目录 / root / inbox）
    let mut source_trashed = false;
    if req.move_files && req.trash_empty_source {
        if let Some(ref src_dir_str) = req.source_dir {
            let src_dir = PathBuf::from(src_dir_str);
            if src_dir.is_dir()
                && !is_protected_source_dir(&src_dir, &root, &inbox)
                && dir_is_effectively_empty(&src_dir)
            {
                if move_to_trash(&src_dir).is_ok() {
                    source_trashed = true;
                }
            }
        }
        // 也清理 _inbox 内已清空的子目录
        for parent in touched_parents {
            if parent.starts_with(&inbox)
                && parent != inbox
                && parent.is_dir()
                && dir_is_effectively_empty(&parent)
            {
                let _ = move_to_trash(&parent);
            }
        }
    }

    // 记录批次日志（仅当实际有移动发生）
    if !moved_entries.is_empty() {
        if let Ok(conn) = open_db(user_data) {
            let _ = init_schema(&conn);
            let items_json = serde_json::to_string(&moved_entries).unwrap_or_else(|_| "[]".into());
            let _ = conn.execute(
                "INSERT INTO ingest_batches (id, source_dir, mode, item_count, items_json, undone, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 0, ?6)",
                params![
                    batch_id,
                    req.source_dir.unwrap_or_else(|| "drop".into()),
                    req.mode,
                    moved_entries.len() as i64,
                    items_json,
                    now_ms()
                ],
            );
        }
    }

    Ok(ExecuteOrganizeResult {
        batch_id,
        moved_count,
        duplicate_cleaned,
        failed_count,
        source_trashed,
        errors,
    })
}

pub fn list_batches(user_data: &Path) -> Result<Vec<IngestBatchSummary>, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    let mut stmt = conn
        .prepare(
            "SELECT id, source_dir, mode, item_count, undone, created_at
             FROM ingest_batches ORDER BY created_at DESC LIMIT 30",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(IngestBatchSummary {
                id: r.get(0)?,
                source_dir: r.get(1)?,
                mode: r.get(2)?,
                item_count: r.get(3)?,
                undone: r.get::<_, i64>(4)? != 0,
                created_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    Ok(rows.flatten().collect())
}

pub fn undo_batch(user_data: &Path, batch_id: &str) -> Result<usize, String> {
    let conn = open_db(user_data)?;
    init_schema(&conn)?;
    let (items_json, undone): (String, i64) = conn
        .query_row(
            "SELECT items_json, undone FROM ingest_batches WHERE id = ?1",
            params![batch_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|_| "未找到该整理批次".to_string())?;
    if undone != 0 {
        return Err("该批次已撤销".into());
    }
    let entries: Vec<BatchMovedEntry> =
        serde_json::from_str(&items_json).map_err(|e| e.to_string())?;
    let mut restored = 0usize;
    for entry in entries {
        let to = PathBuf::from(&entry.to_path);
        let from = PathBuf::from(&entry.from_path);
        if to.exists() {
            if move_path_safe(&to, &from).is_ok() {
                restored += 1;
            }
        }
        for aid in entry.asset_ids {
            let _ = conn.execute("DELETE FROM assets_fts WHERE id = ?1", params![aid]);
            let _ = conn.execute("DELETE FROM assets WHERE id = ?1", params![aid]);
        }
    }
    conn.execute(
        "UPDATE ingest_batches SET undone = 1 WHERE id = ?1",
        params![batch_id],
    )
    .map_err(|e| e.to_string())?;
    Ok(restored)
}

// ──────────────────────────────────────────────────
// Local Import (default, no CDN upload) + On-demand CDN Upload
// ──────────────────────────────────────────────────

pub fn import_bytes_local(
    user_data: &Path,
    data_base64: &str,
    filename: &str,
    target_subdir: Option<&str>,
) -> Result<MediaAsset, String> {
    let (root, inbox, _cfg) = ensure_library_dirs(user_data)?;
    let clean = if let Some(idx) = data_base64.find(',') {
        &data_base64[idx + 1..]
    } else {
        data_base64
    };
    let data = B64
        .decode(clean.trim())
        .map_err(|e| format!("base64 解码失败: {}", e))?;
    if data.is_empty() {
        return Err("空文件".into());
    }

    let safe_name = sanitize_filename(filename, "import.bin");
    let dest_dir = match target_subdir {
        Some(sub) if !sub.trim().is_empty() => {
            let rel = sanitize_rel_dir(sub);
            let d = root.join(rel);
            fs::create_dir_all(&d).map_err(|e| e.to_string())?;
            d
        }
        _ => inbox,
    };
    let dest_path = unique_dest_path(&dest_dir, &safe_name);
    fs::write(&dest_path, &data).map_err(|e| format!("写入本地文件失败: {}", e))?;

    index_local_file(
        user_data,
        &root,
        &dest_path,
        &dest_path.to_string_lossy(),
        &[],
        None,
        "local-import",
        true,
    )
}

pub fn upload_asset_to_cdn(user_data: &Path, asset_id: &str) -> Result<MediaAsset, String> {
    let asset = crate::media_assets::get_asset(user_data, asset_id)?
        .ok_or_else(|| "素材不存在".to_string())?;
    if let Some(ref existing) = asset.cdn_url {
        if !existing.trim().is_empty() {
            return Ok(asset);
        }
    }
    let local_path = asset
        .local_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "该素材没有本地文件，无法上传到图床".to_string())?;
    let p = Path::new(local_path);
    if !p.is_file() {
        return Err(format!("本地文件不存在: {}", local_path));
    }
    let (url, _key, _fname) = crate::cdn::upload_path(user_data, p)?;
    update_asset(
        user_data,
        asset_id,
        UpdateAssetRequest {
            filename: None,
            prompt: None,
            notes: None,
            caption: None,
            summary: None,
            cdn_url: Some(url),
            cdn_provider: Some("aliyun_oss".into()),
            local_path: None,
            rel_path: None,
            thumb_path: None,
            favorite: None,
            media_kind: None,
            tags: None,
            purpose_tags: None,
            style_tags: None,
        },
    )
}

// ──────────────────────────────────────────────────
// Tauri Commands
// ──────────────────────────────────────────────────

fn user_data_from(state: &State<SharedMediaAssetsState>) -> Result<PathBuf, String> {
    let g = state.lock().map_err(|e| e.to_string())?;
    Ok(g.user_data_dir.clone())
}

#[tauri::command]
pub fn media_library_get_config(
    app: AppHandle,
    state: State<SharedMediaAssetsState>,
) -> Result<MediaLibraryConfig, String> {
    let ud = user_data_from(&state)?;
    let (_, _, cfg) = ensure_library_dirs(&ud)?;
    allow_root_in_asset_scope(&app, &ud);
    Ok(cfg)
}

#[tauri::command]
pub fn media_library_save_config(
    app: AppHandle,
    state: State<SharedMediaAssetsState>,
    config: MediaLibraryConfigSave,
) -> Result<MediaLibraryConfig, String> {
    let ud = user_data_from(&state)?;
    let mut cfg = load_config(&ud);
    if let Some(v) = config.root_dir {
        let t = v.trim().to_string();
        if !t.is_empty() {
            cfg.root_dir = t;
        }
    }
    if let Some(v) = config.inbox_dir_name {
        let t = v.trim().trim_matches('/').to_string();
        if !t.is_empty() {
            cfg.inbox_dir_name = t;
        }
    }
    if let Some(v) = config.rename_on_organize {
        cfg.rename_on_organize = v;
    }
    if let Some(v) = config.delete_origin_to_trash {
        cfg.delete_origin_to_trash = v;
    }
    if let Some(v) = config.classifier_mode {
        if matches!(v.as_str(), "auto" | "provider" | "ollama" | "rule") {
            cfg.classifier_mode = v;
        }
    }
    save_config(&ud, &cfg)?;
    let _ = ensure_library_dirs(&ud)?;
    allow_root_in_asset_scope(&app, &ud);
    Ok(cfg)
}

#[tauri::command]
pub async fn media_library_pick_folder(prompt: Option<String>) -> Result<Option<String>, String> {
    let p = prompt.unwrap_or_else(|| "请选择文件夹".into());
    tauri::async_runtime::spawn_blocking(move || pick_folder_macos(&p))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn media_library_list_folders(
    app: AppHandle,
    state: State<SharedMediaAssetsState>,
) -> Result<LibraryFoldersResult, String> {
    let ud = user_data_from(&state)?;
    allow_root_in_asset_scope(&app, &ud);
    list_library_folders(&ud)
}

#[tauri::command]
pub async fn media_library_import_bytes(
    app: AppHandle,
    state: State<'_, SharedMediaAssetsState>,
    data_base64: String,
    filename: String,
    target_subdir: Option<String>,
) -> Result<MediaAsset, String> {
    let ud = user_data_from(&state)?;
    allow_root_in_asset_scope(&app, &ud);
    tauri::async_runtime::spawn_blocking(move || {
        import_bytes_local(&ud, &data_base64, &filename, target_subdir.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_library_upload_asset_to_cdn(
    state: State<'_, SharedMediaAssetsState>,
    id: String,
) -> Result<MediaAsset, String> {
    let ud = user_data_from(&state)?;
    tauri::async_runtime::spawn_blocking(move || upload_asset_to_cdn(&ud, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn media_library_reveal_in_finder(path: String) -> Result<(), String> {
    reveal_in_finder(Path::new(&path))
}

#[tauri::command]
pub fn media_library_open_path(path: String) -> Result<(), String> {
    open::that(Path::new(&path)).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn media_library_open_inbox(state: State<SharedMediaAssetsState>) -> Result<String, String> {
    let ud = user_data_from(&state)?;
    let (_, inbox, _) = ensure_library_dirs(&ud)?;
    open::that(&inbox).map_err(|e| e.to_string())?;
    Ok(inbox.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn media_library_scan_paths(
    state: State<'_, SharedMediaAssetsState>,
    paths: Vec<String>,
) -> Result<ScanResult, String> {
    let ud = user_data_from(&state)?;
    tauri::async_runtime::spawn_blocking(move || scan_paths(&ud, paths))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_library_scan_inbox(
    state: State<'_, SharedMediaAssetsState>,
) -> Result<ScanResult, String> {
    let ud = user_data_from(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let (_, inbox, _) = ensure_library_dirs(&ud)?;
        scan_paths(&ud, vec![inbox.to_string_lossy().to_string()])
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_library_plan_organize(
    state: State<'_, SharedMediaAssetsState>,
    items: Vec<PlanInputItem>,
    ai_provider: Option<PlanAiProvider>,
    send_text_snippet: Option<bool>,
) -> Result<PlanOrganizeResult, String> {
    let ud = user_data_from(&state)?;
    let send_snippet = send_text_snippet.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        plan_organize(&ud, items, ai_provider, send_snippet)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_library_execute_organize(
    app: AppHandle,
    state: State<'_, SharedMediaAssetsState>,
    request: ExecuteOrganizeRequest,
) -> Result<ExecuteOrganizeResult, String> {
    let ud = user_data_from(&state)?;
    allow_root_in_asset_scope(&app, &ud);
    tauri::async_runtime::spawn_blocking(move || execute_organize(&ud, request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn media_library_list_batches(
    state: State<SharedMediaAssetsState>,
) -> Result<Vec<IngestBatchSummary>, String> {
    let ud = user_data_from(&state)?;
    list_batches(&ud)
}

pub fn generate_video_thumbnail(
    user_data: &Path,
    video_path: &Path,
    asset_id: &str,
) -> Result<String, String> {
    if !video_path.is_file() {
        return Err("视频文件不存在".into());
    }
    let thumbs_dir = user_data.join(THUMBS_DIR_NAME);
    fs::create_dir_all(&thumbs_dir).map_err(|e| e.to_string())?;
    let safe_id: String = asset_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(48)
        .collect();
    let out_jpg = thumbs_dir.join(format!("vid_{}.jpg", safe_id));
    if out_jpg.is_file() && fs::metadata(&out_jpg).map(|m| m.len() > 0).unwrap_or(false) {
        return Ok(out_jpg.to_string_lossy().to_string());
    }

    // 方案 1：macOS 原生 QuickLook（每台 Mac 自带，无需用户安装 ffmpeg）
    #[cfg(target_os = "macos")]
    {
        let tmp_dir = std::env::temp_dir().join(format!("eva-ql-{}", Uuid::new_v4()));
        if fs::create_dir_all(&tmp_dir).is_ok() {
            let status = Command::new("/usr/bin/qlmanage")
                .args([
                    "-t",
                    "-s",
                    "480",
                    "-o",
                    &tmp_dir.to_string_lossy(),
                    &video_path.to_string_lossy(),
                ])
                .output();
            if let Ok(out) = status {
                if out.status.success() {
                    if let Ok(rd) = fs::read_dir(&tmp_dir) {
                        for entry in rd.flatten() {
                            let p = entry.path();
                            if p.is_file() {
                                if let Ok(raw) = fs::read(&p) {
                                    if let Ok(img) = image::load_from_memory(&raw) {
                                        let thumb = img.thumbnail(480, 480);
                                        let mut buf = Vec::new();
                                        let mut cursor = std::io::Cursor::new(&mut buf);
                                        if thumb.write_to(&mut cursor, image::ImageFormat::Jpeg).is_ok()
                                            && fs::write(&out_jpg, &buf).is_ok()
                                        {
                                            let _ = fs::remove_dir_all(&tmp_dir);
                                            return Ok(out_jpg.to_string_lossy().to_string());
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            let _ = fs::remove_dir_all(&tmp_dir);
        }
    }

    // 方案 2：回落 ffmpeg（兼容 Homebrew / 系统 PATH）
    let ffmpeg_bins = ["ffmpeg", "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
    for bin in ffmpeg_bins {
        for ss in ["0.5", "0"] {
            let res = Command::new(bin)
                .args([
                    "-y",
                    "-ss",
                    ss,
                    "-i",
                    &video_path.to_string_lossy(),
                    "-vframes",
                    "1",
                    "-vf",
                    "scale=480:-2",
                    "-q:v",
                    "4",
                    &out_jpg.to_string_lossy(),
                ])
                .output();
            if let Ok(out) = res {
                if out.status.success()
                    && out_jpg.is_file()
                    && fs::metadata(&out_jpg).map(|m| m.len() > 0).unwrap_or(false)
                {
                    return Ok(out_jpg.to_string_lossy().to_string());
                }
            }
        }
    }

    Err("视频抽帧失败".into())
}

pub fn ensure_video_thumb(user_data: &Path, asset_id: &str) -> Result<Option<String>, String> {
    let asset = match crate::media_assets::get_asset(user_data, asset_id)? {
        Some(a) => a,
        None => return Ok(None),
    };
    if let Some(ref tp) = asset.thumb_path {
        if Path::new(tp).is_file() {
            return Ok(Some(tp.clone()));
        }
    }
    if asset.media_kind != "video" {
        return Ok(None);
    }
    let lp = match asset.local_path.as_deref() {
        Some(p) if !p.trim().is_empty() => p,
        _ => return Ok(None),
    };
    let thumb = generate_video_thumbnail(user_data, Path::new(lp), asset_id)?;
    let _ = update_asset(
        user_data,
        asset_id,
        UpdateAssetRequest {
            filename: None,
            prompt: None,
            notes: None,
            caption: None,
            summary: None,
            cdn_url: None,
            cdn_provider: None,
            local_path: None,
            rel_path: None,
            thumb_path: Some(thumb.clone()),
            favorite: None,
            media_kind: None,
            tags: None,
            purpose_tags: None,
            style_tags: None,
        },
    );
    Ok(Some(thumb))
}

#[tauri::command]
pub async fn media_library_ensure_video_thumb(
    app: AppHandle,
    state: State<'_, SharedMediaAssetsState>,
    id: String,
) -> Result<Option<String>, String> {
    let ud = user_data_from(&state)?;
    allow_root_in_asset_scope(&app, &ud);
    tauri::async_runtime::spawn_blocking(move || ensure_video_thumb(&ud, &id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn media_library_undo_batch(
    state: State<'_, SharedMediaAssetsState>,
    batch_id: String,
) -> Result<usize, String> {
    let ud = user_data_from(&state)?;
    tauri::async_runtime::spawn_blocking(move || undo_batch(&ud, &batch_id))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;

    fn temp_dir(tag: &str) -> PathBuf {
        let d = env::temp_dir().join(format!("eva-ml-{}-{}", tag, Uuid::new_v4()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn sensitive_and_path_sanitization() {
        assert!(detect_sensitive_reason("1Password Emergency Kit.pdf").is_some());
        assert!(detect_sensitive_reason("Chrome 密码.csv").is_some());
        assert!(detect_sensitive_reason("client_secret_123.json").is_some());
        assert!(detect_sensitive_reason("normal_photo.png").is_none());

        assert_eq!(sanitize_rel_dir("../角色与IP/小暖/a/b"), "角色与IP/小暖/a");
        assert_eq!(sanitize_rel_dir("/_inbox/"), "未分类");
    }

    #[test]
    fn scan_plan_execute_and_undo_e2e() {
        let ud = temp_dir("ud");
        let root = temp_dir("root");
        let src = temp_dir("src");

        save_config(
            &ud,
            &MediaLibraryConfig {
                root_dir: root.to_string_lossy().to_string(),
                inbox_dir_name: "_inbox".into(),
                rename_on_organize: false,
                delete_origin_to_trash: false,
                classifier_mode: "rule".into(),
            },
        )
        .unwrap();

        let f_shot = src.join("CleanShot 2026-10-01.png");
        let f_secret = src.join("Chrome 密码.csv");
        fs::write(&f_shot, b"fake-png-content").unwrap();
        fs::write(&f_secret, b"secret-data").unwrap();

        let scan = scan_paths(&ud, vec![src.to_string_lossy().to_string()]).unwrap();
        assert_eq!(scan.items.len(), 2);
        assert!(scan.items.iter().any(|i| i.name == "Chrome 密码.csv" && i.sensitive));

        let plan = plan_organize(
            &ud,
            vec![PlanInputItem {
                path: f_shot.to_string_lossy().to_string(),
                mode: "flatten".into(),
            }],
            None,
            false,
        )
        .unwrap();
        assert_eq!(plan.items.len(), 1);
        assert_eq!(plan.items[0].target_dir, "图片与截图/日常截图");

        let exec = execute_organize(
            &ud,
            ExecuteOrganizeRequest {
                source_dir: Some(src.to_string_lossy().to_string()),
                mode: "drop".into(),
                items: plan.items,
                move_files: true,
                trash_empty_source: false,
            },
        )
        .unwrap();
        assert_eq!(exec.moved_count, 1);
        assert!(!f_shot.exists());
        assert!(root.join("图片与截图/日常截图/CleanShot 2026-10-01.png").exists());

        // 撤销回滚
        let restored = undo_batch(&ud, &exec.batch_id).unwrap();
        assert_eq!(restored, 1);
        assert!(f_shot.exists());

        let _ = fs::remove_dir_all(&ud);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&src);
    }
}
