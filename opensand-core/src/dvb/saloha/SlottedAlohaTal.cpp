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
 * @file SlottedAlohaTal.cpp
 * @brief The Slotted Aloha
 * @author Vincent WINKEL <vincent.winkel@thalesaleniaspace.com> <winkel@live.fr>
 * @author Julien Bernard / Viveris technologies
 * @author Joaquin MUGUERZA <jmuguerza@toulouse.viveris.com> / Viveris technologies
*/

#include <opensand_rt/Types.h>

#include "SlottedAlohaTal.h"
#include "SlottedAlohaBackoffBeb.h"
#include "SlottedAlohaBackoffEied.h"
#include "SlottedAlohaBackoffMimd.h"
#include "SlottedAlohaPacketCtrl.h"

#include "OpenSandModelConf.h"
#include "PhysicalLayerPlugin.h"
#include "DvbFifo.h"
#include "FifoElement.h"


SlottedAlohaTal::SlottedAlohaTal():
	SlottedAloha(),
	tal_id(),
	timeout_saf(),
	packets_wait_ack(),
	nb_success(0),
	nb_max_packets(0),
	nb_replicas(0),
	nb_max_retransmissions(0),
	base_id(0),
	backoff(nullptr),
	category(NULL),
	dvb_fifos()
{
}

void SlottedAlohaTal::generateConfiguration()
{
	auto Conf = OpenSandModelConf::Get();

	auto types = Conf->getModelTypesDefinition();
	types->addEnumType("backoff_algo", "Randow Access Back Off Algorithm", {"BEB", "EIED", "MIMD"});

	auto conf = Conf->getOrCreateComponent("access", "Access", "MAC layer configuration");
	auto settings = Conf->getOrCreateComponent("settings", "Settings", conf);
	auto enabled = settings->addParameter("ra_enabled", "Enable CRDSA", types->getType("bool"));

	auto ra = conf->getOrCreateComponent("random_access", "Random Access");
	Conf->setProfileReference(ra, enabled, true);
	ra->getOrCreateParameter("timeout", "Timeout", types->getType("ushort"))->setUnit("slotted aloha frames");
	ra->getOrCreateParameter("replicas", "Replicas", types->getType("ushort"))->setUnit("packets");
	ra->getOrCreateParameter("max_packets", "Max Packets", types->getType("ushort"))->setUnit("packets");
	ra->getOrCreateParameter("max_retry", "Max Retransmissions", types->getType("ushort"))->setUnit("packets");
	ra->getOrCreateParameter("backoff_algo", "Back Off Algorithm", types->getType("backoff_algo"));
	ra->getOrCreateParameter("max_cw", "Max Cw", types->getType("ushort"))->setUnit("slotted aloha frames");
	ra->getOrCreateParameter("backoff_multiple", "Back Off Multiple", types->getType("ushort"));
}

