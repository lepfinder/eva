/**
 * 时间审计页面
 * 展示今日应用使用时间统计
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { getActiveAiConfig } from '@/components/AiProviderSettings'
import { RefreshCw, Clock, Monitor, TrendingUp, Sparkles, FolderOpen, FileText, CalendarDays, SearchX, Play, List, EyeOff, ChevronRight, Calendar, ChevronLeft, Code2, Terminal, BookOpen, MessageSquare, PenLine, Palette, Gamepad2, Zap, Globe, Minus, Pause, Moon, Pin, HelpCircle, Receipt, Coffee, Tag, X, Check, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip, Legend } from 'recharts'
import { Slider } from '@/components/ui/slider'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { TimeCapsule } from '@/components/TimeCapsule'
import { TimeReceipt } from '@/components/TimeReceipt'
import { ProductivityHeatmap } from '@/components/ProductivityHeatmap'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useVirtualizer } from '@tanstack/react-virtual'
import { DateNavigator } from '@/components/ui/date-picker'
import { AppCategoryManagerModal } from '@/components/AppCategoryManagerModal'

// 类型定义
interface ActivityLog {
    id: string
    appName: string
    windowTitle: string
    startTime: number
    endTime: number
    duration: number
    category?: string
    projectName?: string
    tags?: string[]
    classified?: boolean
    remark?: string
}

interface AppStat {
    appName: string
    totalDuration: number
    percentage: number
}

interface CategoryStat {
    category: string
    totalDuration: number
    percentage: number
}

interface ProjectStat {
    projectName: string
    totalDuration: number
    percentage: number
}

// 颜色配置
const COLORS = [
    '#8b5cf6', // violet
    '#3b82f6', // blue
    '#10b981', // emerald
    '#f59e0b', // amber
    '#ef4444', // red
    '#ec4899', // pink
    '#06b6d4', // cyan
    '#84cc16', // lime
    '#6366f1', // indigo
    '#f97316', // orange
]

// 类别配置
const CATEGORY_CONFIG: Record<string, { name: string; icon: string; IconComponent: LucideIcon; color: string }> = {
    development:   { name: '开发',  icon: '💻', IconComponent: Code2,        color: '#8b5cf6' },
    operations:    { name: '运维',  icon: '🚀', IconComponent: Terminal,      color: '#ea580c' },
    research:      { name: '调研',  icon: '📚', IconComponent: BookOpen,      color: '#3b82f6' },
    communication: { name: '沟通',  icon: '💬', IconComponent: MessageSquare, color: '#10b981' },
    writing:       { name: '写作',  icon: '✏️', IconComponent: PenLine,       color: '#ec4899' },
    design:        { name: '设计',  icon: '🎨', IconComponent: Palette,       color: '#f43f5e' },
    entertainment: { name: '娱乐',  icon: '🎮', IconComponent: Gamepad2,      color: '#f59e0b' },
    productivity:  { name: '效率',  icon: '📝', IconComponent: Zap,           color: '#6366f1' },
    browsing:      { name: '浏览',  icon: '🌐', IconComponent: Globe,         color: '#06b6d4' },
    distracted:    { name: '走神',  icon: '😶', IconComponent: Minus,         color: '#64748b' },
    system:        { name: '系统',  icon: '⏸️', IconComponent: Pause,         color: '#9ca3af' },
    away:          { name: '工间离席', icon: '☕️', IconComponent: Coffee,        color: '#f59e0b' },
    offline:       { name: '离线',  icon: '🌙', IconComponent: Moon,          color: '#6b7280' },
    other:         { name: '其他',  icon: '📌', IconComponent: Pin,           color: '#94a3b8' },
    unclassified:  { name: '未分类', icon: '❓', IconComponent: HelpCircle,   color: '#cbd5e1' },
}

// 获取应用的颜色（如果未分类，根据名称生成固定颜色）
const getAppColor = (appName: string, category?: string) => {
    if (category && category !== 'unclassified' && CATEGORY_CONFIG[category]) {
        return CATEGORY_CONFIG[category].color
    }

    // 确定性颜色生成
    let hash = 0
    for (let i = 0; i < appName.length; i++) {
        hash = appName.charCodeAt(i) + ((hash << 5) - hash)
    }

    // 使用 HSL 以获得更和谐、高饱和度的颜色
    const h = Math.abs(hash % 360)
    return `hsl(${h}, 65%, 45%)`
}

// 格式化时长
function formatDuration(seconds: number): string {
    if (seconds < 60) return `${seconds}秒`
    if (seconds < 3600) return `${Math.floor(seconds / 60)}分钟`
    const hours = Math.floor(seconds / 3600)
    const mins = Math.floor((seconds % 3600) / 60)
    return mins > 0 ? `${hours}小时${mins}分钟` : `${hours}小时`
}

// 格式化时间
function formatTime(timestamp: number): string {
    return new Date(timestamp).toLocaleTimeString('zh-CN', {
        hour: '2-digit',
        minute: '2-digit'
    })
}

// 自定义 Tooltip
function CustomTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: AppStat }> }) {
    if (!active || !payload || !payload.length) return null
    const data = payload[0].payload
    return (
        <div className="bg-white dark:bg-zinc-900 border rounded-lg shadow-lg p-3">
            <p className="font-medium">{data.appName}</p>
            <p className="text-sm text-zinc-500">{formatDuration(data.totalDuration)}</p>
            <p className="text-sm text-zinc-500">{data.percentage}%</p>
        </div>
    )
}

// 单个活动记录项组件 (支持懒加载缩略图)
const ActivityLogItem = ({ log, visualRecallEnabled }: { log: ActivityLog; visualRecallEnabled: boolean }) => {
    const [thumbnail, setThumbnail] = useState<string | null>(null)
    const [loaded, setLoaded] = useState(false)
    const [isVisible, setIsVisible] = useState(false)
    const ref = useRef<HTMLDivElement>(null)

    const config = log.category ? CATEGORY_CONFIG[log.category] : CATEGORY_CONFIG.unclassified
    const color = getAppColor(log.appName, log.category)

    useEffect(() => {
        if (!ref.current) return
        const observer = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting) {
                setIsVisible(true)
                observer.disconnect()
            }
        })
        observer.observe(ref.current)
        return () => observer.disconnect()
    }, [])

    useEffect(() => {
        if (isVisible && visualRecallEnabled && !loaded && window.api.visualRecall) {
            window.api.visualRecall.searchSnapshots({
                startTime: log.startTime - 2000,
                endTime: log.endTime + 2000,
                limit: 1
            }).then(res => {
                if (res.snapshots && res.snapshots.length > 0 && res.snapshots[0].imageUrl) {
                    setThumbnail(res.snapshots[0].imageUrl)
                }
            }).catch(console.error).finally(() => setLoaded(true))
        }
    }, [isVisible, visualRecallEnabled, loaded, log])

    return (
        <div
            ref={ref}
            className="flex items-center gap-3 p-2 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors group relative"
        >
            {/* 时间 & 缩略图区域 */}
            <div className="flex items-center gap-3 shrink-0 w-24">
                <div className="w-10 h-7 rounded border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-900 overflow-hidden shrink-0 flex items-center justify-center relative">
                    {thumbnail ? (
                        <img src={thumbnail} className="w-full h-full object-cover" alt="" />
                    ) : (
                        <div
                            className="w-full h-full flex items-center justify-center"
                            style={{ backgroundColor: (config?.color ?? '#94a3b8') + '20', color: config?.color ?? '#94a3b8' }}
                        >
                            {config?.IconComponent
                                ? <config.IconComponent className="h-3 w-3" />
                                : <Monitor className="h-3 w-3" />
                            }
                        </div>
                    )}
                </div>
                <div className="text-xs text-zinc-500 font-mono">
                    {formatTime(log.startTime)}
                </div>
            </div>

            <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-medium truncate max-w-[180px] text-sm">{log.appName}</p>
                    {log.projectName && (
                        <span className="px-1.5 py-0.5 rounded bg-primary/10 text-primary text-[10px] font-bold shrink-0 border border-primary/20">
                            {log.projectName}
                        </span>
                    )}
                    {log.category && log.category !== 'unclassified' && (
                        <span
                            className="px-1.5 py-0.5 rounded text-[10px] font-bold shrink-0 text-white"
                            style={{ backgroundColor: color }}
                        >
                            {config?.name || '其他'}
                        </span>
                    )}
                </div>
                <p className="text-xs text-zinc-400 dark:text-zinc-500 truncate mt-0.5 pr-2">{log.windowTitle}</p>
            </div>
            <div className="text-xs text-zinc-500 shrink-0 tabular-nums bg-zinc-100 dark:bg-zinc-800 px-1.5 py-0.5 rounded">
                {formatDuration(log.duration)}
            </div>
        </div>
    )
}

