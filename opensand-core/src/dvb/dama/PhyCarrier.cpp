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
 * @file    PhyCarrier.cpp
 * @brief   Physical return carrier resource model (Phase4-MA1)
 * @author  Phase4 MF-TDMA architecture implementation
 */

#include "PhyCarrier.h"

#include <algorithm>


PhyCarrier::PhyCarrier(uint8_t phy_id,
                       freq_khz_t bandwidth_khz,
                       rate_symps_t symbol_rate,
                       const std::vector<fmt_id_t> &fmt_ids,
                       vol_sym_t burst_length_sym,
                       time_us_t frame_duration):
	phy_id(phy_id),
	bandwidth_khz(bandwidth_khz),
	symbol_rate(symbol_rate),
	fmt_ids(fmt_ids),
	burst_length_sym(burst_length_sym),
	sym_per_frame(0),
	slots_per_frame(0),
	slot_cursor(0)
{
	if (!this->fmt_ids.empty())
	{
		std::sort(this->fmt_ids.begin(), this->fmt_ids.end());
	}
	// 每帧符号数 = 符号速率 × 帧时长（µs → s；time_us_t 为 chrono microseconds）
	this->sym_per_frame = static_cast<vol_sym_t>(
	    (static_cast<double>(symbol_rate) * static_cast<double>(frame_duration.count())) / 1000000.0);
	// 时隙总数 = 符号数 / 单时隙符号长（向下取整，尾数不可用）
	if (this->burst_length_sym > 0)
	{
		this->slots_per_frame = static_cast<uint16_t>(this->sym_per_frame / this->burst_length_sym);
	}
}


bool PhyCarrier::supportsFmt(fmt_id_t fmt_id) const
{
	// 高于集合上限：载波无法承载（效率波形不支持）
	if (fmt_id > this->getMaxFmtId())
	{
		return false;
	}
	// 低于集合下限：更鲁棒的 MODCOD，物理可行
	return true;
}


fmt_id_t PhyCarrier::clampFmt(fmt_id_t fmt_id) const
{
	if (this->fmt_ids.empty())
	{
		return fmt_id;
	}
	if (fmt_id > this->getMaxFmtId())
	{
		return this->getMaxFmtId();
	}
	return fmt_id;
}


void PhyCarrier::resetPlan()
{
	this->slot_cursor = 0;
	this->plan.clear();
}


vol_sym_t PhyCarrier::getAllocatedSym() const
{
	return static_cast<vol_sym_t>(this->slot_cursor) * this->burst_length_sym;
}


uint16_t PhyCarrier::getAllocatedSlots() const
{
	return this->slot_cursor;
}


uint16_t PhyCarrier::allocateSlots(uint16_t slot_count,
                                   uint16_t &actual_count)
{
	// 容量上限防护：游标 + 需求 ≤ 时隙总数，超出部分截断
	const uint32_t end = static_cast<uint32_t>(this->slot_cursor) + slot_count;
	if (end > this->slots_per_frame)
	{
		actual_count = (this->slot_cursor < this->slots_per_frame)
		               ? (this->slots_per_frame - this->slot_cursor)
		               : 0;
	}
	else
	{
		actual_count = slot_count;
	}
	const uint16_t slot_start = this->slot_cursor;
	this->slot_cursor += actual_count;
	return slot_start;
}


void PhyCarrier::recordAllocation(tal_id_t tal_id, uint16_t slot_start,
                                  uint16_t slot_count, fmt_id_t fmt_id,
                                  vol_kb_t allocation_kb)
{
	phy_slot_allocation_t rec{tal_id, slot_start, slot_count, fmt_id, allocation_kb};
	this->plan.push_back(rec);
}


bool PhyCarrier::hasOverlappingAllocation() const
{
	// 游标单调递增分配，正常流程下无重叠；显式区间校验作为自检
	for (size_t i = 0; i < this->plan.size(); i++)
	{
		for (size_t j = i + 1; j < this->plan.size(); j++)
		{
			const uint32_t a_end = static_cast<uint32_t>(this->plan[i].slot_start) + this->plan[i].slot_count;
			const uint32_t b_start = this->plan[j].slot_start;
			if (b_start < a_end)
			{
				return true;
			}
		}
	}
	return false;
}
