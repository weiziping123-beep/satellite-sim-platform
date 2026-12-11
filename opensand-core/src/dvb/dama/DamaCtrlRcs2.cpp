/*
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

/**
 * @file DamaCtrlRcs2.cpp
 * @brief This library defines a generic DAMA controller
 * @author Didier Barvaux <didier.barvaux@toulouse.viveris.com>
 * @author Aurelien DELRIEU <adelrieu@toulouse.viveris.com>
 */


#include "DamaCtrlRcs2.h"
#include "OpenSandModelConf.h"
#include "TerminalContextDamaRcs.h"
#include "CarriersGroupDama.h"
#include "UnitConverterFixedSymbolLength.h"
// fix 2026-10-31 Phase4-MA1：多载波模式查询与物理载波资源
#include "CarrierType.h"
#include "PhyCarrier.h"
// fix 2026-11-07 LoadAwareCarrier：载波选择策略实现（header-only，零构建系统变更）
#include "LegacyModcodCarrierSelection.h"
#include "JointLinkLoadCarrierSelection.h"

#include <opensand_output/Output.h>

#include <math.h>
#include <vector>
#include <set>
#include <string>
#include <algorithm>
#include <list>


/**
 * Constructor
 */
DamaCtrlRcs2::DamaCtrlRcs2(spot_id_t spot):
	DamaCtrl(spot),
	converter(nullptr)
{
}


bool DamaCtrlRcs2::init()
{
	vol_sym_t length_sym = 0;

	// Ensure parent init has been done
	if(!this->is_parent_init)
	{
		LOG(this->log_init, LEVEL_ERROR, 
		    "Parent 'init()' method must be called first.\n");
		return false;
	}
	
	if(!OpenSandModelConf::Get()->getRcs2BurstLength(length_sym))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "cannot get RCS2 burst length value");
		return false;
	}
	if(length_sym == 0)
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "invalid value '%u' value of RCS2 burst length", length_sym);
		return false;
	}
	LOG(this->log_init, LEVEL_INFO,
	    "Burst length = %u sym\n", length_sym);
	
	try
	{
		this->converter = std::make_unique<UnitConverterFixedSymbolLength>(this->frame_duration, 0, length_sym);
	}
	catch (const std::bad_alloc&)
	{
		LOG(this->log_init, LEVEL_ERROR, 
		    "Unit converter generation failed.\n");
		return false;
	}

	// fix 2026-10-31 Phase4-MA1：多载波模式下初始化返向物理载波资源对象与
	// 静态绑定表（单载波模式为空操作，不影响既有行为）。
	if (!this->initPhyCarriers())
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "failed to initialize return physical carriers\n");
		return false;
	}

	// fix 2026-11-07 LoadAwareCarrier：载波选择策略观测探针（全局 2 项，SAMPLE_LAST）。
	// Strategy：0 = legacy_modcod（缺省）、1 = joint_link_load（配置请求值——
	//   联合校验失败时仍显示请求值，真实运行状态以 Joint mode status 为准，04 文档）。
	// Joint mode status：-1 未启用/不适用、-2 策略构造失败、0 联合感知运行中、
	//   1 位序校验失败（1a 数量/1b fmt 集合/1c 容量，明细见 ERROR 日志）、
	//   2 非多载波会话、3 物理载波数不足、4 负载数据不可用（预留）、
	//   5 与显式 static_carrier_binding 冲突、6 需 dynamic_carrier_selection=true。
	//   先行占位 -1，首个超帧 tick 策略构造/校验后由 updateWaveForms 逐超帧 put。
	{
		auto output = Output::Get();
		this->probe_selection_strategy =
		    output->registerProbe<int>(this->output_prefix
		                               + "Carrier selection.Strategy",
		                               "", true, SAMPLE_LAST);
		this->probe_joint_status =
		    output->registerProbe<int>(this->output_prefix
		                               + "Carrier selection.Joint mode status",
		                               "", true, SAMPLE_LAST);
		this->probe_selection_strategy->put(-1);
		this->probe_joint_status->put(-1);
	}
	
	return true;
}

// fix 2026-10-31 Phase4-MA1：初始化返向物理载波资源。
// 仅多载波模式（return_multicarrier_mode=true）创建；单载波模式保持空集
// （后续所有多载波分支以 isReturnMulticarrierMode() 判定，legacy 路径零变化）。
bool DamaCtrlRcs2::initPhyCarriers()
{
	if (!isReturnMulticarrierMode())
	{
		return true;
	}
	auto Conf = OpenSandModelConf::Get();
	std::vector<OpenSandModelConf::return_carrier_config> cfgs;
	if (!Conf->getReturnPhyCarrierConfigs(this->spot_id, cfgs))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "cannot read return physical carrier configs for spot %u\n",
		    this->spot_id);
		return false;
	}
	if (cfgs.empty())
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "multi-carrier mode enabled but no return DAMA carrier configured\n");
		return false;
	}

	vol_sym_t burst_length_sym = 0;
	if (!Conf->getRcs2BurstLength(burst_length_sym) || burst_length_sym == 0)
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "cannot get RCS2 burst length for physical carriers\n");
		return false;
	}

	for (size_t phy = 0; phy < cfgs.size(); phy++)
	{
		this->phy_carriers.push_back(std::make_unique<PhyCarrier>(
		    static_cast<uint8_t>(phy),
		    cfgs[phy].bandwidth_khz,
		    cfgs[phy].symbol_rate_symps,
		    cfgs[phy].fmt_ids,
		    burst_length_sym,
		    this->frame_duration));
		const PhyCarrier &c = *this->phy_carriers.back();
		LOG(this->log_init, LEVEL_NOTICE,
		    "MA1: phy carrier %u: %u kHz, %u sym/s, fmt %u..%u, "
		    "%u sym/frame, %u slots/frame\n",
		    c.getPhyId(), c.getBandwidthKhz(), c.getSymbolRateSymps(),
		    c.getFmtIds().front(), c.getMaxFmtId(),
		    c.getSymPerFrame(), c.getSlotsPerFrame());
	}

	// 静态绑定表（配置驱动；未配置时为空 → 全部终端默认 phy 0）
	if (!Conf->getStaticCarrierBinding(this->static_carrier_binding))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "cannot read static carrier binding\n");
		return false;
	}
	if (this->static_carrier_binding.empty())
	{
		LOG(this->log_init, LEVEL_NOTICE,
		    "MA1: static_carrier_binding not configured, "
		    "all terminals bound to phy carrier 0\n");
	}
	else
	{
		for (auto &&b: this->static_carrier_binding)
		{
			if (b.second >= this->phy_carriers.size())
			{
				LOG(this->log_init, LEVEL_ERROR,
				    "MA1: static binding ST%u->phy%u exceeds carrier count %zu\n",
				    b.first, b.second, this->phy_carriers.size());
				return false;
			}
			LOG(this->log_init, LEVEL_NOTICE,
			    "MA1: static binding ST%u -> phy carrier %u "
			    "(%u kHz, fmt %u..%u)\n",
			    b.first, b.second,
			    this->phy_carriers[b.second]->getBandwidthKhz(),
			    this->phy_carriers[b.second]->getFmtIds().front(),
			    this->phy_carriers[b.second]->getMaxFmtId());
		}
	}
	// fix 2026-11-01 Phase4-MB：动态载波选择开关（仅多载波模式语义生效）。
		// 组→phy 映射在首次 buildTtpMulticarrier 时按 fmt 集合匹配构建
		// （届时 categories 已填充且 v5 策略参数已注入——init() 先于
		// setCarrierSwitchPolicy 被调用，故此处不打印防抖参数值）。
		this->dynamic_carrier_selection = Conf->getDynamicCarrierSelection();
		if (this->dynamic_carrier_selection)
		{
			LOG(this->log_init, LEVEL_ERROR,
			    "MB: dynamic carrier selection enabled (group-following; "
			    "static binding kept as fallback for unmapped groups)\n");
		}
	return true;
}

