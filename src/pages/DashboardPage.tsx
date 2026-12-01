import { DynamicGreeting } from '@/components/dashboard/DynamicGreeting'
import { EvaSpeechBubble } from '@/components/dashboard/EvaSpeechBubble'
import { TimePulseHeatmap } from '@/components/dashboard/TimePulseHeatmap'
import { QuickTools } from '@/components/dashboard/QuickTools'
import { QuickSyncCard } from '@/components/dashboard/QuickSyncCard'
import { QuickPowerCard } from '@/components/dashboard/QuickPowerCard'
import { QuickClipsCard } from '@/components/dashboard/QuickClipsCard'
import { QuickMediaCard } from '@/components/dashboard/QuickMediaCard'

const CARD_CLASS =
  'rounded-xl border border-border/70 bg-card p-4 sm:p-5 shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition-colors hover:border-border'

export function DashboardPage(): React.ReactElement {
  return (
    <div className="h-full w-full overflow-y-auto overflow-x-hidden select-none">
      <div className="mx-auto flex w-full max-w-[1320px] flex-col gap-4 pb-8">
        {/* 顶部问候 + 快捷命令入口 */}
        <DynamicGreeting />

        {/* EVA 状态洞察单行简报 */}
        <EvaSpeechBubble />

        {/* Bento Grid 主工作台：左 7 列（时间/系统/工具）+ 右 5 列（素材库/剪贴板） */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
          {/* 左列 */}
          <div className="flex flex-col gap-4 lg:col-span-7">
            <section className={CARD_CLASS}>
              <TimePulseHeatmap />
            </section>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <section className={CARD_CLASS}>
                <QuickSyncCard />
              </section>
              <section className={CARD_CLASS}>
                <QuickPowerCard />
              </section>
            </div>

            <section className={CARD_CLASS}>
              <QuickTools />
            </section>
          </div>

          {/* 右列 */}
          <div className="flex flex-col gap-4 lg:col-span-5">
            <section className={CARD_CLASS}>
              <QuickMediaCard />
            </section>

            <section className={CARD_CLASS}>
              <QuickClipsCard />
            </section>
          </div>
        </div>
      </div>
    </div>
  )
}
