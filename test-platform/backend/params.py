# -*- coding: utf-8 -*-
"""
params.py — OpenSAND 通信参数扫描 / 校验 / 写入 / 备份 / 恢复
原则:
  - 只开放"已确认真实支持"的参数（profile.xml 直接编辑 + 实体重启生效）
  - infrastructure 仍只读；topology 中「前向/返向载波」子集经审计（docs/carrier-audit.md）后开放编辑，
    写入同步 4 实体 topology_updated.xml + 4 模板 topology.xml（防 generate-xml 回滚），其余 topology 字段仍只读
  - 写入 = 自动备份 + 硬校验(类型/枚举/路径存在/跨文件联动) + 软警告(链路语义) + 原子替换 + 回读验证
  - 绝不自动重启实体；写入仅返回 restart_required 提示
证据链（源码）:
  - opensand-core/src/physical_layer/GroundPhysicalChannel.cpp:
      getCurrentCn()      = clear_sky_condition - attenuation          (单链路 C/N)
      computeTotalCn()    = 10*log10(1/(10^(up/10)^-1 + 10^(down/10)^-1)) (总 C/N 串联合成)
  - 衰减插件枚举注册名: opensand-core/src/physical_layer/plugins/attenuation/*/[A-Z]*.h
      Ideal / File / On/Off / Triangular
  - 各插件子参数 ID: Ideal.cpp(ideal_attenuation_value) / File.cpp(file_attenuation_file, file_attenuation_loop)
      / OnOff.cpp(onoff_attenuation_on/off/amplitude) / Triangular.cpp(triangle_attenuation_period/slope)
  - DAMA 单位: DamaCtrlRcs2.cpp "update RBDC max to %u kbits/s"
"""
import os
import re
import json
import difflib
import xml.etree.ElementTree as ET
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import paths   # P2.1：统一路径解析（env 覆盖语义不变，缺目录 fail-fast）
ET2 = paths.et2()
BACKUP_DIR = os.environ.get("OPENSAND_PARAM_BACKUP_DIR",
                            os.path.join(ROOT, "data", "param-backups"))

ATTENUATION_TYPES = ["Ideal", "File", "On/Off", "Triangular"]

# 每种衰减模型运行时必需的子参数（缺失将导致实体启动失败；依据各插件 init() 源码）
REQUIRED_SUBPARAMS = {
    "Ideal":     [("ideal_attenuation_value", "恒定衰减值 dB")],
    "File":      [("file_attenuation_file", "衰减文件路径"), ("file_attenuation_loop", "循环播放开关")],
    "On/Off":    [("onoff_attenuation_on", "ON 时长"), ("onoff_attenuation_off", "OFF 时长"), ("onoff_attenuation_amplitude", "ON 衰减幅度 dB")],
    "Triangular": [("triangle_attenuation_period", "周期"), ("triangle_attenuation_slope", "斜率 dB/周期")],
}

# 与衰减类型联动的子参数（type_dep: 仅当 attenuation_type 为该值时生效）
_TYPE_SUB = {
    "Ideal": [
        ("ideal_attenuation_value", "double", "dB", "恒定衰减值", False),
        ("file_attenuation_file", "path", "—", "衰减时间序列文件（首列秒,次列衰减dB）", False),
        ("file_attenuation_loop", "bool", "—", "文件到尾后循环播放", False),
        ("onoff_attenuation_on", "int", "个刷新周期", "On/Off 模式 ON 时长", False),
        ("onoff_attenuation_off", "int", "个刷新周期", "On/Off 模式 OFF 时长", False),
        ("onoff_attenuation_amplitude", "double", "dB", "On/Off 模式 ON 时衰减幅度", False),
        ("triangle_attenuation_period", "int", "个刷新周期", "Triangular 模式周期", False),
        ("triangle_attenuation_slope", "double", "dB/刷新周期", "Triangular 模式斜率", False),
    ],
}

def _def(tag, label, ptype, unit, desc, evidence, verify=None, enum=None, soft=None,
         type_dep=None, applies=("gw", "st")):
    return {"key": tag, "label": label, "ptype": ptype, "unit": unit, "desc": desc,
            "evidence": evidence, "verify": verify, "enum": enum, "soft": soft,
            "type_dep": type_dep, "applies": list(applies)}

# ---------- profile.xml 可编辑参数定义 ----------
def _defs_for(kind):
    """kind: gw|st。返回该实体类型的可编辑参数定义列表。"""
    defs = []
    defs.append(_def("delay_value", "链路传播时延 (ConstantDelay)", "uint", "ms",
                     "ConstantDelay 插件的恒定传播时延，双向（一跳≈该值，双终端路径约2倍）",
                     "plugins/satdelay/constant/ConstantDelay.cpp:75 delay_value (uint)",
                     verify="重启后探针 phy.delay 应等于该值", soft=(0, 1000)))
    for link, cn in (("uplink", "上行"), ("downlink", "下行")):
        p = f"physical_layer/{link}_attenuation"
        defs.append(_def(f"{link}.clear_sky", f"{cn}晴空条件 C/N (clear_sky)", "double", "dB",
                         f"{cn}链路晴空 C/N。单链路实际 C/N = clear_sky − 当前衰减；总 C/N 由上下行线性域串联合成",
                         "GroundPhysicalChannel.cpp:74 clear_sky (double, dB)",
                         verify=f"重启后探针 {link}_clear_sky_condition 应等于该值，total_cn 相应变化",
                         soft=(0, 60), applies=("gw", "st")))
        defs.append(_def(f"{link}.attenuation_type", f"{cn}衰减插件类型", "enum", "",
                         f"{cn}衰减模型。当前已安装且注册的 4 种: Ideal/File/On/Off/Triangular",
                         "plugins/attenuation/{ideal,file,on_off,triangular}/*.h CREATE() 注册名",
                         verify="重启后探针衰减曲线形状应变化（Ideal=恒定, File=随文件, On/Off=方波, Triangular=三角波）",
                         enum=ATTENUATION_TYPES, applies=("gw", "st")))
        # 类型子参数（存于同一父节点下）
        for tag, ptype, unit, desc, needed in (
            ("ideal_attenuation_value", "double", "dB", "Ideal 模式恒定衰减值", True),
            ("file_attenuation_file", "path", "", "File 模式衰减文件 CSV 路径（原格式: 秒,衰减dB）", True),
            ("file_attenuation_loop", "bool", "", "File 模式结尾循环播放", True),
            ("onoff_attenuation_on", "int", "个刷新周期", "On/Off 模式 ON 时长", True),
            ("onoff_attenuation_off", "int", "个刷新周期", "On/Off 模式 OFF 时长", True),
            ("onoff_attenuation_amplitude", "double", "dB", "On/Off 模式 ON 时衰减幅度", True),
            ("triangle_attenuation_period", "int", "个刷新周期", "Triangular 模式周期", True),
            ("triangle_attenuation_slope", "double", "dB/刷新周期", "Triangular 模式斜率", True),
        ):
            dep = ("Ideal" if tag.startswith("ideal") else "File" if tag.startswith("file")
                   else "On/Off" if tag.startswith("onoff") else "Triangular")
            defs.append(_def(f"{link}.{tag}", f"{cn}衰减 · {desc}", ptype, unit,
                             f"仅当 {cn} attenuation_type={dep} 时被 OpenSAND 读取；当前文件中未配置时写入将新增该元素",
                             f"plugins/attenuation/{'on_off' if tag.startswith('onoff') else 'ideal' if tag.startswith('ideal') else 'file' if tag.startswith('file') else 'triangular'} 注册参数 {tag}",
                             verify=f"重启后探针 {link}_attenuation 曲线应按该参数变化",
                             soft=(0, 50) if ptype == "double" else None,
                             type_dep=dep, applies=("gw", "st")))
    if kind == "st":
        # ---- 接入模式开关（profile.xml access/settings；三种模式互斥切换）----
        defs.append(_def("dama_enabled", "DAMA 模式开关 dama_enabled", "bool", "",
                         "启用 DAMA 接入（终端通过 DAMA 调度申请带宽；切换模式时与 ra_enabled/scpc_enabled 互斥）",
                         "profile.xml access.settings.dama_enabled；EntitySt.cpp:140 读取",
                         verify="重启 ST 后按 DAMA 载波接入", enum=None))
        defs.append(_def("scpc_enabled", "SCPC 模式开关 scpc_enabled", "bool", "",
                         "启用 SCPC 专属载波接入（切换时与 dama_enabled/ra_enabled 互斥；需拓扑存在 SCPC 载波才真正生效）",
                         "profile.xml access.settings.scpc_enabled；OpenSandModelConf.cpp:1521 读取",
                         verify="重启 ST 后按 SCPC 载波接入（需 topology 有 type=SCPC 载波）", enum=None))
        defs.append(_def("scpc.carrier_duration", "SCPC 载波时长", "int", "ms",
                         "SCPC 载波占用时长（BlockDvbTal.cpp 读取，单位毫秒）",
                         "profile.xml access/scpc/carrier_duration；BlockDvbTal.cpp:1033-1045",
                         verify="重启 ST 后生效", soft=(1, 10000)))
        defs.append(_def("dama.cra", "DAMA 固定分配 CRA", "int", "kbit/s",
                         "终端固定分配容量（无论是否有业务流量）",
                         "opensand-core/src/dvb/dama DamaCtrlRcs2.cpp（kbits/s）",
                         verify="重启后无流量时 ST 探针 alloc_total / allocation.total 应≥CRA", soft=(0, 10000)))
        defs.append(_def("dama.rbdc_enabled", "RBDC 按需分配开关", "bool", "",
                         "开启后终端按队列需求请求带宽（受 rbdc_max 上限）",
                         "profile.xml access.dama（DVB-RCS2 DAMA agent）",
                         verify="重启后有流量时 GW 探针 rbdc_requested_capacity 应出现请求", enum=None))
        defs.append(_def("dama.rbdc_max", "RBDC 请求上限", "int", "kbit/s",
                         "单终端 RBDC 请求容量上限（当前返向频带总容量 5000 kbit/s，超出仅受频带共享约束）",
                         "DamaCtrlRcs2.cpp:274 'update RBDC max to %u kbits/s'",
                         verify="重启后有流量时 GW 探针 rbdc_requested_capacity ≤ 该值", soft=(0, 30000)))
        # ---- 随机接入（profile.xml access 节点，审计 docs/random-access-audit.md §1.2/§1.3）----
        defs.append(_def("ra.enabled", "随机接入开关 ra_enabled", "bool", "",
                         "控制整个 random_access 节点的启用（关闭时终端不初始化随机接入）",
                         "SlottedAlohaTal.cpp:76-79 setProfileReference；BlockDvbTal.cpp:971-981 读取",
                         verify="开启并填写全部子参数后重启 ST，日志 dvb.st%d 下应初始化 Slotted Aloha（另需 topology 存在随机接入载波才能实际工作）"))
        defs.append(_def("ra.replicas", "随机接入 · 帧副本数 replicas", "uint", "包",
                         "每包发送的副本数（CRDSA 消解依赖；运行时受每载波时隙数约束）",
                         "SlottedAlohaTal.cpp:81,127；时隙钳制 :139-147",
                         verify="重启 ST 后该值参与 Slotted Aloha 发包", soft=(0, 64)))
        defs.append(_def("ra.max_packets", "随机接入 · 每帧最大包数 max_packets", "uint", "包",
                         "每个 Slotted Aloha 帧内最大发送包数（与副本数乘积 ≤ 每载波时隙数）",
                         "SlottedAlohaTal.cpp:82,120；时隙钳制 :139-147",
                         verify="重启 ST 后生效", soft=(0, 64)))
        defs.append(_def("ra.timeout", "随机接入 · 接入超时 timeout", "uint", "Slotted Aloha 帧",
                         "发出随机接入包后等待 ACK 的超时（1 帧 = crdsa_frame 个 DVB-RCS2 超帧）；过小导致 ST 启动失败",
                         "SlottedAlohaTal.cpp:149-173（下限公式 2×crdsa_delay + 帧时长）",
                         verify="重启 ST 生效；下限由校验器按当前链路参数动态计算"))
        defs.append(_def("ra.max_retry", "随机接入 · 最大重传次数 max_retry", "uint", "次",
                         "随机接入包最大重传次数，超过后丢弃",
                         "SlottedAlohaTal.cpp:83,175", verify="重启 ST 生效", soft=(0, 64)))
        defs.append(_def("ra.backoff_algo", "随机接入 · 退避算法 backoff_algo", "enum", "",
                         "冲突后的退避策略（BEB 二进制指数 / EIED 指数增指数减 / MIMD 乘性增减）",
                         "枚举注册 SlottedAlohaTal.cpp:72；实例化 :205-223",
                         verify="重启 ST 生效", enum=RA_BACKOFF))
        defs.append(_def("ra.max_cw", "随机接入 · 最大退避窗口 max_cw", "uint", "Slotted Aloha 帧",
                         "退避窗口上限，传入所选退避算法",
                         "SlottedAlohaTal.cpp:85,190", verify="重启 ST 生效", soft=(0, 65535)))
        defs.append(_def("ra.backoff_multiple", "随机接入 · 退避倍数 backoff_multiple", "uint", "倍",
                         "退避窗口增长/收缩倍率，传入所选退避算法",
                         "SlottedAlohaTal.cpp:86,198", verify="重启 ST 生效", soft=(1, 65535)))
    if kind == "gw":
        # ---- 随机接入算法（GW/NCC 侧，审计 docs/random-access-audit.md §1.1）----
        defs.append(_def("ra.saloha_algo", "随机接入算法 saloha_algo", "enum", "",
                         "GW/NCC 侧随机接入冲突消除算法（DSA 逐时隙解码 / CRDSA 副本迭代消解）",
                         "枚举注册 SlottedAlohaNcc.cpp:77,83；读取 :148；无随机接入载波时该参数预置不读取（SpotUpward.cpp:192-197）",
                         verify="重启 GW 生效（需 topology 存在随机接入载波）", enum=RA_ALGOS))
        # ---- fix 2026-11-08 LoadAwareCarrier：载波选择策略与负载感知参数（GW profile.xml network 块）
        # 依据：SpotDownward.cpp generateConfiguration 注册 + initDama 读取注入；
        # 与 v5 carrier_switch_confirm_sf/min_dwell_sf 同块。缺省 = Legacy（旧行为不变）。
        defs.append(_def("carrier_selection_strategy", "载波选择策略 carrier_selection_strategy", "enum", "",
                         "返向 DAMA 载波组选择算法：legacy_modcod=传统 MODCOD 自适应（v5 行为逐字等价，缺省）；"
                         "joint_link_load=链路质量+负载联合感知（两级：严格更高 fmt 上调优先，等效率域负载均衡）——"
                         "启动时执行映射校验，失败自动回退 Legacy 绝不静默降级（探针 joint_mode_status 可观测）",
                         "SpotDownward.cpp generateConfiguration 注册 / initDama 读取；DamaCtrl::setCarrierSelectionStrategy 注入；"
                         "docs/LoadAwareCarrier/02_载波映射与配置规范.md §2",
                         verify="安装新引擎并重启 GW 后，GW CSV 出现 carrier_selection.strategy/joint_mode_status 探针列；"
                         "joint 模式下 joint_mode_status=0（运行中）",
                         enum=["legacy_modcod", "joint_link_load"]))
        defs.append(_def("load_balance_threshold", "负载均衡触发阈值 load_balance_threshold", "double", "归一化负载率",
                         "当前组平滑负载率 − 奔迁候选预测负载率 ≥ 阈值才评估迁移（防微差抖动）；0.05=5 个百分点",
                         "JointLinkLoadCarrierSelection.h evaluate()；docs/LoadAwareCarrier/01 §3.1",
                         verify="重启 GW 生效（仅 joint_link_load 模式被读取）", soft=(0.0, 1.0)))
        defs.append(_def("load_confirm_sf", "负载迁移确认超帧数 load_confirm_sf", "uint", "超帧",
                         "负载迁移候选需连续成立的超帧数（0=关闭第二级负载迁移，仅保留第一级上调）；"
                         "独立于 v5 carrier_switch_confirm_sf（上调用 v5 值）不覆盖既有参数",
                         "JointLinkLoadCarrierSelection.h load_confirm_sf；缺省 38≈1s（37.7 SF/s）",
                         verify="重启 GW 生效", soft=(0, 100000)))
        defs.append(_def("load_min_dwell_sf", "负载迁移最小驻留 load_min_dwell_sf", "uint", "超帧",
                         "两次主动负载迁移间的最小间隔（0=不限制）；独立于 v5 min_dwell_sf；"
                         "缺省 380≈10s（迁移代价高于上调，缺省严一个量级）",
                         "JointLinkLoadCarrierSelection.h load_dwell_sf；缺省 380",
                         verify="重启 GW 生效", soft=(0, 65535)))
        defs.append(_def("load_smoothing_window", "负载滑动平均窗口 load_smoothing_window", "uint", "超帧",
                         "S_j（上一超帧 phy 实分配符号）滑动平均长度；缺省 38≈1s 与 ACM 刷新同步；0 视为 1",
                         "JointLinkLoadCarrierSelection.h observeSuperframe 滑动窗口",
                         verify="重启 GW 生效", soft=(1, 10000)))
        defs.append(_def("max_projected_utilization", "奔迁后最大负载率 max_projected_utilization", "double", "归一化",
                         "容量守卫：奔入后预测负载率超过该值的候选组被排除（与 first-fit 截断双保险）；缺省 0.90",
                         "JointLinkLoadCarrierSelection.h evaluate() 容量守卫；缺省 0.90",
                         verify="重启 GW 生效", soft=(0.1, 1.0)))
    return defs