// 虚拟化活动表格组件 - 只渲染可见行，大幅提升性能
interface VirtualizedActivityTableProps {
    logs: ActivityLog[]
    remarkEdits: Record<string, string>
    setRemarkEdits: React.Dispatch<React.SetStateAction<Record<string, string>>>
    setLogs: React.Dispatch<React.SetStateAction<ActivityLog[]>>
    formatDuration: (seconds: number) => string
}

function VirtualizedActivityTable({ logs, remarkEdits, setRemarkEdits, setLogs, formatDuration }: VirtualizedActivityTableProps) {
    const parentRef = useRef<HTMLDivElement>(null)

    const rowVirtualizer = useVirtualizer({
        count: logs.length,
        getScrollElement: () => parentRef.current,
        estimateSize: () => 44, // 预估行高 44px
        overscan: 10 // 额外渲染 10 行缓冲
    })

    return (
        <div ref={parentRef} className="flex-1 overflow-auto p-4">
            <table className="w-full text-sm">
                <thead className="sticky top-0 bg-white dark:bg-zinc-900 z-10">
                    <tr className="border-b text-left text-zinc-500">
                        <th className="py-2 px-2 w-[100px]">时间</th>
                        <th className="py-2 px-2 w-[120px]">应用</th>
                        <th className="py-2 px-2">窗口标题</th>
                        <th className="py-2 px-2 w-[60px]">时长</th>
                        <th className="py-2 px-2 w-[80px]">类别</th>
                        <th className="py-2 px-2 w-[200px]">备注</th>
                    </tr>
                </thead>
            </table>
            <div
                style={{
                    height: `${rowVirtualizer.getTotalSize()}px`,
                    width: '100%',
                    position: 'relative',
                }}
            >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const log = logs[virtualRow.index]
                    if (!log) return null

                    const startDate = new Date(log.startTime)
                    const timeStr = `${String(startDate.getHours()).padStart(2, '0')}:${String(startDate.getMinutes()).padStart(2, '0')}`
                    const categoryInfo = CATEGORY_CONFIG[log.category || 'unclassified'] || CATEGORY_CONFIG['other']
                    const remarkValue = remarkEdits[log.id] !== undefined ? remarkEdits[log.id] : (log.remark || '')

                    return (
                        <div
                            key={log.id}
                            style={{
                                position: 'absolute',
                                top: 0,
                                left: 0,
                                width: '100%',
                                height: `${virtualRow.size}px`,
                                transform: `translateY(${virtualRow.start}px)`,
                            }}
                            className="flex items-center border-b border-zinc-100 hover:bg-zinc-50 dark:hover:bg-zinc-800 text-sm"
                        >
                            <div className="py-2 px-2 w-[100px] font-mono text-xs text-zinc-500 shrink-0">{timeStr}</div>
                            <div className="py-2 px-2 w-[120px] truncate shrink-0" title={log.appName}>{log.appName}</div>
                            <div className="py-2 px-2 flex-1 truncate min-w-0" title={log.windowTitle}>{log.windowTitle || '-'}</div>
                            <div className="py-2 px-2 w-[60px] text-xs shrink-0">{formatDuration(log.duration)}</div>
                            <div className="py-2 px-2 w-[80px] shrink-0">
                                <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded" style={{ backgroundColor: `${categoryInfo.color}20`, color: categoryInfo.color }}>
                                    <categoryInfo.IconComponent className="h-3 w-3 shrink-0" />
                                    {categoryInfo.name}
                                </span>
                            </div>
                            <div className="py-2 px-2 w-[200px] shrink-0">
                                <Input
                                    value={remarkValue}
                                    placeholder="添加备注..."
                                    className="h-7 text-xs"
                                    onChange={(e) => setRemarkEdits(prev => ({ ...prev, [log.id]: e.target.value }))}
                                    onBlur={async () => {
                                        if (remarkEdits[log.id] !== undefined && remarkEdits[log.id] !== (log.remark || '')) {
                                            await invoke('activity_update_remark', { id: log.id, remark: remarkEdits[log.id] || null })
                                            setLogs(prev => prev.map(l => l.id === log.id ? { ...l, remark: remarkEdits[log.id] || undefined } : l))
                                        }
                                    }}
                                />
                            </div>
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

interface AwayLabelPopoverProps {
    block: {
        startTime: number
        endTime: number
        duration: number
        category: string
    }
    x: number
    y: number
    initialValue?: string
    existingLabel?: string
    onSelect: (label: string) => void
    onClear?: () => void
    onClose: () => void
}

function AwayLabelPopover({
    block,
    x,
    y,
    initialValue = '',
    existingLabel,
    onSelect,
    onClear,
    onClose,
}: AwayLabelPopoverProps) {
    const QUICK_TAGS = ['午餐', '晚餐', '去卫生间', '咖啡休息', '线下沟通', '开会', '外出', '运动', '小憩', '其他']
    const [selectedTag, setSelectedTag] = useState(existingLabel || '')
    const [inputValue, setInputValue] = useState(initialValue || existingLabel || '')
    const [isSubmitting, setIsSubmitting] = useState(false)

    const panelWidth = 276
    const panelHeight = 260
    const windowWidth = typeof window !== 'undefined' ? window.innerWidth : 1200
    const windowHeight = typeof window !== 'undefined' ? window.innerHeight : 800
    const px = Math.min(x + 12, windowWidth - panelWidth - 12)
    const py = y + 12 + panelHeight > windowHeight
        ? Math.max(12, y - panelHeight - 12)
        : y + 12

    const handleSelectTag = (tag: string) => {
        if (isSubmitting) return
        setSelectedTag(tag)
        setInputValue(tag)
        setIsSubmitting(true)
        // 给出 200ms 的轻快微弹性反馈，让用户清晰看到高亮状态和 Check 图标，然后平滑保存退出
        setTimeout(() => {
            onSelect(tag)
        }, 200)
    }

    const handleConfirm = () => {
        const val = inputValue.trim()
        if (val) {
            onSelect(val)
        }
    }

    return (
        <>
            {/* 点击空白处关闭标记面板 */}
            <div
                className="fixed inset-0 z-[199]"
                onClick={onClose}
            />

            {/* 标记面板浮层 */}
            <div
                className="fixed z-[200] bg-white dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 rounded-xl shadow-2xl p-4 animate-in fade-in zoom-in-95 duration-150"
                style={{ left: px, top: py, width: panelWidth }}
                onClick={(e) => e.stopPropagation()}
            >
                {/* 标题栏 */}
                <div className="flex items-center justify-between mb-2.5">
                    <div className="flex items-center gap-1.5 text-sm font-semibold text-zinc-800 dark:text-zinc-100">
                        <Coffee className="h-4 w-4 text-indigo-500" />
                        标记离席原因
                    </div>
                    <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={onClose}
                        className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 transition-colors p-1 rounded-md hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                {/* 时间区间信息 */}
                <p className="text-[11px] text-zinc-400 mb-3 font-mono">
                    {formatTime(block.startTime)} – {formatTime(block.endTime)}
                    {' · '}{formatDuration(block.duration)}
                </p>

                {/* 快捷标签 */}
                <div className="flex flex-wrap gap-1.5 mb-3.5">
                    {QUICK_TAGS.map(tag => {
                        const isSelected = selectedTag === tag
                        return (
                            <button
                                key={tag}
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => handleSelectTag(tag)}
                                className={`group px-2.5 py-1 rounded-full text-[11px] font-medium border flex items-center gap-1 transition-all duration-150 select-none cursor-pointer active:scale-95 ${
                                    isSelected
                                        ? 'bg-indigo-600 border-indigo-600 text-white shadow-sm scale-105 ring-2 ring-indigo-300/50 dark:ring-indigo-700/50'
                                        : 'bg-zinc-100/90 dark:bg-zinc-800/80 border-zinc-200/80 dark:border-zinc-700/80 text-zinc-600 dark:text-zinc-300 hover:bg-indigo-50 dark:hover:bg-indigo-950/40 hover:text-indigo-600 dark:hover:text-indigo-300 hover:border-indigo-200 dark:hover:border-indigo-800'
                                }`}
                            >
                                {isSelected && (
                                    <Check className="h-3 w-3 animate-in zoom-in-50 duration-150 stroke-[2.5]" />
                                )}
                                {tag}
                            </button>
                        )
                    })}
                </div>

                {/* 自由输入与确认 */}
                <div className="flex gap-1.5">
                    <Input
                        placeholder="自定义原因…"
                        value={inputValue}
                        onChange={(e) => {
                            setInputValue(e.target.value)
                            if (selectedTag && e.target.value !== selectedTag) {
                                setSelectedTag('')
                            }
                        }}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                e.preventDefault()
                                handleConfirm()
                            }
                        }}
                        className="h-8 text-xs flex-1 focus-visible:ring-indigo-500"
                    />
                    <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={handleConfirm}
                        className="px-3 h-8 rounded-md bg-indigo-600 hover:bg-indigo-500 active:scale-95 text-white text-xs font-medium transition-all shadow-xs shrink-0 cursor-pointer"
                    >
                        确认
                    </button>
                </div>

                {/* 清除已有标记 */}
                {existingLabel && onClear && (
                    <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={onClear}
                        className="mt-2.5 w-full text-[11px] text-zinc-400 hover:text-red-500 dark:hover:text-red-400 py-1 transition-colors flex items-center justify-center gap-1 cursor-pointer"
                    >
                        <X className="h-3 w-3" /> 清除此段标记
                    </button>
                )}
            </div>
        </>
    )
}