bool DamaCtrlRcs2::hereIsSAC(Rt::Ptr<Sac> sac)
{
	vol_kb_t request_kb;
	rate_kbps_t request_kbps;
	tal_id_t tal_id = sac->getTerminalId();
	std::vector<cr_info_t> requests = sac->getRequests();

	// Checking if the station is registered
	// if we get GW terminal ID this is for physical layer parameters
	auto terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(this->getTerminalContext(tal_id));
	if(!terminal && !OpenSandModelConf::Get()->isGw(tal_id))
	{
		LOG(this->log_sac, LEVEL_ERROR, 
		    "SF#%u: CR for an unknown st (logon_id=%u). "
		    "Discarded.\n" , this->current_superframe_sf, tal_id);
		return false;
	}

	for (auto&& cr_info: requests)
	{
		// take into account the new request
		switch(cr_info.type)
		{
			case ReturnAccessType::dama_vbdc:
				request_kb = cr_info.value;
				LOG(this->log_sac, LEVEL_INFO,
				    "SF#%u: ST%u received VBDC requests %u kb\n",
				    this->current_superframe_sf, tal_id, request_kb);
				
				request_kb = std::min(request_kb, terminal->getMaxVbdc());
				LOG(this->log_sac, LEVEL_INFO,
				    "SF#%u: ST%u updated VBDC requests %u kb (<= max VBDC %u kb)\n",
				    this->current_superframe_sf, tal_id, request_kb, terminal->getMaxVbdc());

				terminal->setRequiredVbdc(request_kb);
				this->enable_vbdc = true;

				if(tal_id > BROADCAST_TAL_ID)
				{
					this->record_event("CR st", tal_id,
					                   " cr=", request_kb,
					                   " type=", to_underlying(cr_info.type));
				}
				break;

			case ReturnAccessType::dama_rbdc:
			{
				request_kbps = cr_info.value;
				LOG(this->log_sac, LEVEL_INFO,
				    "SF#%u: ST%u received RBDC requests %u kb/s\n",
				    this->current_superframe_sf, tal_id, request_kbps);

				// remove the CRA of the RBDC request
				// the CRA is not taken into acount on ST side
				// fix 2026-10-26：CRA 减法防无符号下溢——CR < CRA 时按 0 处理。
				// 原实现 request_kbps - CRA 在 uint32 下回绕为 4294966771 级巨大值，
				// 经 min(·, rbdc_max) 截断后变为整档 rbdc_max——登录期微小控制面 CR
				// （实测 ST-1 CR=1 Kb/s、CRA=526 → 受理 12000；ST-2 CR=3 → 受理 10000）
				// 被受理为满额，即监控页"申请 1 而受理 12000"口径错位的根因。
				if(request_kbps > terminal->getRequiredCra())
				{
					request_kbps -= terminal->getRequiredCra();
				}
				else
				{
					LOG(this->log_sac, LEVEL_DEBUG,
					    "SF#%u: ST%u RBDC request %u kb/s below CRA %u kb/s, "
					    "accepted as 0 (underflow guard)\n",
					    this->current_superframe_sf, tal_id, request_kbps,
					    terminal->getRequiredCra());
					request_kbps = 0;
				}
				LOG(this->log_sac, LEVEL_INFO,
				    "SF#%u: ST%u updated RBDC requests %u kb/s (removing CRA %u kb/s)\n",
				    this->current_superframe_sf, tal_id, request_kbps, terminal->getRequiredCra());

				request_kbps = std::min(request_kbps, terminal->getMaxRbdc());
				LOG(this->log_sac, LEVEL_INFO,
				    "SF#%u: ST%u updated RBDC requests %u kb/s (<= max RBDC %u kb/s)\n",
				    this->current_superframe_sf, tal_id, request_kbps, terminal->getMaxRbdc());

				terminal->setRequiredRbdc(request_kbps);
				this->enable_rbdc = true;
				// fix 2026-10-23 v2：记录本超帧收到真实 CR——请求超时清零改按
				// 「距上次真实 CR 的超帧数」判定，免疫 credit 补偿分支对 timer 的重置
				terminal->markLastCr(this->current_superframe_sf);
				// fix 2026-10-23：逐终端 RBDC 受理请求探针（GW 侧收到 CR 处理后的值）
				auto it_req = this->probes_st_rbdc_req.find(tal_id);
				if(it_req != this->probes_st_rbdc_req.end() && it_req->second)
				{
					it_req->second->put(request_kbps);
				}
				if(tal_id > BROADCAST_TAL_ID)
				{
					this->record_event("CR st", tal_id,
					                   " cr=", request_kb,
					                   " type=", to_underlying(cr_info.type));
				}
				break;
			}

			default:
				LOG(this->log_sac, LEVEL_INFO,
				    "SF#%u: ST%u received request of unkwon type %d\n",
				    this->current_superframe_sf, tal_id, cr_info.type);
				break;
		}
	}

	return true;
}

bool DamaCtrlRcs2::buildTTP(Ttp &ttp)
{
	// fix 2026-10-31 Phase4-MA1：多载波模式走独立分支（时隙计划 + 扩展 TTP）。
	// 既有 DAMA 决策（total_allocation_kb 计算）在分支内原样保留；
	// 单载波模式沿用既有 legacy 路径（零变化）。
	if (isReturnMulticarrierMode() && !this->phy_carriers.empty())
	{
		return this->buildTtpMulticarrier(ttp);
	}

	for (auto &&[label, category]: this->categories)
	{
		const std::vector<std::shared_ptr<TerminalContext>> &terminals = category->getTerminals();
		
		LOG(this->log_ttp, LEVEL_DEBUG,
		    "SF#%u: Category %s has %zu terminals\n",
		    this->current_superframe_sf,
		    label, terminals.size());
		for (auto &&term: terminals)
		{
			std::shared_ptr<TerminalContextDamaRcs> terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(term);
			vol_kb_t total_allocation_kb = 0;

			// we need to do that else some CRA will be allocated and the terminal
			// will send data even if there is no MODCOD robust enough
			if(terminal->getFmtId() != 0)
			{
				LOG(this->log_ttp, LEVEL_DEBUG,
				    "[Tal %u] total volume = %u kb ; total rate = %u kb/s (%u kb for one frame)",
				    terminal->getTerminalId(),
				    terminal->getTotalVolumeAllocation(),
				    terminal->getTotalRateAllocation(),
				    this->converter->psToPf(terminal->getTotalRateAllocation()));
				total_allocation_kb += terminal->getTotalVolumeAllocation();
				total_allocation_kb += this->converter->psToPf(terminal->getTotalRateAllocation());
			}
			LOG(this->log_ttp, LEVEL_DEBUG,
			    "[Tal %u] total allocation = %u kb",
			    terminal->getTerminalId(),
			    total_allocation_kb);

			//FIXME: is the offset to be 0 ???
			// fix 2026-10-27 v5：TTP 条目携带终端当前所在波形组/容量池 ID（updateWaveForms
			// 每超帧指派；终端侧 DamaAgentRcs2 解析并记录）——载波标识贯穿调度→分配计划→终端。
			if(!ttp.addTimePlan(0 /*FIXME: should it be the frame_counter of the bloc_ncc ?*/,
			                    terminal->getTerminalId(),
			                    0,
			                    total_allocation_kb,
			                    terminal->getFmtId(),
			                    0,
			                    terminal->getCarrierId()))
			{
				LOG(this->log_ttp, LEVEL_ERROR,
				    "SF#%u: cannot add TimePlan for terminal %u\n",
				    this->current_superframe_sf, terminal->getTerminalId());
				continue;
			}
		}
	}
	ttp.build();

	return true;
}

