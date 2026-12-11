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
 * ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS
 * FOR A PARTICULAR PURPOSE. See the GNU General Public License for more
 * details.
 *
 * You should have received a copy of the GNU General Public License along with
 * this program. If not, see http://www.gnu.org/licenses/.
 *
 */

/**
 * @file    PhyCarrier.h
 * @brief   Physical return carrier resource model (Phase4-MA1)
 * @author  Phase4 MF-TDMA architecture implementation
 *
 * fix 2026-10-31 Phase4-MA1：返向物理载波资源对象。
 *
 * 每个 PhyCarrier 实例对应 topology return_band 的一个 DAMA 载波项
 * （独立频率/带宽/符号率/波形集合），并维护每超帧的时隙分配计划
 * （CarrierFramePlan 职责融合于此对象，按超帧周期 resetPlan/allocateSlots）。
 *
 * 与既有概念的关系（红线）：
 *  - CarriersGroup（v5 波形组/容量池）：GW 侧容量记账与组选择决策的输入，
 *    组 ID 语义保留在 emu_tp_t.carrier_id；PhyCarrier 是物理承载层，
 *    phy_carrier_id 为独立标识（emu_tp_ext_t.phy_carrier_id），两者不得混用。
 *  - DvbFrame.carrier_id：sat_carrier UDP 通道路由标识（仿真传输层），
 *    由 encodeCarrierId(type, phy) 从物理载波索引推导，非物理载波标识本身。
 *
 * 时频资源核算：
 *  - sym_per_frame = symbol_rate × frame_duration（每超帧/帧可用符号数）
 *  - slots_per_frame = sym_per_frame / burst_length_sym（固定突发符号长）
 *  - allocateSlots：first-fit 游标分配 + 容量上限截断（超分配防护）
 *  - 计划记录 (slot_start, slot_count, tal_id) 用于对账与冲突验证输出
 */

#ifndef _PHY_CARRIER_H_
#define _PHY_CARRIER_H_

#include "OpenSandCore.h"

#include <cstdint>
#include <vector>
#include <tuple>


/// 一条时隙分配记录（对账/验证输出用）
typedef struct
{
	tal_id_t tal_id;        ///< 分配给的终端
	uint16_t slot_start;    ///< 起始时隙
	uint16_t slot_count;    ///< 时隙数量
	fmt_id_t fmt_id;        ///< 实际使用的波形（clamp 后）
	vol_kb_t allocation_kb; ///< 该分配承载的 KB 量（截断后）
} phy_slot_allocation_t;


class PhyCarrier
{
public:
	/**
	 * @brief 构造物理载波资源对象
	 *
	 * @param phy_id          物理载波标识（return_band DAMA 载波序号）
	 * @param bandwidth_khz   载波带宽（kHz）
	 * @param symbol_rate     符号速率（sym/s）
	 * @param fmt_ids         支持的波形/MODCOD 集合（升序）
	 * @param burst_length_sym 单时隙（突发）符号长度
	 * @param frame_duration  返向帧/超帧时长（µs）
	 */
	PhyCarrier(uint8_t phy_id,
	           freq_khz_t bandwidth_khz,
	           rate_symps_t symbol_rate,
	           const std::vector<fmt_id_t> &fmt_ids,
	           vol_sym_t burst_length_sym,
	           time_us_t frame_duration);

	~PhyCarrier() = default;

	/// 物理载波标识
	uint8_t getPhyId() const { return this->phy_id; };

	/// 载波带宽（kHz）
	freq_khz_t getBandwidthKhz() const { return this->bandwidth_khz; };

	/// 符号速率（sym/s）
	rate_symps_t getSymbolRateSymps() const { return this->symbol_rate; };

	/// 支持的波形集合（升序）
	const std::vector<fmt_id_t> &getFmtIds() const { return this->fmt_ids; };

	/// 该载波支持的最高波形 ID
	fmt_id_t getMaxFmtId() const { return this->fmt_ids.back(); };

	/// 波形是否被该载波支持（低于集合上限的更鲁棒 MODCOD 视为可行）
	bool supportsFmt(fmt_id_t fmt_id) const;

	/**
	 * @brief 将波形截断到载波支持域
	 *
	 * 高于集合上限 → 取集合上限（载波无法承载更高效率波形）；
	 * 低于集合下限 → 保留原值（更鲁棒的 MODCOD 总是物理可行的）。
	 */
	fmt_id_t clampFmt(fmt_id_t fmt_id) const;

	/// 每帧（超帧）可用符号数
	vol_sym_t getSymPerFrame() const { return this->sym_per_frame; };

	/// 每帧（超帧）时隙总数
	uint16_t getSlotsPerFrame() const { return this->slots_per_frame; };

	/// 单时隙符号长度
	vol_sym_t getBurstLengthSym() const { return this->burst_length_sym; };

	// ---------- 每超帧时隙计划（CarrierFramePlan 职责） ----------

	/// 超帧开始：清零计划与分配游标（每超帧独立核算）
	void resetPlan();

	/// 本超帧已分配符号数
	vol_sym_t getAllocatedSym() const;

	/// 本超帧已分配时隙数
	uint16_t getAllocatedSlots() const;

	/**
	 * @brief first-fit 时隙分配（容量上限防护）
	 *
	 * 从当前游标分配连续时隙区间；容量不足时截断 slot_count 并返回实际值。
	 * 返回 slot_start（容量为零时返回当前游标且 actual_count=0，调用方跳过）。
	 * 单线程顺序调用（GW 调度器内），天然无并发冲突；显式记录用于对账。
	 */
	uint16_t allocateSlots(uint16_t slot_count,
	                       uint16_t &actual_count);

	/// 记录一条分配（allocateSlots 后由调用方登记终端/波形/KB 供对账）
	void recordAllocation(tal_id_t tal_id, uint16_t slot_start,
	                      uint16_t slot_count, fmt_id_t fmt_id,
	                      vol_kb_t allocation_kb);

	/// 本超帧分配计划（对账/验证输出）
	const std::vector<phy_slot_allocation_t> &getPlan() const { return this->plan; };

	/// 本超帧是否存在分配重叠（自检；正常流程恒 false——游标单调）
	bool hasOverlappingAllocation() const;

private:
	/// 物理载波标识
	uint8_t phy_id;
	/// 载波带宽（kHz）
	freq_khz_t bandwidth_khz;
	/// 符号速率（sym/s）
	rate_symps_t symbol_rate;
	/// 支持的波形集合（升序）
	std::vector<fmt_id_t> fmt_ids;
	/// 单时隙符号长度
	vol_sym_t burst_length_sym;
	/// 每帧符号数
	vol_sym_t sym_per_frame;
	/// 每帧时隙总数
	uint16_t slots_per_frame;
	/// 本超帧分配游标（下一空闲时隙）
	uint16_t slot_cursor;
	/// 本超帧分配计划
	std::vector<phy_slot_allocation_t> plan;
};


#endif // _PHY_CARRIER_H_
