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
 * @author  Julien Bernard / Viveris Technologies
 * @author  Joaquin MUGUERZA <jmuguerza@toulouse.viveris.com>
 */

#include "Ttp.h"

#include "OpenSandFrames.h"
// fix 2026-10-30 Phase4-M0：返向多载波模式查询（统辖 carrier_id 编码与 TTP 线格式）
#include "CarrierType.h"

#include <opensand_output/Output.h>

#include <cstring>
#include <arpa/inet.h>



/// The maximum number of frames
constexpr const uint8_t NBR_MAX_FRAMES = 1;
/// The maximum number of TP per frame
constexpr const uint8_t NBR_MAX_TP = BROADCAST_TAL_ID;


std::shared_ptr<OutputLog> Ttp::ttp_log = nullptr;


Ttp::Ttp():
	DvbFrameTpl<T_DVB_TTP>()
{
}


Ttp::Ttp(group_id_t group_id, time_sf_t sf_id):
	DvbFrameTpl<T_DVB_TTP>()
{
	this->setMessageType(EmulatedMessageType::Ttp);
	this->setMessageLength(sizeof(T_DVB_TTP));
	// fix 2026-10-30 Phase4-M0：容量按最大条目尺寸（20B）预留；线上实际
	// 长度由 build() 按模式计算，legacy 模式报文长度与历史一致。
	this->setMaxSize(sizeof(T_DVB_TTP) + NBR_MAX_FRAMES * (
		sizeof(emu_frame_t) + NBR_MAX_TP * sizeof(emu_tp_ext_t)
	));
	this->frame()->ttp.ttp_info.group_id = group_id;
	this->frame()->ttp.ttp_info.superframe_count = htons(sf_id);
}


size_t Ttp::wireTpSize()
{
	// fix 2026-10-30 Phase4-M0：线上条目尺寸由返向多载波模式决定。
	// legacy（默认）= 11B 与历史逐字节一致；multicarrier = 20B 含时频扩展。
	return isReturnMulticarrierMode() ? sizeof(emu_tp_ext_t) : sizeof(emu_tp_t);
}

bool Ttp::addTimePlan(time_frame_t frame_id,
                      tal_id_t tal_id,
                      int32_t offset,
                      uint16_t assignment_count,
                      fmt_id_t fmt_id,
                      uint8_t priority,
                      uint8_t carrier_id)
{
	// fix 2026-10-30 Phase4-M0：内部统一存扩展条目；遗留路径扩展字段置 0
	// 占位（多载波模式下的真实值由 addTimePlanExt 写入）。序列化时按模式
	// 截断——legacy 模式线上字节与历史格式完全一致。
	emu_tp_ext_t tp{};

	tp.tal_id = htons(tal_id);
	tp.offset = htonl(offset);
	tp.assignment_count = htons(assignment_count);
	tp.fmt_id = fmt_id;
	tp.priority = priority;
	tp.carrier_id = carrier_id; // fix 2026-10-27 v5（uint8 无需字节序转换）
	tp.phy_carrier_id = 0;
	tp.slot_start = 0;
	tp.slot_count = 0;
	tp.sym_start = 0;
	tp.sym_count = 0;

	// create the entry for this frame id if it does not exist
	if(this->frames.find(frame_id) == this->frames.end())
	{
		time_plans_t time_plans;
		time_plans.push_back(tp);
		this->frames.insert({frame_id, time_plans});
	}
	// add the TP to the list of TP for this frame ID
	else
	{
		this->frames[frame_id].push_back(tp);
	}
	/* not compatible with simulated STs => remove if this is ok
	if(this->frames[frame_id].size() > BROADCAST_TAL_ID)
	{
		LOG(ttp_log, LEVEL_ERROR,
		    "Too many time plans for frame id %u\n", frame_id);
		this->frames[frame_id].pop_back();
		return false;
	}*/
	LOG(ttp_log, LEVEL_DEBUG,
	    "Add TP for ST%u at frame %u with offset=%u, "
	    "assignment_count=%u, fmt=%u, priority=%u, carrier=%u\n",
	    tal_id, frame_id, offset, assignment_count,
	    fmt_id, priority, carrier_id);
	return true;
}

