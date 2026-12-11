#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""test_agent_static.py — 特权代理 v1.4.0 静态断言（TerminalLifecycle）

零 root：仅静态检查 + 非 root 参数校验路径。安装版（生产）仍是 1.3.0 时，
本套断言源码合规性；生产安装列入批准窗口（doc 04 §2.5）。
"""
import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
AGENT_SRC = os.path.normpath(os.path.join(HERE, "..", "..", "collector", "agent.sh"))

PASS = 0
FAIL = 0


def check(name, ok, detail=""):
    global PASS, FAIL
    PASS += 1 if ok else 0
    FAIL += 0 if ok else 1
    print(f"  [{'通过' if ok else '失败'}] {name}" + (f" — {detail}" if detail else ""))


def main():
    src = open(AGENT_SRC, encoding="utf-8").read()
    print("== agent.sh v1.4.0 静态断言 ==")
    check("bash 语法", subprocess.run(["bash", "-n", AGENT_SRC]).returncode == 0)
    check("版本号 1.4.0", 'AGENT_VERSION="1.4.0"' in src)
    check("白名单含 add-st-netns", "add-st-netns" in src and "add_st_netns() " in src)
    check("白名单含 del-st-netns", "del-st-netns" in src and "del_st_netns() " in src)
    # shell 内建 eval/exec 才危险；`ip netns exec <ns> cmd` 是 ip 的子命令（数组参数），非执行任意串
    code_lines = [l for l in src.splitlines() if not l.strip().startswith("#")]
    code = "\n".join(code_lines)
    check("无 shell eval（内建）", not re.search(r"(^|[;&|]\s*|\bthen\s+|\bdo\s+)eval\s", code, re.M))
    check("无 shell exec（命令位）", not re.search(r"(^|[;&|]\s*)exec\s", code, re.M))
    check("rm -rf 不存在", "rm -rf" not in src)
    check("无 curl/wget 外联", not re.search(r"\bcurl\b|\bwget\b", src))
    check("add 校验目录存在", '目录 ethernet2/st$id 不存在' in src)
    check("add 校验 netns 不存在", 'netns $n 已存在' in src)
    check("add 校验桥存在", 'opensand_dev 桥不存在' in src and 'opensand_emu 桥不存在' in src)
    check("add 失败回滚函数", "netns_add_rollback()" in src)
    check("add 资源规则与 opensand-network 同源",
          "192.168.100.$((id + 1))" in src and "192.168.18.$((id + 1))" in src
          and "192.168.63.$id" in src and "printf '00:00:00:00:00:%02X'" in src)
    check("del 校验无 opensand 进程", '内有 opensand 进程' in src)
    check("del 幂等跳过", 'netns %s 不存在' in src or "netns \" 不存在" in src or 'skipped' in src)
    check("管理路由动作保留", 'MGMT_NET' in src and 'route replace' in src)
    check("审计日志动作", 'AUDIT_LOG' in src and 'add-st-netns id=' in src)
    # 非 root 行为
    r = subprocess.run(["bash", AGENT_SRC, "add-st-netns", "3"], capture_output=True, text=True)
    check("非 root 下拒绝（不自伪装成功）", '"status":"error"' in r.stdout and "requires root" in r.stdout)
    r2 = subprocess.run(["bash", AGENT_SRC, "add-st-netns"], capture_output=True, text=True)
    check("缺参数报用法", "用法: add-st-netns" in r2.stdout)
    # 既有动作未破坏
    for act in ("selfcheck", "init-netns", "launch", "stop", "netip",
                "test-ping", "test-server", "test-client", "test-stop"):
        check(f"既有动作 {act} 分支保留", f'  {act})' in src)
    print(f"\n==== agent 静态断言: {PASS} 通过 / {FAIL} 失败 ====")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