bool SlottedAlohaTal::init(tal_id_t tal_id,
                           std::shared_ptr<TerminalCategorySaloha> category,
                           std::shared_ptr<fifos_t> dvb_fifos,
                           UnitConverter &converter)
{
	time_ms_t sat_delay_ms;
	time_ms_t timeout_ms;
	time_ms_t min_timeout_ms;
	std::string backoff_name;
	
	// Ensure parent init has been done
	if(!this->is_parent_init)
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "Parent 'init()' method must be called first.\n");
		return false;
	}

	this->tal_id = tal_id;
	this->category = category;
	this->category->computeSlotsNumber(converter);

	this->dvb_fifos = dvb_fifos;

	//******************************************************
	// get all value into saloha section and common section
	//******************************************************

	auto Conf = OpenSandModelConf::Get();
	auto saloha_section = Conf->getProfileData()->getComponent("access")->getComponent("random_access");

	if(!OpenSandModelConf::extractParameterData(saloha_section->getParameter("max_packets"), this->nb_max_packets))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'max packets'\n");
		return false;
	}

	if(!OpenSandModelConf::extractParameterData(saloha_section->getParameter("replicas"), this->nb_replicas))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'replicas'\n");
		return false;
	}

	/// check nb_max_packets
	//  we limit maximum to the number of slots per carrier to avoid two packets to
	//  be sent on the same slot but at different frequencies
	//  (we may have different slots depending on band and carriers but here we
	//   do as if all carriers and slots were the same, this is a convenient approx)
	if((unsigned)(this->nb_max_packets * this->nb_replicas) >
	   (this->category->getSlotsNumber() / this->category->getCarriersNumber()))
	{
		LOG(this->log_init, LEVEL_WARNING,
		    "Maximum packet per Slotted Aloha frames is bigger than "
		    "slots number !\n");
		this->nb_max_packets = this->category->getSlotsNumber() /
		                       (this->nb_replicas * this->category->getCarriersNumber());
	}

	// fix 8.2.0 bug #18: compute the largest payload that fits in one
	// saloha frame (fresh frame free space minus the packet header, the
	// replicas array included). Oversized packets are split by
	// addSalohaHeader() into fragments of at most this size.
	{
		SlottedAlohaFrameData probe_frame;
		const std::size_t fresh_free = probe_frame.getFreeSpace();
		const std::size_t overhead = sizeof(saloha_data_hdr_t)
		                           + this->nb_replicas * sizeof(uint16_t);
		this->sa_max_chunk = (fresh_free > overhead) ? (fresh_free - overhead) : 0;
		fprintf(stderr, "[SA-DBG] saloha init: frame_free=%zu pkt_overhead=%zu max_chunk=%zu slots=%u carriers=%u (max_pkts=%u x replicas=%u)\n",
		        fresh_free, overhead, this->sa_max_chunk,
		        this->category->getSlotsNumber(), this->category->getCarriersNumber(),
		        (unsigned)this->nb_max_packets, (unsigned)this->nb_replicas);
	}

	if(!OpenSandModelConf::extractParameterData(saloha_section->getParameter("timeout"), this->timeout_saf))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'timeout'\n");
		return false;
	}

	// Get the max delay
	if(!Conf->getCrdsaMaxSatelliteDelay(sat_delay_ms))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'schedulers': missing parameter 'crdsa max delay'\n");
		return false;
	}

	auto sf_duration = std::chrono::duration_cast<time_ms_t>(this->frame_duration * this->sf_per_saframe);
	timeout_ms = this->timeout_saf * sf_duration;
	min_timeout_ms = 2 * sat_delay_ms + sf_duration;
	if (timeout_ms <= min_timeout_ms)
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "Slotted Aloha timeout too low ! (%u < %u)",
		    timeout_ms, min_timeout_ms);
		return false;
	}

	if(!OpenSandModelConf::extractParameterData(saloha_section->getParameter("max_retry"), this->nb_max_retransmissions))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'maximum retransmissions'\n");
		return false;
	}

	if(!OpenSandModelConf::extractParameterData(saloha_section->getParameter("backoff_algo"), backoff_name))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'backoff algorithm'\n");
		return false;
	}

	uint16_t max;
	if(!OpenSandModelConf::extractParameterData(saloha_section->getParameter("max_cw"), max))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'max CW'\n");
		return false;
	}

	uint16_t multiple;
	if(!OpenSandModelConf::extractParameterData(saloha_section->getParameter("backoff_multiple"), multiple))
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "section 'random_access': missing parameter 'backoff multiple'\n");
		return false;
	}

	if(backoff_name == "BEB")
	{
		this->backoff = std::make_unique<SlottedAlohaBackoffBeb>(max, multiple);
	}
	else if(backoff_name == "EIED")
	{
		this->backoff = std::make_unique<SlottedAlohaBackoffEied>(max, multiple);
	}
	else if(backoff_name == "MIMD")
	{
		this->backoff = std::make_unique<SlottedAlohaBackoffMimd>(max, multiple);
	}
	else
	{
		LOG(this->log_init, LEVEL_ERROR,
		    "failed to initialize Slotted Aloha '%s' backoff",
		    backoff_name.c_str());
		return false;
	}

	auto output = Output::Get();
	for(auto &&[qos, fifo]: *(this->dvb_fifos))
	{
		if(fifo->getAccessType() != ReturnAccessType::saloha)
		{
			continue;
		}
		std::shared_ptr<Probe<int>> probe_ret;
		std::shared_ptr<Probe<int>> probe_wait;
		std::shared_ptr<Probe<int>> probe_nb_drop;
		std::shared_ptr<Probe<int>> probe_txf;
		std::shared_ptr<Probe<int>> probe_txr;
		std::shared_ptr<Probe<int>> probe_txd;
		std::shared_ptr<Probe<int>> probe_dropb;

		probe_ret = output->registerProbe<int>("Aloha.retransmissions." + fifo->getName(), true, SAMPLE_SUM);
		probe_wait = output->registerProbe<int>("Aloha.wait." + fifo->getName(), true, SAMPLE_LAST);
		probe_nb_drop = output->registerProbe<int>("Aloha.drops." + fifo->getName(), true, SAMPLE_SUM);
		// fix 2026-10-20 对账账本：真实空口发射字节（st_send 不含重传/副本）
		probe_txf = output->registerProbe<int>("Aloha.tx_first_bytes." + fifo->getName(), true, SAMPLE_SUM);
		probe_txr = output->registerProbe<int>("Aloha.tx_retx_bytes." + fifo->getName(), true, SAMPLE_SUM);
		probe_txd = output->registerProbe<int>("Aloha.tx_dup_bytes." + fifo->getName(), true, SAMPLE_SUM);
		probe_dropb = output->registerProbe<int>("Aloha.drop_bytes." + fifo->getName(), true, SAMPLE_SUM);
		this->probe_retransmission.emplace(qos, probe_ret);
		this->probe_wait_ack.emplace(qos, probe_wait);
		this->probe_drop.emplace(qos, probe_nb_drop);
		this->probe_tx_first_bytes.emplace(qos, probe_txf);
		this->probe_tx_retx_bytes.emplace(qos, probe_txr);
		this->probe_tx_dup_bytes.emplace(qos, probe_txd);
		this->probe_drop_bytes.emplace(qos, probe_dropb);
	}
	this->probe_backoff = output->registerProbe<int>("Aloha.backoff.cw", true, SAMPLE_MAX);
	// fix 2026-10-20：探针名必须三段（section.unit.stat）才会进 CSV——两段名
	// （如原 "Aloha.backoff"）因 root 下无 "aloha" unit 从未出现在 CSV。
	this->probe_retx_queue = output->registerProbe<int>("Aloha.retx_queue.pkts", true, SAMPLE_LAST);

	return true;
}