bool Ttp::addTimePlanExt(time_frame_t frame_id,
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
                         uint16_t sym_count)
{
	// fix 2026-10-30 Phase4-M0：多载波扩展条目写入。遗留字段沿用既有字节序
	// 约定；扩展字段统一网络字节序（htons，uint8 无需转换）。
	emu_tp_ext_t tp{};

	tp.tal_id = htons(tal_id);
	tp.offset = htonl(offset);
	tp.assignment_count = htons(assignment_count);
	tp.fmt_id = fmt_id;
	tp.priority = priority;
	tp.carrier_id = carrier_id;
	tp.phy_carrier_id = phy_carrier_id;
	tp.slot_start = htons(slot_start);
	tp.slot_count = htons(slot_count);
	tp.sym_start = htons(sym_start);
	tp.sym_count = htons(sym_count);

	if(this->frames.find(frame_id) == this->frames.end())
	{
		time_plans_t time_plans;
		time_plans.push_back(tp);
		this->frames.insert({frame_id, time_plans});
	}
	else
	{
		this->frames[frame_id].push_back(tp);
	}
	LOG(ttp_log, LEVEL_DEBUG,
	    "Add TP(ext) for ST%u at frame %u with offset=%u, "
	    "assignment_count=%u, fmt=%u, priority=%u, group_carrier=%u, "
	    "phy_carrier=%u, slot=%u+%u, sym=%u+%u\n",
	    tal_id, frame_id, offset, assignment_count,
	    fmt_id, priority, carrier_id,
	    phy_carrier_id, slot_start, slot_count, sym_start, sym_count);
	return true;
}


bool Ttp::build(void)
{
	unsigned int frame_count = 0;
	time_plans_t::iterator tp_it;
	unsigned int tp_count;
	size_t ttp_length = 0;

	// fix 2026-10-30 Phase4-M0：线上条目尺寸按返向多载波模式决定。
	// legacy = 11B（仅追加 emu_tp_ext_t 的前 11 字节，与历史 emu_tp_t 线上
	// 字节逐字节一致）；multicarrier = 20B 全量扩展条目。
	const size_t tp_wire_size = wireTpSize();
	ttp_length = sizeof(T_DVB_TTP);
	// get the beginning of the frame
	for(auto&& frame_it : this->frames)
	{
		std::vector<emu_tp_ext_t> tp_list = frame_it.second;
		emu_frame_t emu_frame;

		emu_frame.frame_info.frame_number = frame_it.first;
		ttp_length += sizeof(frame_info_t);
		tp_count = 0;
		this->data.append((unsigned char *)&emu_frame, sizeof(emu_frame_t));
		// get the first TP
		for(tp_it = tp_list.begin(); tp_it != tp_list.end(); ++tp_it)
		{
			this->data.append((unsigned char *)&(*tp_it), tp_wire_size);
			ttp_length += tp_wire_size;
			tp_count++;
		}
		this->frame()->ttp.frames[frame_count].frame_info.tp_loop_count = tp_count;
		frame_count++;
	}
	this->frame()->ttp.ttp_info.frame_loop_count = frame_count;
	// update message length
	// TODO we may use getPayloadLength, this should be the same value
	this->setMessageLength(ttp_length);

	return true;
}


bool Ttp::getTp(tal_id_t tal_id, std::map<uint8_t, emu_tp_t> &tps)
{
	// fix 2026-10-30 Phase4-M0：遗留输出接口（DamaAgentRcs2 现路径）。
	// 多载波模式下仍可用——仅提取遗留字段，扩展字段经 getTpExt 读取。
	auto *out = static_cast<std::map<uint8_t, emu_tp_t> *>(nullptr);
	(void)out;
	return this->parseTp(tal_id, &tps, true);
}

bool Ttp::getTpExt(tal_id_t tal_id, std::map<uint8_t, emu_tp_ext_t> &tps)
{
	// fix 2026-10-30 Phase4-M0：多载波完整时频计划读取（含扩展字段，
	// 网络字节序还原）。单载波模式下扩展字段为 0 占位。
	return this->parseTp(tal_id, &tps, false);
}

