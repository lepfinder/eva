import { useEffect, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { FolderOpen, History, Loader2, RotateCcw } from 'lucide-react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import type { IngestBatchSummary, MediaLibraryConfig } from './types'

interface LibraryConfigModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged: () => void
  showToast: (msg: string) => void
}

function formatTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString('zh-CN', { hour12: false })
  } catch {
    return String(ms)
  }
}

export function LibraryConfigModal({
  open,
  onOpenChange,
  onChanged,
  showToast,
}: LibraryConfigModalProps) {
  const [cfg, setCfg] = useState<MediaLibraryConfig | null>(null)
  const [batches, setBatches] = useState<IngestBatchSummary[]>([])
  const [saving, setSaving] = useState(false)
  const [undoingId, setUndoingId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const loadAll = async () => {
    setError(null)
    try {
      const [c, b] = await Promise.all([
        invoke<MediaLibraryConfig>('media_library_get_config'),
        invoke<IngestBatchSummary[]>('media_library_list_batches'),
      ])
      setCfg(c)
      setBatches(b)
    } catch (e) {
      setError(String(e))
    }
  }

  useEffect(() => {
    if (open) void loadAll()
  }, [open])

  const pickRoot = async () => {
    try {
      const picked = await invoke<string | null>('media_library_pick_folder', {
        prompt: '选择资源库根目录',
      })
      if (picked && cfg) {
        setCfg({ ...cfg, rootDir: picked })
      }
    } catch (e) {
      setError(String(e))
    }
  }

  const save = async () => {
    if (!cfg) return
    setSaving(true)
    setError(null)
    try {
      const saved = await invoke<MediaLibraryConfig>('media_library_save_config', {
        config: {
          rootDir: cfg.rootDir,
          inboxDirName: cfg.inboxDirName,
          renameOnOrganize: cfg.renameOnOrganize,
          deleteOriginToTrash: cfg.deleteOriginToTrash,
          classifierMode: cfg.classifierMode,
        },
      })
      setCfg(saved)
      showToast('资源库设置已保存')
      onChanged()
    } catch (e) {
      setError(String(e))
    } finally {
      setSaving(false)
    }
  }

  const undoBatch = async (id: string) => {
    setUndoingId(id)
    setError(null)
    try {
      const restored = await invoke<number>('media_library_undo_batch', { batchId: id })
      showToast(`已撤销该批次，还原 ${restored} 项`)
      await loadAll()
      onChanged()
    } catch (e) {
      setError(String(e))
    } finally {
      setUndoingId(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[85vh] overflow-auto">
        <div className="space-y-4 pr-4">
          <div>
            <h2 className="text-base font-semibold">本地资源库设置与整理历史</h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              所有资源默认本地存储在根目录中，按需上传图床；AI 自动在根目录下创建并维护子文件夹。
            </p>
          </div>

          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}

          {cfg && (
            <div className="space-y-3 rounded-lg border bg-muted/20 p-3 text-xs">
              <div className="space-y-1">
                <div className="text-muted-foreground">资源库根目录（Library Root）</div>
                <div className="flex gap-2">
                  <input
                    className="flex-1 h-8 rounded-md border bg-background px-2 font-mono text-xs outline-none focus:ring-1 focus:ring-ring"
                    value={cfg.rootDir}
                    onChange={(e) => setCfg({ ...cfg, rootDir: e.target.value })}
                  />
                  <Button variant="outline" size="sm" className="h-8" onClick={() => void pickRoot()}>
                    选择
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8"
                    onClick={() => void invoke('media_library_open_path', { path: cfg.rootDir })}
                    title="在 Finder 中打开根目录"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="text-muted-foreground">投递箱目录名</div>
                  <input
                    className="w-full h-8 rounded-md border bg-background px-2 font-mono text-xs outline-none focus:ring-1 focus:ring-ring"
                    value={cfg.inboxDirName}
                    onChange={(e) => setCfg({ ...cfg, inboxDirName: e.target.value })}
                  />
                </div>
                <div className="space-y-1">
                  <div className="text-muted-foreground">AI 分类引擎</div>
                  <select
                    className="w-full h-8 rounded-md border bg-background px-2 text-xs outline-none focus:ring-1 focus:ring-ring"
                    value={cfg.classifierMode}
                    onChange={(e) => setCfg({ ...cfg, classifierMode: e.target.value })}
                  >
                    <option value="auto">自动（优先 EVA AI → Ollama → 规则）</option>
                    <option value="provider">仅用 EVA 云端 AI</option>
                    <option value="ollama">仅用本地 Ollama</option>
                    <option value="rule">仅用本地规则（离线极速）</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center justify-between gap-2 pt-1">
                <span>原文件夹清空后移入 macOS 废纸篓（安全可恢复）</span>
                <input
                  type="checkbox"
                  checked={cfg.deleteOriginToTrash}
                  onChange={(e) => setCfg({ ...cfg, deleteOriginToTrash: e.target.checked })}
                />
              </label>

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={() => void invoke('media_library_open_inbox')}
                >
                  打开 _inbox
                </Button>
                <Button size="sm" className="h-8" disabled={saving} onClick={() => void save()}>
                  {saving ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : null}
                  保存设置
                </Button>
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <History className="h-3.5 w-3.5" />
              最近整理记录（支持一键撤销回滚）
            </div>
            {batches.length === 0 ? (
              <p className="text-xs text-muted-foreground py-3 text-center border rounded-md">
                暂无整理记录
              </p>
            ) : (
              <div className="rounded-md border divide-y max-h-52 overflow-auto">
                {batches.map((b) => (
                  <div key={b.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono truncate">{b.sourceDir}</span>
                        <Badge variant="outline" className="text-[10px]">
                          {b.itemCount} 项
                        </Badge>
                        {b.undone && (
                          <Badge variant="secondary" className="text-[10px]">
                            已撤销
                          </Badge>
                        )}
                      </div>
                      <p className="text-[10px] text-muted-foreground mt-0.5">
                        {formatTime(b.createdAt)} · {b.mode}
                      </p>
                    </div>
                    {!b.undone && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 text-xs shrink-0"
                        disabled={undoingId === b.id}
                        onClick={() => void undoBatch(b.id)}
                      >
                        {undoingId === b.id ? (
                          <Loader2 className="h-3 w-3 mr-1 animate-spin" />
                        ) : (
                          <RotateCcw className="h-3 w-3 mr-1" />
                        )}
                        撤销
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
