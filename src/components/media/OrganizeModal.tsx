import { useEffect, useMemo, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  AlertTriangle,
  CheckCircle2,
  Folder,
  FolderArchive,
  FolderInput,
  File as FileIcon,
  Loader2,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { getActiveAiConfig } from '@/components/AiProviderSettings'
import clsx from 'clsx'
import {
  type ExecuteOrganizeResult,
  type OrganizePlanItem,
  type PlanOrganizeResult,
  type ScanResult,
  type TriageItem,
  formatBytesShort,
} from './types'

interface OrganizeModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  scanResult: ScanResult | null
  mode: 'inbox' | 'drop' | 'folder'
  onCompleted: () => void
}

interface TriageSelection {
  checked: boolean
  mode: 'flatten' | 'bundle'
}

export function OrganizeModal({
  open,
  onOpenChange,
  scanResult,
  mode,
  onCompleted,
}: OrganizeModalProps) {
  const [step, setStep] = useState<'triage' | 'plan' | 'done'>('triage')
  const [selections, setSelections] = useState<Record<string, TriageSelection>>({})
  const [planning, setPlanning] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [planResult, setPlanResult] = useState<PlanOrganizeResult | null>(null)
  const [planItems, setPlanItems] = useState<OrganizePlanItem[]>([])
  const [moveFiles, setMoveFiles] = useState(true)
  const [trashEmptySource, setTrashEmptySource] = useState(true)
  const [sendTextSnippet, setSendTextSnippet] = useState(false)
  const [execResult, setExecResult] = useState<ExecuteOrganizeResult | null>(null)

  useEffect(() => {
    if (!open || !scanResult) return
    setStep('triage')
    setError(null)
    setPlanResult(null)
    setPlanItems([])
    setExecResult(null)
    setMoveFiles(true)
    setTrashEmptySource(mode !== 'inbox')

    const init: Record<string, TriageSelection> = {}
    for (const item of scanResult.items) {
      const autoCheck =
        item.recommendedAction === 'flatten' || item.recommendedAction === 'bundle'
      init[item.id] = {
        checked: autoCheck,
        mode: item.recommendedAction === 'bundle' ? 'bundle' : 'flatten',
      }
    }
    setSelections(init)
  }, [open, scanResult, mode])

  const selectedCount = useMemo(() => {
    if (!scanResult) return 0
    return scanResult.items.filter((i) => selections[i.id]?.checked).length
  }, [scanResult, selections])

  const sensitiveCount = useMemo(() => {
    if (!scanResult) return 0
    return scanResult.items.filter((i) => i.sensitive).length
  }, [scanResult])

  const runPlan = async () => {
    if (!scanResult) return
    const inputs = scanResult.items
      .filter((i) => selections[i.id]?.checked && !i.sensitive)
      .map((i) => ({
        path: i.path,
        mode: i.isDir ? (selections[i.id]?.mode ?? 'bundle') : 'flatten',
      }))

    if (inputs.length === 0) {
      setError('请至少勾选 1 个非敏感项目')
      return
    }

    setPlanning(true)
    setError(null)
    try {
      const active = getActiveAiConfig()
      const aiProvider =
        active && active.config.apiKey.trim()
          ? {
              baseUrl: active.config.baseUrl,
              apiKey: active.config.apiKey,
              model: active.config.model,
            }
          : null
      const res = await invoke<PlanOrganizeResult>('media_library_plan_organize', {
        items: inputs,
        aiProvider,
        sendTextSnippet,
      })
      setPlanResult(res)
      setPlanItems(res.items)
      setStep('plan')
    } catch (e) {
      setError(String(e))
    } finally {
      setPlanning(false)
    }
  }

  const runExecute = async () => {
    if (!scanResult) return
    const checkedItems = planItems.filter((i) => i.checked)
    if (checkedItems.length === 0) {
      setError('请至少保留 1 个待执行项目')
      return
    }
    setExecuting(true)
    setError(null)
    try {
      const res = await invoke<ExecuteOrganizeResult>('media_library_execute_organize', {
        request: {
          sourceDir: scanResult.sourceDir ?? null,
          mode,
          items: planItems,
          moveFiles,
          trashEmptySource: moveFiles && trashEmptySource,
        },
      })
      setExecResult(res)
      setStep('done')
      onCompleted()
    } catch (e) {
      setError(String(e))
    } finally {
      setExecuting(false)
    }
  }

  const toggleTriage = (item: TriageItem) => {
    if (item.sensitive) return
    setSelections((prev) => {
      const cur = prev[item.id] ?? { checked: false, mode: item.isDir ? 'bundle' : 'flatten' }
      return { ...prev, [item.id]: { ...cur, checked: !cur.checked } }
    })
  }

  const toggleDirMode = (id: string, nextMode: 'flatten' | 'bundle') => {
    setSelections((prev) => {
      const cur = prev[id] ?? { checked: true, mode: nextMode }
      return { ...prev, [id]: { ...cur, mode: nextMode, checked: true } }
    })
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && (planning || executing)) return
        onOpenChange(v)
      }}
    >
      <DialogContent className="max-w-3xl max-h-[85vh] flex flex-col overflow-hidden">
        {scanResult && (
          <div className="flex min-h-0 flex-1 flex-col gap-3 pr-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <FolderInput className="h-4 w-4 text-primary" />
                  {mode === 'inbox' ? '整理 _inbox 投递箱' : `收纳：${scanResult.sourceLabel}`}
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  目标根目录：<span className="font-mono">{scanResult.rootDir}</span>
                </p>
              </div>
              <div className="flex items-center gap-1.5 text-[11px] shrink-0">
                <Badge variant={step === 'triage' ? 'default' : 'secondary'}>1. 体检勾选</Badge>
                <Badge variant={step === 'plan' ? 'default' : 'secondary'}>2. AI 规划</Badge>
                <Badge variant={step === 'done' ? 'default' : 'secondary'}>3. 完成</Badge>
              </div>
            </div>

            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive whitespace-pre-wrap">
                {error}
              </div>
            )}

            {/* Step 1: Triage */}
            {step === 'triage' && (
              <>
                {sensitiveCount > 0 && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2">
                    <ShieldAlert className="h-4 w-4 shrink-0" />
                    <span>
                      检测到 {sensitiveCount} 个疑似敏感凭据/密码文件，已自动拦截禁止外发 AI，建议移入 EVA 保险箱（Vault）。
                    </span>
                  </div>
                )}

                {scanResult.items.length === 0 ? (
                  <div className="py-12 text-center text-sm text-muted-foreground">
                    该目录当前为空，没有需要整理的文件。
                  </div>
                ) : (
                  <div className="min-h-0 flex-1 overflow-auto rounded-md border divide-y">
                    {scanResult.items.map((item) => {
                      const sel = selections[item.id]
                      const checked = Boolean(sel?.checked)
                      return (
                        <div
                          key={item.id}
                          className={clsx(
                            'flex items-center gap-3 px-3 py-2 text-xs',
                            item.sensitive && 'bg-destructive/5 opacity-80',
                          )}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={item.sensitive}
                            onChange={() => toggleTriage(item)}
                            className="h-4 w-4 accent-primary shrink-0"
                          />
                          <div className="shrink-0 text-muted-foreground">
                            {item.isDir ? (
                              <Folder className="h-4 w-4 text-amber-500" />
                            ) : (
                              <FileIcon className="h-4 w-4" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-medium truncate">{item.name}</span>
                              {item.isDir && item.fileCount > 0 && (
                                <span className="text-[10px] text-muted-foreground shrink-0">
                                  {item.fileCount}
                                  {item.truncated ? '+' : ''} 项
                                </span>
                              )}
                              {item.totalBytes > 0 && (
                                <span className="text-[10px] text-muted-foreground shrink-0">
                                  {formatBytesShort(item.totalBytes)}
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-muted-foreground truncate mt-0.5">
                              {item.reason}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {item.sensitive ? (
                              <Badge variant="destructive" className="text-[10px]">
                                敏感拦截
                              </Badge>
                            ) : item.recommendedAction === 'skip' && !checked ? (
                              <Badge variant="outline" className="text-[10px] text-muted-foreground">
                                已跳过
                              </Badge>
                            ) : item.duplicateOf ? (
                              <Badge variant="secondary" className="text-[10px]">
                                重复
                              </Badge>
                            ) : item.isDir ? (
                              <div className="inline-flex rounded border p-0.5">
                                <button
                                  type="button"
                                  className={clsx(
                                    'px-1.5 py-0.5 rounded text-[10px]',
                                    sel?.mode === 'bundle'
                                      ? 'bg-primary text-primary-foreground'
                                      : 'text-muted-foreground',
                                  )}
                                  onClick={() => toggleDirMode(item.id, 'bundle')}
                                >
                                  整包
                                </button>
                                <button
                                  type="button"
                                  className={clsx(
                                    'px-1.5 py-0.5 rounded text-[10px]',
                                    sel?.mode === 'flatten'
                                      ? 'bg-primary text-primary-foreground'
                                      : 'text-muted-foreground',
                                  )}
                                  onClick={() => toggleDirMode(item.id, 'flatten')}
                                >
                                  拆散
                                </button>
                              </div>
                            ) : (
                              <Badge variant="outline" className="text-[10px]">
                                {item.mediaKind}
                              </Badge>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-col gap-1">
                    <span className="text-xs text-muted-foreground">
                      已选 {selectedCount} / {scanResult.items.length} 项
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                      <input
                        type="checkbox"
                        checked={sendTextSnippet}
                        onChange={(e) => setSendTextSnippet(e.target.checked)}
                      />
                      <span>允许发送纯文本前 400 字辅助分类（默认关闭，仅发文件名与目录名）</span>
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                      取消
                    </Button>
                    <Button
                      size="sm"
                      disabled={planning || selectedCount === 0}
                      onClick={() => void runPlan()}
                    >
                      {planning ? (
                        <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-4 w-4 mr-1.5" />
                      )}
                      {planning ? 'AI 规划中…' : '下一步：AI 生成分类方案'}
                    </Button>
                  </div>
                </div>
              </>
            )}

            {/* Step 2: AI Plan Preview */}
            {step === 'plan' && planResult && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span>
                    共 {planItems.length} 项待处理 · 引擎：
                    <span className="font-mono text-foreground">{planResult.engineUsed}</span>
                  </span>
                  <span className="text-[11px]">可直接编辑右侧「目标子目录」微调分类</span>
                </div>
                {planResult.fallbackReason && (
                  <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                    AI 调用未生效，已自动回落本地规则：{planResult.fallbackReason}
                  </div>
                )}

                <div className="min-h-0 flex-1 overflow-auto rounded-md border divide-y">
                  {planItems.map((item, idx) => (
                    <div key={item.id} className="flex items-start gap-2.5 px-3 py-2 text-xs">
                      <input
                        type="checkbox"
                        checked={item.checked}
                        onChange={(e) => {
                          const next = e.target.checked
                          setPlanItems((prev) =>
                            prev.map((x, i) => (i === idx ? { ...x, checked: next } : x)),
                          )
                        }}
                        className="h-4 w-4 mt-0.5 accent-primary shrink-0"
                      />
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center gap-1.5">
                          {item.isBundle ? (
                            <FolderArchive className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                          ) : (
                            <FileIcon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                          )}
                          <span className="font-medium truncate">{item.displayName}</span>
                          {item.duplicateOf && (
                            <Badge variant="secondary" className="text-[10px]">
                              重复文件
                            </Badge>
                          )}
                        </div>
                        <p className="text-[11px] text-muted-foreground truncate">
                          {item.summary || item.reason}
                        </p>
                        {item.tags.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {item.tags.map((t) => (
                              <Badge key={t} variant="outline" className="text-[10px] px-1 py-0">
                                {t}
                              </Badge>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="w-48 shrink-0">
                        {item.duplicateOf ? (
                          <span className="text-[11px] text-muted-foreground">
                            {moveFiles ? '清理重复源（移入废纸篓）' : '跳过重复'}
                          </span>
                        ) : (
                          <input
                            className="w-full h-7 rounded border bg-background px-2 text-xs font-mono outline-none focus:ring-1 focus:ring-ring"
                            value={item.targetDir}
                            onChange={(e) => {
                              const val = e.target.value
                              setPlanItems((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, targetDir: val } : x)),
                              )
                            }}
                            placeholder="一级目录/二级目录"
                          />
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/30 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-1.5 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={moveFiles}
                        onChange={(e) => setMoveFiles(e.target.checked)}
                      />
                      <span>移动文件（不勾选则仅复制）</span>
                    </label>
                    {moveFiles && mode !== 'inbox' && (
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={trashEmptySource}
                          onChange={(e) => setTrashEmptySource(e.target.checked)}
                        />
                        <Trash2 className="h-3.5 w-3.5 text-muted-foreground" />
                        <span>原文件夹清空后移入废纸篓</span>
                      </label>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={executing}
                    onClick={() => setStep('triage')}
                  >
                    上一步
                  </Button>
                  <Button
                    size="sm"
                    disabled={executing || planItems.filter((i) => i.checked).length === 0}
                    onClick={() => void runExecute()}
                  >
                    {executing ? (
                      <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4 mr-1.5" />
                    )}
                    {executing
                      ? '正在整理…'
                      : `确认执行（${planItems.filter((i) => i.checked).length} 项）`}
                  </Button>
                </div>
              </>
            )}

            {/* Step 3: Done */}
            {step === 'done' && execResult && (
              <div className="py-6 space-y-4">
                <div className="flex flex-col items-center text-center gap-2">
                  <CheckCircle2 className="h-10 w-10 text-emerald-500" />
                  <h3 className="text-base font-semibold">整理完成</h3>
                  <p className="text-xs text-muted-foreground">
                    成功归档 {execResult.movedCount} 项
                    {execResult.duplicateCleaned > 0
                      ? ` · 去重清理 ${execResult.duplicateCleaned} 项`
                      : ''}
                    {execResult.failedCount > 0 ? ` · 失败 ${execResult.failedCount} 项` : ''}
                    {execResult.sourceTrashed ? ' · 空源目录已移入废纸篓' : ''}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    可在「更多 → 资源库设置与历史」中随时一键撤销本次操作。
                  </p>
                </div>

                {execResult.errors.length > 0 && (
                  <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-xs text-destructive space-y-1">
                    <div className="flex items-center gap-1.5 font-medium">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      部分条目失败
                    </div>
                    {execResult.errors.slice(0, 5).map((err, i) => (
                      <p key={i}>{err}</p>
                    ))}
                  </div>
                )}

                <div className="flex justify-center pt-2">
                  <Button size="sm" onClick={() => onOpenChange(false)}>
                    完成并查看资源库
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
