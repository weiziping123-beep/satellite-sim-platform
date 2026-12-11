/*
 *
 *
 * OpenSAND is an emulation testbed aiming to represent in a cost effective way a
 * satellite telecommunication system for research and engineering activities.
 *
 *
 * Copyright © 2019 TAS
 *
 *
 * This file is part of the OpenSAND testbed.
 *
 *
 * OpenSAND is free software : you can redistribute it and/or modify it under
 * the terms of the GNU Lesser General Public License as published by the Free
 * Software Foundation, either version 3 of the License, or (at your option)
 * any later version.
 *
 * This program is distributed in the hope that it will be useful, but WITHOUT
 * ANY WARRANTY, without even the implied warranty of MERCHANTABILITY or
 * FITNESS FOR A PARTICULAR PURPOSE. See the GNU Lesser General Public License
 * for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with this program. If not, see http://www.gnu.org/licenses/.
 *
 */

/*
 * @file DamaCtrlRcs2.h
 * @brief This library defines DAMA controller interfaces.
 * @author satip6 (Eddy Fromentin)
 * @author Aurelien DELRIEU <adelrieu@toulouse.viveris.com>
 */

#ifndef _DAMA_CONTROLLER_RCS2_H_
#define _DAMA_CONTROLLER_RCS2_H_

#include "DamaCtrl.h"
// fix 2026-10-31 Phase4-MA1：返向物理载波资源对象（多载波模式）
#include "PhyCarrier.h"
// fix 2026-11-07 LoadAwareCarrier：载波选择策略接口（策略模式；
// 具体策略类在 .cpp 内按需 include，本头仅依赖抽象接口）
#include "CarrierSelectionStrategy.h"
#include "FmtDefinitionTable.h"
#include "TerminalContextDamaRcs.h"
#include "UnitConverter.h"

#include <opensand_output/Output.h>

#include <stdio.h>
#include <math.h>
#include <map>


/**
 * @class DamaCtrlRcs2
 * @brief Define methods to process DAMA request in the NCC
 */
class DamaCtrlRcs2: public DamaCtrl
{
public:
	DamaCtrlRcs2(spot_id_t spot);

	/**
	 * @brief  Initializes internal data structure according to configuration file
	 *
	 * @return  true on success, false otherwise
	 */
	virtual bool init();

	// Process DVB frames
	bool hereIsSAC(Rt::Ptr<Sac> sac) override;

	// Build allocation table
	bool buildTTP(Ttp &ttp) override;

	// Apply a PEP command
	virtual bool applyPepCommand(std::unique_ptr<PepRequest> request);
	
	// Update the required FMTs
	virtual void updateRequiredFmts();

	// Update wave forms
	virtual bool updateWaveForms();

protected:
	std::unique_ptr<UnitConverter> converter;

	// fix 2026-10-31 Phase4-MA1：返向物理载波资源（仅多载波模式非空）。
	// index 即 phy_carrier_id（return_band DAMA 载波序号）。每超帧 buildTTP
	// 开始时 resetPlan，first-fit 分配 + 容量截断，计划记录用于对账。
	std::vector<std::unique_ptr<PhyCarrier>> phy_carriers;

	/// fix 2026-10-31 Phase4-MA1：静态终端-物理载波绑定表（配置驱动，缺省 phy 0）
	std::map<tal_id_t, uint8_t> static_carrier_binding;

	// fix 2026-11-01 Phase4-MB：动态载波选择（组跟随映射）状态。
	// 开关（advanced_settings/dynamic_carrier_selection，默认 false）：
	// true 时物理载波跟随 v5 波形组决策（updateWaveForms 每超帧指派，
	// confirm_sf/dwell_sf 防抖继承 v5，不重复实现状态机）；false 时静态绑定。
	// group_to_phy：v5 载波组 ID → 物理载波 ID 映射（按 fmt 集合匹配构建，
	// 首次 buildTtpMulticarrier 时建立——届时 categories 已填充且 v5 策略
	// 参数已注入）。映射未命中的组回退静态绑定（再缺省 phy 0）。
	bool dynamic_carrier_selection{false};
	std::map<unsigned int, uint8_t> group_to_phy;
	/// 映射构建只尝试一次（空匹配为配置错误态：WARNING 一次+全员回退静态绑定，
	/// 不逐超帧重试避免刷屏）
	bool group_map_built{false};

