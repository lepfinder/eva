import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Image as ImageIcon,
  Search,
  Star,
  RefreshCw,
  Film,
  Play,
  Music,
  File as FileIcon,
  FileText,
  FileSpreadsheet,
  Presentation,
  BookOpen,
  FileArchive,
  FileCode,
  Folder,
  FolderInput,
  FolderOpen,
  Inbox,
  Settings2,
  ExternalLink,
  PanelLeft,
  Trash2,
  Copy,
  Check,
  CloudUpload,
  Cloud,
  HardDrive,
  Code2,
  Upload,
  Loader2,
  Sparkles,
  Brain,
  MoreHorizontal,
  X,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Button, buttonVariants } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { Badge } from '@/components/ui/badge'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import clsx from 'clsx'
import { OrganizeModal } from '@/components/media/OrganizeModal'
import { LibraryConfigModal } from '@/components/media/LibraryConfigModal'
import { getActiveAiConfig } from '@/components/AiProviderSettings'
import {
  type AssetListResult,
  type LibraryFoldersResult,
  type MediaAsset,
  type ScanResult,
  formatBytesShort,
} from '@/components/media/types'

interface SemanticHit {
  asset: MediaAsset
  score: number
}

interface EmbedStats {
  totalAssets: number
  indexed: number
  errors: number
  queued: number
  model: string
  enabled: boolean
  indexing?: boolean
}

interface MediaEmbedConfig {
  enabled: boolean
  provider: 'ollama' | 'dashscope_multimodal' | 'openai_compatible' | string
  apiBaseUrl: string
  apiKey: string
  ollamaBaseUrl: string
  model: string
  autoTag: boolean
  captionProvider: 'openai_compatible' | 'ollama' | string
  captionBaseUrl: string
  captionApiKey: string
  captionModel: string
  captionEnabled: boolean
}

interface AssetEmbedInfo {
  assetId: string
  status: 'ok' | 'error' | 'pending' | string
  model?: string | null
  indexedAt?: number | null
  errorMsg?: string | null
  dims?: number | null
  caption?: string | null
  queued: boolean
  captionStatus?: string | null
  captionError?: string | null
}

type KindFilter = 'all' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'code' | 'other'

function KindIcon({ kind, filename }: { kind: string; filename?: string }) {
  const ext = filename ? extOf(filename) : ''
  if (kind === 'video') return <Film className="h-8 w-8 opacity-40" />
  if (kind === 'audio') return <Music className="h-8 w-8 text-violet-500/75" />
  if (kind === 'image') return <ImageIcon className="h-8 w-8 opacity-40" />
  if (kind === 'archive') return <FileArchive className="h-8 w-8 text-amber-600/75 dark:text-amber-400/75" />
  if (kind === 'code') return <FileCode className="h-8 w-8 text-cyan-600/75 dark:text-cyan-400/75" />
  if (ext === 'pdf') return <FileText className="h-8 w-8 text-rose-500/80" />
  if (ext === 'doc' || ext === 'docx' || ext === 'pages' || ext === 'rtf') {
    return <FileText className="h-8 w-8 text-blue-500/80" />
  }
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv' || ext === 'numbers') {
    return <FileSpreadsheet className="h-8 w-8 text-emerald-600/80 dark:text-emerald-400/80" />
  }
  if (ext === 'ppt' || ext === 'pptx' || ext === 'key') {
    return <Presentation className="h-8 w-8 text-orange-500/80" />
  }
  if (ext === 'epub') return <BookOpen className="h-8 w-8 text-purple-500/80" />
  if (kind === 'document' || ext === 'md' || ext === 'txt') {
    return <FileText className="h-8 w-8 text-slate-500/80 dark:text-slate-400/80" />
  }
  return <FileIcon className="h-8 w-8 opacity-40" />
}

function FileTypeThumb({ kind, filename }: { kind: string; filename: string }) {
  const ext = extOf(filename)
  const label = (ext || kind || 'file').toUpperCase().slice(0, 6)

  let bgClass = 'bg-muted/40'
  let badgeClass = 'bg-muted text-muted-foreground'

  if (ext === 'pdf') {
    bgClass = 'bg-rose-500/[0.06] dark:bg-rose-500/10'
    badgeClass = 'bg-rose-500/15 text-rose-600 dark:text-rose-400'
  } else if (ext === 'doc' || ext === 'docx' || ext === 'pages' || ext === 'rtf') {
    bgClass = 'bg-blue-500/[0.06] dark:bg-blue-500/10'
    badgeClass = 'bg-blue-500/15 text-blue-600 dark:text-blue-400'
  } else if (ext === 'xls' || ext === 'xlsx' || ext === 'csv' || ext === 'numbers') {
    bgClass = 'bg-emerald-500/[0.06] dark:bg-emerald-500/10'
    badgeClass = 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
  } else if (ext === 'ppt' || ext === 'pptx' || ext === 'key') {
    bgClass = 'bg-orange-500/[0.06] dark:bg-orange-500/10'
    badgeClass = 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
  } else if (ext === 'md' || ext === 'txt') {
    bgClass = 'bg-slate-500/[0.06] dark:bg-slate-500/10'
    badgeClass = 'bg-slate-500/15 text-slate-600 dark:text-slate-300'
  } else if (ext === 'epub') {
    bgClass = 'bg-purple-500/[0.06] dark:bg-purple-500/10'
    badgeClass = 'bg-purple-500/15 text-purple-600 dark:text-purple-400'
  } else if (kind === 'audio') {
    bgClass = 'bg-violet-500/[0.06] dark:bg-violet-500/10'
    badgeClass = 'bg-violet-500/15 text-violet-600 dark:text-violet-400'
  } else if (kind === 'archive') {
    bgClass = 'bg-amber-500/[0.06] dark:bg-amber-500/10'
    badgeClass = 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
  } else if (kind === 'code') {
    bgClass = 'bg-cyan-500/[0.06] dark:bg-cyan-500/10'
    badgeClass = 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-400'
  }

  return (
    <div className={clsx('flex h-full w-full flex-col items-center justify-center gap-2', bgClass)}>
      <KindIcon kind={kind} filename={filename} />
      <span className={clsx('rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider', badgeClass)}>
        {label}
      </span>
    </div>
  )
}

function safeAssetSrc(localPath?: string | null): string | null {
  if (!localPath || !localPath.trim()) return null
  try {
    return convertFileSrc(localPath)
  } catch {
    return null
  }
}

function cardPreviewUrl(asset: MediaAsset): string | null {
  if (asset.thumbPath) {
    const s = safeAssetSrc(asset.thumbPath)
    if (s) return s
  }
  if (asset.mediaKind === 'image' && asset.localPath) {
    const s = safeAssetSrc(asset.localPath)
    if (s) return s
  }
  if (asset.cdnUrl) return asset.cdnUrl
  return null
}

function VideoThumb({
  assetId,
  initialThumbPath,
  hasLocalPath,
  filename,
}: {
  assetId: string
  initialThumbPath?: string | null
  hasLocalPath: boolean
  filename: string
}) {
  const [thumbPath, setThumbPath] = useState<string | null>(initialThumbPath ?? null)
  const [imgFailed, setImgFailed] = useState(false)

  useEffect(() => {
    setThumbPath(initialThumbPath ?? null)
    setImgFailed(false)
  }, [assetId, initialThumbPath])

  useEffect(() => {
    if (thumbPath || !hasLocalPath) return
    let cancelled = false
    void invoke<string | null>('media_library_ensure_video_thumb', { id: assetId })
      .then((tp) => {
        if (!cancelled && tp) setThumbPath(tp)
      })
      .catch(() => {
        /* fallback to placeholder */
      })
    return () => {
      cancelled = true
    }
  }, [assetId, thumbPath, hasLocalPath])

  const imgUrl = !imgFailed && thumbPath ? safeAssetSrc(thumbPath) : null
  if (!imgUrl) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-muted/40">
        <Film className="h-8 w-8 opacity-40" />
        <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-muted-foreground">
          {(extOf(filename) || 'VIDEO').toUpperCase()}
        </span>
      </div>
    )
  }

  return (
    <>
      <img
        src={imgUrl}
        alt={filename}
        onError={() => setImgFailed(true)}
        className="h-full w-full object-cover"
        loading="lazy"
      />
      <span className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/60 text-white backdrop-blur-sm">
        <Play className="h-2.5 w-2.5 fill-white ml-0.5" />
      </span>
    </>
  )
}

function detailPreviewUrl(asset: MediaAsset): string | null {
  if (asset.localPath) {
    const s = safeAssetSrc(asset.localPath)
    if (s) return s
  }
  if (asset.cdnUrl) return asset.cdnUrl
  return null
}