// fix 2026-10-31 Phase4-MA1：多载波 buildTTP——生成真实时频分配计划。
//
// 流程（每超帧，由 BlockDvbNcc::sendTTP 触发）：
//  1. 所有载波 resetPlan（每超帧独立核算）
//  2. 既有 DAMA 决策计算 total_allocation_kb（原样保留，不修改申请/受理算法）
//  3. 按静态绑定表定位终端物理载波（缺省 phy 0）
//  4. 波形截断到载波支持域（clampFmt：高于载波上限的 MODCOD 载波无法承载）
//  5. KB→符号→时隙换算，first-fit 分配（容量不足截断 KB 并告警）
//  6. addTimePlanExt 写入扩展 TTP（phy/slot/sym 全部真实计划字段）
//  7. 记录分配供对账（getPlan 输出，MA2 验证用）
//
// 红线遵守：v5 波形组决策（updateWaveForms）与组容量池记账原样保留，
// emu_tp_t.carrier_id 仍为组 ID；phy_carrier_id 为物理承载层独立标识。
bool DamaCtrlRcs2::buildTtpMulticarrier(Ttp &ttp)
{
	// 每超帧独立核算：清零所有载波计划
	for (auto &&carrier: this->phy_carriers)
	{
		carrier->resetPlan();
	}

	// fix 2026-11-01 Phase4-MB：动态载波选择——组→phy 映射惰性构建（首次
	// 调用；此后每超帧仅查表）。按 fmt 集合精确匹配：v5 载波组与物理载波
	// 同源于 topology 载波项顺序（1:1 拓扑下严格对齐），fmt 匹配使拓扑演化
	// 不依赖 ID 相等假设。未命中的组回退静态绑定。
	if (this->dynamic_carrier_selection && !this->group_map_built)
	{
		this->group_map_built = true;
		for (auto &&[label, category]: this->categories)
		{
			for (auto &&carriers: category->getCarriersGroups())
			{
				const auto fmt_list = carriers.getFmtGroup()->getFmtIds();
				const std::set<fmt_id_t> group_fmts(fmt_list.begin(), fmt_list.end());
				for (auto &&pc: this->phy_carriers)
				{
					const std::set<fmt_id_t> phy_fmts(pc->getFmtIds().begin(),
					                                   pc->getFmtIds().end());
					if (group_fmts == phy_fmts)
					{
						this->group_to_phy[carriers.getCarriersId()] = pc->getPhyId();
						break;
					}
				}
			}
		}
		std::string mapping_desc;
		for (auto &&m: this->group_to_phy)
		{
				mapping_desc += " group" + std::to_string(m.first)
				             + "->phy" + std::to_string(m.second);
			}
		if (this->group_to_phy.empty())
		{
			LOG(this->log_ttp, LEVEL_ERROR,
			    "MB: no group->phy mapping matched (fmt sets differ); "
			    "all terminals fall back to static binding\n");
		}
		else
		{
			LOG(this->log_ttp, LEVEL_ERROR,
			    "MB: group->phy mapping built (fmt-set matched):%s "
			    "(confirm_sf=%u, dwell_sf=%u)\n",
			    mapping_desc.c_str(),
			    this->carrier_switch_confirm_sf, this->carrier_switch_dwell_sf);
		}
	}

	for (auto &&[label, category]: this->categories)
	{
		const std::vector<std::shared_ptr<TerminalContext>> &terminals = category->getTerminals();

		LOG(this->log_ttp, LEVEL_DEBUG,
		    "SF#%u: Category %s has %zu terminals\n",
		    this->current_superframe_sf,
		    label.c_str(), terminals.size());
		for (auto &&term: terminals)
		{
			std::shared_ptr<TerminalContextDamaRcs> terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(term);
			vol_kb_t total_allocation_kb = 0;
			// fix 2026-11-02 收尾整改：本超帧事件增量标志（探针输出语义修复）。
			// SAMPLE_SUM 探针必须 put 每超帧增量（0/1）——与 v5 carrier_switch_count
			// 同语义：CSV 行值 = 统计周期内事件次数，窗口值 = 行求和。原实现
			// put 会话累计值，周期内多次 put 导致 CSV 值 = 超帧数×累计值（实测
			// 6→12→18→24 非单调波动），数据不可用。
			bool switched_this_sf = false;
			bool exhausted_this_sf = false;

			// ---- 既有 DAMA 决策（原样保留）----
			if(terminal->getFmtId() != 0)
			{
				total_allocation_kb += terminal->getTotalVolumeAllocation();
				total_allocation_kb += this->converter->psToPf(terminal->getTotalRateAllocation());
			}

			// ---- 物理载波定位 ----
			// fix 2026-11-01 Phase4-MB：动态载波选择（组跟随映射）优先——
			// 物理载波跟随 v5 波形组决策（updateWaveForms 每超帧指派，C/N 驱动，
			// confirm_sf/dwell_sf 防抖继承 v5，不重复实现状态机）。切换执行：
			// TTP 携带新 phy_carrier_id，ST 下一超帧起在新载波新时隙发送
			// （DamaAgentRcs2 逐超帧解析 + BlockDvbTal 按其选通道——MA1 已
			// 实现，动态就绪零改动）。旧载波时隙随每超帧 resetPlan 计划重建
			// 自然释放，新旧载波无残留重叠（B4 双 bitmap 关注点在每超帧独立
			// 核算架构下结构性满足）。未启用动态/组映射未命中 → 回退静态绑定
			// （再缺省 phy 0，与 MA1 行为一致）。
			uint8_t phy_id = 0;
			bool phy_from_group = false;
			if (this->dynamic_carrier_selection)
			{
				auto map_it = this->group_to_phy.find(terminal->getCarrierId());
				if (map_it != this->group_to_phy.end())
				{
					phy_id = map_it->second;
					phy_from_group = true;
				}
			}
			if (!phy_from_group)
			{
				auto bind_it = this->static_carrier_binding.find(terminal->getTerminalId());
				if (bind_it != this->static_carrier_binding.end())
				{
					phy_id = bind_it->second;
				}
			}
			if (phy_id >= this->phy_carriers.size())
			{
				LOG(this->log_ttp, LEVEL_ERROR,
				    "SF#%u: ST%u bound to invalid phy carrier %u\n",
				    this->current_superframe_sf,
				    terminal->getTerminalId(), phy_id);
				continue;
			}
			PhyCarrier &carrier = *this->phy_carriers[phy_id];

			// ---- 波形截断到载波支持域 ----
			fmt_id_t fmt_final = carrier.clampFmt(terminal->getFmtId());
			if (fmt_final != terminal->getFmtId())
			{
				LOG(this->log_ttp, LEVEL_NOTICE,
				    "SF#%u: ST%u fmt %u clamped to %u on phy carrier %u "
				    "(carrier supports up to %u)\n",
				    this->current_superframe_sf,
				    terminal->getTerminalId(), terminal->getFmtId(),
				    fmt_final, phy_id, carrier.getMaxFmtId());
			}

			// ---- KB → 符号 → 时隙换算（按截断后波形的调制效率）----
			unsigned int efficiency = 1;
			try
			{
				efficiency = this->input_modcod_def->getDefinition(fmt_final).getModulationEfficiency();
			}
			catch (const std::exception &)
			{
				LOG(this->log_ttp, LEVEL_ERROR,
				    "SF#%u: ST%u cannot get efficiency for fmt %u\n",
				    this->current_superframe_sf,
				    terminal->getTerminalId(), fmt_final);
				continue;
			}
			vol_sym_t sym_needed = 0;
			uint16_t slots_needed = 0;
			if (total_allocation_kb > 0 && efficiency > 0)
			{
				// KB → bit → sym（bit/efficiency）
				sym_needed = static_cast<vol_sym_t>(
				    (static_cast<double>(total_allocation_kb) * 1000.0) / efficiency);
				slots_needed = static_cast<uint16_t>(
				    (sym_needed + carrier.getBurstLengthSym() - 1) / carrier.getBurstLengthSym());
			}

			// ---- first-fit 时隙分配（容量不足截断）----
			uint16_t slots_actual = 0;
			const uint16_t slot_start = carrier.allocateSlots(slots_needed, slots_actual);
			if (slots_actual < slots_needed)
			{
				// 容量截断：按可用时隙反推 KB 上限（物理承载层约束生效）
				vol_kb_t kb_capable = static_cast<vol_kb_t>(
				    (static_cast<double>(slots_actual) * carrier.getBurstLengthSym() * efficiency) / 1000.0);
				LOG(this->log_ttp, LEVEL_WARNING,
				    "SF#%u: ST%u on phy carrier %u: requested %u slots (%u kb) "
				    "truncated to %u slots (%u kb) — carrier capacity limit\n",
				    this->current_superframe_sf,
				    terminal->getTerminalId(), phy_id,
				    slots_needed, total_allocation_kb,
				    slots_actual, kb_capable);
				// fix 2026-11-01 Phase4-MB：容量耗尽观测（B5，原因码 9=
				// 载波容量耗尽；每超帧增量，探针 SAMPLE_SUM 输出周期计数，
				// ST 侧 FIFO 丢弃归因由既有 queue_loss 探针承载）
				// fix 2026-11-02 收尾整改：改为增量标志（见循环体开头注释）
				exhausted_this_sf = true;
				total_allocation_kb = kb_capable;
			}

			// ---- 符号区间（slot × burst_len，真实帧内排布）----
			const uint16_t sym_start = static_cast<uint16_t>(
			    static_cast<uint32_t>(slot_start) * carrier.getBurstLengthSym());
			const uint16_t sym_count = static_cast<uint16_t>(
			    static_cast<uint32_t>(slots_actual) * carrier.getBurstLengthSym());

			// ---- 扩展 TTP 写入（真实计划字段）----
			if(!ttp.addTimePlanExt(0 /*frame_id：既有 FIXME 语义保持*/,
			                       terminal->getTerminalId(),
			                       0 /*offset：既有语义保持*/,
			                       total_allocation_kb,
			                       fmt_final,
			                       0 /*priority*/,
			                       terminal->getCarrierId() /*v5 波形组 ID，语义保留*/,
			                       phy_id,
			                       slot_start,
			                       slots_actual,
			                       sym_start,
			                       sym_count))
			{
				LOG(this->log_ttp, LEVEL_ERROR,
				    "SF#%u: cannot add extended TimePlan for terminal %u\n",
				    this->current_superframe_sf, terminal->getTerminalId());
				continue;
			}

			// ---- 记录分配（对账）----
			carrier.recordAllocation(terminal->getTerminalId(),
			                          slot_start, slots_actual,
			                          fmt_final, total_allocation_kb);

			// ---- fix 2026-11-01 Phase4-MB：切换观测（B3）与观测探针 ----
			{
				const tal_id_t tal_id = terminal->getTerminalId();
				auto last_it = this->last_allocated_phy.find(tal_id);
				if (last_it == this->last_allocated_phy.end())
				{
					this->last_allocated_phy[tal_id] = phy_id;
				}
				else if (last_it->second != phy_id)
				{
					// fix 2026-11-02 收尾整改：切换计数改增量标志（见循环体开头注释）
					switched_this_sf = true;
					LOG(this->log_ttp, LEVEL_ERROR,
					    "MB: ST%u phy carrier switch %u -> %u "
					    "(group %u, SF#%u, %s)\n",
					    tal_id, last_it->second, phy_id,
					    terminal->getCarrierId(),
					    this->current_superframe_sf,
					    phy_from_group ? "dynamic group-following" : "static fallback");
					this->last_allocated_phy[tal_id] = phy_id;
				}
				// 观测探针（每超帧 put 增量；v5 carrier_switch_count 同模式；纯观测不参与决策）
				// fix 2026-11-02 收尾整改：phy_switch_count/capacity_exhausted 改 put
				// 每超帧事件增量（0/1）——SAMPLE_SUM 聚合后 CSV 行值 = 统计周期内
				// 事件次数（与 v5 组切换探针同语义，网管窗口值 = 行求和成立）；
				// 会话累计可由消费端对窗口行求和得到。allocated_phy 仍为状态量
				// （SAMPLE_LAST，周期末当前值）。
				auto put_probe = [&](ProbeListPerTerminal &probes, int value)
				{
					auto it = probes.find(tal_id);
					if (it != probes.end() && it->second)
					{
						it->second->put(value);
					}
				};
				put_probe(this->probes_st_allocated_phy, phy_id);
				put_probe(this->probes_st_phy_switch_count,
				          switched_this_sf ? 1 : 0);
				put_probe(this->probes_st_capacity_exhausted,
				          exhausted_this_sf ? 1 : 0);
				// fix 2026-11-05 v6：TTP 时隙计划观测（与上述探针同一观测块，
				// 位于 addTimePlanExt 成功与 recordAllocation 之后；纯观测，
				// 不读取探针值参与调度。区间语义 [start, start+count)。）
				put_probe(this->probes_st_ttp_superframe,
				          static_cast<int>(this->current_superframe_sf));
				put_probe(this->probes_st_ttp_frame_id, 0);
				put_probe(this->probes_st_ttp_slot_start, static_cast<int>(slot_start));
				put_probe(this->probes_st_ttp_slot_count, static_cast<int>(slots_actual));
				put_probe(this->probes_st_ttp_sym_start, static_cast<int>(sym_start));
				put_probe(this->probes_st_ttp_sym_count, static_cast<int>(sym_count));
				put_probe(this->probes_st_ttp_plan_kbit, static_cast<int>(total_allocation_kb));
			}

			LOG(this->log_ttp, LEVEL_DEBUG,
			    "SF#%u: ST%u -> phy%u: group=%u fmt=%u kb=%u "
			    "slots=%u..%u sym=%u..%u\n",
			    this->current_superframe_sf, terminal->getTerminalId(),
			    phy_id, terminal->getCarrierId(), fmt_final,
			    total_allocation_kb, slot_start,
			    slot_start + slots_actual, sym_start, sym_start + sym_count);
		}
	}

	// 计划自检（重叠检测；游标单调分配下恒 false，作为防护性断言输出）
	for (auto &&carrier: this->phy_carriers)
	{
		if (carrier->hasOverlappingAllocation())
		{
			LOG(this->log_ttp, LEVEL_ERROR,
			    "SF#%u: overlapping slot allocation detected on phy carrier %u\n",
			    this->current_superframe_sf, carrier->getPhyId());
			return false;
		}
	}

	ttp.build();
	return true;
}

