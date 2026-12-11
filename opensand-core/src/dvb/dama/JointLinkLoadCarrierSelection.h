/*
 * OpenSAND is an emulation testbed aiming to represent in a cost effective way a
 * satellite telecommunication system for research and engineering activities.
 *
 * This file is part of the OpenSAND testbed.
 *
 * LoadAwareCarrier（2026-11-07）：链路质量与负载联合感知策略
 * （Joint Link Quality and Load-Aware Carrier Selection）。
 *
 * 两级优先结构（链路质量绝对优先，见 docs/LoadAwareCarrier/01 §3.1）：
 *  第一级 = v5 上调规则逐字保留（严格更高 fmt；并列取容量大者；v5 确认/驻留）；
 *  第二级 = 等效率域负载均衡（仅当无严格更高 fmt 时）：
 *    L = { 可服务 ∧ 服务档 == 当前服务档 ∧ 非当前组 }
 *    U_proj(j) = (S̃_j + S_term) / C_j            （迁移后预测负载）
 *    U_cur     = S̃_cur / C_cur                     （当前平滑负载）
 *    触发：U_cur − U_proj(best) ≥ load_balance_threshold
 *         ∧ U_proj(best) ≤ max_projected_utilization
 *         ∧ S_term > 0（零需求终端不迁移——CRA 恒有分配，此门为防御性规则）
 *    并列 tie-break：U_proj 严格更小者，相同取组 ID 升序（遍历序即配置序）
 *  防抖参数独立（load_confirm_sf / load_min_dwell_sf / load_smoothing_window），
 *  不覆盖 v5 的 carrier_switch_confirm_sf / min_dwell_sf。
 *
 * S̃_j 为 S_j（PhyCarrier::getAllocatedSym，上一超帧调度器第一手记账）在
 * load_smoothing_window 超帧上的滑动平均，窗口由本类持有（核心无状态变更）。
 * 原因码：7 = 负载迁移已确认，8 = 负载迁移待确认。
 */

#ifndef _JOINT_LINK_LOAD_CARRIER_SELECTION_H_
#define _JOINT_LINK_LOAD_CARRIER_SELECTION_H_

#include "CarrierSelectionStrategy.h"

#include <deque>
#include <map>


class JointLinkLoadCarrierSelection: public CarrierSelectionStrategy
{
public:
	JointLinkLoadCarrierSelection(unsigned int fmt_confirm_sf, unsigned int fmt_dwell_sf,
	                              double load_threshold, unsigned int load_confirm_sf,
	                              unsigned int load_dwell_sf, unsigned int smoothing_window,
	                              double max_proj_util)
		: fmt_confirm_sf(fmt_confirm_sf), fmt_dwell_sf(fmt_dwell_sf),
		  load_threshold(load_threshold), load_confirm_sf(load_confirm_sf),
		  load_dwell_sf(load_dwell_sf), smoothing_window(smoothing_window),
		  max_proj_util(max_proj_util) {}

	const char *name() const override { return "joint_link_load"; }

	void observeSuperframe(const std::vector<CarrierLoadSample> &samples) override
	{
		for(auto &&s: samples)
		{
			auto &buf = this->load_window[s.group_id];
			buf.push_back(s.allocated_sym);
			unsigned int win = this->smoothing_window ? this->smoothing_window : 1;
			while(buf.size() > win)
			{
				buf.pop_front();
			}
		}
	}

