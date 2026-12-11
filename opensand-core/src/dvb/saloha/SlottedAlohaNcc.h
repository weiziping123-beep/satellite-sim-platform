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
 * @file SlottedAlohaNcc.h
 * @brief The Slotted Aloha
 * @author Vincent WINKEL <vincent.winkel@thalesaleniaspace.com> <winkel@live.fr>
 * @author Julien Bernard / Viveris technologies
 */

#ifndef SALOHA_NCC_H
#define SALOHA_NCC_H

#include "SlottedAloha.h"

#include "DvbFrame.h"
#include "NetBurst.h"
#include "TerminalContextSaloha.h"
#include "TerminalCategorySaloha.h"
#include "SlottedAlohaAlgo.h"
#include "UnitConverter.h"
#include "opensand_conf/MetaParameter.h"

#include <list>
#include <functional>
#include <mutex>
#include <chrono>

class SlottedAlohaSimu;

/**
 * @class SlottedAlohaNcc
 * @brief The Slotted Aloha class for NCC
 */
class SlottedAlohaNcc: public SlottedAloha
{
private:
	/// The terminal categories
	TerminalCategories<TerminalCategorySaloha> categories;

	/// The terminal affectation
	TerminalMapping<TerminalCategorySaloha> terminal_affectation;

	/// The default terminal category
	std::shared_ptr<TerminalCategorySaloha> default_category;

	/// The spot id
	spot_id_t spot_id;

	// Helper to simplify context manipulation
	typedef std::map<tal_id_t, std::shared_ptr<TerminalContextSaloha>> saloha_terminals_t;

	/** List of registered terminals */
	saloha_terminals_t terminals;

	/// Algorithm used to check collisions on slots
	std::unique_ptr<SlottedAlohaAlgo> algo;

	/// Parameters to simulate Slotted Aloha traffic
	std::vector<SlottedAlohaSimu> simu;

	typedef std::map<std::string, std::shared_ptr<Probe<int> > > probe_per_cat_t;
	/// Statistics
	probe_per_cat_t probe_collisions;
	probe_per_cat_t probe_collisions_before;
	probe_per_cat_t probe_collisions_ratio;

	/// Slotted Aloha tick counter, used to throttle the [SA-DBG]
	/// slot-occupancy diagnostics print
	unsigned long sa_tick_count{0};

	/// fix bug #10: ALOHA 容量与物理符号预算脱钩的修复支撑。
	/// 每时隙物理净荷字节 = 时隙符号数 × 效率(bit/sym 千分位)/1000 / 8
	/// （init 时在 computeSlotsNumber() 之后按 category 推算保存，
	///   因为调制效率由 computeSlotsNumber() 内部从波形定义写入 converter）。
	/// 多终端共享一条 ALOHA 载波时，每 SA 帧接收容量按
	///   slots数 × sf_per_saframe × slot_payload_bytes 计费，
	/// 超预算包丢弃(不 ACK → ST 超时重传)，使合计吞吐收敛到物理预算内。
	std::map<std::string, double> slot_payload_bytes_per_cat;
	/// 预算丢弃计数探针（每 category）
	probe_per_cat_t probe_capacity_drops;

	/// fix 2026-10-20 对账账本（返向 ALOHA 流量专项验证）：
	/// 旧口径只有 capacity_drops 包数（aloha.capacity_drops.*），拒绝字节靠
	/// 固定片长估算（cap_est），且 GW 到达总量/准入量/去重丢弃/REJECT 均
	/// 无字节探针，导致对账差额不可分解。以下探针使
	/// 到达 = 准入 + 容量拒绝 + 副本去重 + REJECT（互斥、全字节），
	/// 准入 → 重组完成 → LAN 交付逐层可对账。
	probe_per_cat_t probe_rx_bytes;        ///< onRcvFrame 到达分片容器字节（含 saloha 头，已关联终端、分类前总量）
	probe_per_cat_t probe_rx_pkts;         ///< 到达分片事件数
	probe_per_cat_t probe_cap_drop_bytes;  ///< 容量预算拒绝字节（真实值，替代 cap_est 估算）
	probe_per_cat_t probe_dup_drop_pkts;   ///< 跨窗口副本去重丢弃包数
	probe_per_cat_t probe_dup_drop_bytes;  ///< 跨窗口副本去重丢弃字节
	probe_per_cat_t probe_sim_drop_pkts;   ///< GW 内部仿真流量丢弃包数（不占物理预算）
	probe_per_cat_t probe_sim_drop_bytes;  ///< GW 内部仿真流量丢弃字节
	probe_per_cat_t probe_admitted_bytes;  ///< 通过容量预算的字节（含头，进入重组层）
	probe_per_cat_t probe_admitted_pkts;   ///< 通过容量预算的分片数
	probe_per_cat_t probe_pdu_done_bytes;  ///< 重组完成并成功交上层的净荷字节（无 saloha 头）
	probe_per_cat_t probe_pdu_done_pkts;   ///< 重组完成并成功交上层的 PDU 数
	probe_per_cat_t probe_build_fail_pkts; ///< 重组后 build 失败丢弃的 PDU 数
	/// REJECT 发生在终端关联之前（unknown terminal）或时槽不存在，无法归入
	/// category，用全局探针。空口总到达 = Σrx（各 category）+ reject。
	std::shared_ptr<Probe<int>> probe_reject_pkts;  ///< unknown terminal / 不存在时槽丢弃包数
	std::shared_ptr<Probe<int>> probe_reject_bytes; ///< unknown terminal / 不存在时槽丢弃字节（含头）

