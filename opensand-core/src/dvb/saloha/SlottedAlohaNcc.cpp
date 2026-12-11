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
 * @file SlottedAlohaNcc.cpp
 * @brief The Slotted Aloha
 * @author Vincent WINKEL <vincent.winkel@thalesaleniaspace.com> <winkel@live.fr>
 * @author Julien BERNARD / Viveris Technologies
 */

#include "SlottedAlohaNcc.h"
#include "SlottedAlohaFrame.h"
#include "SlottedAlohaAlgo.h"
#include "SlottedAlohaPacketCtrl.h"
#include "SlottedAlohaAlgoDsa.h"
#include "SlottedAlohaAlgoCrdsa.h"
#include "OpenSandModelConf.h"

#include <stdlib.h>
#include <math.h>
#include <cstdio>
#include <opensand_rt/Types.h>
// fix 8.2.0 (saloha return-link src recovery): infrastructure MAC↔tal table
#include "OpenSandModelConf.h"
#include "SarpTable.h"
#include "Ethernet.h"


// functor for SlottedAlohaPacket comparison
//

SlottedAlohaNcc::SlottedAlohaNcc():
	SlottedAloha(),
	categories(),
	terminal_affectation(),
	default_category(nullptr),
	spot_id(0),
	terminals(),
	algo(nullptr),
	simu()
{
}

SlottedAlohaNcc::~SlottedAlohaNcc()
{
	this->categories.clear();
	this->terminals.clear();
	this->terminal_affectation.clear();
	this->simu.clear();
}

// fix 8.2.0: recover the ST id from the source MAC of a raw Ethernet frame.
// The return-link saloha data path carries Ethernet frames that never went
// through a RLE encapsulation, so the tal id is found with the SARP table
// built from the infrastructure configuration.
tal_id_t SlottedAlohaNcc::lookupTerminalByMac(const Rt::Data &frame_data) const
{
	static std::map<std::string, tal_id_t> mac_to_tal;
	static bool initialized = false;
	if (!initialized)
	{
		initialized = true;
		SarpTable conf_sarp;
		if (OpenSandModelConf::Get()->getSarp(conf_sarp))
		{
			// probe the valid tal id range for terminal and gateway MACs
			for (tal_id_t probe = 0; probe < 32; ++probe)
			{
				std::vector<MacAddress> macs;
				if (conf_sarp.getMacByTal(probe, macs))
				{
					for (auto &&mac : macs)
					{
						auto str = mac.str();
						// skip wildcard/multicast entries (contain '*')
						if (str.find('*') == std::string::npos)
						{
							mac_to_tal.emplace(str, probe);
						}
					}
				}
			}
		}
	}

	tal_id_t tal_id = 0;
	const MacAddress src_mac = Ethernet::getSrcMac(frame_data);
	const std::string mac_str = src_mac.str();
	auto found = mac_to_tal.find(mac_str);
	if (found != mac_to_tal.end())
	{
		tal_id = found->second;
	}
	fprintf(stderr, "[SA-DBG] lookupTerminalByMac: mac=%s -> tal=%u (table sz=%zu)\n",
	        mac_str.c_str(), (unsigned)tal_id, mac_to_tal.size());
	return tal_id;
}

// fix 8.2.0: QoS fallback for raw Ethernet frames (best effort)
qos_t SlottedAlohaNcc::extractQosFromEthernet(const Rt::Data &frame_data) const
{
	return 0;
}

void SlottedAlohaNcc::generateConfiguration(std::shared_ptr<OpenSANDConf::MetaParameter> disable_ctrl_plane)
{
	auto Conf = OpenSandModelConf::Get();

	auto types = Conf->getModelTypesDefinition();
	types->addEnumType("saloha_algo", "Slotted Aloha Algorithm", {"DSA", "CRDSA"});
	types->addEnumType("traffic_type", "Simulated Slotted Aloha Traffic", {"Standard", "Premium", "Professional", "SVNO1", "SVNO2", "SVNO3", "SNO"});

	auto conf = Conf->getOrCreateComponent("access", "Access");
	Conf->setProfileReference(conf, disable_ctrl_plane, false);
	auto saloha = conf->getOrCreateComponent("random_access", "Random Access");
	saloha->addParameter("saloha_algo", "Slotted Aloha Algorithm", types->getType("saloha_algo"));
	auto simu_list = conf->addList("simulations", "Simulated traffic", "simulation")->getPattern();
	simu_list->addParameter("category", "Category", types->getType("traffic_type"));
	simu_list->addParameter("max_packets", "Max Packets", types->getType("ushort"))->setUnit("packets");
	simu_list->addParameter("replicas", "Replicas", types->getType("ushort"))->setUnit("packets");
	simu_list->addParameter("ratio", "Ratio", types->getType("ubyte"));
}

