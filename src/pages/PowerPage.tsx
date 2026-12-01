import React, { useState, useEffect, useCallback } from 'react'
import { Coffee, Moon, Monitor, Battery, BatteryCharging, Zap, Thermometer, Loader2, Cpu } from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import {
  powerService,
  formatRemaining,
  type AwakeStatus,
  type AwakeMode,
  type BatteryInfo,
  type TopProcess,
  type PowerGuardConfig,
} from '@/services/power'

// 模块级缓存：切页首帧直接渲染，后台静默刷新
let cacheAwake: AwakeStatus | null = null
let cacheBattery: BatteryInfo | null = null

const DURATIONS: { label: string; secs: number | null }[] = [
  { label: '30 分钟', secs: 1800 },
  { label: '1 小时', secs: 3600 },
  { label: '2 小时', secs: 7200 },
  { label: '4 小时', secs: 14400 },
  { label: '无限期', secs: null },
]

const LIMIT_PRESETS = [60, 70, 80, 90, 100]

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-card/60 p-3.5">
      <div className="text-xs font-medium text-zinc-500">{label}</div>
      <div className="text-xl font-bold mt-0.5">{value}</div>
      {sub && <div className="text-[11px] text-zinc-400 mt-0.5">{sub}</div>}
    </div>
  )
}

