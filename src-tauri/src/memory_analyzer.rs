use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::process::Command;

// ==================== Types ====================

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDetail {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    /// 真实物理内存占用（macOS phys_footprint，与活动监视器同源；降级时为 RSS），单位 bytes
    pub rss: u64,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AppMemoryGroup {
    pub name: String,
    pub total_rss: u64, // bytes (phys_footprint 汇总)
    pub formatted_rss: String,
    pub process_count: u32,
    pub processes: Vec<ProcessDetail>,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SystemMemoryInfo {
    pub total: u64,
    pub used: u64,
    pub available: u64,
    pub percent: f64,
    pub swap_total: u64,
    pub swap_used: u64,
    pub app_memory: Option<u64>,
    pub wired: Option<u64>,
    pub compressed: Option<u64>,
    pub cached: Option<u64>,
    pub active: Option<u64>,
    pub inactive: Option<u64>,
    /// macOS 内存压力等级："normal" | "warn" | "critical"
    pub pressure_level: String,
    /// 进程内存计量口径："phys_footprint" | "rss"
    pub metric_source: String,
}

#[derive(Serialize, Debug)]
pub struct MemoryAnalysisResult {
    pub system: SystemMemoryInfo,
    pub apps: Vec<AppMemoryGroup>,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProcessInspection {
    pub pid: u32,
    pub ppid: Option<u32>,
    pub role: Option<String>,
    pub project_label: Option<String>,
    pub cwd: Option<String>,
    pub ports: Vec<u16>,
    pub elapsed: Option<String>,
    pub elapsed_secs: Option<u64>,
    pub cpu_percent: Option<f64>,
    pub summary: Option<String>,
    pub command_line: String,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProcessLineageNode {
    pub pid: u32,
    pub ppid: u32,
    pub name: String,
    pub role: Option<String>,
    pub project_label: Option<String>,
    pub ports: Vec<u16>,
    pub elapsed: Option<String>,
    pub cpu_percent: Option<f64>,
    pub summary: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ProcessLineage {
    pub target_pid: u32,
    /// 从顶层祖先到目标进程自身的血缘链
    pub ancestors: Vec<ProcessLineageNode>,
    /// 目标进程的直接子进程（最多 12 个）
    pub children: Vec<ProcessLineageNode>,
}

// ==================== Helpers ====================

fn format_bytes(bytes: u64) -> String {
    const GB: u64 = 1024 * 1024 * 1024;
    const MB: u64 = 1024 * 1024;
    const KB: u64 = 1024;
    if bytes >= GB {
        format!("{:.2} GB", bytes as f64 / GB as f64)
    } else if bytes >= MB {
        format!("{:.1} MB", bytes as f64 / MB as f64)
    } else if bytes >= KB {
        format!("{:.1} KB", bytes as f64 / KB as f64)
    } else {
        format!("{} B", bytes)
    }
}

fn run_cmd(program: &str, args: &[&str]) -> Option<String> {
    let output = Command::new(program)
        .args(args)
        .env("LC_CTYPE", "UTF-8")
        .output()
        .ok()?;
    if output.status.success() || !output.stdout.is_empty() {
        Some(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        None
    }
}

fn sysctl_u64(key: &str) -> Option<u64> {
    let out = run_cmd("/usr/sbin/sysctl", &["-n", key])
        .or_else(|| run_cmd("sysctl", &["-n", key]))?;
    out.trim().parse().ok()
}

fn parse_vm_stat_line(line: &str) -> Option<u64> {
    let colon = line.find(':')?;
    let val_str = line[colon + 1..].trim().trim_end_matches('.');
    val_str.parse().ok()
}

/// 解析类似 "2048.00M" / "1841M+" / "640K-" / "1.5G" 为 bytes
fn parse_size_with_suffix(s: &str) -> u64 {
    let s = s.trim().trim_end_matches(|c| c == '+' || c == '-');
    let num_end = s
        .find(|c: char| !c.is_ascii_digit() && c != '.')
        .unwrap_or(s.len());
    let num: f64 = s[..num_end].parse().unwrap_or(0.0);
    let suffix = s[num_end..].trim().to_uppercase();
    match suffix.as_str() {
        "T" | "TB" => (num * 1024.0 * 1024.0 * 1024.0 * 1024.0) as u64,
        "G" | "GB" => (num * 1024.0 * 1024.0 * 1024.0) as u64,
        "M" | "MB" => (num * 1024.0 * 1024.0) as u64,
        "K" | "KB" => (num * 1024.0) as u64,
        _ => num as u64,
    }
}

fn get_swap_info() -> (u64, u64) {
    let out = run_cmd("/usr/sbin/sysctl", &["-n", "vm.swapusage"])
        .or_else(|| run_cmd("sysctl", &["-n", "vm.swapusage"]));
    if let Some(out) = out {
        let total = extract_swap_field(&out, "total");
        let used = extract_swap_field(&out, "used");
        return (total, used);
    }
    (0, 0)
}

fn extract_swap_field(s: &str, field: &str) -> u64 {
    let pattern = format!("{} = ", field);
    if let Some(start) = s.find(&pattern) {
        let rest = &s[start + pattern.len()..];
        let end = rest.find("  ").unwrap_or(rest.len());
        return parse_size_with_suffix(&rest[..end]);
    }
    0
}

fn get_pressure_level() -> String {
    match sysctl_u64("kern.memorystatus_vm_pressure_level").unwrap_or(1) {
        4 => "critical".to_string(),
        2 => "warn".to_string(),
        _ => "normal".to_string(),
    }
}

/// 与 macOS 活动监视器口径对齐的系统内存统计：
/// - App 内存 = (Anonymous pages - Pages purgeable) * page_size
/// - 已缓存文件 = (File-backed pages + Pages purgeable) * page_size
/// - 联动内存 = Pages wired down * page_size
/// - 被压缩 = Pages occupied by compressor * page_size
/// - 已使用内存 = App 内存 + 联动内存 + 被压缩
/// - 可用内存 = (Pages free + Pages speculative) * page_size + 已缓存文件
fn get_system_memory(metric_source: &str) -> SystemMemoryInfo {
    let total = sysctl_u64("hw.memsize").unwrap_or(0);
    let page_size = sysctl_u64("hw.pagesize").unwrap_or(16384);

    let mut free_pages: u64 = 0;
    let mut active_pages: u64 = 0;
    let mut inactive_pages: u64 = 0;
    let mut wired_pages: u64 = 0;
    let mut speculative_pages: u64 = 0;
    let mut purgeable_pages: u64 = 0;
    let mut file_backed_pages: u64 = 0;
    let mut anonymous_pages: u64 = 0;
    let mut compressor_pages: u64 = 0;

    let vm_out = run_cmd("/usr/bin/vm_stat", &[]).or_else(|| run_cmd("vm_stat", &[]));
    if let Some(vm_out) = vm_out {
        for line in vm_out.lines() {
            if let Some(val) = parse_vm_stat_line(line) {
                if line.starts_with("Pages free:") {
                    free_pages = val;
                } else if line.starts_with("Pages active:") {
                    active_pages = val;
                } else if line.starts_with("Pages inactive:") {
                    inactive_pages = val;
                } else if line.starts_with("Pages wired down:") {
                    wired_pages = val;
                } else if line.starts_with("Pages speculative:") {
                    speculative_pages = val;
                } else if line.starts_with("Pages purgeable:") {
                    purgeable_pages = val;
                } else if line.starts_with("File-backed pages:") {
                    file_backed_pages = val;
                } else if line.starts_with("Anonymous pages:") {
                    anonymous_pages = val;
                } else if line.starts_with("Pages occupied by compressor:") {
                    compressor_pages = val;
                }
            }
        }
    }

    // 若系统较旧未输出 Anonymous pages，降级用 vm.page_pageable_internal_count 或 (active+inactive-file_backed)
    let internal_pages = if anonymous_pages > 0 {
        anonymous_pages
    } else if let Some(v) = sysctl_u64("vm.page_pageable_internal_count") {
        v
    } else {
        (active_pages + inactive_pages).saturating_sub(file_backed_pages)
    };

    let app_memory = internal_pages.saturating_sub(purgeable_pages) * page_size;
    let wired_bytes = wired_pages * page_size;
    let compressed_bytes = compressor_pages * page_size;
    let cached_bytes = (file_backed_pages + purgeable_pages) * page_size;
    let free_bytes = (free_pages + speculative_pages) * page_size;

    let used = app_memory + wired_bytes + compressed_bytes;
    let available = free_bytes + cached_bytes;
    let percent = if total > 0 {
        ((used as f64 / total as f64) * 100.0).min(100.0)
    } else {
        0.0
    };

    let (swap_total, swap_used) = get_swap_info();
    let pressure_level = get_pressure_level();

    SystemMemoryInfo {
        total,
        used,
        available,
        percent,
        swap_total,
        swap_used,
        app_memory: Some(app_memory),
        wired: Some(wired_bytes),
        compressed: Some(compressed_bytes),
        cached: Some(cached_bytes),
        active: Some(active_pages * page_size),
        inactive: Some(inactive_pages * page_size),
        pressure_level,
        metric_source: metric_source.to_string(),
    }
}

// ==================== 进程物理内存 (phys_footprint) 与进程树聚合 ====================

/// 通过 `/usr/bin/top -l 1 -stats pid,mem` 获取与活动监视器同源的 phys_footprint（bytes）
fn collect_top_footprints() -> HashMap<u32, u64> {
    let mut map = HashMap::new();
    let out = run_cmd("/usr/bin/top", &["-l", "1", "-stats", "pid,mem"])
        .or_else(|| run_cmd("top", &["-l", "1", "-stats", "pid,mem"]));
    let Some(out) = out else {
        return map;
    };

    let mut in_table = false;
    for line in out.lines() {
        let trimmed = line.trim();
        if !in_table {
            if trimmed.starts_with("PID") && trimmed.contains("MEM") {
                in_table = true;
            }
            continue;
        }
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(pid_s) = parts.next() else { continue };
        let Some(mem_s) = parts.next() else { continue };
        if let Ok(pid) = pid_s.parse::<u32>() {
            let bytes = parse_size_with_suffix(mem_s);
            map.insert(pid, bytes);
        }
    }
    map
}

#[derive(Debug, Clone)]
struct RawProcess {
    pid: u32,
    ppid: u32,
    rss_bytes: u64,
    comm: String,
}

/// 读取全部进程的 pid / ppid / rss / 完整路径
fn collect_ps_processes() -> HashMap<u32, RawProcess> {
    let mut map = HashMap::new();
    let out = run_cmd("/bin/ps", &["-axo", "pid=,ppid=,rss=,comm="])
        .or_else(|| run_cmd("ps", &["-axo", "pid=,ppid=,rss=,comm="]));
    let Some(out) = out else {
        return map;
    };

    for line in out.lines() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() {
            continue;
        }
        // 前 3 个空白分隔字段分别为 pid、ppid、rss(KB)，剩余完整内容保留空格作为 comm 路径
        let mut rest = trimmed;
        let Some((pid_s, r1)) = split_first_token(rest) else { continue };
        rest = r1;
        let Some((ppid_s, r2)) = split_first_token(rest) else { continue };
        rest = r2;
        let Some((rss_s, comm_rest)) = split_first_token(rest) else { continue };

        let Ok(pid) = pid_s.parse::<u32>() else { continue };
        let Ok(ppid) = ppid_s.parse::<u32>() else { continue };
        let Ok(rss_kb) = rss_s.parse::<u64>() else { continue };
        let comm = comm_rest.trim().to_string();
        if comm.is_empty() {
            continue;
        }

        map.insert(
            pid,
            RawProcess {
                pid,
                ppid,
                rss_bytes: rss_kb * 1024,
                comm,
            },
        );
    }
    map
}

fn split_first_token(s: &str) -> Option<(&str, &str)> {
    let s = s.trim_start();
    if s.is_empty() {
        return None;
    }
    match s.find(char::is_whitespace) {
        Some(idx) => Some((&s[..idx], s[idx..].trim_start())),
        None => Some((s, "")),
    }
}

/// 从完整可执行路径中提取最外层 `.app` 应用名。
/// 例：`/Applications/Google Chrome Dev.app/Contents/Frameworks/.../Google Chrome Helper.app/...`
/// -> `Some("Google Chrome Dev")`
fn extract_outermost_app_name(comm: &str) -> Option<String> {
    let app_idx = comm.find(".app/")?;
    let prefix = &comm[..app_idx];
    let name = prefix.rsplit('/').next().unwrap_or(prefix).trim();
    if name.is_empty() {
        None
    } else {
        Some(name.to_string())
    }
}

fn basename_of(comm: &str) -> String {
    // 类似 `next-server (v16.3.4)` 并非绝对路径，直接保留全称
    if !comm.starts_with('/') {
        return comm.trim().to_string();
    }
    std::path::Path::new(comm)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(comm)
        .to_string()
}

/// 判断是否是交互式 Shell / 终端复用器：向上追溯进程树遇到它们就停止，
/// 避免把用户在终端里跑的 `next-server` / `python` / `cargo` 错归到终端或 IDE 名下。
fn is_shell_boundary(comm: &str) -> bool {
    let base = basename_of(comm);
    let clean = base.trim_start_matches('-');
    matches!(
        clean,
        "zsh" | "bash" | "sh" | "fish" | "csh" | "tcsh" | "ksh" | "login" | "tmux" | "screen"
    )
}

/// 为单个进程确定归属应用名：
/// 1. 自身路径位于 `.app/` 内 → 取最外层 `.app` 名（自动合并各种 Helper/Renderer/GPU/WeChatAppEx）
/// 2. 否则沿 `ppid` 向上找祖先 `.app`（最多 12 层，遇到 Shell 或 launchd 停止）→ 合并 IDE 拉起的 language_server 等子进程
/// 3. 否则保留进程自身名称（如 WindowServer、next-server、mysqld、python3.14）
fn resolve_group_name(proc: &RawProcess, all_procs: &HashMap<u32, RawProcess>) -> String {
    if let Some(app_name) = extract_outermost_app_name(&proc.comm) {
        return app_name;
    }

    let mut cur_ppid = proc.ppid;
    let mut visited = HashSet::new();
    visited.insert(proc.pid);

    for _ in 0..12 {
        if cur_ppid <= 1 || !visited.insert(cur_ppid) {
            break;
        }
        let Some(parent) = all_procs.get(&cur_ppid) else {
            break;
        };
        if is_shell_boundary(&parent.comm) {
            break;
        }
        if let Some(app_name) = extract_outermost_app_name(&parent.comm) {
            return app_name;
        }
        cur_ppid = parent.ppid;
    }

    basename_of(&proc.comm)
}

fn get_process_memory() -> (Vec<AppMemoryGroup>, &'static str) {
    // 并发执行 `top` 与 `ps`，缩短整体扫描耗时
    let (footprints, ps_map) = std::thread::scope(|s| {
        let h_top = s.spawn(collect_top_footprints);
        let h_ps = s.spawn(collect_ps_processes);
        (
            h_top.join().unwrap_or_default(),
            h_ps.join().unwrap_or_default(),
        )
    });

    let metric_source = if !footprints.is_empty() {
        "phys_footprint"
    } else {
        "rss"
    };

    let mut groups: HashMap<String, (u64, Vec<ProcessDetail>)> = HashMap::new();

    for proc in ps_map.values() {
        let mem_bytes = match footprints.get(&proc.pid) {
            Some(&v) => v,
            None => {
                // top 未覆盖的新进程或无占用进程降级用 RSS
                if footprints.is_empty() {
                    proc.rss_bytes
                } else {
                    0
                }
            }
        };
        if mem_bytes == 0 {
            continue;
        }

        let group_name = resolve_group_name(proc, &ps_map);
        let display_name = basename_of(&proc.comm);

        let entry = groups.entry(group_name).or_insert((0, vec![]));
        entry.0 += mem_bytes;
        entry.1.push(ProcessDetail {
            pid: proc.pid,
            ppid: proc.ppid,
            name: display_name,
            rss: mem_bytes,
        });
    }

    let mut result: Vec<AppMemoryGroup> = groups
        .into_iter()
        .map(|(name, (total_rss, mut processes))| {
            processes.sort_by(|a, b| b.rss.cmp(&a.rss));
            AppMemoryGroup {
                process_count: processes.len() as u32,
                formatted_rss: format_bytes(total_rss),
                name,
                total_rss,
                processes,
            }
        })
        .collect();

    result.sort_by(|a, b| b.total_rss.cmp(&a.total_rss));
    (result, metric_source)
}

pub fn analyze_memory_blocking() -> MemoryAnalysisResult {
    let (apps, metric_source) = get_process_memory();
    let system = get_system_memory(metric_source);
    MemoryAnalysisResult { system, apps }
}

// ==================== 按需子进程细化探测 & 结束进程 ====================

#[derive(Debug, Clone)]
struct PsDetailRow {
    ppid: u32,
    elapsed_secs: Option<u64>,
    elapsed: Option<String>,
    cpu_percent: Option<f64>,
    args: String,
}

/// 解析 BSD `ps -o etime=` 格式（`MM:SS`、`HH:MM:SS`、`D-HH:MM:SS`）为秒数
fn parse_etime_secs(etime: &str) -> Option<u64> {
    let s = etime.trim();
    if s.is_empty() {
        return None;
    }
    let (days, rest) = match s.split_once('-') {
        Some((d, r)) => (d.parse::<u64>().ok()?, r),
        None => (0u64, s),
    };
    let parts: Vec<&str> = rest.split(':').collect();
    match parts.len() {
        2 => {
            let m = parts[0].parse::<u64>().ok()?;
            let sec = parts[1].parse::<u64>().ok()?;
            Some(days * 86400 + m * 60 + sec)
        }
        3 => {
            let h = parts[0].parse::<u64>().ok()?;
            let m = parts[1].parse::<u64>().ok()?;
            let sec = parts[2].parse::<u64>().ok()?;
            Some(days * 86400 + h * 3600 + m * 60 + sec)
        }
        _ => None,
    }
}

fn format_elapsed_cn(secs: u64) -> String {
    if secs >= 86400 {
        let d = secs / 86400;
        let h = (secs % 86400) / 3600;
        if h > 0 {
            format!("{}天{}小时", d, h)
        } else {
            format!("{}天", d)
        }
    } else if secs >= 3600 {
        let h = secs / 3600;
        let m = (secs % 3600) / 60;
        if m > 0 {
            format!("{}小时{}分", h, m)
        } else {
            format!("{}小时", h)
        }
    } else if secs >= 60 {
        format!("{}分钟", secs / 60)
    } else {
        format!("{}秒", secs)
    }
}

fn collect_ps_details(pid_list: &str) -> HashMap<u32, PsDetailRow> {
    let mut map = HashMap::new();
    let out = run_cmd("/bin/ps", &["-p", pid_list, "-o", "pid=,ppid=,etime=,%cpu=,args="])
        .or_else(|| run_cmd("ps", &["-p", pid_list, "-o", "pid=,ppid=,etime=,%cpu=,args="]));
    let Some(out) = out else {
        return map;
    };
    for line in out.lines() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() {
            continue;
        }
        let Some((pid_s, r1)) = split_first_token(trimmed) else { continue };
        let Some((ppid_s, r2)) = split_first_token(r1) else { continue };
        let Some((etime_s, r3)) = split_first_token(r2) else { continue };
        let Some((cpu_s, args_rest)) = split_first_token(r3) else { continue };

        let Ok(pid) = pid_s.parse::<u32>() else { continue };
        let ppid = ppid_s.parse::<u32>().unwrap_or(0);
        let elapsed_secs = parse_etime_secs(etime_s);
        let elapsed = elapsed_secs.map(format_elapsed_cn);
        let cpu_percent = cpu_s.parse::<f64>().ok();
        map.insert(
            pid,
            PsDetailRow {
                ppid,
                elapsed_secs,
                elapsed,
                cpu_percent,
                args: args_rest.trim().to_string(),
            },
        );
    }
    map
}

fn collect_lsof_cwds(pid_list: &str) -> HashMap<u32, String> {
    let mut map = HashMap::new();
    let out = run_cmd("/usr/sbin/lsof", &["-a", "-d", "cwd", "-Fn", "-p", pid_list])
        .or_else(|| run_cmd("lsof", &["-a", "-d", "cwd", "-Fn", "-p", pid_list]));
    let Some(out) = out else {
        return map;
    };
    let mut current_pid: Option<u32> = None;
    for line in out.lines() {
        if let Some(p) = line.strip_prefix('p') {
            current_pid = p.trim().parse::<u32>().ok();
        } else if let Some(n) = line.strip_prefix('n') {
            if let Some(pid) = current_pid {
                let path = n.trim();
                if !path.is_empty() {
                    map.insert(pid, path.to_string());
                }
            }
        }
    }
    map
}

fn collect_lsof_listen_ports(pid_list: &str) -> HashMap<u32, Vec<u16>> {
    let mut map: HashMap<u32, Vec<u16>> = HashMap::new();
    let out = run_cmd(
        "/usr/sbin/lsof",
        &["-a", "-iTCP", "-sTCP:LISTEN", "-P", "-n", "-p", pid_list],
    )
    .or_else(|| {
        run_cmd(
            "lsof",
            &["-a", "-iTCP", "-sTCP:LISTEN", "-P", "-n", "-p", pid_list],
        )
    });
    let Some(out) = out else {
        return map;
    };
    for line in out.lines().skip(1) {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() < 9 {
            continue;
        }
        let Ok(pid) = parts[1].parse::<u32>() else { continue };
        // 找到包含 `:PORT` 的字段（通常在 `(LISTEN)` 之前）
        for token in parts.iter().rev() {
            if *token == "(LISTEN)" {
                continue;
            }
            if let Some(colon_idx) = token.rfind(':') {
                if let Ok(port) = token[colon_idx + 1..].parse::<u16>() {
                    let entry = map.entry(pid).or_default();
                    if !entry.contains(&port) {
                        entry.push(port);
                    }
                    break;
                }
            }
        }
    }
    for ports in map.values_mut() {
        ports.sort_unstable();
    }
    map
}

fn shorten_project_path(cwd: &str) -> Option<String> {
    let trimmed = cwd.trim().trim_end_matches('/');
    if trimmed.is_empty()
        || trimmed == "/"
        || trimmed.starts_with("/System")
        || trimmed.starts_with("/usr")
        || trimmed.starts_with("/private/var")
        || trimmed == "/Applications"
    {
        return None;
    }

    if let Ok(home) = std::env::var("HOME") {
        let home = home.trim_end_matches('/');
        if trimmed == home {
            return None;
        }
        if let Some(rel) = trimmed.strip_prefix(home).and_then(|s| s.strip_prefix('/')) {
            // 如 workspace/wiwj/Ada/apps/desktop → Ada/apps/desktop
            if let Some(after_ws) = rel.strip_prefix("workspace/") {
                let segs: Vec<&str> = after_ws.split('/').filter(|s| !s.is_empty()).collect();
                if segs.len() >= 2 {
                    return Some(segs[1..].join("/"));
                }
                if !segs.is_empty() {
                    return Some(segs.join("/"));
                }
            }
            let segs: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
            if segs.len() > 3 {
                return Some(segs[segs.len() - 3..].join("/"));
            }
            if !segs.is_empty() {
                return Some(segs.join("/"));
            }
        }
    }

    let segs: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
    if segs.len() > 3 {
        Some(segs[segs.len() - 3..].join("/"))
    } else if !segs.is_empty() {
        Some(segs.join("/"))
    } else {
        None
    }
}

fn infer_process_role(args: &str) -> Option<String> {
    if args.contains("--extension-process") {
        return Some("扩展插件".to_string());
    }
    if args.contains("--type=renderer") {
        let is_browser = args.contains("Chrome")
            || args.contains("Chromium")
            || args.contains("Arc.app")
            || args.contains("Brave")
            || args.contains("Edge");
        return Some(if is_browser {
            "标签页渲染".to_string()
        } else {
            "渲染进程".to_string()
        });
    }
    if args.contains("--type=gpu-process") {
        return Some("GPU 进程".to_string());
    }
    if args.contains("--type=utility") {
        if args.contains("NetworkService") {
            return Some("网络服务".to_string());
        }
        if args.contains("AudioService") {
            return Some("音频服务".to_string());
        }
        if args.contains("StorageService") {
            return Some("存储服务".to_string());
        }
        if args.contains("VideoCapture") {
            return Some("视频采集".to_string());
        }
        if args.contains("ProxyResolver") {
            return Some("代理服务".to_string());
        }
        return Some("后台服务".to_string());
    }
    if args.contains("--type=zygote") || args.contains("crashpad") {
        return Some("崩溃监控".to_string());
    }
    if args.contains("language_server") {
        return Some("语言服务".to_string());
    }
    if args.contains(".app/Contents/MacOS/")
        && !args.contains("--type=")
        && !args.contains("Helper")
    {
        return Some("主进程".to_string());
    }
    None
}

fn summarize_command(args: &str, role: &Option<String>) -> Option<String> {
    let trimmed = args.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Chromium/Electron Helper 参数极长且全是内部 flag，已有清晰 role 标签时不重复展示噪音
    if trimmed.contains("--type=") {
        if let Some(idx) = trimmed.find("--utility-sub-type=") {
            let rest = &trimmed[idx + "--utility-sub-type=".len()..];
            let sub = rest.split_whitespace().next().unwrap_or("");
            if !sub.is_empty() {
                return Some(sub.to_string());
            }
        }
        return None;
    }

    // 应用主进程本身不需要重复打印冗长的 /Applications/Foo.app/... 路径
    if role.as_deref() == Some("主进程") && trimmed.starts_with('/') {
        return None;
    }

    // 提炼 node / python / bun 等开发命令的核心片段
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    if tokens.is_empty() {
        return None;
    }
    let first_base = basename_of(tokens[0]);
    if matches!(
        first_base.as_str(),
        "node" | "bun" | "deno" | "python" | "python3" | "python3.11" | "python3.12" | "python3.13" | "python3.14"
    ) {
        let mut cleaned: Vec<String> = Vec::new();
        for tok in &tokens[1..] {
            if tok.contains("node_modules/") {
                // 如 .../node_modules/.bin/../vite/bin/vite.js → vite
                let base = basename_of(tok);
                let stem = base
                    .trim_end_matches(".js")
                    .trim_end_matches(".mjs")
                    .trim_end_matches(".cjs");
                cleaned.push(stem.to_string());
            } else if tok.starts_with("/Users/") || tok.starts_with("/opt/") {
                cleaned.push(basename_of(tok));
            } else {
                cleaned.push((*tok).to_string());
            }
            if cleaned.len() >= 6 {
                break;
            }
        }
        if !cleaned.is_empty() {
            let joined = cleaned.join(" ");
            return Some(truncate_chars(&joined, 88));
        }
    }

    // 类似 next-server (v16.3.4) 本身就是进程名，不再重复
    if !trimmed.starts_with('/') && tokens.len() <= 2 {
        return None;
    }

    Some(truncate_chars(trimmed, 88))
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut chars = s.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}...", collected)
    } else {
        collected
    }
}

pub fn inspect_processes_blocking(pids: Vec<u32>) -> Vec<ProcessInspection> {
    let mut unique_pids: Vec<u32> = Vec::new();
    let mut seen = HashSet::new();
    for pid in pids {
        if pid > 1 && seen.insert(pid) {
            unique_pids.push(pid);
            if unique_pids.len() >= 80 {
                break;
            }
        }
    }
    if unique_pids.is_empty() {
        return vec![];
    }

    let pid_list = unique_pids
        .iter()
        .map(|p| p.to_string())
        .collect::<Vec<_>>()
        .join(",");

    let (detail_map, cwd_map, ports_map) = std::thread::scope(|s| {
        let h_detail = s.spawn(|| collect_ps_details(&pid_list));
        let h_cwd = s.spawn(|| collect_lsof_cwds(&pid_list));
        let h_ports = s.spawn(|| collect_lsof_listen_ports(&pid_list));
        (
            h_detail.join().unwrap_or_default(),
            h_cwd.join().unwrap_or_default(),
            h_ports.join().unwrap_or_default(),
        )
    });

    unique_pids
        .into_iter()
        .map(|pid| {
            let detail = detail_map.get(&pid);
            let command_line = detail.map(|d| d.args.clone()).unwrap_or_default();
            let ppid = detail.map(|d| d.ppid);
            let elapsed = detail.and_then(|d| d.elapsed.clone());
            let elapsed_secs = detail.and_then(|d| d.elapsed_secs);
            let cpu_percent = detail.and_then(|d| d.cpu_percent);
            let cwd = cwd_map.get(&pid).cloned();
            let project_label = cwd.as_deref().and_then(shorten_project_path);
            let ports = ports_map.get(&pid).cloned().unwrap_or_default();
            let role = infer_process_role(&command_line);
            let summary = summarize_command(&command_line, &role);
            ProcessInspection {
                pid,
                ppid,
                role,
                project_label,
                cwd,
                ports,
                elapsed,
                elapsed_secs,
                cpu_percent,
                summary,
                command_line,
            }
        })
        .collect()
}

pub fn get_process_lineage_blocking(target_pid: u32) -> Result<ProcessLineage, String> {
    if target_pid <= 1 {
        return Err("无效的 PID".to_string());
    }
    let ps_map = collect_ps_processes();
    if !ps_map.contains_key(&target_pid) {
        return Err(format!("未找到进程 {}（可能已退出）", target_pid));
    }

    // 1. 向上追溯祖先链（最多 12 层）
    let mut chain_pids: Vec<u32> = Vec::new();
    let mut visited = HashSet::new();
    let mut cur = target_pid;
    for _ in 0..12 {
        if cur == 0 || !visited.insert(cur) {
            break;
        }
        chain_pids.push(cur);
        if cur <= 1 {
            break;
        }
        match ps_map.get(&cur) {
            Some(p) => cur = p.ppid,
            None => break,
        }
    }
    chain_pids.reverse(); // 顶层祖先 → 目标进程

    // 2. 收集直接子进程（按 RSS 降序取前 12 个）
    let mut child_procs: Vec<&RawProcess> = ps_map
        .values()
        .filter(|p| p.ppid == target_pid && p.pid != target_pid)
        .collect();
    child_procs.sort_by(|a, b| b.rss_bytes.cmp(&a.rss_bytes));
    let child_pids: Vec<u32> = child_procs.into_iter().take(12).map(|p| p.pid).collect();

    // 3. 批量细化探测血缘链上的全部进程
    let mut all_pids = chain_pids.clone();
    all_pids.extend(&child_pids);
    let inspected_list = inspect_processes_blocking(all_pids);
    let inspected_map: HashMap<u32, ProcessInspection> =
        inspected_list.into_iter().map(|i| (i.pid, i)).collect();

    let to_node = |pid: u32| -> ProcessLineageNode {
        let raw = ps_map.get(&pid);
        let ins = inspected_map.get(&pid);
        ProcessLineageNode {
            pid,
            ppid: raw.map(|r| r.ppid).unwrap_or(0),
            name: raw
                .map(|r| basename_of(&r.comm))
                .unwrap_or_else(|| format!("pid:{}", pid)),
            role: ins.and_then(|i| i.role.clone()),
            project_label: ins.and_then(|i| i.project_label.clone()),
            ports: ins.map(|i| i.ports.clone()).unwrap_or_default(),
            elapsed: ins.and_then(|i| i.elapsed.clone()),
            cpu_percent: ins.and_then(|i| i.cpu_percent),
            summary: ins.and_then(|i| i.summary.clone()),
        }
    };

    Ok(ProcessLineage {
        target_pid,
        ancestors: chain_pids.into_iter().map(to_node).collect(),
        children: child_pids.into_iter().map(to_node).collect(),
    })
}

// ==================== Command ====================

#[tauri::command]
pub async fn get_memory_analysis() -> Result<MemoryAnalysisResult, String> {
    tauri::async_runtime::spawn_blocking(analyze_memory_blocking)
        .await
        .map_err(|e| format!("内存分析任务异常: {}", e))
}

#[tauri::command]
pub async fn inspect_memory_processes(pids: Vec<u32>) -> Result<Vec<ProcessInspection>, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_processes_blocking(pids))
        .await
        .map_err(|e| format!("细化进程探测失败: {}", e))
}