	CarrierSelectionDecision evaluate(const CarrierSelectionInput &in) override
	{
		CarrierSelectionDecision dec;

		// ---- 第一级：链路质量上调（v5 逐字语义，含静态模式门槛） ----
		if(this->fmt_confirm_sf > 0)
		{
			unsigned int best_fmt = in.current_servable_fmt;
			unsigned int best_group = in.current_group;
			unsigned int best_capa = 0;
			bool has_better = false;
			for(auto &&g: in.groups)
			{
				if(g.servable_fmt == 0 || g.servable_fmt <= in.current_servable_fmt)
				{
					continue;
				}
				unsigned int capa = g.total_capacity_sym;
				if(!has_better || g.servable_fmt > best_fmt
				   || (g.servable_fmt == best_fmt && capa > best_capa))
				{
					best_fmt = g.servable_fmt;
					best_group = g.group_id;
					best_capa = capa;
					has_better = true;
				}
			}
			if(has_better)
			{
				dec.has_candidate = true;
				dec.candidate_group = best_group;
				dec.candidate_fmt = best_fmt;
				dec.confirm_sf_required = this->fmt_confirm_sf;
				dec.dwell_sf_required = this->fmt_dwell_sf;
				dec.reason_confirmed = 5;
				dec.reason_pending = 6;
				return dec;
			}
		}

		// ---- 第二级：等效率域负载均衡 ----
		if(this->load_confirm_sf == 0)
		{
			return dec; // 负载迁移关闭
		}
		const double demand = in.terminal_demand_sym;
		if(demand <= 0.0)
		{
			return dec; // 零需求终端不迁移（防御；CRA 恒有分配时此门不触发）
		}

		// 当前组平滑负载率
		double cur_util = 0.0;
		for(auto &&g: in.groups)
		{
			if(g.is_current)
			{
				cur_util = (g.total_capacity_sym > 0)
				           ? this->smoothed(g.group_id) / g.total_capacity_sym : 0.0;
				break;
			}
		}

		// 候选组预测负载最小者
		int best = -1;
		double best_util = 0.0;
		for(auto &&g: in.groups)
		{
			if(g.is_current || g.servable_fmt != in.current_servable_fmt)
			{
				continue; // 排除当前组与更低/不可服务组（链路质量优先）
			}
			if(g.total_capacity_sym == 0)
			{
				continue;
			}
			const double u_proj =
			    (this->smoothed(g.group_id) + demand) / g.total_capacity_sym;
			if(u_proj > this->max_proj_util)
			{
				continue; // 容量守卫：迁入后不得超过最大允许负载率
			}
			if(best < 0 || u_proj < best_util)
			{
				best = static_cast<int>(g.group_id);
				best_util = u_proj;
			}
		}

		// 触发门槛：U_cur − U_proj ≥ threshold（ε=1e-9 容差——数学上恰达阈值的
		// 边界值不因 IEEE 舍入被拒，如 0.35−0.30；对实际负载量级无影响）
		if(best >= 0 && (cur_util - best_util) >= (this->load_threshold - 1e-9))
		{
			dec.has_candidate = true;
			dec.candidate_group = static_cast<unsigned int>(best);
			dec.candidate_fmt = in.current_servable_fmt; // 等效率域：服务档不变
			dec.confirm_sf_required = this->load_confirm_sf;
			dec.dwell_sf_required = this->load_dwell_sf;
			dec.reason_confirmed = 7; // load-balance switch confirmed
			dec.reason_pending = 8;   // load-balance switch pending
			dec.current_util = cur_util;
			dec.projected_util = best_util;
		}
		return dec;
	}

	/**
	 * 登录期初始组（T3）：可行组中平滑负载最低者；并列取组 ID 升序。
	 * 无观测历史（首个终端）时全部为 0 → 最低可行组 ID，确定性成立。
	 */
	int pickInitialGroup(const std::vector<CarrierGroupInfo> &groups) override
	{
		int best = -1;
		double best_util = 0.0;
		for(auto &&g: groups)
		{
			if(g.servable_fmt == 0 || g.total_capacity_sym == 0)
			{
				continue;
			}
			const double u = this->smoothed(g.group_id) / g.total_capacity_sym;
			if(best < 0 || u < best_util)
			{
				best = static_cast<int>(g.group_id);
				best_util = u;
			}
		}
		return best;
	}

	/// 平滑负载 S̃_j（无观测历史返回 0）
	double smoothed(unsigned int group_id) const
	{
		auto it = this->load_window.find(group_id);
		if(it == this->load_window.end() || it->second.empty())
		{
			return 0.0;
		}
		double sum = 0.0;
		for(auto v: it->second)
		{
			sum += v;
		}
		return sum / static_cast<double>(it->second.size());
	}

private:
	unsigned int fmt_confirm_sf;
	unsigned int fmt_dwell_sf;
	double load_threshold;
	unsigned int load_confirm_sf;
	unsigned int load_dwell_sf;
	unsigned int smoothing_window;
	double max_proj_util;

	/// group_id → 滑动窗口（load_smoothing_window 超帧）
	std::map<unsigned int, std::deque<double>> load_window;
};

#endif // _JOINT_LINK_LOAD_CARRIER_SELECTION_H_
