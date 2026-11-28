// Pure parsing and formatting helpers for /proc and /sys data.
// Nothing here imports GNOME Shell, so it can be unit-tested with plain gjs.

const clamp01 = n => Math.min(1, Math.max(0, n));

/** Parse /proc/stat into aggregate and per-core {idle, total} counters. */
export function parseCpuStat(text) {
    const cores = [];
    let total = null;
    for (const line of text.split('\n')) {
        if (!/^cpu\d*\s/.test(line))
            continue;
        const parts = line.trim().split(/\s+/);
        // user nice system idle iowait irq softirq steal (guest is already in user)
        const n = parts.slice(1, 9).map(Number);
        while (n.length < 8)
            n.push(0);
        const entry = {idle: n[3] + n[4], total: n.reduce((a, b) => a + b, 0)};
        if (parts[0] === 'cpu')
            total = entry;
        else
            cores.push(entry);
    }
    return {total, cores};
}

/** Busy fraction (0..1) between two {idle, total} samples. */
export function cpuUsage(prev, cur) {
    const dt = cur.total - prev.total;
    if (dt <= 0)
        return 0;
    return clamp01((dt - (cur.idle - prev.idle)) / dt);
}

/** Parse /proc/meminfo. All values in bytes. */
export function parseMeminfo(text) {
    const kb = {};
    for (const line of text.split('\n')) {
        const m = /^(\w+):\s+(\d+)/.exec(line);
        if (m)
            kb[m[1]] = Number(m[2]) * 1024;
    }
    const total = kb.MemTotal ?? 0;
    const available = kb.MemAvailable ?? kb.MemFree ?? 0;
    return {
        total,
        available,
        used: Math.max(0, total - available),
        cached: (kb.Cached ?? 0) + (kb.SReclaimable ?? 0),
        swapTotal: kb.SwapTotal ?? 0,
        swapUsed: Math.max(0, (kb.SwapTotal ?? 0) - (kb.SwapFree ?? 0)),
    };
}

/**
 * Parse /proc/net/dev, summing interfaces for which `include(name)` is true.
 * Returns cumulative byte counters.
 */
export function parseNetDev(text, include = () => true) {
    let rx = 0;
    let tx = 0;
    const ifaces = [];
    for (const line of text.split('\n')) {
        const m = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
        if (!m || !include(m[1]))
            continue;
        const f = m[2].trim().split(/\s+/).map(Number);
        if (f.length < 9)
            continue;
        rx += f[0];
        tx += f[8];
        ifaces.push(m[1]);
    }
    return {rx, tx, ifaces};
}

export function parseLoadavg(text) {
    return text.trim().split(/\s+/).slice(0, 3).map(Number);
}

export function parseUptime(text) {
    return Number(text.trim().split(/\s+/)[0]) || 0;
}

const REAL_FS = new Set(['ext2', 'ext3', 'ext4', 'btrfs', 'xfs', 'f2fs', 'zfs', 'ntfs', 'ntfs3', 'fuseblk', 'exfat']);
const SKIP_MOUNT = /^\/(boot|snap|run|sys|proc|dev|var\/lib\/(docker|containers|snapd)|var\/snap)(\/|$)/;

/** Parse /proc/self/mounts into the user-relevant filesystems (one per device). */
export function parseMounts(text, limit = 4) {
    const seen = new Set();
    const out = [];
    for (const line of text.split('\n')) {
        const [dev, rawMount, type] = line.split(' ');
        if (!rawMount || !REAL_FS.has(type))
            continue;
        const mount = rawMount.replace(/\\([0-7]{3})/g, (_m, o) => String.fromCharCode(parseInt(o, 8)));
        if (SKIP_MOUNT.test(mount) || seen.has(dev))
            continue;
        seen.add(dev);
        out.push(mount);
        if (out.length >= limit)
            break;
    }
    return out;
}

/** "Intel(R) Core(TM) i7-10750H CPU @ 2.60GHz" -> "Intel Core i7-10750H". */
export function shortCpuName(text) {
    const m = /^model name\s*:\s*(.+)$/m.exec(text);
    if (!m)
        return '';
    return m[1]
        .replace(/\((R|TM|tm|r)\)/g, '')
        .replace(/\s+\d+-Core Processor$/i, '')
        .replace(/\s+(CPU|Processor)\b.*$/i, '')
        .replace(/\s+@.*$/, '')
        .replace(/\s+/g, ' ')
        .trim();
}

const SIZE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** 1024-based size, e.g. 8.2 GB. */
export function formatBytes(bytes, digits = 1) {
    let v = Math.max(0, bytes);
    let i = 0;
    while (v >= 1024 && i < SIZE_UNITS.length - 1) {
        v /= 1024;
        i++;
    }
    const d = i === 0 || v >= 100 ? 0 : digits;
    return `${v.toFixed(d)} ${SIZE_UNITS[i]}`;
}

/** Throughput, e.g. "1.2 MB/s". `short` gives "1.2M" for the panel. */
export function formatRate(bytesPerSec, short = false) {
    let v = Math.max(0, bytesPerSec);
    let i = 0;
    while (v >= 1024 && i < 4) {
        v /= 1024;
        i++;
    }
    const d = i === 0 || v >= 100 ? 0 : (v >= 10 ? 1 : 2);
    const num = v.toFixed(d);
    if (short)
        return `${num}${['B', 'K', 'M', 'G', 'T'][i]}`;
    return `${num} ${SIZE_UNITS[i]}/s`;
}

export function formatDuration(seconds) {
    const s = Math.floor(seconds);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0)
        return `${d}d ${h}h`;
    if (h > 0)
        return `${h}h ${m}m`;
    return `${m}m`;
}

export const percent = f => `${Math.round(clamp01(f) * 100)}%`;
