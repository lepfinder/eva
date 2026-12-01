import React, { useState, useEffect, useCallback, useMemo } from 'react'
import { Folder, FolderPlus, ArrowUp, Home, Loader2, Eye, EyeOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog'
import { mutagenService } from '@/services/mutagen'

interface Props {
  open: boolean
  host: string
  initialPath?: string
  onClose: () => void
  onSelect: (path: string) => void
}

/** 通过免密 SSH 浏览远端目录并选择 */
export function RemoteDirPicker({ open, host, initialPath, onClose, onSelect }: Props): React.ReactElement {
  const [path, setPath] = useState('')
  const [dirs, setDirs] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showHidden, setShowHidden] = useState(false)
  const [pathInput, setPathInput] = useState('')
  const [newName, setNewName] = useState('')
  const [creating, setCreating] = useState(false)

  const load = useCallback(
    async (target?: string) => {
      setLoading(true)
      setError(null)
      try {
        const res = await mutagenService.listRemoteDir(host, target)
        setPath(res.path)
        setPathInput(res.path)
        setDirs(res.dirs)
      } catch (e) {
        setError(String(e))
      } finally {
        setLoading(false)
      }
    },
    [host]
  )

  useEffect(() => {
    if (open && host) {
      setNewName('')
      load(initialPath && initialPath.startsWith('/') ? initialPath : undefined)
    }
  }, [open, host, initialPath, load])

  const visible = useMemo(
    () => dirs.filter((d) => showHidden || !d.startsWith('.')).sort((a, b) => a.localeCompare(b)),
    [dirs, showHidden]
  )

  const join = (base: string, name: string) => (base === '/' ? `/${name}` : `${base}/${name}`)
  const parent = path.replace(/\/[^/]+$/, '') || '/'

  const handleCreate = async () => {
    const name = newName.trim()
    if (!name) return
    setCreating(true)
    setError(null)
    try {
      const full = name.startsWith('/') ? name : join(path, name)
      await mutagenService.makeRemoteDir(host, full)
      setNewName('')
      await load(full)
    } catch (e) {
      setError(String(e))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle className="text-base">选择远端目录</DialogTitle>
          <DialogDescription className="text-xs font-mono">{host}</DialogDescription>
        </DialogHeader>

        <div className="space-y-2 text-xs">
          <div className="flex items-center gap-1.5">
            <Button type="button" size="sm" variant="outline" className="h-7 w-7 p-0" title="家目录" onClick={() => load()}>
              <Home className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 w-7 p-0"
              title="上级目录"
              disabled={path === '/' || !path}
              onClick={() => load(parent)}
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </Button>
            <Input
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  load(pathInput)
                }
              }}
              className="h-7 text-xs font-mono"
              placeholder="输入路径后回车跳转"
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 w-7 p-0"
              title={showHidden ? '隐藏点目录' : '显示隐藏目录'}
              onClick={() => setShowHidden((v) => !v)}
            >
              {showHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            </Button>
          </div>

          {error && (
            <div className="p-2 rounded bg-rose-500/10 border border-rose-500/20 text-rose-500 break-all">{error}</div>
          )}

          <div className="h-64 overflow-y-auto rounded-lg border border-border/60">
            {loading ? (
              <div className="h-full flex items-center justify-center text-muted-foreground gap-2">
                <Loader2 className="w-4 h-4 animate-spin" /> 读取中...
              </div>
            ) : visible.length === 0 ? (
              <div className="h-full flex items-center justify-center text-muted-foreground">没有子目录</div>
            ) : (
              visible.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => load(join(path, d))}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left hover:bg-muted/60 transition-colors"
                >
                  <Folder className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                  <span className="truncate">{d}</span>
                </button>
              ))
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleCreate()
                }
              }}
              className="h-7 text-xs"
              placeholder="在当前目录下新建文件夹（可选）"
            />
            <Button type="button" size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={!newName.trim() || creating} onClick={handleCreate}>
              {creating ? <Loader2 className="w-3 h-3 animate-spin" /> : <FolderPlus className="w-3.5 h-3.5" />}
              新建
            </Button>
          </div>
        </div>

        <DialogFooter className="pt-1">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!path || loading}
            className="bg-violet-600 hover:bg-violet-500 text-white"
            onClick={() => {
              onSelect(path)
              onClose()
            }}
          >
            选择此目录
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