#[tauri::command]
pub async fn get_process_lineage(pid: u32) -> Result<ProcessLineage, String> {
    tauri::async_runtime::spawn_blocking(move || get_process_lineage_blocking(pid))
        .await
        .map_err(|e| format!("追溯进程血缘失败: {}", e))?
}

#[tauri::command]
pub async fn kill_memory_process(pid: u32, force: bool) -> Result<String, String> {
    if pid <= 1 {
        return Err("禁止结束系统核心进程".to_string());
    }
    if pid == std::process::id() {
        return Err("不能结束 EVA 自身进程".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let sig = if force { "-KILL" } else { "-TERM" };
        let output = Command::new("/bin/kill")
            .args([sig, &pid.to_string()])
            .env("LC_CTYPE", "UTF-8")
            .output()
            .map_err(|e| format!("执行 kill 失败: {}", e))?;
        if output.status.success() {
            Ok(format!(
                "已发送 {} 结束进程 {}",
                if force { "SIGKILL" } else { "SIGTERM" },
                pid
            ))
        } else {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
            Err(if stderr.is_empty() {
                format!("无法结束进程 {}（可能需要更高权限或进程已退出）", pid)
            } else {
                stderr
            })
        }
    })
    .await
    .map_err(|e| format!("结束进程任务异常: {}", e))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_outermost_app() {
        assert_eq!(
            extract_outermost_app_name(
                "/Applications/Google Chrome Dev.app/Contents/Frameworks/Google Chrome Framework.framework/Helpers/Google Chrome Helper (Renderer).app/Contents/MacOS/Google Chrome Helper (Renderer)"
            ),
            Some("Google Chrome Dev".to_string())
        );
        assert_eq!(
            extract_outermost_app_name(
                "/Applications/WeChat.app/Contents/MacOS/WeChatAppEx.app/Contents/MacOS/WeChatAppEx"
            ),
            Some("WeChat".to_string())
        );
        assert_eq!(extract_outermost_app_name("next-server (v16.3.4)"), None);
    }

    #[test]
    fn test_parse_top_sizes() {
        assert_eq!(parse_size_with_suffix("1841M+"), 1841 * 1024 * 1024);
        assert_eq!(parse_size_with_suffix("640K-"), 640 * 1024);
        assert_eq!(parse_size_with_suffix("2G"), 2 * 1024 * 1024 * 1024);
    }

    #[test]
    fn test_real_memory_analysis() {
        let res = analyze_memory_blocking();
        println!("System: {:#?}", res.system);
        println!("Top 10 Apps:");
        for app in res.apps.iter().take(10) {
            println!(
                "  {:<28} {:>10} ({} procs)",
                app.name, app.formatted_rss, app.process_count
            );
        }
        assert!(res.system.total > 0);
        assert_eq!(res.system.metric_source, "phys_footprint");
        assert!(res.system.cached.unwrap_or(0) > 0, "已缓存文件应大于 0");
        assert!(res.system.percent < 98.0, "不该把缓存错算进已用导致虚高");
        assert!(!res.apps.is_empty());

        // 顺手测试前 8 个 Top 进程的细化探测
        let sample_pids: Vec<u32> = res
            .apps
            .iter()
            .take(2)
            .flat_map(|a| a.processes.iter().take(4).map(|p| p.pid))
            .collect();
        let inspected = inspect_processes_blocking(sample_pids);
        println!("Inspected sample:");
        for item in &inspected {
            println!(
                "  PID {:>6} | role={:?} | proj={:?} | ports={:?} | summary={:?}",
                item.pid, item.role, item.project_label, item.ports, item.summary
            );
        }
        assert!(!inspected.is_empty());
    }
}
