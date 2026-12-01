# EVA 本地优先资源库（Media Assets v2）设计方案

> 定位：**本地优先（Local-First）+ AI 自动收纳整理的个人资源中枢**。  
> 统一管理生成的图片/视频、下载的参考资料与各类零碎文档；**默认纯本地存储与检索**，按需上传图床获取外链，并保留 PicList 兼容上传接口（直传图床 + 本地留备份）。

---

## 1. 产品定位与边界

| 能力 | 定位 |
|---|---|
| **唯一根目录（Library Root）** | 用户只配置一个根文件夹（如 `~/EVA-ResourceLibrary`）；内部子目录全部由 AI 自动创建、复用与维护 |
| **投递箱（`_inbox/`）** | 根目录下的统一入口，日常生成的图/视频/参考资料随手丢入，AI 批处理归类后自动清空 |
| **Finder 拖拽直达** | 支持从 Finder 直接拖入零散文件或整个文件夹，原生获取真实本地路径并弹出收纳预览 |
| **老目录发现（V2）** | 扫描 `~/Desktop` / `~/Downloads` / `~/Documents`，自动排除软件数据与敏感文件，AI 推荐可收录清单 |
| **图床按需化** | UI 导入/收纳默认**不上传图床**；需要外链时单条按需点击「上传到图床」 |
| **外部 `/upload` 兼容** | PicList / Obsidian 兼容接口保持直接上传 OSS 返回 URL，**同时在本地根目录 `图床上传/YYYYMM/` 留一份备份** |
| **视觉回溯 / 剪贴板 / Vault** | 各自独立；收纳时检测到敏感凭证文件（密码/密钥/证书）自动拦截，不送云端 AI，建议转入 Vault |

---

## 2. 目录模型

```text
<LibraryRoot>/                 # 用户唯一配置的根目录，默认 ~/Documents/EVA-ResourceLibrary
├── _inbox/                    # 投递箱：日常随手投放，AI 整理后移出清空
├── 图床上传/                  # 外部 /upload 接口自动留存的本地备份（按 YYYYMM 分层）
│   └── 202611/
└── <AI 自动规划的子目录>/     # 由 AI 参考现有目录树渐进创建（2~3 级，优先复用已有目录）
    ├── 角色与IP/
    ├── 视频素材/
    ├── 设计与参考/
    └── 学习与文档/
```

配置持久化于 `userData/media_library_config.json`：

```json
{
  "rootDir": "/Users/<user>/Documents/EVA-ResourceLibrary",
  "inboxDirName": "_inbox",
  "autoOrganizeOnDrop": false,
  "renameOnOrganize": false,
  "deleteOriginToTrash": true,
  "classifierMode": "auto"
}
```

- `classifierMode`：`auto`（优先 EVA 已配置 AI Provider，未配置时回落本地 Ollama，都不可用时回落本地启发式规则）| `provider` | `ollama` | `rule`。

---

## 3. 三类入库与图床策略

| 入口 | 本地存储 | 图床（OSS） | 去重策略 |
|---|---|---|---|
| **素材库 UI（按钮选文件 / ⌘V 粘贴 / 拖拽文件）** | 写入 `<Root>/_inbox/`（或直接走 AI 收纳预览归档），生成本地缩略图 + SHA-256 + 写库 | **不上传**；详情页/卡片按需点击「上传到图床」 | 按 `content_hash`（SHA-256）去重 |
| **Finder 拖拽文件夹 / 整理 `_inbox` / 扫描老目录** | 扫描 → 体检（整包/拆散/跳过/敏感）→ AI 规划 → 预览确认 → 原子移动到 `<Root>/<targetDir>/` → 原目录移入废纸篓 | **不上传**；按需上传 | 按 `content_hash` 识别重复并跳过移动 |
| **PicList 兼容 `POST /upload`（14220 / 36677）** | 自动保存副本到 `<Root>/图床上传/YYYYMM/` 并记录 `local_path` / `rel_path` / `content_hash` | **直接上传 OSS** 返回 CDN URL | 按 `cdn_url` / `content_hash` Upsert |

### 删除策略
- 仅本地资产：移入 macOS 废纸篓（失败时回落直接删除），清理缩略图与数据库记录。
- 含云端 `cdn_url` 的资产：弹窗可勾选是否同时删除云端 OSS 对象（默认勾选；云端删除失败则中止并保留本地记录，避免孤儿文件）。

---

## 4. 全类型文件支持与本地预览

扩展 `media_kind` 分类：
- `image`：png, jpg, jpeg, gif, webp, svg, bmp, heic, heif, avif
- `video`：mp4, mov, webm, mkv, m4v, avi
- `audio`：mp3, wav, aac, m4a, flac, ogg
- `document`：pdf, doc, docx, xls, xlsx, ppt, pptx, txt, md, rtf, csv, pages, numbers, key, epub
- `archive`：zip, rar, 7z, tar, gz, tgz, dmg, pkg, apk
- `code`：rs, ts, tsx, js, jsx, py, go, java, swift, json, yaml, yml, toml, css, html, xml, sh, sql, excalidraw
- `other`：其余类型（含 `.vrm` 等 3D 模型）

