/*
 * OpenSAND is an emulation testbed aiming to represent in a cost effective way a
 * satellite telecommunication system for research and engineering activities.
 *
 * This file is part of the OpenSAND testbed.
 *
 * LoadAwareCarrier（2026-11-07）：传统 MODCOD 自适应策略——
 * DamaCtrlRcs2::updateWaveForms 原 v5 上调评估段（原 878-939 行）的逐字迁移，
 * 行为等价由离线回归保证（05 文档）。header-only，零构建系统变更。
 *
 * 语义（与 v5 完全一致）：
 *  - 仅当 confirm_sf > 0（动态模式）时评估；0 = 静态模式无候选；
 *  - 候选 = 服务格式严格高于当前服务档的组（fmt_dyn <= available_fmt 跳过）；
 *  - 同格式并列取组容量（getTotalCapacity）大者；
 *  - 确认/驻留阈值使用 v5 参数（carrier_switch_confirm_sf/min_dwell_sf）。
 */

#ifndef _LEGACY_MODCOD_CARRIER_SELECTION_H_
#define _LEGACY_MODCOD_CARRIER_SELECTION_H_

#include "CarrierSelectionStrategy.h"


class LegacyModcodCarrierSelection: public CarrierSelectionStrategy
{
public:
	LegacyModcodCarrierSelection(unsigned int confirm_sf, unsigned int dwell_sf)
		: confirm_sf(confirm_sf), dwell_sf(dwell_sf) {}

	const char *name() const override { return "legacy_modcod"; }

	CarrierSelectionDecision evaluate(const CarrierSelectionInput &in) override
	{
		CarrierSelectionDecision dec;
		if(this->confirm_sf == 0)
		{
			// 静态模式（缺省）：不上调，无候选——与 v4/v5 confirm_sf=0 行为一致
			return dec;
		}
		unsigned int best_fmt = in.current_servable_fmt;
		unsigned int best_group = in.current_group;
		unsigned int best_capa = 0;
		bool has_better = false;
		for(auto &&g: in.groups)
		{
			if(g.servable_fmt == 0 || g.servable_fmt <= in.current_servable_fmt)
			{
				continue; // 不可行，或不超过当前服务格式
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
			dec.confirm_sf_required = this->confirm_sf;
			dec.dwell_sf_required = this->dwell_sf;
			dec.reason_confirmed = 5; // up-switch confirmed
			dec.reason_pending = 6;   // up-switch pending
		}
		return dec;
	}

private:
	unsigned int confirm_sf;
	unsigned int dwell_sf;
};

#endif // _LEGACY_MODCOD_CARRIER_SELECTION_H_