std::vector<Rt::Ptr<SlottedAlohaPacketData>> SlottedAlohaTal::addSalohaHeader(Rt::Ptr<NetPacket> encap_packet)
{
	std::vector<Rt::Ptr<SlottedAlohaPacketData>> out;
	const Rt::Data payload = encap_packet->getData();
	const std::size_t total = payload.size();

	// fix 8.2.0 bug #18: packets larger than the saloha frame capacity
	// (~MSG_SALOHA_SIZE_MAX, e.g. default iperf3 datagrams) previously failed
	// in SlottedAlohaFrame::addPacket() whatever the frame and were silently
	// dropped by the ST. Split such a packet into several saloha packets
	// sharing one PDU id (seq = fragment index, pdu_nb = fragment count):
	// the GW reassembly in TerminalContextSaloha already collects fragments
	// per (qos, PDU id) until pdu_nb packets are received, and the GW
	// scheduler concatenates the payloads back into one packet.
	const std::size_t chunk = (this->sa_max_chunk > 0) ? this->sa_max_chunk
	                                                   : (total > 0 ? total : 1);
	const uint16_t frags = (total > 0)
	                       ? static_cast<uint16_t>((total + chunk - 1) / chunk)
	                       : 1;
	if(frags > 1)
	{
		fprintf(stderr, "[SA-DBG] split %zuB packet into %u saloha fragments (chunk=%zu)\n",
		        total, frags, chunk);
	}

	for(uint16_t i = 0; i < frags; i++)
	{
		const std::size_t off = static_cast<std::size_t>(i) * chunk;
		const std::size_t len = (total > off) ? std::min(chunk, total - off) : 0;
		auto sa_packet = Rt::make_ptr<SlottedAlohaPacketData>(payload.substr(off, len),
		                                                      this->base_id,     // id
		                                                      0,                 // ts - set after initialization
		                                                      i,                 // seq = fragment index
		                                                      frags,             // pdu_nb = fragment count
		                                                      this->nb_replicas, // nb_replicas
		                                                      this->timeout_saf);
		sa_packet->setSrcTalId(encap_packet->getSrcTalId());
		sa_packet->setQos(encap_packet->getQos());
		// fix 2026-10-19 (wire): 帧头携带源终端 ID，GW 直接读取。
		// 避免 GW 依赖首分片 MAC 反查 + PDU 缓存（高负载下缓存整批清空、
		// 且双 ST 共享同一 PDU id 空间，导致后分片被 REJECT、整 PDU 不可达）。
		sa_packet->setSrcTalWire(this->tal_id);
		LOG(this->log_saloha, LEVEL_DEBUG,
		    "New Slotted Aloha packet of size %zu (fragment %u/%u), source terminal = %u, qos = %u\n",
		    sa_packet->getTotalLength(), i + 1, frags,
		    sa_packet->getSrcTalId(), sa_packet->getQos());
		out.push_back(std::move(sa_packet));
	}
	// one PDU id per lower-layer packet: the whole fragment set shares it
	this->base_id++;
	return out;
}


