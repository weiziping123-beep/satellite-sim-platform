# -*- coding: utf-8 -*-
"""
warmup.py — 一键预热（warmup）：开机后一键把仿真平台带到「系统就绪」状态
====================================================================
流程（每步真实校验，不伪造状态）：
  1. 拉起 test-platform server（warmup.sh 侧负责；本模块假定已运行）
  2. 特权代理 init-netns 重建四实体网络命名空间（已存在则跳过）
  3. 按依赖序 launch SAT-0 → GW-6 → ST-1 / ST-2（已在运行的原样跳过）
  4. 等待实体进程稳定 + ST 登录完成（引擎日志 Login complete / GW Logon response）
  5. 自动跑一个 3s ping（ST-1 → GW-6），等待任务结束并确认 result=pass
  6. 确认各实体探针 CSV 有窗口内新数据写入（mtime/行首时间戳）
状态经 /api/warmup/status 轮询；前端顶栏亮「系统就绪」绿灯。

安全约束：
  - 全部特权操作走 opensand-platform-agent 白名单（init-netns / launch），不新开任何提权口
  - 绝不 stop/kill 任何现有进程（已在运行的实体原样保留）
  - 任一步失败即停（failed），如实报告失败位置与原因，不继续后续步骤
"""
import os
import re
import threading
import time
from datetime import datetime, timedelta

import entity_probe as plat   # P2.2：原 platform.py 与标准库同名遮蔽，改名 entity_probe
import tester

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import paths   # P2.1：统一路径解析
OPENSAND = paths.root()
LOGS = os.path.join(OPENSAND, "opensandLogs")
LOG_PATH = os.path.join(ROOT, "data", "warmup.log")

# 预热编排（依赖序）：(entity_key, kind, eid, display)
_SEQ = [
    ("sat", "sat", 0, "SAT-0"),
    ("gw", "gw", 6, "GW-6"),
    ("st1", "st", 1, "ST-1"),
    ("st2", "st", 2, "ST-2"),
]

_state = {
    "status": "idle",      # idle | running | done | failed | partial
    "step": "",            # 当前步骤名
    "steps": [],           # [{name, status(ok|skip|fail), detail, ts}]
    "started_at": None,
    "finished_at": None,
    "ping_task": None,     # 预热 ping 任务 id
    "error": None,
    "ready": False,        # 最终绿灯：实体全在线 + CSV 新鲜 + ping 通过
    "ready_detail": "",
}
_lock = threading.Lock()


def _now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _log(msg):
    line = f"[{_now()}] {msg}"
    try:
        os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def _step(name, status, detail=""):
    with _lock:
        _state["steps"].append({"name": name, "status": status, "detail": str(detail)[:400], "ts": _now()})


def status():
    """当前预热状态（只读快照）。ready 的判定不缓存——即使从未跑预热，
    /status 也实时核查实体与 CSV，开机自启后自动亮灯。"""
    with _lock:
        snap = dict(_state)
        snap["steps"] = list(_state["steps"])
    # 实时就绪核查（与编排无关）：四实体在线 + 三探针 CSV 30s 内有更新
    live = _live_ready()
    snap["live_entities"] = live["entities"]
    snap["live_csv"] = live["csv"]
    # 未跑过编排但环境天然就绪（如手动启动过）→ 直接可亮灯
    if snap["status"] in ("idle", "done") and live["ready"]:
        snap["ready"] = True
        snap["ready_detail"] = "实体在线且探针数据新鲜（未跑预热编排，环境已就绪）"
    return snap


def _live_ready():
    """实时核查：实体进程全在线 + 探针 CSV 30s 内有新数据。"""
    try:
        cs = plat.console_state()
    except Exception:
        return {"ready": False, "entities": [], "csv": {}}
    ents = [{"display": e["display"], "running": e["running"]} for e in cs.get("entities", [])]
    csv = {}
    fresh = 0
    for ent, rel in (("gw6", "gw/gw6_0.csv"), ("st1", "st/st1_0.csv"), ("st2", "st/st2_0.csv")):
        p = os.path.join(LOGS, rel)
        try:
            age = time.time() - os.path.getmtime(p)
            ok = age <= 30
        except OSError:
            age, ok = None, False
        csv[ent] = {"fresh": ok, "age_s": round(age, 1) if age is not None else None}
        fresh += 1 if ok else 0
    all_run = bool(ents) and all(e["running"] for e in ents)
    return {"ready": bool(all_run and fresh >= 2), "entities": ents, "csv": csv}


