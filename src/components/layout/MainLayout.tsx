import { useState, useEffect } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { listen } from '@tauri-apps/api/event'
import { Sidebar, NavItem } from './Sidebar'
import { DashboardPage } from '@/pages/DashboardPage'
import { SettingsPage } from '@/pages/SettingsPage'
import { NavigationPage } from '@/pages/NavigationPage'
import { ToolboxPage } from '@/pages/ToolboxPage'
import { VaultPage } from '@/pages/VaultPage'
import { ClipboardHistoryPage } from '@/pages/ClipboardHistoryPage'
import { TimeAuditorPage } from '@/pages/TimeAuditorPage'
import { VisualRecallPage } from '@/pages/VisualRecallPage'
import { MediaAssetsPage } from '@/pages/MediaAssetsPage'
import { WhiteboardPage } from '@/pages/WhiteboardPage'
import { LocalPortsPage } from '@/pages/LocalPortsPage'
import { PowerPage } from '@/pages/PowerPage'
import { MemoryAnalyzerPage } from '@/pages/MemoryAnalyzerPage'
import { EnvDetectorPage } from '@/pages/EnvDetectorPage'
import { CommandPaletteModal } from '@/components/CommandPaletteModal'
import { resolveToolNav } from '@/lib/toolCatalog'
import { recordToolUsage } from '@/utils/toolUsage'

// 导航项到中文名称的映射
const NAV_TITLE_MAP: Record<NavItem, string> = {
  dashboard: '仪表盘',
  navigation: '网站导航',
  localports: '本地端口',
  power: '电源与唤醒',
  memory: '内存分析',
  envdetector: '环境探测',
  toolbox: '工具箱',
  vault: '安全保险箱',
  clipboard: '剪贴板历史',
  timeauditor: '时间审计',
  visualrecall: '视觉回溯',
  mediaassets: '素材库',
  whiteboard: '白板',
  settings: '设置'
}