bool Ttp::parseTp(tal_id_t tal_id, void *out_map, bool base_only)
{
	size_t length = this->getMessageLength();
	emu_ttp_t *ttp;
	const size_t tp_wire_size = wireTpSize();

	// we need this unsigned char * for arithmetical operations
	// on pointers as frame size is not constant
	unsigned char *frame_start;

	/* check that data contains DVB header, superframe_count and
	 * frame_loop_count */
	if(length < sizeof(T_DVB_TTP))
	{
		LOG(ttp_log, LEVEL_ERROR,
		    "Length is to small for a TTP\n");
		return false;
	}
	length -= sizeof(T_DVB_HDR);

	ttp = &(this->frame()->ttp);
	LOG(ttp_log, LEVEL_DEBUG,
	    "SF#%u: ttp->frame_loop_count=%u\n",
	    this->getSuperframeCount(),
	    ttp->ttp_info.frame_loop_count);

	length -= sizeof(ttp_info_t);
	frame_start = (unsigned char *)(&ttp->frames);
	for(unsigned int i = 0; i < ttp->ttp_info.frame_loop_count; i++)
	{
		emu_frame_t *emu_frame = (emu_frame_t *)frame_start;
		emu_tp_ext_t *tp;

		if(length < sizeof(frame_info_t))
		{
			LOG(ttp_log, LEVEL_ERROR,
			    "Length is too small for the frame info\n");
			return false;
		}
		if(length < sizeof(frame_info_t)
		   + emu_frame->frame_info.tp_loop_count * tp_wire_size)
		{
			LOG(ttp_log, LEVEL_ERROR,
			    "Length is too small for the given tp number "
			    "(tp_loop_count=%u, entry size=%zu, remaining=%zu)\n",
			    emu_frame->frame_info.tp_loop_count, tp_wire_size, length);
			return false;
		}
		// update length
		length -= sizeof(frame_info_t);
		LOG(ttp_log, LEVEL_DEBUG,
		    "SF#%u: frame #%u tbtp_loop_count=%u\n",
		    this->getSuperframeCount(), i,
		    emu_frame->frame_info.tp_loop_count);
		// get the first TP
		// increase from 1 * sizeof(tp)
		tp = (emu_tp_ext_t *)(&emu_frame->tp);
		for(unsigned int j = 0; j < emu_frame->frame_info.tp_loop_count; j++)
		{
			length -= tp_wire_size;
			if(ntohs(tp->tal_id) != tal_id)
			{
				LOG(ttp_log, LEVEL_DEBUG,
				    "SF#%u: TP for ST%u ignored\n",
				    this->getSuperframeCount(),
				    ntohs(tp->tal_id));
				tp = (emu_tp_ext_t *)((unsigned char *)tp + tp_wire_size);
				continue;
			}
			// 遗留字段字节序还原（与历史 getTp 行为一致）
			tp->offset = ntohl(tp->offset);
			tp->assignment_count = ntohs(tp->assignment_count);
			if(base_only)
			{
				emu_tp_t base;
				base.tal_id = tp->tal_id;
				base.offset = tp->offset;
				base.assignment_count = tp->assignment_count;
				base.fmt_id = tp->fmt_id;
				base.priority = tp->priority;
				base.carrier_id = tp->carrier_id;
				auto *tps = static_cast<std::map<uint8_t, emu_tp_t> *>(out_map);
				(*tps)[emu_frame->frame_info.frame_number] = base;
			}
			else
			{
				// 扩展字段网络字节序还原（uint8 无需转换）
				tp->slot_start = ntohs(tp->slot_start);
				tp->slot_count = ntohs(tp->slot_count);
				tp->sym_start = ntohs(tp->sym_start);
				tp->sym_count = ntohs(tp->sym_count);
				auto *tps = static_cast<std::map<uint8_t, emu_tp_ext_t> *>(out_map);
				(*tps)[emu_frame->frame_info.frame_number] = *tp;
			}
			LOG(ttp_log, LEVEL_DEBUG,
			    "SF#%u: frame#%u tbtp#%u: tal_id:%u, "
			    "offset:%u, assignment_count:%u, "
			    "fmt_id:%u priority:%u carrier(group):%u "
			    "phy_carrier:%u slot:%u+%u sym:%u+%u\n",
			    this->getSuperframeCount(), i, j,
			    tal_id, tp->offset, tp->assignment_count,
			    tp->fmt_id, tp->priority, tp->carrier_id,
			    tp->phy_carrier_id, tp->slot_start, tp->slot_count,
			    tp->sym_start, tp->sym_count);
			// increase from 1 * sizeof(tp), we do not need to
			// use an unsigned char * for arithmetic operation here
			tp = (emu_tp_ext_t *)((unsigned char *)tp + tp_wire_size);
		}
		// go to next frame
		frame_start = frame_start + sizeof(frame_info_t)
		              + emu_frame->frame_info.tp_loop_count * tp_wire_size;
	}

	// fix 2026-10-30 Phase4-M0：精确长度校验（明确的长度机制）——
	// 报文长度必须与结构精确吻合。长度不符即拒绝并报错，可检出：
	//  - GW 与 ST 的 return_multicarrier_mode 配置不一致（错配）
	//  - 报文截断/损伤
	// legacy 正常报文此处余量恒为 0（build() 按结构精确计数）。
	if(length != 0)
	{
		LOG(ttp_log, LEVEL_ERROR,
		    "TTP length mismatch: %zu bytes remaining after parsing "
		    "(expected exact fit, tp entry size=%zu, mode=%s) — "
		    "check return_multicarrier_mode consistency on both ends\n",
		    length, tp_wire_size,
		    isReturnMulticarrierMode() ? "multicarrier" : "legacy");
		return false;
	}

	return true;
}
