//! 电源管理：防息屏唤醒（caffeinate）+ 电池遥测 + 充电上限软件守卫
//!
//! - 防息屏：子进程 `caffeinate`，并用 `-w <eva_pid>` 绑定 EVA 进程，EVA 退出后系统锁自动释放。
//! - 电池遥测：解析 `ioreg -rn AppleSmartBattery`，兼容 Apple Silicon 与 Intel 的字段差异。
//! - 充电上限：软件守卫（超过上限 / 低电量时弹出 HUD 提醒），不写 SMC，无需管理员权限。

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager};

// ──────────────────────────────────────────────────
// 防息屏
// ──────────────────────────────────────────────────

struct AwakeState {
    child: Option<Child>,
    mode: String,
    started_at: u64,
    duration_secs: Option<u64>,
}

static AWAKE: Mutex<AwakeState> = Mutex::new(AwakeState {
    child: None,
    mode: String::new(),
    started_at: 0,
    duration_secs: None,
});

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AwakeStatus {
    pub active: bool,
    /// "display"：防息屏+防休眠；"system"：允许黑屏但系统不待机
    pub mode: String,
    pub started_at: u64,
    /// None 表示无限期
    pub duration_secs: Option<u64>,
    pub remaining_secs: Option<u64>,
}

fn awake_snapshot(st: &mut AwakeState) -> AwakeStatus {
    // 子进程已退出（定时到期 / 被外部杀掉）则清理
    if let Some(child) = st.child.as_mut() {
        if let Ok(Some(_)) = child.try_wait() {
            st.child = None;
        }
    }
    let active = st.child.is_some();
    let remaining = if active {
        st.duration_secs
            .map(|d| d.saturating_sub(now_secs().saturating_sub(st.started_at)))
    } else {
        None
    };
    AwakeStatus {
        active,
        mode: if active { st.mode.clone() } else { String::new() },
        started_at: if active { st.started_at } else { 0 },
        duration_secs: if active { st.duration_secs } else { None },
        remaining_secs: remaining,
    }
}

fn stop_awake_locked(st: &mut AwakeState) {
    if let Some(mut child) = st.child.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

#[tauri::command]
pub fn power_awake_status() -> AwakeStatus {
    let mut st = AWAKE.lock().unwrap();
    awake_snapshot(&mut st)
}

#[tauri::command]
pub fn power_awake_start(mode: String, duration_secs: Option<u64>) -> Result<AwakeStatus, String> {
    let flags: &[&str] = match mode.as_str() {
        "display" => &["-d", "-i"],
        "system" => &["-i", "-s"],
        _ => return Err("未知模式，仅支持 display / system".to_string()),
    };

    let mut st = AWAKE.lock().unwrap();
    stop_awake_locked(&mut st);

    let mut cmd = Command::new("/usr/bin/caffeinate");
    cmd.args(flags)
        .arg("-w")
        .arg(std::process::id().to_string());
    if let Some(secs) = duration_secs.filter(|s| *s > 0) {
        cmd.arg("-t").arg(secs.to_string());
    }
    let child = cmd
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("启动 caffeinate 失败: {}", e))?;

    st.child = Some(child);
    st.mode = mode;
    st.started_at = now_secs();
    st.duration_secs = duration_secs.filter(|s| *s > 0);
    Ok(awake_snapshot(&mut st))
}

#[tauri::command]
pub fn power_awake_stop() -> AwakeStatus {
    let mut st = AWAKE.lock().unwrap();
    stop_awake_locked(&mut st);
    awake_snapshot(&mut st)
}

