#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""paths.py — OPENSAND_ROOT 统一路径基础模块（P2.1 路径解耦，2026-11-25）

解析规则（优先级从高到低）：
  1. 环境变量 OPENSAND_ROOT（交付镜像由 systemd / 启动器 / install.sh 注入）
  2. 相对布局自动推断：本文件位于 <ROOT>/test-platform/backend/，ROOT = 上两级
     （与既有生产布局、P1 方案 §6.1 标准布局均兼容，消除个人绝对路径依赖）

数据红线（任务书 P2.1）：
  - 显式设置的 OPENSAND_ROOT 不存在、或缺少 ethernet2/ 时 → 启动即明确报错退出，
    绝不静默回退到错误目录；
  - 自动推断失败（目录结构不符）→ 同样明确报错，提示设置 OPENSAND_ROOT；
  - opensandLogs 缺失仅告警不退出（全新环境首次启动时日志目录尚未生成属正常）。

ET2 可用 OPENSAND_ET2 单独覆盖（终端生命周期沙盒/测试用途），默认 <ROOT>/ethernet2。
本模块是后端唯一的路径解析入口；collector/capture_test.py 与 agent.sh 复用同一规则
（脚本内分别以 Python/bash 等价实现，规则与函数语义保持一致）。
"""
import os
import sys
from pathlib import Path

_ENV_NAME = "OPENSAND_ROOT"
_ENV_ET2 = "OPENSAND_ET2"
_AUTO_LAYOUT_REQUIRE = ("ethernet2",)          # 自动推断必须存在的子目录
_WARN_ONLY = ("opensandLogs",)                # 仅告警


def _resolve_root() -> Path:
    env = os.environ.get(_ENV_NAME, "").strip()
    if env:
        root = Path(env).expanduser().resolve()
        if not root.is_dir():
            sys.stderr.write(
                f"[paths] FATAL: {_ENV_NAME}={env} 目录不存在，拒绝启动（不会静默使用其他目录）。\n"
                f"         请检查环境变量设置，或取消设置以启用自动推断。\n")
            raise SystemExit(2)
        if not (root / "ethernet2").is_dir():
            sys.stderr.write(
                f"[paths] FATAL: {root} 下缺少 ethernet2/（OPENSAND_ROOT 应指向项目根，"
                f"即包含 ethernet2/ 与 test-platform/ 的目录），拒绝启动。\n")
            raise SystemExit(2)
        return root
    # 自动推断：backend/../..
    root = Path(__file__).resolve().parents[2]
    if all((root / d).is_dir() for d in _AUTO_LAYOUT_REQUIRE):
        return root
    sys.stderr.write(
        f"[paths] FATAL: 无法自动推断项目根（在 {root} 下未找到 {'/'.join(_AUTO_LAYOUT_REQUIRE)}）。\n"
        f"         请设置环境变量 {_ENV_NAME}=<项目根目录> 后重试。\n")
    raise SystemExit(2)


def root() -> str:
    """项目根目录（str）。启动即校验，失败抛 SystemExit（明确错误，不静默）。"""
    return str(_resolve_root())


def et2() -> str:
    """实体配置目录 ethernet2/。OPENSAND_ET2 可覆盖（沙盒/测试），默认 <ROOT>/ethernet2。"""
    env = os.environ.get(_ENV_ET2, "").strip()
    if env:
        p = Path(env).expanduser().resolve()
        if not p.is_dir():
            sys.stderr.write(f"[paths] FATAL: {_ENV_ET2}={env} 目录不存在，拒绝启动。\n")
            raise SystemExit(2)
        return str(p)
    return os.path.join(root(), "ethernet2")


def logs() -> str:
    """引擎日志与探针 CSV 根目录。缺失仅告警（新环境首启正常）。"""
    p = Path(root()) / "opensandLogs"
    if not p.is_dir():
        sys.stderr.write(f"[paths] WARN: {p} 不存在（新环境首次启动或实体从未运行，"
                         f"监控数据将如实显示未采集）。\n")
    return str(p)


def require(*rels: str) -> None:
    """启动期 fail-fast 校验：相对 ROOT 的必需路径必须存在，否则明确报错退出。"""
    for rel in rels:
        p = Path(root()) / rel
        if not p.exists():
            sys.stderr.write(f"[paths] FATAL: 必需路径不存在: {p}（拒绝启动，不静默降级）。\n")
            raise SystemExit(2)