export function PowerPage(): React.ReactElement {
  const [awake, setAwake] = useState<AwakeStatus | null>(cacheAwake)
  const [battery, setBattery] = useState<BatteryInfo | null>(cacheBattery)
  const [procs, setProcs] = useState<TopProcess[]>([])
  const [guard, setGuard] = useState<PowerGuardConfig | null>(null)
  const [mode, setMode] = useState<AwakeMode>('display')
  const [durationSecs, setDurationSecs] = useState<number | null>(3600)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const [a, b] = await Promise.all([powerService.awakeStatus(), powerService.batteryInfo()])
      cacheAwake = a
      cacheBattery = b
      setAwake(a)
      setBattery(b)
    } catch (e) {
      console.error('[Power] 刷新失败', e)
    }
  }, [])

  useEffect(() => {
    refresh()
    powerService.getGuardConfig().then(setGuard).catch(() => {})
    powerService.topProcesses().then(setProcs).catch(() => {})
    const t1 = setInterval(refresh, 1000)
    const t2 = setInterval(() => powerService.topProcesses().then(setProcs).catch(() => {}), 5000)
    return () => {
      clearInterval(t1)
      clearInterval(t2)
    }
  }, [refresh])

  const toggleAwake = async () => {
    setBusy(true)
    setError(null)
    try {
      const next = awake?.active
        ? await powerService.awakeStop()
        : await powerService.awakeStart(mode, durationSecs)
      cacheAwake = next
      setAwake(next)
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }

  const updateGuard = (patch: Partial<PowerGuardConfig>) => {
    if (!guard) return
    const next = { ...guard, ...patch }
    setGuard(next)
    powerService.setGuardConfig(next).catch((e) => setError(String(e)))
  }

  const active = !!awake?.active
  const b = battery

  return (
    <div className="h-full flex flex-col min-h-0 space-y-4 overflow-y-auto pr-1">
      <div className="shrink-0 pb-3 border-b border-zinc-200 dark:border-zinc-800">
        <h2 className="text-xl font-semibold flex items-center gap-2">
          电源与唤醒
          {b && (
            <Badge variant="secondary" className="text-xs font-normal">
              {b.arch === 'apple_silicon' ? 'Apple Silicon' : 'Intel'}
            </Badge>
          )}
        </h2>
        <p className="text-sm text-zinc-500 mt-0.5">防止 Mac 息屏休眠，监控电池健康并守护充电上限</p>
      </div>

      {error && (
        <div className="p-2.5 rounded bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs">{error}</div>
      )}

      {/* 防息屏 */}
      <Card className="shrink-0">
        <CardContent className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 font-semibold text-sm">
              <Coffee className={`w-4 h-4 ${active ? 'text-amber-500' : 'text-zinc-400'}`} />
              保持唤醒
              {active && (
                <Badge variant="outline" className="text-xs font-normal text-amber-600 border-amber-500/30 bg-amber-500/10">
                  {awake?.mode === 'display' ? '防息屏' : '仅防待机'} · 剩余 {formatRemaining(awake?.remainingSecs ?? null)}
                </Badge>
              )}
            </div>
            <Button size="sm" disabled={busy} onClick={toggleAwake} variant={active ? 'outline' : 'default'} className="h-8 text-xs">
              {busy && <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />}
              {active ? '关闭' : '开启'}
            </Button>
          </div>

          <div className={`grid grid-cols-1 sm:grid-cols-2 gap-2 ${active ? 'opacity-50 pointer-events-none' : ''}`}>
            <button
              onClick={() => setMode('display')}
              className={`p-3 rounded-lg border text-left text-xs ${mode === 'display' ? 'border-amber-500 bg-amber-500/10' : 'border-border hover:bg-muted/50'}`}
            >
              <div className="flex items-center gap-1.5 font-semibold"><Monitor className="w-3.5 h-3.5" />防息屏 + 防休眠</div>
              <div className="text-zinc-500 mt-1">屏幕常亮，适合看日志、演示</div>
            </button>
            <button
              onClick={() => setMode('system')}
              className={`p-3 rounded-lg border text-left text-xs ${mode === 'system' ? 'border-amber-500 bg-amber-500/10' : 'border-border hover:bg-muted/50'}`}
            >
              <div className="flex items-center gap-1.5 font-semibold"><Moon className="w-3.5 h-3.5" />允许黑屏，系统不待机</div>
              <div className="text-zinc-500 mt-1">SSH / Mutagen / 后台任务不中断；合盖不休眠需接电源</div>
            </button>
          </div>

          <div className={`flex flex-wrap gap-1.5 ${active ? 'opacity-50 pointer-events-none' : ''}`}>
            {DURATIONS.map((d) => (
              <button
                key={d.label}
                onClick={() => setDurationSecs(d.secs)}
                className={`px-2.5 py-1 rounded border text-xs ${durationSecs === d.secs ? 'border-amber-500 bg-amber-500/10 font-semibold' : 'border-border text-zinc-500 hover:bg-muted/50'}`}
              >
                {d.label}
              </button>
            ))}
          </div>

          {guard && (
            <div className="flex items-center justify-between text-xs pt-2 border-t border-border/50">
              <span className="text-zinc-500">使用电池且电量低于</span>
              <div className="flex items-center gap-1.5">
                <Input
                  type="number"
                  min={0}
                  max={90}
                  value={guard.lowBatteryCutoff}
                  onChange={(e) => updateGuard({ lowBatteryCutoff: Number(e.target.value) || 0 })}
                  className="h-7 w-16 text-xs"
                />
                <span className="text-zinc-500">% 时自动关闭（0 = 不限制）</span>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* 电池 */}
      {b && !b.hasBattery ? (
        <Card className="shrink-0"><CardContent className="p-4 text-sm text-zinc-500">未检测到内置电池（台式机），仅提供防息屏功能。</CardContent></Card>
      ) : b ? (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 shrink-0">
            <Stat
              label="电量"
              value={`${b.percent.toFixed(0)}%`}
              sub={
                b.fullyCharged ? '已充满' : b.isCharging ? '充电中' : b.externalConnected ? '已接电源（未充电）' : '电池供电'
              }
            />
            <Stat
              label="实时功率"
              value={`${b.powerW >= 0 ? '+' : ''}${b.powerW.toFixed(1)} W`}
              sub={b.adapterWatts ? `适配器 ${b.adapterWatts}W` : undefined}
            />
            <Stat label="温度" value={`${b.temperatureC.toFixed(1)} °C`} sub={`${b.voltageV.toFixed(2)} V · ${b.currentA.toFixed(2)} A`} />
            <Stat
              label="电池健康"
              value={b.healthPercent ? `${b.healthPercent.toFixed(1)}%` : '-'}
              sub={`${b.maxMah}/${b.designMah} mAh · ${b.cycleCount} 次循环`}
            />
          </div>

          {b.timeRemainingMin !== null && (
            <div className="text-xs text-zinc-500 shrink-0 flex items-center gap-1.5">
              {b.isCharging ? <BatteryCharging className="w-3.5 h-3.5" /> : <Battery className="w-3.5 h-3.5" />}
              预计{b.isCharging ? '充满还需' : '可用'} {Math.floor(b.timeRemainingMin / 60)} 小时 {b.timeRemainingMin % 60} 分钟
              {b.lowPowerMode && <Badge variant="outline" className="text-[10px] font-normal ml-1">低电量模式</Badge>}
            </div>
          )}

          {/* 充电上限守卫 */}
          {guard && (
            <Card className="shrink-0">
              <CardContent className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 font-semibold text-sm">
                    <Zap className="w-4 h-4 text-emerald-500" /> 充电上限提醒
                  </div>
                  <Switch checked={guard.chargeLimitEnabled} onCheckedChange={(v) => updateGuard({ chargeLimitEnabled: v })} />
                </div>
                <p className="text-xs text-zinc-500">
                  接电源且电量达到上限时弹出提醒，建议拔电。为软件守卫，不修改 SMC，无需管理员权限，无法硬件停充。
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {LIMIT_PRESETS.map((v) => (
                    <button
                      key={v}
                      onClick={() => updateGuard({ chargeLimit: v })}
                      className={`px-2.5 py-1 rounded border text-xs ${guard.chargeLimit === v ? 'border-emerald-500 bg-emerald-500/10 font-semibold' : 'border-border text-zinc-500 hover:bg-muted/50'}`}
                    >
                      {v}%
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between text-xs pt-2 border-t border-border/50">
                  <span className="flex items-center gap-1.5 text-zinc-500"><Thermometer className="w-3.5 h-3.5" />电池温度高于</span>
                  <div className="flex items-center gap-1.5">
                    <Input
                      type="number"
                      min={30}
                      max={60}
                      value={guard.tempAlertC}
                      onChange={(e) => updateGuard({ tempAlertC: Number(e.target.value) || 40 })}
                      className="h-7 w-16 text-xs"
                    />
                    <span className="text-zinc-500">°C 时提醒</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Top 进程 */}
          <Card className="shrink-0">
            <CardContent className="p-4">
              <div className="flex items-center gap-2 font-semibold text-sm mb-2"><Cpu className="w-4 h-4 text-violet-500" />CPU 占用 Top 5（耗电参考）</div>
              <div className="space-y-1">
                {procs.map((p) => (
                  <div key={p.pid} className="flex items-center justify-between text-xs">
                    <span className="truncate">{p.name} <span className="text-zinc-400">#{p.pid}</span></span>
                    <span className="font-mono text-zinc-500">{p.cpu.toFixed(1)}%</span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </>
      ) : (
        <div className="flex items-center gap-2 text-xs text-zinc-500"><Loader2 className="w-4 h-4 animate-spin" />读取电池信息...</div>
      )}
    </div>
  )
}

export default PowerPage
