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
 * @file    DamaCtrl.h
 * @brief   This class defines the DAMA controller interfaces
 * @author  Audric Schiltknecht / Viveris Technologies
 * @author  Aurelien DELRIEU <adelrieu@toulouse.viveris.com>
 */

#ifndef DAMA_CONTROLLER_H
#define DAMA_CONTROLLER_H


#include "Sac.h"
#include "Ttp.h"
#include "TerminalContextDama.h"
#include "TerminalCategoryDama.h"
#include "StFmtSimu.h"
#include "PepRequest.h"
#include "OpenSandFrames.h"
#include "Logon.h"
#include "Logoff.h"

#include <cstdio>
#include <map>
#include <string>


class OutputLog;
template<typename> class Probe;


/**
 * @class DamaCtrl
 * @brief Define methods to process DAMA request in the NCC.
 *
 * This class is an abstract clas used as a common central point
 * for implementing a set of DAMA.
 *
 */
class DamaCtrl
{
public:
	// Ctor & Dtor
	DamaCtrl( spot_id_t spot);
	virtual ~DamaCtrl();


	// Initialization
	/**
	 * @brief  Initialize DAMA controller
	 *
	 * @param   frame_duration          duration of the frame.
	 * @param   rbdc_timeout_sf         RBDC timeout in superframe number.
	 * @param   fca_kbps                The FCA maximum value (in kbits/s)
	 * @param   categories              pointer to category list.
	 * @param   terminal_affectation    mapping of terminal Id <-> category
	 * @param   default_category        default category for non-affected
	 *                                  terminals
	 * @param   input_sts               The list of Sts with modcod information for input
	 * @param   input_modcod_def        The MODCOD definition table for input link
	 * @param   simulated               Whether there is simulated requests
	 * @return  true on success, false otherwise.
	 */
	virtual bool initParent(time_us_t frame_duration,
	                        time_sf_t rbdc_timeout_sf,
	                        rate_kbps_t fca_kbps,
	                        TerminalCategories<TerminalCategoryDama> categories,
	                        TerminalMapping<TerminalCategoryDama> terminal_affectation,
	                        std::shared_ptr<TerminalCategoryDama> default_category,
	                        std::shared_ptr<const StFmtSimuList> input_sts,
	                        FmtDefinitionTable *const input_modcod_def,
	                        bool simulated);

	// Protocol frames processing

	/**
	 * @brief  Process a Logon request frame.
	 *
	 * @param   logon  logon request.
	 * @return  true on success, false otherwise.
	 */
	virtual bool hereIsLogon(Rt::Ptr<LogonRequest> logon);

	/**
	 * @brief  Process a Logoff request frame.
	 *
	 * @param   logoff  logoff request.
	 * @return  true on success, false otherwise.
	 */
	virtual bool hereIsLogoff(Rt::Ptr<Logoff> logoff);

	/**
	 * @brief  Process a SAC frame.
	 * @warning Should set enable_rbdc or enable_vbdc to true depending on
	 *          the type of CR it receives
	 *
	 * @param   sac             SAC frame.
	 * @return  true on success, false otherwise.
	 */
	virtual bool hereIsSAC(Rt::Ptr<Sac> sac) = 0;

	/**
	 * @brief  Build the TTP frame.
	 *
	 * @param   ttp  the TTP built.
	 * @return  true on succes, false otherwise.
	 */
	virtual bool buildTTP(Ttp &ttp) = 0;

	/**
	 * @brief  Apply a PEP command
	 *         Update the ST resources allocations according to given PEP request
	 *
	 * @param   request  PEP request
	 * @return  true on success, false otherwise
	 */
	virtual bool applyPepCommand(std::unique_ptr<PepRequest> request) = 0;

	/**
	 * @brief  To be called on each SuperFrame change (when SOF is received)
	 *
	 * @param   superframe_number_sf  frame number
	 * @return  true on success, false otherwise
	 */
	virtual bool runOnSuperFrameChange(time_sf_t superframe_number_sf);

	/**
	 * @brief  Update the DAMA statistics
	 *         Called each frame
	 *
	 * @param period_ms  The period of statistics refreshing
	 */
	void updateStatistics(time_ms_t period_ms);
	