// ──────────────────────────────────────────────────
// 电池遥测
// ──────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BatteryInfo {
    pub has_battery: bool,
    /// "apple_silicon" | "intel"
    pub arch: String,
    pub percent: f64,
    pub is_charging: bool,
    pub external_connected: bool,
    pub fully_charged: bool,
    pub cycle_count: i64,
    pub temperature_c: f64,
    pub voltage_v: f64,
    /// 正数充电，负数放电
    pub current_a: f64,
    pub power_w: f64,
    pub current_mah: i64,
    pub max_mah: i64,
    pub design_mah: i64,
    /// 与 macOS 系统设置一致的电池最大容量百分比（优先 system_profiler，回落原始容量比）
    pub health_percent: f64,
    /// AppleRawMaxCapacity / DesignCapacity 的原始底层百分比
    pub raw_health_percent: f64,
    pub adapter_watts: i64,
    /// 剩余时间（分钟），None 表示计算中或不适用
    pub time_remaining_min: Option<i64>,
    pub low_power_mode: bool,
}

/// 解析 ioreg 顶层 `"Key" = 数值/Yes/No` 行（嵌套字典行会被自然跳过）
fn parse_ioreg(text: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    for line in text.lines() {
        let line = line.trim();
        let Some(rest) = line.strip_prefix('"') else { continue };
        let Some(end) = rest.find('"') else { continue };
        let key = &rest[..end];
        let Some(value) = rest[end + 1..].trim().strip_prefix('=') else { continue };
        let value = value.trim();
        if value == "Yes" || value == "No" || value.parse::<i128>().is_ok() {
            map.entry(key.to_string()).or_insert_with(|| value.to_string());
        }
    }
    map
}

fn get_i64(m: &std::collections::HashMap<String, String>, k: &str) -> Option<i64> {
    let v = m.get(k)?;
    // 负电流在 ioreg 中以 u64 补码显示
    v.parse::<i64>()
        .ok()
        .or_else(|| v.parse::<u64>().ok().map(|u| u as i64))
}

fn get_bool(m: &std::collections::HashMap<String, String>, k: &str) -> bool {
    m.get(k).map(|v| v == "Yes").unwrap_or(false)
}

fn parse_adapter_watts(text: &str) -> i64 {
    // "AdapterDetails" = {...,"Watts"=90,...}
    for line in text.lines() {
        if line.contains("\"AdapterDetails\"") {
            if let Some(idx) = line.find("\"Watts\"=") {
                let tail = &line[idx + 8..];
                let num: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
                return num.parse().unwrap_or(0);
            }
        }
    }
    0
}

static SYS_HEALTH_CACHE: Mutex<(u64, Option<f64>)> = Mutex::new((0, None));

/// 读取 macOS 系统设置口径的 Maximum Capacity（缓存 5 分钟，避免高频调用 system_profiler）
fn cached_system_max_capacity() -> Option<f64> {
    let now = now_secs();
    if let Ok(cache) = SYS_HEALTH_CACHE.lock() {
        if cache.0 > 0 && now.saturating_sub(cache.0) < 300 {
            return cache.1;
        }
    }
    let parsed = Command::new("/usr/sbin/system_profiler")
        .args(["SPPowerDataType"])
        .output()
        .ok()
        .and_then(|o| {
            let text = String::from_utf8_lossy(&o.stdout);
            for line in text.lines() {
                let t = line.trim();
                if let Some(rest) = t.strip_prefix("Maximum Capacity:") {
                    let num = rest.trim().trim_end_matches('%').trim();
                    if let Ok(v) = num.parse::<f64>() {
                        if v > 0.0 && v <= 105.0 {
                            return Some(v);
                        }
                    }
                }
            }
            None
        });
    if let Ok(mut cache) = SYS_HEALTH_CACHE.lock() {
        *cache = (now, parsed);
    }
    parsed
}

fn low_power_mode_enabled() -> bool {
    Command::new("/usr/bin/pmset")
        .args(["-g"])
        .output()
        .ok()
        .map(|o| {
            String::from_utf8_lossy(&o.stdout).lines().any(|l| {
                let l = l.trim();
                (l.starts_with("lowpowermode") && l.ends_with('1'))
                    || (l.starts_with("powermode") && l.ends_with('1'))
            })
        })
        .unwrap_or(false)
}

