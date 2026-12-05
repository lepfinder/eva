/**
 * EVA 工具目录：侧栏诊断工具 + 工具箱实用工具
 */
import {
  FileJson,
  Activity,
  ListFilter,
  GitBranch,
  Clock,
  Key,
  Database,
  Radio,
  SearchCode,
  Pipette,
  BookOpen,
  FolderSync,
  BatteryCharging,
} from 'lucide-react'

export type ToolId =
  | 'json-formatter'
  | 'memory-analyzer'
  | 'list-dedup'
  | 'set-ops'
  | 'timestamp'
  | 'password-generator'
  | 'sql-generator'
  | 'local-ports'
  | 'file-sync'
  | 'power'
  | 'env-detector'
  | 'color-picker'
  | 'cheatsheet'

export type SidebarToolNav =
  | 'localports'
  | 'power'
  | 'memory'
  | 'envdetector'

/** 工具箱列表分区 */
export type ToolboxCategoryId = 'data' | 'text' | 'security' | 'sync'

export interface ToolboxCategory {
  id: ToolboxCategoryId
  title: string
  subtitle: string
}

export const toolboxCategories: ToolboxCategory[] = [
  {
    id: 'data',
    title: '数据转换',
    subtitle: '格式化、编码与结构转换',
  },
  {
    id: 'text',
    title: '文本处理',
    subtitle: '去重、集合运算与比对',
  },
  {
    id: 'security',
    title: '安全与速查',
    subtitle: '密码生成与常用速查',
  },
  {
    id: 'sync',
    title: '同步协作',
    subtitle: '双机与远程文件同步',
  },
]

export interface ToolConfig {
  id: ToolId
  title: string
  description: string
  icon: React.ReactNode
  /** 工具箱列表分区；诊断类工具无此字段 */
  category?: ToolboxCategoryId
  /** 图标底色 token（Tailwind 类），避免全站同一主色 */
  accent?: string
  /** 若有值，从命令面板/快捷入口跳到侧栏页面，而不是工具箱 */
  nav?: SidebarToolNav
}

/** 侧栏 ACTION：诊断 / 环境类（从工具箱迁出） */
export const diagnosticTools: ToolConfig[] = [
  {
    id: 'local-ports',
    title: '本地监听端口',
    description: '查看和管理本地监听的网络端口',
    icon: <Radio className="h-8 w-8" />,
    nav: 'localports',
  },
  {
    id: 'power',
    title: '电源与唤醒',
    description: '防止 Mac 息屏休眠，监控电池健康、功率与充电上限提醒',
    icon: <BatteryCharging className="h-8 w-8" />,
    nav: 'power',
  },
  {
    id: 'memory-analyzer',
    title: '内存分析',
    description: '基于进程树聚合的智能内存分析工具，一键识别内存刺客',
    icon: <Activity className="h-8 w-8" />,
    nav: 'memory',
  },
  {
    id: 'env-detector',
    title: '环境探测',
    description: '自动识别本机开发环境，包括工具版本与路径',
    icon: <SearchCode className="h-8 w-8" />,
    nav: 'envdetector',
  },
]

/** 工具箱内保留的一次性实用工具 */
export const toolboxTools: ToolConfig[] = [
  {
    id: 'json-formatter',
    title: 'JSON 格式化',
    description: '格式化、压缩和验证 JSON 数据',
    icon: <FileJson className="h-8 w-8" />,
    category: 'data',
    accent: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
  },
  {
    id: 'timestamp',
    title: '时间戳转换',
    description: '时间戳与格式化时间互转，支持秒/毫秒',
    icon: <Clock className="h-8 w-8" />,
    category: 'data',
    accent: 'bg-amber-500/12 text-amber-600 dark:text-amber-400',
  },
  {
    id: 'sql-generator',
    title: 'SQL 生成工具',
    description: '将列表数据转换为 SELECT/DELETE/UPDATE 语句',
    icon: <Database className="h-8 w-8" />,
    category: 'data',
    accent: 'bg-blue-500/12 text-blue-600 dark:text-blue-400',
  },
  {
    id: 'color-picker',
    title: '拾色器',
    description: '颜色选择与 Hex/RGB 代码转换工具',
    icon: <Pipette className="h-8 w-8" />,
    category: 'data',
    accent: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400',
  },
  {
    id: 'list-dedup',
    title: '列表去重',
    description: '快速移除文本列表中的重复项，支持排序',
    icon: <ListFilter className="h-8 w-8" />,
    category: 'text',
    accent: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
  },
  {
    id: 'set-ops',
    title: '集合运算',
    description: '计算两个集合的交集、差集 (A-B, B-A)',
    icon: <GitBranch className="h-8 w-8" />,
    category: 'text',
    accent: 'bg-teal-500/12 text-teal-600 dark:text-teal-400',
  },
  {
    id: 'password-generator',
    title: '密码生成器',
    description: '生成安全复杂的随机密码',
    icon: <Key className="h-8 w-8" />,
    category: 'security',
    accent: 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
  },
  {
    id: 'cheatsheet',
    title: '速查表',
    description: '常用软件命令与操作速查索引',
    icon: <BookOpen className="h-8 w-8" />,
    category: 'security',
    accent: 'bg-orange-500/12 text-orange-600 dark:text-orange-400',
  },
  {
    id: 'file-sync',
    title: '文件同步',
    description: '基于 Mutagen 的双机/远程双向实时同步，支持冲突排查与一键刷写',
    icon: <FolderSync className="h-8 w-8" />,
    category: 'sync',
    accent: 'bg-violet-500/12 text-violet-600 dark:text-violet-400',
  },
]

/** 快捷入口 / 使用统计用的完整列表 */
export const allTools: ToolConfig[] = [...diagnosticTools, ...toolboxTools]

export function resolveToolNav(toolId: string): SidebarToolNav | null {
  return diagnosticTools.find((t) => t.id === toolId)?.nav ?? null
}
