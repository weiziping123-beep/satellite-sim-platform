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
 * @file CarrierType.h
 * @brief Types and utilities to deal with sat carrier ids
 * @author Mathias Ettinger <mathias.ettinger@viveris.fr>
 */


#ifndef CARRIER_TYPE_H
#define CARRIER_TYPE_H


#include "OpenSandCore.h"


enum class CarrierType : uint8_t
{
	LOGON_IN,
	LOGON_OUT,
	CTRL_IN_ST,
	CTRL_OUT_GW,
	CTRL_IN_GW,
	CTRL_OUT_ST,
	DATA_IN_ST,
	DATA_OUT_GW,
	DATA_IN_GW,
	DATA_OUT_ST
};


/**
 * fix 2026-10-30 Phase4-M0：统一 carrier_id（仿真传输通道标识）编解码函数。
 *
 * 背景：历史上 carrier_id 由两处隐式编码/解码：
 *   - 生产侧 OpenSandModelConf.cpp 使用 operator+(gw_id*10, CarrierType)
 *   - 消费侧 CarrierType.cpp 使用裸 %10
 * 多物理载波（Phase4）需要在通道标识中携带物理载波索引，且必须保持单载波
 * 模式下通道 ID 与历史值完全一致。自本改动起，所有编码和解码统一使用
 * 下列明确函数，禁止隐式算术（operator+ 已删除）。
 *
 * 编码规则（模式由 setCarrierIdMulticarrier 全局设定，配置加载时调用）：
 *   - 单载波（legacy，默认）：carrier_id = gw_id * 10 + type
 *     ——与历史值逐字节一致；extractCarrierPhyIdx 恒返回 0。
 *   - 多载波（multicarrier）：carrier_id = type * 10 + phy_idx
 *     ——通道集合按 spot 独立，无需 gw 分量；phy_idx < 10；值域 0~99，
 *       在 DvbFrame::carrier_id(uint8) 安全范围内。
 *
 * 注意：carrier_id 是仿真传输通道路由标识（sat_carrier UDP 通道选择），
 * 不是物理射频载波标识；物理载波标识见 emu_tp_ext_t.phy_carrier_id。
 * 两种标识不得混用。
 */

/// 返向多载波模式开关（进程级全局，配置加载时调用一次；默认 false=legacy）
///
/// 该开关统辖两处线为/编码行为：
///  1. carrier_id 通道编码（legacy: gw_id*10+type / multicarrier: type*10+phy）
///  2. TTP 线格式（legacy: emu_tp_t 11B 条目 / multicarrier: emu_tp_ext_t 20B 条目）
/// 两者由同一配置项 return_multicarrier_mode 驱动，保持一致。
void setReturnMulticarrierMode(bool enabled);

/// 查询返向多载波模式（见 setReturnMulticarrierMode）
bool isReturnMulticarrierMode();

/**
 * @brief 统一 carrier_id 编码函数
 *
 * @param gw_id    网关 ID（legacy 编码需要；多载波编码忽略）
 * @param type     通道类型
 * @param phy_idx  物理载波索引（仅多载波编码使用，默认 0）
 * @return         通道标识（uint8 安全值域）
 */
uint16_t encodeCarrierId(uint16_t gw_id, CarrierType type, uint8_t phy_idx = 0);

/**
 * @brief 从任一编码中解出通道类型（替代历史裸 %10）
 */
CarrierType extractCarrierType(uint16_t carrier_id);

/**
 * @brief 从 carrier_id 解出物理载波索引（legacy 编码恒为 0）
 */
uint8_t extractCarrierPhyIdx(uint16_t carrier_id);

/**
 * @brief 输入通道 → 对应输出通道（SAT 透明转发的 IN→OUT 映射）
 *
 * 历史：BlockSatDispatcher.cpp 硬编码 carrier_id + 1。多载波编码下
 * IN→OUT 映射为 +10。此函数统一两种模式。
 */
uint16_t toOutputCarrierId(uint16_t carrier_id);

bool isDataCarrier(CarrierType c);
bool isControlCarrier(CarrierType c);
bool isInputCarrier(CarrierType c);
bool isOutputCarrier(CarrierType c);
bool isTerminalCarrier(CarrierType c);
bool isGatewayCarrier(CarrierType c);


#endif /* CARRIER_TYPE_H */