pub fn read_battery() -> BatteryInfo {
    let arch = if cfg!(target_arch = "aarch64") {
        "apple_silicon"
    } else {
        "intel"
    };
    let mut info = BatteryInfo {
        arch: arch.to_string(),
        ..Default::default()
    };

    let Ok(out) = Command::new("/usr/sbin/ioreg")
        .args(["-rn", "AppleSmartBattery"])
        .output()
    else {
        return info;
    };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if text.trim().is_empty() {
        return info; // 台式机：无电池
    }
    let m = parse_ioreg(&text);
    let Some(max_raw) = get_i64(&m, "MaxCapacity") else {
        return info;
    };
    info.has_battery = true;

    // Apple Silicon：MaxCapacity=100（百分比），真实 mAh 在 AppleRaw* 字段
    // Intel：MaxCapacity / CurrentCapacity 直接是 mAh
    let raw_max = get_i64(&m, "AppleRawMaxCapacity");
    let raw_cur = get_i64(&m, "AppleRawCurrentCapacity");
    let cur_raw = get_i64(&m, "CurrentCapacity").unwrap_or(0);
    let (cur_mah, max_mah) = match (raw_cur, raw_max) {
        (Some(c), Some(mx)) if mx > 0 => (c, mx),
        _ => (cur_raw, max_raw),
    };
    info.current_mah = cur_mah;
    info.max_mah = max_mah;
    info.design_mah = get_i64(&m, "DesignCapacity").unwrap_or(0);
    info.percent = if max_raw <= 100 {
        cur_raw as f64
    } else if max_mah > 0 {
        (cur_mah as f64 / max_mah as f64 * 100.0).min(100.0)
    } else {
        0.0
    };
    if info.design_mah > 0 && max_mah > 0 {
        info.raw_health_percent = max_mah as f64 / info.design_mah as f64 * 100.0;
    }
    info.health_percent = cached_system_max_capacity().unwrap_or(info.raw_health_percent);

    info.is_charging = get_bool(&m, "IsCharging");
    info.external_connected = get_bool(&m, "ExternalConnected");
    info.fully_charged = get_bool(&m, "FullyCharged");
    info.cycle_count = get_i64(&m, "CycleCount").unwrap_or(0);
    // Temperature 单位 0.01°C
    info.temperature_c = get_i64(&m, "Temperature").unwrap_or(0) as f64 / 100.0;
    info.voltage_v = get_i64(&m, "Voltage").unwrap_or(0) as f64 / 1000.0;
    let amp_ma = get_i64(&m, "InstantAmperage")
        .or_else(|| get_i64(&m, "Amperage"))
        .unwrap_or(0);
    info.current_a = amp_ma as f64 / 1000.0;
    info.power_w = info.voltage_v * info.current_a;
    info.adapter_watts = parse_adapter_watts(&text);

    let key = if info.is_charging {
        "AvgTimeToFull"
    } else {
        "AvgTimeToEmpty"
    };
    info.time_remaining_min = get_i64(&m, key).filter(|v| *v > 0 && *v < 65535);
    info.low_power_mode = low_power_mode_enabled();
    info
}

#[tauri::command]
pub fn power_battery_info() -> BatteryInfo {
    read_battery()
}

/// 电池能耗 Top 进程（按 CPU 占用近似）
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct TopProcess {
    pub pid: u32,
    pub name: String,
    pub cpu: f64,
}

#[tauri::command]
pub fn power_top_processes() -> Vec<TopProcess> {
    let Ok(out) = Command::new("/bin/ps")
        .args(["-Aceo", "pid,pcpu,comm", "-r"])
        .output()
    else {
        return vec![];
    };
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .skip(1)
        .filter_map(|l| {
            let mut it = l.split_whitespace();
            let pid = it.next()?.parse().ok()?;
            let cpu: f64 = it.next()?.parse().ok()?;
            let name = it.collect::<Vec<_>>().join(" ");
            Some(TopProcess { pid, name, cpu })
        })
        .take(5)
        .collect()
}