bool DamaCtrlRcs2::applyPepCommand(std::unique_ptr<PepRequest> request)
{
	rate_kbps_t cra_kbps;
	rate_kbps_t max_rbdc_kbps;
	rate_kbps_t rbdc_kbps;

	// check that the ST is logged on
	auto terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(this->getTerminalContext(request->getStId()));
	if(terminal == nullptr)
	{
		LOG(this->log_pep, LEVEL_ERROR, 
		    "SF#%u: ST%d is not logged on, ignore %s request\n",
		    this->current_superframe_sf, request->getStId(),
		    request->getType() == PEP_REQUEST_ALLOCATION ?
		    "allocation" : "release");
		return false;
	}

	// update CRA allocation ?
	cra_kbps = request->getCra();
	if(cra_kbps != 0)
	{
		terminal->setRequiredCra(cra_kbps);
		LOG(this->log_pep, LEVEL_NOTICE,
		    "SF#%u: ST%u: update the CRA value to %u kbits/s\n",
		    this->current_superframe_sf,
		    request->getStId(), request->getCra());
	}

	// update RDBCmax threshold ?
	max_rbdc_kbps = request->getRbdcMax();
	if(max_rbdc_kbps != 0)
	{
		// Output probes and stats
		this->gw_rbdc_max_kbps -= terminal->getMaxRbdc();

		terminal->setMaxRbdc(max_rbdc_kbps);
		LOG(this->log_pep, LEVEL_NOTICE,
		    "SF#%u: ST%u: update RBDC max to %u kbits/s\n",
		    this->current_superframe_sf,
		    request->getStId(), request->getRbdcMax());

		// Output probes and stats
		this->gw_rbdc_max_kbps += max_rbdc_kbps;
		this->probe_gw_rbdc_max->put(this->gw_rbdc_max_kbps);
		this->probes_st_rbdc_max[terminal->getTerminalId()]->put(max_rbdc_kbps);
	}

	// inject one RDBC allocation ?
	rbdc_kbps = request->getRbdc();
	if(rbdc_kbps != 0)
	{
		// increase the RDBC timeout in order to be sure that RDBC
		// will not expire before the session is established
		terminal->updateRbdcTimeout(100);

		terminal->setRequiredRbdc(rbdc_kbps);
		LOG(this->log_pep, LEVEL_NOTICE,
		    "SF#%u: ST%u: inject RDBC request of %u kbits/s\n",
		    this->current_superframe_sf,
		    request->getStId(), request->getRbdc());

		// change back RDBC timeout
		terminal->updateRbdcTimeout(this->rbdc_timeout_sf);
	}

	return true;
}

void DamaCtrlRcs2::updateRequiredFmts()
{
	tal_id_t tal_id;
	double cni;
	fmt_id_t fmt_id;
	
	if(!this->simulated)
	{
		// Update required Fmt in function of the Cni
		for (auto &&terminal_it: this->terminals)
		{
			auto terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(terminal_it.second);
			tal_id = terminal->getTerminalId();

			// Get CNI
			cni = this->input_sts->getRequiredCni(tal_id);
			LOG(this->log_fmt, LEVEL_DEBUG,
			    "SF#%u: ST%u CNI before affectation: %f\n",
			    this->current_superframe_sf, tal_id, cni);
			
			// Get required Modcod from the CNI
			fmt_id = this->input_modcod_def->getRequiredModcod(cni);
			if(fmt_id == 0)
			{
				fmt_id = this->input_modcod_def->getMinId();
			}
			LOG(this->log_fmt, LEVEL_DEBUG,
				"SF#%u: ST%u FMT ID before affectation (CNI %f): %u\n",
				this->current_superframe_sf, tal_id, cni, fmt_id);
	
			// Set required Modcod to the terminal context
			terminal->setRequiredFmt(&(this->input_modcod_def->getDefinition(fmt_id)));
		}
	}
	else
	{
		// Update required Fmt in function of the simulation file
		for (auto &&terminal_it: this->terminals)
		{
			auto terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(terminal_it.second);
			tal_id = terminal->getTerminalId();

			// Get required Modcod from the simulation file
			fmt_id = this->input_sts->getCurrentModcodId(tal_id);
			if(fmt_id == 0)
			{
				fmt_id = this->input_modcod_def->getMinId();
			}
			LOG(this->log_fmt, LEVEL_DEBUG,
				"SF#%u: ST%u simulated FMT ID before affectation: %u\n",
				this->current_superframe_sf, tal_id, fmt_id);
	
			// Set required Modcod to the terminal context
			terminal->setRequiredFmt(&(this->input_modcod_def->getDefinition(fmt_id)));
		}
	}
}