bool SlottedAlohaNcc::init(const TerminalCategories<TerminalCategorySaloha> &categories,
                           const TerminalMapping<TerminalCategorySaloha> &terminal_affectation,
                           std::shared_ptr<TerminalCategorySaloha> default_category,
                           spot_id_t spot_id,
                           UnitConverter &converter)
{
	std::string algo_name;
	auto conf = OpenSandModelConf::Get()->getProfileData()->getComponent("access");

	// set spot id
	if(spot_id == 0)
	{
		LOG(this->log_init, LEVEL_ERROR,
			"wrong spot id = %u", spot_id);
	}
	this->spot_id = spot_id;

	// Ensure parent init has been done
	if(!this->is_parent_init)
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "Parent 'init()' method must be called first.\n");
		return false;
	}

	this->categories = categories;
	// we keep terminal affectation and default category but these affectations
	// and the default category can concern non Slotted Aloha categories
	// so be careful when adding a new terminal
	this->terminal_affectation = terminal_affectation;
	this->default_category = default_category;
	if(!this->default_category)
	{
		LOG(this->log_init, LEVEL_WARNING,
		    "No default terminal affectation defined, "
		    "some terminals may not be able to log in\n");
	}

	auto output = Output::Get();
	// fix 8.10: 物理符号预算——每时隙净荷字节（符号×效率千分位/8）。
	// 注意：调制效率由 computeSlotsNumber() 内部从波形定义写入 converter
	// （构造时传入 0），因此必须在 computeSlotsNumber 之后按 category 计算保存。
	for(auto &&[label, cat]: this->categories)
	{
		cat->computeSlotsNumber(converter);

		// 每时隙净荷字节 = 时隙符号数 × 频谱效率(含编码率, bit/sym) / 8。
		// 注意：converter.getModulationEfficiency() 仅为调制阶数（QPSK=2，不含编码率），
		// 不能用它估算净荷；此处直接取波形表 spectral_efficiency（wave_form 3=0.56）。
		double eff = 0.0;
		auto &carrier_groups = cat->getCarriersGroups();
		if(!carrier_groups.empty())
		{
			auto fmt_group = carrier_groups.front().getFmtGroup();
			if(fmt_group && !fmt_group->getFmtIds().empty())
			{
				try
				{
					eff = fmt_group->getModcodDefinitions()
					          .getDefinition(fmt_group->getFmtIds().front())
					          .getSpectralEfficiency();
				}
				catch(const std::range_error&) {}
			}
		}
		this->slot_payload_bytes_per_cat[label] = converter.pktToSym(1) * eff / 8.0;
		fprintf(stderr, "[SA-INIT] cat=%s slots=%u sf_per_saframe=%u pkt_sym=%u eff=%.3f payload_bytes=%.3f budget=%f\n",
		        label.c_str(), cat->getSlotsNumber(), (unsigned)this->sf_per_saframe,
		        (unsigned)converter.pktToSym(1), eff,
		        this->slot_payload_bytes_per_cat[label],
		        (double)cat->getSlotsNumber() * (double)this->sf_per_saframe * this->slot_payload_bytes_per_cat[label]);

		std::shared_ptr<Probe<int>> probe_coll = output->registerProbe<int>("Aloha.collisions." + label,
		                                                                    true, SAMPLE_SUM);
		// disable by default
		std::shared_ptr<Probe<int>> probe_coll_before = output->registerProbe<int>("Aloha.collisions.before_algo." + label,
		                                                                            false, SAMPLE_SUM);
		// disable by default
		std::shared_ptr<Probe<int>> probe_coll_ratio = output->registerProbe<int>("Aloha.collisions_ratio." + label,
		                                                                          "%", false, SAMPLE_AVG);

		std::shared_ptr<Probe<int>> probe_cap_drop = output->registerProbe<int>("Aloha.capacity_drops." + label,
																 true, SAMPLE_SUM);
		// fix 2026-10-20 对账账本：到达/分类/交付逐层真实字节（替代 cap_est 固定片长估算）
		std::shared_ptr<Probe<int>> probe_rx_b = output->registerProbe<int>("Aloha.rx_bytes." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_rx_p = output->registerProbe<int>("Aloha.rx_pkts." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_capb = output->registerProbe<int>("Aloha.cap_drop_bytes." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_dup_p = output->registerProbe<int>("Aloha.dup_drop_pkts." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_dup_b = output->registerProbe<int>("Aloha.dup_drop_bytes." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_sim_p = output->registerProbe<int>("Aloha.sim_drop_pkts." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_sim_b = output->registerProbe<int>("Aloha.sim_drop_bytes." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_adm_b = output->registerProbe<int>("Aloha.admitted_bytes." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_adm_p = output->registerProbe<int>("Aloha.admitted_pkts." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_pdu_b = output->registerProbe<int>("Aloha.pdu_done_bytes." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_pdu_p = output->registerProbe<int>("Aloha.pdu_done_pkts." + label, true, SAMPLE_SUM);
		std::shared_ptr<Probe<int>> probe_bfail = output->registerProbe<int>("Aloha.build_fail_pkts." + label, true, SAMPLE_SUM);

		this->probe_collisions_before.emplace(label, probe_coll_before);
		this->probe_collisions.emplace(label, probe_coll);
		this->probe_collisions_ratio.emplace(label, probe_coll_ratio);
		this->probe_capacity_drops.emplace(label, probe_cap_drop);
		this->probe_rx_bytes.emplace(label, probe_rx_b);
		this->probe_rx_pkts.emplace(label, probe_rx_p);
		this->probe_cap_drop_bytes.emplace(label, probe_capb);
		this->probe_dup_drop_pkts.emplace(label, probe_dup_p);
		this->probe_dup_drop_bytes.emplace(label, probe_dup_b);
		this->probe_sim_drop_pkts.emplace(label, probe_sim_p);
		this->probe_sim_drop_bytes.emplace(label, probe_sim_b);
		this->probe_admitted_bytes.emplace(label, probe_adm_b);
		this->probe_admitted_pkts.emplace(label, probe_adm_p);
		this->probe_pdu_done_bytes.emplace(label, probe_pdu_b);
		this->probe_pdu_done_pkts.emplace(label, probe_pdu_p);
		this->probe_build_fail_pkts.emplace(label, probe_bfail);
	}
	// fix 2026-10-20 对账账本：REJECT（unknown terminal / 时槽不存在）无法归入 category，
	// 用全局探针；名字必须三段（section.unit.stat）才会进 CSV。
	this->probe_reject_pkts = output->registerProbe<int>("Aloha.reject_pkts.total", true, SAMPLE_SUM);
	this->probe_reject_bytes = output->registerProbe<int>("Aloha.reject_bytes.total", true, SAMPLE_SUM);

	if(!OpenSandModelConf::extractParameterData(conf->getComponent("random_access")->getParameter("saloha_algo"),
	                                            algo_name))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'slotted aloha algorithm'\n");
		return false;
	}

	if (algo_name == "DSA")
	{
		this->algo = std::make_unique<SlottedAlohaAlgoDsa>();
	}
	else if (algo_name == "CRDSA")
	{
		this->algo = std::make_unique<SlottedAlohaAlgoCrdsa>();
	}
	else
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "failed to set Slotted Aloha '%s' algorithm\n", algo_name.c_str());
		return false;
	}
	LOG(this->log_init, LEVEL_INFO,
	    "initialize Slotted Aloha with %s algorithm\n",
	    algo_name.c_str());

	// load Slotted Aloha traffic simulation parameters
	for(auto& item : conf->getList("simulations")->getItems())
	{
		auto simulated_traffic = std::dynamic_pointer_cast<OpenSANDConf::DataComponent>(item);

		std::string label;
		if(!OpenSandModelConf::extractParameterData(simulated_traffic->getParameter("category"), label))
		{
			LOG(this->log_init, LEVEL_ERROR,
			    "cannot get category from section 'access, simulated traffic'\n");
			return false;
		}

		uint16_t nb_max_packets;
		if(!OpenSandModelConf::extractParameterData(simulated_traffic->getParameter("max_packets"), nb_max_packets))
		{
			LOG(this->log_init, LEVEL_ERROR,
			    "cannot get max packets from section 'access, simulated traffic'\n");
			return false;
		}

		uint16_t nb_replicas;
		if(!OpenSandModelConf::extractParameterData(simulated_traffic->getParameter("replicas"), nb_replicas))
		{
			LOG(this->log_init, LEVEL_ERROR,
			    "cannot get replicas count from section 'access, simulated traffic'\n");
			return false;
		}

		uint8_t ratio;
		if(!OpenSandModelConf::extractParameterData(simulated_traffic->getParameter("ratio"), ratio))
		{
			LOG(this->log_init, LEVEL_ERROR,
			    "cannot get ratio from section 'access, simulated traffic'\n");
			return false;
		}

		// FIXME: as in manager we need at least one element in a table
		//        to add a new line, we will have at least one line here.
		//        So this is a way to ignore it
		// TODO: This is fixed with the new libconf, should we get rid of this check?
		if(nb_max_packets == 0)
		{
			LOG(this->log_init, LEVEL_INFO,
			    "Slotted Aloha simulation parameters for category %s "
			    "with 0 maximum packets: ignored\n", label.c_str());
			continue;
		}

		TerminalCategories<TerminalCategorySaloha>::const_iterator cat_iter = this->categories.find(label);
		if(cat_iter == this->categories.end())
		{
			LOG(this->log_init, LEVEL_WARNING,
			    "Slotted Aloha simulation parameters for category %s "
			    "that does not contain Slotted Aloha carriers\n",
			    label.c_str());
			continue;
		}
		
		this->simu.emplace_back(cat_iter->second,
		                        nb_max_packets,
		                        nb_replicas,
		                        ratio);
	}

	return true;
}

bool SlottedAlohaNcc::onRcvFrame(Rt::Ptr<DvbFrame> dvb_frame)
{
	auto frame = dvb_frame_upcast<SlottedAlohaFrame>(std::move(dvb_frame));
	if(frame->getDataLength() <= 0)
	{
		LOG(this->log_saloha, LEVEL_DEBUG,
		    "skip Slotted Aloha frame with no packet");
		return true;
	}	

	LOG(this->log_saloha, LEVEL_INFO,
	    "Receive Slotted Aloha frame containing %u packets\n",
	    frame->getDataLength());

	std::size_t previous_length = 0;
	for(unsigned int cpt = 0; cpt < frame->getDataLength(); cpt++)
	{
		auto payload = frame->getPayload(previous_length);
		std::size_t current_length = SlottedAlohaPacketData::getPacketLength(payload);

		previous_length += current_length;
		Rt::Ptr<SlottedAlohaPacketData> sa_packet = Rt::make_ptr<SlottedAlohaPacketData>(nullptr);
		try
		{
			sa_packet = Rt::make_ptr<SlottedAlohaPacketData>(payload, current_length);
		}
		catch (const std::bad_alloc&)
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "cannot create a Slotted Aloha data packet\n");
			continue;
		}
		// [SA-DBG] dump the first bytes of the raw packet and of the inner payload
		{
			const auto &raw = sa_packet->getData();
			char hexbuf[160];
			int pos = 0;
			for(std::size_t k = 0; k < raw.size() && k < 14; ++k)
			{
				pos += snprintf(hexbuf + pos, sizeof(hexbuf) - pos, "%02x ", raw[k]);
			}
			hexbuf[pos] = '\0';
			auto inner = sa_packet->getPayload();
			char innerbuf[160];
			pos = 0;
			for(std::size_t k = 0; k < inner.size() && k < 16; ++k)
			{
				pos += snprintf(innerbuf + pos, sizeof(innerbuf) - pos, "%02x ", inner[k]);
			}
			innerbuf[pos] = '\0';
			fprintf(stderr, "[SA-DBG] GW pkt raw[%zu]=%s hdr_len=%zu inner[%zu]=%s\n",
			        raw.size(), hexbuf, sa_packet->getHeaderLength(), inner.size(), innerbuf);
		}
		// we need to keep qos and src_tal_id of inner encapsulated packet
		qos_t qos;
		tal_id_t src_tal_id;
		saloha_pdu_id_t id_pdu = sa_packet->getId();
		auto encap = sa_packet->getPayload();
		// fix 8.2.0: on the return link the Slotted Aloha data path carries
		// raw Ethernet frames (no Encap block exists between Lan_Adaptation
		// and Dvb in 8.2.0), so pkt_hdl->getSrc() (RLE label extraction)
		// fails on this payload: it either reports a failure or "succeeds"
		// with a meaningless label value 0. Recover the terminal ID from the
		// source MAC address with the infrastructure SARP table. Only
		// the first fragment of a PDU carries the Ethernet header: the
		// other fragments are resolved through the PDU id cache.
		// fix 2026-10-19 (wire): ST 现在在 saloha 帧头携带 src_tal，
		// 优先直接读取；仅旧格式（src_tal=0）时回退 MAC 反查 + PDU 缓存。
		const tal_id_t wire_tal = sa_packet->getSrcTalWire();
		if(wire_tal != 0)
		{
			src_tal_id = wire_tal;
		}
		else if (!this->pkt_hdl->getSrc(encap, src_tal_id) || src_tal_id == 0)
		{
			src_tal_id = this->lookupTerminalByMac(encap);
		}
		if(wire_tal == 0 && src_tal_id == 0)
		{
			const auto cached = this->pdu_src_cache.find(id_pdu);
			if(cached != this->pdu_src_cache.end())
			{
				src_tal_id = cached->second;
				fprintf(stderr, "[SA-DBG] GW frag: tal=%u resolved from PDU %u cache\n",
				        (unsigned)src_tal_id, (unsigned)id_pdu);
			}
		}
		else if(wire_tal == 0 && this->pdu_src_cache.emplace(id_pdu, src_tal_id).second)
		{
			// avoid unbounded growth of the cache
			if(this->pdu_src_cache.size() > 256)
			{
				this->pdu_src_cache.clear();
				this->pdu_src_cache.emplace(id_pdu, src_tal_id);
			}
		}
		if(src_tal_id == 0)
		{
			const auto cached = this->pdu_src_cache.find(id_pdu);
			if(cached != this->pdu_src_cache.end())
			{
				src_tal_id = cached->second;
				fprintf(stderr, "[SA-DBG] GW frag: tal=%u resolved from PDU %u cache\n",
				        (unsigned)src_tal_id, (unsigned)id_pdu);
			}
		}
		else if(this->pdu_src_cache.emplace(id_pdu, src_tal_id).second)
		{
			// avoid unbounded growth of the cache
			if(this->pdu_src_cache.size() > 256)
			{
				this->pdu_src_cache.clear();
				this->pdu_src_cache.emplace(id_pdu, src_tal_id);
			}
		}
		// fix 8.2.0 bug #18: fragments of a split packet carry no Ethernet
		// header so the QoS cannot be extracted from the payload. The wire
		// saloha header always carries the QoS set by the ST: use it.
		qos = sa_packet->getQos();
		sa_packet->setSrcTalId(src_tal_id);
		sa_packet->setQos(qos);

		// fix 8.2.0: Slotted Aloha terminals do not send SAC frames, so
		// the GW-side MODCOD simulation for this terminal is never
		// updated and remains the initial (most efficient) value. The
		// forward scheduler then emits the unicast frames to this
		// terminal with a MODCOD the return link cannot afford and the
		// ST physical layer drops them all. Update the MODCOD simulation
		// from the measured C/N of the received frame (SAC equivalent).
		if(this->fmt_update_cb)
		{
			this->fmt_update_cb(src_tal_id, frame->getCn());
		}

		// find the associated terminal category
		auto st = this->terminals.find(src_tal_id);
		if(st == this->terminals.end())
		{
			// fix 2026-10-19 诊断: 输出帧细节以便定位 unknown terminal 根因
			{
				char dbg[256];
				int pos = 0;
				auto raw = sa_packet->getPayload();
				for(std::size_t k = 0; k < raw.size() && k < 24; ++k)
				{
					pos += snprintf(dbg + pos, sizeof(dbg) - pos, "%02x ", raw[k]);
				}
				dbg[pos] = '\0';
				fprintf(stderr, "[SA-DBG] REJECT unknown_terminal=%u wire_tal=%u pdu=%u seq=%u/%u len=%zu raw24=%s\n",
				        (unsigned)src_tal_id, (unsigned)wire_tal, (unsigned)id_pdu,
				        (unsigned)sa_packet->getSeq(), (unsigned)sa_packet->getPduNb(),
				        raw.size(), dbg);
			}
			LOG(this->log_saloha, LEVEL_ERROR,
			    "Slotted Aloha packet received from unknown terminal %u\n",
			    src_tal_id);
			// fix 2026-10-20 对账账本：REJECT 记账（发生在终端关联前，无法归入 category，全局探针）
			if(this->probe_reject_pkts)
			{
				this->probe_reject_pkts->put(1);
			}
			if(this->probe_reject_bytes)
			{
				this->probe_reject_bytes->put((int)current_length);
			}
			continue;
		}
		auto terminal = st->second;
		auto category = this->categories[terminal->getCurrentCategory()];

		// Add replicas in the corresponding slots
		// fix 8.2.0 bug #20: lock against the schedule thread that
		// iterates and clears the same Slot vectors (removeCollisions):
		// a concurrent push_back/clear crashed the GW under load.
		{
			std::lock_guard<std::mutex> slots_lock(this->slots_mutex);
			auto slots = category->getSlots();
			auto slot_it = slots.find(sa_packet->getTs());
			if(slot_it == slots.end())
			{
				LOG(this->log_saloha, LEVEL_ERROR,
				    "packet received on a slot that does not exist\n");
				// fix 2026-10-20 对账账本：REJECT 记账（时槽不存在，罕见；归全局 reject）
				if(this->probe_reject_pkts)
				{
					this->probe_reject_pkts->put(1);
				}
				if(this->probe_reject_bytes)
				{
					this->probe_reject_bytes->put((int)current_length);
				}
				continue;
			}
			slot_it->second->push_back(std::move(sa_packet));
		}
		category->increaseReceivedPacketsNbr();
		// fix 2026-10-20 对账账本：到达记账（分片容器字节含 saloha 头，已关联终端、分类前总量）。
		// 空口总到达 = Σrx_bytes（各 category）+ reject_bytes。
		{
			auto it_rb = this->probe_rx_bytes.find(category->getLabel());
			if(it_rb != this->probe_rx_bytes.end() && it_rb->second)
			{
				it_rb->second->put((int)current_length);
			}
			auto it_rp = this->probe_rx_pkts.find(category->getLabel());
			if(it_rp != this->probe_rx_pkts.end() && it_rp->second)
			{
				it_rp->second->put(1);
			}
		}
	}

	return true;
}


bool SlottedAlohaNcc::schedule(Rt::Ptr<NetBurst> &burst,
                               std::list<Rt::Ptr<DvbFrame>> &complete_dvb_frames,
                               time_sf_t superframe_counter)
{
	if(!this->isSalohaFrameTick(superframe_counter))
	{
		return true;
	}
	// fix 8.2.0 bug #20 (full scope): scheduleSaloha() is called from two
	// threads — the SoF branch (BlockDvbNcc downward thread) and the
	// SalohaData branch (upward thread, after each received data frame).
	// scheduleCategory's propagation loop erases and std::moves packets out
	// of the shared accepted_packets vector and writes the shared
	// wait_propagation maps; running it concurrently from both threads
	// produced garbage NetPackets that crashed the lan adaptation layer
	// (NetContainer::getName on a dangling pointer). Hold the mutex for the
	// whole schedule: onRcvFrame's slot-push section uses the same mutex.
	std::lock_guard<std::mutex> sched_lock(this->slots_mutex);
	// fix 2026-10-19 诊断：记录最近一次 tick 检查通过时的超帧计数
	// （用于验证 SalohaData 驱动路径下 counter 是否推进）
	this->dbg_last_sf_counter = superframe_counter;
	for(auto &&[label, category]: this->categories)
	{
		if(!this->scheduleCategory(category, burst, complete_dvb_frames))
		{
			return false;
		}
	}
	return true;
}


bool SlottedAlohaNcc::scheduleCategory(std::shared_ptr<TerminalCategorySaloha> category,
                                       Rt::Ptr<NetBurst> &burst,
                                       std::list<Rt::Ptr<DvbFrame>> &complete_dvb_frames)
{
	Rt::Ptr<SlottedAlohaFrameCtrl> frame = Rt::make_ptr<SlottedAlohaFrameCtrl>(nullptr);
	// refresh the probe in case of no traffic
	// fix 8.2.0: probes registered with enabled=false return nullptr; null-check before put.
	{
		auto it = this->probe_collisions.find(category->getLabel());
		if(it != this->probe_collisions.end() && it->second)
		{
			it->second->put(0);
		}
		auto it_b = this->probe_collisions_before.find(category->getLabel());
		if(it_b != this->probe_collisions_before.end() && it_b->second)
		{
			it_b->second->put(0);
		}
		auto it_r = this->probe_collisions_ratio.find(category->getLabel());
		if(it_r != this->probe_collisions_ratio.end() && it_r->second)
		{
			it_r->second->put(0);
		}
	}
	if(!category->getReceivedPacketsNbr())
	{
		LOG(this->log_saloha, LEVEL_DEBUG,
		    "No packet to schedule in category %s\n",
		    category->getLabel().c_str());
		return true;
	}

	try
	{
		burst = Rt::make_ptr<NetBurst>();
	}
	catch (const std::bad_alloc&)
	{
		LOG(this->log_saloha, LEVEL_ERROR,
		    "failed to create a Slotted Aloha burst");
		return false;
	}

	for (const SlottedAlohaSimu& simulation: this->simu)
	{
		if (simulation.getCategory() == category->getLabel())
		{
			this->simulateTraffic(category, simulation);
		}
	}

	// fix 2026-10-19 诊断: 复位前打印真实 received（getReceivedPacketsNbr
	// 在随后的 resetReceivedPacketsNbr 会被清零，必须在复位前取数）
	fprintf(stderr, "[SA-DBG] SCHED-PRE cat=%s received=%u accepted=%zu sf_counter=%u\n",
	        category->getLabel().c_str(), category->getReceivedPacketsNbr(),
	        category->getAcceptedPackets().size(), (unsigned)this->dbg_last_sf_counter);
	category->resetReceivedPacketsNbr();
	LOG(this->log_saloha, LEVEL_DEBUG,
	    "Remove collisions on category %s\n",
	    category->getLabel().c_str());
	// fix 8.2.0 bug #20: the caller (SlottedAlohaNcc::schedule) holds
	// slots_mutex for the whole tick, which serializes this against the
	// upward receive thread's slot pushes (onRcvFrame). No inner lock
	// here: std::mutex is not recursive and would deadlock.
	this->removeCollisions(category); // Call specific algorithm to remove collisions

	// create the Slotted Aloha control frame
	try
	{
		frame = Rt::make_ptr<SlottedAlohaFrameCtrl>();
	}
	catch (const std::bad_alloc&)
	{
		LOG(this->log_saloha, LEVEL_ERROR,
		    "failed to create a Slotted Aloha signal control frame");
		return false;
	}
	frame->setSpot(this->spot_id);

	LOG(this->log_saloha, LEVEL_DEBUG,
	    "Schedule Slotted Aloha packets\n");

	// 物理符号预算（fix bug #10）：每 SA 帧可接收净荷 = 时隙数/超帧 × SA帧超帧数 × 每时隙净荷字节
	// 多终端共享载波时，超预算包在此丢弃（不 ACK → ST 超时重传），合计吞吐收敛到物理容量内
	const auto it_payload = this->slot_payload_bytes_per_cat.find(category->getLabel());
	const double payload_bytes = (it_payload != this->slot_payload_bytes_per_cat.end())
	                             ? it_payload->second : 0.0;
	const double budget_total = static_cast<double>(category->getSlotsNumber())
	                          * static_cast<double>(this->sf_per_saframe)
	                          * payload_bytes;
	double budget_left;
	unsigned long cap_drop = 0;
	unsigned long dup_drop = 0; // fix 2026-10-19 诊断: 本窗口跨调用副本去重丢弃数
	double acc_bytes = 0; // fix 2026-10-19 诊断: 本 tick 实际传播字节数
	// fix bug #10 二阶段：预算跨调用记账——同一 SA 帧窗口内 scheduleCategory
	// 会被每个收到的数据帧反复触发，必须共享剩余额度而非每次重置。
	// 窗口用墙钟（steady_clock）：SA 帧周期 = frame_duration × sf_per_saframe。
	const auto sa_window_period = this->frame_duration * this->sf_per_saframe;
	const bool cap_enabled = (budget_total > 0.0) && (sa_window_period.count() > 0);
	auto &budget_state = this->cap_budget_state[category->getLabel()];
	const auto now_clock = std::chrono::steady_clock::now();
	if(cap_enabled && (!budget_state.valid ||
	                   now_clock >= budget_state.window_start + sa_window_period))
	{
		// SA 帧窗口翻转。fix bug #10 三阶段补充：余额结转——
		// 物理时隙资源是流式的，PDU 分片可跨窗口借用未来额度：
		//   负余额（亲和超支）结转到新窗口偿还；
		//   正余额（窗口尾部搁浅）不累计（空闲容量不可储存），仍从满额起算。
		// 否则 ~1532B 的分片组 PDU 在 2251B 窗口内只能放 1 个，
		// 每窗口搁浅 ~700B，吞吐被锁死在 ~154Kbps 而非 ~226Kbps。
		const double carry = budget_state.valid ? budget_state.left_bytes : 0.0;
		budget_state.window_start = now_clock;
		budget_state.valid = true;
		budget_state.left_bytes = std::min(budget_total, budget_total + carry);
		// PDU 准入亲和集合与副本去重集合随窗口一并重置
		this->cap_admitted_pdus.clear();
		this->cap_rejected_pdus.clear();
		this->processed_unique_ids.clear();
	}
	budget_left = budget_state.left_bytes;

	// fix 2026-10-19 诊断: 每次调度打印 received/accepted/budget
	fprintf(stderr, "[SA-DBG] SCHED cat=%s received=%u accepted=%zu budget=%.1fB sf_counter=%u left=%.1fB\n",
	        category->getLabel().c_str(), category->getReceivedPacketsNbr(),
	        category->getAcceptedPackets().size(), budget_total,
	        (unsigned)this->dbg_last_sf_counter, budget_left);

	// Propagate if possible all packets received to encap block
	auto &accepted_packets = category->getAcceptedPackets();
	auto pkt_it = accepted_packets.begin();
	while(pkt_it != accepted_packets.end())
	{
		Rt::Ptr<SlottedAlohaPacketData> sa_packet = std::move(*pkt_it);
		std::shared_ptr<TerminalContextSaloha> terminal;
		saloha_terminals_t::iterator st;
		saloha_pdu_id_t id_pdu;
		saloha_id_t id_packet;
		tal_id_t tal_id;

		// erase goes to next iterator
		accepted_packets.erase(pkt_it);
		id_packet = sa_packet->getUniqueId();
		id_pdu = sa_packet->getId();
		tal_id = sa_packet->getSrcTalId();

		// fix bug #10 三阶段：跨调用的副本去重。
		// 同一 (tal, 唯一ID) 的包本窗口已处理过（另一副本已计费/ACK/入重组），
		// 直接丢弃副本，不重复扣预算、不重复重组。
		{
			std::string uid(reinterpret_cast<const char *>(id_packet.c_str()),
			                id_packet.size());
			if(!this->processed_unique_ids.emplace(tal_id, std::move(uid)).second)
			{
				// fix 2026-10-19 诊断
				dup_drop++;
				// fix 2026-10-20 对账账本：副本去重丢弃记账（真实字节，取代仅包数）
				{
					auto it_p = this->probe_dup_drop_pkts.find(category->getLabel());
					if(it_p != this->probe_dup_drop_pkts.end() && it_p->second)
					{
						it_p->second->put(1);
					}
					auto it_b = this->probe_dup_drop_bytes.find(category->getLabel());
					if(it_b != this->probe_dup_drop_bytes.end() && it_b->second)
					{
						it_b->second->put((int)sa_packet->getTotalLength());
					}
				}
				continue;
			}
		}

		if(tal_id > BROADCAST_TAL_ID)
		{
			// 仿真包不占用物理预算（fix bug #10 二阶段排查发现）：
			// simulateTraffic 注入的是 GW 内部仿真流量，与真实终端无关
			LOG(this->log_saloha, LEVEL_DEBUG,
			    "drop Slotted Aloha simulation packet\n");
			// fix 2026-10-20 对账账本：仿真流量丢弃记账（不占物理预算，不进 rx 分类等式的物理侧）
			{
				auto it_p = this->probe_sim_drop_pkts.find(category->getLabel());
				if(it_p != this->probe_sim_drop_pkts.end() && it_p->second)
				{
					it_p->second->put(1);
				}
				auto it_b = this->probe_sim_drop_bytes.find(category->getLabel());
				if(it_b != this->probe_sim_drop_bytes.end() && it_b->second)
				{
					it_b->second->put((int)sa_packet->getTotalLength());
				}
			}
			continue;
		}

		// fix bug #10 三阶段：PDU 级预算准入亲和（键 (tal, PDU id)）
		const auto pdu_key = std::make_pair(tal_id, id_pdu);
		const bool pdu_admitted = this->cap_admitted_pdus.count(pdu_key) > 0;
		const bool pdu_rejected = this->cap_rejected_pdus.count(pdu_key) > 0;

		// 物理符号预算：超出部分丢弃（不 ACK），使多终端共享载波时合计不超过物理容量
		if(cap_enabled && pdu_rejected && !pdu_admitted)
		{
			// 同 PDU 首分片已因预算被弃：该 PDU 无法重组，后续分片一并
			// 丢弃，避免孤儿分片空耗预算
			cap_drop++;
			// fix 2026-10-20 对账账本：容量拒绝字节（真实值，替代 cap_est 固定片长估算）
			{
				auto it_b = this->probe_cap_drop_bytes.find(category->getLabel());
				if(it_b != this->probe_cap_drop_bytes.end() && it_b->second)
				{
					it_b->second->put((int)sa_packet->getTotalLength());
				}
			}
			LOG(this->log_saloha, LEVEL_NOTICE,
			    "ALOHA capacity budget exhausted, drop fragment %s of already-dropped PDU %u from ST%u\n",
			    id_packet.c_str(), (unsigned)id_pdu, tal_id);
			continue;
		}
		if(cap_enabled && !pdu_admitted &&
		   (budget_left + budget_total < static_cast<double>(sa_packet->getTotalLength())))
		{
			// fix bug #10 三阶段：准入阈值放宽为"当前余额 + 最多借一个窗口额度"——
			// 物理时隙是流式的，PDU 分片可跨窗口借用未来额度（负结转在新窗口偿还），
			// 否则 ~1532B 的分片组 PDU 在 2251B 窗口内只容 1 个、每窗口搁浅 ~700B，
			// 单 ST 吞吐被锁死在 ~154Kbps 而非 ~226Kbps。
			// 借款有界（≤ budget_total），长程合计仍收敛到物理预算内。
			this->cap_rejected_pdus.insert(pdu_key);
			cap_drop++;
			// fix 2026-10-20 对账账本：容量拒绝字节（真实值）
			{
				auto it_b = this->probe_cap_drop_bytes.find(category->getLabel());
				if(it_b != this->probe_cap_drop_bytes.end() && it_b->second)
				{
					it_b->second->put((int)sa_packet->getTotalLength());
				}
			}
			LOG(this->log_saloha, LEVEL_NOTICE,
			    "ALOHA capacity budget exhausted, drop packet %s from ST%u\n",
			    id_packet.c_str(), tal_id);
			continue;
		}
		budget_left -= static_cast<double>(sa_packet->getTotalLength());
		acc_bytes += static_cast<double>(sa_packet->getTotalLength()); // fix 2026-10-19 诊断
		// fix 2026-10-20 对账账本：准入记账（含 saloha 头字节；进入重组层）。
		// 等式：rx = admitted + cap_drop + dup_drop + sim_drop（同层级互斥）
		{
			auto it_ab = this->probe_admitted_bytes.find(category->getLabel());
			if(it_ab != this->probe_admitted_bytes.end() && it_ab->second)
			{
				it_ab->second->put((int)sa_packet->getTotalLength());
			}
			auto it_ap = this->probe_admitted_pkts.find(category->getLabel());
			if(it_ap != this->probe_admitted_pkts.end() && it_ap->second)
			{
				it_ap->second->put(1);
			}
		}
		if(cap_enabled)
		{
			// 该 PDU 已计费：后续兄弟分片共享窗口剩余（超支有界）
			this->cap_admitted_pdus.insert(pdu_key);
		}

		st = this->terminals.find(tal_id);
		if(st == this->terminals.end())
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "Cannot find terminal %u associated with packet\n",
			    tal_id);
			continue;
		}
		terminal = st->second;
		if(terminal->getCurrentCategory() != category->getLabel())
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "Wrong category %s for packet with source terminal ID %u\n",
			    category->getLabel().c_str(), tal_id);
			continue;
		}

		// Send an ACK
		SlottedAlohaPacketCtrl ack{id_packet, SALOHA_CTRL_ACK, tal_id};

		if(frame->getFreeSpace() < ack.getTotalLength())
		{
			// add the previous frame in complete frames
			complete_dvb_frames.push_back(dvb_frame_downcast(std::move(frame)));
			// create a new Slotted Aloha control frame
			try
			{
				frame = Rt::make_ptr<SlottedAlohaFrameCtrl>();
			}
			catch (const std::bad_alloc&)
			{
				LOG(this->log_saloha, LEVEL_ERROR,
				    "failed to create a Slotted Aloha signal control frame");
				return false;
			}
			frame->setSpot(this->spot_id);
		}
		if(!frame->addPacket(ack))
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "failed to add a Slotted Aloha packet in "
			    "signal control frame");
			continue;
		}
		LOG(this->log_saloha, LEVEL_INFO,
		    "Ack packet %s on ST%u\n", id_packet.c_str(), tal_id);

		saloha_packets_data_t pdu;
		auto state = terminal->addPacket(std::move(sa_packet), pdu);
		LOG(this->log_saloha, LEVEL_DEBUG,
		    "New Slotted Aloha packet with ID %s received from terminal %u\n", 
		    id_packet.c_str(), tal_id);

		if(state == PropagateState::NoPropagation)
		{
			LOG(this->log_saloha, LEVEL_INFO,
			    "Received packet %s from ST%u, no complete PDU to propagate\n",
			    id_packet.c_str(), tal_id);
		}
		else
		{
			LOG(this->log_saloha, LEVEL_INFO,
			    "Complete PDU received from ST%u with ID %u\n",
			    tal_id, id_pdu);

			if(pdu.size() > 1)
			{
				// fix 8.2.0 bug #18: a PDU made of several packets is a
				// lower-layer packet split by the ST because it exceeded
				// the saloha frame capacity. The reassembly sorted the
				// fragments by seq: concatenate the payloads and build
				// ONE packet for the upper layers.
				Rt::Data payload;
				for(auto&& packet_in_pdu : pdu)
				{
					payload.append(packet_in_pdu->getPayload());
				}
				fprintf(stderr,
				        "[SA-DBG] reassembled %zu fragments into one %zuB packet (PDU %u ST%u)\n",
				        pdu.size(), payload.size(),
				        (unsigned)id_pdu, (unsigned)tal_id);
				// fix 8.2.0 bug #18d: build() returns nullptr on payloads
				// it cannot parse (e.g. a PDU corrupted by cross-window
				// duplicate replicas, see bug #18c); feeding nullptr to
				// NetBurst crashed the GW (SIGSEGV in lan adaptation).
				auto built = this->pkt_hdl->build(payload, payload.size(), 0, 0, 0);
				if(built)
				{
					burst->add(std::move(built));
					// fix 2026-10-20 对账账本：重组完成净荷记账（无 saloha 头，交付上层）
					auto it_db = this->probe_pdu_done_bytes.find(category->getLabel());
					if(it_db != this->probe_pdu_done_bytes.end() && it_db->second)
					{
						it_db->second->put((int)payload.size());
					}
					auto it_dp = this->probe_pdu_done_pkts.find(category->getLabel());
					if(it_dp != this->probe_pdu_done_pkts.end() && it_dp->second)
					{
						it_dp->second->put(1);
					}
				}
				else
				{
					LOG(this->log_saloha, LEVEL_ERROR,
				    "failed to build reassembled PDU %u from ST%u, drop it\n",
				    (unsigned)id_pdu, (unsigned)tal_id);
					// fix 2026-10-20 对账账本：build 失败记账
					auto it_f = this->probe_build_fail_pkts.find(category->getLabel());
					if(it_f != this->probe_build_fail_pkts.end() && it_f->second)
					{
						it_f->second->put(1);
					}
				}
			}
			else
			{
				// fix 8.2.0 bug #18d: same nullptr guard for the legacy
				// single-fragment path.
				const std::size_t pdu_payload_len = pdu.front()->getPayloadLength();
				auto built = this->removeSalohaHeader(std::move(pdu.front()));
				if(built)
				{
					burst->add(std::move(built));
					// fix 2026-10-20 对账账本：重组完成净荷记账（单分片 PDU）
					auto it_db = this->probe_pdu_done_bytes.find(category->getLabel());
					if(it_db != this->probe_pdu_done_bytes.end() && it_db->second)
					{
						it_db->second->put((int)pdu_payload_len);
					}
					auto it_dp = this->probe_pdu_done_pkts.find(category->getLabel());
					if(it_dp != this->probe_pdu_done_pkts.end() && it_dp->second)
					{
						it_dp->second->put(1);
					}
				}
				else
				{
					LOG(this->log_saloha, LEVEL_ERROR,
				    "failed to build PDU %u from ST%u, drop it\n",
				    (unsigned)id_pdu, (unsigned)tal_id);
					// fix 2026-10-20 对账账本：build 失败记账（单分片）
					auto it_f = this->probe_build_fail_pkts.find(category->getLabel());
					if(it_f != this->probe_build_fail_pkts.end() && it_f->second)
					{
						it_f->second->put(1);
					}
				}
			}
		}
	}
	// NB: if a pdu is never completed, it will be overwritten once
	//     PDU id would have looped
	// add last frame in complete frames
	if(frame->getDataLength())
	{
		complete_dvb_frames.push_back(dvb_frame_downcast(std::move(frame)));
	}

	// 物理符号预算统计（fix bug #10）：本 tick 超预算丢弃数 + 窗口余额回写
	budget_state.left_bytes = budget_left;
	{
		auto it_c = this->probe_capacity_drops.find(category->getLabel());
		if(it_c != this->probe_capacity_drops.end() && it_c->second)
		{
			it_c->second->put((int)cap_drop);
		}
	}
	fprintf(stderr, "[SA-DBG] CapBudget cat=%s budget=%.0fB acc=%.0fB left=%.0fB cap_drop=%lu dup_drop=%lu\n",
	        category->getLabel().c_str(), budget_total, acc_bytes, budget_left, cap_drop, dup_drop);
	return true;
}