export function TimeAuditorPage() {
    const [stats, setStats] = useState<AppStat[]>([])
    const [logs, setLogs] = useState<ActivityLog[]>([])
    const [categoryStats, setCategoryStats] = useState<CategoryStat[]>([])
    const [projectStats, setProjectStats] = useState<ProjectStat[]>([])
    const [totalDuration, setTotalDuration] = useState(0)
    const [loading, setLoading] = useState(true)
    const [totalCount, setTotalCount] = useState(0)
    const [classifying, setClassifying] = useState(false)
    const [summary, setSummary] = useState<string>('')
    const [generatingSummary, setGeneratingSummary] = useState(false)
    const [hoveredBlock, setHoveredBlock] = useState<any>(null)
    const [hoverPos, setHoverPos] = useState({ x: 0, y: 0 })
    const [hoverThumbnail, setHoverThumbnail] = useState<string | null>(null)
    const [loadingThumbnail, setLoadingThumbnail] = useState(false)
    const [viewRange, setViewRange] = useState<[number, number]>([0, 100])

    // 工间离席标记：key 为 startTime，value 为用户标注的原因
    const [awayLabelMap, setAwayLabelMap] = useState<Record<number, string>>({})
    // 当前打开的标记面板
    const [awayLabelPanel, setAwayLabelPanel] = useState<{
        block: {
            startTime: number
            endTime: number
            duration: number
            category: string
            appName: string
            windowTitle: string
            isGap: boolean
        } | null
        x: number
        y: number
        inputValue: string
    } | null>(null)

    // Time Capsule 状态
    const [showTimeCapsule, setShowTimeCapsule] = useState(false)
    // 时间小票状态
    const [showReceipt, setShowReceipt] = useState(false)
    // All Activities Dialog
    const [showAllActivities, setShowAllActivities] = useState(false)
    const [remarkEdits, setRemarkEdits] = useState<Record<string, string>>({})
    const [activityFilter, setActivityFilter] = useState('')
    const [categoryFilter, setCategoryFilter] = useState<string>('all')
    const [categoryManagerOpen, setCategoryManagerOpen] = useState(false)

    // 视觉回溯状态
    const [visualRecallEnabled, setVisualRecallEnabled] = useState(false)


    // 加载视觉回溯配置
    useEffect(() => {
        if (window.api.visualRecall) {
            window.api.visualRecall.getConfig().then(config => {
                setVisualRecallEnabled(config.enabled)
            })
        }
    }, [])



    // Filtered logs for dialog
    const filteredLogs = useMemo(() => {
        let result = logs
        // Category filter
        if (categoryFilter !== 'all') {
            result = result.filter(l => (l.category || 'unclassified') === categoryFilter)
        }
        // Text filter
        if (activityFilter.trim()) {
            const keyword = activityFilter.toLowerCase()
            result = result.filter(l =>
                l.appName.toLowerCase().includes(keyword) ||
                (l.windowTitle || '').toLowerCase().includes(keyword)
            )
        }
        return result
    }, [logs, activityFilter, categoryFilter])

    // 日期选择 (YYYY-MM-DD)
    const [selectedDate, setSelectedDate] = useState<string>(() => {
        const now = new Date()
        return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    })

    // 加载数据
    const loadData = useCallback(async () => {
        try {
            setLoading(true)

            const [statsData, logsData, total, catStats, projStats, count] = await Promise.all([
                invoke<AppStat[]>('activity_get_today_stats', { date: selectedDate }),
                invoke<ActivityLog[]>('activity_get_today_logs', { date: selectedDate }),
                invoke<number>('activity_get_today_total_duration', { date: selectedDate }),
                invoke<CategoryStat[]>('activity_get_stats_by_category', { date: selectedDate }),
                invoke<ProjectStat[]>('activity_get_stats_by_project', { date: selectedDate }),
                invoke<number>('activity_get_today_logs_count', { date: selectedDate })
            ])
            setStats(statsData)
            setLogs(logsData)
            setTotalDuration(total)
            setCategoryStats(catStats)
            setProjectStats(projStats)
            setTotalCount(count)
        } catch (error) {
            console.error('Failed to load activity data:', error)
        } finally {
            setLoading(false)
        }
    }, [selectedDate])

    // 加载日报总结
    useEffect(() => {
        async function loadSummary() {
            setSummary('')
            if (!selectedDate) return
            try {
                const saved = await invoke<{ content: string; model?: string; createdAt: number } | null>('activity_get_daily_summary', { date: selectedDate })
                if (saved) {
                    setSummary(saved.content)
                }
            } catch (e) {
                console.error('Failed to load daily summary:', e)
            }
        }
        loadSummary()
    }, [selectedDate])

    // AI 分类
    const handleClassify = useCallback(async () => {
        try {
            setClassifying(true)

            // Step 1: 静态规则快速分类
            const staticCount = await invoke<number>('activity_classify_now')
            console.log(`[classify] static rules: ${staticCount}`)

            // Step 2: 取仍未分类的条目，交给 AI
            const aiCfg = getActiveAiConfig()
            if (aiCfg) {
                type UnclassifiedItem = { id: string; appName: string; windowTitle: string }
                const unclassified = await invoke<UnclassifiedItem[]>('activity_get_unclassified_batch', { limit: 200 })

                if (unclassified.length > 0) {
                    const categories = [
                        'development', 'operations', 'research', 'communication',
                        'writing', 'design', 'entertainment', 'productivity',
                        'browsing', 'distracted', 'system', 'other'
                    ]

                    // 每批最多 30 条，避免超 token
                    const BATCH = 30
                    const allResults: Array<{ appName: string; windowTitle: string; category: string; projectName?: string }> = []

                    for (let i = 0; i < unclassified.length; i += BATCH) {
                        const batch = unclassified.slice(i, i + BATCH)
                        const lines = batch.map((u, idx) =>
                            `${idx + 1}. app="${u.appName}" title="${u.windowTitle}"`
                        ).join('\n')

                        const prompt = `You are classifying computer activities. For each entry below, return ONLY a JSON array (no explanation).
Each element: {"app":"<app_name>","title":"<window_title>","category":"<one of: ${categories.join('|')}>","project":"<project name or null>"}
"project" should be the extracted project/repo name from the window title if obvious (e.g., "my-app" from "my-app — VS Code"), otherwise null.

Entries:
${lines}`

                        try {
                            const data = await window.api.ai.chatCompletion({
                                baseUrl: aiCfg.config.baseUrl,
                                apiKey: aiCfg.config.apiKey,
                                model: aiCfg.config.model,
                                messages: [{ role: 'user', content: prompt }],
                                maxTokens: 4096,
                                temperature: 0,
                                source: 'time-auditor',
                            })
                            const text: string = data.choices?.[0]?.message?.content || ''
                            // Extract JSON array from response (may have markdown fences)
                            const match = text.match(/\[[\s\S]*\]/)
                            if (match) {
                                const parsed = JSON.parse(match[0]) as Array<{ app: string; title: string; category: string; project?: string | null }>
                                for (const item of parsed) {
                                    allResults.push({
                                        appName: item.app,
                                        windowTitle: item.title,
                                        category: item.category || 'other',
                                        projectName: item.project || undefined,
                                    })
                                }
                            }
                        } catch (batchErr) {
                            console.error('[classify] AI batch failed', batchErr)
                        }
                    }

                    if (allResults.length > 0) {
                        const aiCount = await invoke<number>('activity_apply_ai_classification', { results: allResults })
                        console.log(`[classify] AI classified: ${aiCount}`)
                    }
                }
            }

            await loadData()
        } catch (error) {
            console.error('Failed to classify:', error)
        } finally {
            setClassifying(false)
        }
    }, [loadData])

    // 时间轴数据处理：分析真实活动与空白时段（工间离席 Away 与 离线休眠 Offline）
    const { timelineData, awayStats } = useMemo(() => {
        if (logs.length === 0) {
            return {
                timelineData: [],
                awayStats: { totalDuration: 0, count: 0 }
            }
        }

        // 按时间正序排列
        const sortedLogs = [...logs].sort((a, b) => a.startTime - b.startTime)

        // 真实屏幕活动块
        const activeBlocks = sortedLogs.map(log => ({
            startTime: log.startTime,
            endTime: log.endTime,
            category: log.category || 'unclassified',
            appName: log.appName,
            windowTitle: log.windowTitle,
            duration: log.duration,
            isGap: false as const
        }))

        // 计算当天的时段界限
        const dayStartMs = new Date(selectedDate + 'T00:00:00').getTime()
        const dayEndMs = dayStartMs + 24 * 3600 * 1000
        const now = Date.now()
        const isToday = new Date().toDateString() === new Date(selectedDate + 'T00:00:00').toDateString()
        const effectiveEndMs = isToday ? Math.min(now, dayEndMs) : dayEndMs

        const gapBlocks: Array<{
            startTime: number
            endTime: number
            category: 'away' | 'offline'
            appName: string
            windowTitle: string
            duration: number
            isGap: true
        }> = []

        let awayDurationSum = 0
        let awayCount = 0

        // 辅助分类函数：根据 gap 的时段与长度判定是工间离席还是离线休眠
        const classifyGap = (gapStart: number, gapEnd: number) => {
            const durationSec = Math.round((gapEnd - gapStart) / 1000)
            if (durationSec < 600) return null // 小于10分钟忽略

            const startHour = new Date(gapStart).getHours()
            const endHour = new Date(gapEnd).getHours()

            // 1. 夜间睡眠判定：跨越凌晨（如 23:00~07:00）且持续超过 1 小时
            const isNight = (startHour >= 23 || startHour < 6) && (endHour <= 9 || gapEnd - gapStart > 4 * 3600 * 1000)
            if (isNight && durationSec >= 3600) {
                return {
                    category: 'offline' as const,
                    appName: '设备离线',
                    windowTitle: '夜间睡眠 / 休眠'
                }
            }

            // 2. 超长离线（持续超过 3.5 小时）判定为离线/外出未开机
            if (durationSec > 3.5 * 3600) {
                return {
                    category: 'offline' as const,
                    appName: '设备离线',
                    windowTitle: '长时离线 / 未使用'
                }
            }

            // 3. 下班后离线判定：20:00 后开始超过 1 小时，或 19:00 后开始超过 2 小时
            // 这类场景是下班回家/睡觉，不应归为"工间离席"
            const isAfterWork =
                (startHour >= 20 && durationSec >= 3600) ||
                (startHour >= 19 && durationSec >= 2 * 3600)
            if (isAfterWork) {
                return {
                    category: 'offline' as const,
                    appName: '设备离线',
                    windowTitle: '下班离线 / 休息'
                }
            }

            // 4. 正常工间离席（10分钟 ~ 阈值以内的白天/晚间空白）
            let title = '息屏 / 离开工位'
            if (startHour >= 11 && startHour <= 13) {
                title = '午间用餐 / 休息'
            } else if (startHour >= 17 && startHour <= 19) {
                title = '傍晚用餐 / 休息'
            }

            return {
                category: 'away' as const,
                appName: '工间离席',
                windowTitle: title
            }
        }

        // 1. 检查当天第一个活动之前的空白
        const firstLogStart = sortedLogs[0].startTime
        if (firstLogStart > dayStartMs + 10 * 60 * 1000) {
            const dur = Math.round((firstLogStart - dayStartMs) / 1000)
            gapBlocks.push({
                startTime: dayStartMs,
                endTime: firstLogStart,
                category: 'offline',
                appName: '设备离线',
                windowTitle: '开机前离线 / 休眠',
                duration: dur,
                isGap: true
            })
        }

        // 2. 检查活动与活动之间的空白 (gaps)
        let curEnd = sortedLogs[0].endTime
        for (let i = 1; i < sortedLogs.length; i++) {
            const nextLog = sortedLogs[i]
            if (nextLog.startTime > curEnd + 10 * 60 * 1000) {
                const classification = classifyGap(curEnd, nextLog.startTime)
                if (classification) {
                    const dur = Math.round((nextLog.startTime - curEnd) / 1000)
                    gapBlocks.push({
                        startTime: curEnd,
                        endTime: nextLog.startTime,
                        category: classification.category,
                        appName: classification.appName,
                        windowTitle: classification.windowTitle,
                        duration: dur,
                        isGap: true
                    })

                    if (classification.category === 'away') {
                        awayDurationSum += dur
                        awayCount += 1
                    }
                }
            }
            if (nextLog.endTime > curEnd) {
                curEnd = nextLog.endTime
            }
        }

        // 3. 检查最后一个活动到当天界限的空白
        if (effectiveEndMs > curEnd + 10 * 60 * 1000) {
            const classification = classifyGap(curEnd, effectiveEndMs)
            const dur = Math.round((effectiveEndMs - curEnd) / 1000)
            if (classification) {
                gapBlocks.push({
                    startTime: curEnd,
                    endTime: effectiveEndMs,
                    category: classification.category,
                    appName: classification.appName,
                    windowTitle: isToday ? `${classification.windowTitle} (进行中)` : classification.windowTitle,
                    duration: dur,
                    isGap: true
                })

                if (classification.category === 'away') {
                    awayDurationSum += dur
                    awayCount += 1
                }
            } else {
                gapBlocks.push({
                    startTime: curEnd,
                    endTime: effectiveEndMs,
                    category: 'offline',
                    appName: '设备离线',
                    windowTitle: isToday ? '当前离线' : '下班离线',
                    duration: dur,
                    isGap: true
                })
            }
        }

        // 合并所有时间块并按起始时间排序
        const allBlocks = [...activeBlocks, ...gapBlocks].sort((a, b) => a.startTime - b.startTime)

        return {
            timelineData: allBlocks,
            awayStats: {
                totalDuration: awayDurationSum,
                count: awayCount
            }
        }
    }, [logs, selectedDate])

    // AI 生成总结
    const handleGenerateSummary = useCallback(async () => {
        try {
            setGeneratingSummary(true)

            // 先从 Rust 拿统计数据
            const rawSummary = await invoke<string>('activity_generate_summary', { date: selectedDate })

            let contextAddon = ''
            if (awayStats.totalDuration > 0) {
                contextAddon = `\n此外，该用户今日工间离席/用餐休息共 ${awayStats.count} 次，总计约 ${formatDuration(awayStats.totalDuration)}。`
            }

            // 检查是否有 AI 配置
            const aiCfg = getActiveAiConfig()
            if (!aiCfg) {
                // 没有配置 AI，直接展示统计数据
                setSummary(rawSummary + contextAddon + '\n\n> 💡 在「设置 → AI 供应商」配置 API Key 后，可获得 AI 智能分析总结。')
                return
            }

            // 用 AI 总结
            const prompt = `以下是我今天（${selectedDate}）的电脑使用活动统计数据：\n\n${rawSummary}${contextAddon}\n\n请根据这些数据，用中文给我一个简洁友好的工作日总结，包括：\n1. 今天主要做了什么\n2. 时间利用与劳逸结合情况（包括屏幕专注时长与工间休息）\n3. 一条具体的改进建议\n保持简短，不超过 150 字。`

            const data = await window.api.ai.chatCompletion({
                baseUrl: aiCfg.config.baseUrl,
                apiKey: aiCfg.config.apiKey,
                model: aiCfg.config.model,
                messages: [{ role: 'user', content: prompt }],
                maxTokens: 2048,
                source: 'time-auditor',
            })

            const aiText = data.choices?.[0]?.message?.content || '（AI 未返回内容）'
            setSummary(`## 📅 ${selectedDate} AI 总结\n\n${aiText}\n\n---\n\n${rawSummary}`)
        } catch (error: any) {
            console.error('Failed to generate summary:', error)
            setSummary(`生成总结失败：${error?.message || error}`)
        } finally {
            setGeneratingSummary(false)
        }
    }, [selectedDate, awayStats])

    // 初始加载
    useEffect(() => {
        loadData()
        // 每分钟刷新一次
        const interval = setInterval(loadData, 60000)
        return () => clearInterval(interval)
    }, [loadData])

    // 计算时间轴范围（显示最早活动到现在的范围，或者固定 0-24即 Today）
    // 为了更直观，我们显示 00:00 到 24:00

    const totalDaySeconds = 24 * 3600

    // 获取应用数量
    const appCount = stats.length

    return (
        <div className="h-full flex flex-col">
            {/* 头部 */}
            <div className="flex-shrink-0 pb-4 border-b border-zinc-200 dark:border-zinc-800">
                <div className="flex items-center justify-between">
                    <div>
                        <h2 className="text-xl font-semibold">时间审计</h2>
                        <p className="text-sm text-zinc-500">追踪你的应用使用时间，了解生产力分布</p>
                    </div>
                    <div className="flex gap-2 items-center">
                        {/* 现代一体化日期导航器 */}
                        <DateNavigator
                            value={selectedDate}
                            onChange={(_, dateStr) => setSelectedDate(dateStr)}
                            maxDate={new Date()}
                        />
                        <div className="w-[1px] h-6 bg-border mx-1"></div>
                        <Button
                            variant="outline"
                            size="icon"
                            onClick={handleClassify}
                            disabled={classifying || loading}
                            title="AI 分类"
                            className="h-9 w-9"
                        >
                            <Sparkles className={`h-4 w-4 ${classifying ? 'animate-pulse' : ''}`} />
                        </Button>
                        <Button
                            variant="outline"
                            size="icon"
                            onClick={loadData}
                            disabled={loading}
                            title="刷新"
                            className="h-9 w-9"
                        >
                            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                        </Button>
                        <Button
                            size="sm"
                            onClick={() => setShowReceipt(true)}
                            className="gap-1.5 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-medium shadow-lg shadow-orange-500/20 h-9"
                        >
                            <Receipt className="h-4 w-4" />
                            时间小票
                        </Button>
                        <Button
                            size="sm"
                            onClick={() => setShowTimeCapsule(true)}
                            className="gap-1 bg-gradient-to-r from-violet-500 to-purple-600 hover:from-violet-600 hover:to-purple-700 text-white shadow-lg shadow-violet-500/30 h-9"
                        >
                            <Play className="h-4 w-4" />
                            时光胶囊
                        </Button>
                    </div>
                </div>
            </div>

            {/* 内容区域 */}
            <div className="flex-1 overflow-auto py-4">
                {/* 统计卡片 */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                    <Card>
                        <CardHeader className="pb-2">
                            <CardTitle className="text-sm font-medium text-zinc-500 flex items-center gap-2">
                                <Clock className="h-4 w-4 text-violet-500" />
                                屏幕活跃时长
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <p className="text-2xl font-bold">{formatDuration(totalDuration)}</p>
                            <p className="text-xs text-zinc-400 mt-1">键盘鼠标操作与前台活跃</p>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader className="pb-2">
                            <CardTitle className="text-sm font-medium text-zinc-500 flex items-center gap-2">
                                <Coffee className="h-4 w-4 text-amber-500" />
                                工间休息 / 离席
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <p className="text-2xl font-bold text-amber-600 dark:text-amber-400">
                                {formatDuration(awayStats.totalDuration)}
                            </p>
                            <p className="text-xs text-zinc-400 mt-1">
                                {awayStats.count > 0 ? `离席 ${awayStats.count} 次 (用餐/活动休息)` : '全天无长离席'}
                            </p>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader className="pb-2">
                            <CardTitle className="text-sm font-medium text-zinc-500 flex items-center gap-2">
                                <Monitor className="h-4 w-4 text-blue-500" />
                                使用应用数
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <p className="text-2xl font-bold">{appCount} 个</p>
                            <p className="text-xs text-zinc-400 mt-1">前台交互应用集合</p>
                        </CardContent>
                    </Card>

                    <Card>
                        <CardHeader className="pb-2">
                            <CardTitle className="text-sm font-medium text-zinc-500 flex items-center gap-2">
                                <TrendingUp className="h-4 w-4 text-emerald-500" />
                                活动记录数
                            </CardTitle>
                        </CardHeader>
                        <CardContent>
                            <p className="text-2xl font-bold">{totalCount} 条</p>
                            <p className="text-xs text-zinc-400 mt-1">窗口焦点切换会话</p>
                        </CardContent>
                    </Card>
                </div>

                {/* 今日活动时间轴（上提为核心视图主角） */}
                <Card className="mb-6">
                    <CardHeader>
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                            <CardTitle className="text-base flex items-center gap-2">
                                <CalendarDays className="h-4 w-4 text-violet-500" />
                                今日活动时间轴
                            </CardTitle>
                            <div className="flex items-center gap-3 text-xs text-zinc-500 font-medium">
                                <span className="flex items-center gap-1.5">
                                    <span className="w-2.5 h-2.5 rounded-sm bg-violet-500" />
                                    屏幕活跃
                                </span>
                                <span className="flex items-center gap-1.5">
                                    <span className="w-2.5 h-2.5 rounded-sm bg-amber-400/30 border border-dashed border-amber-500" />
                                    工间离席 ({formatDuration(awayStats.totalDuration)})
                                </span>
                                <span className="flex items-center gap-1.5">
                                    <span className="w-2.5 h-2.5 rounded-sm bg-zinc-300 dark:bg-zinc-700" />
                                    离线休眠
                                </span>
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="relative space-y-4">
                        {/* 缩放控制器 */}
                        <div className="flex items-center gap-4 bg-zinc-50 dark:bg-zinc-900/50 p-2 rounded-lg border border-dashed">
                            <div className="flex items-center gap-2 text-xs text-zinc-500 min-w-fit">
                                <SearchX className="h-3 w-3" />
                                视图范围
                            </div>
                            <Slider
                                value={viewRange}
                                onValueChange={(val) => setViewRange(val as [number, number])}
                                max={100}
                                step={0.1}
                                minStepsBetweenThumbs={1}
                                className="flex-1"
                            />
                            <div className="flex items-center gap-1">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-7 text-[10px]"
                                    onClick={() => setViewRange([0, 100])}
                                >
                                    重置
                                </Button>
                            </div>
                        </div>

                        {/* 时间轴可视化 */}
                        <div className="relative h-24 w-full bg-zinc-100 dark:bg-zinc-800 rounded-xl overflow-hidden shadow-inner flex items-center px-1">
                            {timelineData.map((block, index) => {
                                const startOfDay = new Date(block.startTime).setHours(0, 0, 0, 0)
                                const relativeStart = (block.startTime - startOfDay) / 1000
                                const originalLeft = (relativeStart / totalDaySeconds) * 100
                                const originalWidth = (block.duration / totalDaySeconds) * 100

                                // 根据 viewRange 重新计算
                                const zoomFactor = 100 / (viewRange[1] - viewRange[0])
                                const left = (originalLeft - viewRange[0]) * zoomFactor
                                const width = originalWidth * zoomFactor

                                // 仅渲染可见区域内的块
                                if (left + width < 0 || left > 100) return null
                                if (width < 0.01) return null // 过滤极小块提高性能

                                const config = CATEGORY_CONFIG[block.category] || CATEGORY_CONFIG.other
                                const color = getAppColor(block.appName, block.category)
                                const isAway = block.category === 'away'
                                const isOffline = block.category === 'offline'
                                const awayLabel = isAway ? awayLabelMap[block.startTime] : undefined

                                return (
                                    <div
                                        key={block.startTime + '-' + index}
                                        className={`absolute top-2 bottom-2 rounded-[2px] transition-all ${
                                            isAway
                                                ? 'z-10 hover:z-50 hover:scale-y-105 cursor-pointer'
                                                : isOffline
                                                ? 'z-0 opacity-40 hover:opacity-80 hover:z-50 cursor-crosshair'
                                                : 'mix-blend-multiply dark:mix-blend-screen hover:z-50 hover:scale-y-110 cursor-crosshair'
                                        }`}
                                        style={{
                                            left: `${left}%`,
                                            width: `${width}%`,
                                            backgroundColor: isAway
                                                ? awayLabel
                                                    ? 'rgba(99, 102, 241, 0.15)'   // 已标注：靛紫柔和底
                                                    : 'rgba(245, 158, 11, 0.22)'   // 未标注：橙色底
                                                : isOffline
                                                ? 'rgba(148, 163, 184, 0.15)'
                                                : color,
                                            backgroundImage: isAway
                                                ? awayLabel
                                                    ? 'repeating-linear-gradient(45deg, rgba(99, 102, 241, 0.2), rgba(99, 102, 241, 0.2) 1.5px, transparent 1.5px, transparent 8px)'  // 已标注：细腻淡紫斜纹
                                                    : 'repeating-linear-gradient(45deg, rgba(245, 158, 11, 0.35), rgba(245, 158, 11, 0.35) 2px, transparent 2px, transparent 6px)'  // 未标注：橙色斜线
                                                : undefined,
                                            border: isAway
                                                ? awayLabel
                                                    ? '1px solid rgba(99, 102, 241, 0.6)'    // 已标注：细实线紫边框
                                                    : '1px dashed rgba(245, 158, 11, 0.6)'    // 未标注：橙色虚线边框
                                                : undefined,
                                            opacity: isOffline ? 0.35 : 0.95,
                                        }}
                                        onClick={(e) => {
                                            if (!isAway) return
                                            e.stopPropagation()
                                            setHoveredBlock(null)
                                            setAwayLabelPanel({
                                                block,
                                                x: e.clientX,
                                                y: e.clientY,
                                                inputValue: awayLabelMap[block.startTime] ?? ''
                                            })
                                        }}
                                        onMouseEnter={(e) => {
                                            setHoveredBlock({ ...block, config, color })
                                            setHoverPos({ x: e.clientX, y: e.clientY })

                                            // 仅对真实屏幕活动块加载缩略图（空白离席/离线不请求快照）
                                            if (!block.isGap && visualRecallEnabled && window.api.visualRecall) {
                                                setLoadingThumbnail(true)
                                                setHoverThumbnail(null)
                                                window.api.visualRecall.searchSnapshots({
                                                    startTime: block.startTime - 5000,
                                                    endTime: block.endTime + 5000,
                                                    limit: 1
                                                }).then(res => {
                                                    if (res.snapshots && res.snapshots.length > 0) {
                                                        const snapshot = res.snapshots[0]
                                                        if (snapshot.has_image && snapshot.imageUrl) {
                                                            setHoverThumbnail(snapshot.imageUrl)
                                                        }
                                                    }
                                                }).finally(() => {
                                                    setLoadingThumbnail(false)
                                                })
                                            } else {
                                                setHoverThumbnail(null)
                                            }
                                        }}
                                        onMouseMove={(e) => {
                                            setHoverPos({ x: e.clientX, y: e.clientY })
                                        }}
                                        onMouseLeave={() => {
                                            setHoveredBlock(null)
                                            setHoverThumbnail(null)
                                        }}
                                    >
                                        {/* 已标记标签显示在块内 */}
                                        {isAway && awayLabel && width > 3 && (
                                            <div
                                                className="absolute inset-0 flex items-center justify-center pointer-events-none"
                                            >
                                                <span className="text-[9px] font-semibold text-indigo-700 dark:text-indigo-200 bg-indigo-100/90 dark:bg-indigo-950/80 border border-indigo-200/80 dark:border-indigo-800/80 px-1 py-0.5 rounded shadow-xs truncate max-w-full mx-0.5 leading-tight">
                                                    {awayLabel}
                                                </span>
                                            </div>
                                        )}
                                    </div>
                                )
                            })}
                        </div>

                        {/* 动态时间刻度 */}
                        <div className="flex justify-between text-[10px] tabular-nums text-zinc-400 px-1 font-medium">
                            {Array.from({ length: 9 }).map((_, i) => {
                                const percent = viewRange[0] + (i / 8) * (viewRange[1] - viewRange[0])
                                const seconds = (percent / 100) * 24 * 3600
                                const h = Math.floor(seconds / 3600)
                                const m = Math.floor((seconds % 3600) / 60)
                                return (
                                    <span key={i}>
                                        {String(h).padStart(2, '0')}:{String(m).padStart(2, '0')}
                                    </span>
                                )
                            })}
                        </div>

                        {/* 即时显示的浮动提示层 */}
                        {hoveredBlock && (() => {
                            const tooltipWidth = 280
                            const windowWidth = window.innerWidth
                            const isNearRightEdge = hoverPos.x + tooltipWidth + 40 > windowWidth
                            const left = isNearRightEdge
                                ? hoverPos.x - tooltipWidth - 20
                                : hoverPos.x + 20

                            const isAwayBlock = hoveredBlock.category === 'away'
                            const isOfflineBlock = hoveredBlock.category === 'offline'

                            return (
                                <div
                                    className="fixed z-[100] pointer-events-none bg-white/95 dark:bg-zinc-900/95 backdrop-blur-md border rounded-xl shadow-2xl p-4 min-w-[240px] max-w-[280px] animate-in fade-in zoom-in duration-150"
                                    style={{
                                        left,
                                        top: hoverPos.y + 20
                                    }}
                                >
                                    <div className="flex items-center gap-2 mb-3">
                                        <span className="flex items-center justify-center w-7 h-7 rounded-lg" style={{ backgroundColor: hoveredBlock.color + '20', color: hoveredBlock.color }}>
                                            <hoveredBlock.config.IconComponent className="h-4 w-4" />
                                        </span>
                                        <span
                                            className="px-3 py-1 rounded-full text-[10px] font-bold text-white uppercase tracking-wider"
                                            style={{ backgroundColor: hoveredBlock.color }}
                                        >
                                            {hoveredBlock.config.name}
                                        </span>
                                    </div>
                                    <p className="font-bold text-sm text-zinc-900 dark:text-zinc-100 mb-1 leading-tight">{hoveredBlock.appName}</p>
                                    <p className="text-xs text-zinc-500 mb-4 line-clamp-2 max-w-[280px]">{hoveredBlock.windowTitle}</p>

                                    {/* 空白离席 / 离线特别卡片 */}
                                    {isAwayBlock ? (
                                        <div className="mb-4 bg-amber-500/10 border border-amber-500/20 rounded-lg p-2.5 flex items-start gap-2 text-amber-800 dark:text-amber-200">
                                            <Coffee className="h-4 w-4 text-amber-500 shrink-0 mt-0.5" />
                                            <div className="text-[11px] leading-tight flex-1 min-w-0">
                                                <p className="font-semibold">工间离开工位</p>
                                                {awayLabelMap[hoveredBlock.startTime] ? (
                                                    <div className="mt-1.5 flex items-center gap-1.5">
                                                        <span className="inline-flex items-center gap-1 text-[10px] font-medium text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-950/70 border border-indigo-200/80 dark:border-indigo-800/60 px-1.5 py-0.5 rounded">
                                                            <Tag className="h-2.5 w-2.5" />
                                                            {awayLabelMap[hoveredBlock.startTime]}
                                                        </span>
                                                        <span className="text-[9px] text-zinc-400">点击可修改</span>
                                                    </div>
                                                ) : (
                                                    <p className="text-[10px] text-zinc-500 dark:text-zinc-400 mt-0.5">息屏锁屏 / 用餐或小憩 · 点击可标记原因</p>
                                                )}
                                            </div>
                                        </div>
                                    ) : isOfflineBlock ? (
                                        <div className="mb-4 bg-zinc-100 dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700/60 rounded-lg p-2.5 flex items-center gap-2 text-zinc-700 dark:text-zinc-300">
                                            <Moon className="h-4 w-4 text-zinc-400 shrink-0" />
                                            <div className="text-[11px] leading-tight">
                                                <p className="font-semibold">系统离线 / 休眠</p>
                                                <p className="text-[10px] text-zinc-500 mt-0.5">长时未活跃或夜间睡眠</p>
                                            </div>
                                        </div>
                                    ) : (
                                        visualRecallEnabled && (
                                            <div className="mb-4 bg-zinc-100 dark:bg-zinc-800 rounded-lg overflow-hidden h-32 flex items-center justify-center relative">
                                                {loadingThumbnail ? (
                                                    <RefreshCw className="h-5 w-5 text-zinc-400 animate-spin" />
                                                ) : hoverThumbnail ? (
                                                    <img
                                                        src={hoverThumbnail}
                                                        className="w-full h-full object-cover"
                                                        alt="Snapshot"
                                                        onError={(e) => {
                                                            (e.target as HTMLImageElement).style.display = 'none'
                                                        }}
                                                    />
                                                ) : (
                                                    <div className="flex flex-col items-center justify-center text-zinc-400 gap-1">
                                                        <EyeOff className="h-5 w-5" />
                                                        <span className="text-[10px]">无视觉记录</span>
                                                    </div>
                                                )}
                                            </div>
                                        )
                                    )}

                                    <div className="flex justify-between items-center text-[10px] font-bold text-zinc-400 border-t border-zinc-100 dark:border-zinc-800 pt-3">
                                        <div className="flex items-center gap-1">
                                            <Clock className="h-3 w-3" />
                                            {formatTime(hoveredBlock.startTime)} - {formatTime(hoveredBlock.endTime)}
                                        </div>
                                        <div className="text-primary bg-primary/10 px-2 py-1 rounded">
                                            {formatDuration(hoveredBlock.duration)}
                                        </div>
                                    </div>
                                </div>
                            )
                        })()}
                    </CardContent>
                </Card>

                {/* 工间离席标记面板 */}
                {awayLabelPanel && awayLabelPanel.block && (
                    <AwayLabelPopover
                        block={awayLabelPanel.block}
                        x={awayLabelPanel.x}
                        y={awayLabelPanel.y}
                        initialValue={awayLabelPanel.inputValue}
                        existingLabel={awayLabelMap[awayLabelPanel.block.startTime]}
                        onSelect={(label) => {
                            setAwayLabelMap(prev => ({ ...prev, [awayLabelPanel.block.startTime]: label }))
                            setAwayLabelPanel(null)
                        }}
                        onClear={() => {
                            setAwayLabelMap(prev => {
                                const next = { ...prev }
                                delete next[awayLabelPanel.block.startTime]
                                return next
                            })
                            setAwayLabelPanel(null)
                        }}
                        onClose={() => setAwayLabelPanel(null)}
                    />
                )}

                {loading && stats.length === 0 ? (
                    <div className="flex items-center justify-center h-60 text-zinc-500">
                        <RefreshCw className="h-5 w-5 mr-2 animate-spin" />
                        加载中...
                    </div>
                ) : stats.length === 0 ? (
                    <div className="flex flex-col items-center justify-center h-60 text-zinc-500">
                        <Clock className="h-12 w-12 mb-4 opacity-30" />
                        <p>暂无活动数据</p>
                        <p className="text-sm mt-1">应用将自动追踪你的窗口使用情况</p>
                    </div>
                ) : (
                    <div className="grid grid-cols-2 gap-6">
                        {/* 饼图 */}
                        <Card>
                            <CardHeader>
                                <CardTitle className="text-base">时间分布</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="h-80">
                                    <ResponsiveContainer width="100%" height="100%">
                                        <PieChart>
                                            <Pie
                                                data={stats.slice(0, 10).map(s => ({ ...s, name: s.appName, value: s.totalDuration }))}
                                                cx="50%"
                                                cy="50%"
                                                innerRadius={60}
                                                outerRadius={100}
                                                paddingAngle={2}
                                                dataKey="value"
                                                nameKey="name"
                                                label={({ name, payload }) => `${name} ${payload.percentage}%`}
                                                labelLine={false}
                                            >
                                                {stats.slice(0, 10).map((_, index) => (
                                                    <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                                                ))}
                                            </Pie>
                                            <Tooltip content={<CustomTooltip />} />
                                            <Legend />
                                        </PieChart>
                                    </ResponsiveContainer>
                                </div>
                            </CardContent>
                        </Card>

                        {/* 应用列表 */}
                        <Card>
                            <CardHeader>
                                <CardTitle className="text-base">Top 应用</CardTitle>
                            </CardHeader>
                            <CardContent>
                                <div className="space-y-3 max-h-80 overflow-auto">
                                    {stats.slice(0, 10).map((stat, index) => (
                                        <div key={stat.appName} className="flex items-center gap-3">
                                            <div
                                                className="w-3 h-3 rounded-full shrink-0"
                                                style={{ backgroundColor: COLORS[index % COLORS.length] }}
                                            />
                                            <div className="flex-1 min-w-0">
                                                <p className="font-medium truncate">{stat.appName}</p>
                                                <p className="text-sm text-zinc-500">
                                                    {formatDuration(stat.totalDuration)}
                                                </p>
                                            </div>
                                            <div className="text-sm font-medium text-zinc-600 dark:text-zinc-400">
                                                {stat.percentage}%
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </CardContent>
                        </Card>
                    </div>
                )}

                {/* 生产力热力图（年度完整展开） */}
                <div className="mt-6">
                    <ProductivityHeatmap
                        selectedDate={selectedDate}
                        onDateSelect={setSelectedDate}
                    />
                </div>
                {/* 分类统计 */}
                {categoryStats.length > 0 && (
                    <div className="grid grid-cols-2 gap-6 mt-6">
                        {/* 分类列表 */}
                        <Card>
                            <CardHeader>
                                <div className="flex items-center justify-between">
                                    <CardTitle className="text-base">按类别统计</CardTitle>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => setCategoryManagerOpen(true)}
                                        className="h-7 px-2 text-xs text-zinc-500 hover:text-violet-600 hover:bg-violet-50 dark:hover:bg-violet-950/30 gap-1.5"
                                    >
                                        <Tag className="h-3.5 w-3.5 text-violet-500" />
                                        <span>分类管理</span>
                                        {categoryStats.some(c => c.category === 'other') && (
                                            <span className="flex h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" title="存在待分类应用" />
                                        )}
                                    </Button>
                                </div>
                            </CardHeader>
                            <CardContent>
                                <div className="space-y-3">
                                    {categoryStats.map(stat => {
                                        const config = CATEGORY_CONFIG[stat.category] || CATEGORY_CONFIG.other
                                        return (
                                            <div key={stat.category} className="flex items-center gap-3">
                                                <div
                                                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                                                    style={{ backgroundColor: config.color + '20', color: config.color }}
                                                >
                                                    <config.IconComponent className="h-4 w-4" />
                                                </div>
                                                <div className="flex-1 min-w-0">
                                                    <p className="font-medium">{config.name}</p>
                                                    <div className="flex items-center gap-2">
                                                        <div className="flex-1 bg-zinc-200 dark:bg-zinc-700 rounded-full h-2">
                                                            <div
                                                                className="h-2 rounded-full"
                                                                style={{
                                                                    width: `${stat.percentage}%`,
                                                                    backgroundColor: config.color
                                                                }}
                                                            />
                                                        </div>
                                                        <span className="text-xs text-zinc-500 w-10">
                                                            {stat.percentage}%
                                                        </span>
                                                    </div>
                                                </div>
                                                <div className="text-sm text-zinc-500 shrink-0">
                                                    {formatDuration(stat.totalDuration)}
                                                </div>
                                            </div>
                                        )
                                    })}
                                </div>
                            </CardContent>
                        </Card>

                        {/* 项目列表 */}
                        <Card>
                            <CardHeader>
                                <div className="flex items-center justify-between">
                                    <CardTitle className="text-base flex items-center gap-2">
                                        <FolderOpen className="h-4 w-4 text-violet-500" />
                                        工程项目投入
                                    </CardTitle>
                                    <span className="text-[11px] text-zinc-400 font-normal">
                                        代码工作区自动聚合
                                    </span>
                                </div>
                            </CardHeader>
                            <CardContent>
                                {projectStats.length > 0 ? (
                                    <div className="space-y-3">
                                        {projectStats.map((stat, index) => {
                                            const color = COLORS[index % COLORS.length]
                                            return (
                                                <div key={stat.projectName} className="flex items-center gap-3">
                                                    <div
                                                        className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                                                        style={{ backgroundColor: color + '20', color }}
                                                    >
                                                        <FolderOpen className="h-4 w-4" />
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <div className="flex items-center justify-between mb-1">
                                                            <p className="font-medium truncate text-sm text-zinc-800 dark:text-zinc-200">
                                                                {stat.projectName}
                                                            </p>
                                                            <span className="text-xs text-zinc-500">
                                                                {formatDuration(stat.totalDuration)}
                                                            </span>
                                                        </div>
                                                        <div className="flex items-center gap-2">
                                                            <div className="flex-1 bg-zinc-200 dark:bg-zinc-700 rounded-full h-2">
                                                                <div
                                                                    className="h-2 rounded-full transition-all duration-300"
                                                                    style={{
                                                                        width: `${stat.percentage}%`,
                                                                        backgroundColor: color
                                                                    }}
                                                                />
                                                            </div>
                                                            <span className="text-xs text-zinc-500 w-10 text-right">
                                                                {stat.percentage}%
                                                            </span>
                                                        </div>
                                                    </div>
                                                </div>
                                            )
                                        })}
                                    </div>
                                ) : (
                                    <div className="flex flex-col items-center justify-center py-8 text-center">
                                        <FolderOpen className="h-8 w-8 text-zinc-300 dark:text-zinc-600 mb-2" />
                                        <p className="text-xs text-zinc-500">今日暂无代码工作区记录</p>
                                        <p className="text-[10px] text-zinc-400 mt-0.5">
                                            在 Cursor / VS Code / Antigravity 中打开代码目录将自动聚合时长
                                        </p>
                                    </div>
                                )}
                            </CardContent>
                        </Card>
                    </div>
                )}

                {/* AI 总结 */}
                <Card className="mt-6">
                    <CardHeader className="flex flex-row items-center justify-between pb-2">
                        <CardTitle className="text-base flex items-center gap-2">
                            <FileText className="h-4 w-4" />
                            AI 智能总结
                        </CardTitle>
                        <Button
                            variant="ghost"
                            size="sm"
                            onClick={handleGenerateSummary}
                            disabled={generatingSummary}
                            className="text-primary hover:text-primary/90"
                        >
                            {generatingSummary ? (
                                <>
                                    <RefreshCw className="h-3 w-3 mr-1 animate-spin" />
                                    生成中...
                                </>
                            ) : (
                                <>
                                    <Sparkles className="h-3 w-3 mr-1" />
                                    生成日报
                                </>
                            )}
                        </Button>
                    </CardHeader>
                    <CardContent>
                        {summary ? (
                            <div className="prose prose-sm dark:prose-invert max-w-none bg-zinc-50/50 dark:bg-zinc-900/50 p-4 rounded-lg">
                                <ReactMarkdown remarkPlugins={[remarkGfm]}>{summary}</ReactMarkdown>
                            </div>
                        ) : (
                            <div className="text-center py-8 text-zinc-500 text-sm">
                                点击"生成日报"按钮，让 AI 帮你总结一天的工作。
                            </div>
                        )}
                    </CardContent>
                </Card>


                {/* 活动日志 */}
                {logs.length > 0 && (
                    <Card className="mt-6">
                        <CardHeader>
                            <CardTitle className="text-base">最近活动</CardTitle>
                        </CardHeader>
                        <CardContent>
                            <div className="space-y-1 max-h-[500px] overflow-auto pr-2">
                                {logs.slice(0, 100).map(log => (
                                    <ActivityLogItem
                                        key={log.id}
                                        log={log}
                                        visualRecallEnabled={visualRecallEnabled}
                                    />
                                ))}
                            </div>
                            <div className="pt-2 mt-2 text-center border-t border-zinc-100 dark:border-zinc-800">
                                <Button
                                    variant="link"
                                    size="sm"
                                    onClick={() => setShowAllActivities(true)}
                                    className="text-zinc-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-300"
                                >
                                    查看全部记录 <ChevronRight className="h-3 w-3 ml-1" />
                                </Button>
                            </div>
                        </CardContent>
                    </Card>
                )}
            </div>

            {/* Time Capsule 时光胶囊 */}
            <TimeCapsule
                isOpen={showTimeCapsule}
                onClose={() => setShowTimeCapsule(false)}
                date={selectedDate}
            />

            {/* 时间小票 Receipt */}
            <TimeReceipt
                open={showReceipt}
                onOpenChange={setShowReceipt}
                selectedDate={selectedDate}
                totalDuration={totalDuration}
                appStats={stats}
                logs={logs}
                summary={summary}
                awayStats={awayStats}
            />



            {/* All Activities Dialog */}
            <Dialog open={showAllActivities} onOpenChange={setShowAllActivities}>
                <DialogContent className="max-w-[90vw] max-h-[90vh] h-[90vh] flex flex-col p-0">
                    <DialogHeader className="p-4 border-b shrink-0">
                        <div className="flex items-center gap-4 pr-8">
                            <DialogTitle className="flex items-center gap-2 shrink-0">
                                <List className="h-5 w-5" />
                                全部活动记录 ({selectedDate})
                            </DialogTitle>
                            <div className="flex-1" />
                            <Input
                                placeholder="筛选应用或窗口标题..."
                                value={activityFilter}
                                onChange={(e) => setActivityFilter(e.target.value)}
                                className="w-48 h-8 text-sm"
                            />
                            <select
                                value={categoryFilter}
                                onChange={(e) => setCategoryFilter(e.target.value)}
                                className="h-8 px-2 text-sm border border-zinc-200 rounded-md bg-white dark:bg-zinc-900 dark:border-zinc-700"
                            >
                                <option value="all">全部类别</option>
                                {Object.entries(CATEGORY_CONFIG).map(([key, cfg]) => (
                                    <option key={key} value={key}>{cfg.icon} {cfg.name}</option>
                                ))}
                            </select>
                        </div>
                    </DialogHeader>
                    {/* 虚拟化列表实现 - 只渲染可见区域的行 */}
                    <VirtualizedActivityTable
                        logs={filteredLogs}
                        remarkEdits={remarkEdits}
                        setRemarkEdits={setRemarkEdits}
                        setLogs={setLogs}
                        formatDuration={formatDuration}
                    />
                    {logs.length === 0 && (
                        <div className="flex flex-col items-center justify-center py-12 text-zinc-400">
                            <SearchX className="h-10 w-10 mb-2 opacity-50" />
                            <p>当天无活动记录</p>
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            {/* 应用分类与规则管理弹窗 */}
            <AppCategoryManagerModal
                open={categoryManagerOpen}
                onOpenChange={setCategoryManagerOpen}
                onApplied={loadData}
            />
        </div>
    )
}