bool DamaCtrlRcs2::updateWaveForms()
{

	// ---- fix 2026-11-07 LoadAwareCarrier：策略惰性构造 + 每超帧负载观测 ----
	// 时序保证：runOnSuperFrameChange 内 resetCarriersCapacity → updateWaveForms
	// → computeTerminalsAllocations → buildTTP（resetPlan 在 buildTtpMulticarrier
	// 开头）。故此处读到的 phy 计划正是上一超帧完整分配（S_j 第一手记账，无未来
	// 信息泄露）；策略构造点晚于 initDama 参数注入，参数必已就绪。
	this->ensureStrategyReady();
	if(this->probe_selection_strategy)
	{
		this->probe_selection_strategy->put(this->carrier_selection_joint ? 1 : 0);
	}
	if(this->probe_joint_status)
	{
		this->probe_joint_status->put(this->joint_mode_status);
	}
	this->observeJointLoads();
	for (auto &&terminal_it: this->terminals)
	{
		auto terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(terminal_it.second);
		tal_id_t tal_id = terminal->getTerminalId();
		unsigned int required_fmt;
		unsigned int available_fmt = 0; // not in the table

		// ---- fix 2026-10-26 P2：载波选择决策观测（纯观测变量，不参与决策） ----
		// 选择前状态 + 决策原因码：1=当前组可服务保持 2=切至可满足所需格式的组
		// 3=回退最近可用组（closest-lower）4=无可行组本超帧不分配
		// fix 2026-10-27 v5 新增：5=上调切换（候选组连续确认后生效）6=上调待确认
		const unsigned int carrier_group_before_obs = terminal->getCarrierId();
		const unsigned int served_modcod_before_obs =
		    terminal->getFmt() != nullptr ? terminal->getFmt()->getId() : 0;
		int carrier_reason_obs = 0;

		// get the required Fmt for the current terminal
		FmtDefinition *fmt_def = terminal->getRequiredFmt();
		required_fmt = fmt_def != nullptr ? fmt_def->getId() : 0;

		// get the category
		auto category_it = this->categories.find(terminal->getCurrentCategory());
		if(category_it == this->categories.end())
		{
			LOG(this->log_fmt, LEVEL_ERROR,
			    "SF#%u: unable to find category associated with "
			    "terminal %u\n", this->current_superframe_sf, tal_id);
			continue;
		}
		auto &carriers_group = category_it->second->getCarriersGroups();

		// check current carrier has the required FMT
		for (auto &&carriers: carriers_group)
		{
			unsigned int fmt;
			// Find the terminal carrier
			if(carriers.getCarriersId() != terminal->getCarrierId())
			{
				continue;
			}

			// Check the terminal carrier handles the required FMT
			fmt = carriers.getNearestFmtId(required_fmt);
			if(fmt != 0)
			{
				available_fmt = fmt;
				carrier_reason_obs = 1; // obs: current carriers group servable -> keep
				break;
			}
		}

		// ---- fix 2026-11-07 LoadAwareCarrier：上调/负载迁移候选评估策略化 ----
		// 原 v5 内联评估段逐字迁移至 LegacyModcodCarrierSelection（行为等价由
		// 离线回归保证，05 文档 T1）；联合策略在此接口上叠加第二级等效率域
		// 负载均衡。候选登记/确认/驻留状态机保持 v5 原样（策略为纯评估，不持有
		// 终端状态）；reason 5/6 = fmt 上调，7/8 = 负载迁移（联合模式新增）。
		// 契约：策略未构造（OOM 失败）时不上调——退化为 v4 静态语义并清空候选。
		if(available_fmt != 0 && this->carrier_strategy)
		{
			CarrierSelectionInput sel_in;
			sel_in.required_fmt = required_fmt;
			sel_in.current_group = terminal->getCarrierId();
			sel_in.current_servable_fmt = available_fmt;
			sel_in.superframe_sf = this->current_superframe_sf;
			// S_term：终端上一超帧实分配符号（phy 计划第一手记账）。
			// 仅联合模式计算（Legacy 为纯 v5 语义，零额外扫描开销）。
			sel_in.terminal_demand_sym = this->using_joint
			    ? static_cast<double>(this->terminalAllocatedSymLastSf(tal_id)) : 0.0;
			sel_in.has_candidate = terminal->carrierHasCandidate();
			sel_in.existing_candidate_group =
			    sel_in.has_candidate ? terminal->carrierCandidateGroup() : 0;
			sel_in.candidate_count = terminal->carrierCandidateCount();
			sel_in.last_switch_sf = terminal->carrierLastSwitchSf();
			sel_in.groups.reserve(carriers_group.size());
			for(auto &&carriers_sel: carriers_group)
			{
				CarrierGroupInfo group_info;
				group_info.group_id = carriers_sel.getCarriersId();
				group_info.servable_fmt = carriers_sel.getNearestFmtId(required_fmt);
				group_info.total_capacity_sym = carriers_sel.getTotalCapacity();
				group_info.is_current = (group_info.group_id == sel_in.current_group);
				sel_in.groups.push_back(group_info);
			}
			const CarrierSelectionDecision sel_dec = this->carrier_strategy->evaluate(sel_in);
			if(sel_dec.has_candidate)
			{
				if(!terminal->carrierHasCandidate()
				   || terminal->carrierCandidateGroup() != sel_dec.candidate_group)
				{
					terminal->setCarrierCandidate(sel_dec.candidate_group, 1);
				}
				else
				{
					terminal->incCarrierCandidate();
				}
				const bool dwell_ok_sel =
				    static_cast<unsigned int>(this->current_superframe_sf
				                              - terminal->carrierLastSwitchSf())
				    >= sel_dec.dwell_sf_required;
				if(terminal->carrierCandidateCount() >= sel_dec.confirm_sf_required
				   && dwell_ok_sel)
				{
					const unsigned int confirmed_count_sel =
					    terminal->carrierCandidateCount();
					terminal->setCarrierId(sel_dec.candidate_group);
					available_fmt = sel_dec.candidate_fmt;
					carrier_reason_obs = sel_dec.reason_confirmed;
					if(sel_dec.reason_confirmed == 7)
					{
						// 负载迁移已确认：等效率域，服务档不变，util 当前→预测
						LOG(this->log_fmt, LEVEL_NOTICE,
						    "SF#%u: ST%u load-balance migration to carriers "
						    "group %u (served MODCOD %u unchanged, "
						    "util %.3f -> %.3f, confirmed %u SF, LoadAwareCarrier)\n",
						    this->current_superframe_sf, tal_id,
						    sel_dec.candidate_group, sel_dec.candidate_fmt,
						    sel_dec.current_util, sel_dec.projected_util,
						    confirmed_count_sel);
					}
					else
					{
						LOG(this->log_fmt, LEVEL_NOTICE,
						    "SF#%u: ST%u up-switch to carriers group %u "
						    "(served MODCOD %u -> %u, confirmed %u SF, fix v5)\n",
						    this->current_superframe_sf, tal_id,
						    sel_dec.candidate_group, served_modcod_before_obs,
						    sel_dec.candidate_fmt, confirmed_count_sel);
					}
				}
				else
				{
					carrier_reason_obs = sel_dec.reason_pending;
				}
			}
			else
			{
				// 无候选：静态模式（confirm_sf=0）或无更优/可均衡组——
				// 与 v5 行为一致，候选状态清空
				terminal->clearCarrierCandidate();
			}
		}
		else if(available_fmt != 0)
		{
			// 策略不可用（构造失败）：保守语义 = 不评估、清空候选（v4 静态兼容）
			terminal->clearCarrierCandidate();
		}

		if(available_fmt == 0)
		{
			// get an available MODCOD id for this terminal among carriers
			for (auto &&carriers: carriers_group)
			{
				unsigned int fmt;
				// FMT groups should only have one FMT id here, so get nearest should
				// return the FMT id of the carrier
				fmt = carriers.getNearestFmtId(required_fmt);
				if(required_fmt <= fmt)
				{
					// we have a carrier with the corresponding MODCOD
					terminal->setCarrierId(carriers.getCarriersId());
					available_fmt = fmt;
					carrier_reason_obs = 2; // obs: switched to group serving required MODCOD
					LOG(this->log_fmt, LEVEL_DEBUG,
						"SF#%u: ST%u will be served with the required "
						"MODCOD (%u)\n", this->current_superframe_sf,
						terminal->getTerminalId(), available_fmt);
					break;
				}
				// if we do not found the MODCOD value we need the closer supported value
				// MODCOD are classified from most to less robust
				if(fmt < required_fmt)
				{
					// take the closest FMT id (i.e. the bigger value)
					available_fmt = std::max(available_fmt, fmt);
					terminal->setCarrierId(carriers.getCarriersId());
				}
			}
		}

		if(available_fmt == 0)
		{
			carrier_reason_obs = 4; // obs: no feasible carriers group this superframe
			LOG(this->log_fmt, LEVEL_WARNING,
			    "SF#%u: cannot serve terminal %u with required "
			    "MODCOD %u after affectation\n",
			    this->current_superframe_sf, tal_id, required_fmt);
		}
		else
		{
			if(carrier_reason_obs == 0)
			{
				carrier_reason_obs = 3; // obs: fallback, served with closest lower MODCOD
			}
			LOG(this->log_fmt, LEVEL_INFO,
			    "SF#%u: ST%u will be served with the MODCOD %u\n",
			    this->current_superframe_sf,
			    terminal->getTerminalId(), available_fmt);
		}
		// it will be 0 if the terminal cannot be served
		terminal->setFmt(&(this->input_modcod_def->getDefinition(available_fmt)));

		// ---- fix 2026-10-26 P2：载波选择决策探针 put（纯观测，不改任何决策结果）----
		// 候选掩码：bit i = 类别内第 i 个波形组对 required_fmt 可行（getNearestFmtId != 0）；
		// 掩码仅作可行性记录，不参与选择。组 ID 为频带项配置序号（容量记账概念，非物理载波）。
		{
			unsigned int candidates_mask_obs = 0;
			unsigned int group_rank_obs = 0;
			for (auto &&carriers_obs: carriers_group)
			{
				if(carriers_obs.getNearestFmtId(required_fmt) != 0)
				{
					candidates_mask_obs |= (1u << group_rank_obs);
				}
				group_rank_obs++;
			}
			const unsigned int carrier_group_after_obs = terminal->getCarrierId();
			const unsigned int served_modcod_after_obs = available_fmt;
			const unsigned int carrier_switched_obs =
			    (carrier_group_after_obs != carrier_group_before_obs) ? 1 : 0;
			// fix 2026-10-27 v5：本超帧发生切换（含回退/上调）时统一登记驻留基准并清空候选
			if(carrier_switched_obs)
			{
				terminal->markCarrierSwitch(this->current_superframe_sf);
				terminal->clearCarrierCandidate();
			}
			const int carrier_candidate_group_obs =
			    terminal->carrierHasCandidate()
			        ? static_cast<int>(terminal->carrierCandidateGroup()) : -1;

			auto put_obs = [&](ProbeListPerTerminal &probes, int value)
			{
				auto it = probes.find(tal_id);
				if(it != probes.end() && it->second)
				{
					it->second->put(value);
				}
			};
			put_obs(this->probes_st_carrier_group, carrier_group_after_obs);
			put_obs(this->probes_st_carrier_group_before, carrier_group_before_obs);
			put_obs(this->probes_st_served_modcod, served_modcod_after_obs);
			put_obs(this->probes_st_served_modcod_before, served_modcod_before_obs);
			put_obs(this->probes_st_required_modcod, required_fmt);
			put_obs(this->probes_st_carrier_switch_count, carrier_switched_obs);
			put_obs(this->probes_st_carrier_switch_reason, carrier_reason_obs);
			put_obs(this->probes_st_carrier_candidates, candidates_mask_obs);
			put_obs(this->probes_st_carrier_candidate_group, carrier_candidate_group_obs);

			LOG(this->log_fmt, LEVEL_INFO,
			    "SF#%u: ST%u carrier decision: group %u->%u, served MODCOD %u->%u, "
			    "required %u, candidates 0x%x, switch %u, reason %u, candidate %d "
			    "(1=keep-current-servable 2=switch-to-required 3=fallback-closest-lower "
			    "4=no-feasible-group 5=up-switch-confirmed 6=up-switch-pending "
			    "7=load-migration-confirmed 8=load-migration-pending)\n",
			    this->current_superframe_sf, tal_id,
			    carrier_group_before_obs, carrier_group_after_obs,
			    served_modcod_before_obs, served_modcod_after_obs,
			    required_fmt, candidates_mask_obs,
			    carrier_switched_obs, carrier_reason_obs,
			    carrier_candidate_group_obs);
		}
	}
	return true;
}