	/**
	 * @brief  Update the required FMTs
	 */
	virtual void updateRequiredFmts() = 0;

	/**
	 * @brief Set the file for simulation statistic and events record
	 *
	 * @param event_stream  The events file
	 */
	virtual void setRecordFile(std::ostream *event_stream);

	/**
	 * @brief  Set carrier switching policy（fix 2026-10-27 v5：动态载波选择配置）
	 *
	 * @param confirm_sf  连续确认超帧数：候选组需连续优于当前组 N 个超帧才执行
	 *                   上调切换；0 = 关闭上调切换（静态模式，仅登录期轮询分配
	 *                   + 既有不可用回退，行为与 v4 兼容）
	 * @param dwell_sf    最小驻留超帧数：两次主动切换间的最小间隔（不可用回退
	 *                   不受限，保安全降级即时性）；0 = 不限制
	 */
	void setCarrierSwitchPolicy(unsigned int confirm_sf, unsigned int dwell_sf)
	{
		this->carrier_switch_confirm_sf = confirm_sf;
		this->carrier_switch_dwell_sf = dwell_sf;
	}

	/**
	 * @brief  Set the carrier selection strategy name（fix 2026-11-07
	 *         LoadAwareCarrier：链路质量+负载联合感知策略注入）
	 *
	 * @param strategy  "legacy_modcod"（缺省，v5 上调行为逐字等价）
	 *                 或 "joint_link_load"（两级联合感知；启动校验通过才
	 *                 启用第二级负载均衡，失败自动回退 Legacy，绝不静默降级）
	 */
	void setCarrierSelectionStrategy(const std::string &strategy)
	{
		this->carrier_selection_joint = (strategy == "joint_link_load");
	}

	/**
	 * @brief  Set load-aware algorithm parameters（负载迁移防抖参数，
	 *         独立于 v5 carrier_switch_confirm_sf/min_dwell_sf，不覆盖既有参数）
	 */
	void setLoadAwareParams(double load_balance_threshold,
	                        unsigned int load_confirm_sf,
	                        unsigned int load_min_dwell_sf,
	                        unsigned int load_smoothing_window,
	                        double max_projected_utilization)
	{
		this->load_balance_threshold = load_balance_threshold;
		this->load_confirm_sf = load_confirm_sf;
		this->load_min_dwell_sf = load_min_dwell_sf;
		this->load_smoothing_window = load_smoothing_window;
		this->max_projected_utilization = max_projected_utilization;
	}

	/**
	 * @brief    Get a pointer to the categories
	 * @warning  the categories can be modified
	 *
	 * @return   pointer to the categories
	 */
	TerminalCategories<TerminalCategoryDama> *getCategories();

protected:
	/**
	 * @brief 	Init the output probes and stats
	 *
	 * @return	true on success, false otherwise.
	 */
	bool initOutput();

	/**
	 * @brief  Generate a probe for Gw capacity
	 *
	 * @param name            the probe name
	 * @return                the probe
	 */
	virtual std::shared_ptr<Probe<int>> generateGwCapacityProbe(std::string name) const = 0;

