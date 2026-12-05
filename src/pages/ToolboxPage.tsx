/**
 * 工具箱页面
 */
import { cloneElement, useEffect, useState } from 'react'
import { ArrowLeft, Wrench } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { JsonFormatter } from './tools/JsonFormatter'
import { ListDeduplicator } from './tools/ListDeduplicator'
import { SetOperations } from './tools/SetOperations'
import { TimestampConverter } from './tools/TimestampConverter'
import { PasswordGenerator } from './tools/PasswordGenerator'
import { SqlGenerator } from './tools/SqlGenerator'
import { ColorPicker } from './tools/ColorPicker'
import { CheatSheetPage } from './CheatSheetPage'
import { FileSyncPage } from './FileSyncPage'
import { recordToolUsage } from '@/utils/toolUsage'
import {
  toolboxCategories,
  toolboxTools,
  type ToolConfig,
  type ToolId,
} from '@/lib/toolCatalog'
import { cn } from '@/lib/utils'

/** @deprecated 使用 ToolId；保留别名以兼容旧引用 */
export type ToolType = ToolId | 'list'

/** 兼容旧 import：快捷入口请改用 allTools */
export const tools: ToolConfig[] = toolboxTools

const TOOL_TITLE_MAP: Partial<Record<ToolType, string>> = Object.fromEntries(
  toolboxTools.map((t) => [t.id, t.title]),
)

interface ToolboxPageProps {
  onSubTitleChange?: (title: string | null) => void
}

function ToolCard({
  tool,
  onClick,
}: {
  tool: ToolConfig
  onClick: () => void
}): React.ReactElement {
  const icon = cloneElement(tool.icon as React.ReactElement<{ className?: string }>, {
    className: 'h-5 w-5',
  })

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group flex w-full items-start gap-3 rounded-xl border border-border/70 bg-card p-3.5 text-left',
        'transition-[border-color,background-color,transform] duration-150',
        'hover:border-foreground/15 hover:bg-muted/40 active:scale-[0.99]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      <div
        className={cn(
          'flex h-10 w-10 shrink-0 items-center justify-center rounded-lg',
          tool.accent ?? 'bg-primary/10 text-primary',
        )}
      >
        {icon}
      </div>
      <div className="min-w-0 flex-1 pt-0.5">
        <div className="truncate text-sm font-semibold text-foreground">{tool.title}</div>
        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
          {tool.description}
        </p>
      </div>
    </button>
  )
}

export function ToolboxPage({ onSubTitleChange }: ToolboxPageProps): React.ReactElement {
  const [currentTool, setCurrentTool] = useState<ToolType>('list')

  useEffect(() => {
    if (onSubTitleChange) {
      onSubTitleChange(TOOL_TITLE_MAP[currentTool] || null)
    }
  }, [currentTool, onSubTitleChange])

  useEffect(() => {
    const handleOpenTool = (e: Event) => {
      const customEvent = e as CustomEvent<{ toolId: ToolType }>
      const toolId = customEvent.detail?.toolId

      if (toolId && toolId !== 'list' && toolboxTools.some((t) => t.id === toolId)) {
        handleToolClick(toolId)
      }
    }

    window.addEventListener('open-tool', handleOpenTool)
    return () => window.removeEventListener('open-tool', handleOpenTool)
  }, [])

  const handleToolClick = (toolId: ToolType) => {
    if (toolId !== 'list') {
      recordToolUsage(toolId)
    }
    setCurrentTool(toolId)
  }

  const renderToolList = () => (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 pb-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-rose-500/12 text-rose-600 dark:text-rose-400">
            <Wrench className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-xl font-semibold tracking-tight">开发工具箱</h2>
            <p className="mt-0.5 text-sm text-muted-foreground">
              常用开发小工具：格式转换、文本处理与安全速查
            </p>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-7 overflow-auto pr-1">
        {toolboxCategories.map((category) => {
          const items = toolboxTools.filter((t) => t.category === category.id)
          if (items.length === 0) return null

          return (
            <section key={category.id} className="space-y-3">
              <div>
                <h3 className="text-sm font-semibold text-foreground">{category.title}</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">{category.subtitle}</p>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                {items.map((tool) => (
                  <ToolCard key={tool.id} tool={tool} onClick={() => handleToolClick(tool.id)} />
                ))}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )

  const renderTool = () => {
    const tool = toolboxTools.find((t) => t.id === currentTool)
    if (!tool) return null

    const headerIcon = cloneElement(tool.icon as React.ReactElement<{ className?: string }>, {
      className: 'h-4 w-4',
    })

    return (
      // 只抵消 MainLayout 的 px-6 / pt-1 / pb-6，不能用 -mt-6（会顶进窗口拖拽区把返回栏盖住）
      <div className="flex h-full min-h-0 flex-col -mx-6 -mt-1 -mb-6">
        <div
          className="flex h-12 shrink-0 items-center gap-3 border-b bg-background px-6"
        >
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setCurrentTool('list')}
            className="h-8 w-8"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex items-center gap-2">
            <div
              className={cn(
                'flex h-6 w-6 items-center justify-center rounded-md',
                tool.accent ?? 'bg-primary/10 text-primary',
              )}
            >
              {headerIcon}
            </div>
            <span className="text-sm font-medium">{tool.title}</span>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden p-4 pt-3">
          {currentTool === 'json-formatter' && <JsonFormatter />}
          {currentTool === 'list-dedup' && <ListDeduplicator />}
          {currentTool === 'set-ops' && <SetOperations />}
          {currentTool === 'timestamp' && <TimestampConverter />}
          {currentTool === 'password-generator' && <PasswordGenerator />}
          {currentTool === 'sql-generator' && <SqlGenerator />}
          {currentTool === 'color-picker' && <ColorPicker />}
          {currentTool === 'cheatsheet' && <CheatSheetPage />}
          {currentTool === 'file-sync' && <FileSyncPage />}
        </div>
      </div>
    )
  }

  return <div className="h-full min-h-0">{currentTool === 'list' ? renderToolList() : renderTool()}</div>
}