Rt::Ptr<NetPacket> SlottedAlohaNcc::removeSalohaHeader(Rt::Ptr<SlottedAlohaPacketData> sa_packet)
{
	std::size_t length = sa_packet->getPayloadLength();
	return this->pkt_hdl->build(sa_packet->getPayload(), length, 0, 0, 0);
}


void SlottedAlohaNcc::removeCollisions(std::shared_ptr<TerminalCategorySaloha> category)
{
	// we remove collision per category as in the same category
	// we do as if there was only one big carrier
	uint16_t nbr;
	unsigned int slots_per_carrier = floor(category->getSlotsNumber() / category->getCarriersNumber());
	auto slots = category->getSlots();
	AlohaPacketComparator comparator(slots_per_carrier);
	saloha_packets_data_t &accepted_packets = category->getAcceptedPackets();

	auto probe_before = this->probe_collisions_before.find(category->getLabel());
	if(probe_before != this->probe_collisions_before.end() && probe_before->second &&
	   probe_before->second->isEnabled())
	{
		uint16_t coll = 0;
		for (auto &&slot_it: slots)
		{
			auto slot_size = slot_it.second->size();
			if(slot_size > 1)
			{
				coll += slot_size;
			}
		}
		probe_before->second->put(coll);
	}
	// [SA-DBG] collision diagnostics: slot occupancy before the algorithm
	// runs. Colliding ticks always print; busy ticks print every 64th call
	// so a structurally-zero collision count can be investigated.
	{
		this->sa_tick_count++;
		unsigned int slots_with_pkts = 0;
		unsigned int colliding_slots = 0;
		unsigned int colliding_pkts = 0;
		unsigned int pkts_total = 0;
		for(auto &&slot_it : slots)
		{
			const auto sz = slot_it.second->size();
			if(sz == 0)
				continue;
			slots_with_pkts++;
			pkts_total += sz;
			if(sz > 1)
			{
				colliding_slots++;
				colliding_pkts += sz;
			}
		}
		if(colliding_pkts > 0 || (slots_with_pkts > 0 && (this->sa_tick_count % 64) == 0))
		{
			char tals[160];
			int tpos = 0;
			for(auto &&slot_it : slots)
			{
				if(slot_it.second->size() == 0 || tpos >= static_cast<int>(sizeof(tals)) - 12)
					continue;
				tpos += snprintf(tals + tpos, sizeof(tals) - tpos, "%u[", slot_it.first);
				for(auto &p : *(slot_it.second))
				{
					tpos += snprintf(tals + tpos, sizeof(tals) - tpos, "%u,", (unsigned)p->getSrcTalId());
				}
				if(tpos > 0 && tals[tpos - 1] == ',')
					tpos--;
				tpos += snprintf(tals + tpos, sizeof(tals) - tpos, "] ");
			}
			tals[tpos > 0 ? tpos : 0] = '\0';
			fprintf(stderr,
			        "[SA-DBG] CollTick#%lu cat=%s slots_used=%u/%zu pkts=%u colliding_slots=%u colliding_pkts=%u detail=%s\n",
			        this->sa_tick_count, category->getLabel().c_str(),
			        slots_with_pkts, slots.size(), pkts_total,
			        colliding_slots, colliding_pkts, tals);
		}
	}
	nbr = this->algo->removeCollisions(slots, accepted_packets);
	{
		auto it = this->probe_collisions.find(category->getLabel());
		if(it != this->probe_collisions.end() && it->second)
		{
			it->second->put(nbr);
		}
		auto it_r = this->probe_collisions_ratio.find(category->getLabel());
		if(it_r != this->probe_collisions_ratio.end() && it_r->second)
		{
			it_r->second->put(nbr * 100 / category->getSlotsNumber());
		}
	}
	// Because of CRDSA algorithm for example, need to sort packets
	sort(accepted_packets.begin(), accepted_packets.end(), comparator);
}