	/// fix bug #10 二阶段：预算按 SA 帧墙钟窗口跨调用记账。
	/// schedule() 不只由 SoF 触发：BlockDvbNcc 的 SalohaData 分支会对每个
	/// 收到的数据帧再调一次 scheduleCategory（实测 GW 侧调度几乎全部由
	/// 该路径驱动，且 SpotUpward::super_frame_counter 在无 SoF 帧推进时
	/// 保持不变，不能作为窗口基准）。若每次调用重置预算，物理上限会随
	/// 调用次数被放大而失效（实测双 ST 可达 556Kbps ≈ 2×物理容量）。
	/// 改为每 category 独立维护 SA 帧墙钟窗口（period =
	/// frame_duration × sf_per_saframe）：窗口翻转时补充 budget_total，
	/// 窗口内全部调用共享剩余额度。
	struct SA_cap_budget_state_t
	{
		std::chrono::steady_clock::time_point window_start{};
		bool valid{false};      ///< 已完成首次窗口初始化
		double left_bytes{0.0}; ///< 当前窗口剩余预算
	};
	std::map<std::string, SA_cap_budget_state_t> cap_budget_state;
	/// fix bug #10 三阶段：PDU 级预算准入亲和。
	/// 一个 PDU 的首个分片被接纳后，同 PDU 后续分片即使预算不足也接纳
	/// （超支有界，避免"首分片已计费、尾分片被弃、PDU 无法重组"的浪费）；
	/// 首分片被弃后，同 PDU 后续分片一并弃（避免孤儿分片空耗预算）。
	/// 键为 (tal_id, PDU id)：双 ST 共享同一 PDU id 空间，必须区分终端。
	std::set<std::pair<tal_id_t, saloha_pdu_id_t>> cap_admitted_pdus;
	std::set<std::pair<tal_id_t, saloha_pdu_id_t>> cap_rejected_pdus;
	/// fix bug #10 三阶段：跨调用的副本去重。
	/// ST 每分片发 replicas 个副本，不同副本在不同 saloha 数据帧内到达，
	/// 各自触发一次 scheduleCategory 调用，而 DSA 算法的 accepted_ids 是
	/// 调用局部变量——跨调用的副本各自"独立无碰撞"被重复接纳，
	/// 预算被双倍扣费，有效上限减半（实测单 ST ~110K 而非 ~223K）。
	/// 键为 (tal_id, 唯一ID字节串)，随窗口翻转清理（副本到达间隔为毫秒级）。
	std::set<std::pair<tal_id_t, std::string>> processed_unique_ids;
	/// 诊断用：最近一次 tick 检查通过的 superframe_counter
	time_sf_t dbg_last_sf_counter{0};

	/// fix 8.2.0 bug #20: the Slot containers are touched concurrently
	/// by the upward receive thread (onRcvFrame -> push_back) and by the
	/// NCC schedule thread (scheduleCategory / removeCollisions ->
	/// erase / clear / iterate) without any lock. A push_back racing a
	/// clear/erase corrupted the vectors and crashed the GW (SIGSEGV)
	/// under load. This mutex serializes both paths.
	std::mutex slots_mutex;

	/// Callback used to update the GW-side simulation of the source
	/// terminal MODCOD from the C/N of received Slotted Aloha frames.
	/// Slotted Aloha terminals do not emit SAC frames, so without this
	/// hook the forward scheduler would keep using the initial (most
	/// efficient) MODCOD for these terminals and the frames sent to them
	/// would always be dropped by the ST physical layer.
	std::function<void(tal_id_t, double)> fmt_update_cb;

