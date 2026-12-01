import { useMemo } from 'react'
import { Search } from 'lucide-react'

export function DynamicGreeting(): React.ReactElement {
  const { greeting, dateLabel } = useMemo(() => {
    const now = new Date()
    const hour = now.getHours()
    let g = '晚上好，开发者'
    if (hour >= 5 && hour < 12) g = '早上好，开发者'
    else if (hour >= 12 && hour < 18) g = '下午好，开发者'
    else if (hour >= 18 && hour < 23) g = '晚上好，开发者'
    else g = '夜深了，注意休息'

    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    const label = `${now.getMonth() + 1}月${now.getDate()}日 · ${weekdays[now.getDay()]}`
    return { greeting: g, dateLabel: label }
  }, [])

  const openCommandPalette = () => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'k',
        metaKey: true,
        bubbles: true,
      }),
    )
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 w-full">
      <div className="flex items-baseline gap-3">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          {greeting}
        </h1>
        <span className="text-xs text-muted-foreground">{dateLabel}</span>
      </div>

      <button
        type="button"
        onClick={openCommandPalette}
        className="inline-flex items-center gap-2 rounded-lg border border-border/70 bg-card px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground"
        title="打开全局命令面板 (⌘K)"
      >
        <Search className="h-3.5 w-3.5" />
        <span>快速跳转或搜工具…</span>
        <kbd className="ml-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
          ⌘K
        </kbd>
      </button>
    </div>
  )
}
