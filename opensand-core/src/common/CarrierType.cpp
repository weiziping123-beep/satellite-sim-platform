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
 * @file CarrierType.cpp
 * @brief Types and utilities to deal with sat carrier ids
 * @author Mathias Ettinger <mathias.ettinger@viveris.fr>
 */


#include "CarrierType.h"


// fix 2026-10-30 Phase4-M0：进程级返向多载波模式（由配置加载时
// setReturnMulticarrierMode 设定；默认 false = legacy 单载波，通道 ID 与 TTP
// 线格式均与历史逐字节一致）。统辖 carrier_id 编码与 TTP 线格式两处行为。
static bool g_return_multicarrier_mode = false;


void setReturnMulticarrierMode(bool enabled)
{
	g_return_multicarrier_mode = enabled;
}


bool isReturnMulticarrierMode()
{
	return g_return_multicarrier_mode;
}


uint16_t encodeCarrierId(uint16_t gw_id, CarrierType type, uint8_t phy_idx)
{
	const uint8_t type_value = to_underlying(type);
	if (g_return_multicarrier_mode)
	{
		// 多载波编码：type*10 + phy，值域 0~99（uint8 安全）
		// 通道集合按 spot 独立，无需 gw 分量
		return static_cast<uint16_t>(type_value) * 10 + phy_idx;
	}
	// legacy 编码：gw_id*10 + type（与历史值一致）
	return gw_id * 10 + type_value;
}


CarrierType extractCarrierType(uint16_t carrier_id)
{
	uint8_t id;
	if (g_return_multicarrier_mode)
	{
		// 多载波：type = id / 10（历史裸 %10 判定的替代实现之一）
		id = (carrier_id / 10) % 10;
	}
	else
	{
		// legacy：type = id % 10（历史行为）
		id = carrier_id % 10;
	}
	return to_enum<CarrierType>(id);
}


uint8_t extractCarrierPhyIdx(uint16_t carrier_id)
{
	if (g_return_multicarrier_mode)
	{
		return carrier_id % 10;
	}
	return 0;
}


uint16_t toOutputCarrierId(uint16_t carrier_id)
{
	if (g_return_multicarrier_mode)
	{
		// 多载波：IN→OUT 映射 +10（type 段 +1）
		return carrier_id + 10;
	}
	// legacy：IN→OUT 映射 +1（历史 BlockSatDispatcher.cpp 硬编码行为）
	return carrier_id + 1;
}


bool isControlCarrier(CarrierType c)
{
	switch (c)
	{
		case CarrierType::LOGON_IN:
		case CarrierType::LOGON_OUT:
		case CarrierType::CTRL_IN_ST:
		case CarrierType::CTRL_OUT_GW:
		case CarrierType::CTRL_IN_GW:
		case CarrierType::CTRL_OUT_ST:
			return true;
		default:
			return false;
	}
}


bool isDataCarrier(CarrierType c)
{
	switch (c)
	{
		case CarrierType::DATA_IN_ST:
		case CarrierType::DATA_OUT_GW:
		case CarrierType::DATA_IN_GW:
		case CarrierType::DATA_OUT_ST:
			return true;
		default:
			return false;
	}
}


bool isInputCarrier(CarrierType c)
{
	switch (c)
	{
		case CarrierType::LOGON_IN:
		case CarrierType::CTRL_IN_ST:
		case CarrierType::CTRL_IN_GW:
		case CarrierType::DATA_IN_ST:
		case CarrierType::DATA_IN_GW:
			return true;
		default:
			return false;
	}
}


bool isOutputCarrier(CarrierType c)
{
	switch (c)
	{
		case CarrierType::LOGON_OUT:
		case CarrierType::CTRL_OUT_GW:
		case CarrierType::CTRL_OUT_ST:
		case CarrierType::DATA_OUT_GW:
		case CarrierType::DATA_OUT_ST:
			return true;
		default:
			return false;
	}
}


bool isTerminalCarrier(CarrierType c)
{
	switch (c)
	{
		case CarrierType::LOGON_IN:
		case CarrierType::CTRL_IN_ST:
		case CarrierType::CTRL_OUT_ST:
		case CarrierType::DATA_IN_ST:
		case CarrierType::DATA_OUT_ST:
			return true;
		default:
			return false;
	}
}


bool isGatewayCarrier(CarrierType c)
{
	switch (c)
	{
		case CarrierType::LOGON_OUT:
		case CarrierType::CTRL_OUT_GW:
		case CarrierType::CTRL_IN_GW:
		case CarrierType::DATA_OUT_GW:
		case CarrierType::DATA_IN_GW:
			return true;
		default:
			return false;
	}
}