// fix 2026-11-07 LoadAwareCarrier：惰性构造载波选择策略。
// 构造点 = 首个超帧 tick（updateWaveForms 顶部）或首个 logon（createTerminal），
// 两者均晚于 SpotDownward::initDama 的参数注入（先于任何超帧时钟），参数必已就绪。
// legacy_modcod：v5 上调评估逐字迁移（行为等价由离线回归保证，05 文档 T1）；
// joint_link_load：两级联合感知——第一级 v5 上调逐字保留（严格更高 fmt），
// 第二级等效率域负载均衡（仅启动校验通过时启用）。构造失败（OOM）只记录一次
// 并停用上调评估（保守退化 v4 静态语义），不 fail-fast——DAMA 主流程不受影响。
bool DamaCtrlRcs2::ensureStrategyReady()
{
	if(this->carrier_strategy)
	{
		return true;
	}
	if(this->strategy_init_failed)
	{
		return false;
	}
	try
	{
		if(this->carrier_selection_joint)
		{
			this->carrier_strategy =
			    std::make_unique<JointLinkLoadCarrierSelection>(
			        this->carrier_switch_confirm_sf,
			        this->carrier_switch_dwell_sf,
			        this->load_balance_threshold,
			        this->load_confirm_sf,
			        this->load_min_dwell_sf,
			        this->load_smoothing_window,
			        this->max_projected_utilization);
		}
		else
		{
			this->carrier_strategy =
			    std::make_unique<LegacyModcodCarrierSelection>(
			        this->carrier_switch_confirm_sf,
			        this->carrier_switch_dwell_sf);
		}
	}
	catch(const std::bad_alloc&)
	{
		this->strategy_init_failed = true;
		if(this->carrier_selection_joint)
		{
			this->joint_mode_status = -2; // 策略构造失败（不可用原因码）
		}
		LOG(this->log_fmt, LEVEL_ERROR,
		    "SF#%u: cannot allocate carrier selection strategy, "
		    "up-switch evaluation disabled (static v4 semantics)\n",
		    this->current_superframe_sf);
		return false;
	}
	LOG(this->log_fmt, LEVEL_NOTICE,
	    "SF#%u: carrier selection strategy ready: %s "
	    "(fmt confirm=%u SF, dwell=%u SF)%s\n",
	    this->current_superframe_sf, this->carrier_strategy->name(),
	    this->carrier_switch_confirm_sf, this->carrier_switch_dwell_sf,
	    this->carrier_selection_joint ? ", joint mapping validation pending" : "");
	if(this->carrier_selection_joint)
	{
		this->ensureJointMapping();
	}
	return true;
}