// ──────────────────────────────────────────────────
// 守卫设置（持久化 + 后台线程）
// ──────────────────────────────────────────────────

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PowerGuardConfig {
    /// 是否启用充电上限提醒
    pub charge_limit_enabled: bool,
    pub charge_limit: u32,
    /// 高温提醒阈值（°C）
    pub temp_alert_c: f64,
    /// 防息屏期间使用电池且低于该电量时自动解除（0 = 关闭）
    pub low_battery_cutoff: u32,
}

impl Default for PowerGuardConfig {
    fn default() -> Self {
        Self {
            charge_limit_enabled: false,
            charge_limit: 80,
            temp_alert_c: 40.0,
            low_battery_cutoff: 20,
        }
    }
}

static GUARD_CONFIG: Mutex<Option<PowerGuardConfig>> = Mutex::new(None);
static GUARD_STARTED: AtomicBool = AtomicBool::new(false);
/// EVA 发起的软放电目标电量（`batt adapter disable`）：电量降至 <= 目标时自动执行 `batt adapter enable`
static DISCHARGE_TARGET: Mutex<Option<u32>> = Mutex::new(None);

fn config_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    Some(
        app.path()
            .app_data_dir()
            .ok()?
            .join("userData")
            .join("power")
            .join("guard.json"),
    )
}

fn load_config(app: &AppHandle) -> PowerGuardConfig {
    config_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn current_config(app: &AppHandle) -> PowerGuardConfig {
    let mut g = GUARD_CONFIG.lock().unwrap();
    if g.is_none() {
        *g = Some(load_config(app));
    }
    g.clone().unwrap()
}

#[tauri::command]
pub fn power_get_guard_config(app: AppHandle) -> PowerGuardConfig {
    current_config(&app)
}

#[tauri::command]
pub fn power_set_guard_config(app: AppHandle, config: PowerGuardConfig) -> Result<(), String> {
    let mut cfg = config;
    cfg.charge_limit = cfg.charge_limit.clamp(50, 100);
    cfg.low_battery_cutoff = cfg.low_battery_cutoff.min(90);
    if let Some(p) = config_path(&app) {
        if let Some(dir) = p.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let json = serde_json::to_string_pretty(&cfg).map_err(|e| e.to_string())?;
        std::fs::write(p, json).map_err(|e| e.to_string())?;
    }
    *GUARD_CONFIG.lock().unwrap() = Some(cfg);
    Ok(())
}

/// 应用退出时的安全兜底：如果 EVA 正在主导软放电，退出前恢复电源适配器直供，防止电池放空。
pub fn cleanup_on_exit() {
    let had_target = DISCHARGE_TARGET.lock().unwrap().take().is_some();
    if had_target {
        let _ = run_batt_args(&["adapter", "enable"]);
    }
}

/// 启动后台守卫线程（幂等）。每 10 秒检查一次软放电目标、温度告警与低电量解除防息屏。
pub fn init(app: &AppHandle) {
    if GUARD_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let mut last_temp_alert = 0u64;
        loop {
            std::thread::sleep(Duration::from_secs(10));
            let cfg = current_config(&app);
            let b = read_battery();
            if !b.has_battery {
                continue;
            }
            let now = now_secs();

            // 软放电自动停放守卫：降至目标上限后立即恢复适配器直供
            let target_opt = *DISCHARGE_TARGET.lock().unwrap();
            if let Some(target) = target_opt {
                if b.percent <= target as f64 {
                    *DISCHARGE_TARGET.lock().unwrap() = None;
                    if run_batt_args(&["adapter", "enable"]).is_ok() {
                        crate::toast::show(
                            &app,
                            "已放电至目标上限",
                            &format!("电量已降至 {:.0}%（目标 {}%），已自动恢复适配器直供", b.percent, target),
                        );
                    }
                } else {
                    // 若外部已手动恢复适配器，同步清理状态
                    let st = read_batt_status();
                    if st.adapter_enabled == Some(true) {
                        *DISCHARGE_TARGET.lock().unwrap() = None;
                    }
                }
            }

            if b.temperature_c >= cfg.temp_alert_c && now.saturating_sub(last_temp_alert) > 600 {
                last_temp_alert = now;
                crate::toast::warn(
                    &app,
                    "电池温度偏高",
                    &format!("当前 {:.1}°C，已超过 {:.0}°C 阈值", b.temperature_c, cfg.temp_alert_c),
                );
            }

            // 防息屏期间电池电量过低 → 自动解除
            if cfg.low_battery_cutoff > 0
                && !b.external_connected
                && b.percent <= cfg.low_battery_cutoff as f64
            {
                let mut st = AWAKE.lock().unwrap();
                if awake_snapshot(&mut st).active {
                    stop_awake_locked(&mut st);
                    drop(st);
                    crate::toast::warn(
                        &app,
                        "已自动关闭防息屏",
                        &format!("电量 {:.0}% 低于 {}%", b.percent, cfg.low_battery_cutoff),
                    );
                }
            }
        }
    });
}

