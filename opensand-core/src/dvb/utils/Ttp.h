/*
 *
 * OpenSAND is an emulation testbed aiming to represent in a cost effective way a
 * satellite telecommunication system for research and engineering activities.
 *
 *
 * Copyright © 2019 TAS
 * Copyright © 2019 CNES
 *
 *
 * This file is part of the OpenSAND testbed.
 *
 *
 * OpenSAND is free software : you can redistribute it and/or modify it under the
 * terms of the GNU General Public License as published by the Free Software
 * Foundation, either version 3 of the License, or (at your option) any later
 * version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY, without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE. See the GNU General Public License for more
 * details.
 *
 * You should have received a copy of the GNU General Public License along with
 * this program. If not, see http://www.gnu.org/licenses/.
 *
 */

/**
 * @file    Ttp.h
 * @brief   Generic TTP (Timeslot Time Plan)
 * @author  Audric Schiltknecht / Viveris Technologies
 * @author  Julien Bernard / Viveris Technologies
 */

#ifndef _TTP_H_
#define _TTP_H_

#include "OpenSandCore.h"
#include "OpenSandFrames.h"
#include "DvbFrame.h"

#include <opensand_output/OutputLog.h>

#include <map>
#include <vector>
#include <stdint.h>
#include <stddef.h>


/** The information related to TTP */
typedef struct
{
	group_id_t group_id;       ///< The group ID 
	uint16_t superframe_count; ///< Superframe count to wich the TP applies
	// TODO we don't do one less
	uint8_t frame_loop_count;  ///< One less than the number of superframe
} __attribute__((packed)) ttp_info_t;

/** The information related to frame */
typedef struct
{
	uint8_t frame_number;            ///< The frame number within the superframe
	// TODO we don't do one less
	uint16_t tp_loop_count;          ///< one less than the number of the frame
	                                 //   TP entry loops that follow
	                                 //   nbr max loop = nbr max of terminals
} __attribute__((packed)) frame_info_t;

/** The emulated Time Plan */
typedef struct
{
	tal_id_t tal_id;   ///> The terminal ID (logon_id)
	                   //   size 5 for physical ST, 5->max for simulated ST requests
	int32_t offset;    ///> The offset in the superframe (start_slot for RCS)
	// TODO we don't do one less
	// TODO uint8_t in standard and we should build more than one TTP per ST
	uint16_t assignment_count; ///> one less than the number of timeslots assigned
	                           //   in the block (for RCS)
	uint8_t fmt_id;    ///> The ID for FMT (MODCOD ID)
	uint8_t priority;  ///> The traffic priority (no used in RCS)
	// fix 2026-10-27 v5：DAMA 载波（波形组/容量池）ID——GW 调度器为该 TP 分配资源的
	// 载波组标识。注意：仿真器返向实发走单一仿真传输通道（infrastructure data_in_st），
	// 此 ID 为 GW 侧资源记账概念，非物理射频载波号；贯穿调度→TTP→ST 解析链。
	uint8_t carrier_id; ///> The DAMA carrier group ID the allocation belongs to
} __attribute__((packed)) emu_tp_t;

/*
 * fix 2026-10-30 Phase4-M0：多载波 TTP 扩展条目（emu_tp_ext_t）。
 *
 * 线格式机制（明确的长度机制，不占用遗留字节）：
 *  - 单载波模式（return_multicarrier_mode=false，默认）：线上条目为 emu_tp_t
 *    （11 字节），TTP 报文字节内容与长度与历史格式逐字节一致（零变化）。
 *  - 多载波模式（true）：线上条目为 emu_tp_ext_t（20 字节）= emu_tp_t 全部字段
 *    （偏移 0~10 不变）+ 9 字节扩展尾部。
 *  - GW 与 ST 读取同一 topology 配置（advanced_settings/return_multicarrier_mode），
 *    两端模式一致；getTp 以「报文长度必须与结构精确吻合」作防错校验：任何
 *    长度不符即拒绝并报错（可检出两端模式错配/报文损伤场景）。
 *  - 扩展字段全部使用网络字节序（htons）；遗留字段维持既有字节序约定
 *    （tal_id/offset/assignment_count/superframe_count 为网络序；group_id 与
 *    loop 计数字段为宿主序——历史即如此，为保持字节兼容不改）。
 *
 * 扩展字段语义（MA1 起 GW 调度器填入真实时频计划值；M0 阶段为 0 占位）：
 *  - phy_carrier_id：物理载波标识（与波形组 ID carrier_id 相互独立，不得混用）
 *  - slot_start / slot_count：超帧内时隙区间（起始时隙号/时隙数量）
 *  - sym_start / sym_count：帧内起始符号与持续符号数
 */