bool SlottedAlohaTal::onRcvFrame(Rt::Ptr<DvbFrame> dvb_frame)
{
	auto frame = dvb_frame_upcast<SlottedAlohaFrame>(std::move(dvb_frame));
	if(frame->getDataLength() <= 0)
	{
		LOG(this->log_saloha, LEVEL_DEBUG,
		    "skip Slotted Aloha frame with no packet");
		return true;
	}

	LOG(this->log_saloha, LEVEL_INFO,
	    "New Slotted Aloha frame containing %u packets\n",
	    frame->getDataLength());

	std::size_t previous_length = 0;
	for(unsigned int cpt = 0; cpt < frame->getDataLength(); cpt++)
	{
		std::unique_ptr<SlottedAlohaPacketCtrl> ctrl_pkt;
		Rt::Data payload = frame->getPayload(previous_length);
		std::size_t current_length = SlottedAlohaPacketCtrl::getPacketLength(payload);

		try
		{
			ctrl_pkt = std::make_unique<SlottedAlohaPacketCtrl>(payload.c_str(), current_length);
			previous_length += current_length;
		}
		catch (const std::bad_alloc&)
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "cannot create a Slotted Aloha control packet\n");
			continue;
		}
		if(ctrl_pkt->getTerminalId() != this->tal_id)
		{
			// control packet for another terminal
			continue;
		}

		switch(ctrl_pkt->getCtrlType())
		{
			case SALOHA_CTRL_ACK:
			{
				uint16_t ids[4];
				bool dup = true;
				saloha_packets_data_t::iterator packet;
				saloha_id_t id = ctrl_pkt->getId();

				SlottedAlohaPacket::convertPacketId(id, ids);
				packet = this->packets_wait_ack[ids[SALOHA_ID_QOS]].begin();
				LOG(this->log_saloha, LEVEL_DEBUG,
				    "ACK received for packet with ID %s\n",
				    id.c_str());
				while(packet != this->packets_wait_ack[ids[SALOHA_ID_QOS]].end())
				{
					saloha_id_t data_id = (*packet)->getUniqueId();
					if(id == data_id)
					{
						uint16_t cw;
						LOG(this->log_saloha, LEVEL_DEBUG,
						    "Packet with ID %s found in packets waiting for ack "
						    "and removed\n", data_id.c_str());
					this->nb_success++;
					cw = this->backoff->setReady();
					if (this->probe_backoff)
					{
						this->probe_backoff->put(cw);
					}
						this->packets_wait_ack[ids[SALOHA_ID_QOS]].erase(packet);
						dup = false;
						break;
					}
					packet++;
				}
				if(dup)
				{
					LOG(this->log_saloha, LEVEL_NOTICE,
					    "Potentially duplicated ACK received for ID %s\n",
					    id.c_str());
				}
				break;
			}
			//NB: Possibility to add new control signals
			default:
			{
				LOG(this->log_saloha, LEVEL_ERROR,
				    "failed to get a Slotted Aloha signal control packet "
				    "(unknown type %u)", ctrl_pkt->getCtrlType());
			}
		}
	}

	return true;
}

