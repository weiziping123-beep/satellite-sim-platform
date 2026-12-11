/*
 * OpenSAND is an emulation testbed aiming to represent in a cost effective way a
 * satellite telecommunication system for research and engineering activities.
 *
 * This file is part of the OpenSAND testbed.
 *
 * LoadAwareCarrier（2026-11-07）：载波选择策略接口——
 * 将 DamaCtrlRcs2::updateWaveForms 的"上调评估段"抽象为可替换策略，
 * 避免在核心决策代码中堆积条件分支。策略只负责"候选组选择"（上调/负载迁移），
 * 不介入降级回退（既有 reason 2/3/4 路径两策略共用）、DAMA 受理与公平分配。
 *
 * 红线：决策输入全部来自引擎真实量（getNearestFmtId / 组池容量 / PhyCarrier
 * 每超帧分配记账）；禁止以 Kbps 折算或 plan_kbit 口径替代符号记账。
 */

#ifndef _CARRIER_SELECTION_STRATEGY_H_
#define _CARRIER_SELECTION_STRATEGY_H_

#include <vector>
#include <deque>
#include <string>


/**
 * 载波组信息（决策输入；由调用方逐超帧构建）
 */
struct CarrierGroupInfo
{
	unsigned int group_id;           ///< 波形组 ID（return_band 载波项序号，v5 语义）
	unsigned int servable_fmt;       ///< getNearestFmtId(required_fmt)：0 = 该组不可服务
	unsigned int total_capacity_sym; ///< 组池容量 C_j（Sym/帧，ceil(符号率×超帧时长)）
	bool is_current;                 ///< 是否终端当前所在组
};


/**
 * 负载观测样本（每超帧一次；S_j 为调度器第一手记账）
 */
struct CarrierLoadSample
{
	unsigned int group_id;
	unsigned int superframe_sf;
	double allocated_sym;            ///< 上一超帧该组映射物理载波 getAllocatedSym()
	double capacity_sym;             ///< C_j（冗余携带，观测/对账用）
};


/**
 * 决策输入（含既有候选/驻留状态，策略为纯函数式评估）
 */
struct CarrierSelectionInput
{
	unsigned int required_fmt;
	unsigned int current_group;
	unsigned int current_servable_fmt; ///< available_fmt（当前组可服务的服务档）
	unsigned int superframe_sf;
	double terminal_demand_sym;        ///< S_term：终端上一超帧实分配符号（等效率域迁移预算）
	bool has_candidate;               ///< 既有候选状态（TerminalContextDamaRcs）
	unsigned int existing_candidate_group;
	unsigned int candidate_count;
	unsigned int last_switch_sf;
	std::vector<CarrierGroupInfo> groups;
};


/**
 * 决策输出：候选组 + 确认/驻留阈值（状态机登记仍由调用方统一执行，
 * 与 v5 既有结构完全一致——策略不持有终端状态，保证 ABI 零变更）
 */
struct CarrierSelectionDecision
{
	bool has_candidate{false};
	unsigned int candidate_group{0};
	unsigned int candidate_fmt{0};      ///< 迁移后服务档（fmt 上调=更高档；负载迁移=不变档）
	unsigned int confirm_sf_required{0};
	unsigned int dwell_sf_required{0};
	unsigned int reason_confirmed{5};   ///< 5 = fmt 上调 / 7 = 负载迁移
	unsigned int reason_pending{6};    ///< 6 / 8
	double current_util{0.0};           ///< 观测：当前组平滑负载率（joint 第二级填写）
	double projected_util{0.0};         ///< 观测：候选组预测负载率
};


/**
 * @class CarrierSelectionStrategy
 * @brief 载波选择策略接口（策略模式）
 *
 * 实现约束：
 *  - evaluate() 必须为无副作用纯评估（可离线重放/单元测试）；
 *  - observeSuperframe() 仅允许维护策略内部平滑窗口（每超帧一次）；
 *  - 降级（当前组不可服务）不归策略管，由 updateWaveForms 既有回退逻辑承担；
 *  - 链路质量绝对优先：任何实现不得为负载均衡迁入服务档更低的组。
 */
class CarrierSelectionStrategy
{
public:
	virtual ~CarrierSelectionStrategy() = default;

	/// 策略名（日志/探针观测用）
	virtual const char *name() const = 0;

	/// 每超帧负载观测（默认无操作；联合感知实现滑动平均窗口）
	virtual void observeSuperframe(const std::vector<CarrierLoadSample> &samples)
	{
		(void)samples;
	}

	/// 上调/负载迁移候选评估
	virtual CarrierSelectionDecision evaluate(const CarrierSelectionInput &in) = 0;

	/// 登录期初始组选择（返回 -1 = 由调用方走 v5 轮询）
	virtual int pickInitialGroup(const std::vector<CarrierGroupInfo> &groups)
	{
		(void)groups;
		return -1;
	}
};

#endif // _CARRIER_SELECTION_STRATEGY_H_