// fix 2026-11-07 LoadAwareCarrier：联合感知启动校验 + 位序双射映射构建。
// 校验门（02 文档 §1.2，全部通过才允许启动）：V1 多载波会话、V2 物理载波 ≥ 2、
// 前置 dynamic_carrier_selection=true（组切换必须物理执行，否则均衡无物理意义）、
// 前置无显式 static_carrier_binding（绑定表与均衡语义冲突，默认拒绝）、
// V3 组数==phy 数且组/phy ID 位序（return_band 项序）、V4 位序 fmt 集合相等、
// V5 位序容量一致（组池 ceil vs phy 截断 → ±1 容差，01 文档 §2.4）、
// V6 负载数据可用（phy 记账随对象常驻，首超帧空窗按 0 负载放行——结构性满足，
// 状态码 4 预留）。任何失败 → 拒绝启动：joint_mode_status 置原因码 + ERROR 一次
// （含全部失败项明细），算法回退 Legacy 绝不静默降级；既有 fmt 匹配构建器保留
// （group_map_built 未置位），静态绑定回退路径原样可用。
bool DamaCtrlRcs2::ensureJointMapping()
{
	if(this->joint_mapping_attempted)
	{
		return this->joint_mapping_valid;
	}
	this->joint_mapping_attempted = true;

	std::string failures;
	auto note_failure = [&failures](const std::string &what)
	{
		failures += " [";
		failures += what;
		failures += "]";
	};

	bool refused = false;
	if(!isReturnMulticarrierMode() || this->phy_carriers.empty())
	{
		this->joint_mode_status = 2; // 非多载波会话
		note_failure("V1:not-multicarrier-session");
		refused = true;
	}
	else if(this->phy_carriers.size() < 2)
	{
		this->joint_mode_status = 3; // 物理载波数不足（无均衡空间）
		note_failure("V2:phy-carriers-lt-2");
		refused = true;
	}
	else if(!this->dynamic_carrier_selection)
	{
		this->joint_mode_status = 6; // 组→phy 跟随未启用，切换无物理执行
		note_failure("PRE:dynamic_carrier_selection-off");
		refused = true;
	}
	else if(!this->static_carrier_binding.empty())
	{
		this->joint_mode_status = 5; // 显式静态绑定表与负载均衡语义冲突
		note_failure("PRE:static_carrier_binding-conflict");
		refused = true;
	}
	else
	{
		// V3/V4/V5：逐类别位序校验（组 i ↔ phy i；全部类别校验后汇总失败明细）
		bool positional_ok = true;
		for(auto &&[label, category]: this->categories)
		{
			auto &groups = category->getCarriersGroups();
			if(groups.size() != this->phy_carriers.size())
			{
				positional_ok = false;
				note_failure("V3:category '" + label + "' group count "
				             + std::to_string(groups.size()) + " != phy count "
				             + std::to_string(this->phy_carriers.size()));
				continue;
			}
			for(size_t i = 0; i < groups.size(); i++)
			{
				if(groups[i].getCarriersId() != i
				   || this->phy_carriers[i]->getPhyId() != i)
				{
					positional_ok = false;
					note_failure("V3:group/phy id not positional at index "
					             + std::to_string(i));
					continue;
				}
				// V4：位序 fmt 集合相等（getFmtIds 返回临时 list，先物化再比对）
				const std::list<fmt_id_t> group_fmts =
				    groups[i].getFmtGroup()->getFmtIds();
				std::vector<fmt_id_t> group_fmts_sorted(group_fmts.begin(),
				                                        group_fmts.end());
				std::vector<fmt_id_t> phy_fmts = this->phy_carriers[i]->getFmtIds();
				std::sort(group_fmts_sorted.begin(), group_fmts_sorted.end());
				std::sort(phy_fmts.begin(), phy_fmts.end());
				if(group_fmts_sorted != phy_fmts)
				{
					positional_ok = false;
					note_failure("V4:fmt set mismatch at index "
					             + std::to_string(i));
					continue;
				}
				// V5：位序容量一致（组池 ceil vs phy 截断，±1 容差）
				const long long group_capa =
				    static_cast<long long>(groups[i].getTotalCapacity());
				const long long phy_capa =
				    static_cast<long long>(this->phy_carriers[i]->getSymPerFrame());
				const long long capa_diff = group_capa - phy_capa;
				if(capa_diff > 1 || capa_diff < -1)
				{
					positional_ok = false;
					note_failure("V5:capacity mismatch at index "
					             + std::to_string(i) + " (group "
					             + std::to_string(group_capa) + " vs phy "
					             + std::to_string(phy_capa) + ")");
					continue;
				}
			}
		}
		if(positional_ok)
		{
			// V6：phy 记账随 PhyCarrier 对象常驻（getAllocatedSym 恒可读，首超帧
			// 空窗按 0 负载放行）——构造期结构性满足，状态码 4 预留。
			this->joint_mapping_valid = true;
			this->using_joint = true;
			this->joint_mode_status = 0; // 联合感知运行中
			// G1 位序双射（group_id == phy_id，return_band 项序即事实源）：
			// 就地构建并抑制既有 fmt 匹配构建器（group_map_built=true），
			// 联合模式组映射恒命中，static 绑定不参与。
			this->group_to_phy.clear();
			for(size_t i = 0; i < this->phy_carriers.size(); i++)
			{
				this->group_to_phy[static_cast<unsigned int>(i)] =
				    this->phy_carriers[i]->getPhyId();
			}
			this->group_map_built = true;
			LOG(this->log_fmt, LEVEL_NOTICE,
			    "SF#%u: LoadAwareCarrier: joint mode ENABLED, positional "
			    "bijection group_id==phy_id built over %zu physical carriers "
			    "(threshold=%f, confirm=%u SF, dwell=%u SF, window=%u SF, "
			    "max_proj=%f)\n",
			    this->current_superframe_sf, this->phy_carriers.size(),
			    this->load_balance_threshold, this->load_confirm_sf,
			    this->load_min_dwell_sf, this->load_smoothing_window,
			    this->max_projected_utilization);
		}
		else
		{
			this->joint_mode_status = 1; // 位序校验失败（明细见 failures）
			refused = true;
		}
	}
	if(refused)
	{
		LOG(this->log_fmt, LEVEL_ERROR,
		    "SF#%u: LoadAwareCarrier: joint mode REFUSED (status=%d), "
		    "falling back to legacy MODCOD adaptation.%s\n",
		    this->current_superframe_sf, this->joint_mode_status,
		    failures.c_str());
	}
	if(this->probe_joint_status)
	{
		this->probe_joint_status->put(this->joint_mode_status);
	}
	return this->joint_mapping_valid;
}

// fix 2026-11-07 LoadAwareCarrier：每超帧负载观测。
// S_j = 组 j 所映射物理载波的 getAllocatedSym()——上一超帧调度器第一手记账
// （时序：resetPlan 在 buildTtpMulticarrier 开头，晚于 updateWaveForms，故此处
// 读到的正是上一超帧完整计划；无未来信息泄露，无 KB/效率换算口径问题）。
// 仅联合模式执行（Legacy 零额外开销）；样本送策略滑动平均窗口（缺省 38 SF）。
void DamaCtrlRcs2::observeJointLoads()
{
	if(!this->using_joint || !this->carrier_strategy)
	{
		return;
	}
	std::vector<CarrierLoadSample> samples;
	samples.reserve(this->group_to_phy.size());
	for(auto &&mapping: this->group_to_phy)
	{
		if(mapping.second >= this->phy_carriers.size())
		{
			continue; // 防御：双射构建后 phy 数不变，正常不可达
		}
		const PhyCarrier &phy = *this->phy_carriers[mapping.second];
		CarrierLoadSample sample;
		sample.group_id = mapping.first;
		sample.superframe_sf = this->current_superframe_sf;
		sample.allocated_sym = static_cast<double>(phy.getAllocatedSym());
		sample.capacity_sym = static_cast<double>(phy.getSymPerFrame());
		samples.push_back(sample);
	}
	this->carrier_strategy->observeSuperframe(samples);
}

// fix 2026-11-07 LoadAwareCarrier：终端上一超帧实分配符号（S_term）。
// 直接统计 phy 计划中该终端的时隙记录（slot_count × 突发符号长）——调度器
// 第一手记账，不经 KB→符号反算（规避 plan_kbit 口径问题，任务书负载计算红线）。
// 计划每超帧重建（记录数 = 终端数），扫描代价 O(载波数 × 终端数)，可忽略。
vol_sym_t DamaCtrlRcs2::terminalAllocatedSymLastSf(tal_id_t tal_id)
{
	vol_sym_t total_sym = 0;
	for(auto &&phy: this->phy_carriers)
	{
		for(auto &&record: phy->getPlan())
		{
			if(record.tal_id == tal_id)
			{
				total_sym += static_cast<vol_sym_t>(record.slot_count)
				           * phy->getBurstLengthSym();
			}
		}
	}
	return total_sym;
}

bool DamaCtrlRcs2::createTerminal(std::shared_ptr<TerminalContextDama> &terminal,
                                  tal_id_t tal_id,
                                  rate_kbps_t cra_kbps,
                                  rate_kbps_t max_rbdc_kbps,
                                  time_sf_t rbdc_timeout_sf,
                                  vol_kb_t max_vbdc_kb)
{
	fmt_id_t fmt_id;

	std::shared_ptr<TerminalContextDamaRcs> term;
	try
	{
		term = std::make_shared<TerminalContextDamaRcs>(tal_id,
	                                                    cra_kbps,
	                                                    max_rbdc_kbps,
	                                                    rbdc_timeout_sf,
	                                                    max_vbdc_kb);
	}
	catch (const std::bad_alloc&)
	{
		LOG(this->log_logon, LEVEL_ERROR,
		    "SF#%u: cannot allocate terminal %u\n",
		    this->current_superframe_sf, tal_id);
		return false;
	}
	terminal = term;

	// Get the best Modcod
	fmt_id = this->input_modcod_def->getMaxId();
	if(fmt_id == 0)
	{
		LOG(this->log_fmt, LEVEL_ERROR,
			"SF#%u: cannot find the best MODCOD id for ST %u\n",
		    this->current_superframe_sf, tal_id);
		return true;
	}
	LOG(this->log_fmt, LEVEL_DEBUG,
		"SF#%u: ST%u FMT ID before affectation (the best FMT): %u\n",
	    this->current_superframe_sf, tal_id, fmt_id);

	// Set required Modcod to the terminal context
	term->setRequiredFmt(&(this->input_modcod_def->getDefinition(fmt_id)));

	// fix 2026-11-07 LoadAwareCarrier：登录期初始组分配策略化。
	// Legacy = v5 轮询（类别内入组前计数取模）；joint（校验通过）= 可行组中
	// 平滑负载最低者（T3 负载感知落位；无可行组/无观测历史 → 最低可行组 ID，
	// 确定性成立，首个终端即如此）。分配组不可行时由 updateWaveForms 既有回退
	// 在首个超帧修正（不改粘滞/回退逻辑）；极早期 logon（首超帧 tick 前策略尚未
	// 构造）→ 回退 v5 轮询，联合模式随后由第二级迁移自愈。
	{
		auto affect_it = this->terminal_affectation.find(tal_id);
		if(affect_it != this->terminal_affectation.end() && affect_it->second)
		{
			auto &groups = affect_it->second->getCarriersGroups();
			if(!groups.empty())
			{
				unsigned int initial_group = groups[0].getCarriersId();
				int picked = -1;
				if(this->carrier_selection_joint && this->ensureStrategyReady()
				   && this->using_joint && this->carrier_strategy)
				{
					std::vector<CarrierGroupInfo> group_infos;
					group_infos.reserve(groups.size());
					for(auto &&carriers_sel: groups)
					{
						CarrierGroupInfo group_info;
						group_info.group_id = carriers_sel.getCarriersId();
						group_info.servable_fmt = carriers_sel.getNearestFmtId(fmt_id);
						group_info.total_capacity_sym = carriers_sel.getTotalCapacity();
						group_info.is_current = false;
						group_infos.push_back(group_info);
					}
					picked = this->carrier_strategy->pickInitialGroup(group_infos);
				}
				if(picked >= 0)
				{
					initial_group = static_cast<unsigned int>(picked);
					LOG(this->log_logon, LEVEL_NOTICE,
					    "SF#%u: ST%u initial carrier group %u "
					    "(joint load-aware placement, fix LoadAwareCarrier)\n",
					    this->current_superframe_sf, tal_id, initial_group);
				}
				else
				{
					// createTerminal 先于 category->addTerminal 调用，size 为入组前计数
					unsigned int idx =
					    affect_it->second->getTerminals().size() % groups.size();
					initial_group = groups[idx].getCarriersId();
					LOG(this->log_logon, LEVEL_NOTICE,
					    "SF#%u: ST%u initial carrier group %u "
					    "(round-robin over %zu groups, fix v5)\n",
					    this->current_superframe_sf, tal_id,
					    initial_group, groups.size());
				}
				term->setCarrierId(initial_group);
			}
		}
	}

	return true;
}