typedef struct
{
	/* ---- 遗留字段（偏移 0~10，与 emu_tp_t 逐字节一致） ---- */
	tal_id_t tal_id;
	int32_t offset;
	uint16_t assignment_count;
	uint8_t fmt_id;
	uint8_t priority;
	uint8_t carrier_id;      ///< 波形组/容量池 ID（v5 语义保留，非物理载波）
	/* ---- 多载波扩展（网络字节序） ---- */
	uint8_t  phy_carrier_id; ///< 物理载波标识（≠波形组 ID；0xFF = 无效/未分配）
	uint16_t slot_start;     ///< 起始时隙
	uint16_t slot_count;     ///< 时隙数量
	uint16_t sym_start;      ///< 帧内起始符号
	uint16_t sym_count;      ///< 持续符号数
} __attribute__((packed)) emu_tp_ext_t;

/* 线格式契约静态断言（编译期把关双端布局一致性） */
static_assert(sizeof(emu_tp_t) == 11,
              "Phase4-M0: emu_tp_t must stay 11 bytes (legacy wire compat)");
static_assert(sizeof(emu_tp_ext_t) == 20,
              "Phase4-M0: emu_tp_ext_t must be 20 bytes (11 legacy + 9 ext)");
static_assert(offsetof(emu_tp_ext_t, phy_carrier_id) == 11,
              "Phase4-M0: extension must append after the legacy fields");

/** The emulated frame */
typedef struct
{
	frame_info_t frame_info;  ///< the frame specific content
	emu_tp_t tp[0];           ///< The first Time Plans in the frame
	                          //   max nbr of terminals = broadcast tal_id
} __attribute__((packed)) emu_frame_t;

/** The emulated TTP field */
typedef struct
{
	ttp_info_t ttp_info;    ///< The TTP specific content
	emu_frame_t frames[0];  ///< The first frames in the superframe
} __attribute__((packed)) emu_ttp_t;

/**
 * Time Burst Time plan, essentially A basic DVB Header
 * followed by an array descriptor of frame structures
 */
typedef struct
{
	T_DVB_HDR hdr;  ///< Basic DVB Header
	emu_ttp_t ttp;  ///< The emulated TTP
} __attribute__((packed)) T_DVB_TTP;


class Ttp: public DvbFrameTpl<T_DVB_TTP>
{
public:
	/**
	 * @brief Terminal Time Plan contructor
	 */
	Ttp();

	/**
	 * @brief Terminal Time Plan contructor
	 *
	 * @param group_id  The group ID
	 * @param sf_id     The superframe ID
	 */
	Ttp(group_id_t group_id, time_sf_t sf_id);


	~Ttp() {};

	/**
	 * @brief Add the new Time Plan entry
	 *
	 * @param frame_id         The frame ID
	 * @param tal_id           The terminal ID
	 * @param offset           The offset in the superframe
	 * @param assignment_count The number of assigned timeslots - 1
	 * @param fmt_id           The ID for FMT
	 * @param priority         The reaffic priority for this TP
	 *
	 * @return true on success, false othertwise
	 */
	bool addTimePlan(time_frame_t frame_id,
	                 tal_id_t tal_id,
	                 int32_t offset,
	                 uint16_t assignment_count,
	                 fmt_id_t fmt_id,
	                 uint8_t priority,
	                 uint8_t carrier_id);