void SlottedAlohaNcc::simulateTraffic(std::shared_ptr<TerminalCategorySaloha> category,
                                      const SlottedAlohaSimu &simulation)
{
	// fix 8.2.0 bug #20: the caller (schedule → scheduleCategory) already
	// holds slots_mutex for the whole tick; the simulated packets are
	// pushed into the same Slot vectors as the real ones received by the
	// upward thread. No inner lock here (std::mutex is not recursive).
	for(unsigned int cpt = 0; cpt < simulation.getNbTal(); cpt++)
	{
		saloha_ts_list_t tmp;
		saloha_ts_list_t time_slots;
		saloha_ts_list_t::iterator it;
		uint16_t slots_per_carrier;
		uint16_t slot;
		uint16_t pdu_id;

		slots_per_carrier = floor(category->getSlotsNumber() /
		                          category->getCarriersNumber());

		// see SlottedAlohaTal
		tmp.clear();
		time_slots.clear();
		while(tmp.size() < simulation.getNbPacketsPerTal())
		{
			slot = (rand() / (double)RAND_MAX) * slots_per_carrier;
			tmp.insert(slot);
		}
		for(it = tmp.begin(); it != tmp.end(); ++it)
		{
			unsigned int slot_id = *it;
			slot = (int)((rand() / (double)RAND_MAX) * category->getCarriersNumber()) *
			       slots_per_carrier + slot_id;
			time_slots.insert(slot);
		}


		pdu_id = 0;
		it = time_slots.begin();
		while(it != time_slots.end())
		{
			auto slots = category->getSlots();
			uint16_t nb_replicas = simulation.getNbReplicas();
			uint16_t replicas[nb_replicas];
			for(uint16_t rep_cpt = 0; rep_cpt < nb_replicas; rep_cpt++)
			{
				replicas[rep_cpt] = *it;
				it++;
			}
 
			for(uint16_t rep_cpt = 0; rep_cpt < nb_replicas; rep_cpt++)
			{
				uint16_t slot_id = replicas[rep_cpt];
				// we need a PDU ID else removeCollision will consider all
				// packets the same, this will mislead CRDSA algorithm
				auto sa_packet = Rt::make_ptr<SlottedAlohaPacketData>(
				        Rt::Data(),
				        (saloha_pdu_id_t)pdu_id,
				        uint16_t(0),
				        uint16_t(0),
				        uint16_t(0),
				        nb_replicas,
				        time_sf_t(0));
				// as for request simulation use tal id > BROADCAST_TAL_ID
				// used for filtering
				sa_packet->setSrcTalId(BROADCAST_TAL_ID + 1 + cpt);
				sa_packet->setReplicas(replicas, nb_replicas);
				sa_packet->setTs(slot_id);
				// no need to check here if id exists as we directly
				// get info from the map itself to get IDs
				slots[slot_id]->push_back(std::move(sa_packet));
			}
			pdu_id++;
		}
	}
}