bool SlottedAlohaTal::schedule(std::list<Rt::Ptr<DvbFrame>> &complete_dvb_frames,
                               time_sf_t sf_counter)
{
	uint16_t nb_retransmissions;
	std::map<qos_t, saloha_packets_data_t>::iterator wack_it;
	saloha_packets_data_t::iterator packet;
	Rt::Ptr<SlottedAlohaFrame> frame = Rt::make_ptr<SlottedAlohaFrame>(nullptr);
	saloha_ts_list_t ts;
	saloha_ts_list_t::iterator i_ts;
	uint16_t nbr_packets = 0;
	uint16_t nbr_packets_total = 0;

	if(!this->isSalohaFrameTick(sf_counter))
	{
		goto skip;
	}
	this->backoff->tick();
	// [SA-DBG] saloha tick with superframe counter (phase-alignment analysis
	// between the two STs and the GW accumulation windows)
	fprintf(stderr, "[SA-DBG] ST saloha tick sf=%u\n", (unsigned)sf_counter);
	fprintf(stderr, "[SA-DBG] tick=%u backoff->tick done\n", (unsigned)sf_counter);
	nb_retransmissions = 0;
	// Decrease timeout of waiting packets
	// We do that here because we may skip depending on backoff
	for(wack_it = this->packets_wait_ack.begin();
	    wack_it != this->packets_wait_ack.end();
	    ++wack_it)
	{
		for(auto&& packet : wack_it->second)
		{
			packet->decTimeout();
		}
	}
	fprintf(stderr, "[SA-DBG] tick=%u decTimeout done (wack maps=%zu)\n", (unsigned)sf_counter, this->packets_wait_ack.size());

	if(!this->backoff->isReady())
	{
		goto skip;
	}

	if(complete_dvb_frames.size())
	{
		LOG(this->log_saloha, LEVEL_INFO,
		    "Schedule Slotted Aloha packets, %zu complete frames at the moment\n",
		    complete_dvb_frames.size());
	}

	// If waiting packets can be retransmitted, store them in retransmission_packets
	for(wack_it = this->packets_wait_ack.begin();
	    wack_it != this->packets_wait_ack.end();
	    ++wack_it)
	{
		packet = wack_it->second.begin();
		while(packet != wack_it->second.end())
		{
		auto& sa_packet = *packet;
			if(sa_packet->isTimeout())
			{
				fprintf(stderr, "[SA-DBG] tick=%u packet timeout hit\n", (unsigned)sf_counter);
				if(sa_packet->canBeRetransmitted(this->nb_max_retransmissions))
				{
					fprintf(stderr, "[SA-DBG] retransmit branch enter\n");
					LOG(this->log_saloha, LEVEL_NOTICE,
					    "Packet %s not acked, will be retransmitted\n",
					    sa_packet->getUniqueId().c_str());
					fprintf(stderr, "[SA-DBG] not-acked log ok\n");
					sa_packet->incNbRetransmissions();
					sa_packet->setTimeout(this->timeout_saf);
					fprintf(stderr, "[SA-DBG] timeout set ok, inserting to retrans list sz=%zu\n", this->retransmission_packets.size());
					this->retransmission_packets.insert(
						this->retransmission_packets.begin() + nb_retransmissions,
						std::move(sa_packet));
					fprintf(stderr, "[SA-DBG] insert ok\n");
					nb_retransmissions++;
				}
				else
				{
					uint16_t cw;
					LOG(this->log_saloha, LEVEL_WARNING,
					    "Packet %s lost\n",
					    sa_packet->getUniqueId().c_str());
				{
					auto it_d = this->probe_drop.find(sa_packet->getQos());
					if(it_d != this->probe_drop.end() && it_d->second)
					{
						it_d->second->put(1);
					}
					// fix 2026-10-20 对账账本：max_retry 耗尽丢弃的字节（包数探针 aloha.drops 的字节伴生量）
					auto it_db = this->probe_drop_bytes.find(sa_packet->getQos());
					if(it_db != this->probe_drop_bytes.end() && it_db->second)
					{
						it_db->second->put((int)sa_packet->getTotalLength());
					}
				}
					cw = this->backoff->setCollision();
					if (this->probe_backoff)
					{
						this->probe_backoff->put(cw);
					}
				}
				// erase goes to next iterator
				wack_it->second.erase(packet);
				continue;
			}
			packet++;
		}
	}

	if(nb_retransmissions)
	{
		LOG(this->log_saloha, LEVEL_NOTICE,
		    "%u packets added in retransmission FIFOs\n",
		    nb_retransmissions);
		this->nb_success = 0;
	}

	try
	{
		frame = Rt::make_ptr<SlottedAlohaFrameData>();
	}
	catch (const std::bad_alloc&)
	{
		LOG(this->log_saloha, LEVEL_ERROR,
		    "failed to create a Slotted Aloha data frame");
		return false;
	}
	ts = this->getTimeSlots(); // Get random unique time slots

	// fix bug #10 三阶段（ST 侧）：交换发送优先级——新包优先，重传次之。
	// 原实现重传包绝对优先，过载时被 GW 预算拒绝的包反复重传挤占全部时隙，
	// 同 PDU 兄弟分片被饿死，GW 侧 PDU 完成率仅 ~58%（准入预算无法转化为
	// 有效交付）。被拒包同窗口内重传本就是徒劳（GW 侧拒绝集合直接丢），
	// 而兄弟分片对重组是时敏的；重传改用剩余时隙，轻负载时两者都能发完。
	i_ts = ts.begin();
	// Send new packets (high priority)
	for(auto &&[qos, fifo]: *(this->dvb_fifos))
	{
		// the allocated slot limits the capacity
		if(nbr_packets_total >= ts.size())
		{
			break;
		}

		if(fifo->getAccessType() != ReturnAccessType::saloha)
		{
			continue;
		}
		for (auto &&elem: *fifo)
		{
			Rt::Ptr<SlottedAlohaPacketData> sa_packet = elem->releaseElem<SlottedAlohaPacketData>();
			auto replicas = sa_packet->getNbReplicas();

			if(!this->addPacketInFrames(complete_dvb_frames,
			                            frame, std::move(sa_packet),
			                            i_ts, qos, false))
			{
				LOG(this->log_saloha, LEVEL_ERROR,
				    "failed to add a Slotted Aloha packet in data frame");
				continue;
			}
			nbr_packets++;
			nbr_packets_total += replicas;

			if (nbr_packets_total + this->nb_replicas > ts.size())
			{
				break;
			}
		}
		if(nbr_packets)
		{
			LOG(this->log_saloha, LEVEL_INFO,
			    "%u packets added to Slotted Aloha frames from %s fifo\n",
			    nbr_packets, fifo->getName());
			nbr_packets = 0;
		}
	}

	// Send packets which can be retransmitted (lower priority, remaining slots)
	packet = this->retransmission_packets.begin();
	while(packet != this->retransmission_packets.end() &&
	      nbr_packets_total + (*packet)->getNbReplicas() <= ts.size())
	{
		auto& sa_packet = *packet;
		qos_t qos = sa_packet->getQos();
		auto replicas = sa_packet->getNbReplicas();

		if(!this->addPacketInFrames(complete_dvb_frames,
		                            frame, std::move(sa_packet),
		                            i_ts, qos, true))
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "failed to add a Slotted Aloha packet in data frame");
			packet++;
			continue;
		}
		{
			auto it_r = this->probe_retransmission.find(qos);
			if(it_r != this->probe_retransmission.end() && it_r->second)
			{
				it_r->second->put(1);
			}
		}
		// erase goes to next iterator
		this->retransmission_packets.erase(packet);
		nbr_packets++;
		nbr_packets_total += replicas;
	}

	if(nbr_packets)
	{
		LOG(this->log_saloha, LEVEL_INFO,
		    "%u retransmission packets added to Slotted Aloha frames\n",
		    nbr_packets);
		nbr_packets = 0;
	}

	// add last frame in complete_dvb_frames
	if(frame->getDataLength())
	{
		complete_dvb_frames.push_back(dvb_frame_downcast(std::move(frame)));
	}
	if(complete_dvb_frames.size())
	{
		LOG(this->log_saloha, LEVEL_INFO,
		    "Slotted Aloha scheduled, there is now %zu complete frames to send\n",
		    complete_dvb_frames.size());
	}

