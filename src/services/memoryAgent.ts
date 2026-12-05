/**
 * 内存透视镜 · 只读排查 AgentLoop（ReAct / OpenAI Tool Calling）
 *
 * 设计原则：
 * 1. 轻量首帧上下文（系统总览 + Top 12 应用 + 今日时间审计摘要），不盲目全量倾倒。
 * 2. 配备 4 个高密度只读破案工具，由模型自主决定追查哪些可疑进程/血缘链/近期活跃记录。
 * 3. 硬上限 3 轮工具调用 + 第 4 轮强制收敛输出可执行 JSON；绝不自动杀进程，所有动作交由用户点击确认。
 * 4. 若当前中转站/模型不支持 tool_calls，自动平滑降级为单轮预探测分析，保证永不罢工。
 */
import { invoke } from '@tauri-apps/api/core'
import { getActiveAiConfig } from '@/components/AiProviderSettings'

export interface MemoryProcessDetail {
    pid: number
    ppid?: number
    name: string
    rss: number
}

export interface MemoryAppGroup {
    name: string
    totalRss: number
    formattedRss: string
    processCount: number
    processes: MemoryProcessDetail[]
}

export interface MemorySystemInfo {
    total: number
    used: number
    available: number
    percent: number
    swapTotal: number
    swapUsed: number
    appMemory?: number
    wired?: number
    compressed?: number
    cached?: number
    pressureLevel?: 'normal' | 'warn' | 'critical'
    metricSource?: 'phys_footprint' | 'rss'
}

export interface MemorySnapshot {
    system: MemorySystemInfo
    apps: MemoryAppGroup[]
}

export interface ProcessInspection {
    pid: number
    ppid?: number | null
    role?: string | null
    projectLabel?: string | null
    cwd?: string | null
    ports: number[]
    elapsed?: string | null
    elapsedSecs?: number | null
    cpuPercent?: number | null
    summary?: string | null
    commandLine: string
}

export interface ProcessLineageNode {
    pid: number
    ppid: number
    name: string
    role?: string | null
    projectLabel?: string | null
    ports: number[]
    elapsed?: string | null
    cpuPercent?: number | null
    summary?: string | null
}

export interface ProcessLineage {
    targetPid: number
    ancestors: ProcessLineageNode[]
    children: ProcessLineageNode[]
}

export interface AgentTraceStep {
    id: string
    title: string
    detail?: string
    status: 'running' | 'done' | 'error'
}

export interface AiMemoryActionItem {
    id: string
    title: string
    appName: string
    pid?: number | null
    reclaimLabel: string
    severity: 'high' | 'medium' | 'low'
    reason: string
    evidenceTags: string[]
    actionType: 'kill' | 'inspect' | 'copy_pid'
}

export interface AiMemoryDiagnosis {
    level: 'good' | 'attention' | 'warning'
    verdict: string
    estimatedReclaimText: string
    items: AiMemoryActionItem[]
    keepNote: string
    trace: AgentTraceStep[]
    generatedAt: string
    rawText?: string
}

interface ActivityLogRow {
    startTime: number
    endTime: number
    appName: string
    windowTitle: string
    projectName?: string
    category?: string
}

interface ProjectStatRow {
    projectName: string
    totalDuration: number
    percentage: number
}

function fmtBytes(bytes: number): string {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
    if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
    if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
    return `${bytes} B`
}