// ──────────────────────────────────────────────────
// batt 硬件充电上限集成（Apple Silicon，只通过 batt CLI/daemon 控制，EVA 自身不提权）
// ──────────────────────────────────────────────────

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct BattStatus {
    pub installed: bool,
    pub daemon_running: bool,
    pub enabled: bool,
    pub upper_limit: Option<u32>,
    pub lower_limit: Option<u32>,
    pub charging: Option<bool>,
    pub plugged_in: Option<bool>,
    pub adapter_enabled: Option<bool>,
    /// 非空时表示正在执行临时充满（如 "full" / "100%"）
    pub one_time_charge: Option<String>,
    /// EVA 管理的软放电目标电量（降至该值以下自动恢复适配器直供）
    pub discharge_target: Option<u32>,
    /// 固件允许的档位（若 batt 返回固定集合则使用，否则给默认常见档位）
    pub allowed_limits: Vec<u32>,
    pub error: Option<String>,
}

fn find_batt_bin() -> Option<PathBuf> {
    let candidates = [
        "/opt/homebrew/bin/batt",
        "/usr/local/bin/batt",
        "/opt/homebrew/opt/batt/bin/batt",
    ];
    for c in candidates {
        let p = PathBuf::from(c);
        if p.is_file() {
            return Some(p);
        }
    }
    if let Ok(out) = Command::new("/usr/bin/which").arg("batt").output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                let p = PathBuf::from(s);
                if p.is_file() {
                    return Some(p);
                }
            }
        }
    }
    None
}

fn json_u32_at(val: &Value, pointers: &[&str]) -> Option<u32> {
    for ptr in pointers {
        if let Some(n) = val.pointer(ptr).and_then(|v| v.as_u64()) {
            return Some(n as u32);
        }
    }
    None
}

fn json_bool_at(val: &Value, pointers: &[&str]) -> Option<bool> {
    for ptr in pointers {
        if let Some(b) = val.pointer(ptr).and_then(|v| v.as_bool()) {
            return Some(b);
        }
    }
    None
}

fn json_str_at(val: &Value, pointers: &[&str]) -> Option<String> {
    for ptr in pointers {
        if let Some(s) = val.pointer(ptr).and_then(|v| v.as_str()) {
            let t = s.trim();
            if !t.is_empty() && t != "none" && t != "inactive" && t != "disabled" {
                return Some(t.to_string());
            }
        }
    }
    None
}

fn json_u32_vec_at(val: &Value, pointers: &[&str]) -> Vec<u32> {
    for ptr in pointers {
        if let Some(arr) = val.pointer(ptr).and_then(|v| v.as_array()) {
            let nums: Vec<u32> = arr
                .iter()
                .filter_map(|x| x.as_u64().map(|n| n as u32))
                .filter(|n| *n >= 50 && *n <= 100)
                .collect();
            if !nums.is_empty() {
                return nums;
            }
        }
    }
    vec![]
}