skip:
	for(wack_it = this->packets_wait_ack.begin();
	    wack_it != this->packets_wait_ack.end();
	    ++wack_it)
	{
		auto it_w = this->probe_wait_ack.find((*wack_it).first);
		if(it_w != this->probe_wait_ack.end() && it_w->second)
		{
			it_w->second->put((*wack_it).second.size());
		}
	}
	// fix 2026-10-20 对账账本：重传队列深度（排空判定用，SAMPLE_LAST）
	if(this->probe_retx_queue)
	{
		this->probe_retx_queue->put((int)this->retransmission_packets.size());
	}

	// keep the probes refreshing
	for(auto &&[qos, fifo]: *(this->dvb_fifos))
	{
		if(fifo->getAccessType() != ReturnAccessType::saloha)
		{
			continue;
		}
		auto it_r = this->probe_retransmission.find(qos);
		if(it_r != this->probe_retransmission.end() && it_r->second)
		{
			it_r->second->put(0);
		}
		auto it_d = this->probe_drop.find(qos);
		if(it_d != this->probe_drop.end() && it_d->second)
		{
			it_d->second->put(0);
		}
		// fix 2026-10-20 对账账本：字节探针保活（put(0) 使无发射的采样周期在 CSV 里显式为 0，
		// 与“无 put = 无事件 = 0”的口径兼容且更易读）
		auto it_tf = this->probe_tx_first_bytes.find(qos);
		if(it_tf != this->probe_tx_first_bytes.end() && it_tf->second)
		{
			it_tf->second->put(0);
		}
		auto it_tr = this->probe_tx_retx_bytes.find(qos);
		if(it_tr != this->probe_tx_retx_bytes.end() && it_tr->second)
		{
			it_tr->second->put(0);
		}
		auto it_td = this->probe_tx_dup_bytes.find(qos);
		if(it_td != this->probe_tx_dup_bytes.end() && it_td->second)
		{
			it_td->second->put(0);
		}
		auto it_db = this->probe_drop_bytes.find(qos);
		if(it_db != this->probe_drop_bytes.end() && it_db->second)
		{
			it_db->second->put(0);
		}
	}
	return true;
}

