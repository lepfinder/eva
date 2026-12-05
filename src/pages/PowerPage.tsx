import React, { useState, useEffect, useCallback } from 'react'
import {
  Coffee,
  Moon,
  Monitor,
  Battery,
  BatteryCharging,
  ShieldCheck,
  Thermometer,
  Loader2,
  Cpu,
  Copy,
  Check,
  RefreshCw,
  Zap,
  Terminal,
  ArrowDownToLine,
  Plug,
} from 'lucide-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  powerService,
  formatRemaining,
  type AwakeStatus,
  type AwakeMode,
  type BatteryInfo,
  type TopProcess,
  type PowerGuardConfig,
  type BattStatus,
} from '@/services/power'

// 模块级缓存：切页首帧直接渲染，后台静默刷新
let cacheAwake: AwakeStatus | null = null
let cacheBattery: BatteryInfo | null = null
let cacheBatt: BattStatus | null = null

const DURATIONS: { label: string; secs: number | null }[] = [
  { label: '30 分钟', secs: 1800 },
  { label: '1 小时', secs: 3600 },
  { label: '2 小时', secs: 7200 },
  { label: '4 小时', secs: 14400 },
  { label: '无限期', secs: null },
]

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-card/60 p-3.5">
      <div className="text-xs font-medium text-zinc-500">{label}</div>
      <div className="text-xl font-bold mt-0.5">{value}</div>
      {sub && <div className="text-[11px] text-zinc-400 mt-0.5">{sub}</div>}
    </div>
  )
}

function formatHealth(val: number): string {
  if (!val || val <= 0) return '-'
  return Number.isInteger(val) ? `${val}%` : `${val.toFixed(1)}%`
}