bool DamaCtrlRcs2::removeTerminal(std::shared_ptr<TerminalContextDama> &terminal)
{
	terminal = nullptr;
	return true;
}

bool DamaCtrlRcs2::resetTerminalsAllocations()
{
	bool ret = true;
	for(auto it = this->terminals.begin(); it != this->terminals.end(); it++)
	{
		auto terminal = std::dynamic_pointer_cast<TerminalContextDamaRcs>(it->second);
		double credit_kbps = terminal->getRbdcCredit();
		rate_kbps_t request_kbps = terminal->getRequiredRbdc();

		// Reset allocation (in slots)
		terminal->setCraAllocation(0);
		terminal->setRbdcAllocation(0);
		terminal->setVbdcAllocation(0);
		terminal->setFcaAllocation(0);

		// Update timer
		terminal->decrementTimer();
		// fix 2026-10-23 v2：RBDC 请求超时清零——改按「距上次真实 CR 的超帧数」判定。
		// v1 按 timer==0 判定，实测受引擎既有 credit 补偿分支自持影响未生效：
		//   分配产生 credit → credit 分支 setRequiredRbdc 重置 timer → timer 永不到 0。
		// v2 判据：current_superframe_sf − last_cr_sf > rbdc_timeout_sf（hereIsSAC 收到
		// 真实 CR 时 markLastCr 刷新；credit 分支的 setRequiredRbdc 不刷新 last_cr，
		// 不构成自持回路）。ST 空闲时停发 CR（buildSAC：需求为 0 且与前值相同即不构建），
		// 超时后清除存量请求（rbdc_request_kbps=0），无业务终端的 RBDC 分配自然归零、
		// 总分配回落为 CRA、容量随之释放；非零需求时 CR 持续到达不会误清。
		if(request_kbps > 0 &&
		   (this->current_superframe_sf - terminal->getLastCr()) > terminal->getRbdcTimeout())
		{
			terminal->clearRequiredRbdc();
			LOG(this->log_run_dama, LEVEL_INFO,
			    "SF#%u: ST%u RBDC request expired (no new CR within timeout, "
			    "last CR at SF#%u), cleared\n",
			    this->current_superframe_sf, terminal->getTerminalId(),
			    terminal->getLastCr());
		}
		if(0 < terminal->getTimer() && 0.0 < credit_kbps)
		{
			rate_kbps_t timeslot_kbps;
			FmtDefinition *fmt_def = terminal->getFmt();
			if(fmt_def == NULL)
			{
				terminal->setRbdcCredit(0.0);
				ret = false;
				continue;
			}
			this->converter->setModulationEfficiency(fmt_def->getModulationEfficiency());

			timeslot_kbps = this->converter->pktpfToKbps(1);
			
			// Update RBDC request and credit (in kb/s)
			credit_kbps = std::max(credit_kbps - timeslot_kbps, 0.0);
			request_kbps += timeslot_kbps;

			// Set RBDC request and credit (in kb/s)
			terminal->setRequiredRbdc(request_kbps);
			terminal->setRbdcCredit(credit_kbps);
		}
	}

	return ret;
}

bool DamaCtrlRcs2::resetCarriersCapacity()
{
	rate_symps_t gw_return_total_capacity_symps = 0;

	// Initialize the capacity of carriers
	for (auto &&category_it: this->categories)
	{
		rate_symps_t category_return_capacity_symps = 0;
		std::shared_ptr<TerminalCategoryDama> category = category_it.second;
		std::string label = category->getLabel();

		for (auto &&carriers: category->getCarriersGroups())
		{
			unsigned int carrier_id = carriers.getCarriersId();
			rate_symps_t remaining_capacity_symps;
			rate_pktpf_t remaining_capacity_pktpf;

			// we have several MODCOD for each carrier so we can't convert
			// from bauds to kbits
			remaining_capacity_symps = carriers.getTotalCapacity();
			remaining_capacity_pktpf = this->converter->symToPkt(remaining_capacity_symps);

			// initialize remaining capacity with total capacity in
			// packet per superframe as it is the unit used in DAMA computations
			carriers.setRemainingCapacity(remaining_capacity_pktpf);
			LOG(this->log_run_dama, LEVEL_NOTICE,
			    "SF#%u: Capacity before DAMA computation for "
			    "carrier %u: %u packet (per frame) (%u sym/s)\n",
			    this->current_superframe_sf,
			    carrier_id,
			    remaining_capacity_pktpf,
			    remaining_capacity_symps);

			// Output probes and stats
			// first create probes that don't exist in case of carriers
			// reallocation with SVNO interface
			auto &probes_capa = this->probes_carrier_return_capacity[label];
			if(probes_capa.find(carrier_id) == probes_capa.end())
			{
				auto probe = this->generateCarrierCapacityProbe(label, carrier_id, "Available");
				probes_capa.emplace(carrier_id, probe);
			}
			if(this->carrier_return_remaining_capacity[label].find(carrier_id)
			   == this->carrier_return_remaining_capacity[label].end())
			{
				this->carrier_return_remaining_capacity[label].emplace(carrier_id, 0);
			}
			probes_capa[carrier_id]->put(remaining_capacity_symps);
			gw_return_total_capacity_symps += remaining_capacity_symps;
			category_return_capacity_symps += remaining_capacity_symps;
			this->carrier_return_remaining_capacity[label][carrier_id] = remaining_capacity_symps;
		}

		// Output probes and stats
		this->probes_category_return_capacity[label]->put(category_return_capacity_symps);
		this->category_return_remaining_capacity[label] = category_return_capacity_symps;
	}

	//Output probes and stats
	this->probe_gw_return_total_capacity->put(gw_return_total_capacity_symps);
	this->gw_remaining_capacity = gw_return_total_capacity_symps;

	return true;
}

std::shared_ptr<Probe<int>> DamaCtrlRcs2::generateGwCapacityProbe(std::string name) const
{
	return Output::Get()->registerProbe<int>(output_prefix + "Up/Return total capacity." + name,
	                                         "Symbols per frame", true, SAMPLE_LAST);
}

std::shared_ptr<Probe<int>> DamaCtrlRcs2::generateCategoryCapacityProbe(std::string category_label,
                                                                        std::string name) const
{
	return Output::Get()->registerProbe<int>(output_prefix + category_label + ".Up/Return capacity.Total." + name,
	                                         "Symbols per frame", true, SAMPLE_LAST);
}

std::shared_ptr<Probe<int>> DamaCtrlRcs2::generateCarrierCapacityProbe(std::string category_label,
                                                                       unsigned int carrier_id,
                                                                       std::string name) const
{
	return Output::Get()->registerProbe<int>(output_prefix + category_label + ".Up/Return capacity.Carrier" +
	                                         std::to_string(carrier_id) + "." + name,
	                                         "Symbols per frame", true, SAMPLE_LAST);
}