saloha_ts_list_t SlottedAlohaTal::getTimeSlots(void)
{
	saloha_ts_list_t tmp;
	saloha_ts_list_t time_slots;
	uint16_t max;
	uint16_t nb_packets;
	uint16_t slot;
	saloha_ts_list_t::iterator id;
	fprintf(stderr, "[SA-DBG] getTimeSlots enter (category=%p)\n", (void*)this->category.get());
	if(!this->category)
	{
		fprintf(stderr, "[SA-DBG] getTimeSlots: NULL category, return empty\n");
		return time_slots;
	}
	// slots per carrier is a mean because we may have carriers groups
	// with different parameters
	const unsigned int carriers_num = this->category->getCarriersNumber();
	if(carriers_num == 0)
	{
		fprintf(stderr, "[SA-DBG] getTimeSlots: zero carriers, return empty\n");
		return time_slots;
	}
	unsigned int slots_per_carrier = floor(this->category->getSlotsNumber() /
	                                       carriers_num);

	nb_packets = this->retransmission_packets.size();
	for(auto &&[qos, fifo]: *(this->dvb_fifos))
	{
		if(fifo->getAccessType() == ReturnAccessType::saloha)
		{
			nb_packets += fifo->getCurrentSize();
		}
	}
	max = std::min(nb_packets, this->nb_max_packets) * this->nb_replicas;

	if(max)
	{
		LOG(this->log_saloha, LEVEL_INFO,
		    "Compute timeslots, %u packets to send\n", max / this->nb_replicas);
	}

	// First step: generate random unique time slots about number of slots for
	//             one carrier (to keep concept of chronology)
	while(tmp.size() < max)
	{
		slot = (rand() / (double)RAND_MAX) * slots_per_carrier;
		tmp.insert(slot);
	}
	// Second step: calculate a random position between carriers, to simulate
	//              frequency changes
	for(id = tmp.begin(); id != tmp.end(); ++id)
	{
		slot = (int)((rand() / (double)RAND_MAX) * this->category->getCarriersNumber()) *
		       slots_per_carrier + (*id);
		time_slots.insert(slot);
		LOG(this->log_saloha, LEVEL_DEBUG,
		    "Add random time slot %u\n", slot);
	}
	// time slots is a ordonned set
	if(!time_slots.empty())
	{
		// [SA-DBG] show the slots picked this tick (collision analysis)
		char buf[192];
		int pos = 0;
		for(auto s : time_slots)
		{
			if(pos >= static_cast<int>(sizeof(buf)) - 8)
				break;
			pos += snprintf(buf + pos, sizeof(buf) - pos, "%u,", s);
		}
		if(pos > 0)
			buf[pos - 1] = '\0';
		fprintf(stderr, "[SA-DBG] ts picks: n=%zu slots=%s\n",
		        time_slots.size(), buf);
	}
	return time_slots;
}