export function MainLayoutContents(): React.ReactElement {
  const [activeNav, setActiveNav] = useState<NavItem>('dashboard')
  // 子工具标题后缀（用于 Toolbox 等页面）
  const [subTitle, setSubTitle] = useState<string | null>(null)
  // 打开设置页时可指定初始 tab（如素材库跳转「图床」）
  const [settingsInitialTab, setSettingsInitialTab] = useState<string | null>(null)

  // 动态更新窗口标题
  useEffect(() => {
    const baseName = 'EVA'
    const navName = NAV_TITLE_MAP[activeNav] || activeNav
    if (subTitle) {
      document.title = `${baseName} | ${navName} | ${subTitle}`
    } else {
      document.title = `${baseName} | ${navName}`
    }
  }, [activeNav, subTitle])

  // 当切换模块时，重置子标题
  useEffect(() => {
    setSubTitle(null)
  }, [activeNav])

  // 监听快捷键导航事件
  useEffect(() => {
    const cleanup = window.api.navigate.onHotkey((path) => {
      console.log('[MainLayout] Hotkey navigate to:', path)
      // 根据路径映射到 NavItem
      if (path === '/file-sync') {
        setSettingsInitialTab(null)
        setActiveNav('toolbox')
        setTimeout(() => {
          window.dispatchEvent(
            new CustomEvent('open-tool', { detail: { toolId: 'file-sync' } }),
          )
        }, 100)
        return
      }
      const pathToNav: Record<string, NavItem> = {
        '/vault': 'vault',
        '/time-auditor': 'timeauditor',
        '/clipboard': 'clipboard',
        '/settings': 'settings',
        '/dashboard': 'dashboard',
        '/navigation': 'navigation',
        '/toolbox': 'toolbox',
        '/visual-recall': 'visualrecall',
        '/media-assets': 'mediaassets',
        '/whiteboard': 'whiteboard',
      }
      const navItem = pathToNav[path]
      if (navItem) {
        setSettingsInitialTab(null)
        setActiveNav(navItem)
      }
    })

    return cleanup
  }, [])

  // 监听工具快捷入口的导航事件
  useEffect(() => {
    const handleNavigateToTool = (e: Event) => {
      const customEvent = e as CustomEvent<{ toolId: string }>
      const toolId = customEvent.detail?.toolId
      if (!toolId) return

      const sidebarNav = resolveToolNav(toolId)
      if (sidebarNav) {
        recordToolUsage(toolId)
        setActiveNav(sidebarNav)
        return
      }

      setActiveNav('toolbox')
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('open-tool', {
          detail: { toolId }
        }))
      }, 100)
    }

    window.addEventListener('navigate-to-tool', handleNavigateToTool)

    const handleNavigateToPage = (e: Event) => {
      const customEvent = e as CustomEvent<{ page: NavItem; tab?: string }>
      const page = customEvent.detail?.page
      const tab = customEvent.detail?.tab
      if (page) {
        if (page === 'settings') {
          setSettingsInitialTab(tab ?? null)
        } else {
          setSettingsInitialTab(null)
        }
        setActiveNav(page)
      }
    }
    window.addEventListener('navigate-to-page', handleNavigateToPage)

    return () => {
      window.removeEventListener('navigate-to-tool', handleNavigateToTool)
      window.removeEventListener('navigate-to-page', handleNavigateToPage)
    }
  }, [])

  // 监听 Tauri 后端全局快捷键分发的动作 (Option + V -> 剪贴板, Option + K -> 命令面板)
  useEffect(() => {
    const unlistenPromise = listen<string>('eva://global-action', (event) => {
      if (event.payload === 'open-clipboard') {
        setActiveNav('clipboard')
      } else if (event.payload === 'open-command-palette') {
        window.dispatchEvent(new CustomEvent('open-command-palette'))
      }
    })

    return () => {
      unlistenPromise.then((unlisten) => unlisten())
    }
  }, [])

  // 监听应用内快捷键 (如 Cmd + P 打开端口工具)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCmdOrCtrl = e.metaKey || e.ctrlKey

      // 1. Cmd + P: 直达本地监听端口
      if (isCmdOrCtrl && (e.key === 'p' || e.key === 'P')) {
        e.preventDefault()
        recordToolUsage('local-ports')
        setActiveNav('localports')
        return
      }

      // 2. Cmd + ,: 标准 macOS 打开设置
      if (isCmdOrCtrl && e.key === ',') {
        e.preventDefault()
        setSettingsInitialTab(null)
        setActiveNav('settings')
        return
      }

      // 3. Cmd + 1~9: 严格按左侧侧边栏从上到下的顺序一键直达 (避免在输入框打字时误触)
      const target = e.target as HTMLElement
      const isInput = target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable
      if (isCmdOrCtrl && !isInput) {
        const numToNav: Record<string, NavItem> = {
          '1': 'dashboard',
          '2': 'navigation',
          '3': 'localports',
          '4': 'memory',
          '5': 'envdetector',
          '6': 'toolbox',
          '7': 'clipboard',
          '8': 'timeauditor',
          '9': 'visualrecall',
        }
        if (numToNav[e.key]) {
          e.preventDefault()
          setActiveNav(numToNav[e.key])
        }
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  const renderPage = (): React.ReactElement => {
    switch (activeNav) {
      case 'dashboard':
        return <DashboardPage />

      case 'navigation':
        return <NavigationPage />
      case 'localports':
        return <LocalPortsPage />
      case 'power':
        return <PowerPage />
      case 'memory':
        return <MemoryAnalyzerPage />
      case 'envdetector':
        return <EnvDetectorPage />
      case 'toolbox':
        return <ToolboxPage onSubTitleChange={setSubTitle} />
      case 'vault':
        return <VaultPage />
      case 'clipboard':
        return <ClipboardHistoryPage />
      case 'timeauditor':
        return <TimeAuditorPage />
      case 'visualrecall':
        return <VisualRecallPage />
      case 'mediaassets':
        return <MediaAssetsPage />
      case 'whiteboard':
        return <WhiteboardPage />

      case 'settings':
        return <SettingsPage initialTab={settingsInitialTab ?? undefined} />
      default:
        return <DashboardPage />
    }
  }

  const isFullHeightPage =
    activeNav === 'dashboard' ||
    activeNav === 'navigation' ||
    activeNav === 'localports' ||
    activeNav === 'power' ||
    activeNav === 'memory' ||
    activeNav === 'envdetector' ||
    activeNav === 'toolbox' ||
    activeNav === 'vault' ||
    activeNav === 'clipboard' ||
    activeNav === 'timeauditor' ||
    activeNav === 'visualrecall' ||
    activeNav === 'mediaassets' ||
    activeNav === 'whiteboard'

  // 白板自带侧栏+画布，需要真正全幅，不能再套一层 px/pb
  const isBleedPage = activeNav === 'whiteboard'

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background">
      <Sidebar
        activeNav={activeNav}
        onNavChange={(nav) => {
          setSettingsInitialTab(null)
          setActiveNav(nav)
        }}
      />
      <div className="flex flex-1 flex-col overflow-hidden">
        {/* 顶部隐形可拖动区域 */}
        <div
          className="drag-region h-6 shrink-0 bg-background"
          data-tauri-drag-region
          onMouseDown={() => {
            void getCurrentWindow().startDragging().catch(() => {})
          }}
        />
        {isFullHeightPage ? (
          // 全高页面：自己管理滚动；白板额外取消外边距以免侧栏/画布互相叠盖
          <main
            className={
              isBleedPage
                ? 'flex min-h-0 flex-1 flex-col overflow-hidden'
                : 'flex-1 overflow-hidden px-6 pb-6 pt-1'
            }
          >
            {renderPage()}
          </main>
        ) : (
          // 其他页面：保持原有滚动行为
          <main className="flex-1 overflow-auto">
            <div className="px-6 pb-6 pt-1">{renderPage()}</div>
          </main>
        )}
      </div>

      {/* 全局万能命令调色板 (Command + K) */}
      <CommandPaletteModal />
    </div>
  )
}

export function MainLayout(): React.ReactElement {
  return <MainLayoutContents />
}