function formatBytes(n?: number | null): string {
  return formatBytesShort(n)
}

function formatTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return String(ms)
  }
}

/** 卡片用紧凑时间：一天内相对，否则 YYYY-MM-DD HH:mm */
function formatCardTime(ms: number): string {
  if (!ms || ms <= 0) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000)
  if (diffSec < 30) return '刚刚'
  if (diffSec < 60) return `${diffSec}秒前`
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function embedStatusLabel(status?: string | null, queued?: boolean): string {
  if (status === 'ok') return '已索引'
  if (status === 'error') return '索引失败'
  if (queued) return '排队中'
  return '未索引'
}

const IMAGE_EXT = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'heic', 'heif', 'avif',
])

function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i + 1).toLowerCase() : ''
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true
  return IMAGE_EXT.has(extOf(file.name))
}

function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function pasteFilename(mime: string): string {
  const ext =
    mime === 'image/jpeg' ? 'jpg'
    : mime === 'image/gif' ? 'gif'
    : mime === 'image/webp' ? 'webp'
    : 'png'
  const stamp = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const name = [
    stamp.getFullYear(),
    pad(stamp.getMonth() + 1),
    pad(stamp.getDate()),
    '_',
    pad(stamp.getHours()),
    pad(stamp.getMinutes()),
    pad(stamp.getSeconds()),
  ].join('')
  return `paste_${name}.${ext}`
}

const PAGE_SIZE_OPTIONS = [50, 100] as const

/** Build numbered page items with ellipsis gaps, e.g. 1 2 3 4 5 … 18 */
function buildPageItems(current: number, total: number): Array<number | 'ellipsis'> {
  if (total <= 0) return []
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)

  const pages = new Set<number>([1, total])
  for (let i = current - 2; i <= current + 2; i++) {
    if (i >= 1 && i <= total) pages.add(i)
  }
  if (current <= 4) {
    for (let i = 1; i <= 5; i++) pages.add(i)
  }
  if (current >= total - 3) {
    for (let i = total - 4; i <= total; i++) {
      if (i >= 1) pages.add(i)
    }
  }

  const sorted = [...pages].sort((a, b) => a - b)
  const out: Array<number | 'ellipsis'> = []
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0 && sorted[i]! - sorted[i - 1]! > 1) out.push('ellipsis')
    out.push(sorted[i]!)
  }
  return out
}