	// ---- fix 2026-11-07 LoadAwareCarrier：载波选择策略（策略模式） ----
	// carrier_strategy 惰性构造于首个超帧 tick / 首个 logon（均晚于 initDama
	// 参数注入，参数必已就绪）。legacy_modcod = v5 上调评估逐字迁移；
	// joint_link_load = 两级联合感知（链路质量上调优先 + 等效率域负载均衡）。
	// using_joint：联合策略被请求且启动校验（02 文档 V1-V6 + 前置门）通过；
	// 校验失败 → 算法自动等价 Legacy，joint_mode_status 置原因码（不静默降级）。
	// joint_mode_status 探针码表：-2 策略构造失败、-1 未启用/不适用、0 运行中、
	// 1 位序校验失败（1a 数量/1b fmt 集合/1c 容量，明细见 ERROR 日志）、
	// 2 非多载波会话、3 物理载波数不足、4 负载数据不可用（预留）、
	// 5 与显式 static_carrier_binding 冲突、6 需 dynamic_carrier_selection=true。
	std::unique_ptr<CarrierSelectionStrategy> carrier_strategy;
	bool using_joint{false};
	bool joint_mapping_attempted{false};
	bool joint_mapping_valid{false};
	bool strategy_init_failed{false};
	int joint_mode_status{-1};
	std::shared_ptr<Probe<int>> probe_selection_strategy;
	std::shared_ptr<Probe<int>> probe_joint_status;

	/// 惰性构造载波选择策略（幂等；构造失败只记录一次并停用上调评估）
	bool ensureStrategyReady();

	/// 联合感知启动校验（只尝试一次）+ 位序双射映射构建（失败回退 Legacy）
	bool ensureJointMapping();

	/// 每超帧负载观测：S_j = phy 上一超帧实分配符号 → 策略滑动窗口
	void observeJointLoads();

	/// 终端上一超帧实分配符号（phy 计划第一手记账；联合第二级迁移预算 S_term）
	vol_sym_t terminalAllocatedSymLastSf(tal_id_t tal_id);

	/// fix 2026-11-01 Phase4-MB：每终端上次分配的 phy（切换观测）
	std::map<tal_id_t, uint8_t> last_allocated_phy;
	// （fix 2026-11-02 收尾整改：原会话累计 map 成员 phy_switch_counts/
	// capacity_exhausted_counts 已删除——SAMPLE_SUM 探针改为每超帧 put
	// 增量 0/1（与 v5 carrier_switch_count 同语义），累计计数不再需要。）

	/// fix 2026-10-31 Phase4-MA1：初始化物理载波资源（多载波模式；单载波模式为空操作）
	bool initPhyCarriers();

	/// fix 2026-10-31 Phase4-MA1：多载波 buildTTP 分支（时隙计划 + 扩展 TTP 写入）
	bool buildTtpMulticarrier(Ttp &ttp);

	/// Create a terminal context
	virtual bool createTerminal(std::shared_ptr<TerminalContextDama> &terminal,
	                            tal_id_t tal_id,
	                            rate_kbps_t cra_kbps,
	                            rate_kbps_t max_rbdc_kbps,
	                            time_sf_t rbdc_timeout_sf,
	                            vol_kb_t max_vbdc_kb);

	/// Remove a terminal context
	virtual bool removeTerminal(std::shared_ptr<TerminalContextDama> &terminal);

	/// Reset all terminals allocations
	virtual bool resetTerminalsAllocations();

	 ///  Reset the capacity of carriers
	virtual bool resetCarriersCapacity();

	/**
	 * @brief  Generate a probe for Gw capacity
	 *
	 * @param name            the probe name
	 * @return                the probe
	 */
	virtual std::shared_ptr<Probe<int>> generateGwCapacityProbe(std::string name) const;

	/**
	 * @brief  Generate a probe for category capacity
	 *
	 * @param name            the probe name
	 * @param category_label  the category label
	 * @return                the probe
	 */
	virtual std::shared_ptr<Probe<int>> generateCategoryCapacityProbe(
		std::string category_label,
		std::string name) const;

	/**
	 * @brief  Generate a probe for carrier capacity
	 *
	 * @param name            the probe name
	 * @param category_label  the category label
	 * @param carrier_id      the carrier id
	 * @return                the probe
	 */
	virtual std::shared_ptr<Probe<int>> generateCarrierCapacityProbe(
		std::string category_label,
		unsigned int carrier_id,
		std::string name) const;
};


#endif