bool SlottedAlohaTal::addPacketInFrames(std::list<Rt::Ptr<DvbFrame>> &complete_dvb_frames,
                                        Rt::Ptr<SlottedAlohaFrame>& frame,
                                        Rt::Ptr<SlottedAlohaPacketData> packet,
                                        saloha_ts_list_t::iterator &slot,
                                        qos_t qos,
                                        bool is_retransmission)
{
	uint16_t nbr_replicas = packet->getNbReplicas();
	uint16_t replicas[nbr_replicas];
	// fix 2026-10-20 对账账本：本包真实空口发射字节（含 saloha 头）。
	// 首副本计入 tx_first/tx_retx，额外副本计入 tx_dup。
	const int tx_len = (int)packet->getTotalLength();
	int tx_extra_dup = 0;
	if(nbr_replicas > 1)
	{
		tx_extra_dup = tx_len * (nbr_replicas - 1);
	}
	int tx_added = 0; // 实际成功入帧的副本字节（含头）
	
	// in this function, the iterator on slots can be increased by nbr_replicas
	// because slots has been computed accordingly
	for(uint16_t cpt = 0; cpt < nbr_replicas; cpt++)
	{
		replicas[cpt] = *slot;
		slot++;
	}
	packet->setReplicas(replicas, nbr_replicas);

	// add each replicas in the frame
	for(uint16_t cpt = 0; cpt < nbr_replicas; cpt++)
	{
		if(frame->getFreeSpace() < packet->getTotalLength())
		{
			complete_dvb_frames.push_back(dvb_frame_downcast(std::move(frame)));
			try
			{
				frame = Rt::make_ptr<SlottedAlohaFrameData>();
			}
			catch (const std::bad_alloc&)
			{
				LOG(this->log_saloha, LEVEL_ERROR,
				    "failed to create a Slotted Aloha data frame");
				return false;
			}
		}
		packet->setTs(replicas[cpt]);
		// This copies packet->data() so we can do with bare pointers for now
		if(!frame->addPacket(*packet))
		{
			LOG(this->log_saloha, LEVEL_ERROR,
			    "Failed to add packet into Slotted Aloha frame\n");
			return false;
		}
		tx_added += tx_len;
	}

	// fix 2026-10-20 对账账本：只在全部副本成功入帧后记账（部分失败时 return false 的字节损失见诊断日志）。
	// replicas=1 时 tx_dup_bytes 恒 0；总发送 = first + retx + dup。
	if(tx_added > 0)
	{
		auto &probe_main = is_retransmission ? this->probe_tx_retx_bytes : this->probe_tx_first_bytes;
		auto it_m = probe_main.find(qos);
		if(it_m != probe_main.end() && it_m->second)
		{
			it_m->second->put(tx_len); // 首副本字节
		}
		const int dup_bytes = (nbr_replicas > 1) ? tx_len * (nbr_replicas - 1) : 0;
		if(dup_bytes > 0)
		{
			auto it_du = this->probe_tx_dup_bytes.find(qos);
			if(it_du != this->probe_tx_dup_bytes.end() && it_du->second)
			{
				it_du->second->put(dup_bytes);
			}
		}
	}

	this->packets_wait_ack[qos].push_back(std::move(packet));

	return true;
}

