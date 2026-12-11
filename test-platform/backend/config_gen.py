#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""config_gen.py — TerminalLifecycle 配置生成器（doc 03）

纯函数模块：身份分配 / ST 目录与 XML 生成 / GW-SAT 关联编辑 / 类别合法性校验 / 撤销。
- 全部操作接受 et2_base 参数（沙盒可测），缺省生产 ethernet2；
- 写生产仅经 apply_* 系列入口（先归档，可撤销），流程引擎调用；
- 零 root、零 shell、无状态。
"""
import os
import re
import shutil
import hashlib
from datetime import datetime
from xml.etree import ElementTree as ET

# opensand-network create_entity 规则（doc 01 §3.1 实测）
TAP_MAC_FMT = "00:00:00:00:00:{:02X}"


def identity_of(tal_id):
    """tal_id → 四元组身份（opensand-network 规则：tap MAC 末字节 = tal_id+1）。"""
    return {
        "tal_id": tal_id,
        "netns": f"st{tal_id}",
        "conf_dir": f"st{tal_id}",
        "display": f"ST-{tal_id}",
        "mac_address": TAP_MAC_FMT.format(tal_id + 1),
        "emu_ip": f"192.168.18.{tal_id + 1}",
        "dev_ip": f"192.168.100.{tal_id + 1}",
        "tap_ip": f"192.168.63.{tal_id}",
    }


def _st_dirs(et2_base):
    try:
        return sorted(int(d[2:]) for d in os.listdir(et2_base)
                      if re.fullmatch(r"st\d+", d) and os.path.isdir(os.path.join(et2_base, d)))
    except OSError:
        return []


def next_tal_id(et2_base, registry_tal_ids=(), gw_id=6, sat_id=0, max_id=254):
    """最小未占用正整数（目录 ∪ 注册表含 tombstone ∪ 预留 0/gw/sat）——doc 03 §3。"""
    used = {0, int(gw_id), int(sat_id)} | set(_st_dirs(et2_base)) | set(int(t) for t in registry_tal_ids)
    n = 1
    while n in used:
        n += 1
    if n > max_id:
        return None, f"无可用终端 ID（已用: {sorted(used - {0, int(gw_id), int(sat_id)})[:20]}…，上限 {max_id}）"
    return n, None


def check_conflicts(et2_base, ident, extra_tal_ids=(), extra_macs=()):
    """四方查重（doc 02 §3）：目录/netns 由调用方补充实测；这里查配置面。"""
    errs = []
    if os.path.exists(os.path.join(et2_base, ident["conf_dir"])):
        errs.append(f"目录 {ident['conf_dir']}/ 已存在")
    for t in extra_tal_ids:
        if int(t) == ident["tal_id"]:
            errs.append(f"tal_id {ident['tal_id']} 已被注册表占用")
    for m in extra_macs:
        if m.lower() == ident["mac_address"].lower():
            errs.append(f"MAC {ident['mac_address']} 已被占用")
    return errs


# ==================== 现网基准读取 ====================
def read_entity_ids(et2_base):
    """GW/SAT id：与 platform.read_entity_ids 同源（Makefile）。"""
    def _id(makefile, key):
        try:
            for line in open(makefile, encoding="utf-8", errors="replace"):
                m = re.match(rf"^{key}=(\d+)\s*$", line.strip())
                if m:
                    return m.group(1)
        except OSError:
            pass
        return None
    gw = _id(os.path.join(et2_base, "gw", "Makefile"), "GW_ID")
    sat = _id(os.path.join(et2_base, "sat", "Makefile"), "SAT_ID")
    return {"gw": gw, "sat": sat}


def check_category_legality(et2_base, category):
    """G5 类别合法性（doc 03 §5.5）：forward_band 有组 ∧ return_band 有该组 DAMA 载波。"""
    path = os.path.join(et2_base, "gw", "topology_updated.xml")
    try:
        root = ET.parse(path).getroot()
    except (OSError, ET.ParseError) as e:
        return False, f"GW topology 读取失败: {e}"
    fwd_groups, ret_dama = [], []
    for band in root.iter("forward_band"):
        for item in band.iter("item"):
            g = (item.findtext("group") or "").strip()
            if g:
                fwd_groups.append(g)
    for band in root.iter("return_band"):
        for item in band.iter("item"):
            g = (item.findtext("group") or "").strip()
            t = (item.findtext("type") or "").strip()
            if g and t.upper() == "DAMA":
                ret_dama.append(g)
    if category not in fwd_groups:
        return False, (f"类别 {category} 在前向频带无对应载波组（现有: {sorted(set(fwd_groups))}）——"
                       "前向 FIFO 无归属，终端无法工作")
    if category not in ret_dama:
        return False, (f"类别 {category} 无返向 DAMA 载波（现有 DAMA 组: {sorted(set(ret_dama))}）——"
                       "logon 后无法获得返向容量（ST-2 历史 Premium 失败同因）")
    return True, None


# ==================== ST 目录生成（doc 03 §1-2） ====================
def _subst(text, mapping):
    for k, v in mapping.items():
        text = text.replace(k, str(v))
    return text


def _st_infra_values(et2_base, ident, profile_src="st2"):
    """ST infrastructure_updated 占位符值（doc 03 §2 表）。

    fix 2026-11-10 阶段B实测缺陷：LOG_FOLDER 原 dirname(dirname(et2_base)) 推导少一层目录
    （生成为 /home/zpwei/opensandLogs/st，引擎如实写到该错误路径）——改为直接继承
    基线实体（st2）infrastructure_updated.xml 的 path_local 实测值，任何部署根下
    均与基线一致；读取失败时报错不猜测。返回 (values, err)。"""
    ids = read_entity_ids(et2_base)
    src_infra = os.path.join(et2_base, profile_src, "infrastructure_updated.xml")
    log_folder = None
    try:
        root = ET.parse(src_infra).getroot()
        for el in root.iter("path_local"):
            if el.text and el.text.strip():
                log_folder = el.text.strip()
                break
    except (OSError, ET.ParseError):
        log_folder = None
    if not log_folder:
        return None, f"基线 {profile_src} 的 path_local 读取失败（{src_infra}）——禁止猜测路径"
    return {
        "ST_ID": ident["tal_id"],
        "EMU_IP_ST": ident["emu_ip"],
        "TAP_MAC_ST": ident["mac_address"],
        "GW_ID": ids["gw"], "SAT_ID": ids["sat"],
        "EMU_IP_GW": "192.168.18.7", "EMU_IP_SAT": "192.168.18.1",
        "TAP_MAC_GW": "00:00:00:00:00:07", "TAP_IFACE": "opensand_tap",
        "ENABLE_LOCAL_LOGS": "true",
        "LOG_FOLDER": log_folder,
        "ENABLE_COLLECTOR": "true", "COLLECTOR_IP": "192.168.240.128",
    }, None


def _st_makefile_values(ident):
    return {"ST_ID": ident["tal_id"], "EMU_IFACE": f"emu_{ident['netns']}",
            "LAN_IFACE": f"dev_{ident['netns']}", "EMU_IP_ST": ident["emu_ip"],
            "TAP_MAC_ST": ident["mac_address"]}


def generate_st_dir(et2_base, tal_id, profile_src="st2", dry_run=False, overwrite=False):
    """生成 ethernet2/stN/ 全套四文件+Makefile。返回 (files, errs)。

    profile_src 仅允许 st2（红线：st1 绑定专用雨衰，doc 01 §3.3）。"""
    ident = identity_of(tal_id)
    errs = []
    if profile_src != "st2":
        errs.append(f"模板必须是 st2（收到 {profile_src}）；st1 profile 绑定专用 rain_fade.csv，禁止复制")
    src_dir = os.path.join(et2_base, profile_src)
    dst_dir = os.path.join(et2_base, ident["conf_dir"])
    if os.path.exists(dst_dir) and not overwrite:
        errs.append(f"目标目录已存在: {dst_dir}")
    if errs:
        return None, errs

    files = {}
    vals, v_err = _st_infra_values(et2_base, ident, profile_src)
    if v_err:
        return None, [v_err]
    infra_tpl = open(os.path.join(src_dir, "infrastructure.xml"), encoding="utf-8").read()
    topo_tpl = open(os.path.join(src_dir, "topology.xml"), encoding="utf-8").read()
    infra_upd = _subst(infra_tpl, vals)
    # topology_updated：从模板替换 GW/SAT 现值 + st_assignment 追加本终端条目
    ids = read_entity_ids(et2_base)
    topo_upd = _subst(topo_tpl, {"GW_ID": ids["gw"], "SAT_ID": ids["sat"]})
    topo_upd = add_st_assignment_entry_text(topo_upd, tal_id, ids["gw"])
    profile = open(os.path.join(src_dir, "profile.xml"), encoding="utf-8").read()
    mk = open(os.path.join(src_dir, "Makefile"), encoding="utf-8", errors="replace").read()
    mk = _subst(mk, _st_makefile_values(ident))

    files = {
        "infrastructure.xml": infra_tpl,
        "infrastructure_updated.xml": infra_upd,
        "topology.xml": topo_tpl,
        "topology_updated.xml": topo_upd,
        "profile.xml": profile,
        "Makefile": mk,
    }
    if not dry_run:
        os.makedirs(dst_dir, exist_ok=True)
        for name, text in files.items():
            with open(os.path.join(dst_dir, name), "w", encoding="utf-8") as f:
                f.write(text)
    files["_dir"] = dst_dir
    return files, []


# ==================== topology st_assignment 条目（doc 03 §5） ====================
_ST_ASSIGN_RE = re.compile(r"(<st_assignment>\s*<defaults>.*?</defaults>\s*<assignments>)(.*?)(</assignments>)",
                           re.S)


def add_st_assignment_entry_text(topo_text, tal_id, gw_id, group="Standard"):
    """向 topology XML 文本追加 st_assignment 条目（幂等）。

    fix 2026-11-09 T10：插入点改为【最后一个条目 </item> 行末】（与 remove 的\s*<item>
    删除严格对称——此前插在段末缩进之后，删除时会把 </assignments> 前的缩进一并吃掉）。"""
    m = _ST_ASSIGN_RE.search(topo_text)
    if not m:
        return None
    body = m.group(2)
    if re.search(rf"<terminal_id>\s*{tal_id}\s*</terminal_id>", body):
        return topo_text
    entry = (f"\n        <item>\n          <terminal_id>{tal_id}</terminal_id>\n"
             f"          <gateway_id>{gw_id}</gateway_id>\n          <group>{group}</group>\n        </item>")
    last = None
    for mm in re.finditer(r"        </item>", body):
        last = mm
    if not last:
        return None
    new_body = body[:last.end()] + entry + body[last.end():]
    return topo_text[:m.start(2)] + new_body + topo_text[m.end(2):]


def remove_st_assignment_entry_text(topo_text, tal_id):
    m = _ST_ASSIGN_RE.search(topo_text)
    if not m:
        return topo_text
    entry_re = re.compile(
        rf"\s*<item>\s*<terminal_id>\s*{tal_id}\s*</terminal_id>.*?</item>", re.S)
    body = entry_re.sub("", m.group(2))
    return topo_text[:m.start(2)] + body + topo_text[m.end(2):]


def edit_topology_add_terminal(path, tal_id, gw_id, group="Standard"):
    """文件版：追加条目。返回 True=已写入, 'exists'=幂等跳过, False=失败。"""
    text = open(path, encoding="utf-8").read()
    if re.search(rf"<terminal_id>\s*{tal_id}\s*</terminal_id>\s*<gateway_id>\s*{gw_id}\s*</gateway_id>",
                 text):
        return "exists"
    out = add_st_assignment_entry_text(text, tal_id, gw_id, group)
    if out is None:
        return False
    with open(path, "w", encoding="utf-8") as f:
        f.write(out)
    return True


def edit_topology_remove_terminal(path, tal_id):
    text = open(path, encoding="utf-8").read()
    if not re.search(rf"<terminal_id>\s*{tal_id}\s*</terminal_id>", text):
        return "absent"
    out = remove_st_assignment_entry_text(text, tal_id)
    with open(path, "w", encoding="utf-8") as f:
        f.write(out)
    return True


# ==================== GW/SAT infrastructure 关联编辑（doc 03 §5）====================
# 实现说明：文本精确插入/删除（不用 ET 重写——实测 ET.indent 会产生 38 行格式漂移，
# 语义等价但破坏最小变更与 add/remove 的 md5 对称性；doc 05 测试 T10c 固化此保证）。
def edit_infra_add_terminal(path, ident):
    """gw/sat infrastructure_updated：entity 块 +entity_st、terminals +item（幂等）。

    返回 True=已写入 / 'exists'=已存在 / False=锚点缺失。"""
    try:
        text = open(path, encoding="utf-8").read()
    except OSError as e:
        return False, str(e)
    tal = ident["tal_id"]
    # 幂等：以 entity_st 块内 entity_id 精确判断（GW/SAT 的 entity_id 6/0 不会与 ST 冲突）
    st_re = re.compile(rf"<entity_st>\s*<entity_id>\s*{tal}\s*</entity_id>", re.S)
    if st_re.search(text):
        return "exists", None
    st_block = ("      <entity_st>\n"
                f"        <entity_id>{tal}</entity_id>\n"
                f"        <emu_address>{ident['emu_ip']}</emu_address>\n"
                "        <tap_iface>opensand_tap</tap_iface>\n"
                f"        <mac_address>{ident['mac_address']}</mac_address>\n"
                "      </entity_st>\n")
    item_block = ("        <item>\n"
                  f"          <entity_id>{tal}</entity_id>\n"
                  f"          <emu_address>{ident['emu_ip']}</emu_address>\n"
                  f"          <mac_address>{ident['mac_address']}</mac_address>\n"
                  "        </item>\n")
    # 锚点 1：entity 块内最后一个 </entity_st> 之后
    last = None
    for m in re.finditer(r"      </entity_st>\n", text):
        last = m
    if not last:
        return False, "锚点缺失：entity 块内无 </entity_st>"
    text = text[:last.end()] + st_block + text[last.end():]
    # 锚点 2：<terminals> 段内最后一个 </item> 之后（段内插入，不误伤 satellites/gateways 的 item）
    m = re.search(r"(<terminals>)(.*?)(</terminals>)", text, re.S)
    if not m:
        return False, "锚点缺失：<terminals> 段"
    seg = m.group(2)
    im = None
    for mm in re.finditer(r"        </item>\n", seg):
        im = mm
    if not im:
        return False, "锚点缺失：terminals 段内无 </item>"
    new_seg = seg[:im.end()] + item_block + seg[im.end():]
    text = text[:m.start(2)] + new_seg + text[m.end(2):]
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)
    return True, None


def edit_infra_remove_terminal(path, tal_id):
    """撤销：精确删除 entity_st 块与 terminals item（与 add 严格对称）。

    返回 True=已删除 / 'absent'=本就不存在 / False=失败（不对称即中止不写回）。"""
    try:
        text = open(path, encoding="utf-8").read()
    except OSError as e:
        return False, str(e)
    tal = int(tal_id)
    st_re = re.compile(rf"      <entity_st>\n        <entity_id>\s*{tal}\s*</entity_id>.*?</entity_st>\n", re.S)
    item_re = re.compile(rf"        <item>\n          <entity_id>\s*{tal}\s*</entity_id>.*?</item>\n", re.S)
    removed_item = False

    def _rm_item(m):
        nonlocal removed_item
        seg = item_re.sub("", m.group(2), count=1)
        removed_item = seg != m.group(2)
        return m.group(1) + seg + m.group(3)

    new_text = re.sub(r"(<terminals>)(.*?)(</terminals>)", _rm_item, text, count=1, flags=re.S)
    removed_st = False
    if st_re.search(new_text):
        new_text = st_re.sub("", new_text, count=1)
        removed_st = True
    if not (removed_st or removed_item):
        return "absent", None
    if removed_st != removed_item:
        return False, f"不对称删除（entity_st/item 仅命中其一，tal={tal}）——已中止未写回"
    with open(path, "w", encoding="utf-8") as f:
        f.write(new_text)
    return True, None


# ==================== 归档与校验 ====================
def file_md5(path):
    h = hashlib.md5()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def archive_files(files, archive_dir, tag):
    """写前归档（doc 02 §2 回滚基础）。返回 {原路径: 归档路径}。

    fix 2026-11-09 T10：同名文件（四实体的 infrastructure_updated.xml/topology_updated.xml
    同名）必须按父目录前缀分开存——此前仅用 basename 导致互相覆盖，恢复时错位污染。"""
    ts = datetime.now().strftime("%Y%m%d-%H%M%S")
    dest_dir = os.path.join(archive_dir, f"{tag}-{ts}")
    os.makedirs(dest_dir, exist_ok=True)
    mapping = {}
    manifest = []
    seen = set()
    for p in files:
        if not os.path.isfile(p):
            continue
        base = os.path.basename(p)
        parent = os.path.basename(os.path.dirname(p)) or "root"
        rel = os.path.join(dest_dir, f"{parent}__{base}")
        while rel in seen:
            rel = os.path.join(dest_dir, f"{parent}__{len(seen)}__{base}")
        seen.add(rel)
        shutil.copy2(p, rel)
        mapping[p] = rel
        manifest.append({"file": p, "archive": rel, "md5": file_md5(p)})
    with open(os.path.join(dest_dir, "manifest.json"), "w", encoding="utf-8") as f:
        import json
        json.dump({"tag": tag, "ts": ts, "files": manifest}, f, ensure_ascii=False, indent=2)
    return mapping, dest_dir


def restore_files(mapping):
    """撤销/回滚：从归档拷回（只还原归档清单内文件）。"""
    restored = []
    for orig, arch in mapping.items():
        if os.path.isfile(arch):
            shutil.copy2(arch, orig)
            restored.append(orig)
    return restored


def validate_generated(et2_base, tal_id, sandbox_log_folder_ok=True):
    """生成后校验链（doc 03 §5）。返回 (ok, [err…])。"""
    ident = identity_of(tal_id)
    errs = []
    d = os.path.join(et2_base, ident["conf_dir"])
    # 1. 文件齐备
    for name in ("infrastructure_updated.xml", "topology_updated.xml", "profile.xml"):
        if not os.path.isfile(os.path.join(d, name)):
            errs.append(f"st{tal_id}/{name} 缺失")
    # 2. ST infrastructure 自检：terminals 仅本机、entity_st 与 terminals 一致
    try:
        root = ET.parse(os.path.join(d, "infrastructure_updated.xml")).getroot()
        ids = [(i.findtext("entity_id") or "").strip() for i in root.iter("terminals")]
        ids = [x for x in ids if x] if ids else []
        items = [item for term in root.iter("terminals") for item in term.findall("item")]
        tids = [(it.findtext("entity_id") or "").strip() for it in items]
        if tids != [str(tal_id)]:
            errs.append(f"ST terminals 应仅含本机 {tal_id}，实测 {tids}")
        sts = [st for st in root.find("root/entity").findall("entity_st")]
        st_ids = [(s.findtext("entity_id") or "").strip() for s in sts]
        if st_ids != [str(tal_id)]:
            errs.append(f"ST entity_st 应仅含本机 {tal_id}，实测 {st_ids}")
    except (OSError, ET.ParseError) as e:
        errs.append(f"ST infrastructure 解析失败: {e}")
    # 3. 无残留占位符
    for name in ("infrastructure_updated.xml", "topology_updated.xml"):
        try:
            text = open(os.path.join(d, name), encoding="utf-8").read()
            left = re.findall(r"(ST_ID|EMU_IP_ST|TAP_MAC_ST|GW_ID|SAT_ID)(?![_\d])", text)
            if left:
                errs.append(f"st{tal_id}/{name} 残留占位符: {sorted(set(left))}")
        except OSError as e:
            errs.append(f"{name} 读取失败: {e}")
    # 4. topology 含本终端条目
    try:
        text = open(os.path.join(d, "topology_updated.xml"), encoding="utf-8").read()
        if not re.search(rf"<terminal_id>\s*{tal_id}\s*</terminal_id>", text):
            errs.append(f"st{tal_id}/topology_updated 缺本终端 st_assignment 条目")
    except OSError:
        errs.append("st{0}/topology_updated 读取失败".format(tal_id))
    # 5. profile 禁绑 rain_fade（红线）
    try:
        prof = open(os.path.join(d, "profile.xml"), encoding="utf-8").read()
        if "rain_fade" in prof:
            errs.append("profile 绑定 rain_fade.csv（ST-1 专用雨衰）——违反红线")
        if "<category>Standard</category>" not in prof:
            errs.append("profile 类别不是 Standard")
    except OSError:
        errs.append(f"st{tal_id}/profile.xml 读取失败")
    # 5b. LOG_FOLDER 必须与基线实体实测一致（fix 2026-11-10 阶段B缺陷：路径推导错误导致
    # 探针 CSV 写到部署根外的错误目录，引擎如实执行不报错——只有对账校验能拦截）
    _baseline = os.path.join(et2_base, "st2", "infrastructure_updated.xml")
    _st3_infra_path = os.path.join(d, "infrastructure_updated.xml")

    def _path_local_of(p):
        try:
            for el in ET.parse(p).getroot().iter("path_local"):
                if el.text and el.text.strip():
                    return el.text.strip()
        except (OSError, ET.ParseError):
            return None
        return None

    _base_lf = _path_local_of(_baseline)
    _mine_lf = _path_local_of(_st3_infra_path)
    if _base_lf and _mine_lf and _base_lf != _mine_lf:
        errs.append(f"st{tal_id} LOG_FOLDER={_mine_lf} 与基线 st2={_base_lf} 不一致——引擎将写错误路径")
    if _mine_lf is None:
        errs.append(f"st{tal_id} infrastructure 的 path_local 解析失败")
    # 6. GW/SAT 一致性（生产关联编辑后）
    for ent in ("gw", "sat"):
        try:
            root = ET.parse(os.path.join(et2_base, ent, "infrastructure_updated.xml")).getroot()
            items = [item for term in root.iter("terminals") for item in term.findall("item")]
            tids = sorted((it.findtext("entity_id") or "").strip() for it in items)
            if str(tal_id) not in tids:
                errs.append(f"{ent} infrastructure terminals 未含 {tal_id}（关联编辑未完成或未应用）")
        except (OSError, ET.ParseError) as e:
            errs.append(f"{ent} infrastructure 解析失败: {e}")
    return not errs, errs


def gw_infra_terminal_ids(et2_base):
    """读 GW infrastructure terminals 现值（分配冲突查重用）。"""
    try:
        root = ET.parse(os.path.join(et2_base, "gw", "infrastructure_updated.xml")).getroot()
        return sorted((it.findtext("entity_id") or "").strip()
                      for term in root.iter("terminals") for it in term.findall("item"))
    except (OSError, ET.ParseError):
        return []


def config_hash_of(et2_base, tal_id):
    ident = identity_of(tal_id)
    d = os.path.join(et2_base, ident["conf_dir"])
    h = hashlib.sha256()
    for name in sorted(os.listdir(d)) if os.path.isdir(d) else []:
        if name.endswith(".xml") or name == "Makefile":
            h.update(name.encode())
            h.update(file_md5(os.path.join(d, name)).encode())
    return h.hexdigest()