本地预览方案：
- 图片生成 ≤ 480px 缩略图存于 `userData/media-thumbs/<id>.jpg`，通过 Tauri `assetProtocol`（`convertFileSrc`）毫秒级加载。
- 详情页对本地大图/视频/音频动态授权 `assetProtocolScope` 访问 `<LibraryRoot>`，无需图床即可播放/查看；支持一键「在 Finder 中显示（`open -R`）」和「默认应用打开」。

---

## 5. AI 收纳与整理引擎

### 5.1 顶层体检（Triage）与安全护栏
处理任意外部目录或 `_inbox` 时，先做本地规则体检：
- **敏感拦截（Sensitive Guard）**：文件名/后缀匹配 `1Password`、`密码`、`password`、`client_secret`、`mfa_export`、`id_rsa`、`.pem`、`.p12`、`.cer`、`.certSigningRequest`、`openvpn`、`.env` 等 → **禁止内容外发云端 AI**，默认取消勾选并标红提示转入 Vault。
- **系统/重型包保护（Skip）**：`.app` / `.xcodeproj` / `.screenstudio` / `node_modules` / `.git` / `google-cloud-sdk` / `百度云同步盘` / `nascache` / `Screen Studio Presets` / `PlatformIO` / `bruno` / `Codex` / `Qoder` 等，以及单目录文件数 > 500 的大型数据集默认跳过。
- **粒度自动判断**：
  - **拆散整理（Flatten）**：散落文件或杂乱截图/图片集合，逐项归类。
  - **整包归档（Bundle）**：有明确主题结构的子目录（如 `安然定妆照`、`中小学教材`），整体移入 `<Root>/<分类>/<目录名>`，并递归为内部文件建立索引。

### 5.2 AI 分类规划（Dry-Run 预览）
1. 读取 `<LibraryRoot>` 当前已有目录树（最多 2 层）。
2. 为待整理条目抽取轻量特征：文件名、类型、大小、父目录线索；纯文本/Markdown/JSON/代码读取前 800 字符（非敏感）。
3. 调用 AI 输出结构化 JSON 方案：每项给出 `targetDir`（相对 Root，2~3 级）、`tags`、`summary`、`reason`。
4. 界面展示分组预览，用户可修改任意条目的 `targetDir` 或取消勾选。

### 5.3 原子执行与一键撤销（Undo）
- 同盘 `fs::rename`，跨盘 `copy + sha256 校验 + remove`；目标同名冲突自动追加 `_2` 后缀，绝不覆盖。
- 源目录全部勾选文件成功移出且无残留后，调用 macOS Finder 移入废纸篓（`osascript` `move POSIX file ... to trash`）。
- 批次移动映射落库 `ingest_batches`，支持在「整理历史」中一键回滚还原。

---

## 6. 数据模型演进（`userData/media-assets.db`）

在现有 `assets` / `tags` / `asset_tags` / `assets_fts` / `asset_embeddings` / `embed_queue` 基础上，平滑追加列与表：

```sql
-- assets 表新增列（向后兼容 ALTER TABLE）
ALTER TABLE assets ADD COLUMN rel_path TEXT;      -- 相对 LibraryRoot 的路径
ALTER TABLE assets ADD COLUMN origin_path TEXT;   -- 收纳前的原始路径
ALTER TABLE assets ADD COLUMN thumb_path TEXT;    -- 本地缩略图绝对路径（userData/media-thumbs/）
ALTER TABLE assets ADD COLUMN summary TEXT;       -- AI 摘要/分类说明

-- 整理批次日志（支持一键撤销）
CREATE TABLE IF NOT EXISTS ingest_batches (
  id          TEXT PRIMARY KEY,
  source_dir  TEXT NOT NULL,
  mode        TEXT NOT NULL,        -- inbox | drop | discovery
  item_count  INTEGER NOT NULL,
  items_json  TEXT NOT NULL,        -- [{assetId, fromPath, toPath, isBundle}]
  undone      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
```

同时修复 `update_asset` / `set_asset_tags` 重建 `assets_fts` 时同步保留 `caption` 与 `summary`，避免更新元数据后丢失全文搜索。

---

## 7. 实施路线

- **V1（本地优先底座 + Finder 拖拽 + Inbox AI 收纳）**：
  1. 根目录配置、全类型 `media_kind`、本地缩略图、`assetProtocol` 动态授权与本地预览、Finder 定位/打开。
  2. 素材库 UI 默认本地导入 + 单条按需「上传到图床」；`POST /upload` 增加本地备份写入。
  3. Tauri 原生 `onDragDropEvent` 接收 Finder 拖入的文件与文件夹。
  4. 完整收纳引擎（体检 + 敏感拦截 + SHA-256 去重 + AI 目录规划 + 预览确认/修改 + 原子移动 + 废纸篓清理 + 一键撤销）+ 左侧 AI 目录树浏览。
- **V2（老目录发现收录）**：
  - 扫描 `~/Desktop` / `~/Downloads` / `~/Documents` 生成 AI 推荐收录清单，勾选后复用 V1 收纳引擎一键归档。