	/**
	 * @brief Add the new Time Plan entry with physical-carrier time-frequency plan
	 *
	 * fix 2026-10-30 Phase4-M0/MA1：多载波扩展条目写入接口。扩展字段以网络
	 * 字节序序列化；仅多载波模式下线上生效（单载波模式下扩展字段不上线，
	 * 线上行为与 addTimePlan 完全一致）。
	 *
	 * @param frame_id         The frame ID
	 * @param tal_id           The terminal ID
	 * @param offset           The offset in the superframe
	 * @param assignment_count The number of assigned timeslots - 1
	 * @param fmt_id           The ID for FMT
	 * @param priority         The reaffic priority for this TP
	 * @param carrier_id       The DAMA carrier group ID (v5 semantics)
	 * @param phy_carrier_id   The physical carrier ID (independent of group ID)
	 * @param slot_start       The start slot in the superframe
	 * @param slot_count       The number of slots
	 * @param sym_start        The start symbol offset in the frame
	 * @param sym_count        The number of symbols
	 *
	 * @return true on success, false othertwise
	 */
	bool addTimePlanExt(time_frame_t frame_id,
	                    tal_id_t tal_id,
	                    int32_t offset,
	                    uint16_t assignment_count,
	                    fmt_id_t fmt_id,
	                    uint8_t priority,
	                    uint8_t carrier_id,
	                    uint8_t phy_carrier_id,
	                    uint16_t slot_start,
	                    uint16_t slot_count,
	                    uint16_t sym_start,
	                    uint16_t sym_count);

	/**
	 * @brief Clean the internal frames
	 */
	void reset();

	/**
	 * @brief Build the TTP
	 *
	 * @return true on success, false othertwise
	 */
	bool build(void);

	/**
	 * @brief Get the Time Plan for a terminal
	 *
	 * @param tal_id The terminal ID for which we want the TP
	 * @param tp     The Time Plans per superframe id
	 *
	 * @return true if a TP is found, false otherwise
	 */
	bool getTp(tal_id_t tal_id, std::map<uint8_t, emu_tp_t> &tps);

	/**
	 * @brief Get the extended Time Plan for a terminal (multicarrier mode)
	 *
	 * fix 2026-10-30 Phase4-M0：多载波模式下的完整时频计划读取（含扩展字段，
	 * 网络字节序已在内部还原为宿主序）。单载波模式下扩展字段为 0 占位值。
	 *
	 * @param tal_id The terminal ID for which we want the TP
	 * @param tps    The extended Time Plans per frame id
	 *
	 * @return true if a TP is found, false otherwise
	 */
	bool getTpExt(tal_id_t tal_id, std::map<uint8_t, emu_tp_ext_t> &tps);

	/**
	 * @brief  Get the group Id
	 *
	 * @return the group ID
	 */
	group_id_t getGroupId() const
	{
		return this->frame()->ttp.ttp_info.group_id;
	};

	/**
	 * @brief  Get the superframe count to which the TP applies
	 *
	 * @return the superframe count
	 */
	time_sf_t getSuperframeCount() const
	{
		return ntohs(this->frame()->ttp.ttp_info.superframe_count);
	};

	/// The log for TTP
	static std::shared_ptr<OutputLog> ttp_log;

private:
	/// A list of time plans
	/// fix 2026-10-30 Phase4-M0：内部统一存扩展条目（遗留路径扩展字段置 0）；
	/// 上线时按模式截断为 11B（legacy）或全量 20B（multicarrier）。
	typedef std::vector<emu_tp_ext_t> time_plans_t;
	/// The list of frames and their TP
	typedef std::map<uint8_t, time_plans_t> frames_t;

	/// The frames, completed each time we add a TP
	frames_t frames;

	/// 按当前返向多载波模式返回线上 TP 条目尺寸（11 或 20 字节）
	static size_t wireTpSize();

	/// 共享解析核心（getTp/getTpExt 复用）：按模式步进、精确长度校验、
	/// 扩展字段网络字节序还原。out_map 为对应的 std::map 指针。
	bool parseTp(tal_id_t tal_id, void *out_map, bool base_only);
};


#endif