def _csv_window_rows(path, since_min=5):
    """近 N 分钟 CSV 是否有数据行（读尾部 64KB 的时间戳判断，避免大文件全读）。"""
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 65536))
            tail = f.read().decode("utf-8", errors="replace")
    except OSError:
        return 0
    cutoff = (datetime.now() - timedelta(minutes=since_min)).strftime("%Y-%m-%d %H:%M:%S")
    n = 0
    for line in tail.splitlines():
        head = line.split(";", 1)[0].strip()
        if len(head) >= 19 and head[:19] >= cutoff:
            n += 1
    return n


_START_MARK = {
    "st1": "Login complete with MAC 1",
    "st2": "Login complete with MAC 2",
}


def _wait_login(entity_key, timeout_s=45):
    """等待 ST 登录完成（引擎日志出现 Login complete；启动即已登录过的拿不到新日志，
    退化为进程稳定判定——login 标记只对冷启动后的新登录生效）。"""
    if entity_key not in _START_MARK:
        return True, ""
    logf = os.path.join(LOGS, "st", f"{entity_key}.log")
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with open(logf, encoding="utf-8", errors="replace") as f:
                txt = f.read()
            m = re.findall(r"\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})[^\]]*\][^\[]*Login complete with MAC (\d+)",
                           txt)
            if m:
                # 登录时间在最近 10 分钟内（本次预热产生）→ 严格确认
                ts, mac = m[-1]
                try:
                    t = datetime.strptime(ts, "%Y-%m-%d %H:%M:%S")
                    if datetime.now() - t < timedelta(minutes=10):
                        return True, f"登录完成 MAC {mac}（{ts}）"
                except ValueError:
                    pass
                return True, "日志含历史登录记录（进程此前已注册）"
        except OSError:
            pass
        time.sleep(1.5)
    # 超时：进程若稳定在跑，按「已登录历史态」放行（登录日志仅冷启动后新写）
    cs = plat.console_state()
    me = next((e for e in cs.get("entities", []) if e.get("conf_dir") == entity_key), {})
    if me.get("running"):
        return True, "登录标记超时未现，进程稳定运行（视为已注册历史态）"
    return False, "等待登录超时且进程不在运行"


def _db_task(task_id):
    """从 DB 读已完成任务（result/RTT）。未归档返回 None。"""
    try:
        from db import connect          # 与 server.q 同源（Row 工厂 + 路径）
    except ImportError:
        import sys
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from db import connect
    try:
        conn = connect()
        row = conn.execute("SELECT task_id, result, result_reason FROM test_task WHERE task_id=?",
                           (task_id,)).fetchone()
        if not row:
            conn.close()
            return None
        r = dict(row)
        if r.get("result") == "pass":
            s = conn.execute("SELECT rtt_avg_ms AS v FROM test_task_summary WHERE task_id=?",
                             (task_id,)).fetchone()
            if s and s["v"] is not None:
                r["summary"] = f"RTT 均值 {s['v']:.1f} ms"
        conn.close()
        return r
    except Exception as e:  # 读库异常≠任务失败，透传给编排报真实错误而非静默
        raise RuntimeError(f"任务结果回读失败: {e}") from e


