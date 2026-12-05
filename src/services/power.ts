import { invoke } from '@tauri-apps/api/core'

export type AwakeMode = 'display' | 'system'

export interface AwakeStatus {
  active: boolean
  mode: AwakeMode | ''
  startedAt: number
  durationSecs: number | null
  remainingSecs: number | null
}

export interface BatteryInfo {
  hasBattery: boolean
  arch: 'apple_silicon' | 'intel'
  percent: number
  isCharging: boolean
  externalConnected: boolean
  fullyCharged: boolean
  cycleCount: number
  temperatureC: number
  voltageV: number
  currentA: number
  powerW: number
  currentMah: number
  maxMah: number
  designMah: number
  healthPercent: number
  rawHealthPercent: number
  adapterWatts: number
  timeRemainingMin: number | null
  lowPowerMode: boolean
}

export interface BattStatus {
  installed: boolean
  daemonRunning: boolean
  enabled: boolean
  upperLimit: number | null
  lowerLimit: number | null
  charging: boolean | null
  pluggedIn: boolean | null
  adapterEnabled: boolean | null
  oneTimeCharge: string | null
  dischargeTarget: number | null
  allowedLimits: number[]
  error: string | null
}

export interface TopProcess {
  pid: number
  name: string
  cpu: number
}

export interface PowerGuardConfig {
  chargeLimitEnabled: boolean
  chargeLimit: number
  tempAlertC: number
  lowBatteryCutoff: number
}

export const powerService = {
  awakeStatus: () => invoke<AwakeStatus>('power_awake_status'),
  awakeStart: (mode: AwakeMode, durationSecs: number | null) =>
    invoke<AwakeStatus>('power_awake_start', { mode, durationSecs }),
  awakeStop: () => invoke<AwakeStatus>('power_awake_stop'),
  batteryInfo: () => invoke<BatteryInfo>('power_battery_info'),
  topProcesses: () => invoke<TopProcess[]>('power_top_processes'),
  getGuardConfig: () => invoke<PowerGuardConfig>('power_get_guard_config'),
  setGuardConfig: (config: PowerGuardConfig) =>
    invoke<void>('power_set_guard_config', { config }),
  battStatus: () => invoke<BattStatus>('power_batt_status'),
  battSetLimit: (limit: number) => invoke<BattStatus>('power_batt_set_limit', { limit }),
  battDisable: () => invoke<BattStatus>('power_batt_disable'),
  battChargeOnce: (action: 'full' | 'cancel') =>
    invoke<BattStatus>('power_batt_charge_once', { action }),
  battDischarge: (action: 'start' | 'stop', target?: number) =>
    invoke<BattStatus>('power_batt_discharge', { action, target: target ?? null }),
}

export function formatRemaining(secs: number | null): string {
  if (secs === null) return '无限期'
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}
