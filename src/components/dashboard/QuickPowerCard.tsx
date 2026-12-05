import React, { useState, useEffect } from 'react'
import { Coffee, ChevronRight, BatteryCharging, Battery } from 'lucide-react'
import {
  powerService,
  formatRemaining,
  type AwakeStatus,
  type BatteryInfo,
  type BattStatus,
} from '@/services/power'

export function QuickPowerCard(): React.ReactElement {
  const [awake, setAwake] = useState<AwakeStatus | null>(null)
  const [battery, setBattery] = useState<BatteryInfo | null>(null)
  const [batt, setBatt] = useState<BattStatus | null>(null)
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try {
      const [a, b, bt] = await Promise.all([
        powerService.awakeStatus(),
        powerService.batteryInfo(),
        powerService.battStatus().catch(() => null),
      ])
      setAwake(a)
      setBattery(b)
      if (bt) setBatt(bt)
    } catch {
      /* 忽略 */
    }
  }

  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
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
  const isSoftDischarging = !!(
    batt?.daemonRunning &&
    (batt.adapterEnabled === false || batt.dischargeTarget !== null)
  )
  const dischargeGoal = batt?.dischargeTarget ?? batt?.upperLimit ?? 80
  const battLimited = !!(batt?.daemonRunning && batt.enabled && batt.upperLimit && !batt.oneTimeCharge)

  return (
    <div onClick={goPage} className="group cursor-pointer select-none space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-300 min-w-0">
          <Coffee className="h-3.5 w-3.5 text-amber-500 shrink-0" />
          <span className="truncate">电源与唤醒</span>
          {isSoftDischarging ? (
            <span
              className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[10px] leading-none font-medium shrink-0 tabular-nums"
              title={`正在软放电，降至 ${dischargeGoal}% 后自动恢复电源适配器直供`}
            >
              放电→{dischargeGoal}%
            </span>
          ) : battLimited ? (
            <span
              className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-[10px] leading-none font-medium shrink-0 tabular-nums"
              title={`batt 硬件限充已开启：上限 ${batt?.upperLimit}%`}
            >
              限 {batt?.upperLimit}%
            </span>
          ) : null}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={toggle}
            disabled={busy}
            className={`px-2 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap transition-all ${
              active
                ? 'bg-amber-500/20 text-amber-600 dark:text-amber-400'
                : 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-500/20'
            }`}
          >
            {active ? `唤醒中 ${formatRemaining(awake?.remainingSecs ?? null)}` : '保持唤醒 1h'}
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-zinc-400 group-hover:text-amber-500 transition-colors shrink-0" />
        </div>
      </div>

      <div className="p-3 rounded-xl bg-background/50 border border-black/[0.04] dark:border-white/[0.06] text-xs text-muted-foreground">
        {battery?.hasBattery ? (
          <div className="flex items-center justify-between gap-2 w-full min-w-0">
            <span className="flex items-center gap-1.5 font-medium text-foreground shrink-0 whitespace-nowrap tabular-nums">
              {battery.isCharging ? (
                <BatteryCharging className="w-3.5 h-3.5 text-emerald-500 shrink-0" />
              ) : (
                <Battery className="w-3.5 h-3.5 shrink-0" />
              )}
              {battery.percent.toFixed(0)}%
            </span>
            <span
              className="text-[11px] text-muted-foreground tabular-nums whitespace-nowrap truncate"
              title={`功率 ${battery.powerW >= 0 ? '+' : ''}${battery.powerW.toFixed(1)}W · 温度 ${battery.temperatureC.toFixed(1)}°C · 电池健康 ${battery.healthPercent.toFixed(0)}%`}
            >
              {battery.powerW >= 0 ? '+' : ''}
              {battery.powerW.toFixed(1)}W · {battery.temperatureC.toFixed(0)}°C · 健康 {battery.healthPercent.toFixed(0)}%
            </span>
          </div>
        ) : (
          <span className="block truncate">{battery ? '台式机：无内置电池' : '读取中...'}</span>
        )}
      </div>
    </div>
  )
}
