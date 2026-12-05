/**
 * 内存分析工具
 * 基于进程树聚合的智能内存分析，使用 Treemap 可视化
 */
import { useState, useCallback, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { Treemap, ResponsiveContainer, Tooltip } from 'recharts'
import {
    RotateCcw,
    HardDrive,
    ChevronDown,
    ChevronRight,
    Cpu,
    RefreshCw,
    AlertTriangle,
    Zap,
    X,
    Info,
    Activity,
    Sparkles,
    FolderOpen,
    Copy,
    Check,
    Power,
    Loader2,
    LayoutGrid,
    List,
    Clock,
    CheckCircle2,
    XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import {
    runMemoryDiagnosisAgent,
    type AgentTraceStep,
    type AiMemoryActionItem,
    type AiMemoryDiagnosis,
    type ProcessInspection,
} from '@/services/memoryAgent'

// ==================== 类型定义 ====================

interface ProcessDetail {
    pid: number
    ppid?: number
    name: string
    rss: number
}

interface AppMemoryGroup {
    name: string
    totalRss: number
    formattedRss: string
    processCount: number
    icon?: string
    processes: ProcessDetail[]
}

interface SystemMemoryInfo {
    total: number
    used: number
    available: number
    percent: number
    swapTotal: number
    swapUsed: number
    // macOS 特有字段
    appMemory?: number
    wired?: number
    compressed?: number
    cached?: number
    active?: number
    inactive?: number
    pressureLevel?: 'normal' | 'warn' | 'critical'
    metricSource?: 'phys_footprint' | 'rss'
}

interface MemoryAnalysisResult {
    system: SystemMemoryInfo
    apps: AppMemoryGroup[]
}

function toNumber(value: unknown, fallback = 0): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeMemoryResult(raw: any): MemoryAnalysisResult {
    const systemRaw = raw?.system ?? {}
    const appsRaw = Array.isArray(raw?.apps) ? raw.apps : []
    const pressureRaw = systemRaw.pressureLevel ?? systemRaw.pressure_level
    const pressureLevel: 'normal' | 'warn' | 'critical' =
        pressureRaw === 'critical' || pressureRaw === 'warn' ? pressureRaw : 'normal'
    const sourceRaw = systemRaw.metricSource ?? systemRaw.metric_source
    const metricSource: 'phys_footprint' | 'rss' =
        sourceRaw === 'rss' ? 'rss' : 'phys_footprint'

    const system: SystemMemoryInfo = {
        total: toNumber(systemRaw.total),
        used: toNumber(systemRaw.used),
        available: toNumber(systemRaw.available),
        percent: toNumber(systemRaw.percent),
        swapTotal: toNumber(systemRaw.swapTotal ?? systemRaw.swap_total),
        swapUsed: toNumber(systemRaw.swapUsed ?? systemRaw.swap_used),
        appMemory: toNumber(systemRaw.appMemory ?? systemRaw.app_memory),
        wired: toNumber(systemRaw.wired),
        compressed: toNumber(systemRaw.compressed),
        cached: toNumber(systemRaw.cached),
        active: toNumber(systemRaw.active),
        inactive: toNumber(systemRaw.inactive),
        pressureLevel,
        metricSource,
    }

    const apps: AppMemoryGroup[] = appsRaw.map((app: any) => ({
        name: String(app?.name ?? ''),
        totalRss: toNumber(app?.totalRss ?? app?.total_rss),
        formattedRss: String(app?.formattedRss ?? app?.formatted_rss ?? formatBytes(toNumber(app?.totalRss ?? app?.total_rss))),
        processCount: toNumber(app?.processCount ?? app?.process_count),
        icon: app?.icon,
        processes: Array.isArray(app?.processes)
            ? app.processes.map((proc: any) => ({
                pid: toNumber(proc?.pid),
                name: String(proc?.name ?? ''),
                rss: toNumber(proc?.rss),
            }))
            : [],
    }))

    return { system, apps }
}

// Treemap 数据格式
interface TreemapData {
    name: string
    size: number
    formatted: string
    fill: string
    processCount: number
    [key: string]: string | number
}

// ==================== 柔和色彩调色板 ====================

// 使用更柔和的渐变色彩，从深到浅
const SOFT_COLORS = [
    'hsl(220, 70%, 50%)',   // 深靛蓝
    'hsl(240, 60%, 55%)',   // 紫蓝
    'hsl(260, 55%, 55%)',   // 紫色
    'hsl(280, 50%, 55%)',   // 紫红
    'hsl(200, 65%, 50%)',   // 天蓝
    'hsl(180, 55%, 45%)',   // 青色
    'hsl(160, 50%, 45%)',   // 青绿
    'hsl(300, 45%, 55%)',   // 粉紫
    'hsl(230, 55%, 60%)',   // 淡靛蓝
    'hsl(270, 50%, 60%)',   // 淡紫
]

// ==================== 工具函数 ====================

/**
 * 将字节转换为人类可读格式
 */
function formatBytes(bytes: number): string {
    if (bytes >= 1024 ** 3) {
        return `${(bytes / 1024 ** 3).toFixed(2)} GB`
    }
    if (bytes >= 1024 ** 2) {
        return `${(bytes / 1024 ** 2).toFixed(1)} MB`
    }
    if (bytes >= 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`
    }
    return `${bytes} B`
}

/**
 * 根据索引获取颜色
 */
function getColorByIndex(index: number): string {
    return SOFT_COLORS[index % SOFT_COLORS.length]
}

// ==================== Treemap 自定义内容 ====================

interface CustomContentProps {
    x: number
    y: number
    width: number
    height: number
    name: string
    formatted: string
    fill: string
    index?: number
    onAppClick?: (name: string) => void
}

const CustomContent: React.FC<CustomContentProps> = (props) => {
    const { x, y, width, height, name, formatted, fill, onAppClick } = props

    // 根据格子大小决定显示内容
    const showLabel = width > 50 && height > 35
    const showValue = width > 70 && height > 50

    const handleClick = () => {
        if (onAppClick && name) {
            onAppClick(name)
        }
    }

    return (
        <g onClick={handleClick} style={{ cursor: 'pointer' }}>
            <rect
                x={x}
                y={y}
                width={width}
                height={height}
                rx={6}
                fill={fill}
                stroke="rgba(255,255,255,0.15)"
                strokeWidth={2}
                style={{
                    filter: 'brightness(1)',
                    transition: 'all 0.2s ease'
                }}
                onMouseEnter={(e) => {
                    e.currentTarget.style.filter = 'brightness(1.15)'
                    e.currentTarget.style.strokeWidth = '3'
                }}
                onMouseLeave={(e) => {
                    e.currentTarget.style.filter = 'brightness(1)'
                    e.currentTarget.style.strokeWidth = '2'
                }}
            />
            {showLabel && (
                <text
                    x={x + width / 2}
                    y={y + height / 2 - (showValue ? 10 : 0)}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fill="rgba(255,255,255,0.96)"
                    stroke="none"
                    fontSize={width > 120 ? 13 : 11}
                    fontWeight="600"
                    style={{ pointerEvents: 'none', textShadow: '0 1px 2px rgba(0,0,0,0.22)' }}
                >
                    {name.length > (width > 100 ? 14 : 10) ? name.slice(0, width > 100 ? 14 : 10) + '...' : name}
                </text>
            )}
            {showValue && (
                <text
                    x={x + width / 2}
                    y={y + height / 2 + 12}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fill="rgba(255,255,255,0.82)"
                    stroke="none"
                    fontSize={11}
                    fontWeight="500"
                    style={{ pointerEvents: 'none' }}
                >
                    {formatted}
                </text>
            )}
        </g>
    )
}

// ==================== 自定义 Tooltip ====================

interface CustomTooltipProps {
    active?: boolean
    payload?: Array<{
        payload: TreemapData
    }>
}

const CustomTooltip: React.FC<CustomTooltipProps> = ({ active, payload }) => {
    if (!active || !payload || !payload.length) return null

    const data = payload[0].payload

    return (
        <div className="rounded-xl border bg-popover/95 backdrop-blur-sm p-4 shadow-xl">
            <p className="font-semibold text-foreground text-base">{data.name}</p>
            <div className="mt-2 space-y-1">
                <p className="text-sm text-primary font-medium">{data.formatted}</p>
                <p className="text-xs text-muted-foreground">{data.processCount} 个进程</p>
            </div>
            <p className="text-xs text-muted-foreground mt-2 pt-2 border-t">点击查看详情</p>
        </div>
    )
}

// ==================== 二次确认结束进程弹窗 ====================

interface KillConfirmModalProps {
    target: {
        appName: string
        proc: ProcessDetail
        inspection?: ProcessInspection
    } | null
    killing: boolean
    onCancel: () => void
    onConfirm: (pid: number, force: boolean) => void
}

function KillConfirmModal({
    target,
    killing,
    onCancel,
    onConfirm,
}: KillConfirmModalProps): React.ReactElement | null {
    const [force, setForce] = useState(false)

    useEffect(() => {
        if (!target) {
            setForce(false)
            return
        }
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !killing) onCancel()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [target, killing, onCancel])

    if (!target) return null

    const { appName, proc, inspection } = target
    const isMainOrCore =
        inspection?.role === '主进程' ||
        inspection?.role === 'GPU 进程' ||
        proc.name === 'WindowServer'

    return createPortal(
        <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 backdrop-blur-sm p-4"
            onClick={() => !killing && onCancel()}
        >
            <Card
                className="w-full max-w-md shadow-2xl animate-in fade-in zoom-in-95 duration-150"
                onClick={(e) => e.stopPropagation()}
            >
                <CardHeader className="pb-3">
                    <CardTitle className="text-base flex items-center gap-2 text-rose-600 dark:text-rose-400">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        确认结束进程？
                    </CardTitle>
                </CardHeader>
                <CardContent className="space-y-4 text-sm">
                    <div className="rounded-lg border bg-muted/30 p-3 space-y-1.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">所属应用</span>
                            <span className="font-medium text-foreground truncate">{appName}</span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">进程与 PID</span>
                            <span className="font-mono text-foreground truncate">
                                {proc.name} (#{proc.pid})
                            </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-muted-foreground">当前占用</span>
                            <span className="font-semibold text-foreground tabular-nums">
                                {formatBytes(proc.rss)}
                            </span>
                        </div>
                        {inspection?.projectLabel && (
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-muted-foreground">项目目录</span>
                                <span className="font-mono text-foreground truncate">{inspection.projectLabel}</span>
                            </div>
                        )}
                        {inspection && inspection.ports.length > 0 && (
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-muted-foreground">监听端口</span>
                                <span className="font-mono text-foreground">
                                    {inspection.ports.map((p) => `:${p}`).join(', ')}
                                </span>
                            </div>
                        )}
                    </div>

                    {isMainOrCore && (
                        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
                            注意：该进程属于「{inspection?.role || proc.name}」，结束它可能导致整个应用退出或未保存内容丢失。
                        </div>
                    )}

                    <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer select-none">
                        <input
                            type="checkbox"
                            checked={force}
                            onChange={(e) => setForce(e.target.checked)}
                            disabled={killing}
                            className="rounded border-border"
                        />
                        <span>强制结束（SIGKILL -9，普通结束无效时勾选）</span>
                    </label>

                    <div className="flex items-center justify-end gap-2 pt-1">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={onCancel}
                            disabled={killing}
                        >
                            取消
                        </Button>
                        <Button
                            variant="destructive"
                            size="sm"
                            onClick={() => onConfirm(proc.pid, force)}
                            disabled={killing}
                            className="gap-1.5"
                        >
                            {killing ? (
                                <>
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    结束中...
                                </>
                            ) : (
                                <>
                                    <Power className="h-3.5 w-3.5" />
                                    {force ? '强制结束' : '确认结束'}
                                </>
                            )}
                        </Button>
                    </div>
                </CardContent>
            </Card>
        </div>,
        document.body
    )
}

// ==================== 应用详情面板 ====================

interface AppDetailPanelProps {
    app: AppMemoryGroup | null
    onClose: () => void
    onProcessKilled: (appName: string) => Promise<void>
}

function isChromiumBrowser(name: string): boolean {
    const lower = name.toLowerCase()
    return (
        lower.includes('chrome') ||
        lower.includes('chromium') ||
        lower.includes('edge') ||
        lower.includes('brave') ||
        lower === 'arc'
    )
}

function AppDetailPanel({ app, onClose, onProcessKilled }: AppDetailPanelProps): React.ReactElement | null {
    const [inspections, setInspections] = useState<Record<number, ProcessInspection>>({})
    const [inspecting, setInspecting] = useState(false)
    const [copiedPid, setCopiedPid] = useState<number | null>(null)
    const [killTarget, setKillTarget] = useState<{
        appName: string
        proc: ProcessDetail
        inspection?: ProcessInspection
    } | null>(null)
    const [killing, setKilling] = useState(false)
    const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

    useEffect(() => {
        if (!app) return
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !killTarget) onClose()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [app, killTarget, onClose])

    // 弹窗打开时按需细化探测该应用下的全部子进程（cwd / 端口 / 角色 / 命令摘要）
    useEffect(() => {
        if (!app) {
            setInspections({})
            setFeedback(null)
            return
        }
        let cancelled = false
        const pids = app.processes.map((p) => p.pid)
        if (pids.length === 0) return

        setInspecting(true)
        ;(window as any).api
            .inspectMemoryProcesses(pids)
            .then((list: ProcessInspection[]) => {
                if (cancelled || !Array.isArray(list)) return
                const map: Record<number, ProcessInspection> = {}
                for (const item of list) {
                    map[item.pid] = item
                }
                setInspections(map)
            })
            .catch((err: unknown) => {
                console.warn('inspectMemoryProcesses failed:', err)
            })
            .finally(() => {
                if (!cancelled) setInspecting(false)
            })

        return () => {
            cancelled = true
        }
    }, [app])

    if (!app) return null

    const isHighMemory = app.totalRss > 2 * 1024 ** 3
    const isMediumMemory = app.totalRss > 1 * 1024 ** 3
    const showChromeHint = isChromiumBrowser(app.name)

    const handleCopyPid = async (pid: number) => {
        try {
            await navigator.clipboard.writeText(String(pid))
            setCopiedPid(pid)
            window.setTimeout(() => setCopiedPid((cur) => (cur === pid ? null : cur)), 1400)
        } catch {
            /* ignore */
        }
    }

    const handleConfirmKill = async (pid: number, force: boolean) => {
        setKilling(true)
        setFeedback(null)
        try {
            const msg = await (window as any).api.killMemoryProcess(pid, force)
            setKillTarget(null)
            setFeedback({ kind: 'ok', text: typeof msg === 'string' ? msg : `已结束进程 ${pid}` })
            window.setTimeout(() => {
                void onProcessKilled(app.name)
            }, 450)
        } catch (err) {
            setKillTarget(null)
            setFeedback({
                kind: 'err',
                text: err instanceof Error ? err.message : String(err),
            })
        } finally {
            setKilling(false)
        }
    }

    return createPortal(
        <>
            <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
                onClick={onClose}
            >
                <Card
                    className="w-full max-w-3xl max-h-[84vh] flex flex-col overflow-hidden shadow-2xl animate-in fade-in zoom-in-95 duration-200"
                    onClick={(e) => e.stopPropagation()}
                >
                    <CardHeader className="border-b bg-gradient-to-r from-primary/10 to-transparent shrink-0">
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex items-center gap-3 min-w-0">
                                <div className={`h-10 w-10 rounded-lg flex items-center justify-center shrink-0 ${isHighMemory ? 'bg-red-500/20 text-red-500' :
                                    isMediumMemory ? 'bg-orange-500/20 text-orange-500' :
                                        'bg-primary/20 text-primary'
                                    }`}>
                                    <HardDrive className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                    <CardTitle className="text-lg truncate">{app.name}</CardTitle>
                                    <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-2">
                                        <span>{app.processCount} 个进程 · 物理占用（phys_footprint）</span>
                                        {inspecting && (
                                            <span className="inline-flex items-center gap-1 text-primary">
                                                <Loader2 className="h-3 w-3 animate-spin" />
                                                正在解析目录与端口...
                                            </span>
                                        )}
                                    </p>
                                </div>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                                <span className={`text-2xl font-bold tabular-nums ${isHighMemory ? 'text-red-500' :
                                    isMediumMemory ? 'text-orange-500' :
                                        'text-primary'
                                    }`}>
                                    {app.formattedRss}
                                </span>
                                <Button variant="ghost" size="icon" onClick={onClose} className="h-8 w-8">
                                    <X className="h-4 w-4" />
                                </Button>
                            </div>
                        </div>

                        {showChromeHint && (
                            <div className="mt-3 rounded-lg bg-muted/60 border border-border/60 px-3 py-2 text-xs text-muted-foreground flex items-center gap-2">
                                <Info className="h-3.5 w-3.5 text-primary shrink-0" />
                                <span>
                                    Chrome 沙箱隔离了网页标题，点击 PID 复制后，在 Chrome 菜单打开「窗口 → 任务管理器」（Shift+Esc）即可按进程 ID 秒定位具体标签页。
                                </span>
                            </div>
                        )}

                        {feedback && (
                            <div
                                className={`mt-2.5 rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                                    feedback.kind === 'ok'
                                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                        : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                }`}
                            >
                                <span>{feedback.text}</span>
                                <button onClick={() => setFeedback(null)} className="opacity-70 hover:opacity-100">
                                    <X className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        )}
                    </CardHeader>

                    <CardContent className="p-0 flex-1 min-h-0 overflow-auto">
                        <table className="w-full">
                            <thead className="bg-muted/50 sticky top-0 z-10">
                                <tr className="text-xs text-muted-foreground">
                                    <th className="text-left py-2.5 px-4 font-medium w-24">PID</th>
                                    <th className="text-left py-2.5 px-3 font-medium">进程与归属详情</th>
                                    <th className="text-right py-2.5 px-3 font-medium w-24">内存占用</th>
                                    <th className="text-right py-2.5 px-3 font-medium w-24">占比</th>
                                    <th className="text-right py-2.5 px-4 font-medium w-16">操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                {app.processes.map((proc, index) => {
                                    const percentage = app.totalRss > 0 ? ((proc.rss / app.totalRss) * 100).toFixed(1) : '0.0'
                                    const info = inspections[proc.pid]
                                    const ports = info?.ports ?? []
                                    const hasSubMeta = Boolean(
                                        info?.projectLabel ||
                                        info?.summary ||
                                        info?.elapsed ||
                                        typeof info?.cpuPercent === 'number'
                                    )
                                    const fullTooltip = [
                                        info?.cwd ? `目录: ${info.cwd}` : '',
                                        info?.elapsed ? `已运行: ${info.elapsed}` : '',
                                        typeof info?.cpuPercent === 'number' ? `CPU: ${info.cpuPercent.toFixed(1)}%` : '',
                                        info?.commandLine ? `命令: ${info.commandLine}` : '',
                                    ]
                                        .filter(Boolean)
                                        .join('\n')

                                    return (
                                        <tr
                                            key={proc.pid}
                                            className={`border-b last:border-b-0 hover:bg-muted/30 transition-colors ${index % 2 === 0 ? 'bg-transparent' : 'bg-muted/10'
                                                }`}
                                        >
                                            <td className="py-2.5 px-4 align-top">
                                                <button
                                                    type="button"
                                                    onClick={() => void handleCopyPid(proc.pid)}
                                                    className="inline-flex items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground transition-colors"
                                                    title="点击复制 PID"
                                                >
                                                    <span>{proc.pid}</span>
                                                    {copiedPid === proc.pid ? (
                                                        <Check className="h-3 w-3 text-emerald-500" />
                                                    ) : (
                                                        <Copy className="h-3 w-3 opacity-40 hover:opacity-100" />
                                                    )}
                                                </button>
                                            </td>
                                            <td className="py-2.5 px-3 align-top max-w-[360px]" title={fullTooltip || proc.name}>
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="text-sm font-medium text-foreground truncate max-w-[240px]">
                                                        {proc.name}
                                                    </span>
                                                    {info?.role && (
                                                        <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] leading-none font-medium shrink-0">
                                                            {info.role}
                                                        </span>
                                                    )}
                                                    {ports.slice(0, 3).map((port) => (
                                                        <span
                                                            key={port}
                                                            className="px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-600 dark:text-sky-400 font-mono text-[10px] leading-none shrink-0"
                                                        >
                                                            :{port}
                                                        </span>
                                                    ))}
                                                    {ports.length > 3 && (
                                                        <span className="text-[10px] text-muted-foreground font-mono">
                                                            +{ports.length - 3}
                                                        </span>
                                                    )}
                                                </div>
                                                {hasSubMeta && (
                                                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground min-w-0">
                                                        {info?.projectLabel && (
                                                            <span className="inline-flex items-center gap-1 text-foreground/80 font-medium shrink-0 max-w-[170px] truncate">
                                                                <FolderOpen className="h-3 w-3 text-amber-500/80 shrink-0" />
                                                                <span className="truncate">{info.projectLabel}</span>
                                                            </span>
                                                        )}
                                                        {info?.elapsed && (
                                                            <span className="inline-flex items-center gap-0.5 text-[10px] shrink-0 tabular-nums">
                                                                <Clock className="h-2.5 w-2.5 opacity-70" />
                                                                {info.elapsed}
                                                            </span>
                                                        )}
                                                        {typeof info?.cpuPercent === 'number' && (
                                                            <span className="text-[10px] font-mono shrink-0 tabular-nums">
                                                                CPU {info.cpuPercent.toFixed(1)}%
                                                            </span>
                                                        )}
                                                        {info?.summary && (
                                                            <span className="font-mono text-[10px] truncate max-w-[240px] opacity-80">
                                                                {info.summary}
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="py-2.5 px-3 text-right align-top tabular-nums">
                                                <span className="font-medium text-sm">
                                                    {formatBytes(proc.rss)}
                                                </span>
                                            </td>
                                            <td className="py-2.5 px-3 text-right align-top">
                                                <div className="flex items-center justify-end gap-2 mt-0.5">
                                                    <div className="w-10 h-1.5 bg-muted rounded-full overflow-hidden">
                                                        <div
                                                            className="h-full bg-primary rounded-full"
                                                            style={{ width: `${Math.min(parseFloat(percentage), 100)}%` }}
                                                        />
                                                    </div>
                                                    <span className="text-xs text-muted-foreground w-10 tabular-nums">
                                                        {percentage}%
                                                    </span>
                                                </div>
                                            </td>
                                            <td className="py-2.5 px-4 text-right align-top">
                                                <Button
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-7 px-2 text-xs text-muted-foreground hover:text-rose-600 hover:bg-rose-500/10"
                                                    onClick={() =>
                                                        setKillTarget({
                                                            appName: app.name,
                                                            proc,
                                                            inspection: info,
                                                        })
                                                    }
                                                    title={`结束进程 ${proc.pid}`}
                                                >
                                                    结束
                                                </Button>
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </CardContent>
                </Card>
            </div>

            <KillConfirmModal
                target={killTarget}
                killing={killing}
                onCancel={() => setKillTarget(null)}
                onConfirm={(pid, force) => void handleConfirmKill(pid, force)}
            />
        </>,
        document.body
    )
}

// ==================== 进程列表项组件 ====================

interface AppItemProps {
    app: AppMemoryGroup
    isExpanded: boolean
    onToggle: () => void
    onInspect: () => void
    index: number
    colorIndex: number
}

function AppItem({ app, isExpanded, onToggle, onInspect, index, colorIndex }: AppItemProps): React.ReactElement {
    const isHighMemory = app.totalRss > 2 * 1024 ** 3
    const isMediumMemory = app.totalRss > 1 * 1024 ** 3

    return (
        <div className="border-b last:border-b-0">
            <div
                className={`w-full flex items-center gap-2 pr-3 hover:bg-muted/50 transition-colors ${isExpanded ? 'bg-muted/30' : ''
                    }`}
            >
                <button
                    type="button"
                    className="flex-1 min-w-0 flex items-center gap-3 p-3 text-left"
                    onClick={onToggle}
                >
                    {/* 色块指示器 */}
                    <div
                        className="w-3 h-8 rounded-sm shrink-0"
                        style={{ backgroundColor: getColorByIndex(colorIndex) }}
                    />

                    {/* 排名 */}
                    <span className="w-6 text-center text-sm text-muted-foreground font-medium shrink-0">
                        {index + 1}
                    </span>

                    {/* 展开图标 */}
                    <span className="text-muted-foreground shrink-0">
                        {isExpanded ? (
                            <ChevronDown className="h-4 w-4" />
                        ) : (
                            <ChevronRight className="h-4 w-4" />
                        )}
                    </span>

                    {/* 应用名 */}
                    <span className="flex-1 text-left font-medium truncate">
                        {app.name}
                    </span>

                    {/* 内存警告图标 */}
                    {isHighMemory && (
                        <AlertTriangle className="h-4 w-4 text-red-500 shrink-0" />
                    )}
                    {isMediumMemory && !isHighMemory && (
                        <Zap className="h-4 w-4 text-orange-500 shrink-0" />
                    )}

                    {/* 进程数 */}
                    <span className="text-xs text-muted-foreground bg-muted px-2 py-0.5 rounded shrink-0">
                        {app.processCount} 进程
                    </span>

                    {/* 内存占用 */}
                    <span
                        className={`font-bold min-w-[80px] text-right tabular-nums shrink-0 ${isHighMemory
                            ? 'text-red-500'
                            : isMediumMemory
                                ? 'text-orange-500'
                                : 'text-primary'
                            }`}
                    >
                        {app.formattedRss}
                    </span>
                </button>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground shrink-0"
                    onClick={onInspect}
                    title="查看项目目录、端口详情与结束进程"
                >
                    详情
                </Button>
            </div>

            {/* 子进程列表 */}
            {isExpanded && (
                <div className="bg-muted/20 border-t">
                    <div className="p-2">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-muted-foreground text-xs">
                                    <th className="text-left py-1 px-2 font-medium">PID</th>
                                    <th className="text-left py-1 px-2 font-medium">进程名</th>
                                    <th className="text-right py-1 px-2 font-medium">内存</th>
                                </tr>
                            </thead>
                            <tbody>
                                {app.processes.map((proc) => (
                                    <tr
                                        key={proc.pid}
                                        className="hover:bg-muted/50 transition-colors"
                                    >
                                        <td className="py-1 px-2 font-mono text-muted-foreground">
                                            {proc.pid}
                                        </td>
                                        <td className="py-1 px-2 truncate max-w-[300px]">
                                            {proc.name}
                                        </td>
                                        <td className="py-1 px-2 text-right font-medium">
                                            {formatBytes(proc.rss)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    )
}

// ==================== 主组件 ====================

export function MemoryAnalyzer(): React.ReactElement {
    const [data, setData] = useState<MemoryAnalysisResult | null>(null)
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [expandedApps, setExpandedApps] = useState<Set<string>>(new Set())
    const [selectedApp, setSelectedApp] = useState<AppMemoryGroup | null>(null)
    const [showAllApps, setShowAllApps] = useState(false)
    const [aiLoading, setAiLoading] = useState(false)
    const [aiError, setAiError] = useState<string | null>(null)
    const [aiTrace, setAiTrace] = useState<AgentTraceStep[]>([])
    const [showTrace, setShowTrace] = useState(false)
    const [aiDiagnosis, setAiDiagnosis] = useState<AiMemoryDiagnosis | null>(null)
    const [aiCopiedPid, setAiCopiedPid] = useState<number | null>(null)
    const [aiKillTarget, setAiKillTarget] = useState<{
        appName: string
        proc: ProcessDetail
        inspection?: ProcessInspection
    } | null>(null)
    const [aiKilling, setAiKilling] = useState(false)
    const [aiActionFeedback, setAiActionFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

    // 扫描内存
    const scanMemory = useCallback(async (keepSelectedAppName?: string) => {
        setLoading(true)
        setError(null)

        try {
            const result = await (window as any).api.getMemoryAnalysis()
            const normalized = normalizeMemoryResult(result)
            setData(normalized)
            if (keepSelectedAppName) {
                const updated = normalized.apps.find((a) => a.name === keepSelectedAppName) ?? null
                setSelectedApp(updated)
            }
        } catch (err) {
            console.error('Memory scan failed:', err)
            setError(err instanceof Error ? err.message : '扫描失败')
        } finally {
            setLoading(false)
        }
    }, [])

    // 启动只读 AgentLoop 进行多轮自主排查
    const runAiDiagnosis = useCallback(async () => {
        if (!data) return
        setAiLoading(true)
        setAiError(null)
        setAiActionFeedback(null)
        setAiTrace([])
        setShowTrace(true)

        try {
            const diagnosis = await runMemoryDiagnosisAgent(data, (steps) => {
                setAiTrace(steps)
            })
            setAiDiagnosis(diagnosis)
            setShowTrace(false)
        } catch (err) {
            console.error('AI memory agent failed:', err)
            setAiError(err instanceof Error ? err.message : String(err))
        } finally {
            setAiLoading(false)
        }
    }, [data])

    const handleAiCopyPid = async (pid: number) => {
        try {
            await navigator.clipboard.writeText(String(pid))
            setAiCopiedPid(pid)
            window.setTimeout(() => setAiCopiedPid((cur) => (cur === pid ? null : cur)), 1500)
        } catch {
            /* ignore */
        }
    }

    const handleAiOpenKill = async (item: AiMemoryActionItem) => {
        if (!data || !item.pid) return
        let foundApp = data.apps.find((a) => a.name === item.appName)
        let foundProc = foundApp?.processes.find((p) => p.pid === item.pid)
        if (!foundProc) {
            for (const a of data.apps) {
                const p = a.processes.find((x) => x.pid === item.pid)
                if (p) {
                    foundApp = a
                    foundProc = p
                    break
                }
            }
        }
        if (!foundApp || !foundProc) {
            setAiActionFeedback({ kind: 'err', text: `进程 ${item.pid} 已不存在，请重新扫描` })
            return
        }
        const inspectedList: ProcessInspection[] = await (window as any).api
            .inspectMemoryProcesses([item.pid])
            .catch(() => [])
        setAiKillTarget({
            appName: foundApp.name,
            proc: foundProc,
            inspection: inspectedList[0],
        })
    }

    const handleAiConfirmKill = async (pid: number, force: boolean) => {
        setAiKilling(true)
        setAiActionFeedback(null)
        try {
            const msg = await (window as any).api.killMemoryProcess(pid, force)
            setAiKillTarget(null)
            setAiActionFeedback({
                kind: 'ok',
                text: `${typeof msg === 'string' ? msg : `已结束进程 ${pid}`}，已自动刷新内存占用`,
            })
            setAiDiagnosis((prev) =>
                prev ? { ...prev, items: prev.items.filter((it) => it.pid !== pid) } : prev
            )
            window.setTimeout(() => {
                void scanMemory()
            }, 450)
        } catch (err) {
            setAiKillTarget(null)
            setAiActionFeedback({
                kind: 'err',
                text: err instanceof Error ? err.message : String(err),
            })
        } finally {
            setAiKilling(false)
        }
    }

    // 组件加载时自动扫描
    useEffect(() => {
        void scanMemory()
    }, [scanMemory])

    // 切换展开状态
    const toggleExpanded = useCallback((appName: string) => {
        setExpandedApps((prev) => {
            const next = new Set(prev)
            if (next.has(appName)) {
                next.delete(appName)
            } else {
                next.add(appName)
            }
            return next
        })
    }, [])

    // 处理 Treemap 点击
    const handleTreemapClick = useCallback((appName: string) => {
        if (data) {
            const app = data.apps.find(a => a.name === appName)
            if (app) {
                setSelectedApp(app)
            }
        }
    }, [data])

    // 准备 Treemap 数据
    const treemapData: TreemapData[] = data
        ? data.apps.slice(0, 10).map((app, index) => ({
            name: app.name,
            size: app.totalRss,
            formatted: app.formattedRss,
            fill: getColorByIndex(index),
            processCount: app.processCount
        }))
        : []

    // 自定义内容组件，注入点击处理
    const TreemapContent = useCallback((props: CustomContentProps) => (
        <CustomContent {...props} onAppClick={handleTreemapClick} />
    ), [handleTreemapClick])

    const visibleApps = data
        ? (showAllApps ? data.apps : data.apps.slice(0, 25))
        : []

    const pressureMeta = (() => {
        const lv = data?.system.pressureLevel ?? 'normal'
        if (lv === 'critical') {
            return {
                label: '内存紧张',
                cls: 'bg-rose-500/15 text-rose-600 dark:text-rose-400 border-rose-500/30',
            }
        }
        if (lv === 'warn') {
            return {
                label: '压力偏高',
                cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
            }
        }
        return {
            label: '压力正常',
            cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
        }
    })()

    const totalMem = data?.system.total || 1
    const pctApp = Math.min(100, ((data?.system.appMemory || 0) / totalMem) * 100)
    const pctWired = Math.min(100 - pctApp, ((data?.system.wired || 0) / totalMem) * 100)
    const pctCompressed = Math.min(100 - pctApp - pctWired, ((data?.system.compressed || 0) / totalMem) * 100)
    const pctCached = Math.min(100 - pctApp - pctWired - pctCompressed, ((data?.system.cached || 0) / totalMem) * 100)

    return (
        <div className="h-full flex flex-col gap-4">
            {/* 标题栏 */}
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-lg font-bold flex items-center gap-2">
                        <HardDrive className="h-5 w-5 text-primary" />
                        内存透视镜
                        {data && (
                            <Badge variant="outline" className={`text-[11px] font-normal ${pressureMeta.cls}`}>
                                <Activity className="h-3 w-3 mr-1" />
                                {pressureMeta.label}
                            </Badge>
                        )}
                    </h2>
                    <p className="text-sm text-muted-foreground">
                        对齐 macOS 活动监视器口径（{data?.system.metricSource === 'rss' ? 'RSS' : 'phys_footprint'}）· 按应用与进程树聚合
                    </p>
                </div>
                <div className="flex items-center gap-2">
                    {data && (
                        <Button
                            variant="outline"
                            onClick={() => void runAiDiagnosis()}
                            disabled={loading || aiLoading}
                            className="gap-1.5"
                        >
                            {aiLoading ? (
                                <>
                                    <Loader2 className="h-4 w-4 animate-spin text-violet-500" />
                                    AI 诊断中...
                                </>
                            ) : (
                                <>
                                    <Sparkles className="h-4 w-4 text-violet-500" />
                                    {aiDiagnosis ? '重新诊断' : 'AI 诊断'}
                                </>
                            )}
                        </Button>
                    )}
                    <Button
                        onClick={() => void scanMemory()}
                        disabled={loading}
                        className="gap-2"
                    >
                        {loading ? (
                            <>
                                <RefreshCw className="h-4 w-4 animate-spin" />
                                扫描中...
                            </>
                        ) : data ? (
                            <>
                                <RotateCcw className="h-4 w-4" />
                                重新扫描
                            </>
                        ) : (
                            <>
                                <Cpu className="h-4 w-4" />
                                开始扫描
                            </>
                        )}
                    </Button>
                </div>
            </div>

            {/* 错误提示 */}
            {error && (
                <div className="bg-destructive/10 border border-destructive/20 rounded-lg p-4 flex items-center gap-3">
                    <AlertTriangle className="h-5 w-5 text-destructive shrink-0" />
                    <div>
                        <p className="font-medium text-destructive">扫描失败</p>
                        <p className="text-sm text-muted-foreground">{error}</p>
                    </div>
                </div>
            )}

            {/* 空状态 */}
            {!data && !loading && !error && (
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center space-y-4">
                        <div className="h-20 w-20 mx-auto rounded-full bg-primary/10 flex items-center justify-center">
                            <HardDrive className="h-10 w-10 text-primary" />
                        </div>
                        <div>
                            <h3 className="font-medium text-lg">准备就绪</h3>
                            <p className="text-muted-foreground text-sm mt-1">
                                点击上方"开始扫描"按钮分析当前内存占用
                            </p>
                        </div>
                    </div>
                </div>
            )}

            {/* 加载状态 */}
            {loading && !data && (
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center space-y-4">
                        <RefreshCw className="h-12 w-12 mx-auto text-primary animate-spin" />
                        <p className="text-muted-foreground">正在扫描进程...</p>
                    </div>
                </div>
            )}

            {/* 数据展示区域 */}
            {data && (
                <div className="flex-1 min-h-0 flex flex-col gap-4 overflow-auto">
                    {/* 系统总览卡片 - 活动监视器口径 */}
                    <Card className="shrink-0">
                        <CardContent className="pt-6">
                            <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                                {/* 已使用内存 - 主要指标 */}
                                <div className="col-span-2 md:col-span-1">
                                    <p className="text-sm text-muted-foreground mb-1">已使用内存</p>
                                    <div className="flex items-baseline gap-2">
                                        <span className="text-3xl font-bold text-primary tabular-nums">
                                            {formatBytes(data.system.used)}
                                        </span>
                                    </div>
                                    {/* 分段堆叠进度条：App + 联动 + 压缩 + 可回收缓存 */}
                                    <div className="mt-3 h-2.5 bg-muted rounded-full overflow-hidden flex">
                                        <div
                                            className="h-full bg-blue-500 transition-all"
                                            style={{ width: `${pctApp}%` }}
                                            title={`App 内存: ${formatBytes(data.system.appMemory || 0)}`}
                                        />
                                        <div
                                            className="h-full bg-purple-500 transition-all"
                                            style={{ width: `${pctWired}%` }}
                                            title={`联动内存: ${formatBytes(data.system.wired || 0)}`}
                                        />
                                        <div
                                            className="h-full bg-pink-500 transition-all"
                                            style={{ width: `${pctCompressed}%` }}
                                            title={`被压缩: ${formatBytes(data.system.compressed || 0)}`}
                                        />
                                        <div
                                            className="h-full bg-cyan-400/50 transition-all"
                                            style={{ width: `${pctCached}%` }}
                                            title={`已缓存文件（可随时回收）: ${formatBytes(data.system.cached || 0)}`}
                                        />
                                    </div>
                                    <p className="text-xs text-muted-foreground mt-1.5 tabular-nums">
                                        {data.system.percent.toFixed(1)}% 已使用 · 总计 {formatBytes(data.system.total)}
                                    </p>
                                    <p className="text-[10px] text-muted-foreground mt-0.5">
                                        不含浅青色可回收文件缓存
                                    </p>
                                </div>

                                {/* 详细分类 */}
                                <div className="space-y-3">
                                    <div>
                                        <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-blue-500 inline-block" />
                                            App 内存
                                        </p>
                                        <p className="text-lg font-semibold text-blue-500 tabular-nums">
                                            {formatBytes(data.system.appMemory || 0)}
                                        </p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-purple-500 inline-block" />
                                            联动内存
                                        </p>
                                        <p className="text-lg font-semibold text-purple-500 tabular-nums">
                                            {formatBytes(data.system.wired || 0)}
                                        </p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-pink-500 inline-block" />
                                            被压缩
                                        </p>
                                        <p className="text-lg font-semibold text-pink-500 tabular-nums">
                                            {formatBytes(data.system.compressed || 0)}
                                        </p>
                                    </div>
                                </div>

                                <div className="space-y-3">
                                    <div>
                                        <p className="text-xs text-muted-foreground flex items-center gap-1.5">
                                            <span className="w-2 h-2 rounded-full bg-cyan-400 inline-block" />
                                            已缓存文件
                                        </p>
                                        <p className="text-lg font-semibold text-cyan-500 tabular-nums">
                                            {formatBytes(data.system.cached || 0)}
                                        </p>
                                        <p className="text-[10px] text-muted-foreground">
                                            系统需要时可自动释放
                                        </p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-muted-foreground">实际可用内存</p>
                                        <p className="text-lg font-semibold text-emerald-500 tabular-nums">
                                            {formatBytes(data.system.available)}
                                        </p>
                                        <p className="text-[10px] text-muted-foreground">
                                            空闲页 + 可回收缓存
                                        </p>
                                    </div>
                                </div>

                                {/* 交换内存 */}
                                <div className="space-y-3">
                                    <div>
                                        <p className="text-xs text-muted-foreground">交换内存 (Swap)</p>
                                        <p className={`text-lg font-semibold tabular-nums ${data.system.swapUsed > 0 ? 'text-orange-500' : 'text-muted-foreground'}`}>
                                            {formatBytes(data.system.swapUsed)}
                                        </p>
                                        <p className="text-[10px] text-muted-foreground tabular-nums">
                                            / {formatBytes(data.system.swapTotal)}
                                        </p>
                                    </div>
                                    <div>
                                        <p className="text-xs text-muted-foreground">物理内存总量</p>
                                        <p className="text-lg font-semibold tabular-nums">
                                            {formatBytes(data.system.total)}
                                        </p>
                                    </div>
                                </div>
                            </div>
                        </CardContent>
                    </Card>

                    {/* AI Agent 实时排查轨迹（运行中展示） */}
                    {aiLoading && aiTrace.length > 0 && (
                        <Card className="shrink-0 border-violet-500/25 bg-gradient-to-br from-violet-500/[0.04] via-card to-card">
                            <CardHeader className="pb-2">
                                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                                    <Loader2 className="h-4 w-4 animate-spin text-violet-500" />
                                    AI 正在自主排查内存线索...
                                </CardTitle>
                            </CardHeader>
                            <CardContent className="space-y-1.5 text-xs">
                                {aiTrace.map((step) => (
                                    <div key={step.id} className="flex items-start gap-2">
                                        {step.status === 'running' ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin text-violet-500 mt-0.5 shrink-0" />
                                        ) : step.status === 'error' ? (
                                            <XCircle className="h-3.5 w-3.5 text-rose-500 mt-0.5 shrink-0" />
                                        ) : (
                                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 mt-0.5 shrink-0" />
                                        )}
                                        <div className="min-w-0">
                                            <span className="text-foreground/90 font-medium">{step.title}</span>
                                            {step.detail && (
                                                <span className="text-muted-foreground ml-1.5">{step.detail}</span>
                                            )}
                                        </div>
                                    </div>
                                ))}
                            </CardContent>
                        </Card>
                    )}

                    {/* AI 诊断错误提示 */}
                    {aiError && (
                        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300 flex items-center justify-between gap-2 shrink-0">
                            <div className="flex items-center gap-2">
                                <AlertTriangle className="h-4 w-4 shrink-0" />
                                <span>AI 诊断失败：{aiError}</span>
                            </div>
                            <button onClick={() => setAiError(null)} className="opacity-70 hover:opacity-100">
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    )}

                    {/* AI 内存诊断可执行结论卡片 */}
                    {aiDiagnosis && !aiLoading && (
                        <Card className="shrink-0 border-violet-500/25 bg-gradient-to-br from-violet-500/[0.04] via-card to-card">
                            <CardHeader className="pb-2.5 flex flex-row items-center justify-between space-y-0 gap-2">
                                <div className="flex items-center gap-2 flex-wrap">
                                    <Sparkles className="h-4 w-4 text-violet-500 shrink-0" />
                                    <CardTitle className="text-sm font-semibold">AI 内存排查结论</CardTitle>
                                    <Badge
                                        variant="outline"
                                        className={`text-[10px] font-normal ${
                                            aiDiagnosis.level === 'warning'
                                                ? 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                                : aiDiagnosis.level === 'attention'
                                                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                                                    : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                        }`}
                                    >
                                        {aiDiagnosis.level === 'warning'
                                            ? '建议清理'
                                            : aiDiagnosis.level === 'attention'
                                                ? '有可释放空间'
                                                : '状态良好'}
                                    </Badge>
                                    {aiDiagnosis.estimatedReclaimText && (
                                        <Badge
                                            variant="secondary"
                                            className="text-[10px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20"
                                        >
                                            {aiDiagnosis.estimatedReclaimText}
                                        </Badge>
                                    )}
                                    <span className="text-[11px] text-muted-foreground tabular-nums">
                                        {aiDiagnosis.generatedAt}
                                    </span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                    {aiDiagnosis.trace.length > 0 && (
                                        <Button
                                            variant="ghost"
                                            size="sm"
                                            className="h-7 px-2 text-[11px] text-muted-foreground"
                                            onClick={() => setShowTrace((v) => !v)}
                                        >
                                            {showTrace ? '收起轨迹' : `排查轨迹 (${aiDiagnosis.trace.length}步)`}
                                        </Button>
                                    )}
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="h-7 w-7 text-muted-foreground"
                                        onClick={() => setAiDiagnosis(null)}
                                        title="收起诊断卡片"
                                    >
                                        <X className="h-3.5 w-3.5" />
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent className="space-y-3 text-xs">
                                <p className="text-sm font-medium text-foreground leading-relaxed">
                                    {aiDiagnosis.verdict}
                                </p>

                                {/* 可折叠排查轨迹 */}
                                {showTrace && aiDiagnosis.trace.length > 0 && (
                                    <div className="rounded-lg bg-muted/40 border border-border/60 p-2.5 space-y-1">
                                        {aiDiagnosis.trace.map((step) => (
                                            <div key={step.id} className="flex items-start gap-2 text-[11px]">
                                                <CheckCircle2 className="h-3 w-3 text-emerald-500 mt-0.5 shrink-0" />
                                                <div className="min-w-0">
                                                    <span className="text-foreground/85">{step.title}</span>
                                                    {step.detail && (
                                                        <span className="text-muted-foreground ml-1.5">· {step.detail}</span>
                                                    )}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {aiActionFeedback && (
                                    <div
                                        className={`rounded-lg border px-3 py-2 text-xs flex items-center justify-between gap-2 ${
                                            aiActionFeedback.kind === 'ok'
                                                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                                                : 'border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400'
                                        }`}
                                    >
                                        <span>{aiActionFeedback.text}</span>
                                        <button onClick={() => setAiActionFeedback(null)} className="opacity-70 hover:opacity-100">
                                            <X className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                )}

                                {aiDiagnosis.rawText ? (
                                    <div className="whitespace-pre-wrap text-muted-foreground leading-relaxed">
                                        {aiDiagnosis.rawText}
                                    </div>
                                ) : aiDiagnosis.items.length > 0 ? (
                                    <div className="space-y-2">
                                        {aiDiagnosis.items.map((item) => {
                                            const matchedApp = data.apps.find((a) => a.name === item.appName)
                                            return (
                                                <div
                                                    key={item.id}
                                                    className="rounded-lg bg-background/75 border border-border/70 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                                                >
                                                    <div className="space-y-1.5 min-w-0 flex-1">
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            <span
                                                                className={`w-2 h-2 rounded-full shrink-0 ${
                                                                    item.severity === 'high'
                                                                        ? 'bg-rose-500'
                                                                        : item.severity === 'medium'
                                                                            ? 'bg-amber-500'
                                                                            : 'bg-sky-500'
                                                                }`}
                                                            />
                                                            <span className="font-semibold text-foreground text-xs">
                                                                {item.title}
                                                            </span>
                                                            {item.pid && (
                                                                <span className="font-mono text-[10px] text-muted-foreground">
                                                                    #{item.pid}
                                                                </span>
                                                            )}
                                                            {item.reclaimLabel && (
                                                                <span className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-semibold text-[10px] tabular-nums">
                                                                    {item.reclaimLabel}
                                                                </span>
                                                            )}
                                                        </div>
                                                        <p className="text-muted-foreground leading-relaxed">
                                                            {item.reason}
                                                        </p>
                                                        {item.evidenceTags.length > 0 && (
                                                            <div className="flex flex-wrap gap-1">
                                                                {item.evidenceTags.map((tag, i) => (
                                                                    <span
                                                                        key={i}
                                                                        className="px-1.5 py-0.5 rounded bg-muted text-muted-foreground text-[10px] font-mono"
                                                                    >
                                                                        {tag}
                                                                    </span>
                                                                ))}
                                                            </div>
                                                        )}
                                                    </div>

                                                    <div className="flex items-center gap-1.5 shrink-0">
                                                        {item.actionType === 'kill' && item.pid ? (
                                                            <>
                                                                <Button
                                                                    size="sm"
                                                                    variant="outline"
                                                                    className="h-7 px-2.5 text-xs border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 gap-1"
                                                                    onClick={() => void handleAiOpenKill(item)}
                                                                >
                                                                    <Power className="h-3 w-3" />
                                                                    结束进程
                                                                </Button>
                                                                {matchedApp && (
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-7 px-2 text-xs text-muted-foreground"
                                                                        onClick={() => setSelectedApp(matchedApp)}
                                                                    >
                                                                        详情
                                                                    </Button>
                                                                )}
                                                            </>
                                                        ) : item.actionType === 'copy_pid' && item.pid ? (
                                                            <>
                                                                <Button
                                                                    size="sm"
                                                                    variant="outline"
                                                                    className="h-7 px-2.5 text-xs gap-1"
                                                                    onClick={() => void handleAiCopyPid(item.pid!)}
                                                                >
                                                                    {aiCopiedPid === item.pid ? (
                                                                        <>
                                                                            <Check className="h-3 w-3 text-emerald-500" />
                                                                            已复制
                                                                        </>
                                                                    ) : (
                                                                        <>
                                                                            <Copy className="h-3 w-3" />
                                                                            复制 PID
                                                                        </>
                                                                    )}
                                                                </Button>
                                                                {matchedApp && (
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-7 px-2 text-xs text-muted-foreground"
                                                                        onClick={() => setSelectedApp(matchedApp)}
                                                                    >
                                                                        详情
                                                                    </Button>
                                                                )}
                                                            </>
                                                        ) : matchedApp ? (
                                                            <Button
                                                                size="sm"
                                                                variant="outline"
                                                                className="h-7 px-2.5 text-xs"
                                                                onClick={() => setSelectedApp(matchedApp)}
                                                            >
                                                                查看进程
                                                            </Button>
                                                        ) : null}
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                ) : null}

                                {aiDiagnosis.keepNote && (
                                    <p className="text-[11px] text-muted-foreground pt-1 border-t border-border/50">
                                        {aiDiagnosis.keepNote}
                                    </p>
                                )}
                            </CardContent>
                        </Card>
                    )}

                    {/* Treemap 可视化 */}
                    <Card className="flex-shrink-0">
                        <CardHeader className="pb-2">
                            <CardTitle className="text-base flex items-center gap-2">
                                <LayoutGrid className="h-4 w-4 text-primary" />
                                内存占用可视化
                                <span className="text-xs font-normal text-muted-foreground">
                                    (Top 10 应用，已自动合并 Helper 与子进程，点击查看详情)
                                </span>
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="h-[300px] w-full rounded-lg overflow-hidden bg-background/50">
                                <ResponsiveContainer width="100%" height="100%">
                                    <Treemap
                                        data={treemapData}
                                        dataKey="size"
                                        aspectRatio={4 / 3}
                                        stroke="rgba(0,0,0,0.3)"
                                        content={<TreemapContent x={0} y={0} width={0} height={0} name="" formatted="" fill="" />}
                                    >
                                        <Tooltip content={<CustomTooltip />} />
                                    </Treemap>
                                </ResponsiveContainer>
                            </div>
                            {/* 图例 */}
                            <div className="mt-3 flex items-center justify-center gap-2">
                                <Info className="h-3.5 w-3.5 text-muted-foreground" />
                                <span className="text-xs text-muted-foreground">
                                    面积越大表示真实物理内存占用（phys_footprint）越高
                                </span>
                            </div>
                        </CardContent>
                    </Card>

                    {/* 应用列表 */}
                    <Card className="shrink-0">
                        <CardHeader className="pb-2 flex flex-row items-center justify-between space-y-0">
                            <CardTitle className="text-base flex items-center gap-2">
                                <List className="h-4 w-4 text-primary" />
                                详细列表
                                <span className="text-xs font-normal text-muted-foreground">
                                    (共 {data.apps.length} 组应用，点击展开查看子进程)
                                </span>
                            </CardTitle>
                            {data.apps.length > 25 && (
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    className="h-7 text-xs text-muted-foreground"
                                    onClick={() => setShowAllApps((v) => !v)}
                                >
                                    {showAllApps ? '仅看 Top 25' : `展开全部 (${data.apps.length})`}
                                </Button>
                            )}
                        </CardHeader>
                        <CardContent className="p-0">
                            <div>
                                {visibleApps.map((app, index) => (
                                    <AppItem
                                        key={app.name}
                                        app={app}
                                        index={index}
                                        colorIndex={index}
                                        isExpanded={expandedApps.has(app.name)}
                                        onToggle={() => toggleExpanded(app.name)}
                                        onInspect={() => setSelectedApp(app)}
                                    />
                                ))}
                            </div>
                        </CardContent>
                    </Card>
                </div>
            )}

            {/* 应用详情弹窗 */}
            <AppDetailPanel
                app={selectedApp}
                onClose={() => setSelectedApp(null)}
                onProcessKilled={async (appName) => {
                    await scanMemory(appName)
                }}
            />

            {/* AI 建议卡直接触发的二次确认结束进程弹窗 */}
            <KillConfirmModal
                target={aiKillTarget}
                killing={aiKilling}
                onCancel={() => setAiKillTarget(null)}
                onConfirm={(pid, force) => void handleAiConfirmKill(pid, force)}
            />
        </div>
    )
}
