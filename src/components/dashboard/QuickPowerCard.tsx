import React, { useState, useEffect } from 'react'
import { Coffee, ChevronRight, BatteryCharging, Battery } from 'lucide-react'
import { powerService, formatRemaining, type AwakeStatus, type BatteryInfo } from '@/services/power'

export function QuickPowerCard(): React.ReactElement {
  const [awake, setAwake] = useState<AwakeStatus | null>(null)
  const [battery, setBattery] = useState<BatteryInfo | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try {
      const [a, b] = await Promise.all([powerService.awakeStatus(), powerService.batteryInfo()])
      setAwake(a)
      setBattery(b)
    } catch {
      /* 忽略 */
    }
  }

  useEffect(() => {
    load()
    const t = setInterval(load, 3000)
    return () => clearInterval(t)
  }, [])

  const toggle = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setBusy(true)
    try {
      setAwake(awake?.active ? await powerService.awakeStop() : await powerService.awakeStart('display', 3600))
    } finally {
      setBusy(false)
    }
  }

  const goPage = () =>
    window.dispatchEvent(new CustomEvent('navigate-to-page', { detail: { page: 'power' } }))

  const active = !!awake?.active

  return (
    <div onClick={goPage} className="group cursor-pointer select-none space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300">
          <Coffee className="h-3.5 w-3.5 text-amber-500" />
          <span>电源与唤醒</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={toggle}
            disabled={busy}
            className={`px-2 py-0.5 rounded-md text-[11px] font-medium transition-all ${
              active
                ? 'bg-amber-500/20 text-amber-600 dark:text-amber-400'
                : 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-500/20'
            }`}
          >
            {active ? `唤醒中 ${formatRemaining(awake?.remainingSecs ?? null)}` : '保持唤醒 1h'}
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-400 group-hover:text-amber-500 transition-colors" />
        </div>
      </div>
      <div className="p-3 rounded-xl bg-background/50 border border-black/[0.04] dark:border-white/[0.06] text-xs text-muted-foreground">
        {battery?.hasBattery ? (
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-1.5 font-medium text-foreground">
              {battery.isCharging ? <BatteryCharging className="w-3.5 h-3.5 text-emerald-500" /> : <Battery className="w-3.5 h-3.5" />}
              {battery.percent.toFixed(0)}%
            </span>
            <span className="font-mono">
              {battery.powerW >= 0 ? '+' : ''}
              {battery.powerW.toFixed(1)}W · {battery.temperatureC.toFixed(0)}°C · 健康 {battery.healthPercent.toFixed(0)}%
            </span>
          </div>
        ) : (
          <span>{battery ? '台式机：无内置电池' : '读取中...'}</span>
        )}
      </div>
    </div>
  )
}