export function PowerPage(): React.ReactElement {
  const [awake, setAwake] = useState<AwakeStatus | null>(cacheAwake)
  const [battery, setBattery] = useState<BatteryInfo | null>(cacheBattery)
  const [batt, setBatt] = useState<BattStatus | null>(cacheBatt)
  const [procs, setProcs] = useState<TopProcess[]>([])
  const [guard, setGuard] = useState<PowerGuardConfig | null>(null)
  const [mode, setMode] = useState<AwakeMode>('display')
  const [durationSecs, setDurationSecs] = useState<number | null>(3600)
  const [busy, setBusy] = useState(false)
  const [battBusy, setBattBusy] = useState(false)
  const [copiedCmd, setCopiedCmd] = useState(false)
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

  const refreshBatt = useCallback(async () => {
    try {
      const st = await powerService.battStatus()
      cacheBatt = st
      setBatt(st)
    } catch {
      /* ignore */
    }
  }, [])

  useEffect(() => {
    void refresh()
    void refreshBatt()
    powerService.getGuardConfig().then(setGuard).catch(() => {})
    powerService.topProcesses().then(setProcs).catch(() => {})
    const t1 = setInterval(() => void refresh(), 1000)
    const t2 = setInterval(() => {
      powerService.topProcesses().then(setProcs).catch(() => {})
      void refreshBatt()
    }, 5000)
    return () => {
      clearInterval(t1)
      clearInterval(t2)
    }
  }, [refresh, refreshBatt])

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

  const applyBattLimit = async (limit: number) => {
    setBattBusy(true)
    setError(null)
    try {
      const next = await powerService.battSetLimit(limit)
      cacheBatt = next
      setBatt(next)
    } catch (e) {
      setError(String(e))
    } finally {
      setBattBusy(false)
    }
  }

  const disableBatt = async () => {
    setBattBusy(true)
    setError(null)
    try {
      const next = await powerService.battDisable()
      cacheBatt = next
      setBatt(next)
    } catch (e) {
      setError(String(e))
    } finally {
      setBattBusy(false)
    }
  }

  const chargeOnce = async (action: 'full' | 'cancel') => {
    setBattBusy(true)
    setError(null)
    try {
      const next = await powerService.battChargeOnce(action)
      cacheBatt = next
      setBatt(next)
      void refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBattBusy(false)
    }
  }

  const toggleDischarge = async (action: 'start' | 'stop', target?: number) => {
    setBattBusy(true)
    setError(null)
    try {
      const next = await powerService.battDischarge(action, target)
      cacheBatt = next
      setBatt(next)
      void refresh()
    } catch (e) {
      setError(String(e))
    } finally {
      setBattBusy(false)
    }
  }

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd)
      setCopiedCmd(true)
      window.setTimeout(() => setCopiedCmd(false), 1800)
    } catch {
      /* ignore */
    }
  }

  const active = !!awake?.active
  const b = battery
  const limitPresets = batt?.allowedLimits?.length ? batt.allowedLimits : [60, 70, 80, 90]
  const setupCmd = batt?.installed
    ? 'sudo brew services start batt && batt limit 80'
    : 'brew install batt && sudo brew services start batt && batt limit 80'

  const isSoftDischarging = !!(
    batt?.daemonRunning &&
    (batt.adapterEnabled === false || batt.dischargeTarget !== null)
  )
  const dischargeGoal = batt?.dischargeTarget ?? batt?.upperLimit ?? 80
  const canStartDischarge = !!(
    b &&
    batt?.daemonRunning &&
    batt.enabled &&
    batt.upperLimit &&
    !batt.oneTimeCharge &&
    !isSoftDischarging &&
    b.externalConnected &&
    b.percent > batt.upperLimit
  )

  const batteryStatusSub = (() => {
    if (!b) return undefined
    if (isSoftDischarging) {
      return `软放电中 → 目标 ${dischargeGoal}%`
    }
    if (batt?.daemonRunning && batt.oneTimeCharge) {
      return `临时充满中 → ${batt.oneTimeCharge}`
    }
    if (batt?.daemonRunning && batt.enabled && batt.upperLimit && b.externalConnected && !b.isCharging) {
      return `适配器直供（已锁 ${batt.upperLimit}%）`
    }
    return b.fullyCharged
      ? '已充满'
      : b.isCharging
        ? '充电中'
        : b.externalConnected
          ? '已接电源（未充电）'
          : '电池供电'
  })()

  const powerSub = (() => {
    if (!b) return undefined
    const adapterPart = b.adapterWatts ? `适配器 ${b.adapterWatts}W` : ''
    if (Math.abs(b.powerW) < 0.05 && b.externalConnected && !b.isCharging) {
      return adapterPart ? `电源直供 · ${adapterPart}` : '电源直供（电池零负载）'
    }
    if (b.powerW > 0.05) {
      return adapterPart ? `电池充电中 · ${adapterPart}` : '电池充电中'
    }
    if (b.powerW < -0.05) {
      return isSoftDischarging ? '软断电放电中' : '电池放电中'
    }
    return adapterPart || undefined
  })()

  const battIntervalLine = (() => {
    if (!batt?.daemonRunning) return null
    const parts: string[] = []
    if (batt.enabled && batt.upperLimit) {
      parts.push(
        batt.lowerLimit && batt.lowerLimit < batt.upperLimit
          ? `上限 ${batt.upperLimit}% / 回充 ${batt.lowerLimit}%`
          : `上限 ${batt.upperLimit}%`
      )
    } else {
      parts.push('未设限充区间')
    }
    if (isSoftDischarging) {
      parts.push(
        batt.dischargeTarget !== null
          ? `当前：软断电放电中（降至 ${dischargeGoal}% 后 EVA 自动恢复插电直供）`
          : '当前：适配器已由外部软断电（未托管自动恢复，请适时点「停止放电」恢复插电）'
      )
    } else if (batt.oneTimeCharge) {
      parts.push(`当前：临时充满至 ${batt.oneTimeCharge}，完成后自动恢复限充`)
    } else if (batt.pluggedIn && batt.adapterEnabled && batt.charging === false) {
      parts.push('当前：适配器直供（已暂停向电池充电）')
    } else if (batt.pluggedIn && batt.charging) {
      parts.push('当前：正在向电池充电')
    } else if (batt.pluggedIn === false) {
      parts.push('当前：未接电源（电池供电）')
    }
    return parts.join(' · ')
  })()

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
        <p className="text-sm text-zinc-500 mt-0.5">防止 Mac 息屏休眠，监控电池健康并协同 batt 管理硬件充电上限</p>
      </div>

      {error && (
        <div className="p-2.5 rounded bg-rose-500/10 border border-rose-500/20 text-rose-500 text-xs whitespace-pre-wrap">{error}</div>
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
              sub={batteryStatusSub}
            />
            <Stat
              label="电池净功率"
              value={`${b.powerW >= 0 ? '+' : ''}${b.powerW.toFixed(1)} W`}
              sub={powerSub}
            />
            <Stat label="温度" value={`${b.temperatureC.toFixed(1)} °C`} sub={`${b.voltageV.toFixed(2)} V · ${b.currentA.toFixed(2)} A`} />
            <Stat
              label="电池健康（系统口径）"
              value={formatHealth(b.healthPercent)}
              sub={`原始 ${b.maxMah}/${b.designMah} mAh${b.rawHealthPercent > 0 ? ` (${b.rawHealthPercent.toFixed(1)}%)` : ''} · ${b.cycleCount} 次循环`}
            />
          </div>

          {b.timeRemainingMin !== null && (
            <div className="text-xs text-zinc-500 shrink-0 flex items-center gap-1.5">
              {b.isCharging ? <BatteryCharging className="w-3.5 h-3.5" /> : <Battery className="w-3.5 h-3.5" />}
              预计{b.isCharging ? '充满还需' : '可用'} {Math.floor(b.timeRemainingMin / 60)} 小时 {b.timeRemainingMin % 60} 分钟
              {b.lowPowerMode && <Badge variant="outline" className="text-[10px] font-normal ml-1">低电量模式</Badge>}
            </div>
          )}

          {/* 硬件充电上限（batt） */}
          <Card className="shrink-0">
            <CardContent className="p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <ShieldCheck className={`w-4 h-4 ${batt?.daemonRunning && batt.enabled ? 'text-emerald-500' : 'text-zinc-400'}`} />
                  硬件充电上限
                  <Badge variant="outline" className="text-[10px] font-mono font-normal">
                    batt
                  </Badge>
                  {batt?.daemonRunning ? (
                    isSoftDischarging ? (
                      <Badge className="text-[10px] font-normal bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30">
                        软放电中 → {dischargeGoal}%
                      </Badge>
                    ) : batt.oneTimeCharge ? (
                      <Badge className="text-[10px] font-normal bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30">
                        临时充满中（{batt.oneTimeCharge}）
                      </Badge>
                    ) : batt.enabled && batt.upperLimit ? (
                      <Badge className="text-[10px] font-normal bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30">
                        已锁 {batt.upperLimit}% 硬件停充
                      </Badge>
                    ) : (
                      <Badge variant="secondary" className="text-[10px] font-normal">
                        未限制（充至 100%）
                      </Badge>
                    )
                  ) : (
                    <Badge variant="secondary" className="text-[10px] font-normal text-muted-foreground">
                      {batt?.installed ? '服务未启动' : '未安装'}
                    </Badge>
                  )}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs text-muted-foreground"
                  disabled={battBusy}
                  onClick={() => void refreshBatt()}
                  title="刷新 batt 状态"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${battBusy ? 'animate-spin' : ''}`} />
                </Button>
              </div>

              {batt?.daemonRunning ? (
                <>
                  <div className="space-y-1 text-xs text-zinc-500">
                    <p>
                      由 Apple Silicon 底层 <span className="font-mono">batt</span> 守护进程直接控制 SMC 硬件停充，达到上限后走电源适配器直供，保护长期插电的电池寿命。
                    </p>
                    {battIntervalLine && (
                      <p className="text-[11px] text-foreground/75 font-medium tabular-nums">
                        {battIntervalLine}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {limitPresets.map((v) => {
                        const isActive = batt.enabled && batt.upperLimit === v && !batt.oneTimeCharge
                        return (
                          <button
                            key={v}
                            disabled={battBusy}
                            onClick={() => void applyBattLimit(v)}
                            className={`px-2.5 py-1 rounded border text-xs transition-colors ${
                              isActive
                                ? 'border-emerald-500 bg-emerald-500/10 font-semibold text-emerald-700 dark:text-emerald-300'
                                : 'border-border text-zinc-500 hover:bg-muted/50'
                            }`}
                          >
                            {v}%
                          </button>
                        )
                      })}
                      <button
                        disabled={battBusy}
                        onClick={() => void disableBatt()}
                        className={`px-2.5 py-1 rounded border text-xs transition-colors ${
                          !batt.enabled && !batt.oneTimeCharge
                            ? 'border-zinc-500 bg-muted font-semibold text-foreground'
                            : 'border-border text-zinc-500 hover:bg-muted/50'
                        }`}
                      >
                        不限制 (100%)
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {isSoftDischarging ? (
                        <Button
                          size="sm"
                          variant="default"
                          className="h-7 text-xs bg-amber-600 hover:bg-amber-700 text-white"
                          disabled={battBusy}
                          onClick={() => void toggleDischarge('stop')}
                          title="立即恢复电源适配器供电（执行 batt adapter enable）"
                        >
                          <Plug className="w-3 h-3 mr-1" />
                          停止放电（恢复插电）
                        </Button>
                      ) : canStartDischarge ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs border-amber-500/40 text-amber-700 dark:text-amber-300 hover:bg-amber-500/10"
                          disabled={battBusy}
                          onClick={() => void toggleDischarge('start', batt.upperLimit ?? 80)}
                          title={`不断线软切断适配器并放电，电量降至 ${batt.upperLimit}% 后 EVA 自动恢复适配器直供（注意：合盖外接显示器时软断电会触发系统休眠）`}
                        >
                          <ArrowDownToLine className="w-3 h-3 mr-1" />
                          放电至 {batt.upperLimit}%
                        </Button>
                      ) : null}

                      {batt.oneTimeCharge ? (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          disabled={battBusy}
                          onClick={() => void chargeOnce('cancel')}
                        >
                          取消临时充满
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          disabled={battBusy || !batt.enabled}
                          onClick={() => void chargeOnce('full')}
                          title="出差前临时充满一次 100%，充满后自动恢复原限充上限"
                        >
                          <Zap className="w-3 h-3 mr-1 text-amber-500" />
                          临时充满一次
                        </Button>
                      )}
                    </div>
                  </div>
                  {(isSoftDischarging || canStartDischarge) && (
                    <p className="text-[11px] text-muted-foreground">
                      {isSoftDischarging && batt.dischargeTarget === null
                        ? `当前软断电由外部命令触发，EVA 不会自动恢复；如需自动停放，可先点「停止放电」再点「放电至 ${batt.upperLimit ?? 80}%」。`
                        : `软放电无需拔线，电量降至 ${dischargeGoal}% 后 EVA 会自动恢复适配器直供（退出 EVA 时也会自动恢复）；合盖外接显示器时软断电会触发休眠。`}
                    </p>
                  )}
                </>
              ) : (
                <div className="rounded-lg border border-dashed border-border/80 bg-muted/20 p-3 space-y-2 text-xs">
                  <div className="flex items-center gap-1.5 text-foreground/90 font-medium">
                    <Terminal className="w-3.5 h-3.5 text-muted-foreground" />
                    {batt?.installed
                      ? '已检测到 batt，请在终端执行一次以下命令启动系统守护进程（需输入管理员密码，开机自启后 EVA 即可免密控制）：'
                      : '当前未检测到 batt，可在终端安装开源 batt 启用 Apple Silicon 硬件 80% 停充：'}
                  </div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 rounded bg-background border px-2.5 py-1.5 font-mono text-[11px] text-foreground select-all truncate">
                      {setupCmd}
                    </code>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-7 px-2.5 text-xs shrink-0"
                      onClick={() => void copyCommand(setupCmd)}
                    >
                      {copiedCmd ? (
                        <>
                          <Check className="w-3.5 h-3.5 mr-1 text-emerald-500" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5 mr-1" />
                          复制命令
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              )}

              {guard && (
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
              )}
            </CardContent>
          </Card>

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
