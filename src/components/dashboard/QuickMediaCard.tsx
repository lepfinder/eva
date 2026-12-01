import React, { useEffect, useState } from 'react'
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import {
  ChevronRight,
  Film,
  FileText,
  FileArchive,
  FileCode,
  File as FileIcon,
  Image as ImageIcon,
  Inbox,
  Music,
  Play,
} from 'lucide-react'
import type { AssetListResult, LibraryFoldersResult, MediaAsset } from '@/components/media/types'

function safeSrc(p?: string | null): string | null {
  if (!p || !p.trim()) return null
  try {
    return convertFileSrc(p)
  } catch {
    return null
  }
}

function previewOf(asset: MediaAsset): string | null {
  if (asset.thumbPath) {
    const s = safeSrc(asset.thumbPath)
    if (s) return s
  }
  if (asset.mediaKind === 'image' && asset.localPath) {
    const s = safeSrc(asset.localPath)
    if (s) return s
  }
  if (asset.cdnUrl && asset.mediaKind === 'image') return asset.cdnUrl
  return null
}

function MiniKindIcon({ kind }: { kind: string }) {
  if (kind === 'video') return <Film className="h-5 w-5 text-muted-foreground/60" />
  if (kind === 'audio') return <Music className="h-5 w-5 text-violet-500/70" />
  if (kind === 'document') return <FileText className="h-5 w-5 text-blue-500/70" />
  if (kind === 'archive') return <FileArchive className="h-5 w-5 text-amber-500/70" />
  if (kind === 'code') return <FileCode className="h-5 w-5 text-cyan-500/70" />
  return <FileIcon className="h-5 w-5 text-muted-foreground/60" />
}

export function QuickMediaCard(): React.ReactElement {
  const [items, setItems] = useState<MediaAsset[]>([])
  const [total, setTotal] = useState(0)
  const [inboxCount, setInboxCount] = useState(0)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const [listRes, folderRes] = await Promise.all([
          invoke<AssetListResult>('media_assets_list', {
            limit: 4,
            offset: 0,
            q: null,
            mediaKind: null,
            favoriteOnly: false,
            tag: null,
            folderPrefix: null,
            cloudFilter: null,
          }),
          invoke<LibraryFoldersResult>('media_library_list_folders').catch(() => null),
        ])
        if (cancelled) return
        setItems(listRes.items)
        setTotal(listRes.total)
        if (folderRes) setInboxCount(folderRes.inboxPendingCount)
      } catch {
        /* ignore */
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [])

  const goMedia = () => {
    window.dispatchEvent(
      new CustomEvent('navigate-to-page', {
        detail: { page: 'mediaassets' },
      }),
    )
  }

  return (
    <div onClick={goMedia} className="group cursor-pointer select-none space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-semibold text-foreground/90">
          <ImageIcon className="h-3.5 w-3.5 text-violet-500" />
          <span>素材库</span>
          <span className="font-mono text-[11px] font-normal text-muted-foreground">
            {total} 项
          </span>
        </div>
        <div className="flex items-center gap-2">
          {inboxCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
              <Inbox className="h-3 w-3" />
              待整理 {inboxCount}
            </span>
          )}
          <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground group-hover:text-foreground transition-colors">
            进入
            <ChevronRight className="h-3.5 w-3.5" />
          </span>
        </div>
      </div>

      {loading ? (
        <div className="grid grid-cols-4 gap-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="aspect-square rounded-lg bg-muted/50 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-lg border border-dashed py-6 text-center text-xs text-muted-foreground">
          还没有素材，点击进入拖入文件夹由 AI 自动收纳
        </div>
      ) : (
        <div className="grid grid-cols-4 gap-2">
          {items.map((asset) => {
            const url = previewOf(asset)
            return (
              <div
                key={asset.id}
                className="relative aspect-square overflow-hidden rounded-lg border border-border/60 bg-muted/40 flex items-center justify-center"
                title={asset.filename}
              >
                {url ? (
                  <>
                    <img
                      src={url}
                      alt={asset.filename}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      loading="lazy"
                    />
                    {asset.mediaKind === 'video' && (
                      <span className="absolute bottom-1 left-1 inline-flex h-4 w-4 items-center justify-center rounded-full bg-black/60 text-white">
                        <Play className="h-2 w-2 fill-white ml-0.5" />
                      </span>
                    )}
                  </>
                ) : (
                  <div className="flex flex-col items-center gap-1 px-1">
                    <MiniKindIcon kind={asset.mediaKind} />
                    <span className="text-[9px] text-muted-foreground truncate max-w-full">
                      {asset.filename.split('.').pop()?.toUpperCase() || asset.mediaKind}
                    </span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
