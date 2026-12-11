#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""resource_lock.py — 仿真资源独占锁（P2.5，2026-11-25；租约模型 v2）

语义（任务书 §七：防止多用户同时执行拓扑修改、实体重启、环境恢复；只读不被锁阻断）：

  租约模型：锁状态 = data/sim.lock 内的 holder 记录（pid/user/reason/token/expiry），
  读写临界区由 flock 短暂保护（只在 acquire/release 边界持有，不做长持 fd）——
  规避"编排进程持 flock 期间再调后端写 API 导致自锁死"的死锁形态。

  - acquire(reason, ttl)  → 原子获取租约：已有未过期租约则失败（409 语义）；成功返回
    token。调用方（sim-manager / 前端一键部署）把 token 放入后续写请求头 X-Sim-Token。
  - release(token)        → 校验后清除租约；不匹配拒绝（防误释放他人锁）。
  - guard_write(token)    → 后端写类端点前置守卫：租约存在且 token 不匹配 → 返回
    holder（调用方回 409 + 持锁人信息，不排队不静默）；无租约或 token 匹配 → 放行。
  - 僵死锁自愈：租约带 expiry（默认 15 分钟），过期视为无锁；进程退出残留的租约
    同样按 TTL 自愈。全部获取/释放/拒绝写审计日志 data/sim-lock.log。

只读端点（GET）完全不经过本模块；锁的 HTTP 入口见 server.py /api/sim/lock*。
无第三方依赖。
"""
import fcntl
import json
import os
import time
import uuid

import paths

DEFAULT_TTL_S = 15 * 60          # 编排租约：15 分钟（覆盖按序重启 + 注册 + 探针确认）
MAX_TTL_S = 60 * 60              # 单次租约上限 1 小时（防滥用）


def _lock_path() -> str:
    d = os.path.join(paths.root(), "test-platform", "data")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, "sim.lock")


def _audit_path() -> str:
    return os.path.join(paths.root(), "test-platform", "data", "sim-lock.log")


def _audit(event: str, info: dict) -> None:
    try:
        with open(_audit_path(), "a", encoding="utf-8") as fp:
            fp.write(json.dumps({"ts": time.strftime("%Y-%m-%d %H:%M:%S"),
                                 "event": event, **info}, ensure_ascii=False) + "\n")
    except OSError:
        pass   # 审计失败不影响锁功能（磁盘满等极端场景）


def _read_holder_raw(fd: int) -> dict | None:
    os.lseek(fd, 0, os.SEEK_SET)
    raw = os.read(fd, 65536).decode("utf-8", "replace").strip()
    if not raw:
        return None
    try:
        h = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(h, dict) or "expiry" not in h:
        return None
    if float(h["expiry"]) < time.time():
        return None        # 租约过期：视为无锁（僵死自愈）
    return h


def acquire(reason: str, ttl_s: int = DEFAULT_TTL_S) -> dict:
    """获取编排租约。返回 {ok, token, holder} 或 {ok:False, holder:现有持锁人}。"""
    ttl = max(1, min(int(ttl_s), MAX_TTL_S))
    fd = os.open(_lock_path(), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        cur = _read_holder_raw(fd)
        if cur:
            _audit("acquire-rejected", {"reason": reason, "holder": cur})
            return {"ok": False, "holder": cur}
        token = uuid.uuid4().hex[:12]
        holder = {"pid": os.getpid(), "user": os.environ.get("USER") or os.environ.get("LOGNAME") or "?",
                  "reason": reason, "token": token,
                  "acquired": time.strftime("%Y-%m-%d %H:%M:%S"),
                  "expiry": round(time.time() + ttl, 3)}
        os.lseek(fd, 0, os.SEEK_SET)
        os.ftruncate(fd, 0)
        os.write(fd, json.dumps(holder, ensure_ascii=False).encode())
        _audit("acquire", holder)
        return {"ok": True, "token": token, "holder": holder}
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


def release(token: str) -> dict:
    """释放租约（token 必须匹配）。"""
    fd = os.open(_lock_path(), os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        cur = _read_holder_raw(fd)
        if not cur or cur.get("token") != token:
            _audit("release-rejected", {"token": token, "holder": cur})
            return {"ok": False, "reason": "token 不匹配或租约已不存在（可能已过期自愈）", "holder": cur}
        os.lseek(fd, 0, os.SEEK_SET)
        os.ftruncate(fd, 0)
        _audit("release", cur)
        return {"ok": True, "released": cur}
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


def holder_info() -> dict | None:
    """只读查询当前租约（诊断页/CLI status 用；绝不获取锁）。"""
    try:
        fd = os.open(_lock_path(), os.O_RDONLY)
    except OSError:
        return None
    try:
        fcntl.flock(fd, fcntl.LOCK_SH)
        return _read_holder_raw(fd)
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


def guard_write(token: str | None) -> dict | None:
    """写类端点前置守卫。返回 None = 放行；返回 holder dict = 应回 409。"""
    h = holder_info()
    if h and (not token or h.get("token") != token):
        _audit("write-rejected", {"holder": h, "req_token": token or ""})
        return h
    return None
