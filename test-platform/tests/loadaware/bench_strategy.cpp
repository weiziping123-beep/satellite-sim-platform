// LoadAwareCarrier 策略性能微基准（06 文档实测数据来源；隔离，不运行实体）
// 对比：v5 参考内联评估 / Legacy 策略 evaluate / Joint 策略 evaluate（两级）+
//       observeSuperframe 滑动窗口维护——即生产每超帧每终端的真实决策路径开销。
// 编译：g++ -std=c++17 -O2 -I<engine>/src/dvb/dama bench_strategy.cpp -o bench_strategy
#include <chrono>
#include <cstdio>
#include <random>
#include <vector>

#include "LegacyModcodCarrierSelection.h"
#include "JointLinkLoadCarrierSelection.h"

int main()
{
    std::mt19937 rng(7);
    const unsigned int N_GROUPS = 2;        // 生产拓扑：2 个波形组
    const unsigned int N_TERMS = 2;         // ST-1/ST-2
    const int SF_PER_SEC = 38;              // 26.5ms 超帧 ≈ 37.7 SF/s
    const int ITER = 1000000;

    // 预生成随机输入（生产量级：2 组、fmt 3-12、容量 44167/110417）
    std::vector<CarrierSelectionInput> inputs;
    for(int i = 0; i < 1024; i++)
    {
        CarrierSelectionInput in{};
        in.required_fmt = 3 + rng() % 10;
        in.current_group = rng() % N_GROUPS;
        in.current_servable_fmt = 3 + rng() % 10;
        in.superframe_sf = 1000;
        in.terminal_demand_sym = rng() % 40000;
        for(unsigned int g = 0; g < N_GROUPS; g++)
        {
            CarrierGroupInfo gi{};
            gi.group_id = g;
            gi.servable_fmt = (rng() % 7 == 0) ? 0 : (3 + rng() % 10);
            gi.total_capacity_sym = g == 0 ? 44167 : 110417;
            gi.is_current = (g == in.current_group);
            in.groups.push_back(gi);
        }
        inputs.push_back(in);
    }
    std::vector<CarrierLoadSample> samples;
    for(unsigned int g = 0; g < N_GROUPS; g++)
    {
        samples.push_back(CarrierLoadSample{g, 1, double(rng() % 40000),
                                            double(g == 0 ? 44167 : 110417)});
    }

    LegacyModcodCarrierSelection legacy(10, 38);
    JointLinkLoadCarrierSelection joint(10, 38, 0.05, 38, 380, 38, 0.90);

    volatile unsigned long sink = 0;

    // 1) v5 参考内联（逐字转录原 878-939 行逻辑，基准对照组）
    auto t0 = std::chrono::steady_clock::now();
    for(int i = 0; i < ITER; i++)
    {
        const auto &in = inputs[i & 1023];
        unsigned int best_fmt = in.current_servable_fmt, best_grp = in.current_group,
                      best_capa = 0;
        bool has = false;
        if(10 > 0)
        {
            for(auto &&g : in.groups)
            {
                if(g.servable_fmt == 0 || g.servable_fmt <= in.current_servable_fmt) continue;
                if(!has || g.servable_fmt > best_fmt
                   || (g.servable_fmt == best_fmt && g.total_capacity_sym > best_capa))
                { best_fmt = g.servable_fmt; best_grp = g.group_id;
                  best_capa = g.total_capacity_sym; has = true; }
            }
        }
        sink += has ? best_grp : 1;
    }
    auto t1 = std::chrono::steady_clock::now();

    // 2) Legacy 策略 evaluate
    for(int i = 0; i < ITER; i++)
    {
        auto d = legacy.evaluate(inputs[i & 1023]);
        sink += d.has_candidate ? d.candidate_group : 1;
    }
    auto t2 = std::chrono::steady_clock::now();

    // 3) Joint 策略 evaluate（两级全路径）
    for(int i = 0; i < ITER; i++)
    {
        auto d = joint.evaluate(inputs[i & 1023]);
        sink += d.has_candidate ? d.candidate_group : 1;
    }
    auto t3 = std::chrono::steady_clock::now();

    // 4) observeSuperframe（每超帧一次，2 组样本 → 滑动窗口）
    for(int i = 0; i < ITER; i++)
    {
        joint.observeSuperframe(samples);
    }
    auto t4 = std::chrono::steady_clock::now();

    auto us = [](auto a, auto b, int iters) {
        return std::chrono::duration_cast<std::chrono::nanoseconds>(b - a).count()
               / 1000.0 / iters;
    };
    std::printf("per-evaluate/per-observe cost (us, avg over %d iters):\n", ITER);
    std::printf("  v5 inline reference      : %.4f us\n", us(t0, t1, ITER));
    std::printf("  Legacy strategy evaluate : %.4f us\n", us(t1, t2, ITER));
    std::printf("  Joint  strategy evaluate : %.4f us\n", us(t2, t3, ITER));
    std::printf("  observeSuperframe (2 grp): %.4f us\n", us(t3, t4, ITER));
    double joint_total = us(t2, t3, ITER) + us(t3, t4, ITER) / N_TERMS;
    std::printf("\nproduction per-superframe total (GW, %u terminals, %u groups):\n",
                N_TERMS, N_GROUPS);
    std::printf("  joint path ≈ %.2f us/SF  (SF budget = %.0f us at %d SF/s)\n",
                joint_total * N_TERMS, 1e6 / SF_PER_SEC, SF_PER_SEC);
    std::printf("  budget share ≈ %.5f%%\n",
                100.0 * joint_total * N_TERMS / (1e6 / SF_PER_SEC));
    std::printf("sink=%lu\n", sink);
    return 0;
}
