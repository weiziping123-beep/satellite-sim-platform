#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
capture_test.py — 在 OpenSAND netns 内执行单次业务测试并完整归档原始数据。
需 root（ip netns exec 权限）。由管理员终端/授权代理调用，Web 后端本身不 root 运行。

用法:
  capture_test.py <ping|iperf3_tcp|iperf3_udp> <src_entity> <dst_entity> [count|duration_s] [rate] [expect]
示例:
  capture_test.py ping st1 gw6 5 '' normal
  capture_test.py ping st1 gw6 2 '' unreachable   # dst 用 192.168.63.99 模拟不可达
  capture_test.py iperf3_tcp st1 gw6 10 '' normal
  capture_test.py iperf3_tcp st1 gw6 5 '' noserver # 故意不启 server: 进程异常样例
  capture_test.py iperf3_udp st1 gw6 8 2M normal

归档输出: <OPENSAND_ROOT>/test-platform/archive/tasks/<task_id>/
  meta.json / ping_raw.txt|iperf3_client.json / iperf3_server.txt
  csv_window/{gw6,st1,st2}.csv  syslogs_slice/*.log

路径解析（P2.1）：OPENSAND_ROOT 环境变量优先，否则按本文件相对布局自动推断
（collector/ 位于 test-platform/ 下，项目根 = 上两级）；目录不存在 fail-fast。
"""
import sys, os, json, re, time, hashlib, subprocess
from datetime import datetime, timedelta
from pathlib import Path


def _resolve_root() -> str:
    """与 backend/paths.py 同规则：env 优先 + 相对推断 + fail-fast（脚本独立可执行，不 import 后端包）。"""
    env = os.environ.get("OPENSAND_ROOT", "").strip()
    if env:
        root = Path(env).expanduser().resolve()
        if not root.is_dir() or not (root / "ethernet2").is_dir():
            sys.stderr.write(f"[capture_test] FATAL: OPENSAND_ROOT={env} 无效（需含 ethernet2/），拒绝执行。\n")
            raise SystemExit(2)
        return str(root)
    root = Path(__file__).resolve().parents[2]
    if (root / "ethernet2").is_dir():
        return str(root)
    sys.stderr.write(f"[capture_test] FATAL: 无法自动推断项目根（{root} 下无 ethernet2/），请设置 OPENSAND_ROOT。\n")
    raise SystemExit(2)


ROOT = _resolve_root()
ARCHIVE = f"{ROOT}/test-platform/archive/tasks"
LOGS = f"{ROOT}/opensandLogs"
CSV_PATH = {"gw6": f"{LOGS}/gw/gw6_0.csv", "st1": f"{LOGS}/st/st1_0.csv", "st2": f"{LOGS}/st/st2_0.csv"}
LOG_PATH = {"gw6": f"{LOGS}/gw/gw6.log", "sat0": f"{LOGS}/sat/sat0.log",
            "st1": f"{LOGS}/st/st1.log", "st2": f"{LOGS}/st/st2.log"}
TAP_ADDR = {"gw6": "192.168.63.6", "st1": "192.168.63.1", "st2": "192.168.63.2"}
UNREACHABLE = "192.168.63.99"   # TAP 网段中不存在的地址，用于负样例

def now_str(dt=None):
    return (dt or datetime.now()).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]

def parse_ts(s):
    return datetime.strptime(s, "%Y-%m-%d %H:%M:%S.%f")

def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()

def file_record(path, arcdir):
    rel = os.path.relpath(path, arcdir)
    return {"sha256": sha256(path), "bytes": os.path.getsize(path)}, rel

def snapshot_topology(arcdir):
    """实体发现：netns + opensand 进程（含启动时刻，供瞬态事件判定）。"""
    ents = []
    try:
        netns = subprocess.run(["ip", "netns", "list"], capture_output=True, text=True, timeout=10).stdout
        ns_list = [l.split()[0] for l in netns.splitlines() if l.strip()]
    except Exception:
        ns_list = []
    ps = subprocess.run(["ps", "-eo", "pid,lstart,args"], capture_output=True, text=True, timeout=10).stdout
    for line in ps.splitlines():
        if "/usr/local/bin/opensand " in line and "opensand-network" not in line:
            parts = line.strip().split(None, 5)
            pid, lstart = parts[0], parts[1] + " " + parts[2] + " " + parts[3] + " " + parts[4]
            m = re.search(r"ethernet2/(\w+)/", parts[5])
            ents.append({"pid": int(pid), "start_local": lstart, "conf_dir": m.group(1) if m else "?"})
    # CSV 活跃性
    csv_stat = {}
    for e, p in CSV_PATH.items():
        try:
            csv_stat[e] = {"path": p, "size_bytes": os.path.getsize(p),
                           "mtime": datetime.fromtimestamp(os.path.getmtime(p)).strftime("%Y-%m-%d %H:%M:%S")}
        except OSError:
            csv_stat[e] = {"path": p, "exists": False}
    snap = {"ts": now_str(), "netns": ns_list, "opensand_procs": ents, "csv": csv_stat,
            "discovered_from": ["ip_netns_list", "ps", "ethernet2_dirs"]}
    # 实体启动时刻（用于瞬态错误判定）：默认仅记录实际发现值，不猜测
    return snap

def slice_csv(path, t1, t2, out):
    """按时间窗口复制 CSV 行（含表头）。窗口: [t1, t2]。"""
    if not os.path.exists(path):
        return
    with open(path, "r", errors="replace") as f, open(out, "w") as g:
        header = f.readline()
        g.write(header)
        for line in f:
            ts = line.split(";", 1)[0].strip()
            try:
                dt = parse_ts(ts)
            except ValueError:
                continue
            if t1 <= dt <= t2:
                g.write(line)

def slice_log(path, t1, t2, out):
    """按窗口切片日志行: [YYYY-MM-DD HH:MM:SS.mmm][LEVEL]..."""
    if not os.path.exists(path):
        return
    pat = re.compile(r"^\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\]")
    with open(path, "r", errors="replace") as f, open(out, "w") as g:
        for line in f:
            m = pat.match(line)
            if m:
                try:
                    dt = parse_ts(m.group(1))
                except ValueError:
                    continue
                if not (t1 <= dt <= t2):
                    continue
            g.write(line)

def main():
    kind, src, dst = sys.argv[1], sys.argv[2], sys.argv[3]
    n1 = sys.argv[4] if len(sys.argv) > 4 else "5"
    rate = sys.argv[5] if len(sys.argv) > 5 and sys.argv[5] else "2M"
    expect = sys.argv[6] if len(sys.argv) > 6 else "normal"

    if src not in TAP_ADDR or dst not in TAP_ADDR:
        print(f"ERR: 实体白名单校验失败 src={src} dst={dst}", file=sys.stderr)
        sys.exit(2)
    if src == dst:
        print("ERR: src == dst", file=sys.stderr)
        sys.exit(2)

    os.makedirs(ARCHIVE, exist_ok=True)
    seq = len([d for d in os.listdir(ARCHIVE) if d.startswith("T")]) + 1
    task_id = f"T{datetime.now().strftime('%Y%m%d-%H%M%S')}-{seq:03d}"
    tdir = f"{ARCHIVE}/{task_id}"
    os.makedirs(tdir)
    os.makedirs(f"{tdir}/csv_window")
    os.makedirs(f"{tdir}/syslogs_slice")

    dst_addr = UNREACHABLE if expect == "unreachable" else TAP_ADDR[dst]
    params = {"count": int(n1)} if kind == "ping" else {"duration_s": int(n1)}
    if kind == "iperf3_udp":
        params["rate"] = rate

    # 命令模板（数组参数；本脚本不做任何 shell 拼接）
    if kind == "ping":
        cmd = ["ip", "netns", "exec", src, "ping", "-c", str(int(n1)), "-W", "4", dst_addr]
    elif kind == "iperf3_tcp":
        cmd = ["ip", "netns", "exec", src, "iperf3", "-c", dst_addr, "-t", str(int(n1)), "-J"]
    elif kind == "iperf3_udp":
        cmd = ["ip", "netns", "exec", src, "iperf3", "-c", dst_addr, "-u", "-b", rate,
               "-t", str(int(n1)), "-J"]
    else:
        print(f"ERR: 未知测试类型 {kind}（白名单: ping|iperf3_tcp|iperf3_udp）", file=sys.stderr)
        sys.exit(2)

    server = None
    server_out = None
    if kind.startswith("iperf3") and expect == "normal":
        # 单次 server(-1 自灭)，避免驻留
        server_out = open(f"{tdir}/iperf3_server.txt.tmp", "w")
        server = subprocess.Popen(["ip", "netns", "exec", dst, "iperf3", "-s", "-1"],
                                  stdout=server_out, stderr=subprocess.STDOUT)
        time.sleep(1.2)

    t_start = now_str()
    exit_code, raw_path = None, None
    timed_out = False
    try:
        r = subprocess.run(cmd, capture_output=True, text=True,
                           timeout=int(n1) * 6 + 40 if kind != "ping" else int(n1) * 4 + 40)
        exit_code = r.returncode
        out = r.stdout + (("\n[stderr]\n" + r.stderr) if r.stderr.strip() else "")
        raw_path = f"{tdir}/iperf3_client.json" if kind.startswith("iperf3") else f"{tdir}/ping_raw.txt"
        with open(raw_path, "w") as f:
            f.write(out)
    except subprocess.TimeoutExpired as e:
        timed_out = True
        exit_code = -9
        raw_path = f"{tdir}/iperf3_client.json" if kind.startswith("iperf3") else f"{tdir}/ping_raw.txt"
        with open(raw_path, "w") as f:
            f.write(((e.stdout or b"").decode(errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")) + "\n[TIMEOUT]")
    t_end = now_str()

    if server is not None:
        try:
            server.wait(timeout=25)
        except subprocess.TimeoutExpired:
            server.kill()
        server_out.close()
        os.rename(f"{tdir}/iperf3_server.txt.tmp", f"{tdir}/iperf3_server.txt")
    elif server_out:
        server_out.close()

    time.sleep(3.5)  # 等探针 CSV 落盘窗口数据

    # CSV 窗口快照: [t_start-4s, t_end+4s]
    t1 = parse_ts(t_start) - timedelta(seconds=4)
    t2 = parse_ts(t_end) + timedelta(seconds=4)
    for ent, p in CSV_PATH.items():
        slice_csv(p, t1, t2, f"{tdir}/csv_window/{ent}.csv")
    # 日志窗口快照（略宽，便于事件关联）: [t_start-10s, t_end+10s]
    t1l = parse_ts(t_start) - timedelta(seconds=10)
    t2l = parse_ts(t_end) + timedelta(seconds=10)
    for ent, p in LOG_PATH.items():
        slice_log(p, t1l, t2l, f"{tdir}/syslogs_slice/{ent}.log")

    snap = snapshot_topology(tdir)

    files = {}
    for base, _dirs, fnames in os.walk(tdir):
        for fn in fnames:
            if fn.endswith(".tmp"):
                continue
            fp = os.path.join(base, fn)
            rec, rel = file_record(fp, tdir)
            files[rel] = rec

    meta = {
        "task_id": task_id, "test_kind": kind, "src_entity": src, "dst_entity": dst,
        "src_addr": TAP_ADDR[src], "dst_addr": dst_addr,
        "params": params, "expect": expect,
        "command": cmd, "t_start": t_start, "t_end": t_end,
        "exit_code": exit_code, "timed_out": timed_out,
        "trigger_mode": "agent_cli", "notes": "",
        "files": files, "parser_contract": "v1",
        "topology": snap,
    }
    with open(f"{tdir}/meta.json", "w") as f:
        json.dump(meta, f, ensure_ascii=False, indent=2)
    subprocess.run(["chmod", "-R", "a+rX", tdir])
    print(json.dumps({"task_id": task_id, "kind": kind, "src": src, "dst": dst,
                      "dst_addr": dst_addr, "exit_code": exit_code,
                      "t_start": t_start, "t_end": t_end, "dir": tdir}))

if __name__ == "__main__":
    main()