bool SlottedAlohaNcc::addTerminal(tal_id_t tal_id)
{
	saloha_terminals_t::iterator it;
	it = this->terminals.find(tal_id);
	if(it == this->terminals.end())
	{
		std::shared_ptr<TerminalContextSaloha> terminal;
		TerminalMapping<TerminalCategorySaloha>::const_iterator it;
		TerminalCategories<TerminalCategorySaloha>::const_iterator category_it;
		std::shared_ptr<TerminalCategorySaloha> category;

		if(tal_id >= BROADCAST_TAL_ID)
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "Try to add Slotted Aloha terminal context "
			    "for simulated terminal\n");
			return false;
		}

		// Find the associated category
		it = this->terminal_affectation.find(tal_id);
		if(it == this->terminal_affectation.end())
		{
			if(!this->default_category)
			{
				LOG(this->log_saloha, LEVEL_ERROR,
				    "ST #%u cannot be handled by Slotted Aloha context, "
				    "there is no default category\n", tal_id);
				return false;
			}

			LOG(this->log_saloha, LEVEL_INFO,
			    "ST #%d is not affected to a category, using "
			    "default: %s\n", tal_id, 
			    this->default_category->getLabel().c_str());
			category = this->default_category;
		}
		else
		{
			category = it->second;
			if(category == nullptr)
			{
				LOG(this->log_saloha,LEVEL_INFO,
				    "Terminal %d do not use SALOHA", tal_id);
				return true;
			}
		}
		// check if the category is concerned by Slotted Aloha
		if(this->categories.find(category->getLabel()) == this->categories.end())
		{
			LOG(this->log_saloha, LEVEL_INFO,
			    "Terminal %u is not concerned by Slotted Aloha category\n", tal_id);
			return true;
		}

		try
		{
			terminal = std::make_shared<TerminalContextSaloha>(tal_id);
		}
		catch (const std::bad_alloc&)
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "Cannot create terminal context for ST #%d\n",
			    tal_id);
			return false;
		}

		// Add the new terminal to the list
		this->terminals.emplace(tal_id, terminal);

		// add terminal in category and inform terminal of its category
		category->addTerminal(terminal);
		terminal->setCurrentCategory(category->getLabel());
		LOG(this->log_saloha, LEVEL_NOTICE,
		    "Add terminal %u in category %s\n",
		    tal_id, category->getLabel().c_str());
	}
	else
	{
		// terminal already exists, consider it rebooted
		LOG(this->log_saloha, LEVEL_WARNING,
		    "Duplicate ST received with ID #%u\n", tal_id);
		return true;
	}

	return true;
}