pub fn read_batt_status() -> BattStatus {
    let Some(bin) = find_batt_bin() else {
        return BattStatus {
            installed: false,
            allowed_limits: vec![60, 70, 80, 90],
            ..Default::default()
        };
    };

    let output = match Command::new(&bin).args(["status", "--json"]).output() {
        Ok(o) => o,
        Err(e) => {
            return BattStatus {
                installed: true,
                daemon_running: false,
                allowed_limits: vec![60, 70, 80, 90],
                error: Some(format!("执行 batt 失败: {}", e)),
                ..Default::default()
            };
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        return BattStatus {
            installed: true,
            daemon_running: false,
            allowed_limits: vec![60, 70, 80, 90],
            error: if msg.is_empty() {
                Some("batt 后台守护进程未运行".into())
            } else {
                Some(msg)
            },
            ..Default::default()
        };
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    let val: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(_) => {
            return BattStatus {
                installed: true,
                daemon_running: true,
                allowed_limits: vec![60, 70, 80, 90],
                error: Some("解析 batt status --json 失败".into()),
                ..Default::default()
            };
        }
    };

    let upper = json_u32_at(
        &val,
        &[
            "/configuration/upperLimitPercent",
            "/config/limit",
            "/config/upperLimit",
            "/config/upper_limit",
            "/limit",
            "/upperLimit",
            "/upper_limit",
            "/chargeLimit",
            "/charge_limit",
        ],
    );
    let lower = json_u32_at(
        &val,
        &[
            "/configuration/lowerLimitPercent",
            "/config/lowerLimit",
            "/config/lower_limit",
            "/lowerLimit",
            "/lower_limit",
        ],
    );
    let charging = json_bool_at(
        &val,
        &[
            "/charging/allowCharging",
            "/charging",
            "/battery/charging",
            "/state/charging",
        ],
    );
    let plugged_in = json_bool_at(
        &val,
        &[
            "/charging/pluggedIn",
            "/pluggedIn",
            "/plugged_in",
            "/battery/pluggedIn",
            "/state/pluggedIn",
        ],
    );
    let adapter_enabled = json_bool_at(
        &val,
        &[
            "/charging/useAdapter",
            "/adapter",
            "/adapterEnabled",
            "/adapter_enabled",
            "/state/adapter",
        ],
    );
    let one_time_charge = json_u32_at(
        &val,
        &[
            "/configuration/chargeOnceTargetPercent",
            "/config/chargeOnceTargetPercent",
        ],
    )
    .map(|pct| format!("{}%", pct))
    .or_else(|| {
        json_str_at(
            &val,
            &[
                "/oneTimeCharge",
                "/one_time_charge",
                "/chargeOnce",
                "/charge_once",
                "/state/oneTimeCharge",
            ],
        )
    });
    let mut allowed = json_u32_vec_at(
        &val,
        &[
            "/compatibility/allowedLimits",
            "/allowedLimits",
            "/allowed_limits",
            "/supportedLimits",
            "/supported_limits",
            "/nativeLimits",
            "/native_limits",
        ],
    );
    allowed.retain(|x| *x < 100);
    if allowed.is_empty() {
        allowed = vec![60, 70, 80, 90];
    }

    let enabled = json_bool_at(&val, &["/configuration/enabled", "/config/enabled"])
        .unwrap_or_else(|| upper.map(|u| u > 0 && u < 100).unwrap_or(false));

    // 若外部已手动恢复适配器，自动同步清理软放电目标
    let discharge_target = {
        let mut dt = DISCHARGE_TARGET.lock().unwrap();
        if adapter_enabled == Some(true) && dt.is_some() {
            *dt = None;
        }
        *dt
    };

    BattStatus {
        installed: true,
        daemon_running: true,
        enabled,
        upper_limit: upper,
        lower_limit: lower,
        charging,
        plugged_in,
        adapter_enabled,
        one_time_charge,
        discharge_target,
        allowed_limits: allowed,
        error: None,
    }
}

fn ensure_adapter_enabled_if_needed() {
    let had_target = DISCHARGE_TARGET.lock().unwrap().take().is_some();
    if had_target || read_batt_status().adapter_enabled == Some(false) {
        let _ = run_batt_args(&["adapter", "enable"]);
    }
}

fn run_batt_args(args: &[&str]) -> Result<BattStatus, String> {
    let bin = find_batt_bin().ok_or_else(|| "未安装 batt，请先运行 brew install batt".to_string())?;
    let out = Command::new(&bin)
        .args(args)
        .output()
        .map_err(|e| format!("执行 batt 失败: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if msg.is_empty() {
            format!("batt {:?} 执行失败", args)
        } else {
            msg
        });
    }
    Ok(read_batt_status())
}