# ---------- 只读参数组（真实存在但本页不开放编辑，避免未经确认的重生成/重启链） ----------
READONLY_GROUPS = [
    {"group": "转发/接入策略（profile.xml，暂只读）", "items": [
        ("dama_algorithm", "DAMA 算法（Legacy）", "改动影响调度全链路，效果未验证"),
        ("gw_fifos 容量", "NM/EF/SIG/AF/BE 队列容量", "GW 侧 QoS 队列容量，改后效果未经探针验证"),
        ("minimal_condition_type", "ACM-Loop", "最小条件插件，切换需完整回归"),
        ("error_insertion_type", "Gate", "差错插入插件"),
        ("encap gse/rle", "封装协议参数", "影响所有实体协议栈"),
        ("dama.duration", "RBDC 请求时长（ST）", "语义与计量周期尚未从源码完全核实"),
    ]},
]

def _conf_dirs():
    """扫描 ET2 下含 profile.xml 的实体目录（SAT 无 profile 自动排除）。"""
    out = {}
    try:
        for d in sorted(os.listdir(ET2)):
            p = os.path.join(ET2, d, "profile.xml")
            if os.path.isfile(p):
                out[d] = p
    except OSError:
        pass
    return out

def kind_of(confdir):
    if confdir == "gw":
        return "gw"
    if confdir.startswith("st"):
        return "st"
    if confdir == "sat":
        return "sat"
    return "other"

def _get_text(tree, path):
    """path: 'a/b/c' 相对 <model><root> 的节点文本；不存在返回 None。"""
    node = tree.getroot().find("root")
    for part in path.split("/"):
        if node is None:
            return None
        node = node.find(part)
    return node.text.strip() if node is not None and node.text is not None else None

def _apply(tree, path, value):
    """设置叶子文本；路径不存在时创建（仅允许在已存在的父节点下创建子元素）。"""
    parts = path.split("/")
    node = tree.getroot().find("root")
    for part in parts[:-1]:
        nxt = node.find(part)
        if nxt is None:
            nxt = ET.SubElement(node, part)
        node = nxt
    leaf = node.find(parts[-1])
    if leaf is None:
        leaf = ET.SubElement(node, parts[-1])
    leaf.text = value

def _path_for(d, key):
    """参数 key → profile.xml 内标签路径。"""
    if key == "delay_value":
        return "physical_layer/delay/delay_value"
    if key == "dama_enabled":
        return "access/settings/dama_enabled"
    if key == "scpc_enabled":
        return "access/settings/scpc_enabled"
    if key.startswith("dama."):
        return "access/dama/" + key.split(".", 1)[1]
    if key == "ra.enabled":
        return "access/settings/ra_enabled"
    if key.startswith("ra."):
        return "access/random_access/" + key.split(".", 1)[1]
    if key.startswith("scpc."):
        return "access/scpc/" + key.split(".", 1)[1]
    # fix 2026-11-08 LoadAwareCarrier：策略参数落在 profile.xml network 块（与 v5 切换参数同区）
    if key in ("carrier_selection_strategy", "load_balance_threshold", "load_confirm_sf",
               "load_min_dwell_sf", "load_smoothing_window", "max_projected_utilization"):
        return "network/" + key
    # uplink.xxx / downlink.xxx → physical_layer/<link>_attenuation/<xxx>
    link, tag = key.split(".", 1)
    return f"physical_layer/{link}_attenuation/{tag}"

# ---------- 随机接入（审计依据 docs/random-access-audit.md）----------
RA_ALGOS = ["DSA", "CRDSA"]
RA_BACKOFF = ["BEB", "EIED", "MIMD"]
# ra_enabled=true 时 ST 必填的子参数（SlottedAlohaTal.cpp 逐一 extractParameterData，缺失即初始化失败）
RA_REQUIRED_IF_ENABLED = ["timeout", "replicas", "max_packets", "max_retry", "backoff_algo", "max_cw", "backoff_multiple"]

# ---------- ST 业务队列接入类型（st_fifos/access_type）与接入模式联动 ----------
# 依据（实测 2026-10-21）：BlockDvbTal.cpp initDama(694-704)/initSlottedAloha(950-981) 按队列 access_type
# 与本终端分组返向载波匹配，无对应载波的队列被整体移除；dama_enabled=true 且残留 SALOHA 队列时，
# ST 登录完成后立即 SIGSEGV 崩溃（先启动 GW 后重启 ST 亦复现）。故接入模式切换必须同步全部队列类型。
FIFO_ACCESS_BY_MODE = {"dama": "DAMA_RBDC", "aloha": "SALOHA"}
FIFO_LABEL = "业务队列接入类型 st_fifos/access_type（随接入模式联动改写）"

def _fifo_node(tree):
    """定位 root/network/st_fifos 节点；不存在（GW/SAT profile 无该节）返回 None。"""
    node = tree.getroot().find("root")
    for part in ("network", "st_fifos"):
        node = node.find(part) if node is not None else None
    return node

def _fifo_read(tree):
    """读 st_fifos 全部队列 {name: access_type}；无 st_fifos 返回 {}。"""
    node = _fifo_node(tree)
    out = {}
    if node is None:
        return out
    for it in node.findall("item"):
        name = (it.findtext("name") or "").strip()
        if name:
            out[name] = (it.findtext("access_type") or "").strip()
    return out

def _fifo_apply(tree, access_type):
    """全部队列 access_type 改写为指定类型；返回实际改动 [{name, old, new}]。"""
    node = _fifo_node(tree)
    if node is None:
        return []
    changed = []
    for it in node.findall("item"):
        name = (it.findtext("name") or "").strip()
        at = it.find("access_type")
        if not name or at is None:
            continue
        old = (at.text or "").strip()
        if old != access_type:
            at.text = access_type
            changed.append({"name": name, "old": old, "new": access_type})
    return changed

def _mode_of_tree(tree):
    """按最终开关判定单一接入模式: dama|aloha|scpc|none；多开返回 None（由互斥校验拦截）。"""
    def sw(p):
        return (_get_text(tree, p) or "").strip().lower() == "true"
    ons = [m for m, p in (("dama", "access/settings/dama_enabled"),
                          ("aloha", "access/settings/ra_enabled"),
                          ("scpc", "access/settings/scpc_enabled")) if sw(p)]
    if len(ons) > 1:
        return None
    return ons[0] if ons else "none"

def _fifo_link(tree):
    """接入模式 ↔ 队列类型联动：DAMA/ALOHA 模式下把 st_fifos 全部队列改写为对应类型
    （DAMA→DAMA_RBDC，ALOHA→SALOHA）；SCPC/未启用不动（专属载波语义不同/无业务队列要求）。
    返回联动改动列表 [{name, old, new}]。"""
    want = FIFO_ACCESS_BY_MODE.get(_mode_of_tree(tree))
    if want is None:
        return []
    return _fifo_apply(tree, want)

def _topo_val(confdir, path):
    """只读取 topology_updated.xml 叶子值（超时下限校验用；文件缺失返回 None）。"""
    p = os.path.join(ET2, confdir, "topology_updated.xml")
    try:
        t = ET.parse(p)
    except (OSError, ET.ParseError):
        return None
    node = t.getroot().find("root")
    for part in path.split("/"):
        if node is None:
            return None
        node = node.find(part)
    return node.text.strip() if node is not None and node.text else None