	/// Cache mapping a received PDU id to the terminal that originates
	/// it. Only the first fragment of a Slotted Aloha PDU carries the
	/// Ethernet header, so the source can only be resolved from the MAC
	/// address for the first fragment; the other fragments are resolved
	/// through this cache.
	std::map<saloha_pdu_id_t, tal_id_t> pdu_src_cache;

public:
	/**
	 * @brief Register the callback used to notify the caller of the
	 *        terminal MODCOD update from the C/N of received frames
	 *
	 * @param cb  the callback(tal_id, cni)
	 */
	void setFmtUpdateCallback(std::function<void(tal_id_t, double)> cb)
	{
		this->fmt_update_cb = std::move(cb);
	}
	SlottedAlohaNcc();

	~SlottedAlohaNcc();

	static void generateConfiguration(std::shared_ptr<OpenSANDConf::MetaParameter> disable_ctrl_plane);

	/*
	 * Init the Slotted Aloha NCC class
	 *
	 * @param categories             The terminal categories
	 * @param terminal_affectation   The terminal affectation
	 * @param default_category       The default terminan category
	 * @param spot                   The spot
	 * @param converter              The slots number computer
	 *
	 * @return true on success, false otherwise
	 */
	bool init(const TerminalCategories<TerminalCategorySaloha> &categories,
	          const TerminalMapping<TerminalCategorySaloha> &terminal_affectation,
	          std::shared_ptr<TerminalCategorySaloha> default_category,
	          spot_id_t spot,
	          UnitConverter &converter);

	/**
	 * Schedule Slotted Aloha packets
	 *
	 * @param burst                 burst to build containing packets to
	 *                              propagate to encap block
	 * @param complete_dvb_frames   frames to attach Slotted Aloha frame to send
	 * @param superframe_counter    current superframe counter
	 *
	 * @return true if packets was successful scheduled, false otherwise
	 */
	bool schedule(Rt::Ptr<NetBurst> &burst,
	              std::list<Rt::Ptr<DvbFrame>> &complete_dvb_frames,
	              time_sf_t superframe_counter);

	// Implementation of a virtual functions
	bool onRcvFrame(Rt::Ptr<DvbFrame> frame);

	/// fix 8.2.0: recover the source terminal id from the source MAC of
	/// a raw Ethernet frame using the infrastructure SARP table
	tal_id_t lookupTerminalByMac(const Rt::Data &frame_data) const;

	/// fix 8.2.0: QoS fallback for raw Ethernet frames
	qos_t extractQosFromEthernet(const Rt::Data &frame_data) const;

	/**
	 * @brief Add a new Slotted Aloha terminal context
	 *
	 * @return true on success, false otherwise
	 */
	bool addTerminal(tal_id_t tal_id);

private:
	/**
	 * Remove Slotted Aloha header
	 *
	 * @param packet The slotted aloha packet
	 * @return Encap packet without Slotted Aloha encapsulation
	 */
	Rt::Ptr<NetPacket> removeSalohaHeader(Rt::Ptr<SlottedAlohaPacketData> packet);

	/**
	 * @brief Call a specific algorithm to remove all collided packets
	 *
	 * @param category  The terminal category
	 */
	void removeCollisions(std::shared_ptr<TerminalCategorySaloha> category);

	/**
	 * @brief Simulate traffic to get some performance statistics with minimal plateform
	 *
	 * @param category    The terminal category
	 * @param simulation  The simulation parameters
	 */
	void simulateTraffic(std::shared_ptr<TerminalCategorySaloha> category,
	                     const SlottedAlohaSimu &simulation);

	/**
	 * Schedule Slotted Aloha packets per category
	 *
	 * @param category              The category to schedule on
	 * @param burst                 burst to build containing packets to
	 *                              propagate to encap block
	 * @param complete_dvb_frames   frames to attach Slotted Aloha frame to send
	 *
	 * @return true if packets were successful scheduled, false otherwise
	 */
	bool scheduleCategory(std::shared_ptr<TerminalCategorySaloha> category,
	                      Rt::Ptr<NetBurst> &burst,
	                      std::list<Rt::Ptr<DvbFrame>> &complete_dvb_frames);
};

/**
 * @class AlohaPacketComparator
 * @brief Functor to compare data Aloha packets for the std::sort function
 */
class AlohaPacketComparator
{
public:
	AlohaPacketComparator(uint16_t slots_per_carrier):
		slots_per_carrier(slots_per_carrier)
	{};