	/**
	 * @brief  Generate a probe for category capacity
	 *
	 * @param name            the probe name
	 * @param category_label  the category label
	 * @return                the probe
	 */
	virtual std::shared_ptr<Probe<int>> generateCategoryCapacityProbe(
		std::string category_label,
		std::string name) const = 0;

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
		std::string name) const = 0;

	/**
	 * @brief  Create a terminal context.
	 *
	 * @param   terminal        The terminal to create
	 * @param   tal_id          Id of the terminal.
	 * @param   cra_kbps        CRA of the terminal (kb/s).
	 * @param   max_rbdc_kbps   maximum RBDC value (kb/s).
	 * @param   rbdc_timeout_sf RBDC timeout (in superframe number).
	 * @param   max_vbdc_kb     maximum VBDC value (in kbits).
	 * @return  true on success, false otherwise.
	 */
	virtual bool createTerminal(std::shared_ptr<TerminalContextDama> &terminal,
	                            tal_id_t tal_id,
	                            rate_kbps_t cra_kbps,
	                            rate_kbps_t max_rbdc_kbps,
	                            time_sf_t rbdc_timeout_sf,
	                            vol_kb_t max_vbdc_kb) = 0;

	/**
	 * @brief  Reset the capacity of carriers
	 *
	 * @return  true on success, false otherwise
	 */
	virtual bool resetCarriersCapacity() = 0;

	/**
	 * @brief  Update all wave forms.
	 *
	 * @return  true on success, false otherwise.
	 */
	virtual bool updateWaveForms() = 0;

	/**
	 * @brief Compute the terminals alllocations, it allocates exactly what
	 *        have been asked using internal requests, TBTP and contexts.
	 * After te termianls allocations, TBTP is completed and context is reinitialized
	 *
	 * @return true on success, false otherwise
	 */
	bool computeTerminalsAllocations();

	/**
	 * @brief  Reset all terminals allocations.
	 *
	 * @return  true on success, false otherwize
	 */
	virtual bool resetTerminalsAllocations() = 0;

	/**
	 * @brief Compute the terminals CRA allocation
	 */
	virtual bool computeTerminalsCraAllocation() = 0;

	/**
	 * @brief Compute the terminals RBDC allocation
	 */
	virtual bool computeTerminalsRbdcAllocation() = 0;

	/**
	 * @brief Compute the terminals VBDC allocation
	 */
	virtual bool computeTerminalsVbdcAllocation() = 0;

	/**
	 * @brief Compute the terminals FCA allocation
	 */
	virtual bool computeTerminalsFcaAllocation() = 0;

	/**
	 * @brief Get the context of terminal
	 *
	 * @param tal_id      The terminal id
	 * @return            The context of the terminal
	 *
	 */
	virtual std::shared_ptr<TerminalContextDama> getTerminalContext(tal_id_t tal_id) const;

	// Output Log
	std::shared_ptr<OutputLog> log_init;
	std::shared_ptr<OutputLog> log_logon;
	std::shared_ptr<OutputLog> log_super_frame_tick;
	std::shared_ptr<OutputLog> log_run_dama;
	std::shared_ptr<OutputLog> log_sac;
	std::shared_ptr<OutputLog> log_ttp;
	std::shared_ptr<OutputLog> log_pep;
	std::shared_ptr<OutputLog> log_fmt;

	/** Flag if init of THIS DAMA class (DamaCtrl) has been done */
	bool is_parent_init;

	// Helper to simplify context manipulation
	typedef std::map<tal_id_t, std::shared_ptr<TerminalContextDama>> DamaTerminalList;

	/** List of registered terminals */
	DamaTerminalList terminals;

	/** Current SuperFrame number */
	time_sf_t current_superframe_sf;

	/** frame duration (in ms) */
	time_us_t frame_duration;

	/** RBDC request timeout (in superframe number) */
	time_sf_t rbdc_timeout_sf;

	/** The maximum available FCA (kbits/s) */
	rate_kbps_t fca_kbps;

	// fix 2026-10-27 v5：动态载波选择策略参数（缺省 0/0 = 静态模式，与 v4 兼容）
	/** 上调切换连续确认超帧数（0=关闭上调切换） */
	unsigned int carrier_switch_confirm_sf;
	/** 主动切换最小驻留超帧数（0=不限制；不可用回退不受限） */
	unsigned int carrier_switch_dwell_sf;

	// fix 2026-11-07 LoadAwareCarrier：链路质量+负载联合感知策略参数（缺省 = Legacy）
	/** 策略为 joint_link_load（true）或 legacy_modcod（false，缺省） */
	bool carrier_selection_joint{false};
	/** 负载迁移触发阈值：当前组平滑负载 − 候选预测负载 ≥ 阈值才评估迁移 */
	double load_balance_threshold{0.05};
	/** 负载迁移候选连续确认超帧数（0=关闭负载迁移；独立于 v5 confirm_sf） */
	unsigned int load_confirm_sf{38};
	/** 负载迁移最小驻留超帧数（0=不限制；独立于 v5 dwell_sf） */
	unsigned int load_min_dwell_sf{380};
	/** 负载滑动平均窗口（超帧数；与 ACM 刷新 1000 ms 同步缺省 38） */
	unsigned int load_smoothing_window{38};
	/** 迁入后最大允许预测负载率（容量守卫，与 first-fit 截断双保险） */
	double max_projected_utilization{0.90};

	/** Whether RBDC requests are enabled */
	bool enable_rbdc;

	/** Whether VBDC requests are enabled */
	bool enable_vbdc;

	/** Available bandplan (in kHz) */
	freq_khz_t available_bandplan_khz;

	/** List of terminal category configurations. */
	TerminalCategories<TerminalCategoryDama> categories;

	/**
	 * Mapping terminal <-> category.
	 * Used on terminal registration, since the terminal's category is only
	 * defined in the configuration file, which is read by the DVB bloc.
	 */
	TerminalMapping<TerminalCategoryDama> terminal_affectation;

	/**
	 * Default terminal category.
	 * Used on terminals which are not affected to any specific category.
	 */
	std::shared_ptr<TerminalCategoryDama> default_category;

	/** list of Sts with modcod informations for input link */
	std::shared_ptr<const StFmtSimuList> input_sts;

	/** Fmt Definition table for input link */
	FmtDefinitionTable *input_modcod_def;

	/** Whethter we used simulated requests */
	bool simulated;

	/// if set to other than NULL, the fd where recording events
	std::ostream* event_file;
	template<typename Arg, typename... Args>
	void record_event(Arg&& arg, Args&&... args);

	/// Output probe and stats

	typedef std::map<tal_id_t, std::shared_ptr<Probe<int> > > ProbeListPerTerminal;
	typedef std::map<std::string, std::shared_ptr<Probe<int> > > ProbeListPerCategory;
	typedef std::map<unsigned int, std::shared_ptr<Probe<int> > > ProbeListPerCarrier;
	typedef std::map<std::string, ProbeListPerCarrier> ProbeListPerCategoryPerCarrier;

	/* RBDC request number */
	std::shared_ptr<Probe<int>> probe_gw_rbdc_req_num;
	int gw_rbdc_req_num;

	/* RBDC requested capacity */
	std::shared_ptr<Probe<int>> probe_gw_rbdc_req_size;

	/* VBDC request number */
	std::shared_ptr<Probe<int>> probe_gw_vbdc_req_num;
	int gw_vbdc_req_num;

	/* VBDC requested capacity */
	std::shared_ptr<Probe<int>> probe_gw_vbdc_req_size;

	/* Allocated resources */
		// CRA
	std::shared_ptr<Probe<int>> probe_gw_cra_alloc;
	int gw_cra_alloc_kbps;
		// CRA by ST
	ProbeListPerTerminal probes_st_cra_alloc;
		// RBDC total
	std::shared_ptr<Probe<int>> probe_gw_rbdc_alloc;
		// RBDC by ST
	ProbeListPerTerminal probes_st_rbdc_alloc;
	// RBDC requested capacity by ST（fix 2026-10-23：逐终端 CR 受理探针）
	ProbeListPerTerminal probes_st_rbdc_req;
		// RBDC max
	std::shared_ptr<Probe<int>> probe_gw_rbdc_max;
	int gw_rbdc_max_kbps;
		// RBDC max by ST
	ProbeListPerTerminal probes_st_rbdc_max;
		// VBDC	total
	std::shared_ptr<Probe<int>> probe_gw_vbdc_alloc;
		// VBDC by ST
	ProbeListPerTerminal probes_st_vbdc_alloc;
		// FCA total
	std::shared_ptr<Probe<int>> probe_gw_fca_alloc;
		// FCA by ST
	ProbeListPerTerminal probes_st_fca_alloc;

	// ---- fix 2026-10-26 P2（观测补丁，不改任何决策逻辑）：载波选择决策观测探针 ----
	// 记录 updateWaveForms 每超帧实际作出的决策：选择前后波形组/容量池 ID、
	// 服务/所需 MODCOD、切换事件计数（SAMPLE_SUM，统计周期内切换次数）、决策原因码
	//（1=当前组可服务保持 2=切至可满足所需格式的组 3=回退最近可用组 4=无可行组不分配）、
	// 候选组可行掩码（bit i=类别内第 i 个组 getNearestFmtId(required)!=0）。
	// 注意：组 ID 为频带项配置序号（GW 侧容量记账概念），非物理载波标识。
		// carrier group id（决策后）by ST
	ProbeListPerTerminal probes_st_carrier_group;
		// carrier group id（决策前）by ST
	ProbeListPerTerminal probes_st_carrier_group_before;
		// served MODCOD（决策后）by ST
	ProbeListPerTerminal probes_st_served_modcod;
		// served MODCOD（决策前）by ST
	ProbeListPerTerminal probes_st_served_modcod_before;
		// required MODCOD（CNI 量化推出的所需格式）by ST
	ProbeListPerTerminal probes_st_required_modcod;
		// carrier switch events per output period by ST
	ProbeListPerTerminal probes_st_carrier_switch_count;
		// carrier switch reason code by ST
	ProbeListPerTerminal probes_st_carrier_switch_reason;
		// carrier candidates feasible bitmask by ST
	ProbeListPerTerminal probes_st_carrier_candidates;
	// carrier up-switch candidate group by ST（fix 2026-10-27 v5）
	ProbeListPerTerminal probes_st_carrier_candidate_group;

	// fix 2026-11-01 Phase4-MB：动态载波选择观测探针（纯观测，每超帧 put，
	// 与 v5 探针同模式）。allocated_phy=本超帧实际分配的物理载波 ID（组跟随
	// 映射结果）；phy_switch_count=会话累计物理载波切换次数（B3 切换执行
	// 证据）；capacity_exhausted=会话累计载波容量截断次数（B5 原因码 9 观测）。
	ProbeListPerTerminal probes_st_allocated_phy;
	ProbeListPerTerminal probes_st_phy_switch_count;
	ProbeListPerTerminal probes_st_capacity_exhausted;

	// fix 2026-11-05 v6：TTP 时隙计划观测探针（纯观测，7 项/终端，SAMPLE_LAST）。
	// 语义：CSV 行值 = 输出周期末最后一个超帧的完整计划；区间半开
	// [start, start+count)，时隙/符号的起点与长度分开记录，结束位置由消费端计算。
	// 物理载波 ID 复用 probes_st_allocated_phy（同一观测块 put，天然对齐）。
	ProbeListPerTerminal probes_st_ttp_superframe;
	ProbeListPerTerminal probes_st_ttp_frame_id;
	ProbeListPerTerminal probes_st_ttp_slot_start;
	ProbeListPerTerminal probes_st_ttp_slot_count;
	ProbeListPerTerminal probes_st_ttp_sym_start;
	ProbeListPerTerminal probes_st_ttp_sym_count;
	ProbeListPerTerminal probes_st_ttp_plan_kbit;

	/* Logged ST number  */
	std::shared_ptr<Probe<int>> probe_gw_st_num;
	int gw_st_num;

		// Total and unused capacity
	std::shared_ptr<Probe<int>> probe_gw_return_total_capacity;
	std::shared_ptr<Probe<int>> probe_gw_return_remaining_capacity;
	int gw_remaining_capacity;
		// Capacity per category
	ProbeListPerCategory probes_category_return_capacity;
	ProbeListPerCategory probes_category_return_remaining_capacity;
	std::map<std::string, int> category_return_remaining_capacity;
		// Capacity per carrier
	ProbeListPerCategoryPerCarrier probes_carrier_return_capacity;
	ProbeListPerCategoryPerCarrier probes_carrier_return_remaining_capacity;
	std::map<std::string, std::map<unsigned int, int> >  carrier_return_remaining_capacity;

	// Spot ID
	spot_id_t spot_id;

	std::string output_prefix;
};


template<typename Arg, typename... Args>
void DamaCtrl::record_event(Arg&& arg, Args&&... args)
{
	if (this->event_file)
	{
		(*event_file) << "SF" << this->current_superframe_sf << ' ' << std::forward<Arg>(arg);
		(((*event_file) << std::forward<Args>(args)), ...);
		(*event_file) << "\n";
	}
}


#endif
