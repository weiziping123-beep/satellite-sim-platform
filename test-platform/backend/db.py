#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""db.py — SQLite 数据层（Python 标准库 sqlite3）"""
import os
import sqlite3

DB_PATH = os.environ.get(
    "TESTVIZ_DB",
    os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "testviz.db"),
)

SCHEMA = """
CREATE TABLE IF NOT EXISTS test_task (
  task_id        TEXT PRIMARY KEY,
  test_kind      TEXT NOT NULL,
  src_entity     TEXT NOT NULL,
  dst_entity     TEXT NOT NULL,
  src_addr       TEXT, dst_addr TEXT,
  params         TEXT NOT NULL,
  status         TEXT NOT NULL,
  result         TEXT,
  result_reason  TEXT,
  t_start        TEXT NOT NULL,
  t_end          TEXT,
  t_end_receiver TEXT,
  trigger_mode   TEXT NOT NULL DEFAULT 'manual',
  exit_code      INTEGER,
  archive_dir    TEXT NOT NULL,
  notes          TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS test_task_summary (
  task_id        TEXT PRIMARY KEY REFERENCES test_task(task_id),
  tcp_bps_sender REAL, tcp_bps_receiver REAL,
  tcp_seconds_sender REAL, tcp_seconds_receiver REAL,
  tcp_retransmits INTEGER, tcp_bytes INTEGER,
  udp_bps        REAL, udp_jitter_ms REAL,
  udp_lost INTEGER, udp_total INTEGER, udp_loss_pct REAL, udp_rate_target REAL,
  rtt_min_ms REAL, rtt_avg_ms REAL, rtt_max_ms REAL, rtt_mdev_ms REAL,
  pkt_sent INTEGER, pkt_recv INTEGER, icmp_loss_pct REAL, icmp_errors INTEGER,
  achievement_pct REAL, stability_cv_pct REAL,
  summary_json    TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS metric_point (
  task_id TEXT NOT NULL REFERENCES test_task(task_id),
  ts      TEXT NOT NULL,
  entity  TEXT NOT NULL,
  metric  TEXT NOT NULL,
  value   REAL,
  unit    TEXT NOT NULL,
  src_col TEXT,
  PRIMARY KEY (task_id, ts, entity, metric)
);
CREATE INDEX IF NOT EXISTS idx_metric_q ON metric_point(entity, metric, ts);
CREATE TABLE IF NOT EXISTS csv_probe_row (
  task_id TEXT NOT NULL,
  ts      TEXT NOT NULL,
  entity  TEXT NOT NULL,
  raw     TEXT NOT NULL,
  parsed  TEXT NOT NULL,
  PRIMARY KEY (task_id, ts, entity)
);
CREATE TABLE IF NOT EXISTS anomaly_event (
  event_id  INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,
  entity    TEXT NOT NULL,
  level     TEXT NOT NULL,
  category  TEXT NOT NULL,
  pattern   TEXT NOT NULL,
  is_transient INTEGER DEFAULT 0,
  task_id   TEXT,
  raw_line  TEXT NOT NULL,
  file_path TEXT NOT NULL,
  UNIQUE (ts, entity, pattern, raw_line)
);
CREATE TABLE IF NOT EXISTS topology_snapshot (
  snap_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         TEXT NOT NULL,
  task_id    TEXT,
  entities   TEXT NOT NULL,
  discovered_from TEXT NOT NULL
);
-- fix 2026-11-09 TerminalLifecycle（doc 02 §2）：统一终端注册表（tombstone 保留行，
-- tal_id/mac 唯一约束防复用；op 表全操作审计）
CREATE TABLE IF NOT EXISTS terminal_registry (
  terminal_key   TEXT PRIMARY KEY,
  display        TEXT NOT NULL,
  tal_id         INTEGER NOT NULL UNIQUE,
  mac_address    TEXT NOT NULL UNIQUE,
  emu_ip         TEXT NOT NULL,
  dev_ip         TEXT NOT NULL,
  tap_ip         TEXT NOT NULL,
  category       TEXT NOT NULL,
  carrier_profile TEXT,
  phy_binding    TEXT,
  link_profile   TEXT NOT NULL,
  status         TEXT NOT NULL,
  enabled        INTEGER NOT NULL DEFAULT 1,
  pinned         INTEGER NOT NULL DEFAULT 0,
  config_hash    TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT,
  history_ref    TEXT
);
CREATE TABLE IF NOT EXISTS terminal_registry_op (
  op_id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  op TEXT NOT NULL,
  terminal_key TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'web-v2',
  detail TEXT NOT NULL,
  outcome TEXT NOT NULL
);
"""

def connect():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    return conn