export function MediaAssetsPage() {
  const [items, setItems] = useState<MediaAsset[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [q, setQ] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const [cloudFilter, setCloudFilter] = useState<'all' | 'cloud' | 'local'>('all')
  const [favoriteOnly, setFavoriteOnly] = useState(false)
  const [activeFolder, setActiveFolder] = useState<string | null>(null)
  const [showFolderTree, setShowFolderTree] = useState(true)
  const [foldersInfo, setFoldersInfo] = useState<LibraryFoldersResult | null>(null)
  const [selected, setSelected] = useState<MediaAsset | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<MediaAsset | null>(null)
  const [deleteAlsoCloud, setDeleteAlsoCloud] = useState(true)
  const [cdnUploadingId, setCdnUploadingId] = useState<string | null>(null)
  const [organizeOpen, setOrganizeOpen] = useState(false)
  const [organizeMode, setOrganizeMode] = useState<'inbox' | 'drop' | 'folder'>('drop')
  const [scanResult, setScanResult] = useState<ScanResult | null>(null)
  const [scanningDrop, setScanningDrop] = useState(false)
  const [libraryCfgOpen, setLibraryCfgOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedCardId, setCopiedCardId] = useState<string | null>(null)
  const [toastMsg, setToastMsg] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadLabel, setUploadLabel] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)
  const pageRef = useRef<HTMLDivElement>(null)
  const loadGenRef = useRef(0)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<(typeof PAGE_SIZE_OPTIONS)[number]>(50)
  const [aiSearching, setAiSearching] = useState(false)
  const [aiMergedCount, setAiMergedCount] = useState(0)
  const [indexing, setIndexing] = useState(false)
  const [indexingScope, setIndexingScope] = useState<string | null>(null)
  const [embedStats, setEmbedStats] = useState<EmbedStats | null>(null)
  const [embedStatusMap, setEmbedStatusMap] = useState<Record<string, AssetEmbedInfo>>({})
  const [detailEmbed, setDetailEmbed] = useState<AssetEmbedInfo | null>(null)
  const [captionGenerating, setCaptionGenerating] = useState(false)
  const [embedCfgOpen, setEmbedCfgOpen] = useState(false)
  const [embedCfg, setEmbedCfg] = useState<MediaEmbedConfig | null>(null)
  const [embedCfgSaving, setEmbedCfgSaving] = useState(false)

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg)
    window.setTimeout(() => setToastMsg(null), 4000)
  }, [])

  const refreshFolders = useCallback(async () => {
    try {
      const res = await invoke<LibraryFoldersResult>('media_library_list_folders')
      setFoldersInfo(res)
    } catch {
      /* ignore if backend not ready */
    }
  }, [])

  const refreshEmbedStats = useCallback(async () => {
    try {
      const s = await invoke<EmbedStats>('media_embed_stats')
      setEmbedStats(s)
    } catch {
      /* ignore if backend not ready */
    }
    try {
      const list = await invoke<AssetEmbedInfo[]>('media_embed_list_statuses')
      const map: Record<string, AssetEmbedInfo> = {}
      for (const info of list) map[info.assetId] = info
      setEmbedStatusMap(map)
    } catch {
      /* ignore */
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    setAiMergedCount(0)
    loadGenRef.current += 1
    const gen = loadGenRef.current
    try {
      const offset = (page - 1) * pageSize
      const res = await invoke<AssetListResult>('media_assets_list', {
        limit: pageSize,
        offset,
        q: q.trim() || null,
        mediaKind: kind === 'all' ? null : kind,
        favoriteOnly,
        tag: null,
        folderPrefix: activeFolder,
        cloudFilter: cloudFilter === 'all' ? null : cloudFilter,
      })
      if (gen !== loadGenRef.current) return
      // If filters/deletes left us past the last page, clamp back.
      if (res.total > 0 && offset >= res.total) {
        const last = Math.max(1, Math.ceil(res.total / pageSize))
        setPage(last)
        return
      }
      setItems(res.items)
      setTotal(res.total)
      void refreshEmbedStats()
      void refreshFolders()
    } catch (e) {
      console.error('[MediaAssets] list failed', e)
      if (gen !== loadGenRef.current) return
      setError(String(e))
      setItems([])
      setTotal(0)
    } finally {
      if (gen === loadGenRef.current) {
        setLoading(false)
      }
    }
  }, [q, kind, cloudFilter, favoriteOnly, activeFolder, page, pageSize, refreshEmbedStats, refreshFolders])

  useEffect(() => {
    void load()
  }, [load])

  // 统一搜索：有搜索词时，防抖 600ms 后台静默补一趟 AI 读描述检索，结果去重合并到当前列表
  const triggerAiSupplement = useCallback(
    async (queryText: string, gen: number) => {
      const active = getActiveAiConfig()
      if (!active?.config.apiKey.trim()) return
      setAiSearching(true)
      try {
        const res = await invoke<{ items: SemanticHit[]; total: number }>('media_embed_semantic_search', {
          query: queryText,
          limit: 30,
          mediaKind: kind === 'all' ? null : kind,
          cloudFilter: cloudFilter === 'all' ? null : cloudFilter,
          aiProvider: {
            baseUrl: active.config.baseUrl,
            apiKey: active.config.apiKey,
            model: active.config.visionModel?.trim() || active.config.model,
          },
        })
        if (gen !== loadGenRef.current) return
        let aiList = res.items.map((h) => h.asset)
        if (favoriteOnly) aiList = aiList.filter((a) => a.favorite)
        if (activeFolder) {
          const prefix = activeFolder.replace(/^\/+|\/+$/g, '')
          aiList = aiList.filter(
            (a) => a.relPath === prefix || Boolean(a.relPath?.startsWith(`${prefix}/`)),
          )
        }
        if (aiList.length === 0) return
        setItems((prev) => {
          const seen = new Set(prev.map((x) => x.id))
          const extra = aiList.filter((a) => !seen.has(a.id))
          if (extra.length === 0) return prev
          setAiMergedCount(extra.length)
          setTotal((t) => Math.max(t, prev.length + extra.length))
          return [...prev, ...extra]
        })
      } catch {
        /* 静默降级，不打断本地搜索 */
      } finally {
        if (gen === loadGenRef.current) {
          setAiSearching(false)
        }
      }
    },
    [kind, cloudFilter, favoriteOnly, activeFolder],
  )

  useEffect(() => {
    const trimmed = q.trim()
    if (!trimmed || page !== 1) {
      setAiSearching(false)
      return
    }
    const gen = loadGenRef.current
    const timer = window.setTimeout(() => {
      void triggerAiSupplement(trimmed, gen)
    }, 600)
    return () => window.clearTimeout(timer)
  }, [q, page, triggerAiSupplement])

  const totalPages = Math.max(1, Math.ceil(Math.max(total, 0) / pageSize))
  const showPager = total > 0 && aiMergedCount === 0
  const currentPage = Math.min(page, totalPages)
  const pageItems = buildPageItems(currentPage, totalPages)

  useEffect(() => {
    if (!selected) {
      setDetailEmbed(null)
      setCaptionGenerating(false)
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const info = await invoke<AssetEmbedInfo>('media_embed_get_asset_info', {
          assetId: selected.id,
        })
        if (!cancelled) {
          setDetailEmbed(info)
          setCaptionGenerating(info.captionStatus === 'running')
        }
      } catch {
        if (!cancelled) {
          setDetailEmbed(embedStatusMap[selected.id] ?? null)
          setCaptionGenerating(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id])

  const applyCaptionInfo = useCallback(
    (info: AssetEmbedInfo) => {
      setDetailEmbed(info)
      setEmbedStatusMap((prev) => ({ ...prev, [info.assetId]: info }))
      if (info.caption) {
        setSelected((prev) => (prev && prev.id === info.assetId ? { ...prev, caption: info.caption } : prev))
        setItems((prev) =>
          prev.map((a) => (a.id === info.assetId ? { ...a, caption: info.caption } : a)),
        )
      }
      const running = info.captionStatus === 'running'
      setCaptionGenerating(running)
      if (info.captionStatus === 'error' && info.captionError) {
        setError(info.captionError)
      }
    },
    [],
  )

  const generateCaption = async () => {
    if (!selected || captionGenerating) return
    setCaptionGenerating(true)
    setError(null)
    const assetId = selected.id
    try {
      const active = getActiveAiConfig()
      const aiProvider =
        active && active.config.apiKey.trim()
          ? {
              baseUrl: active.config.baseUrl,
              apiKey: active.config.apiKey,
              model: active.config.visionModel?.trim() || active.config.model,
            }
          : null
      await invoke<{ started: boolean; alreadyRunning?: boolean }>('media_embed_start_caption', {
        assetId,
        aiProvider,
      })
      setDetailEmbed((prev) =>
        prev && prev.assetId === assetId
          ? { ...prev, captionStatus: 'running', captionError: null }
          : {
              assetId,
              status: prev?.status ?? 'pending',
              queued: prev?.queued ?? false,
              caption: prev?.caption ?? selected.caption,
              captionStatus: 'running',
              captionError: null,
            },
      )
      showToast('正在生成描述…')
    } catch (e) {
      setCaptionGenerating(false)
      setError(String(e))
    }
  }

  const toggleFavorite = async (asset: MediaAsset) => {
    try {
      const updated = await invoke<MediaAsset>('media_assets_update', {
        id: asset.id,
        payload: { favorite: !asset.favorite },
      })
      setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
      if (selected?.id === updated.id) setSelected(updated)
    } catch (e) {
      console.error('[MediaAssets] favorite failed', e)
    }
  }

  const assetCopyUrl = (asset: MediaAsset): string | null => {
    const url = asset.cdnUrl?.trim() || asset.localPath?.trim() || null
    return url || null
  }

  const copyUrl = async (url: string, opts?: { cardId?: string }) => {
    try {
      await navigator.clipboard.writeText(url)
      if (opts?.cardId) {
        setCopiedCardId(opts.cardId)
        window.setTimeout(() => {
          setCopiedCardId((cur) => (cur === opts.cardId ? null : cur))
        }, 1500)
      } else {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      }
    } catch (e) {
      console.error('[MediaAssets] copy failed', e)
      setError('复制失败')
    }
  }

  const copyAsset = async (asset: MediaAsset) => {
    const url = assetCopyUrl(asset)
    if (!url) {
      setError('该素材没有可复制的 URL')
      return
    }
    await copyUrl(url, { cardId: asset.id })
    showToast('已复制云端链接')
  }

  const copyAssetMarkdown = async (asset: MediaAsset) => {
    const url = asset.cdnUrl?.trim()
    if (!url) {
      setError('该素材尚未上传图床')
      return
    }
    const md = asset.mediaKind === 'image' ? `![${asset.filename}](${url})` : `[${asset.filename}](${url})`
    await copyUrl(md, { cardId: asset.id })
    showToast('已复制 Markdown 链接')
  }

  const formatDeleteError = (e: unknown): string => {
    const raw = typeof e === 'string' ? e : e instanceof Error ? e.message : String(e)
    if (
      raw.includes('oss:DeleteObject') ||
      raw.includes('AccessDenied') ||
      raw.includes('拒绝删除')
    ) {
      return `云端删除被拒绝：当前 AccessKey 缺少 oss:DeleteObject 权限。本地记录未删除。\n${raw}`
    }
    return raw
  }

  const requestDelete = (asset: MediaAsset) => {
    if (deleting) return
    setError(null)
    setDeleteAlsoCloud(Boolean(asset.cdnUrl?.trim()))
    setPendingDelete(asset)
  }

  const confirmDelete = async () => {
    const target = pendingDelete
    if (!target) return

    setDeleting(true)
    setError(null)
    setToastMsg(null)
    try {
      const res = await invoke<{ id: string; cloudDeleted: boolean; localFileDeleted: boolean }>(
        'media_assets_delete',
        { id: target.id, deleteCloud: deleteAlsoCloud },
      )
      setItems((prev) => prev.filter((x) => x.id !== target.id))
      setTotal((t) => Math.max(0, t - 1))
      if (selected?.id === target.id) setSelected(null)
      setPendingDelete(null)
      void refreshFolders()
      setToastMsg(
        res.cloudDeleted
          ? `已删除「${target.filename}」（云端 + 本地）`
          : `已删除「${target.filename}」（已移入废纸篓并移除索引）`,
      )
      window.setTimeout(() => setToastMsg(null), 4000)
    } catch (e) {
      console.error('[MediaAssets] delete failed', e)
      setError(formatDeleteError(e))
      setPendingDelete(null)
    } finally {
      setDeleting(false)
    }
  }

  /** 单条素材按需上传到图床获取外链 */
  const uploadAssetToCdn = async (asset: MediaAsset) => {
    if (cdnUploadingId) return
    setCdnUploadingId(asset.id)
    setError(null)
    try {
      const updated = await invoke<MediaAsset>('media_library_upload_asset_to_cdn', {
        id: asset.id,
      })
      setItems((prev) => prev.map((x) => (x.id === updated.id ? updated : x)))
      if (selected?.id === updated.id) setSelected(updated)
      if (updated.cdnUrl) {
        await navigator.clipboard.writeText(updated.cdnUrl).catch(() => {})
        showToast('已上传到图床并复制链接')
      } else {
        showToast('已上传到图床')
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setCdnUploadingId(null)
    }
  }

  /** 扫描指定本地路径（Finder 拖入 / 选择文件夹）并弹出 AI 收纳向导 */
  const startScanPaths = useCallback(
    async (paths: string[], mode: 'drop' | 'folder') => {
      if (!paths.length || scanningDrop) return
      setScanningDrop(true)
      setError(null)
      try {
        const res = await invoke<ScanResult>('media_library_scan_paths', { paths })
        setScanResult(res)
        setOrganizeMode(mode)
        setOrganizeOpen(true)
      } catch (e) {
        setError(String(e))
      } finally {
        setScanningDrop(false)
      }
    },
    [scanningDrop],
  )

  /** 扫描 _inbox 投递箱 */
  const startOrganizeInbox = async () => {
    if (scanningDrop) return
    setScanningDrop(true)
    setError(null)
    try {
      const res = await invoke<ScanResult>('media_library_scan_inbox')
      setScanResult(res)
      setOrganizeMode('inbox')
      setOrganizeOpen(true)
    } catch (e) {
      setError(String(e))
    } finally {
      setScanningDrop(false)
    }
  }

  /** 选择本机任意文件夹进行收纳 */
  const pickAndScanFolder = async () => {
    try {
      const picked = await invoke<string | null>('media_library_pick_folder', {
        prompt: '选择要收纳整理的文件夹',
      })
      if (picked) {
        await startScanPaths([picked], 'folder')
      }
    } catch (e) {
      setError(String(e))
    }
  }

  /** 默认纯本地导入（不传图床），存入 _inbox 或当前选中目录 */
  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return
      const list = [...files]
      list.sort((a, b) => Number(isImageFile(b)) - Number(isImageFile(a)))

      setUploading(true)
      setError(null)
      setToastMsg(null)
      setUploadProgress(0)
      let ok = 0
      let fail = 0
      const errors: string[] = []

      for (let i = 0; i < list.length; i++) {
        const file = list[i]
        setUploadLabel(`导入本地库 ${i + 1}/${list.length} · ${file.name}`)
        setUploadProgress(Math.round((i / list.length) * 100))
        try {
          const dataUrl = await fileToDataUrl(file)
          await invoke<MediaAsset>('media_library_import_bytes', {
            dataBase64: dataUrl,
            filename: file.name || `import_${i + 1}.bin`,
            targetSubdir: activeFolder,
          })
          ok += 1
        } catch (e) {
          fail += 1
          errors.push(`${file.name}: ${String(e)}`)
        }
        setUploadProgress(Math.round(((i + 1) / list.length) * 100))
      }

      setUploading(false)
      setUploadLabel('')
      setUploadProgress(0)

      if (ok > 0) {
        await load()
        showToast(
          fail > 0
            ? `已本地导入 ${ok} 个，失败 ${fail} 个`
            : activeFolder
              ? `已导入 ${ok} 个到本地「${activeFolder}」`
              : `已导入 ${ok} 个到本地 _inbox（未上传图床）`,
        )
      }
      if (fail > 0) {
        setError(errors.slice(0, 3).join('\n'))
      }
    },
    [activeFolder, load, showToast],
  )

  // Tauri 原生 Finder 拖拽监听：可直接识别拖入的文件夹与多文件真实路径
  useEffect(() => {
    let unlisten: (() => void) | null = null
    void (async () => {
      try {
        unlisten = await getCurrentWebview().onDragDropEvent((event) => {
          const p = event.payload
          if (p.type === 'enter' || p.type === 'over') {
            setDragOver(true)
          } else if (p.type === 'leave') {
            setDragOver(false)
          } else if (p.type === 'drop') {
            setDragOver(false)
            if (p.paths && p.paths.length > 0) {
              void startScanPaths(p.paths, 'drop')
            }
          }
        })
      } catch {
        /* non-tauri browser preview */
      }
    })()
    return () => {
      if (unlisten) unlisten()
    }
  }, [startScanPaths])

  const openFilePicker = () => {
    if (uploading) return
    fileInputRef.current?.click()
  }

  const onFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : []
    e.target.value = ''
    if (files.length) void uploadFiles(files)
  }

  const onDragEnter = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current += 1
    if (e.dataTransfer.types.includes('Files')) setDragOver(true)
  }

  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (e.dataTransfer.types.includes('Files')) {
      e.dataTransfer.dropEffect = 'copy'
    }
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragDepthRef.current = 0
    setDragOver(false)
    // Tauri 桌面端由原生 onDragDropEvent 接管（可拿到真实本地路径与文件夹）
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) return
    if (uploading) return
    const files = Array.from(e.dataTransfer.files || [])
    if (files.length) void uploadFiles(files)
  }

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (uploading) return
      const target = e.target as HTMLElement | null
      if (target) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || target.isContentEditable) return
      }

      const items = e.clipboardData?.items
      if (!items?.length) return
      const imageFiles: File[] = []
      for (const item of Array.from(items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const blob = item.getAsFile()
          if (!blob) continue
          const name =
            blob.name && blob.name !== 'image.png'
              ? blob.name
              : pasteFilename(item.type || blob.type || 'image/png')
          imageFiles.push(new File([blob], name, { type: blob.type || item.type || 'image/png' }))
        }
      }
      if (imageFiles.length === 0) return
      e.preventDefault()
      void uploadFiles(imageFiles)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [uploadFiles, uploading])


  const runIndexBatch = async (folderPrefix?: string | null) => {
    if (indexing) return
    setIndexing(true)
    setIndexingScope(folderPrefix || null)
    setError(null)
    try {
      const active = getActiveAiConfig()
      const aiProvider =
        active && active.config.apiKey.trim()
          ? {
              baseUrl: active.config.baseUrl,
              apiKey: active.config.apiKey,
              model: active.config.visionModel?.trim() || active.config.model,
            }
          : null
      const res = await invoke<{ started: boolean; alreadyRunning?: boolean; enqueued?: number }>(
        'media_embed_start_indexing',
        {
          batchSize: 8,
          folderPrefix: folderPrefix || null,
          aiProvider,
        },
      )
      if (res.alreadyRunning) {
        showToast('索引已在后台运行')
      } else if (res.enqueued === 0) {
        setIndexing(false)
        setIndexingScope(null)
        showToast(folderPrefix ? `目录「${folderPrefix}」已全部索引完成` : '全部素材均已索引')
      } else {
        showToast(
          folderPrefix
            ? `已开始索引「${folderPrefix}」（待处理 ${res.enqueued ?? 0} 项）…`
            : `已开始全库语义索引（待处理 ${res.enqueued ?? 0} 项）…`,
        )
      }
      await refreshEmbedStats()
    } catch (e) {
      setIndexing(false)
      setIndexingScope(null)
      setError(String(e))
    }
  }

  const stopIndexing = async () => {
    try {
      await invoke('media_embed_stop_indexing')
      showToast('正在停止索引…')
    } catch (e) {
      setError(String(e))
    }
  }

  // Poll embed stats while background indexing runs.
  useEffect(() => {
    if (!indexing && !embedStats?.indexing) return
    const t = window.setInterval(() => {
      void refreshEmbedStats()
    }, 1200)
    return () => window.clearInterval(t)
  }, [indexing, embedStats?.indexing, refreshEmbedStats])

  // Sync local indexing flag from stats.
  useEffect(() => {
    if (typeof embedStats?.indexing === 'boolean') {
      setIndexing(embedStats.indexing)
    }
  }, [embedStats?.indexing])

  // Poll caption status for open detail while generating.
  useEffect(() => {
    if (!selected || !captionGenerating) return
    const assetId = selected.id
    let cancelled = false
    const tick = async () => {
      try {
        const info = await invoke<AssetEmbedInfo>('media_embed_get_asset_info', { assetId })
        if (cancelled) return
        const stillRunning = info.captionStatus === 'running'
        applyCaptionInfo(info)
        if (!stillRunning) {
          if (info.captionStatus === 'error') {
            /* error surfaced via applyCaptionInfo */
          } else if (info.caption) {
            showToast('描述已生成')
          }
        }
      } catch {
        /* ignore */
      }
    }
    const t = window.setInterval(() => {
      void tick()
    }, 1500)
    void tick()
    return () => {
      cancelled = true
      window.clearInterval(t)
    }
  }, [selected?.id, captionGenerating, applyCaptionInfo, showToast])

  // Background job events.
  useEffect(() => {
    let unsubs: Array<() => void> = []
    void (async () => {
      try {
        unsubs.push(
          await listen<{ stats?: EmbedStats }>('media-embed://index-progress', (ev) => {
            if (ev.payload?.stats) setEmbedStats(ev.payload.stats)
            setIndexing(true)
            void refreshEmbedStats()
          }),
        )
        unsubs.push(
          await listen<{ stats?: EmbedStats }>('media-embed://index-done', (ev) => {
            if (ev.payload?.stats) setEmbedStats(ev.payload.stats)
            setIndexing(false)
            void refreshEmbedStats()
            showToast('索引完成')
          }),
        )
        unsubs.push(
          await listen<{ error?: string }>('media-embed://index-error', (ev) => {
            setIndexing(false)
            if (ev.payload?.error) setError(ev.payload.error)
            void refreshEmbedStats()
          }),
        )
        unsubs.push(
          await listen<AssetEmbedInfo>('media-embed://caption-done', (ev) => {
            applyCaptionInfo({ ...ev.payload, captionStatus: null, captionError: null })
            setCaptionGenerating(false)
            showToast('描述已生成')
          }),
        )
        unsubs.push(
          await listen<{ assetId: string; error: string }>('media-embed://caption-error', (ev) => {
            const { assetId, error } = ev.payload
            setCaptionGenerating(false)
            setError(error)
            setDetailEmbed((prev) =>
              prev && prev.assetId === assetId
                ? { ...prev, captionStatus: 'error', captionError: error }
                : prev,
            )
          }),
        )
      } catch {
        /* not in tauri */
      }
    })()
    return () => {
      for (const u of unsubs) u()
    }
  }, [applyCaptionInfo, refreshEmbedStats, showToast])

  const openEmbedCfg = async () => {

    try {
      const cfg = await invoke<MediaEmbedConfig>('media_embed_get_config')
      setEmbedCfg(cfg)
      setEmbedCfgOpen(true)
      void refreshEmbedStats()
    } catch (e) {
      setError(String(e))
    }
  }

  const saveEmbedCfg = async () => {
    if (!embedCfg) return
    setEmbedCfgSaving(true)
    try {
      const saved = await invoke<MediaEmbedConfig>('media_embed_save_config', {
        config: {
          enabled: true,
          provider: 'summary_only',
          ollamaBaseUrl: embedCfg.ollamaBaseUrl,
          captionProvider: embedCfg.captionProvider || 'openai_compatible',
          captionModel: embedCfg.captionModel,
          captionEnabled: true,
        },
      })
      setEmbedCfg(saved)
      setEmbedCfgOpen(false)
      showToast('AI 索引配置已保存')
      await refreshEmbedStats()
    } catch (e) {
      setError(String(e))
    } finally {
      setEmbedCfgSaving(false)
    }
  }

  const filtersActive = kind !== 'all' || cloudFilter !== 'all' || favoriteOnly || activeFolder !== null

  const pendingHasCloud = Boolean(pendingDelete?.cdnUrl?.trim())

  return (
    <TooltipProvider delayDuration={300}>
      <div
        ref={pageRef}
        tabIndex={-1}
        className="relative flex h-full min-h-0 flex-col gap-3 outline-none"
        onDragEnter={onDragEnter}
        onDragLeave={onDragLeave}
        onDragOver={onDragOver}
        onDrop={onDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={onFileInputChange}
        />
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">素材库</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              本地优先资源库 · 直接从 Finder 拖入文件或文件夹由 AI 自动分类收纳 · 按需上传图床
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" className="font-mono text-[11px]">
              {total} 项
            </Badge>
            <Button
              size="sm"
              variant={foldersInfo && foldersInfo.inboxPendingCount > 0 ? 'default' : 'outline'}
              onClick={() => void startOrganizeInbox()}
              disabled={scanningDrop}
              title="AI 整理根目录 _inbox 中的待归档文件"
            >
              {scanningDrop ? (
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              ) : (
                <Inbox className="h-4 w-4 mr-1.5" />
              )}
              整理 Inbox
              {foldersInfo && foldersInfo.inboxPendingCount > 0 ? (
                <Badge variant="secondary" className="ml-1.5 px-1.5 py-0 text-[10px] font-mono">
                  {foldersInfo.inboxPendingCount}
                </Badge>
              ) : null}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void pickAndScanFolder()}
              disabled={scanningDrop}
              title="选择本机任意文件夹，由 AI 体检并收纳进资源库"
            >
              <FolderInput className="h-4 w-4 mr-1.5" />
              收纳文件夹
            </Button>
            <Button size="sm" variant="secondary" onClick={openFilePicker} disabled={uploading}>
              {uploading ? (
                <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
              ) : (
                <Upload className="h-4 w-4 mr-1.5" />
              )}
              导入文件
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="h-9 w-9 px-0" aria-label="更多">
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onClick={() => setLibraryCfgOpen(true)}>
                  <Settings2 className="h-4 w-4 mr-2" />
                  资源库设置与历史
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => void invoke('media_library_open_inbox').catch((e) => setError(String(e)))}
                >
                  <FolderOpen className="h-4 w-4 mr-2" />
                  在 Finder 打开 _inbox
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    window.dispatchEvent(
                      new CustomEvent('navigate-to-page', {
                        detail: { page: 'settings', tab: 'cdn' },
                      }),
                    )
                  }}
                >
                  <CloudUpload className="h-4 w-4 mr-2" />
                  图床配置
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={loading || uploading}
                  onClick={() => void load()}
                >
                  <RefreshCw className={clsx('h-4 w-4 mr-2', loading && 'animate-spin')} />
                  刷新
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => void openEmbedCfg()}>
                  <Brain className="h-4 w-4 mr-2" />
                  智能索引
                  {embedStats ? (
                    <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                      {embedStats.indexed}/{embedStats.totalAssets}
                    </span>
                  ) : null}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant={showFolderTree ? 'secondary' : 'outline'}
            className="h-9 w-9 px-0 shrink-0"
            onClick={() => setShowFolderTree((v) => !v)}
            title="切换目录树侧栏"
          >
            <PanelLeft className="h-4 w-4" />
          </Button>
          <div className="relative flex-1 min-w-[200px] max-w-md">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <input
              className="w-full h-9 rounded-md border bg-background pl-9 pr-8 text-sm outline-none focus:ring-2 focus:ring-ring"
              placeholder="搜索文件名、内容或描述（自动融合 AI 检索）"
              value={q}
              onChange={(e) => {
                setQ(e.target.value)
                setPage(1)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && q.trim()) {
                  void load().then(() => {
                    void triggerAiSupplement(q.trim(), loadGenRef.current)
                  })
                }
              }}
            />
            {aiSearching && (
              <span
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-violet-500"
                title="AI 正在读描述补充相关结果…"
              >
                <Sparkles className="h-3.5 w-3.5 animate-pulse" />
              </span>
            )}
          </div>
          <div className="h-5 w-px bg-border/70 mx-0.5 hidden sm:block" />
          <Select
            value={kind}
            onValueChange={(v) => {
              setKind(v as KindFilter)
              setPage(1)
            }}
          >
            <SelectTrigger className="h-9 w-[104px] text-xs shrink-0">
              <SelectValue placeholder="全部类型" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部类型</SelectItem>
              <SelectItem value="image">图片</SelectItem>
              <SelectItem value="video">视频</SelectItem>
              <SelectItem value="audio">音频</SelectItem>
              <SelectItem value="document">文档</SelectItem>
              <SelectItem value="archive">压缩包</SelectItem>
              <SelectItem value="code">代码</SelectItem>
              <SelectItem value="other">其他</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={cloudFilter}
            onValueChange={(v) => {
              setCloudFilter(v as 'all' | 'cloud' | 'local')
              setPage(1)
            }}
          >
            <SelectTrigger className="h-9 w-[104px] text-xs shrink-0">
              <SelectValue placeholder="全部位置" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部位置</SelectItem>
              <SelectItem value="cloud">已上云</SelectItem>
              <SelectItem value="local">仅本地</SelectItem>
            </SelectContent>
          </Select>
          <Button
            size="sm"
            variant={favoriteOnly ? 'secondary' : 'outline'}
            className="h-9 w-9 px-0 shrink-0"
            onClick={() => {
              setFavoriteOnly((v) => !v)
              setPage(1)
            }}
            title="仅看收藏"
          >
            <Star className={clsx('h-4 w-4', favoriteOnly && 'fill-amber-400 text-amber-400')} />
          </Button>
          {filtersActive && (
            <Button
              size="sm"
              variant="ghost"
              className="h-9 px-2 text-xs text-muted-foreground"
              onClick={() => {
                setKind('all')
                setCloudFilter('all')
                setFavoriteOnly(false)
                setActiveFolder(null)
                setPage(1)
              }}
            >
              <X className="h-3.5 w-3.5 mr-1" />
              重置
            </Button>
          )}
        </div>

        {error && (
          <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive whitespace-pre-wrap">
            {error}
          </div>
        )}
        {toastMsg && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300">
            {toastMsg}
          </div>
        )}
        {uploading && (
          <div className="rounded-md border bg-muted/40 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="truncate">{uploadLabel || '上传中…'}</span>
              <span className="font-mono shrink-0">{uploadProgress}%</span>
            </div>
            <Progress value={uploadProgress} className="h-1.5" />
          </div>
        )}
        {(indexing || embedStats?.indexing) && embedStats && (
          <div className="rounded-md border border-violet-500/30 bg-violet-500/5 px-3 py-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 text-foreground font-medium truncate">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-500 shrink-0" />
                正在建立语义索引{indexingScope ? `（${indexingScope}）` : '（全库）'}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-[11px] text-muted-foreground">
                  已索引 {embedStats.indexed}/{embedStats.totalAssets}
                  {embedStats.queued > 0 ? ` · 剩余 ${embedStats.queued}` : ''}
                </span>
                <Button size="sm" variant="outline" className="h-6 px-2 text-[11px]" onClick={() => void stopIndexing()}>
                  停止
                </Button>
              </div>
            </div>
            {embedStats.totalAssets > 0 && (
              <Progress
                value={Math.min(100, Math.round((embedStats.indexed / embedStats.totalAssets) * 100))}
                className="h-1.5"
              />
            )}
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 gap-3 overflow-hidden">
          {showFolderTree && (
            <aside className="hidden md:flex w-52 shrink-0 flex-col rounded-lg border bg-muted/20 p-2 overflow-hidden">
              <div className="flex items-center justify-between px-1.5 pb-1.5 text-[11px] font-medium text-muted-foreground">
                <span>AI 资源目录</span>
                <button
                  type="button"
                  className="hover:text-foreground transition"
                  onClick={() => setLibraryCfgOpen(true)}
                  title="配置根目录"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-auto space-y-0.5 text-xs">
                <div className="group flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveFolder(null)
                      setPage(1)
                    }}
                    className={clsx(
                      'flex flex-1 min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left transition',
                      activeFolder === null
                        ? 'bg-secondary font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                    )}
                  >
                    <Folder className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate flex-1">全部资源</span>
                  </button>
                  <button
                    type="button"
                    disabled={indexing}
                    onClick={() => void runIndexBatch(null)}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-muted text-muted-foreground hover:text-violet-500 transition shrink-0"
                    title="为整个资源库建立语义索引"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void startOrganizeInbox()}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-muted-foreground hover:bg-muted/60 hover:text-foreground transition"
                >
                  <Inbox className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="truncate flex-1">_inbox 投递箱</span>
                  {foldersInfo && foldersInfo.inboxPendingCount > 0 ? (
                    <Badge variant="default" className="text-[10px] px-1.5 py-0 font-mono">
                      {foldersInfo.inboxPendingCount}
                    </Badge>
                  ) : null}
                </button>
                {foldersInfo && foldersInfo.folders.length > 0 && (
                  <div className="pt-1.5 mt-1.5 border-t space-y-0.5">
                    {foldersInfo.folders.map((f) => (
                      <div key={f.relPath} className="group flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => {
                            setActiveFolder(f.relPath)
                            setPage(1)
                          }}
                          style={{ paddingLeft: `${8 + (f.depth - 1) * 12}px` }}
                          className={clsx(
                            'flex flex-1 min-w-0 items-center gap-1.5 rounded-md pr-1.5 py-1 text-left transition',
                            activeFolder === f.relPath
                              ? 'bg-secondary font-medium text-foreground'
                              : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                          )}
                          title={f.relPath}
                        >
                          <Folder className="h-3.5 w-3.5 shrink-0 opacity-70" />
                          <span className="truncate flex-1">{f.name}</span>
                          {f.assetCount > 0 && (
                            <span className="text-[10px] font-mono opacity-60">{f.assetCount}</span>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={indexing}
                          onClick={(e) => {
                            e.stopPropagation()
                            void runIndexBatch(f.relPath)
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-muted text-muted-foreground hover:text-violet-500 transition shrink-0"
                          title={`仅对「${f.relPath}」建立语义索引`}
                        >
                          <Sparkles className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          )}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="relative min-h-0 flex-1 overflow-auto">
          {dragOver && (
            <div className="pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-primary/60 bg-background/85 backdrop-blur-sm">
              <FolderInput className="h-9 w-9 text-primary mb-2" />
              <p className="text-sm font-medium">松开即可由 AI 识别并收纳整理</p>
              <p className="text-xs text-muted-foreground mt-1">
                支持从 Finder 直接拖入整个文件夹或任意类型文件（纯本地，不传图床）
              </p>
            </div>
          )}
          {items.length === 0 && !loading ? (
            <div className="flex h-full min-h-[240px] flex-col items-center justify-center text-muted-foreground gap-2">
              <ImageIcon className="h-10 w-10 opacity-30" />
              <p className="text-sm">{activeFolder ? `目录「${activeFolder}」下暂无素材` : '还没有素材'}</p>
              <p className="text-xs opacity-70 text-center max-w-md">
                直接从 Finder 拖入文件或整个文件夹、⌘V 粘贴图片，或点击「收纳文件夹」让 AI 自动归类
              </p>
              <div className="flex items-center gap-2 mt-2">
                <Button size="sm" onClick={() => void pickAndScanFolder()} disabled={scanningDrop}>
                  <FolderInput className="h-4 w-4 mr-1.5" />
                  收纳文件夹
                </Button>
                <Button size="sm" variant="secondary" onClick={openFilePicker} disabled={uploading}>
                  <Upload className="h-4 w-4 mr-1.5" />
                  本地导入
                </Button>
              </div>
            </div>
          ) : (
            <>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
              {items.map((asset) => {
                const url = cardPreviewUrl(asset)
                const cardCopied = copiedCardId === asset.id
                const cardUploadingCdn = cdnUploadingId === asset.id
                const toolbarPinned = cardCopied || cardUploadingCdn
                return (
                  <div
                    key={asset.id}
                    className="group relative overflow-hidden rounded-lg border border-border/70 bg-background text-left transition hover:border-foreground/25 hover:shadow-sm"
                  >
                    <button
                      type="button"
                      onClick={() => setSelected(asset)}
                      className="w-full text-left"
                    >
                      <div className="aspect-square bg-muted/35 flex items-center justify-center overflow-hidden relative">
                        {url && asset.mediaKind === 'image' ? (
                          <img src={url} alt={asset.filename} className="h-full w-full object-cover" loading="lazy" />
                        ) : asset.mediaKind === 'video' ? (
                          <VideoThumb
                            assetId={asset.id}
                            initialThumbPath={asset.thumbPath}
                            hasLocalPath={Boolean(asset.localPath)}
                            filename={asset.filename}
                          />
                        ) : (
                          <FileTypeThumb kind={asset.mediaKind} filename={asset.filename} />
                        )}
                      </div>
                      <div className="px-2.5 py-2 space-y-1">
                        <div className="flex items-center gap-1.5">
                          <p className="flex-1 truncate text-xs font-medium text-foreground/90">
                            {asset.filename}
                          </p>
                          <span
                            role="button"
                            tabIndex={0}
                            onClick={(e) => {
                              e.stopPropagation()
                              void toggleFavorite(asset)
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.stopPropagation()
                                void toggleFavorite(asset)
                              }
                            }}
                            className="shrink-0"
                          >
                            <Star
                              className={clsx(
                                'h-3.5 w-3.5 transition-opacity',
                                asset.favorite
                                  ? 'fill-amber-400 text-amber-400 opacity-100'
                                  : 'text-muted-foreground opacity-0 group-hover:opacity-60 hover:!opacity-100',
                              )}
                            />
                          </span>
                        </div>
                        {asset.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {asset.tags.slice(0, 2).map((t) => (
                              <span
                                key={t.id}
                                className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground truncate max-w-[90px]"
                              >
                                {t.name}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                          <span
                            className="tabular-nums truncate"
                            title={asset.relPath || formatTime(asset.createdAt)}
                          >
                            {asset.createdAt > 0 ? formatCardTime(asset.createdAt) : ''}
                          </span>
                          {asset.cdnUrl ? (
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(e) => {
                                e.stopPropagation()
                                void copyAsset(asset)
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.stopPropagation()
                                  void copyAsset(asset)
                                }
                              }}
                              className={clsx(
                                'inline-flex items-center gap-0.5 shrink-0 rounded px-1 py-0.5 transition hover:bg-emerald-500/10',
                                cardCopied ? 'text-emerald-600 dark:text-emerald-400 font-medium' : 'text-emerald-600/80 dark:text-emerald-400/80',
                              )}
                              title="已上传图床 · 点击复制链接"
                            >
                              {cardCopied ? (
                                <>
                                  <Check className="h-3 w-3" />
                                  <span>已复制</span>
                                </>
                              ) : (
                                <Cloud className="h-3 w-3" />
                              )}
                            </span>
                          ) : (
                            <span
                              className="inline-flex items-center gap-0.5 shrink-0 text-muted-foreground/60"
                              title="仅本地存储"
                            >
                              <HardDrive className="h-3 w-3" />
                            </span>
                          )}
                        </div>
                      </div>
                    </button>

                    {/* 悬停工具条：轻巧毛玻璃胶囊 */}
                    <div
                      className={clsx(
                        'absolute right-1.5 top-1.5 z-10 transition-opacity duration-150',
                        toolbarPinned
                          ? 'opacity-100'
                          : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto',
                      )}
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-background/90 p-0.5 shadow-sm backdrop-blur-md">
                        {asset.cdnUrl ? (
                          <>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 rounded"
                                  onClick={() => void copyAsset(asset)}
                                  aria-label={cardCopied ? '已复制' : '复制外链'}
                                >
                                  {cardCopied ? (
                                    <Check className="!size-3 text-emerald-500" />
                                  ) : (
                                    <Copy className="!size-3" />
                                  )}
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side="bottom" className="text-xs px-2 py-1">
                                {cardCopied ? '已复制' : '复制图床外链'}
                              </TooltipContent>
                            </Tooltip>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="h-6 w-6 rounded"
                                  onClick={() => void copyAssetMarkdown(asset)}
                                  aria-label="复制 Markdown"
                                >
                                  <Code2 className="!size-3" />
                                </Button>
                              </TooltipTrigger>
                              <TooltipContent side="bottom" className="text-xs px-2 py-1">
                                复制 Markdown
                              </TooltipContent>
                            </Tooltip>
                          </>
                        ) : (
                          <Tooltip>
                            <TooltipTrigger asChild>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-6 w-6 rounded"
                                disabled={!asset.localPath || Boolean(cdnUploadingId)}
                                onClick={() => void uploadAssetToCdn(asset)}
                                aria-label="上传到图床获取链接"
                              >
                                {cardUploadingCdn ? (
                                  <Loader2 className="!size-3 animate-spin" />
                                ) : (
                                  <CloudUpload className="!size-3" />
                                )}
                              </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom" className="text-xs px-2 py-1">
                              上传到图床获取外链
                            </TooltipContent>
                          </Tooltip>
                        )}
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              className="h-6 w-6 rounded text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                              disabled={deleting}
                              onClick={() => requestDelete(asset)}
                              aria-label="删除"
                            >
                              <Trash2 className="!size-3" />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent side="bottom" className="text-xs px-2 py-1">
                            删除
                          </TooltipContent>
                        </Tooltip>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
            {aiMergedCount > 0 && (
              <p className="mt-3 py-1 text-center text-[11px] text-muted-foreground">
                已融合 AI 补充匹配的 {aiMergedCount} 条相关素材
              </p>
            )}
            </>
          )}
          </div>
          {showPager && (
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-background/95 px-0 py-2.5 text-xs text-muted-foreground backdrop-blur supports-[backdrop-filter]:bg-background/80">
              <div className="flex items-center gap-2">
                <span>每页</span>
                <div className="inline-flex items-center rounded-md border p-0.5">
                  {PAGE_SIZE_OPTIONS.map((n) => (
                    <Button
                      key={n}
                      type="button"
                      size="sm"
                      variant={pageSize === n ? 'secondary' : 'ghost'}
                      className="h-7 px-2.5 text-xs"
                      disabled={loading}
                      onClick={() => {
                        setPageSize(n)
                        setPage(1)
                      }}
                    >
                      {n}
                    </Button>
                  ))}
                </div>
                <span className="tabular-nums">共 {total} 项</span>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2"
                  disabled={loading || currentPage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="上一页"
                >
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                {pageItems.map((item, idx) =>
                  item === 'ellipsis' ? (
                    <span
                      key={`e-${idx}`}
                      className="inline-flex h-8 min-w-8 items-center justify-center px-1 text-muted-foreground"
                      aria-hidden
                    >
                      …
                    </span>
                  ) : (
                    <Button
                      key={item}
                      type="button"
                      size="sm"
                      variant={item === currentPage ? 'secondary' : 'outline'}
                      className={clsx(
                        'h-8 min-w-8 px-2 tabular-nums',
                        item === currentPage && 'pointer-events-none font-semibold',
                      )}
                      disabled={loading}
                      aria-label={`第 ${item} 页`}
                      aria-current={item === currentPage ? 'page' : undefined}
                      onClick={() => setPage(item)}
                    >
                      {item}
                    </Button>
                  ),
                )}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 px-2"
                  disabled={loading || currentPage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="下一页"
                >
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}
          </div>
        </div>

        <Dialog
          open={!!selected}
          onOpenChange={(open) => {
            if (!open) {
              if (deleting || pendingDelete) return
              setSelected(null)
              setCopied(false)
            }
          }}
        >
          <DialogContent className="max-w-3xl max-h-[85vh] overflow-auto">
            {selected && (
              <div className="space-y-4 pr-6">
                <div>
                  <h2 className="text-lg font-semibold break-all">{selected.filename}</h2>
                  <p className="text-xs text-muted-foreground mt-1 font-mono">
                    {selected.relPath ? `Root/${selected.relPath}` : selected.id}
                  </p>
                </div>

                <div className="rounded-lg border bg-muted/30 overflow-hidden flex items-center justify-center min-h-[200px]">
                  {detailPreviewUrl(selected) && selected.mediaKind === 'image' ? (
                    <img src={detailPreviewUrl(selected)!} alt={selected.filename} className="max-h-[420px] object-contain" />
                  ) : detailPreviewUrl(selected) && selected.mediaKind === 'video' ? (
                    <video src={detailPreviewUrl(selected)!} controls className="max-h-[420px] w-full" />
                  ) : detailPreviewUrl(selected) && selected.mediaKind === 'audio' ? (
                    <div className="w-full p-6 flex flex-col items-center gap-3">
                      <Music className="h-10 w-10 opacity-40" />
                      <audio src={detailPreviewUrl(selected)!} controls className="w-full max-w-md" />
                    </div>
                  ) : (
                    <div className="py-10 flex flex-col items-center gap-2 text-muted-foreground">
                      <KindIcon kind={selected.mediaKind} filename={selected.filename} />
                      <span className="text-xs">{selected.mimeType || selected.mediaKind}</span>
                    </div>
                  )}
                </div>

                {selected.summary && (
                  <div className="rounded-md border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground mr-1.5">AI 摘要</span>
                    {selected.summary}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 text-sm">
                  <div>
                    <span className="text-muted-foreground">来源</span>
                    <p>{selected.source}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">大小</span>
                    <p>{formatBytes(selected.fileSize) || '—'}</p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">尺寸</span>
                    <p>
                      {selected.width && selected.height
                        ? `${selected.width} × ${selected.height}`
                        : '—'}
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">入库时间</span>
                    <p>{formatTime(selected.createdAt)}</p>
                  </div>
                </div>

                {selected.localPath && (
                  <div className="text-sm space-y-1.5">
                    <span className="text-muted-foreground">本地路径</span>
                    <div className="flex items-center gap-2">
                      <input
                        readOnly
                        value={selected.localPath}
                        onFocus={(e) => e.currentTarget.select()}
                        className="flex-1 min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs outline-none"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        onClick={() =>
                          void invoke('media_library_reveal_in_finder', { path: selected.localPath! }).catch((e) =>
                            setError(String(e)),
                          )
                        }
                      >
                        <FolderOpen className="h-3.5 w-3.5 mr-1" />
                        Finder
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        onClick={() =>
                          void invoke('media_library_open_path', { path: selected.localPath! }).catch((e) =>
                            setError(String(e)),
                          )
                        }
                      >
                        <ExternalLink className="h-3.5 w-3.5 mr-1" />
                        打开
                      </Button>
                    </div>
                  </div>
                )}

                <div className="text-sm space-y-1.5">
                  <span className="text-muted-foreground">图床外链</span>
                  {selected.cdnUrl ? (
                    <div className="flex items-start gap-2">
                      <input
                        readOnly
                        value={selected.cdnUrl}
                        onFocus={(e) => e.currentTarget.select()}
                        onClick={(e) => e.currentTarget.select()}
                        className="flex-1 min-w-0 rounded-md border bg-background px-2.5 py-1.5 font-mono text-xs outline-none focus:ring-2 focus:ring-ring"
                      />
                      <Button
                        variant="secondary"
                        size="sm"
                        className="shrink-0"
                        onClick={() => void copyUrl(selected.cdnUrl!)}
                      >
                        {copied ? (
                          <Check className="h-4 w-4 mr-1.5 text-emerald-500" />
                        ) : (
                          <Copy className="h-4 w-4 mr-1.5" />
                        )}
                        {copied ? '已复制' : '复制'}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="shrink-0"
                        onClick={() => void copyAssetMarkdown(selected)}
                        title="复制 Markdown 格式链接"
                      >
                        <Code2 className="h-4 w-4 mr-1" />
                        MD
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
                      <span>当前仅保存在本地，尚未上传到图床</span>
                      <Button
                        size="sm"
                        variant="secondary"
                        className="h-7 text-xs shrink-0"
                        disabled={!selected.localPath || cdnUploadingId === selected.id}
                        onClick={() => void uploadAssetToCdn(selected)}
                      >
                        {cdnUploadingId === selected.id ? (
                          <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                        ) : (
                          <CloudUpload className="h-3.5 w-3.5 mr-1.5" />
                        )}
                        {cdnUploadingId === selected.id ? '上传中…' : '上传到图床获取链接'}
                      </Button>
                    </div>
                  )}
                </div>

                {selected.prompt && (
                  <div className="text-sm">
                    <span className="text-muted-foreground">提示词</span>
                    <p className="mt-0.5 whitespace-pre-wrap rounded-md border bg-background p-2 text-xs">
                      {selected.prompt}
                    </p>
                  </div>
                )}

                {selected.tags.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {selected.tags.map((t) => (
                      <Badge key={t.id} variant="secondary">
                        {t.kind !== 'general' ? `${t.kind}:` : ''}
                        {t.name}
                      </Badge>
                    ))}
                  </div>
                )}

                <div className="rounded-lg border bg-muted/20 p-3 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium">AI 理解与检索</span>
                      <Badge
                        variant="outline"
                        className={clsx(
                          'text-[10px]',
                          detailEmbed?.status === 'ok' && 'border-emerald-500/40 text-emerald-700 dark:text-emerald-400',
                          detailEmbed?.status === 'error' && 'border-destructive/40 text-destructive',
                        )}
                      >
                        {embedStatusLabel(detailEmbed?.status, detailEmbed?.queued)}
                      </Badge>
                      {detailEmbed?.model && (
                        <span className="text-[11px] text-muted-foreground font-mono">
                          {detailEmbed.model}
                        </span>
                      )}
                    </div>
                    {selected.mediaKind === 'image' && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={captionGenerating}
                        onClick={() => void generateCaption()}
                      >
                        {captionGenerating ? (
                          <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                        ) : (
                          <Sparkles className="h-3.5 w-3.5 mr-1" />
                        )}
                        {captionGenerating || detailEmbed?.captionStatus === 'running'
                          ? '解析中…'
                          : detailEmbed?.caption || selected.caption
                            ? '重新解析'
                            : 'AI 解析'}
                      </Button>
                    )}
                  </div>
                  {detailEmbed?.status === 'error' && detailEmbed.errorMsg && (
                    <p className="text-xs text-destructive whitespace-pre-wrap">{detailEmbed.errorMsg}</p>
                  )}
                  {detailEmbed?.captionStatus === 'error' && detailEmbed.captionError && (
                    <p className="text-xs text-destructive whitespace-pre-wrap">{detailEmbed.captionError}</p>
                  )}
                  {(detailEmbed?.caption || selected.caption) ? (
                    <p className="text-xs whitespace-pre-wrap rounded-md border bg-background p-2">
                      {detailEmbed?.caption || selected.caption}
                    </p>
                  ) : !(captionGenerating || detailEmbed?.captionStatus === 'running') ? (
                    <p className="text-xs text-muted-foreground">
                      尚未解析。可在左侧目录树对指定文件夹建立语义索引时一并生成，或点右侧「AI 解析」单独分析此图。
                    </p>
                  ) : null}
                </div>

                {error && (
                  <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive whitespace-pre-wrap">
                    {error}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => void toggleFavorite(selected)}>
                    <Star className={clsx('h-4 w-4 mr-1.5', selected.favorite && 'fill-amber-400 text-amber-400')} />
                    {selected.favorite ? '取消收藏' : '收藏'}
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={deleting}
                    onClick={() => requestDelete(selected)}
                  >
                    <Trash2 className="h-4 w-4 mr-1.5" />
                    删除
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>

        <AlertDialog
          open={!!pendingDelete}
          onOpenChange={(open) => {
            if (!open && !deleting) setPendingDelete(null)
          }}
        >
          <AlertDialogContent className="max-w-md">
            <AlertDialogHeader>
              <AlertDialogTitle>删除素材</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2 text-sm text-muted-foreground">
                  <p>
                    确定删除「
                    <span className="font-medium text-foreground break-all">
                      {pendingDelete?.filename}
                    </span>
                    」？
                  </p>
                  <p>
                    本地文件将移入 macOS 废纸篓并移除索引记录。
                  </p>
                  {pendingHasCloud && (
                    <label className="flex items-center gap-2 pt-1 text-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={deleteAlsoCloud}
                        onChange={(e) => setDeleteAlsoCloud(e.target.checked)}
                      />
                      <span>同时删除云端图床（OSS）中的对象</span>
                    </label>
                  )}
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
              <button
                type="button"
                disabled={deleting}
                className={clsx(
                  buttonVariants({ variant: 'destructive' }),
                  'mt-2 sm:mt-0',
                )}
                onClick={() => void confirmDelete()}
              >
                <Trash2 className="h-4 w-4" />
                {deleting ? '删除中…' : '删除'}
              </button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <Dialog open={embedCfgOpen} onOpenChange={setEmbedCfgOpen}>
          <DialogContent className="max-w-md">
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-semibold">AI 索引</h2>
                <p className="text-xs text-muted-foreground mt-1">
                  为图片生成 1~2 句中文总结，支持关键词秒搜与「AI 搜」。也可在左侧目录树单独对某个文件夹点 ✨ 建立索引。
                </p>
              </div>

              <div className="rounded-lg border bg-muted/30 p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium">索引进度</span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {embedStats
                      ? `${embedStats.indexed}/${embedStats.totalAssets}`
                      : '—'}
                  </span>
                </div>
                {embedStats && embedStats.totalAssets > 0 ? (
                  <Progress
                    value={Math.min(100, Math.round((embedStats.indexed / embedStats.totalAssets) * 100))}
                    className="h-1.5"
                  />
                ) : null}
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  {embedStats?.queued ? <span>排队 {embedStats.queued}</span> : null}
                  {embedStats?.errors ? <span className="text-destructive">失败 {embedStats.errors}</span> : null}
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    className="flex-1"
                    onClick={() => void runIndexBatch()}
                    disabled={indexing}
                  >
                    {indexing ? (
                      <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    ) : (
                      <Brain className="h-4 w-4 mr-1.5" />
                    )}
                    {indexing ? '索引中…' : '开始全库索引'}
                  </Button>
                  {indexing ? (
                    <Button size="sm" variant="outline" onClick={() => void stopIndexing()}>
                      停止
                    </Button>
                  ) : null}
                </div>
                {indexing ? (
                  <p className="text-[10px] text-muted-foreground">后台运行中，界面可正常操作；进度会自动刷新。</p>
                ) : null}
              </div>

              {embedCfg && (
                <div className="space-y-3 text-sm">
                  <div className="space-y-1">
                    <div className="text-xs text-muted-foreground">模型来源</div>
                    <select
                      className="w-full h-9 rounded-md border bg-background px-2.5 text-sm outline-none focus:ring-2 focus:ring-ring"
                      value={embedCfg.captionProvider || 'openai_compatible'}
                      onChange={(e) => {
                        const next = e.target.value
                        setEmbedCfg({
                          ...embedCfg,
                          captionProvider: next,
                          captionModel: next === 'ollama' ? 'qwen3-vl:8b' : 'qwen3.8-flash',
                        })
                      }}
                    >
                      <option value="openai_compatible">EVA 通用 AI（自动复用设置页，推荐）</option>
                      <option value="ollama">本地 Ollama（离线）</option>
                    </select>
                  </div>
                  {embedCfg.captionProvider === 'ollama' && (
                    <div className="space-y-1">
                      <div className="text-xs text-muted-foreground">Ollama 地址</div>
                      <input
                        className="w-full h-9 rounded-md border bg-background px-3 text-sm font-mono"
                        value={embedCfg.ollamaBaseUrl}
                        onChange={(e) => setEmbedCfg({ ...embedCfg, ollamaBaseUrl: e.target.value })}
                      />
                    </div>
                  )}
                  <div className="space-y-1">
                    <div className="text-xs text-muted-foreground">视觉模型</div>
                    <input
                      className="w-full h-9 rounded-md border bg-background px-3 text-sm font-mono"
                      value={embedCfg.captionModel}
                      placeholder={embedCfg.captionProvider === 'ollama' ? 'qwen3-vl:8b' : 'qwen3.8-flash'}
                      onChange={(e) => setEmbedCfg({ ...embedCfg, captionModel: e.target.value })}
                    />
                    <p className="text-[10px] text-muted-foreground">
                      {embedCfg.captionProvider === 'ollama'
                        ? '完全离线运行，需本机 Ollama 已 pull 对应视觉模型。'
                        : '直接复用「设置 → AI 供应商」当前激活配置（如百炼 Token Plan 的 qwen3.8-flash）。'}
                    </p>
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button size="sm" variant="ghost" onClick={() => setEmbedCfgOpen(false)}>
                      取消
                    </Button>
                    <Button size="sm" onClick={() => void saveEmbedCfg()} disabled={embedCfgSaving}>
                      {embedCfgSaving ? '保存中…' : '保存'}
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>

        <OrganizeModal
          open={organizeOpen}
          onOpenChange={setOrganizeOpen}
          scanResult={scanResult}
          mode={organizeMode}
          onCompleted={() => {
            void load()
            void refreshFolders()
          }}
        />

        <LibraryConfigModal
          open={libraryCfgOpen}
          onOpenChange={setLibraryCfgOpen}
          onChanged={() => {
            void load()
            void refreshFolders()
          }}
          showToast={showToast}
        />

      </div>
    </TooltipProvider>
  )
}