#[tauri::command]
pub async fn power_batt_status() -> BattStatus {
    tauri::async_runtime::spawn_blocking(read_batt_status)
        .await
        .unwrap_or_default()
}

#[tauri::command]
pub async fn power_batt_set_limit(limit: u32) -> Result<BattStatus, String> {
    let clamped = limit.clamp(50, 100);
    tauri::async_runtime::spawn_blocking(move || {
        if clamped >= 100 {
            ensure_adapter_enabled_if_needed();
            run_batt_args(&["disable"])
        } else {
            let s = clamped.to_string();
            let res = run_batt_args(&["limit", &s])?;
            // 若正在软放电，同步调整目标；若当前电量已达新目标则立即恢复适配器
            let cur_target = *DISCHARGE_TARGET.lock().unwrap();
            if cur_target.is_some() {
                let b = read_battery();
                if b.percent <= clamped as f64 {
                    *DISCHARGE_TARGET.lock().unwrap() = None;
                    return run_batt_args(&["adapter", "enable"]);
                } else {
                    *DISCHARGE_TARGET.lock().unwrap() = Some(clamped);
                    return Ok(read_batt_status());
                }
            }
            Ok(res)
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn power_batt_disable() -> Result<BattStatus, String> {
    tauri::async_runtime::spawn_blocking(|| {
        ensure_adapter_enabled_if_needed();
        run_batt_args(&["disable"])
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn power_batt_charge_once(action: String) -> Result<BattStatus, String> {
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "full" => {
            ensure_adapter_enabled_if_needed();
            run_batt_args(&["charge", "full"])
        }
        "cancel" => run_batt_args(&["charge", "cancel"]),
        _ => Err("仅支持 full / cancel".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn power_batt_discharge(action: String, target: Option<u32>) -> Result<BattStatus, String> {
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "start" => {
            let st = read_batt_status();
            if !st.daemon_running {
                return Err("batt 守护进程未运行，无法启动软放电".into());
            }
            let goal = target.or(st.upper_limit).unwrap_or(80).clamp(50, 99);
            let b = read_battery();
            if b.has_battery && b.percent <= goal as f64 {
                return Err(format!("当前电量 {:.0}% 已不高于目标 {}%，无需软放电", b.percent, goal));
            }
            run_batt_args(&["adapter", "disable"])?;
            *DISCHARGE_TARGET.lock().unwrap() = Some(goal);
            Ok(read_batt_status())
        }
        "stop" => {
            *DISCHARGE_TARGET.lock().unwrap() = None;
            run_batt_args(&["adapter", "enable"])
        }
        _ => Err("仅支持 start / stop".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_real_battery() {
        let b = read_battery();
        println!("{:#?}", b);
        if b.has_battery {
            assert!(b.percent > 0.0 && b.percent <= 100.0);
            assert!(b.max_mah > 100, "max_mah 应为真实 mAh");
            assert!(b.health_percent > 30.0 && b.health_percent <= 110.0);
        }
    }

    #[test]
    fn negative_amperage_wraps() {
        let m = parse_ioreg("      \"InstantAmperage\" = 18446744073709551000\n");
        assert!(get_i64(&m, "InstantAmperage").unwrap() < 0);
    }

    #[test]
    fn read_real_batt_status() {
        let st = read_batt_status();
        println!("{:#?}", st);
        if st.installed && st.daemon_running {
            assert!(st.error.is_none());
        }
    }
}