const AGENT_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'get_app_processes',
            description: '展开查看指定应用分组下占用最高的子进程列表（含 PID、进程名和 phys_footprint 内存占用）',
            parameters: {
                type: 'object',
                properties: {
                    appName: { type: 'string', description: '应用名，需与 Top 应用列表中的名称一致' },
                    limit: { type: 'number', description: '返回前多少个子进程，默认 10，最大 20' },
                },
                required: ['appName'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'inspect_processes',
            description:
                '批量探测多个 PID 的详细信息：项目目录(projectLabel)、监听端口(ports)、已运行时长(elapsed)、瞬时 CPU(cpuPercent)、进程角色(role)和精简命令摘要(summary)。建议一次批量传入多个可疑 PID 以减少轮次。',
            parameters: {
                type: 'object',
                properties: {
                    pids: {
                        type: 'array',
                        items: { type: 'number' },
                        description: '要批量探测的 PID 数组（最多 24 个）',
                    },
                },
                required: ['pids'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'get_process_lineage',
            description:
                '追溯某个不明来历或异常进程的完整父子血缘链（祖先链 + 直接子进程），用于查明它到底是由谁启动的。',
            parameters: {
                type: 'object',
                properties: {
                    pid: { type: 'number', description: '目标进程 PID' },
                },
                required: ['pid'],
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'get_recent_activity',
            description:
                '查询 EVA 时间审计中开发者最近 N 分钟实际交互过的应用、项目与窗口，用于精准判断哪些应用/项目是“正在用”还是“早已闲置”。',
            parameters: {
                type: 'object',
                properties: {
                    minutes: { type: 'number', description: '回溯分钟数，默认 120（最近 2 小时）' },
                },
            },
        },
    },
]

const SYSTEM_PROMPT = `你是 EVA 的本地 macOS 内存排查专家 Agent（Local SRE Co-pilot）。
你可以调用只读工具主动调查可疑进程，再给出**有硬证据、可直接一键执行**的精简诊断结论。

【排查工作流】
1. 先看首帧摘要，挑出真正值得深挖的异常目标（例如：占用高但今日未活跃的 IDE/开发服务、不明归属的 Electron/node/python、单个超过 800MB 的渲染进程、多开重复的浏览器）。
2. 善用批量工具：优先一次 \`inspect_processes\` 查完多个关键 PID（拿到运行时间、CPU%、项目目录、端口）；遇到不明归属的进程（如独立 Electron/node）用 \`get_process_lineage\` 查清来历；不确定用户是否刚用过时调用 \`get_recent_activity\`。
3. 通常 1~2 轮工具调用就足够破案，拿到确凿证据后立刻输出最终 JSON，不要拖泥带水。

【严格禁止的废话】
- 严禁复述屏幕已经写明的显而易见数字（不要写“某应用占了多少 GB，如果不用可以关掉”这种废话）。
- 严禁建议用户“退出微信 / 企业微信 / 访达 / WindowServer / EVA”或“关掉用户最近 30 分钟正在活跃使用的主力 IDE 或当前项目”。
- 严禁编造或猜写 PID！\`pid\` 字段只能填写你在输入或工具返回里真实见过的数字。

【最终输出格式（严格 JSON，不要夹杂多余散文）】
{
  "level": "good | attention | warning",
  "verdict": "一句直击要害的总评（25~45字，说清当前压力和最核心的可优化点）",
  "estimatedReclaimText": "预计可安全释放约 X.X GB（若无需清理写：当前状态健康，暂无需清理）",
  "items": [
    {
      "title": "精准目标名，如 dawnote 开发服务 (next-server :8901)",
      "appName": "必须精确匹配输入列表中的某个应用名，如 AgentDeck / Cursor / Google Chrome Dev",
      "pid": 7850,
      "reclaimLabel": "约 1.80 GB",
      "severity": "high | medium | low",
      "reason": "一句带实证的判断（必须引用查到的运行时间/CPU/活跃度/血缘/单进程异常，而非空泛猜测）",
      "evidenceTags": ["运行 2天4小时", "CPU 0.0%", "今日未活跃", ":8901"],
      "actionType": "kill | inspect | copy_pid"
    }
  ],
  "keepNote": "一句话说明哪些高占用属于当前活跃或常驻刚需、无需动它们"
}

【actionType 选择规范】
- \`kill\`：精确到某个可安全结束的闲置/泄漏/孤儿单个进程时使用（必须提供真实 \`pid\`，且不要对整个 IDE 主进程或微信主进程设 kill）。
- \`copy_pid\`：针对单个异常膨胀的 Chrome 网页标签页渲染进程（提供真实 \`pid\`，方便用户去 Chrome 任务管理器定位关闭）。
- \`inspect\`：针对整组闲置应用（如今日 0 活跃的整个 Cursor / 第二个 Chrome 实例），引导用户点开详情查看后再决定。`

async function fetchRecentActivitySummary(minutes: number): Promise<{
    minutes: number
    activeApps: Array<{ app: string; minutes: number }>
    activeProjects: Array<{ project: string; minutes: number }>
    recentWindows: string[]
}> {
    const logs = await invoke<ActivityLogRow[]>('activity_get_today_logs').catch(() => [])
    const cutoff = Date.now() - minutes * 60 * 1000
    const appSecs = new Map<string, number>()
    const projSecs = new Map<string, number>()
    const recentWindows: string[] = []
    const seenWin = new Set<string>()

    for (let i = logs.length - 1; i >= 0; i--) {
        const l = logs[i]
        if (!l || l.endTime < cutoff) continue
        const dur = Math.max(0, (l.endTime - Math.max(l.startTime, cutoff)) / 1000)
        if (l.appName) {
            appSecs.set(l.appName, (appSecs.get(l.appName) || 0) + dur)
        }
        if (l.projectName && l.projectName !== 'Unknown') {
            projSecs.set(l.projectName, (projSecs.get(l.projectName) || 0) + dur)
        }
        if (recentWindows.length < 8 && l.windowTitle) {
            const label = `${l.appName}: ${l.windowTitle.slice(0, 50)}`
            if (!seenWin.has(label)) {
                seenWin.add(label)
                recentWindows.push(label)
            }
        }
    }

    const activeApps = Array.from(appSecs.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([app, secs]) => ({ app, minutes: Math.round(secs / 60) }))
    const activeProjects = Array.from(projSecs.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([project, secs]) => ({ project, minutes: Math.round(secs / 60) }))

    return { minutes, activeApps, activeProjects, recentWindows }
}

function buildValidLookups(data: MemorySnapshot) {
    const validPids = new Map<number, { appName: string; proc: MemoryProcessDetail }>()
    const appNames = new Set<string>()
    for (const app of data.apps) {
        appNames.add(app.name)
        for (const p of app.processes) {
            validPids.set(p.pid, { appName: app.name, proc: p })
        }
    }
    return { validPids, appNames }
}

function parseDiagnosisJson(
    rawContent: string,
    data: MemorySnapshot,
    trace: AgentTraceStep[]
): AiMemoryDiagnosis {
    const nowStr = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    const { validPids, appNames } = buildValidLookups(data)

    const jsonMatch = rawContent.match(/\{[\s\S]*\}/)
    if (jsonMatch) {
        try {
            const parsed = JSON.parse(jsonMatch[0])
            const level: 'good' | 'attention' | 'warning' =
                parsed.level === 'warning' || parsed.level === 'attention' ? parsed.level : 'good'

            const rawItems = Array.isArray(parsed.items) ? parsed.items : []
            const items: AiMemoryActionItem[] = rawItems.slice(0, 5).map((raw: any, idx: number) => {
                const candidatePid = typeof raw?.pid === 'number' && Number.isInteger(raw.pid) ? raw.pid : null
                const pidMeta = candidatePid ? validPids.get(candidatePid) : undefined
                const verifiedPid = pidMeta ? candidatePid : null

                let appName = typeof raw?.appName === 'string' ? raw.appName.trim() : ''
                if (!appNames.has(appName)) {
                    appName = pidMeta?.appName || ''
                }

                let actionType: 'kill' | 'inspect' | 'copy_pid' =
                    raw?.actionType === 'kill' || raw?.actionType === 'copy_pid' ? raw.actionType : 'inspect'
                // 安全校验：如果模型编造了不存在的 PID，自动降级为 inspect，禁止出现无效结束按钮
                if ((actionType === 'kill' || actionType === 'copy_pid') && !verifiedPid) {
                    actionType = 'inspect'
                }

                const severity: 'high' | 'medium' | 'low' =
                    raw?.severity === 'high' || raw?.severity === 'low' ? raw.severity : 'medium'

                return {
                    id: `ai-item-${idx}-${verifiedPid ?? appName}`,
                    title: String(raw?.title || appName || '可优化项'),
                    appName,
                    pid: verifiedPid,
                    reclaimLabel: String(
                        raw?.reclaimLabel || (pidMeta ? `约 ${fmtBytes(pidMeta.proc.rss)}` : '')
                    ),
                    severity,
                    reason: String(raw?.reason || ''),
                    evidenceTags: Array.isArray(raw?.evidenceTags)
                        ? raw.evidenceTags.map(String).filter(Boolean).slice(0, 5)
                        : [],
                    actionType,
                }
            })

            return {
                level,
                verdict: String(parsed.verdict || '当前内存诊断已完成'),
                estimatedReclaimText: String(parsed.estimatedReclaimText || ''),
                items,
                keepNote: String(parsed.keepNote || ''),
                trace,
                generatedAt: nowStr,
            }
        } catch {
            /* fallback below */
        }
    }

    return {
        level: 'attention',
        verdict: 'AI 内存诊断已完成',
        estimatedReclaimText: '',
        items: [],
        keepNote: '',
        trace,
        generatedAt: nowStr,
        rawText: rawContent,
    }
}

export async function runMemoryDiagnosisAgent(
    data: MemorySnapshot,
    onTrace: (steps: AgentTraceStep[]) => void
): Promise<AiMemoryDiagnosis> {
    const aiCfg = getActiveAiConfig()
    if (!aiCfg) {
        throw new Error('请先在「设置 → AI 模型」中配置可用的 API Key 与模型后再使用 AI 诊断。')
    }

    const trace: AgentTraceStep[] = []
    const pushTrace = (step: AgentTraceStep) => {
        trace.push(step)
        onTrace([...trace])
    }
    const updateTrace = (id: string, patch: Partial<AgentTraceStep>) => {
        const target = trace.find((s) => s.id === id)
        if (target) {
            Object.assign(target, patch)
            onTrace([...trace])
        }
    }

    // Step 0: 轻量首帧上下文 + 今日时间审计摘要
    pushTrace({
        id: 'step-context',
        title: '收集内存快照与今日时间审计上下文',
        status: 'running',
    })

    const [todayProjects, recentAct] = await Promise.all([
        invoke<ProjectStatRow[]>('activity_get_stats_by_project').catch(() => []),
        fetchRecentActivitySummary(120),
    ])

    const activeProjText = todayProjects
        .filter((p) => p.projectName && p.projectName !== 'Unknown')
        .slice(0, 6)
        .map((p) => `${p.projectName}(${Math.round(p.totalDuration / 60)}分钟)`)
        .join('、')

    const recentAppText = recentAct.activeApps
        .slice(0, 6)
        .map((a) => `${a.app}(${a.minutes}分钟)`)
        .join('、')

    updateTrace('step-context', {
        status: 'done',
        detail: `已加载 Top 12 应用${recentAct.activeApps.length > 0 ? `，最近 2h 活跃 ${recentAct.activeApps.length} 个应用` : ''}`,
    })

    const sys = data.system
    const topAppsBrief = data.apps.slice(0, 12).map((app, i) => {
        const leadProcs = app.processes
            .slice(0, 2)
            .map((p) => `${p.name}#${p.pid}(${fmtBytes(p.rss)})`)
            .join(', ')
        return `${i + 1}. ${app.name}: ${app.formattedRss} (${app.processCount}进程) | 最大: ${leadProcs}`
    })

    const initialUserMsg = `请排查当前 macOS 内存快照，自主调用工具核实可疑大户后给出精准、可一键执行的清理建议：

【系统总览】
- 物理内存：${fmtBytes(sys.total)} | 已使用：${fmtBytes(sys.used)} (${sys.percent.toFixed(1)}%) | 压力：${sys.pressureLevel || 'normal'}
- 构成：App ${fmtBytes(sys.appMemory || 0)} + 联动 ${fmtBytes(sys.wired || 0)} + 压缩 ${fmtBytes(sys.compressed || 0)}
- 已缓存文件（可回收）：${fmtBytes(sys.cached || 0)} | 实际可用：${fmtBytes(sys.available)} | Swap：${fmtBytes(sys.swapUsed)} / ${fmtBytes(sys.swapTotal)}

【开发者活跃上下文（EVA 时间审计）】
- 今日主要项目：${activeProjText || '暂无记录'}
- 最近 2 小时活跃应用：${recentAppText || '暂无记录'}
- 最近窗口样本：${recentAct.recentWindows.slice(0, 4).join(' | ') || '暂无'}

【Top 12 内存占用应用】
${topAppsBrief.join('\n')}`

    const messages: any[] = [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: initialUserMsg },
    ]

    // 执行单个只读工具
    const executeTool = async (name: string, argsRaw: string, stepId: string): Promise<string> => {
        let args: any = {}
        try {
            args = argsRaw ? JSON.parse(argsRaw) : {}
        } catch {
            args = {}
        }

        if (name === 'get_app_processes') {
            const appName = String(args.appName || '')
            const limit = Math.min(20, Math.max(1, Number(args.limit) || 10))
            const found = data.apps.find(
                (a) => a.name.toLowerCase() === appName.toLowerCase() || a.name.includes(appName)
            )
            updateTrace(stepId, {
                title: `展开 ${found?.name || appName} 的子进程列表`,
                status: 'done',
                detail: found ? `共 ${found.processCount} 个进程，返回前 ${Math.min(limit, found.processes.length)} 个` : '未找到该应用',
            })
            if (!found) {
                return JSON.stringify({ error: `未找到应用 ${appName}` })
            }
            return JSON.stringify({
                appName: found.name,
                totalMemory: found.formattedRss,
                processCount: found.processCount,
                processes: found.processes.slice(0, limit).map((p) => ({
                    pid: p.pid,
                    name: p.name,
                    memory: fmtBytes(p.rss),
                })),
            })
        }

        if (name === 'inspect_processes') {
            const pids: number[] = Array.isArray(args.pids)
                ? args.pids.map(Number).filter((n: number) => Number.isInteger(n) && n > 1).slice(0, 24)
                : []
            updateTrace(stepId, {
                title: `深入探测 ${pids.length} 个进程的目录、端口、时长与 CPU`,
            })
            const inspected: ProcessInspection[] = await (window as any).api
                .inspectMemoryProcesses(pids)
                .catch(() => [])
            const { validPids } = buildValidLookups(data)
            const enriched = inspected.map((item) => ({
                pid: item.pid,
                appName: validPids.get(item.pid)?.appName,
                name: validPids.get(item.pid)?.proc.name,
                memory: validPids.get(item.pid) ? fmtBytes(validPids.get(item.pid)!.proc.rss) : undefined,
                role: item.role,
                project: item.projectLabel,
                ports: item.ports,
                uptime: item.elapsed,
                cpuPercent: item.cpuPercent,
                summary: item.summary,
            }))
            const hitProjects = Array.from(
                new Set(enriched.map((e) => e.project).filter(Boolean))
            ).slice(0, 4)
            updateTrace(stepId, {
                status: 'done',
                detail:
                    hitProjects.length > 0
                        ? `识别出项目：${hitProjects.join('、')}`
                        : `已获取 ${enriched.length} 个进程的运行时长与角色`,
            })
            return JSON.stringify(enriched)
        }

        if (name === 'get_process_lineage') {
            const pid = Number(args.pid)
            updateTrace(stepId, {
                title: `追溯 PID ${pid} 的父子进程血缘链`,
            })
            try {
                const lineage: ProcessLineage = await (window as any).api.getProcessLineage(pid)
                const chainText = lineage.ancestors.map((n) => `${n.name}#${n.pid}`).join(' → ')
                updateTrace(stepId, {
                    status: 'done',
                    detail: chainText,
                })
                return JSON.stringify(lineage)
            } catch (err) {
                updateTrace(stepId, {
                    status: 'error',
                    detail: String(err),
                })
                return JSON.stringify({ error: String(err) })
            }
        }

        if (name === 'get_recent_activity') {
            const mins = Math.min(720, Math.max(15, Number(args.minutes) || 120))
            updateTrace(stepId, {
                title: `核对最近 ${mins} 分钟的真实活跃项目与窗口`,
            })
            const act = await fetchRecentActivitySummary(mins)
            updateTrace(stepId, {
                status: 'done',
                detail: `活跃项目 ${act.activeProjects.length} 个，活跃应用 ${act.activeApps.length} 个`,
            })
            return JSON.stringify(act)
        }

        updateTrace(stepId, { status: 'error', detail: `未知工具: ${name}` })
        return JSON.stringify({ error: `Unknown tool: ${name}` })
    }

    const MAX_TOOL_ROUNDS = 3
    let toolCallsSupported = true

    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const isFinalForcedRound = round === MAX_TOOL_ROUNDS
        const thinkStepId = `step-llm-${round}`
        pushTrace({
            id: thinkStepId,
            title:
                round === 0
                    ? 'Agent 初步研判可疑大户'
                    : isFinalForcedRound
                        ? '收敛全部证据，生成可执行清理清单'
                        : `第 ${round + 1} 轮推理与证据核验`,
            status: 'running',
        })

        let res: any
        try {
            res = await (window as any).api.ai.chatCompletion({
                baseUrl: aiCfg.config.baseUrl,
                apiKey: aiCfg.config.apiKey,
                model: aiCfg.config.model,
                messages: isFinalForcedRound
                    ? [
                          ...messages,
                          {
                              role: 'user',
                              content:
                                  '排查轮次已达上限，请直接根据上面已收集到的全部真实证据，立刻输出最终严格 JSON 诊断结论（不要再调用工具）。',
                          },
                      ]
                    : messages,
                maxTokens: 8192,
                temperature: 0.25,
                source: 'memory-agent',
                ...(toolCallsSupported && !isFinalForcedRound
                    ? { tools: AGENT_TOOLS, toolChoice: 'auto' }
                    : {}),
            })
        } catch (err) {
            // 若首轮带 tools 请求被不支持 function calling 的中转站拒绝，自动降级为单轮预探测模式
            if (round === 0 && toolCallsSupported) {
                toolCallsSupported = false
                updateTrace(thinkStepId, {
                    status: 'done',
                    detail: '当前模型通道不支持 Tool Calling，已自动切换为预探测单轮模式',
                })
                return await runSingleShotFallback(data, aiCfg, initialUserMsg, trace, onTrace)
            }
            updateTrace(thinkStepId, { status: 'error', detail: String(err) })
            throw err
        }

        const msg = res?.choices?.[0]?.message
        const toolCalls = Array.isArray(msg?.tool_calls) ? msg.tool_calls : []

        if (toolCalls.length > 0 && !isFinalForcedRound) {
            updateTrace(thinkStepId, {
                status: 'done',
                detail: `发起 ${toolCalls.length} 项只读核查`,
            })
            messages.push({
                role: 'assistant',
                content: msg.content ?? null,
                tool_calls: toolCalls,
            })

            // 并发执行本轮模型请求的全部只读工具
            const toolResults = await Promise.all(
                toolCalls.map(async (tc: any, idx: number) => {
                    const fnName = tc?.function?.name || 'unknown'
                    const fnArgs = tc?.function?.arguments || '{}'
                    const stepId = `step-tool-${round}-${idx}`
                    pushTrace({
                        id: stepId,
                        title: `执行核查工具 ${fnName}`,
                        status: 'running',
                    })
                    const resultStr = await executeTool(fnName, fnArgs, stepId)
                    return {
                        role: 'tool',
                        tool_call_id: tc.id,
                        content: resultStr,
                    }
                })
            )
            messages.push(...toolResults)
            continue
        }

        // 模型已收敛，输出最终 JSON
        const rawContent = String(msg?.content || msg?.reasoning_content || '').trim()
        if (!rawContent) {
            updateTrace(thinkStepId, { status: 'error', detail: '模型返回为空' })
            throw new Error('模型未返回有效诊断内容')
        }
        updateTrace(thinkStepId, {
            status: 'done',
            detail: '已生成带证据的可执行建议',
        })
        return parseDiagnosisJson(rawContent, data, [...trace])
    }

    throw new Error('Agent 排查未能在限定轮次内生成结论')
}