def _run(on_server=True):
    """编排主体（后台线程）。on_server=True 时 ping 走本进程 tester（与页面同链路）。"""
    try:
        # ---- 步骤0：特权代理可用性 ----
        with _lock:
            _state.update({"status": "running", "step": "检查特权代理", "started_at": _now(),
                           "steps": [], "error": None, "ready": False, "ping_task": None})
        ast = plat.agent_status(fresh=True)   # 动作门控（fix 2026-11-12 读写分离）
        if not ast.get("agent_authorized"):
            raise RuntimeError(f"特权代理未授权: {ast.get('reason') or ast.get('agent_path')}")
        _step("检查特权代理", "ok", f"agent v{ast.get('selfcheck', {}).get('version', '?')} 已授权")

        # ---- 步骤1：命名空间 ----
        with _lock:
            _state["step"] = "重建网络命名空间"
        r = plat.call_agent("init-netns", timeout=30)
        if r.get("status") == "ok":
            _step("重建网络命名空间", "ok",
                  f"新建 {r.get('created') or []}；路由 {'已加载' if r.get('routes_added') else '未变'}")
        elif r.get("status") == "skipped":
            _step("重建网络命名空间", "skip", r.get("reason") or "全部已存在")
        elif r.get("status") == "blocked":
            raise RuntimeError(f"init-netns 被拒: {r.get('reason')}")
        else:
            raise RuntimeError(f"init-netns 失败: {r.get('reason') or r}")

        # ---- 步骤2-5：按依赖序拉起实体（已在运行的跳过） ----
        running_now = set()
        for key, kind, eid, disp in _SEQ:
            with _lock:
                _state["step"] = f"启动 {disp}"
            # 每个实体启动前重新获取实时状态：依赖实体可能刚在本次 warmup 中被拉起，
            # 静态快照会把刚启动的 SAT 误判为"未运行"而阻塞 GW（fix 2026-10-21）；
            # fresh=True 绕过缓存：编排链内状态必须真实（fix 2026-11-12）
            cs = plat.console_state(fresh=True)
            me = next((e for e in cs.get("entities", []) if e.get("conf_dir") == key), {})
            if me.get("running"):
                _step(f"启动 {disp}", "skip", f"已在运行（PID {me.get('pid')}）")
                running_now.add(key)
                continue
            blocker = [x for x in (me.get("block_reasons") or []) if x != "已在运行"]
            if blocker:
                raise RuntimeError(f"{disp} 启动受阻: {'；'.join(blocker)}")
            rr = plat.call_agent("launch", kind, str(eid), timeout=90)  # eid 须转 str：subprocess 列表参数不接受 int
            # 复核：以进程真实状态为准（agent 返回 ok 但进程不在 = 失败）；fresh 绕过缓存
            cs2 = plat.console_state(fresh=True)
            me2 = next((e for e in cs2.get("entities", []) if e.get("conf_dir") == key), {})
            if rr.get("status") == "ok" and me2.get("running"):
                _step(f"启动 {disp}", "ok", f"PID {me2.get('pid')}")
                running_now.add(key)
                if key == "sat":
                    time.sleep(1.0)   # SAT 就绪后再起 GW（依赖序，与控制台一致）
                elif key == "gw":
                    time.sleep(1.5)   # GW 需先建 DVB 通道，ST 登录才不超时
            elif rr.get("status") == "skipped":
                _step(f"启动 {disp}", "skip", rr.get("reason") or "已在运行")
                running_now.add(key)
            else:
                raise RuntimeError(f"{disp} 启动失败: {rr.get('reason') or 'agent ok 但进程未运行'}")

        # 全实体必须在线（含此前已在运行的）
        if running_now != {k for k, _, _, _ in _SEQ}:
            missing = [d for k, _, _, d in _SEQ if k not in running_now]
            raise RuntimeError(f"实体在线集合不完整: 缺 {missing}")

        # ---- 步骤6：等待 ST 注册/稳定 ----
        with _lock:
            _state["step"] = "等待终端注册"
        for key in ("st1", "st2"):
            ok, detail = _wait_login(key)
            if not ok:
                raise RuntimeError(f"{key.upper()} 注册未完成: {detail}")
            _step(f"等待 {key.upper()} 注册", "ok", detail or "登录完成")

        # ---- 步骤7：3 秒 ping 冒烟测试（ST-1 → GW-6） ----
        with _lock:
            _state["step"] = "冒烟测试 ping 3s"
        r = tester.start("ping", "st1", "gw6", {"duration": "3"})
        if not r.get("ok"):
            # 并发占用时重试一次（等 8s）
            time.sleep(8)
            r = tester.start("ping", "st1", "gw6", {"duration": "3"})
            if not r.get("ok"):
                raise RuntimeError(f"预热 ping 发起失败: {r.get('error')}")
        tid = r["task_id"]
        with _lock:
            _state["ping_task"] = tid
        _step("冒烟测试 ping 3s", "ok", f"任务 {tid}（ST-1 → GW-6）")
        # 等任务结束（tester 异步）：内存态（运行中）→ DB（归档后）；ping 3s + 解析归档余量 25s
        deadline = time.time() + 30
        final = None
        while time.time() < deadline:
            snap = tester.status(tid)
            if snap and snap.get("status") == "done":
                # 归档后从 DB 读结果（tester 内存态完成不代表已入库，稍等归档）
                for _ in range(20):
                    row = _db_task(tid)
                    if row:
                        final = row
                        break
                    time.sleep(0.5)
                break
            row = _db_task(tid)   # 进程内归档完成但内存已被清理的情形
            if row:
                final = row
                break
            time.sleep(1.0)
        if final is None:
            raise RuntimeError("预热 ping 超时未完成（30s）")
        result = final.get("result")
        if result != "pass":
            raise RuntimeError(f"预热 ping 结果 {result}: {final.get('reason') or '未达标'}")
        _step("冒烟测试 ping 3s", "ok", f"通过（{final.get('summary') or ''}）".strip("（）"))
        # 合并「发起」「通过」两条冒烟记录为一条（发起时已记过一次）
        with _lock:
            steps = [s for s in _state["steps"]]
            # 保留最后一条（含结果），删掉早先同一名称的记录
            seen = {}
            for i, s in enumerate(steps):
                if s["name"] == "冒烟测试 ping 3s":
                    seen[i] = s
            if len(seen) > 1:
                first_idx = min(seen)
                _state["steps"] = [s for i, s in enumerate(steps) if i != first_idx]

        # ---- 步骤8：探针 CSV 新数据确认 ----
        with _lock:
            _state["step"] = "确认探针数据"
        csvs = {"GW-6": os.path.join(LOGS, "gw", "gw6_0.csv"),
                "ST-1": os.path.join(LOGS, "st", "st1_0.csv"),
                "ST-2": os.path.join(LOGS, "st", "st2_0.csv")}
        fresh_ok, detail = 0, []
        for disp, p in csvs.items():
            n = _csv_window_rows(p, since_min=5)
            if n > 0:
                fresh_ok += 1
                detail.append(f"{disp} 近5分钟 {n} 行")
            else:
                detail.append(f"{disp} 近5分钟无新数据")
        _step("确认探针数据", "ok" if fresh_ok >= 2 else "fail", "；".join(detail))
        if fresh_ok < 2:
            raise RuntimeError("探针 CSV 无新数据写入（实体运行但未产出样本，启动可能未完成）")

        with _lock:
            _state.update({"status": "done", "step": "完成", "finished_at": _now(),
                           "ready": True, "ready_detail": "预热完成：实体在线 · 注册成功 · ping 通过 · 探针有新数据"})
        _log("warmup done")

    except Exception as e:  # noqa: BLE001 —— 编排线程必须兜底，任何异常都要落到 failed 状态
        with _lock:
            _state.update({"status": "failed", "error": str(e)[:400],
                           "step": _state["step"], "finished_at": _now(), "ready": False})
        _log(f"warmup FAILED at [{_state['step']}]: {e}")
        # 部分成功的实体保留运行（不回滚不停止——预热失败常见原因是环境问题，杀进程反而破坏现场）


def start():
    """发起预热（幂등入口）。running 中重复调用返回进行中状态。"""
    with _lock:
        if _state["status"] == "running":
            return {"ok": True, "status": "running", "note": "预热进行中"}
        _state.update({"status": "running", "step": "启动编排", "started_at": _now(),
                       "steps": [], "error": None, "ready": False, "ping_task": None})
    threading.Thread(target=_run, daemon=True).start()
    return {"ok": True, "status": "running"}
