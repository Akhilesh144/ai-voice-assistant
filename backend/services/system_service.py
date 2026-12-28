import glob
import os
import time
from typing import Dict

_prev_cpu = None


def _read_cpu_percent() -> int:
    global _prev_cpu
    try:
        with open("/proc/stat", "r") as f:
            parts = f.readline().split()[1:]
        vals = [int(x) for x in parts]
        idle = vals[3] + (vals[4] if len(vals) > 4 else 0)
        total = sum(vals)
        if _prev_cpu is None:
            _prev_cpu = (idle, total)
            load1 = os.getloadavg()[0]
            cpus = os.cpu_count() or 1
            return min(100, max(1, round((load1 / cpus) * 100)))
        prev_idle, prev_total = _prev_cpu
        _prev_cpu = (idle, total)
        d_total = max(1, total - prev_total)
        d_idle = idle - prev_idle
        return min(100, max(0, round((1.0 - d_idle / d_total) * 100)))
    except Exception:
        return 0


def _read_memory_percent() -> int:
    try:
        info: Dict[str, int] = {}
        with open("/proc/meminfo", "r") as f:
            for line in f:
                k, v = line.split(":", 1)
                info[k.strip()] = int(v.strip().split()[0])
        total = info.get("MemTotal", 1)
        avail = info.get("MemAvailable", info.get("MemFree", 0))
        return min(100, max(0, round((1.0 - avail / max(1, total)) * 100)))
    except Exception:
        return 0


def _read_temp_c() -> int:
    try:
        for path in sorted(glob.glob("/sys/class/thermal/thermal_zone*/temp")):
            with open(path, "r") as f:
                raw = f.read().strip()
            val = int(raw)
            if val > 1000:
                val = val // 1000
            if 10 <= val <= 120:
                return val
    except Exception:
        pass
    return 0


def _read_uptime() -> str:
    try:
        with open("/proc/uptime", "r") as f:
            secs = int(float(f.read().split()[0]))
    except Exception:
        secs = int(time.monotonic())
    h = secs // 3600
    m = (secs % 3600) // 60
    s = secs % 60
    return f"{h:02d}:{m:02d}:{s:02d}"


def _read_processes() -> int:
    try:
        return sum(1 for entry in os.scandir("/proc") if entry.name.isdigit())
    except Exception:
        return 0


def get_system_status() -> Dict:
    return {
        "cpu": _read_cpu_percent(),
        "memory": _read_memory_percent(),
        "temp": _read_temp_c(),
        "uptime": _read_uptime(),
        "processes": _read_processes(),
    }