async function runSingleShotFallback(
    data: MemorySnapshot,
    aiCfg: NonNullable<ReturnType<typeof getActiveAiConfig>>,
    initialUserMsg: string,
    trace: AgentTraceStep[],
    onTrace: (steps: AgentTraceStep[]) => void
): Promise<AiMemoryDiagnosis> {
    const stepId = 'step-fallback-inspect'
    trace.push({
        id: stepId,
        title: '预探测 Top 18 高占用进程的目录、端口与运行时长',
        status: 'running',
    })
    onTrace([...trace])

    const targetPids: number[] = []
    for (const app of data.apps.slice(0, 8)) {
        for (const p of app.processes.slice(0, 3)) {
            if (p.rss >= 50 * 1024 * 1024) targetPids.push(p.pid)
            if (targetPids.length >= 18) break
        }
        if (targetPids.length >= 18) break
    }
    const inspected: ProcessInspection[] =
        targetPids.length > 0
            ? await (window as any).api.inspectMemoryProcesses(targetPids).catch(() => [])
            : []

    trace[trace.length - 1] = {
        ...trace[trace.length - 1],
        status: 'done',
        detail: `已探测 ${inspected.length} 个核心进程`,
    }
    trace.push({
        id: 'step-fallback-llm',
        title: '生成带证据的可执行清理建议',
        status: 'running',
    })
    onTrace([...trace])

    const extraContext = inspected
        .map(
            (i) =>
                `PID ${i.pid}: role=${i.role || '-'}, project=${i.projectLabel || '-'}, ports=${i.ports.join('/') || '-'}, uptime=${i.elapsed || '-'}, cpu=${i.cpuPercent ?? '-'}%, cmd=${i.summary || '-'}`
        )
        .join('\n')

    const res = await (window as any).api.ai.chatCompletion({
        baseUrl: aiCfg.config.baseUrl,
        apiKey: aiCfg.config.apiKey,
        model: aiCfg.config.model,
        messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            {
                role: 'user',
                content: `${initialUserMsg}\n\n【已预探测的关键进程详情】\n${extraContext}\n\n请直接输出最终严格 JSON 诊断结论。`,
            },
        ],
        maxTokens: 8192,
        temperature: 0.25,
        source: 'memory-agent-fallback',
    })

    const msg = res?.choices?.[0]?.message
    const rawContent = String(msg?.content || msg?.reasoning_content || '').trim()
    if (!rawContent) {
        throw new Error('模型未返回有效诊断内容')
    }
    trace[trace.length - 1] = {
        ...trace[trace.length - 1],
        status: 'done',
        detail: '诊断完成',
    }
    onTrace([...trace])
    return parseDiagnosisJson(rawContent, data, [...trace])
}