def _ra_timeout_floor(confdir="gw"):
    """按 SlottedAlohaTal.cpp:149-173 计算接入超时下限（单位：Slotted Aloha 帧）。
    sf_duration = return_duration × crdsa_frame；min_ms = 2×crdsa_delay + sf_duration；
    需 timeout × sf_duration > min_ms。返回 (floor_int, 说明) 或 (None, None)（读不到链路参数时跳过校验）。"""
    try:
        rd = float(_topo_val(confdir, "advanced_settings/links/return_duration"))
        cf = float(_topo_val(confdir, "advanced_settings/schedulers/crdsa_frame"))
        cd = float(_topo_val(confdir, "advanced_settings/schedulers/crdsa_delay"))
    except (TypeError, ValueError):
        return None, None
    sf = cf * rd
    min_ms = 2 * cd + sf
    floor = int(min_ms // sf) + 1  # timeout_ms > min_ms 严格大于
    why = (f"运行时硬校验（SlottedAlohaTal.cpp:167）：超时×{int(cf)}超帧×{rd}ms 需大于 "
           f"2×{int(cd)}ms + {sf:.1f}ms = {min_ms:.1f}ms")
    return floor, why

def _validate_value(d, raw, state):
    """硬校验返回 (errors, warnings); raw 为字符串。"""
    errs, warns = [], []
    key, ptype = d["key"], d["ptype"]
    s = str(raw).strip()
    if ptype == "double":
        try:
            v = float(s)
            if v != v or v in (float("inf"), float("-inf")):
                raise ValueError
        except ValueError:
            errs.append(f"{d['label']}: 不是合法数值（当前输入: {s!r}）")
            return errs, warns
        if d["soft"] and not (d["soft"][0] <= v <= d["soft"][1]):
            warns.append(f"{d['label']}={v} 超出常规范围 {d['soft']}，请确认链路意图（不阻止写入）")
        if "attenuation_value" in key or key.endswith("amplitude") or key.endswith("slope"):
            if v < 0:
                errs.append(f"{d['label']}: 衰减不应为负数")
            cs = state.get(("clear_sky", key.split(".")[0]))
            if cs is not None:
                cn = cs - v
                if cn < -2.35:  # MODCOD 最低门限（topology DVB-S2 id=1 threshold=-2.35dB）
                    warns.append(f"该衰减下单链路 C/N≈{cn:.2f}dB，低于最低 MODCOD 门限 −2.35dB，链路可能中断")
    elif ptype in ("int", "uint"):
        if not re.fullmatch(r"[+-]?\d+", s):
            errs.append(f"{d['label']}: 不是合法整数（当前输入: {s!r}） ")
            return errs, warns
        v = int(s)
        if ptype == "uint" and v < 0:
            errs.append(f"{d['label']}: 不允许为负")
        if d["soft"] and not (d["soft"][0] <= v <= d["soft"][1]):
            warns.append(f"{d['label']}={v} 超出常规范围 {d['soft']}（不阻止写入）")
        if key == "dama.rbdc_max" and v > 5000:
            warns.append(f"rbdc_max={v} 超出当前返向频带总容量 5000 kbit/s（多终端共享竞争，非硬限制）")
    elif ptype == "bool":
        if s not in ("true", "false"):
            errs.append(f"{d['label']}: 仅允许 true / false（当前输入: {s!r}）")
    elif ptype == "enum":
        if s not in (d["enum"] or []):
            errs.append(f"{d['label']}: 仅允许 {d['enum']}（当前输入: {s!r}）")
    elif ptype == "path":
        if not os.path.isfile(s):
            errs.append(f"{d['label']}: 文件不存在（实体启动将失败）: {s}")
    return errs, warns

def _ra_carriers_present(confdir="gw"):
    """检查 topology 返向频带是否配置随机接入载波（type=saloha/aloha）。
    返回 True=存在随机接入载波；False=返向频带存在但均为 DAMA（无随机接入载波）；
    None=topology 不可读或频带为空（无法判断）。
    依据：SpotUpward.cpp:192-197 / BlockDvbTal.cpp:950-981（无载波时参数不被读取）。"""
    p = os.path.join(ET2, confdir, "topology_updated.xml")
    try:
        t = ET.parse(p)
    except (OSError, ET.ParseError):
        return None
    types = [ (c.text or "").strip().lower()
              for item in t.getroot().iter("return_band")
              for it in item.findall("item")
              for c in [it.find("type")] ]
    if not types:
        return None
    return any(x in ("saloha", "aloha") for x in types)

def _ra_carrier_warn():
    """随机接入载波预置性警告（写入时用）：无随机接入载波时如实告知写入为预置、不阻止写入。"""
    if _ra_carriers_present() is False:
        return [], [f"当前 topology 返向频带载波均为 DAMA、无随机接入载波：本次随机接入参数写入后为预置值，"
                    f"实体重启也不会被实际读取；需在 topology 返向频带增加 Slotted Aloha 载波（由 Makefile 重新生成）后方可生效"]
    return [], []

def _serialize(tree):
    ET.indent(tree, space="  ")
    return ET.tostring(tree.getroot(), encoding="unicode", xml_declaration=False)

def _build_new_text(confdir, changes):
    """读当前 profile → 应用变更 → 接入模式与队列类型联动 → 返回 (原文本, 新文本, defs, fifo_link)。"""
    path = _conf_dirs()[confdir]
    with open(path, encoding="utf-8") as f:
        orig = f.read()
    tree = ET.parse(path)  # type: ET.ElementTree
    defs = {d["key"]: d for d in _defs_for(kind_of(confdir))}
    for key in changes:
        if key not in defs:
            raise ValueError(f"未知或不可编辑参数: {key}（实体 {confdir}）")
        d = defs[key]
        cur = _get_text(tree, _path_for(d, key))
        if d["ptype"] == "bool":
            raw = "true" if str(changes[key]).strip().lower() in ("true", "1", "yes") else "false"
        else:
            raw = str(changes[key]).strip()
        _apply(tree, _path_for(d, key), raw)
    # 接入模式 ↔ 队列类型联动（仅 ST）：写入后按最终模式同步 st_fifos 全部队列，
    # 防开关与队列不一致（实测：dama_enabled=true 残留 SALOHA 队列 → 登录后 SIGSEGV）
    fifo_link = _fifo_link(tree) if kind_of(confdir) == "st" else []
    # 新文本带 XML 声明
    body = _serialize(tree)
    new_text = '<?xml version="1.0" encoding="UTF-8"?>\n' + body + "\n"
    return orig, new_text, defs, fifo_link

def validate_changes(confdir, changes):
    """校验变更并生成预览（不写盘）。返回 {ok, errors, warnings, diff, applied}。
    applied: key → {old, new}"""
    if confdir not in _conf_dirs():
        return {"ok": False, "errors": [f"实体不存在或无 profile.xml: {confdir}"], "warnings": [], "diff": "", "applied": {}}
    try:
        orig, new_text, defs, fifo_link = _build_new_text(confdir, changes)
    except (ValueError, ET.ParseError, OSError) as e:
        return {"ok": False, "errors": [str(e)], "warnings": [], "diff": "", "applied": {}}
    # 回读状态（clear_sky 用新值参与 C/N 语义警告）
    t2 = ET.ElementTree(ET.fromstring(new_text))
    state = {}
    for d in defs.values():
        if d["key"].endswith(".clear_sky"):
            v = _get_text(t2, _path_for(d, d["key"]))
            if v is not None:
                try:
                    state[("clear_sky", d["key"].split(".")[0])] = float(v)
                except ValueError:
                    pass
    errs, warns = [], []
    applied = {}
    same = 0
    for key, val in changes.items():
        d = defs[key]
        s = "true" if (d["ptype"] == "bool" and str(val).strip().lower() in ("true", "1", "yes")) else str(val).strip()
        old = _get_text(t2, _path_for(d, key))  # t2 已应用
        pre = _current_value(confdir, key)
        applied[key] = {"old": pre, "new": old}
        if pre == old:
            same += 1
            continue
        if d["type_dep"]:
            # 类型依赖参数：确认当前类型
            tp = _get_text(t2, _path_for(d, d["key"].split(".")[0] + ".attenuation_type"))
            if tp != d["type_dep"]:
                warns.append(f"{d['label']} 仅在 attenuation_type={d['type_dep']} 时生效（当前类型 {tp}），写入仅作预置")
        e, w = _validate_value(d, old, state)
        errs += e
        warns += w
    if same == len(changes):
        warns.append("所有参数值与当前文件一致（无实际变更）")
    # 接入模式 ↔ 队列类型联动结果入账（applied/diff 均体现；防“只改开关漏改队列”导致的启动崩溃）
    if fifo_link:
        for c in fifo_link:
            applied[f"fifo.{c['name']}.access_type"] = {"old": c["old"], "new": c["new"]}
        mode_cn = {"DAMA_RBDC": "DAMA", "SALOHA": "随机接入"}.get(fifo_link[0]["new"], fifo_link[0]["new"])
        warns.append(f"接入模式与队列类型已联动：{len(fifo_link)} 个业务队列（{','.join(c['name'] for c in fifo_link)}）"
                     f"access_type 同步改写为 {fifo_link[0]['new']}（{mode_cn}模式要求全部队列走该接入；"
                     f"开关与队列不一致的配置实测会导致 ST 登录后崩溃，见 BlockDvbTal.cpp initDama/initSlottedAloha）")
    # 模型完整性： attenuation_type 选定后，其必需子参数必须存在且非空（防实体启动失败）
    for link in ("uplink", "downlink"):
        tkey = f"{link}.attenuation_type"
        if tkey not in defs:
            continue
        tp = _get_text(t2, _path_for(defs[tkey], tkey))
        for sub, sub_label in REQUIRED_SUBPARAMS.get(tp or "", []):
            k = f"{link}.{sub}"
            if k not in defs:
                continue
            v = _get_text(t2, _path_for(defs[k], k))
            if v is None or v.strip() == "":
                errs.append(f"衰减模型 {tp} 需要 {link} 链路参数 {sub}（{sub_label}）——当前未配置，实体将无法启动；请在本链路编辑器中一并填写")
    # 接入模式互斥：三种模式开关最多一个为 true（切换语义；同时开启会造成接入策略歧义）
    if kind_of(confdir) == "st":
        sw = {}
        for k, tag in (("dama_enabled", "dama_enabled"), ("ra_enabled", "ra_enabled"), ("scpc_enabled", "scpc_enabled")):
            v = _get_text(t2, f"access/settings/{tag}")
            sw[k] = (v or "").strip().lower() == "true"
        on = [k for k, v in sw.items() if v]
        if len(on) > 1:
            errs.append(f"接入模式互斥：当前写入后 dama_enabled/ra_enabled/scpc_enabled 同时启用 {on}——请切换为单一模式（每次仅一种接入方式生效）")
        # SCPC 完整性：scpc_enabled=true 时 carrier_duration 必填（BlockDvbTal.cpp:1033-1041 读取失败会报错）
        if sw["scpc_enabled"]:
            cd = _get_text(t2, "access/scpc/carrier_duration")
            if cd is None or not cd.strip():
                errs.append("SCPC 已启用（scpc_enabled=true）但缺少必填参数 carrier_duration——ST 将无法启动；请填写 SCPC 载波时长")
        # 无载波切换拦截：拓扑无该模式载波时关闭 DAMA 会导致终端无任何可用接入通道
        types = _topo_return_types() or []
        if sw["ra_enabled"] and "ALOHA" not in types:
            errs.append("切换随机接入被拦截：当前 topology 返向频带无 type=ALOHA 载波（仅有 " + (",".join(types) if types else "未知") +
                        "）——关闭 DAMA 后终端将无可用接入通道；需先在 Makefile 生成含随机接入载波的拓扑，重新生成+重启实体后再切换")
        if sw["scpc_enabled"] and "SCPC" not in types:
            errs.append("切换 SCPC 被拦截：当前 topology 返向频带无 type=SCPC 载波（仅有 " + (",".join(types) if types else "未知") +
                        "）——关闭 DAMA 后终端将无可用接入通道；需先在 Makefile 生成含 SCPC 载波的拓扑，重新生成+重启实体后再切换")
    # 随机接入完整性：写入后 ra_enabled=true 时，SlottedAlohaTal.cpp 逐一读取的全部子参数必填
    if "ra.enabled" in defs:
        ra_on = (_get_text(t2, "access/settings/ra_enabled") or "false").strip().lower()
        if ra_on == "true":
            for sub in RA_REQUIRED_IF_ENABLED:
                v = _get_text(t2, f"access/random_access/{sub}")
                if v is None or v.strip() == "":
                    errs.append(f"随机接入已开启（ra_enabled=true）但缺少必填参数 {sub}——ST 将无法启动；请填写全部随机接入参数")
            # 接入超时运行时下限（SlottedAlohaTal.cpp:149-173 的启动硬校验，按当前链路参数动态计算）
            tv = _get_text(t2, "access/random_access/timeout")
            if tv is not None and tv.strip():
                try:
                    tvf = float(tv)
                    floor, why = _ra_timeout_floor("gw")
                    if floor is not None and tvf < floor:
                        errs.append(f"接入超时 timeout={tvf} 过小：{why} → 当前链路下需 ≥ {floor}")
                except ValueError:
                    pass
        # 生效条件软警告（topology 返向载波类型审计；不阻止写入，逐实体如实呈现）
        errs_tp, warns_tp = _ra_carrier_warn()
        warns += warns_tp
    # ---- fix 2026-11-08 LoadAwareCarrier：联合感知生效条件预检（仅警告不阻止——
    # 引擎侧有更强硬校验门 V1-V6（DamaCtrlRcs2::ensureJointMapping），失败自动
    # 回退 Legacy 且 joint_mode_status 探针可观测；此处预检为写入时提前告知）----
    if kind_of(confdir) == "gw":
        eff_strategy = (_get_text(t2, "network/carrier_selection_strategy") or "legacy_modcod").strip()
        if eff_strategy == "joint_link_load":
            mc = (_topo_val(confdir, "advanced_settings/return_multicarrier_mode") or "").strip().lower()
            dcs = (_topo_val(confdir, "advanced_settings/dynamic_carrier_selection") or "").strip().lower()
            bind = (_topo_val(confdir, "advanced_settings/static_carrier_binding") or "").strip()
            if mc != "true":
                warns.append("联合感知预检：topology return_multicarrier_mode ≠ true——引擎启动校验 V1 将拒绝"
                             "（joint_mode_status=2 非多载波会话），运行回退 Legacy；需生成多载波拓扑后方可启用")
            if mc == "true" and dcs != "true":
                warns.append("联合感知预检：topology dynamic_carrier_selection ≠ true——引擎将拒绝"
                             "（joint_mode_status=6，组切换无物理执行、均衡无物理意义），运行回退 Legacy")
            if bind:
                warns.append(f"联合感知预检：topology 显式配置 static_carrier_binding={bind!r}——引擎将拒绝"
                             "（joint_mode_status=5 与静态绑定语义冲突），运行回退 Legacy；需联合均衡请移除绑定表或保持 legacy_modcod")
            if (_get_text(t2, "network/load_confirm_sf") or "38").strip() == "0":
                warns.append("联合感知预检：load_confirm_sf=0 将关闭第二级负载迁移（仅保留第一级 fmt 上调）——"
                             "合法配置；如需负载均衡请置 >0")
            warns.append("联合感知为引擎调度层策略：配置写入后需安装 LoadAwareCarrier 引擎并重启 GW 才生效"
                         "（探针 carrier_selection.strategy / joint_mode_status 出现即生效）；当前网管不自动安装/重启")
    # 新文本必须仍是 well-formed XML
    try:
        ET.fromstring(new_text)
    except ET.ParseError as e:
        errs.append(f"生成的 XML 不合法: {e}")
    diff = "\n".join(difflib.unified_diff(
        orig.splitlines(), new_text.splitlines(),
        fromfile=f"{confdir}/profile.xml (当前)", tofile=f"{confdir}/profile.xml (写入后)", lineterm=""))
    return {"ok": not errs, "errors": errs, "warnings": warns, "diff": diff, "applied": applied}

def write_changes(confdir, changes):
    """自动备份 → 校验 → 原子写入 → 回读验证。绝不重启实体。"""
    vr = validate_changes(confdir, changes)
    if not vr["ok"]:
        return {"ok": False, "step": "validate", "errors": vr["errors"], "warnings": vr["warnings"]}
    # 有无实际变更（含模式↔队列联动项）
    changed = {k: v for k, v in vr["applied"].items() if v["old"] != v["new"]}
    if not changed:
        return {"ok": True, "committed": False, "step": "nochange",
                "warnings": vr["warnings"], "applied": vr["applied"]}
    path = _conf_dirs()[confdir]
    backup = backup_profile(confdir, reason="write: " + ",".join(changed.keys()))
    with open(path, encoding="utf-8") as f:
        orig = f.read()
    # 基于备份校验时的文本再次构建（防校验与写入间文件被改）
    _, new_text, _, _ = _build_new_text(confdir, changes)
    tmp = path + ".tmp-params"
    mode = os.stat(path).st_mode & 0o777
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(new_text)
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    # 回读验证
    t = ET.parse(path)
    for k in changes:
        d = next(x for x in _defs_for(kind_of(confdir)) if x["key"] == k)
        v = _get_text(t, _path_for(d, k))
        want = ("true" if str(changes[k]).strip().lower() in ("true", "1", "yes") else "false") if d["ptype"] == "bool" else str(changes[k]).strip()
        if v != want:
            return {"ok": False, "step": "verify", "errors": [f"回读不一致: {k} 期望 {want!r} 实际 {v!r}"],
                    "backup": backup["file"], "note": "原文件已备份，可使用恢复回滚"}
    # 队列类型联动项回读验证（dama/aloha 模式下全部队列应为目标类型；scpc/none 跳过）
    if kind_of(confdir) == "st":
        t2 = ET.parse(path)
        want = FIFO_ACCESS_BY_MODE.get(_mode_of_tree(t2))
        if want is not None:
            bad = {n: a for n, a in _fifo_read(t2).items() if a != want}
            if bad:
                return {"ok": False, "step": "verify", "errors": [f"队列类型回读不一致: {bad}，期望全部 {want}"],
                        "backup": backup["file"], "note": "原文件已备份，可使用恢复回滚"}
    return {"ok": True, "committed": True, "backup": backup["file"], "diff": vr["diff"],
            "applied": vr["applied"], "restart_required": True, "committed_changes": changed,
            "warnings": vr["warnings"],
            "note": "已写入并回读验证。参数在实体重启后生效；本平台不会自动重启运行中的实体，请经控制台按依赖顺序操作"}

def _current_value(confdir, key):
    d = next(x for x in _defs_for(kind_of(confdir)) if x["key"] == key)
    try:
        t = ET.parse(_conf_dirs()[confdir])
        return _get_text(t, _path_for(d, key))
    except (OSError, ET.ParseError):
        return None

def backup_profile(confdir, reason="manual"):
    path = _conf_dirs()[confdir]
    # 毫秒级命名：同一秒内多次备份（写入→立即恢复）不会互相覆盖
    ts = datetime.now().strftime("%Y%m%d-%H%M%S-") + f"{datetime.now().microsecond // 1000:03d}"
    d = os.path.join(BACKUP_DIR, confdir)
    os.makedirs(d, exist_ok=True)
    fn = f"profile.{ts}.xml"
    dst = os.path.join(d, fn)
    with open(path, encoding="utf-8") as f, open(dst, "w", encoding="utf-8") as g:
        g.write(f.read())
    meta = {"entity": confdir, "time": datetime.now().isoformat(timespec="seconds"),
            "reason": reason, "bytes": os.path.getsize(dst)}
    with open(dst.replace(".xml", ".meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    return {"file": dst, "meta": meta}

def list_backups(confdir):
    d = os.path.join(BACKUP_DIR, confdir)
    out = []
    for fn in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if re.fullmatch(r"profile\.\d{8}-\d{6}-\d{3}\.xml", fn):
            meta = {}
            mp = os.path.join(d, fn.replace(".xml", ".meta.json"))
            if os.path.isfile(mp):
                try:
                    meta = json.load(open(mp, encoding="utf-8"))
                except (OSError, ValueError):
                    pass
            out.append({"file": fn, "bytes": os.path.getsize(os.path.join(d, fn)), **meta})
    return out[::-1]  # 新→旧

def restore_backup(confdir, filename):
    """恢复指定备份（恢复前先把当前文件再备份一份）。filename 仅允许 basename 白名单格式。"""
    if confdir not in _conf_dirs():
        return {"ok": False, "errors": [f"实体不存在: {confdir}"]}
    if not re.fullmatch(r"profile\.\d{8}-\d{6}-\d{3}\.xml", filename or ""):
        return {"ok": False, "errors": ["备份文件名不合法"]}
    src = os.path.join(BACKUP_DIR, confdir, filename)
    if not os.path.isfile(src):
        return {"ok": False, "errors": [f"备份不存在: {filename}"]}
    try:
        ET.parse(src)  # 备份必须是合法 XML
    except ET.ParseError as e:
        return {"ok": False, "errors": [f"备份文件不是合法 XML: {e}"]}
    backup_profile(confdir, reason=f"pre-restore: {filename}")
    path = _conf_dirs()[confdir]
    mode = os.stat(path).st_mode & 0o777
    tmp = path + ".tmp-restore"
    with open(src, encoding="utf-8") as f, open(tmp, "w", encoding="utf-8") as g:
        g.write(f.read())
    os.chmod(tmp, mode)
    os.replace(tmp, path)
    ET.parse(path)  # 回读校验
    return {"ok": True, "restored": filename, "restart_required": True,
            "note": "已恢复；运行中实体不受影响，重启后按恢复后的参数生效"}

def diff_backup(confdir, filename):
    """当前文件与指定备份的差异。filename 仅允许 basename 白名单格式。"""
    if confdir not in _conf_dirs() or not re.fullmatch(r"profile\.\d{8}-\d{6}-\d{3}\.xml", filename or ""):
        return {"ok": False, "errors": ["参数不合法"]}
    src = os.path.join(BACKUP_DIR, confdir, filename)
    path = _conf_dirs()[confdir]
    if not os.path.isfile(src) or not os.path.isfile(path):
        return {"ok": False, "errors": ["文件不存在"]}
    a = open(src, encoding="utf-8").read().splitlines()
    b = open(path, encoding="utf-8").read().splitlines()
    return {"ok": True, "diff": "\n".join(difflib.unified_diff(
        a, b, fromfile=f"{confdir}/{filename}", tofile=f"{confdir}/profile.xml (当前)", lineterm=""))}

def _topo_return_types():
    """当前返向频带载波类型集合（DAMA/ALOHA/SCPC，以 gw topology_updated.xml 为准）。
    文件缺失/解析失败返回 None（前端按「未知」呈现，不伪造）。"""
    p = os.path.join(ET2, "gw", "topology_updated.xml")
    try:
        t = ET.parse(p)
    except (OSError, ET.ParseError):
        return None
    types = set()
    for it in t.find("root/frequency_plan/spots/item/return_band") or []:
        ty = it.findtext("type")
        if ty:
            types.add(ty.strip())
    return sorted(types) if types else None


def _st_tal_id(confdir):
    """confdir(st1/st2) → 终端 tal_id（读 infrastructure_updated.xml 的 entity_st/entity_id，实测非猜测）。"""
    for fn in ("infrastructure_updated.xml", "infrastructure.xml"):
        p = os.path.join(ET2, confdir, fn)
        if not os.path.isfile(p):
            continue
        try:
            t = ET.parse(p)
        except (OSError, ET.ParseError):
            continue
        v = (t.getroot().findtext("root/entity/entity_st/entity_id") or "").strip()
        if v.isdigit():
            return int(v)
    return None


def _st_assignments_read(root):
    """读 st_assignment：显式归属条目列表 + 默认分组。返回 (items, default_group, default_gateway)。"""
    items = []
    assigns_node = root.find("st_assignment/assignments")
    if assigns_node is not None:
        for it in assigns_node.findall("item"):
            items.append({"terminal_id": (it.findtext("terminal_id") or "").strip(),
                          "gateway_id": (it.findtext("gateway_id") or "").strip(),
                          "group": (it.findtext("group") or "").strip()})
    dg = (root.findtext("st_assignment/defaults/default_group") or "").strip()
    dgate = (root.findtext("st_assignment/defaults/default_gateway") or "").strip()
    return items, dg, dgate


def _st_effective_group(root, tal):
    """终端 tal 的实际分组：显式 st_assignment 条目优先，回落 default_group。"""
    items, dg, _ = _st_assignments_read(root)
    for it in items:
        if it["terminal_id"] == str(tal):
            return it["group"]
    return dg


def _access_modes(confdir):
    """接入模式实测状态：profile 开关 × 本终端分组内返向载波类型（不凭参数名推断）。
    enabled=profile 中开关是否为 true；carrier=本终端实际分组（st_assignment 显式条目优先，
    回落 default_group）的返向频带是否存在该类型载波——分组内无对应类型时如实显示缺少载波，
    不把其他分组的载波算进来（GW 服务本 spot 全部返向载波，按全类型判断）；
    effective=两者同时成立（实体启动后该接入方式才真正参与运行）。
    注：仅 ST profile 有 access/settings 开关；GW 无该开关 → enabled 均为 false，
    GW 侧接入能力由载波类型 + saloha_algo 决定，前端按 kind 分开展示。"""
    tree = ET.parse(_conf_dirs()[confdir])
    def sw(key):
        v = _get_text(tree, key)
        return (v or "").strip().lower() == "true"
    fifo_types = _fifo_read(tree)
    spot_types = _topo_return_types()
    types = spot_types
    st_group = None
    tal_id = None
    if confdir.startswith("st") and "gw" in _conf_dirs():
        topo_root, terr = _carrier_root("gw")
        if topo_root is not None:
            tal = _st_tal_id(confdir)
            if tal is not None:
                tal_id = tal
                st_group = _st_effective_group(topo_root, tal) or None
                if st_group:
                    cars, cerr = _carriers_read(topo_root)
                    if not cerr and cars:
                        # 按终端实际分组过滤返向载波类型（返回 [] 表示该分组无返向载波）
                        types = sorted({c["type"] for c in cars["return"] if c["group"] == st_group})
    def has(t):
        return bool(types) and t in types
    modes = {
        "dama":  {"label": "DAMA",  "enabled": sw("access/settings/dama_enabled"), "carrier": has("DAMA"),  "effective": sw("access/settings/dama_enabled") and has("DAMA")},
        "aloha": {"label": "随机接入", "enabled": sw("access/settings/ra_enabled"),   "carrier": has("ALOHA"), "effective": sw("access/settings/ra_enabled") and has("ALOHA")},
        "scpc":  {"label": "SCPC",  "enabled": sw("access/settings/scpc_enabled"), "carrier": has("SCPC"),  "effective": sw("access/settings/scpc_enabled") and has("SCPC")},
    }
    current = next((k for k in ("dama", "aloha", "scpc") if modes[k]["effective"]), "none")
    # 队列类型与模式一致性实测（供前端如实呈现；不一致为历史手工配置残留，写入接口会自动联动修正）
    fifo_mismatch = None
    if fifo_types:
        mode = next((k for k in ("dama", "aloha", "scpc") if modes[k]["enabled"]), None)
        want = FIFO_ACCESS_BY_MODE.get(mode)
        if want is not None:
            bad = sorted(n for n, a in fifo_types.items() if a != want)
            if bad:
                fifo_mismatch = {"want": want, "bad": bad}
    return {"modes": modes, "current": current, "carrier_types": types,
            "spot_carrier_types": spot_types, "st_group": st_group, "tal_id": tal_id,
            "fifo_types": fifo_types, "fifo_mismatch": fifo_mismatch}

def inventory():
    """全量参数清单: 每实体当前文件值 + 若干只读参考。"""
    ents = {}
    for confdir, path in _conf_dirs().items():
        kind = kind_of(confdir)
        try:
            tree = ET.parse(path)
        except (OSError, ET.ParseError) as e:
            ents[confdir] = {"error": f"profile 解析失败: {e}"}
            continue
        params = []
        for d in _defs_for(kind):
            val = _get_text(tree, _path_for(d, d["key"]))
            row = dict(d)
            row["value"] = val
            row["xml_path"] = "profile.xml:" + _path_for(d, d["key"])
            row["active"] = bool(d["type_dep"] is None or
                                 val is None or
                                 _get_text(tree, _path_for(d, d["key"].split(".")[0] + ".attenuation_type")) == d["type_dep"])
            params.append(row)
        # 只读参考值
        ro = {}
        for label, getter in {
            "minimal_condition": lambda: _get_text(tree, "physical_layer/minimal_condition/minimal_condition_type"),
            "error_insertion": lambda: _get_text(tree, "physical_layer/error_insertion/error_insertion_type"),
            "delay_type": lambda: _get_text(tree, "physical_layer/delay/delay_type"),
            "dama_algorithm": lambda: _get_text(tree, "network/dama_algorithm"),
            "dama_algorithm_st": lambda: _get_text(tree, "access/dama/algorithm"),
            "dama_duration": lambda: _get_text(tree, "access/dama/duration"),
            "dama_category": lambda: _get_text(tree, "access/settings/category"),
            "gw_fifo_be_cap": lambda: _get_text(tree, "network/gw_fifos") and
                next((e.findtext("capacity") for e in tree.getroot().iter("item") if e.findtext("name") == "BE"), None),
        }.items():
            try:
                ro[label] = getter()
            except Exception:
                ro[label] = None
        ents[confdir] = {
            "kind": kind, "file": path, "mtime": datetime.fromtimestamp(os.path.getmtime(path)).strftime("%F %T"),
            "params": params, "readonly": ro,
            "access_mode": _access_modes(confdir),
        }
    return {"entities": ents, "notes": {
        "no_profile": "SAT-0 为透明转发实体，无 profile.xml（扫描自动排除），参数不可配置",
        "topology_readonly": "topology/infrastructure 由 Makefile generate-xml 自模板生成，改动需重生成+重启（必要时重建网络），本页只读展示",
    }}

def topology_readonly():
    """只读扫描 topology_updated.xml（取 gw 与一个 ST 对比）。展示 MODCOD 表/频带/计时器。"""
    def load(confdir):
        p = os.path.join(ET2, confdir, "topology_updated.xml")
        if not os.path.isfile(p):
            return None
        t = ET.parse(p).getroot()
        return t

    def bands(t):
        out = []
        for band in ("forward_band", "return_band"):
            for it in t.find("root/frequency_plan/spots/item/" + band) or []:
                out.append({"band": "前向" if band.startswith("forward") else "返向",
                            "bandwidth_kbps": it.findtext("bandwidth"),
                            "type": it.findtext("type"),
                            "wave_form": it.findtext("wave_form"),
                            "group": it.findtext("group")})
        return out

    def waveforms(t):
        out = []
        for wf in ("dvb_s2", "dvb_rcs2"):
            for it in t.find("root/wave_forms/" + wf) or []:
                out.append({"family": wf, "id": it.findtext("id"), "modulation": it.findtext("modulation"),
                            "coding": it.findtext("coding"), "efficiency": it.findtext("efficiency"),
                            "threshold_db": it.findtext("threshold")})
        return out

    gwt, stt = load("gw"), load("st1")
    result = {"bands": {}, "waveforms_dvb_s2": [], "timers": {}, "advanced": {}}
    # 随机接入动态标志（供前端区分「已保存」与「参与运行」；依据 docs/random-access-audit.md）
    result["ra_carriers"] = _ra_carriers_present()
    result["ra_timeout_floor"] = _ra_timeout_floor("gw")[0]
    if gwt is not None:
        result["bands"]["gw"] = bands(gwt)
        result["waveforms_dvb_s2"] = [x for x in waveforms(gwt) if x["family"] == "dvb_s2"]
        result["timers"] = {k: gwt.findtext(f"root/advanced_settings/timers/{k}") for k in ("statistics", "synchro", "acm_refresh")}
        result["advanced"]["links"] = {k: gwt.findtext(f"root/advanced_settings/links/{k}")
                                       for k in ("forward_duration", "forward_margin", "return_duration", "return_margin")}
        # 随机接入只读参考（审计 docs/random-access-audit.md §2；topology 由 Makefile 生成，仅只读展示）
        result["advanced"]["schedulers"] = {k: gwt.findtext(f"root/advanced_settings/schedulers/{k}")
                                            for k in ("crdsa_frame", "crdsa_delay", "pep_allocation")}
        result["roll_off"] = {"forward": gwt.findtext("root/frequency_plan/spots/item/roll_off/forward"),
                              "return": gwt.findtext("root/frequency_plan/spots/item/roll_off/return")}
    if stt is not None:
        result["bands"]["st"] = bands(stt)
    # GW 与 ST 返向波形范围一致性核对（真实差异如实展示）
    if gwt is not None and stt is not None:
        gwr = [b["wave_form"] for b in result["bands"]["gw"] if b["band"] == "返向"]
        str_ = [b["wave_form"] for b in result["bands"]["st"] if b["band"] == "返向"]
        result["return_waveform_consistent"] = (gwr == str_)
        if gwr != str_:
            result["return_waveform_note"] = (f"实测发现存量差异（非本页产生，仅如实呈现）: GW 返向频带波形 {gwr}，"
                                              f"SAT/ST 返向频带波形 {str_}。属既有配置状态，如需统一请评估后另行处理")
    return result


# ==================== 前向与返向载波（topology_updated.xml；完整审计 docs/carrier-audit.md） ====================
# 设计依据（源码证据见 docs/carrier-audit.md §3-§6）:
#   - 每个实体加载自己目录的 topology_updated.xml（4 份文件为真相源）→ 写入同步 4 updated + 4 模板共 8 文件
#   - getSpotCarriers (OpenSandModelConf.cpp:1819-1925): bandwidth/group/type/wave_form 全部必需，缺失即实体初始化失败
#   - FmtGroup::parse (FmtGroup.cpp:84-169): ';'分段 '-'范围展开；id 不在波形表内被静默丢弃（仅 ERROR 日志）
#   - getRcs2WaveFormsDefinition (OpenSandModelConf.cpp:1177-1201): 返向波形按 schedulers/burst_length 过滤（当前 536 sym → id 3-12）
#   - initBand (DvbChannel.cpp:420-598): group=终端类别标签；类别按比例从总带宽分配载波数（computeBandplan :652-654）
#   - getTerminalAffectation (OpenSandModelConf.cpp:1998-2039): ST 经 st_assignment/default_group 归类，失配→ST 无可用载波（静默）
#   - type 前向 ACM/VCM、返向 DAMA/ALOHA/SCPC 切换涉及 profile FIFO 跨文件联动 → 本页只读展示（carrier-audit §5.2）
#   - wave_forms 组件 MetaModel setReadOnly(true) (OpenSandModelConf.cpp:397) → 仅作选择器数据源与只读参考

CARRIER_GROUPS_ENUM = ["Standard", "Premium", "Professional", "SVNO1", "SVNO2", "SVNO3", "SNO"]


def _topo_files(confdir):
    """实体的 topology 运行文件 + 模板。Makefile generate-xml 为 cp 模板→updated（sed 仅替换 GW_ID/SAT_ID），
    只写 updated 会在重新生成时被模板覆盖回滚，故载波写入两者同步（carrier-audit §6.2）。"""
    return [os.path.join(ET2, confdir, "topology_updated.xml"),
            os.path.join(ET2, confdir, "topology.xml")]


def _carrier_entities():
    """含 topology_updated.xml 的实体目录（载波维度包含 sat；区别于 profile 的 _conf_dirs）。"""
    out = []
    try:
        for d in sorted(os.listdir(ET2)):
            if os.path.isfile(os.path.join(ET2, d, "topology_updated.xml")):
                out.append(d)
    except OSError:
        pass
    return out


def _carrier_root(confdir, updated=True):
    """解析实体 topology 文件。返回 (root, None) 或 (None, 错误)。"""
    p = os.path.join(ET2, confdir, "topology_updated.xml" if updated else "topology.xml")
    try:
        t = ET.parse(p)
    except (OSError, ET.ParseError) as e:
        return None, f"解析失败: {e}"
    root = t.getroot().find("root")
    if root is None:
        return None, "缺少 root 节点"
    return root, None


def _spot_item(root):
    """单 spot 拓扑（当前实测 1 spot；数量非 1 时本页显式拒绝编辑，不猜测）。"""
    spots = root.find("frequency_plan/spots")
    items = spots.findall("item") if spots is not None else []
    return items[0] if len(items) == 1 else None


def _wf_items(root, family):
    out = []
    for it in root.find(f"wave_forms/{family}") or []:
        out.append({"id": (it.findtext("id") or "").strip(),
                    "modulation": (it.findtext("modulation") or "").strip(),
                    "coding": (it.findtext("coding") or "").strip(),
                    "efficiency": (it.findtext("efficiency") or "").strip(),
                    "threshold": (it.findtext("threshold") or "").strip(),
                    "burst_length": (it.findtext("burst_length") or "").strip() or None})
    return out


def _rcs_burst_wanted(root):
    v = root.findtext("advanced_settings/schedulers/burst_length") or ""
    m = re.match(r"\s*(\d+)", v)
    return int(m.group(1)) if m else None


def _carrier_valid_ids(root):
    """前向/返向可引用的波形 id 域。
    前向: wave_forms/dvb_s2 全部 id；返向: dvb_rcs2 中 burst_length 与 schedulers/burst_length
    匹配的 id（getRcs2WaveFormsDefinition 过滤逻辑；carrier-audit §2.3）。"""
    fwd, ret = [], []
    want = _rcs_burst_wanted(root)
    for w in _wf_items(root, "dvb_s2"):
        if w["id"].isdigit():
            fwd.append(int(w["id"]))
    for w in _wf_items(root, "dvb_rcs2"):
        if not w["id"].isdigit():
            continue
        m = re.match(r"\s*(\d+)", w["burst_length"] or "")
        if want is None or m is None or int(m.group(1)) == want:
            ret.append(int(w["id"]))
    return sorted(fwd), sorted(ret)


def _wave_expr_to_ids(expr):
    """波形表达式 → id 列表（与 FmtGroup::parse 同口径：';'分段、'-'范围；','为 VCM 专用，此处仅解析展示）。"""
    ids = set()
    for seg in re.split(r"[;,]", (expr or "")):
        seg = seg.strip()
        if not seg:
            continue
        m = re.fullmatch(r"(\d+)\s*-\s*(\d+)", seg)
        if m:
            a, b = int(m.group(1)), int(m.group(2))
            ids.update(range(min(a, b), max(a, b) + 1))
        elif seg.isdigit():
            ids.add(int(seg))
    return sorted(ids)


def _wave_ids_to_expr(ids):
    """id 列表 → 规范表达式：连续段 'a-b'、孤立值 'a'、段间 ';'。
    非 VCM 载波必须单 token（无逗号，getSpotCarriers:1886-1894 逗号数须与 ratio 一致）。"""
    s = sorted(set(int(i) for i in ids))
    if not s:
        return ""
    out, i = [], 0
    while i < len(s):
        j = i
        while j + 1 < len(s) and s[j + 1] == s[j] + 1:
            j += 1
        out.append(str(s[i]) if i == j else f"{s[i]}-{s[j]}")
        i = j + 1
    return ";".join(out)


def _carriers_read(root):
    """读取 spot 级 roll_off 与前向/返向载波列表（真实结构动态生成，不预设数量/ID）。"""
    spot = _spot_item(root)
    if spot is None:
        return None, "当前拓扑 spots 数量不为 1，本页不支持多 spot 编辑"
    out = {"forward": [], "return": [], "roll_off": {}}
    for band, key in (("forward_band", "forward"), ("return_band", "return")):
        for it in spot.find(band) or []:
            wf = (it.findtext("wave_form") or "").strip()
            out[key].append({"bandwidth": (it.findtext("bandwidth") or "").strip(),
                             "type": (it.findtext("type") or "").strip(),
                             "wave_form": wf,
                             "wave_ids": _wave_expr_to_ids(wf),
                             "group": (it.findtext("group") or "").strip()})
    out["roll_off"] = {"forward": (spot.findtext("roll_off/forward") or "").strip(),
                       "return": (spot.findtext("roll_off/return") or "").strip()}
    return out, None


def carrier_inventory():
    """03 前向与返向载波：动态载波清单 + 波形表 + 一致性状态（全部实测，只读发现）。"""
    ents = _carrier_entities()
    if not ents:
        return {"error": "未发现含 topology_updated.xml 的实体目录"}
    base = "gw" if "gw" in ents else ents[0]
    root, err = _carrier_root(base)
    if err:
        return {"error": f"{base} topology {err}"}
    cars, cerr = _carriers_read(root)
    if cerr:
        return {"error": cerr}
    fwd_ids, ret_ids = _carrier_valid_ids(root)
    dg = (root.findtext("st_assignment/defaults/default_group") or "").strip()
    dgate = (root.findtext("st_assignment/defaults/default_gateway") or "").strip()
    assigns, _, _ = _st_assignments_read(root)
    estate, estate_err = {}, []
    for d in ents:
        r2, e2 = _carrier_root(d)
        if e2:
            estate[d] = {"error": e2}
            estate_err.append(f"{d}: {e2}")
            continue
        c2, e3 = _carriers_read(r2)
        if c2 is None:
            estate[d] = {"error": e3}
            estate_err.append(f"{d}: {e3}")
            continue
        estate[d] = {
            "forward": [dict(bandwidth=c["bandwidth"], type=c["type"], wave_form=c["wave_form"], group=c["group"]) for c in c2["forward"]],
            "return": [dict(bandwidth=c["bandwidth"], type=c["type"], wave_form=c["wave_form"], group=c["group"]) for c in c2["return"]],
            "roll_off": c2["roll_off"],
            "default_group": (r2.findtext("st_assignment/defaults/default_group") or "").strip(),
        }
    groups_all = sorted({c["group"] for c in cars["forward"]} | {c["group"] for c in cars["return"]})
    return {
        "entities": ents, "base": base,
        "carriers": cars,
        "forward_valid_ids": fwd_ids,
        "return_valid_ids": ret_ids,
        "return_burst_length": (root.findtext("advanced_settings/schedulers/burst_length") or "").strip(),
        "waveforms": {"dvb_s2": _wf_items(root, "dvb_s2"), "dvb_rcs2": _wf_items(root, "dvb_rcs2")},
        "groups_enum": CARRIER_GROUPS_ENUM,
        "st_default_group": dg,
        "st_default_gateway": dgate,
        "st_assignments": assigns,
        "carrier_groups_present": groups_all,
        "group_default_ok": dg in groups_all,
        "entity_state": estate,
        "entity_state_errors": estate_err,
    }


# ---------- 载波变更解析 / 校验 / 写入 ----------

def _carrier_changes_parse(changes):
    """解析并规范化载波变更。返回 (parsed, errors, warnings)。
    key: fwd.roll_off | ret.roll_off | fwd.N.bandwidth | fwd.N.group | fwd.N.wave_ids
         | ret.N.bandwidth | ret.N.group | ret.N.wave_ids | st.default_group | st.assign.<终端ID>
    wave_ids 值为 id 数组（前端选择器产出，杜绝自由文本）。"""
    errs, warns = [], []
    parsed = {}
    for key, val in (changes or {}).items():
        k = str(key).strip()
        if k in ("fwd.roll_off", "ret.roll_off"):
            try:
                v = float(str(val).strip())
            except (TypeError, ValueError):
                errs.append(f"{k}: 不是合法数值")
                continue
            if not (0.0 < v < 1.0):
                errs.append(f"{k}: roll_off 需在 0~1 之间（前向常用 0.35/0.25/0.2，返向常用 0.2）")
                continue
            if not (0.05 <= v <= 0.5):
                warns.append(f"{k}={v} 超出常规范围 0.05~0.5，请确认链路意图（不阻止写入）")
            parsed[k] = f"{v:.6f}"
        elif re.fullmatch(r"(fwd|ret)\.\d+\.bandwidth", k):
            s = str(val).strip()
            if not re.fullmatch(r"\d+", s):
                errs.append(f"{k}: 带宽需为正整数（单位 kHz），当前输入 {s!r}")
                continue
            v = int(s)
            if v <= 0:
                errs.append(f"{k}: 带宽必须大于 0")
                continue
            if not (100 <= v <= 100000):
                warns.append(f"{k}={v} kHz 超出常规范围 100~100000 kHz（不阻止写入）")
            parsed[k] = s
        elif re.fullmatch(r"(fwd|ret)\.\d+\.group", k) or k == "st.default_group" \
                or re.fullmatch(r"st\.assign\.\d+", k):
            v = str(val).strip()
            if v not in CARRIER_GROUPS_ENUM:
                errs.append(f"{k}: 仅允许 {CARRIER_GROUPS_ENUM}（当前输入: {v!r}）")
                continue
            parsed[k] = v
        elif re.fullmatch(r"(fwd|ret)\.\d+\.wave_ids", k):
            if isinstance(val, str):
                try:
                    val = json.loads(val)
                except ValueError:
                    errs.append(f"{k}: 波形集合格式非法（需 id 数组）")
                    continue
            if not isinstance(val, list) or not val:
                errs.append(f"{k}: 至少选择一个波形（载波无可用 MODCOD 将无法承载流量）")
                continue
            try:
                ids = sorted({int(x) for x in val})
            except (TypeError, ValueError):
                errs.append(f"{k}: 波形 id 需为整数数组")
                continue
            parsed[k] = ids
        else:
            errs.append(f"未知或不可编辑的载波参数: {k}")
    return parsed, errs, warns


def _carrier_apply(root, parsed):
    """把规范化变更应用到 topology root（in-place）。返回错误列表（索引越界等运行时硬约束）。"""
    errs = []
    spot = _spot_item(root)
    if spot is None:
        return ["spots 数量不为 1，无法应用载波变更"]
    bands = {"fwd": spot.find("forward_band"), "ret": spot.find("return_band")}
    for key, val in parsed.items():
        if key == "fwd.roll_off":
            n = spot.find("roll_off/forward")
            if n is not None:
                n.text = val
        elif key == "ret.roll_off":
            n = spot.find("roll_off/return")
            if n is not None:
                n.text = val
        elif key == "st.default_group":
            n = root.find("st_assignment/defaults/default_group")
            if n is not None:
                n.text = val
        else:
            ma = re.fullmatch(r"st\.assign\.(\d+)", key)
            m = re.fullmatch(r"(fwd|ret)\.(\d+)\.(bandwidth|group|wave_ids)", key)
            if ma:
                tal = ma.group(1)
                assigns_node = root.find("st_assignment/assignments")
                if assigns_node is None:
                    errs.append(f"{key}: topology 缺少 st_assignment/assignments 节点")
                    continue
                item = next((it for it in assigns_node.findall("item")
                             if (it.findtext("terminal_id") or "").strip() == tal), None)
                if item is None:
                    # 无显式条目则新建（gateway 取默认网关）
                    gw = (root.findtext("st_assignment/defaults/default_gateway") or "").strip() or "0"
                    item = ET.SubElement(assigns_node, "item")
                    ET.SubElement(item, "terminal_id").text = tal
                    ET.SubElement(item, "gateway_id").text = gw
                    ET.SubElement(item, "group").text = val
                else:
                    gn = item.find("group")
                    if gn is not None:
                        gn.text = val
            elif m:
                band, idx, field = m.group(1), int(m.group(2)), m.group(3)
                items = bands[band].findall("item") if bands[band] is not None else []
                if idx >= len(items):
                    errs.append(f"{key}: 载波索引越界（当前 {'前向' if band == 'fwd' else '返向'}频带共 {len(items)} 个载波）")
                    continue
                if field == "wave_ids":
                    node = items[idx].find("wave_form")
                    if node is not None:
                        node.text = _wave_ids_to_expr(val)
                else:
                    node = items[idx].find(field)
                    if node is not None:
                        node.text = val
            else:
                errs.append(f"未知或不可编辑的载波参数: {key}")
    return errs


def _carrier_verify(root, parsed):
    """写入后回读核对（全部变更逐项比对）。返回错误列表。"""
    errs = []
    spot = _spot_item(root)
    if spot is None:
        return ["spots 数量不为 1"]
    bands = {"fwd": spot.find("forward_band"), "ret": spot.find("return_band")}
    for key, want in parsed.items():
        if key == "fwd.roll_off":
            got = (spot.findtext("roll_off/forward") or "").strip()
        elif key == "ret.roll_off":
            got = (spot.findtext("roll_off/return") or "").strip()
        elif key == "st.default_group":
            got = (root.findtext("st_assignment/defaults/default_group") or "").strip()
        elif re.fullmatch(r"st\.assign\.\d+", key):
            got = _st_effective_group(root, key.split(".")[2])
        else:
            m = re.fullmatch(r"(fwd|ret)\.(\d+)\.(bandwidth|group|wave_ids)", key)
            items = bands[m.group(1)].findall("item") if bands[m.group(1)] is not None else []
            idx = int(m.group(2))
            if idx >= len(items):
                errs.append(f"{key}: 回读时载波不存在")
                continue
            if m.group(3) == "wave_ids":
                want = _wave_ids_to_expr(want)
                got = (items[idx].findtext("wave_form") or "").strip()
            else:
                got = (items[idx].findtext(m.group(3)) or "").strip()
        if got != want:
            errs.append(f"回读不一致: {key} 期望 {want!r} 实际 {got!r}")
    return errs


def _carrier_apply_new_text(confdir, updated, parsed):
    """对单个 topology 文件应用变更并返回 (原文本, 新文本, 应用错误)。"""
    p = os.path.join(ET2, confdir, "topology_updated.xml" if updated else "topology.xml")
    try:
        with open(p, encoding="utf-8") as f:
            orig = f.read()
        t = ET.parse(p)
    except (OSError, ET.ParseError) as e:
        return None, None, [f"{confdir} topology 解析失败: {e}"]
    root = t.getroot().find("root")
    if root is None:
        return None, None, [f"{confdir} topology 缺少 root 节点"]
    errs = _carrier_apply(root, parsed)
    if errs:
        return None, None, errs
    body = _serialize(t)
    # 还原自闭合标签紧凑写法（原文为 <assignments/>，ET 序列化为 <assignments />，避免无关 diff 与误判 changed）
    new_text = ('<?xml version="1.0" encoding="UTF-8"?>\n' + body + "\n").replace(" />", "/>")
    return orig, new_text, []


def _carrier_current(root, key):
    """取某 key 在该 root 的当前文本值（applied old 用）。"""
    spot = _spot_item(root)
    if spot is None:
        return None
    if key == "fwd.roll_off":
        return (spot.findtext("roll_off/forward") or "").strip()
    if key == "ret.roll_off":
        return (spot.findtext("roll_off/return") or "").strip()
    if key == "st.default_group":
        return (root.findtext("st_assignment/defaults/default_group") or "").strip()
    ma = re.fullmatch(r"st\.assign\.(\d+)", key)
    if ma:
        return _st_effective_group(root, ma.group(1)) or None
    M_FULL = re.fullmatch(r"(fwd|ret)\.(\d+)\.(bandwidth|group|wave_ids)", key)
    if not M_FULL:
        return None
    band = spot.find("forward_band" if M_FULL.group(1) == "fwd" else "return_band")
    items = band.findall("item") if band is not None else []
    idx = int(M_FULL.group(2))
    if idx >= len(items):
        return None
    if M_FULL.group(3) == "wave_ids":
        return _wave_ids_to_expr(_wave_expr_to_ids(items[idx].findtext("wave_form") or ""))
    return (items[idx].findtext(M_FULL.group(3)) or "").strip()


def carrier_validate(changes):
    """载波变更校验 + 8 文件完整 diff 预览（不写盘）。
    返回 {ok, errors, warnings, diff, applied, changed, _parsed}。"""
    parsed, errs, warns = _carrier_changes_parse(changes)
    if errs:
        return {"ok": False, "errors": errs, "warnings": warns, "diff": "", "applied": {}, "changed": False}
    ents = _carrier_entities()
    if not ents:
        return {"ok": False, "errors": ["未发现含 topology_updated.xml 的实体目录"], "warnings": warns, "diff": "", "applied": {}, "changed": False}
    base = "gw" if "gw" in ents else ents[0]
    root, err = _carrier_root(base)
    if err:
        return {"ok": False, "errors": [f"{base} topology {err}"], "warnings": warns, "diff": "", "applied": {}, "changed": False}
    fwd_ids, ret_ids = _carrier_valid_ids(root)
    cars, cerr = _carriers_read(root)
    if cerr:
        return {"ok": False, "errors": [cerr], "warnings": warns, "diff": "", "applied": {}, "changed": False}
    # 值域与索引存在性
    for key, val in parsed.items():
        m = re.fullmatch(r"(fwd|ret)\.(\d+)\.wave_ids", key)
        if m:
            lst = cars["forward"] if m.group(1) == "fwd" else cars["return"]
            if int(m.group(2)) >= len(lst):
                errs.append(f"{key}: 载波索引越界（当前共 {len(lst)} 个{'前向' if m.group(1) == 'fwd' else '返向'}载波）")
                continue
            valid = fwd_ids if m.group(1) == "fwd" else ret_ids
            bad = [i for i in val if i not in valid]
            if bad:
                scope = ("前向 dvb_s2 全表" if m.group(1) == "fwd"
                         else f"返向 dvb_rcs2（受 burst_length={_rcs_burst_wanted(root)} sym 过滤，仅 536 sym 系有效）")
                errs.append(f"{key}: 波形 id {bad} 不在有效集合内（{scope} 有效 {valid}）；"
                            f"运行时 FmtGroup 会静默丢弃未定义 id，导致载波 MODCOD 集缩小")
        else:
            m2 = re.fullmatch(r"(fwd|ret)\.(\d+)\.(bandwidth|group)", key)
            if m2:
                lst = cars["forward"] if m2.group(1) == "fwd" else cars["return"]
                if int(m2.group(2)) >= len(lst):
                    errs.append(f"{key}: 载波索引越界（当前共 {len(lst)} 个{'前向' if m2.group(1) == 'fwd' else '返向'}载波）")
    # 联动校验：写入后载波分组集合须包含 default_group（用应用变更后的副本计算）
    if not errs:
        root2, e2 = _carrier_root(base)
        if e2:
            errs.append(e2)
        else:
            aerrs = _carrier_apply(root2, parsed)
            errs += aerrs
            if not errs:
                c2, _ = _carriers_read(root2)
                groups_all = {c["group"] for c in c2["forward"]} | {c["group"] for c in c2["return"]}
                dg = parsed.get("st.default_group",
                                (root2.findtext("st_assignment/defaults/default_group") or "").strip())
                if dg not in groups_all:
                    errs.append(f"终端默认分组 default_group={dg!r} 与写入后载波分组 {sorted(groups_all)} 不匹配："
                                f"终端将无法归入任何类别并静默失去该链路可用载波（BlockDvbTal.cpp:680），"
                                f"请同时修改载波分组或默认分组")
                # 终端归属分组变更：目标分组须存在于写入后载波分组集合
                for key, val in parsed.items():
                    if not re.fullmatch(r"st\.assign\.\d+", key):
                        continue
                    if val not in groups_all:
                        errs.append(f"终端 {key.split('.')[2]} 分组 {val!r} 与写入后载波分组 {sorted(groups_all)} 不匹配："
                                    f"终端将无法归入任何类别并静默失去该链路可用载波，"
                                    f"请同时修改载波分组或终端归属")
                # 终端分组 × 接入开关联动预警（不阻止写入：用户可能计划分两步改组+改开关再重启）
                for key, val in parsed.items():
                    ma = re.fullmatch(r"st\.assign\.(\d+)", key)
                    if ma is None or val in (None, "") or val not in groups_all:
                        continue
                    confdir = f"st{ma.group(1)}"
                    sp = _conf_dirs().get(confdir)
                    if not sp:
                        continue
                    try:
                        pt = ET.parse(sp)
                    except (OSError, ET.ParseError):
                        continue
                    types_in_group = sorted({c["type"] for c in c2["return"] if c["group"] == val})
                    for sw_path, ty, label in (("access/settings/ra_enabled", "ALOHA", "随机接入"),
                                               ("access/settings/dama_enabled", "DAMA", "DAMA"),
                                               ("access/settings/scpc_enabled", "SCPC", "SCPC")):
                        swv = (_get_text(pt, sw_path) or "").strip().lower() == "true"
                        if swv and ty not in types_in_group:
                            warns.append(f"ST-{ma.group(1)} 归属改为 {val} 后：{label}开关仍开启，但该分组返向载波类型为"
                                         f" {types_in_group or '（空）'}、无 {ty} 载波——重启后{label}不会生效"
                                         f"（ST 日志将出现 Remove DAMA/ALOHA FIFOs 类拆除），"
                                         f"请在「02 终端接入策略」同步切换模式开关")
                try:
                    ET.fromstring(ET.tostring(root2))
                except ET.ParseError as e:
                    errs.append(f"应用变更后的 XML 不合法: {e}")
    applied, diff_parts, changed = {}, [], False
    if not errs:
        # applied: key → {old, new}（以 base updated 文件为基准）
        for key, val in parsed.items():
            new = _wave_ids_to_expr(val) if key.endswith(".wave_ids") else val
            applied[key] = {"old": _carrier_current(root, key), "new": new}
        # 8 文件 diff
        for d in ents:
            for updated in (True, False):
                fn = "topology_updated.xml" if updated else "topology.xml"
                orig, new_text, aerrs = _carrier_apply_new_text(d, updated, parsed)
                if aerrs:
                    errs += aerrs
                    continue
                if new_text != orig:
                    changed = True
                    diff_parts.append("\n".join(difflib.unified_diff(
                        orig.splitlines(), new_text.splitlines(),
                        fromfile=f"{d}/{fn} (当前)", tofile=f"{d}/{fn} (写入后)", lineterm="")))
    if not changed and not errs:
        warns.append("所有参数值与当前 4 实体配置一致（无实际变更）")
    return {"ok": not errs, "errors": errs, "warnings": warns,
            "diff": "\n".join(diff_parts), "applied": applied, "changed": changed, "_parsed": parsed}


def carrier_write(changes):
    """载波参数写入：校验 → 逐实体备份(仅运行文件) → 原子写 8 文件 → 回读验证。绝不自动重启实体。"""
    vr = carrier_validate(changes)
    if not vr["ok"]:
        return {"ok": False, "step": "validate", "errors": vr["errors"], "warnings": vr["warnings"]}
    if not vr["changed"]:
        return {"ok": True, "committed": False, "step": "nochange",
                "warnings": vr["warnings"], "applied": vr["applied"]}
    parsed = vr["_parsed"]
    ents = _carrier_entities()
    # 写入前整批备份 8 文件（回滚 = 整批恢复，避免单文件恢复进模板不一致）
    batch = backup_carrier_batch(reason="carrier-write: " + ",".join(sorted(parsed.keys())))
    written = []
    for d in ents:
        for updated in (True, False):
            fn = "topology_updated.xml" if updated else "topology.xml"
            p = os.path.join(ET2, d, fn)
            orig, new_text, aerrs = _carrier_apply_new_text(d, updated, parsed)
            if aerrs:
                return {"ok": False, "step": "build", "errors": aerrs, "warnings": vr["warnings"],
                        "backup": backups[-1]["path"] if backups else None,
                        "note": "已写入文件已备份，可使用恢复回滚"}
            if new_text == orig:
                continue  # 值未变化的文件跳过写入（减少无关变更）
            mode = os.stat(p).st_mode & 0o777
            tmp = p + ".tmp-params"
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(new_text)
            os.chmod(tmp, mode)
            os.replace(tmp, p)
            written.append(f"{d}/{fn}")
            # 回读验证（逐文件逐项核对）
            try:
                t = ET.parse(p)
            except ET.ParseError as e:
                return {"ok": False, "step": "verify", "errors": [f"{d}/{fn} 写入后解析失败: {e}"],
                        "warnings": [], "batch": batch["batch"],
                        "note": "写入前已整批备份，可使用载波备份面板整批恢复回滚"}
            r = t.getroot().find("root")
            verrs = _carrier_verify(r, parsed)
            if verrs:
                return {"ok": False, "step": "verify", "errors": [f"{d}/{fn}: {e}" for e in verrs],
                        "warnings": [], "batch": batch["batch"],
                        "note": "写入前已整批备份，可使用载波备份面板整批恢复回滚"}
    return {"ok": True, "committed": True, "batch": batch["batch"],
            "diff": vr["diff"], "applied": vr["applied"], "restart_required": True,
            "committed_changes": {k: v["new"] for k, v in vr["applied"].items() if v["old"] != v["new"]},
            "warnings": vr["warnings"], "written_files": written,
            "note": "已同步写入 4 实体运行文件与模板并回读验证（写入前已整批备份）。"
                    "参数在实体重启后生效（按 SAT→GW→ST 顺序）；本平台不会自动重启运行中的实体"}


# ---------- 载波批次备份 / 列表 / 整批恢复 / 差异（写入同步 8 文件 ⇒ 回滚也必须整批） ----------

CARRIER_BACKUP_ROOT = os.path.join(BACKUP_DIR, "carrier-batch")


def _carrier_backup_dir(ts):
    return os.path.join(CARRIER_BACKUP_ROOT, ts)


def backup_carrier_batch(reason="carrier-write"):
    """载波写入前整批备份 8 文件（4 实体 topology_updated.xml + topology.xml 模板）。
    写入会同步模板（防 generate-xml 回滚），故恢复也必须整批，单文件恢复会留下不一致。"""
    ts = datetime.now().strftime("%Y%m%d-%H%M%S-") + f"{datetime.now().microsecond // 1000:03d}"
    d = _carrier_backup_dir(ts)
    files = {}
    for ent in _carrier_entities():
        for fn in ("topology_updated.xml", "topology.xml"):
            src = os.path.join(ET2, ent, fn)
            rel = f"{ent}/{fn}"
            dst = os.path.join(d, rel)
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            with open(src, encoding="utf-8") as f, open(dst, "w", encoding="utf-8") as g:
                g.write(f.read())
            files[rel] = os.path.getsize(dst)
    meta = {"batch": ts, "time": datetime.now().isoformat(timespec="seconds"),
            "reason": reason, "files": files}
    with open(os.path.join(d, "meta.json"), "w", encoding="utf-8") as f:
        json.dump(meta, f, ensure_ascii=False, indent=1)
    return {"batch": ts, "path": d, "meta": meta}


def list_carrier_backups():
    """批次列表（新→旧）。"""
    out = []
    if os.path.isdir(CARRIER_BACKUP_ROOT):
        for b in sorted(os.listdir(CARRIER_BACKUP_ROOT), reverse=True):
            mp = os.path.join(CARRIER_BACKUP_ROOT, b, "meta.json")
            if os.path.isfile(mp):
                try:
                    out.append(json.load(open(mp, encoding="utf-8")))
                except (OSError, ValueError):
                    pass
    return out


def restore_carrier_batch(batch):
    """整批恢复 8 文件（对某次载波写入的完整回滚）。恢复前自动再备份当前批次。"""
    if not re.fullmatch(r"\d{8}-\d{6}-\d{3}", batch or ""):
        return {"ok": False, "errors": ["批次号不合法"]}
    src = _carrier_backup_dir(batch)
    if not os.path.isfile(os.path.join(src, "meta.json")):
        return {"ok": False, "errors": [f"批次不存在: {batch}"]}
    ents = _carrier_entities()
    # 先校验批次完整且合法，再动任何文件
    for ent in ents:
        for fn in ("topology_updated.xml", "topology.xml"):
            fp = os.path.join(src, ent, fn)
            if not os.path.isfile(fp):
                return {"ok": False, "errors": [f"批次缺文件: {ent}/{fn}"]}
            try:
                t = ET.parse(fp)
            except ET.ParseError as e:
                return {"ok": False, "errors": [f"批次文件 {ent}/{fn} 不是合法 XML: {e}"]}
            if t.getroot().find("root") is None:
                return {"ok": False, "errors": [f"批次文件 {ent}/{fn} 缺少 root 节点"]}
    backup_carrier_batch(reason=f"pre-restore: {batch}")
    written = []
    for ent in ents:
        for fn in ("topology_updated.xml", "topology.xml"):
            s = os.path.join(src, ent, fn)
            p = os.path.join(ET2, ent, fn)
            mode = os.stat(p).st_mode & 0o777
            tmp = p + ".tmp-restore"
            with open(s, encoding="utf-8") as f, open(tmp, "w", encoding="utf-8") as g:
                g.write(f.read())
            os.chmod(tmp, mode)
            os.replace(tmp, p)
            ET.parse(p)  # 回读校验
            written.append(f"{ent}/{fn}")
    return {"ok": True, "restored": batch, "written": written, "restart_required": True,
            "note": "已整批恢复四实体运行文件与模板（完整回滚，保持一致）；"
                    "重启全部实体后生效（SAT→GW→ST 顺序），运行中实体不受影响"}


def diff_carrier_batch(batch):
    """批次（写入前状态）与当前 8 文件的差异汇总。"""
    if not re.fullmatch(r"\d{8}-\d{6}-\d{3}", batch or ""):
        return {"ok": False, "errors": ["批次号不合法"]}
    src = _carrier_backup_dir(batch)
    parts, changed = [], 0
    for ent in _carrier_entities():
        for fn in ("topology_updated.xml", "topology.xml"):
            s = os.path.join(src, ent, fn)
            p = os.path.join(ET2, ent, fn)
            if not os.path.isfile(s) or not os.path.isfile(p):
                continue
            a = open(s, encoding="utf-8").read().splitlines()
            b = open(p, encoding="utf-8").read().splitlines()
            if a != b:
                changed += 1
                parts.append("\n".join(difflib.unified_diff(
                    a, b, fromfile=f"批次 {batch}/{ent}/{fn}", tofile=f"{ent}/{fn} (当前)", lineterm="")))
    return {"ok": True, "batch": batch, "changed_files": changed,
            "diff": "\n".join(parts) if parts else "（批次与当前 8 文件无差异）"}


# ==================== 网络拓扑参数（topology advanced_settings；完整审计 docs/nettopo-audit.md 基础上开放） ====================
# 设计依据（源码证据）:
#   - 注册: OpenSandModelConf.cpp:412-436（advanced_settings 组件，GUI "Advanced Settings" 高级设置，全部可配置）
#   - 读取: OpenSandModelConf.cpp:1240-1421:
#       getRcs2BurstLength(schedulers/burst_length)            :1246  (DVB-RCS2 突发长度, "536 sym")
#       getSuperframePerSlottedAlohaFrame(schedulers/crdsa_frame) :1264 (SA 帧含超帧数)
#       getCrdsaMaxSatelliteDelay(schedulers/crdsa_delay)      :1275  (CRDSA 副本接收窗上限 ms)
#       getPepAllocationDelay(schedulers/pep_allocation)       :1292  (GW PEP 分配窗 ms)
#       getForward|ReturnFrameDuration(links/*_duration)      :1309-1330 (帧时长, double ms)
#       getForward|ReturnAcmLoopMargin(links/*_margin)        :1333-1342 (ACM 环路裕量, double dB)
#       getStatisticsPeriod(timers/statistics)                :1345  (探针 CSV 采样周期 ms)
#       getSynchroPeriod(timers/synchro)                      :1362  (同步消息周期 ms)
#       getAcmRefreshPeriod(timers/acm_refresh)               :1379  (ACM 刷新周期 ms)
#       getDelayBufferSize(delay/fifo_size)                   :1396  (物理信道 FIFO 包数)
#       getDelayTimer(delay/delay_timer)                      :1407  (FIFO 轮询周期 ms)
#   - 运行时硬约束:
#       SlottedAloha.cpp:80-88  isSalohaFrameTick: superframe_counter % crdsa_frame —— 0 将除零崩溃 → 硬校验 ≥1
#       SlottedAlohaTal.cpp:180-189  启动硬校验: timeout_saf × (return_duration × crdsa_frame) 必须
#           大于 2×crdsa_delay + SA帧时长，否则 ST 启动失败 → 写入时按新值重算下限联动校验
#       GroundPhysicalChannel.cpp:108-120  fifo_size / delay_timer 为 0 或负将导致轮询异常 → 硬校验 ≥1
#   - burst_length 联动: getRcs2WaveFormsDefinition (OpenSandModelConf.cpp:1177-1201) 按 schedulers/burst_length
#       过滤返向波形 id；FmtGroup 对表外 id 静默丢弃（载波 MODCOD 集缩小/为空）→ 写入前校验
#       各实体返向载波引用 id 在新 burst_length 下仍有效
#   - 写入同步 4 实体 topology_updated.xml + 4 模板 topology.xml（generate-xml 由模板 cp+sed 生成，
#       只写 updated 会被回滚）；与载波写入共用整批备份/恢复（同一批 8 文件，回滚必须整批一致）

NT_GROUPS = [
    {"id": "links",      "prefix": "nt.links",  "title": "链路帧时长与 ACM 裕量"},
    {"id": "schedulers", "prefix": "nt.sched",   "title": "调度器"},
    {"id": "timers",     "prefix": "nt.timers", "title": "定时器"},
    {"id": "delay",      "prefix": "nt.delay",  "title": "时延缓冲"},
    {"id": "mode",       "prefix": "nt.mode",    "title": "多载波与联合感知开关"},
]


def _nt_def(key, leaf, label, ptype, soft, desc):
    return {"key": key, "leaf": leaf, "label": label, "ptype": ptype, "soft": soft, "desc": desc}


NETTOPO_DEFS = [
    # ---- 链路帧时长与 ACM 裕量（links）----
    _nt_def("nt.links.forward_duration", "forward_duration", "前向链路帧时长（ms）", "double", (0.5, 500),
            "前向链路帧的时长，影响前向帧同步与调度节拍"),
    _nt_def("nt.links.forward_margin", "forward_margin", "前向 ACM 裕量（dB）", "double", (0, 10),
            "ACM 选档时预留的余量，为信道波动留缓冲"),
    _nt_def("nt.links.return_duration", "return_duration", "返向链路帧时长（ms）", "double", (0.5, 500),
            "DVB-RCS2 超帧的时长，决定返向帧同步与调度节拍"),
    _nt_def("nt.links.return_margin", "return_margin", "返向 ACM 裕量（dB）", "double", (0, 10),
            "返向 ACM 选档预留的余量，含义同前向"),
    # ---- 调度器（schedulers）----
    _nt_def("nt.sched.burst_length", "burst_length", "DVB-RCS2 突发长度（sym）", "sym", None,
            "返向波形 burst 符号数，决定返向载波可用的 MODCOD 集合"),
    _nt_def("nt.sched.crdsa_frame", "crdsa_frame", "CRDSA 帧长", "uint", (1, 64),
            "1 个 CRDSA 超帧（Saloha 帧）跨越的回传帧数"),
    _nt_def("nt.sched.crdsa_delay", "crdsa_delay", "CRDSA 最大卫星时延（ms）", "uint", (0, 2000),
            "CRDSA 接收端处理/解码的模拟附加延迟"),
    _nt_def("nt.sched.pep_allocation", "pep_allocation", "PEP 分配时延（ms）", "int", (1, 10000),
            "GW收到PEP资源预留通知需提前为终端在返向链路上分配专用时隙资源"),
    # ---- 定时器（timers）----
    _nt_def("nt.timers.statistics", "statistics", "统计周期（ms）", "uint", (10, 60000),
            "实体生成统计探针 CSV 行的时间间隔"),
    _nt_def("nt.timers.synchro", "synchro", "同步周期（ms）", "uint", (100, 10000),
            "实体间同步消息的发送间隔"),
    _nt_def("nt.timers.acm_refresh", "acm_refresh", "ACM 刷新周期（ms）", "uint", (100, 10000),
            "ACM 调制编码方案重新计算与下发的周期"),
    # ---- 时延缓冲（delay）----
    _nt_def("nt.delay.fifo_size", "fifo_size", "时延缓冲大小（包）", "ulong", (100, 1000000),
            "物理信道发送前可暂存的包数上限"),
    _nt_def("nt.delay.delay_timer", "delay_timer", "时延轮询周期（ms）", "uint", (1, 1000),
            "时延 FIFO 的检查与发送节拍"),
    # ---- 多载波与联合感知模式开关（advanced_settings 根级直接子节点，非子组件；缺省时写入会自动创建）----
    _nt_def("nt.mode.return_multicarrier", "return_multicarrier_mode", "多载波会话", "bool", None,
            "开启多返向载波会话（须同时开启动态载波选择；且各返向载波应同 MODCOD 集合才能实现跨载波负载迁移）"),
    _nt_def("nt.mode.dynamic_carrier_selection", "dynamic_carrier_selection", "动态载波选择（联合感知）", "bool", None,
            "开启后 GW 使用联合感知/动态载波选择策略（多载波会话下由 `02 策略` 联动生效；单载波下启用会被引擎拒绝）"),
]

_NT_DEFS_BY_KEY = {d["key"]: d for d in NETTOPO_DEFS}

# 周期/帧长/容量为 0 会导致除零崩溃或轮询异常（运行时硬约束），写入硬校验 ≥1
_NT_HARD_MIN1 = {"nt.sched.crdsa_frame", "nt.timers.statistics", "nt.timers.synchro",
                 "nt.timers.acm_refresh", "nt.delay.fifo_size", "nt.delay.delay_timer"}


def _nt_component(key):
    """key 中缀 → advanced_settings 子组件名（sched → schedulers）。nt.mode 为 advanced_settings 根级直接子节点（无组件）。"""
    mid = key.split(".")[1]
    if mid == "sched":
        return "schedulers"
    if mid == "mode":
        return ""
    return mid


def _nt_xml_path(key):
    d = _NT_DEFS_BY_KEY[key]
    comp = _nt_component(key)
    return f"advanced_settings/{comp}/{d['leaf']}" if comp else f"advanced_settings/{d['leaf']}"


def _nt_read_vals(root):
    """从 topology root 读全部网络拓扑参数当前值。"""
    return {d["key"]: (root.findtext(_nt_xml_path(d["key"])) or "").strip() for d in NETTOPO_DEFS}


def nettopo_inventory():
    """04 网络拓扑：advanced_settings 全量清单（基准 gw updated + 四实体 8 文件一致性 + 联动参考）。"""
    ents = _carrier_entities()
    if not ents:
        return {"error": "未发现含 topology_updated.xml 的实体目录"}
    base = "gw" if "gw" in ents else ents[0]
    root, err = _carrier_root(base)
    if err:
        return {"error": f"{base} topology {err}"}
    # 基准值 + 参数定义
    vals = _nt_read_vals(root)
    params = {d["key"]: {**d, "value": vals[d["key"]]} for d in NETTOPO_DEFS}
    # burst_length 可选值（来自返向波形表已有条目）及各选项的返向有效波形 id
    burst_options = []
    seen_bl = set()
    for w in _wf_items(root, "dvb_rcs2"):
        if not w["burst_length"] or w["burst_length"] in seen_bl:
            continue
        seen_bl.add(w["burst_length"])
        ids = sorted(int(x["id"]) for x in _wf_items(root, "dvb_rcs2")
                     if x["burst_length"] == w["burst_length"] and x["id"].isdigit())
        burst_options.append({"value": w["burst_length"], "ids": ids})
    burst_options.sort(key=lambda o: int(re.match(r"\s*(\d+)", o["value"]).group(1)))
    # 各实体 8 文件值（一致性实测，不假设）
    estate, estate_errs = {}, []
    for d in ents:
        row = {}
        for upd in (True, False):
            fn = "topology_updated.xml" if upd else "topology.xml"
            r2, e2 = _carrier_root(d, upd)
            if e2:
                estate_errs.append(f"{d}/{fn}: {e2}")
                continue
            row[fn] = _nt_read_vals(r2)
        estate[d] = row
    consistent = not estate_errs and all(
        all(row.get(fn) == estate[base].get("topology_updated.xml")
            for fn in row) and estate[base].get("topology_updated.xml")
        for row in estate.values())
    # 当前链路参数下的随机接入超时下限（联动参考，SlottedAlohaTal.cpp:180-189 口径）
    floor, why = _ra_timeout_floor(base)
    # 返向载波当前引用 id（burst_length 联动展示）
    cars, cerr = _carriers_read(root)
    ret_refs = [c["wave_ids"] for c in cars["return"]] if (not cerr and cars) else []
    # 终端分组归属（st_assignment；分组可选项 = 载波实际存在的分组，与当前值取并集防空刷）
    assigns, _, _ = _st_assignments_read(root)
    groups_present = sorted({c["group"] for c in cars["forward"]} | {c["group"] for c in cars["return"]}) if (not cerr and cars) else []
    st_group_opts = sorted(set(groups_present) | {a["group"] for a in assigns if a["group"]})
    return {
        "entities": ents, "base": base,
        "groups": NT_GROUPS, "params": params,
        "burst_options": burst_options,
        "return_carrier_ids": ret_refs,
        "st_assignments": assigns,
        "st_group_opts": st_group_opts,
        "entity_state": estate, "entity_state_errors": estate_errs,
        "consistent": consistent,
        "ra_timeout_floor": floor, "ra_timeout_floor_why": why,
    }


def _nt_changes_parse(changes):
    """解析并规范化网络拓扑变更（advanced_settings + 终端分组归属 st.assign.N）。
    返回 (parsed, errors, warnings)。
    double 按 XML 现行格式规范为 6 位小数；burst_length 规范为「N sym」；整数拒绝 0/负（硬约束项）。"""
    errs, warns = [], []
    parsed = {}
    for key, val in (changes or {}).items():
        k = str(key).strip()
        # 终端分组（st_assignment 显式条目，与 advanced_settings 同属 topology.xml，同一批 8 文件写入）
        if re.fullmatch(r"st\.assign\.\d+", k):
            v = str(val).strip()
            if v not in CARRIER_GROUPS_ENUM:
                errs.append(f"{k}: 仅允许 {CARRIER_GROUPS_ENUM}（当前输入: {v!r}）")
                continue
            parsed[k] = v
            continue
        d = _NT_DEFS_BY_KEY.get(k)
        if d is None:
            errs.append(f"未知或不可编辑的网络拓扑参数: {k}")
            continue
        s = str(val).strip()
        if d["ptype"] == "double":
            try:
                v = float(s)
            except (TypeError, ValueError):
                errs.append(f"{d['label']}: 不是合法数值（当前输入 {s!r}）")
                continue
            if v != v or v in (float("inf"), float("-inf")):
                errs.append(f"{d['label']}: 不是合法数值（当前输入 {s!r}）")
                continue
            if "duration" in k and v <= 0:
                errs.append(f"{d['label']}: 帧时长必须大于 0（0 将导致调度节拍异常）")
                continue
            if "margin" in k and v < 0:
                errs.append(f"{d['label']}: ACM 裕量不允许为负")
                continue
            if d["soft"] and not (d["soft"][0] <= v <= d["soft"][1]):
                warns.append(f"{d['label']}={v} 超出常规范围 {d['soft']}，请确认链路意图（不阻止写入）")
            parsed[k] = f"{v:.6f}"
        elif d["ptype"] == "bool":
            v = str(val).strip().lower()
            if v not in ("true", "false"):
                errs.append(f"{d['label']}: 必须是 true 或 false（当前输入 {val!r}）")
                continue
            parsed[k] = v
        elif d["ptype"] == "sym":
            m = re.fullmatch(r"\s*(\d+)\s*sym\s*", s)
            if not m:
                errs.append(f"{d['label']}: 需为「数值 sym」格式（如 536 sym），当前输入 {s!r}")
                continue
            parsed[k] = f"{m.group(1)} sym"
        else:  # int / uint / ulong
            if not re.fullmatch(r"\+?\d+", s):
                errs.append(f"{d['label']}: 不是合法的非负整数（当前输入 {s!r}）")
                continue
            v = int(s)
            if k in _NT_HARD_MIN1 and v < 1:
                errs.append(f"{d['label']}: 必须大于等于 1（周期/帧长/容量为 0 将导致除零崩溃或轮询异常，"
                            f"依据 SlottedAloha.cpp:80-88 / GroundPhysicalChannel.cpp:108-120）")
                continue
            if d["soft"] and not (d["soft"][0] <= v <= d["soft"][1]):
                warns.append(f"{d['label']}={v} 超出常规范围 {d['soft']}（不阻止写入）")
            parsed[k] = str(v)
    return parsed, errs, warns


def _nt_apply(root, parsed):
    """把规范化变更应用到 topology root（in-place）。叶子不存在时报错（advanced_settings 结构固定）。
    st.assign.N：更新既有显式条目，无条目则新建（gateway 取默认网关）。"""
    errs = []
    for key, val in parsed.items():
        ma = re.fullmatch(r"st\.assign\.(\d+)", key)
        if ma:
            tal = ma.group(1)
            assigns_node = root.find("st_assignment/assignments")
            if assigns_node is None:
                errs.append(f"{key}: topology 缺少 st_assignment/assignments 节点")
                continue
            item = next((it for it in assigns_node.findall("item")
                         if (it.findtext("terminal_id") or "").strip() == tal), None)
            if item is None:
                gw = (root.findtext("st_assignment/defaults/default_gateway") or "").strip() or "0"
                item = ET.SubElement(assigns_node, "item")
                ET.SubElement(item, "terminal_id").text = tal
                ET.SubElement(item, "gateway_id").text = gw
                ET.SubElement(item, "group").text = val
            else:
                gn = item.find("group")
                if gn is not None:
                    gn.text = val
            continue
        node = root.find(_nt_xml_path(key))
        if node is None:
            if key.startswith("nt.mode."):
                # 多载波开关：advanced_settings 根级直接子节点，缺省时可新建（与既有结构不冲突）
                parent = root.find("advanced_settings")
                if parent is None:
                    errs.append(f"{key}: topology 缺少 advanced_settings 节点（结构与当前版本不符，拒绝写入）")
                    continue
                node = ET.SubElement(parent, _NT_DEFS_BY_KEY[key]["leaf"])
                # V2.2.9 修复：引擎启动用 toXSD 生成的 xs:sequence 校验 topology
                #（OpenSandModelConf.cpp L415-473 定义顺序 rmc→dcs→links→schedulers→timers→delay），
                # 开关节点必须位于 advanced_settings 子元素最前（rmc 先于 dcs），追加到末尾将导致实体启动校验失败
                _nt_mode_normalize(parent)
            else:
                errs.append(f"{key}: topology 缺少节点 {_nt_xml_path(key)}（结构与当前版本不符，拒绝写入）")
                continue
        node.text = val
    return errs


def _nt_mode_normalize(parent):
    """把 advanced_settings 下的多载波开关节点按引擎 XSD 顺序归位到子元素最前
    （return_multicarrier_mode → dynamic_carrier_selection → links → ...）。"""
    order = ["return_multicarrier_mode", "dynamic_carrier_selection"]
    nodes = []
    for leaf in order:
        n = parent.find(leaf)
        if n is not None:
            parent.remove(n)
            nodes.append(n)
    for i, n in enumerate(nodes):
        parent.insert(i, n)


def _nt_verify(root, parsed):
    """写入后回读核对。"""
    errs = []
    for key, want in parsed.items():
        ma = re.fullmatch(r"st\.assign\.(\d+)", key)
        if ma:
            got = _st_effective_group(root, ma.group(1)) or ""
        else:
            got = (root.findtext(_nt_xml_path(key)) or "").strip()
        if got != want:
            errs.append(f"回读不一致: {key} 期望 {want!r} 实际 {got!r}")
    return errs


def _nt_apply_new_text(confdir, updated, parsed):
    """对单个 topology 文件应用变更并返回 (原文本, 新文本, 应用错误)。"""
    p = os.path.join(ET2, confdir, "topology_updated.xml" if updated else "topology.xml")
    try:
        with open(p, encoding="utf-8") as f:
            orig = f.read()
        t = ET.parse(p)
    except (OSError, ET.ParseError) as e:
        return None, None, [f"{confdir} topology 解析失败: {e}"]
    root = t.getroot().find("root")
    if root is None:
        return None, None, [f"{confdir} topology 缺少 root 节点"]
    errs = _nt_apply(root, parsed)
    if errs:
        return None, None, errs
    body = _serialize(t)
    # 还原自闭合标签紧凑写法（与载波写入同口径，避免无关 diff）
    new_text = ('<?xml version="1.0" encoding="UTF-8"?>\n' + body + "\n").replace(" />", "/>")
    return orig, new_text, []


def _nt_effective(root, parsed, key):
    """变更应用后某参数的生效值（draft 优先，回退文件当前值）。"""
    if key in parsed:
        return parsed[key]
    return (root.findtext(_nt_xml_path(key)) or "").strip()


def nettopo_validate(changes):
    """网络拓扑变更校验 + 8 文件完整 diff 预览（不写盘）。
    联动校验:
      1) burst_length 变更 ⇒ 各实体返向载波引用的波形 id 必须全部落在新有效集合内
         （FmtGroup 静默丢弃表外 id，载波 MODCOD 集缩小甚至为空 → 拒绝写入）
      2) return_duration / crdsa_frame / crdsa_delay 变更 ⇒ 按新值重算随机接入超时下限
         （SlottedAlohaTal.cpp:180-189 启动硬校验），各 ST profile timeout 不满足时报错/警告
    返回 {ok, errors, warnings, diff, applied, changed, _parsed}。"""
    parsed, errs, warns = _nt_changes_parse(changes)
    out_fail = {"ok": False, "errors": errs, "warnings": warns, "diff": "", "applied": {}, "changed": False, "_parsed": {}}
    if errs:
        return out_fail
    ents = _carrier_entities()
    if not ents:
        out_fail["errors"] = ["未发现含 topology_updated.xml 的实体目录"]
        return out_fail
    base = "gw" if "gw" in ents else ents[0]
    root, err = _carrier_root(base)
    if err:
        out_fail["errors"] = [f"{base} topology {err}"]
        return out_fail
    # ---- 联动 1: burst_length → 返向载波引用 id 有效性（按载波聚合错误，相同索引合并实体） ----
    bl_new = _nt_effective(root, parsed, "nt.sched.burst_length")
    valid_new = sorted(int(w["id"]) for w in _wf_items(root, "dvb_rcs2")
                       if w["burst_length"] == bl_new and w["id"].isdigit())
    if not valid_new:
        errs.append(f"DVB-RCS2 突发长度={bl_new!r} 在返向波形表中无任何条目：全部返向载波将失去可用 MODCOD，拒绝写入")
    else:
        bl_bad = {}  # (载波序号, 失效 id 元组) → 实体列表
        bl_ent_errs = []
        for d in ents:
            r2, e2 = _carrier_root(d)
            if e2:
                bl_ent_errs.append(f"{d}: {e2}")
                continue
            cars2, c3 = _carriers_read(r2)
            if c3:
                bl_ent_errs.append(f"{d}: {c3}")
                continue
            for i, c in enumerate(cars2["return"]):
                bad = tuple(x for x in c["wave_ids"] if x not in valid_new)
                if bad:
                    bl_bad.setdefault((i, bad), []).append(d)
        errs += bl_ent_errs
        for (i, bad), ds in sorted(bl_bad.items()):
            errs.append(f"突发长度联动校验失败（{'、'.join(ds)} 的返向载波 #{i}）：波形 id {list(bad)} 在突发长度 {bl_new} 下"
                        f"不在有效集合 {valid_new} 内——运行时 FmtGroup 会静默丢弃该 id，载波 MODCOD 集缩小甚至为空；"
                        f"请先在「前向与返向载波」页调整该载波允许波形集，再修改突发长度")
    # ---- 联动 2: 随机接入超时下限按新链路参数重算 ----
    if not errs:
        try:
            rd = float(_nt_effective(root, parsed, "nt.links.return_duration"))
            cf = float(_nt_effective(root, parsed, "nt.sched.crdsa_frame"))
            cd = float(_nt_effective(root, parsed, "nt.sched.crdsa_delay"))
        except (TypeError, ValueError):
            rd = cf = None
        if rd is not None and cf is not None and cf >= 1 and rd > 0:
            sf_ms = cf * rd
            min_ms = 2 * cd + sf_ms
            floor = int(min_ms // sf_ms) + 1  # timeout_ms > min_ms 严格大于
            for st in [x for x in ents if x.startswith("st")]:
                sp = _conf_dirs().get(st)
                if not sp:
                    continue
                try:
                    t = ET.parse(sp)
                except (OSError, ET.ParseError):
                    continue
                ra_on = (_get_text(t, "access/settings/ra_enabled") or "").strip().lower()
                tv = _get_text(t, "access/random_access/timeout")
                if tv is None or not tv.strip():
                    continue
                try:
                    tvf = float(tv)
                except ValueError:
                    continue
                if tvf < floor:
                    msg = (f"链路参数联动校验（{st}）：新参数下随机接入超时下限升至 {floor} 帧"
                           f"（超时 ×{cf:g}超帧 ×{rd:g}ms 需大于 2×{cd:g}ms + {sf_ms:.1f}ms = {min_ms:.1f}ms），"
                           f"当前 profile 超时={tvf:g} 帧")
                    if ra_on == "true":
                        errs.append(msg + "——ST 重启将因启动校验失败退出；请先调大该终端的随机接入超时，或放缓本次改动")
                    else:
                        warns.append(msg + "——当前随机接入未启用（预置值不满足；启用前需同步调整）")
    # ---- applied（以 base updated 为基准）+ 8 文件 diff ----
    applied, diff_parts, changed = {}, [], False
    if not errs:
        for key, val in parsed.items():
            ma = re.fullmatch(r"st\.assign\.(\d+)", key)
            old = _st_effective_group(root, ma.group(1)) or "" if ma else (root.findtext(_nt_xml_path(key)) or "").strip()
            applied[key] = {"old": old, "new": val}
        # 新文本必须仍是 well-formed XML（应用变更副本上验证）
        root2, _ = _carrier_root(base)
        if _nt_apply(root2, parsed):
            errs.append("内部错误: 联动校验后变更应用失败")
        if not errs:
            try:
                ET.fromstring(ET.tostring(root2))
            except ET.ParseError as e:
                errs.append(f"应用变更后的 XML 不合法: {e}")
        # ---- 联动 3: 终端分组（st.assign）→ 分组须有载波 + profile 接入开关交叉预警 ----
        if not errs:
            c2, ce2 = _carriers_read(root2)
            if ce2:
                errs.append(f"载波读取失败（终端分组校验）: {ce2}")
            elif c2:
                groups_all = {c["group"] for c in c2["forward"]} | {c["group"] for c in c2["return"]}
                for key, val in parsed.items():
                    ma = re.fullmatch(r"st\.assign\.(\d+)", key)
                    if ma is None:
                        continue
                    if val not in groups_all:
                        errs.append(f"终端 ST-{ma.group(1)} 分组 {val!r} 无对应载波（现有载波分组 {sorted(groups_all)}）："
                                    f"终端将静默失去该链路可用载波，拒绝写入")
                        continue
                    types_in_group = sorted({c["type"] for c in c2["return"] if c["group"] == val})
                    confdir = f"st{ma.group(1)}"
                    sp = _conf_dirs().get(confdir)
                    if not sp:
                        continue
                    try:
                        pt = ET.parse(sp)
                    except (OSError, ET.ParseError):
                        continue
                    for sw_path, ty, label in (("access/settings/ra_enabled", "ALOHA", "随机接入"),
                                              ("access/settings/dama_enabled", "DAMA", "DAMA"),
                                              ("access/settings/scpc_enabled", "SCPC", "SCPC")):
                        swv = (_get_text(pt, sw_path) or "").strip().lower() == "true"
                        if swv and ty not in types_in_group:
                            warns.append(f"ST-{ma.group(1)} 归属改为 {val} 后：{label}开关仍开启，但该分组返向载波类型为"
                                         f" {types_in_group or '（空）'}、无 {ty} 载波——重启后{label}不会生效，"
                                         f"请在「02 终端接入策略」同步切换模式开关")
        # ---- 8 文件 diff 循环 ----
    for d in ents:
        for updated in (True, False):
            fn = "topology_updated.xml" if updated else "topology.xml"
            orig, new_text, aerrs = _nt_apply_new_text(d, updated, parsed)
            if aerrs:
                errs += aerrs
                continue
            if new_text != orig:
                changed = True
                diff_parts.append("\n".join(difflib.unified_diff(
                    orig.splitlines(), new_text.splitlines(),
                    fromfile=f"{d}/{fn} (当前)", tofile=f"{d}/{fn} (写入后)", lineterm="")))
    # ---- 联动 4: 多载波 / 动态载波选择开关一致性 + 返向载波同集合前置（只提示，不阻断）----
    if not errs:
        rmc_on = (_nt_effective(root, parsed, "nt.mode.return_multicarrier") or "").strip().lower() == "true"
        dcs_on = (_nt_effective(root, parsed, "nt.mode.dynamic_carrier_selection") or "").strip().lower() == "true"
        # 用「变更后」副本读返向载波引用集合（若本次同时改了载波波形，以变更后为准）
        c2, c3 = _carriers_read(root2)
        if c3:
            errs.append(f"载波读取失败（多载波联动校验）: {c3}")
        elif c2:
            ret_sets = [set(x["wave_ids"]) for x in c2["return"]]
            common = set.intersection(*ret_sets) if len(ret_sets) > 1 else (set(ret_sets[0]) if ret_sets else set())
            if dcs_on and not rmc_on:
                warns.append("多载波开关联动：dynamic_carrier_selection=true 但 return_multicarrier 未开启——"
                             "单载波会话下引擎会拒绝启用动态载波选择（carrier_selection_strategy 将保持 Legacy），"
                             "请同时开启多载波会话，或确认仅在 02 策略回传统")
            if rmc_on:
                if not dcs_on:
                    warns.append("多载波开关联动：return_multicarrier=true 但 dynamic_carrier_selection 未开启——"
                                 "多载波会话将用传统固定选择，跨载波负载迁移不生效；请确认意图")
                if len(ret_sets) >= 2 and not common:
                    warns.append("多载波前置：各返向载波 MODCOD 集合无公共交集（等效率域为空），"
                                 "跨载波负载迁移结构性不可发生；请在「前向与返向载波」页将各载波波形改为同集合"
                                 "（如均配 5-12）后再启用联合感知")
    if not changed and not errs:
        warns.append("所有参数值与当前 4 实体配置一致（无实际变更）")
    return {"ok": not errs, "errors": errs, "warnings": warns,
            "diff": "\n".join(diff_parts), "applied": applied, "changed": changed, "_parsed": parsed}


def nettopo_write(changes):
    """网络拓扑参数写入：校验 → 整批备份(与载波共用 8 文件批次) → 原子写 8 文件 → 回读验证。绝不自动重启实体。"""
    vr = nettopo_validate(changes)
    if not vr["ok"]:
        return {"ok": False, "step": "validate", "errors": vr["errors"], "warnings": vr["warnings"]}
    if not vr["changed"]:
        return {"ok": True, "committed": False, "step": "nochange",
                "warnings": vr["warnings"], "applied": vr["applied"]}
    parsed = vr["_parsed"]
    ents = _carrier_entities()
    # 写入前整批备份 8 文件（与载波写入同批次目录：同一批文件，回滚必须整批一致）
    batch = backup_carrier_batch(reason="nettopo-write: " + ",".join(sorted(parsed.keys())))
    written = []
    for d in ents:
        for updated in (True, False):
            fn = "topology_updated.xml" if updated else "topology.xml"
            p = os.path.join(ET2, d, fn)
            orig, new_text, aerrs = _nt_apply_new_text(d, updated, parsed)
            if aerrs:
                return {"ok": False, "step": "build", "errors": aerrs, "warnings": vr["warnings"],
                        "batch": batch["batch"],
                        "note": "写入前已整批备份，可使用备份面板整批恢复回滚"}
            if new_text == orig:
                continue  # 值未变化的文件跳过写入
            mode = os.stat(p).st_mode & 0o777
            tmp = p + ".tmp-params"
            with open(tmp, "w", encoding="utf-8") as f:
                f.write(new_text)
            os.chmod(tmp, mode)
            os.replace(tmp, p)
            written.append(f"{d}/{fn}")
            # 回读验证（逐文件逐项核对）
            try:
                t = ET.parse(p)
            except ET.ParseError as e:
                return {"ok": False, "step": "verify", "errors": [f"{d}/{fn} 写入后解析失败: {e}"],
                        "warnings": [], "batch": batch["batch"],
                        "note": "写入前已整批备份，可使用备份面板整批恢复回滚"}
            r = t.getroot().find("root")
            verrs = _nt_verify(r, parsed)
            if verrs:
                return {"ok": False, "step": "verify", "errors": [f"{d}/{fn}: {e}" for e in verrs],
                        "warnings": [], "batch": batch["batch"],
                        "note": "写入前已整批备份，可使用备份面板整批恢复回滚"}
    return {"ok": True, "committed": True, "batch": batch["batch"],
            "diff": vr["diff"], "applied": vr["applied"], "restart_required": True,
            "committed_changes": {k: v["new"] for k, v in vr["applied"].items() if v["old"] != v["new"]},
            "warnings": vr["warnings"], "written_files": written,
            "note": "已同步写入 4 实体运行文件与模板并回读验证（写入前已整批备份，与载波共用批次）。"
                    "参数在实体重启后生效（按 SAT→GW→ST 顺序）；本平台不会自动重启运行中的实体"}