	/**
	 * Sort packets after removing algorithm to propagate packets to encap block
	 * in the correct order. This method is a std::sort callback called for
	 * each iteration
	 *
	 * @param pkt1  first packet to compare
	 * @param pkt2  second packet to compare
	 *
	 * @return true if order is good, false otherwise
	 */
	bool operator()(const Rt::Ptr<SlottedAlohaPacketData>& pkt1,
	                const Rt::Ptr<SlottedAlohaPacketData>& pkt2)
	{
		uint16_t replica_1 = pkt1->getReplica(0);
		uint16_t replica_2 = pkt2->getReplica(0);

		// First replica slot allows ordering
		// TODO in terminal, we use slots sorted in the entire category,
		// not per carrier => no module here !
		return (((replica_1 /*% this->slots_per_carrier*/) <
		         (replica_2 /*% this->slots_per_carrier*/)) &&
		        (pkt1->getSrcTalId() == pkt2->getSrcTalId()) &&
		        (pkt1->getSrcTalId())); // no need to sort simulated traffic
	};

private:
	/// The slots per carrier
	uint16_t slots_per_carrier; // TODO we work per category, not useful,
	                            //      see upper todo
};


/**
 * @class SlottedAlohaSimu
 * @brief Parameters for Slotted Aloha traffic simulation on a category
 */
class SlottedAlohaSimu
{
public:
	/**
	 * @brief Constructor
	 *
	 * @param category        The category concerned by these simulation parameters
	 * @param nb_max_packets  The maximum number of packets on the category
	 * @param nb_replicas     The number of replicas
	 * @param ratio           The ratio of the band the traffic should occupy
	 */
	SlottedAlohaSimu(std::shared_ptr<const TerminalCategorySaloha> category,
	                 uint16_t nb_max_packets,
	                 uint16_t nb_replicas,
	                 uint8_t ratio):
		cat_label(category->getLabel()),
		nb_replicas(nb_replicas)
	{
		uint16_t nb_packets;
		uint16_t nb_slots;
		uint16_t slots_per_carrier;

		this->log_init = Output::Get()->registerLog(LEVEL_WARNING, "Dvb.init");
		slots_per_carrier = floor(category->getSlotsNumber() /
		                          category->getCarriersNumber());
	
		nb_slots = round((category->getSlotsNumber() * ratio) / 100);
		nb_packets = nb_slots * this->nb_replicas;
		this->nb_tal = floor(nb_slots / nb_max_packets);
		this->nb_packets_per_tal = floor(nb_slots / nb_tal) * this->nb_replicas;
		if(this->nb_packets_per_tal > slots_per_carrier)
		{
			LOG(this->log_init, LEVEL_WARNING,
			    "The simulation traffic is too high for category %s, "
			    "please consider modifying nb_max_packets. Too many packet "
			    "per terminal\n", this->cat_label.c_str());
			// set maxium packets per terminal and adjust terminal number
			this->nb_packets_per_tal = floor(slots_per_carrier / this->nb_replicas) *
			                           this->nb_replicas;
			this->nb_tal = floor(nb_packets /
			                     (this->nb_packets_per_tal / this->nb_replicas));
		}


		LOG(this->log_init, LEVEL_NOTICE,
		    "category %s, simulate %d%% ( => %u slots out of %u), "
		    "%u replicas => %u total packets "
		    "(%u terminals, %u packets per terminal)",
		    this->cat_label.c_str(), ratio, nb_slots,
		    category->getSlotsNumber(), this->nb_replicas, nb_packets,
		    this->nb_tal, this->nb_packets_per_tal);
	}

	/**
	 * @brief Get the label of the category for these simulation parameters
	 *
	 * @return the label of the category
	 */
	std::string getCategory(void) const
	{
		return this->cat_label;
	};

	/**
	 * @brief Get the number of simulated terminals
	 *
	 * @return the number of simulated terminals
	 */
	tal_id_t getNbTal(void) const
	{
		return this->nb_tal;
	};

	/**
	 * @brief Get the number of simulated packets per terminal
	 *
	 * @return the number of simulated packets per terminal
	 */
	uint16_t getNbPacketsPerTal(void) const
	{
		return this->nb_packets_per_tal;
	};

	/**
	 * @brief Get the number of replicas
	 *
	 * @return the number of replicas
	 */
	uint16_t getNbReplicas(void) const
	{
		return this->nb_replicas;
	};

protected:
	// TODO this would be better to do something more random with mean nbr of pkt per tal,
	//      mean number of tal
	/// The label of the category
	std::string cat_label;
	/// The number of replicas
	uint16_t nb_replicas;
	/// The number of terminal
	tal_id_t nb_tal;
	/// The number of packets per terminal
	uint16_t nb_packets_per_tal;
	/// Logger
	std::shared_ptr<OutputLog> log_init;
};

#endif

