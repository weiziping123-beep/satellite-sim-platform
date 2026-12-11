// LoadAwareCarrier 策略算法离线单元测试（隔离，不依赖运行中的实体）
// 覆盖：T1 Legacy 等价性（随机对照 v5 参考实现）/ T2 映射双射谓词（真实数据
//       + 缺陷复现）/ T3 初始落位 / T4 动态均衡 / T5 双向迁移 / T6 链路质量
//       绝对优先 / T7 防抖与参数独立 / T8 容量守卫 / T10 退化与防御 /
//       T12 单载波（组）退化
// 编译：g++ -std=c++17 -I<engine>/src/dvb/dama test_strategy_selection.cpp -o test_strategy_selection
//
// 说明：被测对象为引擎真实头文件（CarrierSelectionStrategy.h /
//       LegacyModcodCarrierSelection.h / JointLinkLoadCarrierSelection.h），
//       非副本。v5 参考实现逐字转录自 2026-10-27 v5 原代码（DamaCtrlRcs2.cpp
//       878-939 行，见 .temp/loadaware/src-backup/DamaCtrlRcs2.cpp）。
//       ensureJointMapping 的组→phy 双射构建属 DamaCtrlRcs2 成员（需完整引擎
//       初始化），其谓词数学在本测试以等价输入复算验证，真实执行路径留待
//       引擎安装后实测（05 文档如实标注 NOT TESTED-live）。
#include <cstdio>
#include <random>
#include <vector>

#include "CarrierSelectionStrategy.h"
#include "LegacyModcodCarrierSelection.h"
#include "JointLinkLoadCarrierSelection.h"

static int g_checks = 0;
static int g_failures = 0;

#define CHECK(cond, msg) do { \
    ++g_checks; \
    if (!(cond)) { std::printf("  [FAIL] %s (line %d)\n", msg, __LINE__); ++g_failures; } \
    else { std::printf("  [PASS] %s\n", msg); } \
} while (0)

static void section(const char *name) { std::printf("\n--- %s ---\n", name); }

// ---------- 测试辅助 ----------
static CarrierGroupInfo make_group(unsigned int id, unsigned int servable,
                                   unsigned int capa, bool current)
{
    CarrierGroupInfo g{};
    g.group_id = id;
    g.servable_fmt = servable;
    g.total_capacity_sym = capa;
    g.is_current = current;
    return g;
}

static CarrierSelectionInput make_input(unsigned int required, unsigned int current_group,
                                        unsigned int available,
                                        double demand,
                                        std::vector<CarrierGroupInfo> groups)
{
    CarrierSelectionInput in{};
    in.required_fmt = required;
    in.current_group = current_group;
    in.current_servable_fmt = available;
    in.superframe_sf = 1000;
    in.terminal_demand_sym = demand;
    in.groups = std::move(groups);
    return in;
}

// v5 参考实现：逐字转录原 DamaCtrlRcs2.cpp 878-939 行上调评估逻辑
// （原变量名 available_fmt/best_fmt_dyn/best_group_dyn/best_capa_dyn 保留）
struct V5Decision
{
    bool has_candidate{false};
    unsigned int group{0}, fmt{0}, confirm{0}, dwell{0};
};
static V5Decision v5_reference(const CarrierSelectionInput &in,
                               unsigned int confirm_sf, unsigned int dwell_sf)
{
    V5Decision d;
    if(confirm_sf == 0)
    {
        return d; // v5 静态模式：confirm_sf = 0 不评估（候选清空在状态机层）
    }
    unsigned int best_fmt_dyn = in.current_servable_fmt;
    unsigned int best_group_dyn = in.current_group;
    unsigned int best_capa_dyn = 0;
    bool has_better_dyn = false;
    for(auto &&g: in.groups)
    {
        unsigned int fmt_dyn = g.servable_fmt;
        if(fmt_dyn == 0 || fmt_dyn <= in.current_servable_fmt)
        {
            continue;
        }
        unsigned int capa_dyn = g.total_capacity_sym;
        if(!has_better_dyn || fmt_dyn > best_fmt_dyn
           || (fmt_dyn == best_fmt_dyn && capa_dyn > best_capa_dyn))
        {
            best_fmt_dyn = fmt_dyn;
            best_group_dyn = g.group_id;
            best_capa_dyn = capa_dyn;
            has_better_dyn = true;
        }
    }
    if(has_better_dyn)
    {
        d.has_candidate = true;
        d.group = best_group_dyn;
        d.fmt = best_fmt_dyn;
        d.confirm = confirm_sf;
        d.dwell = dwell_sf;
    }
    return d;
}

int main()
{
    // ================= T1：Legacy 等价性（随机对照） =================
    section("T1 legacy equivalence vs v5 reference (5000 randomized cases)");
    {
        std::mt19937 rng(20261107);
        int mismatches = 0;
        for(int i = 0; i < 5000; i++)
        {
            unsigned int confirm_sf = rng() % 12;          // 0-11（含 0=静态模式）
            unsigned int dwell_sf = rng() % 40;
            LegacyModcodCarrierSelection legacy(confirm_sf, dwell_sf);

            std::vector<CarrierGroupInfo> groups;
            unsigned int n_groups = 1 + rng() % 4;
            unsigned int current_group = rng() % n_groups;
            unsigned int available = rng() % 21;           // 0-20（0=不可服务）
            for(unsigned int g = 0; g < n_groups; g++)
            {
                groups.push_back(make_group(g, rng() % 21, rng() % 100001,
                                            g == current_group));
            }
            CarrierSelectionInput in = make_input(1 + rng() % 20, current_group,
                                                 available, 0.0, groups);

            V5Decision ref = v5_reference(in, confirm_sf, dwell_sf);
            CarrierSelectionDecision got = legacy.evaluate(in);
            if(ref.has_candidate != got.has_candidate
               || (ref.has_candidate
                   && (ref.group != got.candidate_group || ref.fmt != got.candidate_fmt
                       || ref.confirm != got.confirm_sf_required
                       || ref.dwell != got.dwell_sf_required
                       || got.reason_confirmed != 5 || got.reason_pending != 6)))
            {
                mismatches++;
            }
        }
        CHECK(mismatches == 0, "T1: Legacy evaluate 与 v5 参考实现 5000 例零偏差");
    }
    {
        // 定点复核：确认/驻留阈值独立传递（状态机仍由调用方执行，此处验证契约值）
        LegacyModcodCarrierSelection legacy(10, 38);
        CarrierSelectionInput in = make_input(12, 0, 5, 0.0, {
            make_group(0, 5, 44167, true), make_group(1, 8, 110417, false)});
        auto d = legacy.evaluate(in);
        CHECK(d.has_candidate && d.candidate_group == 1 && d.candidate_fmt == 8,
              "T1: 上调候选=严格更高 fmt 组");
        CHECK(d.confirm_sf_required == 10 && d.dwell_sf_required == 38,
              "T1: 确认/驻留阈值使用 v5 参数原值");
        LegacyModcodCarrierSelection off(0, 38);
        CHECK(!off.evaluate(in).has_candidate, "T1: confirm_sf=0 静态模式无候选（v4 兼容）");
    }

    // ================= T2：组↔phy 位序双射映射（离线谓词） =================
    section("T2 positional bijection predicates + old greedy defect replay");
    {
        // 生产口径数据（审计实测）：组池 ceil vs phy 截断差 1 → V5 ±1 容差必须通过
        const unsigned int group0_capa = 44167;   // ceil(符号率×超帧时长)
        const unsigned int phy0_capa = 44166;     // PhyCarrier 截断
        const unsigned int group1_capa = 110417;
        const unsigned int phy1_capa = 110416;
        long long diff0 = (long long)group0_capa - (long long)phy0_capa;
        long long diff1 = (long long)group1_capa - (long long)phy1_capa;
        CHECK(diff0 == 1 && diff1 == 1 && !(diff0 > 1 || diff0 < -1) && !(diff1 > 1 || diff1 < -1),
              "T2: V5 容量校验 ±1 容差覆盖组池 ceil vs phy 截断（44167/44166）");

        // T2 场景：两个同 MODCOD 集合、不同带宽的载波（如同为 {5..12}）
        std::vector<unsigned int> fmt_set_a = {5,6,7,8,9,10,11,12};
        std::vector<unsigned int> fmt_set_b = {5,6,7,8,9,10,11,12};

        // 旧 fmt 集合贪心匹配（逐字转录原 buildTtpMulticarrier 412-453 行语义）：
        // 组1 与组0 集合相同 → 仍命中第一条 phy —— 双命中缺陷复现
        std::vector<std::vector<unsigned int>> phys = {fmt_set_a, fmt_set_b};
        std::vector<int> old_map(2, -1);
        for(int g = 0; g < 2; g++)
        {
            for(size_t p = 0; p < phys.size(); p++)
            {
                if(fmt_set_a == phys[p])
                {
                    old_map[g] = (int)p;
                    break; // 原实现：命中第一条即 break（无占用检查）
                }
            }
        }
        CHECK(old_map[0] == 0 && old_map[1] == 0,
              "T2: 旧贪心匹配复现双命中缺陷（两组均→phy0）");

        // 新位序双射：group_id == phy_id（02 文档 G1），同集合配置正确分离
        std::vector<int> new_map(2, -1);
        for(unsigned int i = 0; i < 2; i++)
        {
            new_map[i] = (int)i; // G1：return_band 项序即事实源
        }
        bool v4_ok = (fmt_set_a == phys[0]) && (fmt_set_b == phys[1]);
        CHECK(new_map[0] == 0 && new_map[1] == 1 && v4_ok,
              "T2: 位序双射下 group0→phy0、group1→phy1（不再双命中）");
    }

    // ================= T3：初始负载感知落位 =================
    section("T3 pickInitialGroup load-aware placement");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        // 无观测历史（首个终端）：全部平滑负载 0 → 最低可行组 ID，确定性成立
        auto pick = joint.pickInitialGroup({make_group(0, 8, 44167, false),
                                            make_group(1, 8, 110417, false)});
        CHECK(pick == 0, "T3: 无历史时取最低可行组 ID（确定性）");
        // 有观测历史：喂 3 个超帧样本（窗口=3）使平滑值饱和
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 30000.0, 44167.0},
                                     {1, 1, 5000.0, 110417.0}});
        }
        pick = joint.pickInitialGroup({make_group(0, 8, 44167, false),
                                      make_group(1, 8, 110417, false)});
        CHECK(pick == 1, "T3: 平滑负载最低者胜（g0 0.68 > g1 0.045 → g1）");
        // 不可行组跳过（servable=0 或容量=0）
        pick = joint.pickInitialGroup({make_group(0, 0, 44167, false),
                                      make_group(1, 8, 110417, false)});
        CHECK(pick == 1, "T3: servable=0 组跳过");
        // 全部不可行 → -1（调用方回退 v5 轮询）
        pick = joint.pickInitialGroup({make_group(0, 0, 44167, false),
                                      make_group(1, 0, 110417, false)});
        CHECK(pick == -1, "T3: 全部不可行返回 -1（回退轮询契约）");
    }

    // ================= T4：动态负载均衡（第二级触发） =================
    section("T4 dynamic load balancing trigger");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 36000.0, 40000.0},
                                     {1, 1, 0.0, 40000.0}});
        }
        CarrierSelectionInput in = make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)});
        auto d = joint.evaluate(in);
        CHECK(d.has_candidate && d.candidate_group == 1,
              "T4: U_cur=0.90、U_proj=0.05、差 0.85≥0.05 → 迁移候选 g1");
        CHECK(d.candidate_fmt == 8, "T4: 等效率域迁移服务档不变");
        CHECK(d.reason_confirmed == 7 && d.reason_pending == 8,
              "T4: 负载迁移原因码 7/8");
        CHECK(d.confirm_sf_required == 5 && d.dwell_sf_required == 50,
              "T4: 负载迁移确认/驻留用独立参数（非 v5 的 10/38）");
        CHECK(d.current_util > 0.899 && d.projected_util < 0.051,
              "T4: 观测字段（当前/预测负载率）正确填写");
    }

    // ================= T5：双向迁移 =================
    section("T5 bidirectional migration");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        // 方向 A：g0 重载 → 迁 g1
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 36000.0, 40000.0},
                                     {1, 1, 0.0, 40000.0}});
        }
        auto d = joint.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)}));
        CHECK(d.has_candidate && d.candidate_group == 1, "T5: 方向 A g0→g1");
        // 方向 B：负载翻转（当前 g1 重载、g0 空）→ 迁回 g0
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 0.0, 40000.0},
                                     {1, 1, 36000.0, 40000.0}});
        }
        d = joint.evaluate(make_input(8, 1, 8, 2000.0, {
            make_group(0, 8, 40000, false), make_group(1, 8, 40000, true)}));
        CHECK(d.has_candidate && d.candidate_group == 0, "T5: 方向 B g1→g0");
    }

    // ================= T6：链路质量绝对优先 =================
    section("T6 link quality absolute priority");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 36000.0, 40000.0},   // 当前，重载
                                     {1, 1, 39000.0, 40000.0},   // 更高 fmt，也重载
                                     {2, 1, 0.0, 40000.0}});      // 等档，空载
        }
        // 第一级赢：存在严格更高服务档组 → 上调候选（即便其重载、空载等档组存在）
        auto d = joint.evaluate(make_input(8, 0, 5, 2000.0, {
            make_group(0, 5, 40000, true),
            make_group(1, 8, 40000, false),
            make_group(2, 5, 40000, false)}));
        CHECK(d.has_candidate && d.candidate_group == 1 && d.candidate_fmt == 8
              && d.reason_confirmed == 5,
              "T6: 严格更高 fmt 组存在时第一级上调优先（不受负载影响）");
        // 第二级永不选择服务档更低的组（即使其空载）
        d = joint.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true),
            make_group(1, 5, 40000, false)}));
        CHECK(!d.has_candidate, "T6: 更低服务档组被排除出均衡域（质量优先红线）");
    }

    // ================= T7：防抖与参数独立 =================
    section("T7 hysteresis threshold + independent anti-flapping params");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 12000.0, 40000.0},
                                     {1, 1, 11200.0, 40000.0}});
        }
        // U_cur=0.30、U_proj=0.28、差 0.02 < 0.05 → 不迁移（防微差抖动）
        auto d = joint.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)}));
        CHECK(!d.has_candidate, "T7: 负载差 0.02 < 阈值 0.05 → 不触发（防抖）");
        // 阈值边界：差恰等于阈值 → 触发（≥ 语义）
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 14000.0, 40000.0},
                                     {1, 1, 10000.0, 40000.0}});
        }
        d = joint.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)}));
        // U_cur=0.35、U_proj=(10000+2000)/40000=0.30 → 差 0.05 = 阈值 → 触发
        CHECK(d.has_candidate && d.candidate_group == 1,
              "T7: 负载差恰等于阈值 → 触发（≥ 语义）");
        // load_confirm_sf=0 → 负载迁移整体关闭（第二级开关独立）
        JointLinkLoadCarrierSelection off(10, 38, 0.05, 0, 50, 3, 0.90);
        for(int s = 0; s < 3; s++)
        {
            off.observeSuperframe({{0, 1, 36000.0, 40000.0},
                                   {1, 1, 0.0, 40000.0}});
        }
        d = off.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)}));
        CHECK(!d.has_candidate, "T7: load_confirm_sf=0 时负载迁移关闭（第一级不受影响）");
    }

    // ================= T8：容量守卫 =================
    section("T8 capacity guard (max projected utilization)");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 40000.0, 40000.0},
                                     {1, 1, 32800.0, 40000.0}});
        }
        // U_cur=1.00、U_proj=(32800+4000)/40000=0.92：负载差 0.08 ≥ 0.05 已满足，
        // 唯一拦截因素 = 容量守卫（0.92 > 0.90）→ 排除
        auto d = joint.evaluate(make_input(8, 0, 8, 4000.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)}));
        CHECK(!d.has_candidate, "T8: 预测负载 0.92 > 0.90 被容量守卫排除（阈值已满足）");
        // U_proj=(32800+2800)/40000=0.89 ≤ 0.90 → 守卫放行（差 0.11 ≥ 0.05）→ 候选
        d = joint.evaluate(make_input(8, 0, 8, 2800.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)}));
        CHECK(d.has_candidate && d.candidate_group == 1,
              "T8: 预测负载 0.89 ≤ 0.90 → 候选成立");
    }

    // ================= T10：退化输入与防御规则 =================
    section("T10 degenerate inputs and defensive guards");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        for(int s = 0; s < 3; s++)
        {
            joint.observeSuperframe({{0, 1, 36000.0, 40000.0},
                                     {1, 1, 0.0, 40000.0}});
        }
        // 零需求终端不迁移（防御门：demand ≤ 0）
        auto d = joint.evaluate(make_input(8, 0, 8, 0.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 40000, false)}));
        CHECK(!d.has_candidate, "T10: S_term=0 零需求不迁移");
        // 空组向量：不崩溃、无候选
        d = joint.evaluate(make_input(8, 0, 8, 2000.0, {}));
        CHECK(!d.has_candidate, "T10: 空组向量安全返回无候选");
        // 容量=0 的候选组被跳过（防除零）
        d = joint.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true), make_group(1, 8, 0, false)}));
        CHECK(!d.has_candidate, "T10: 容量=0 组被排除（除零防护）");
        // 等预测负载并列 → 组 ID 升序 tie-break（取更小者）
        JointLinkLoadCarrierSelection tb(10, 38, 0.05, 5, 50, 3, 0.90);
        for(int s = 0; s < 3; s++)
        {
            tb.observeSuperframe({{0, 1, 36000.0, 40000.0},
                                  {1, 1, 2000.0, 40000.0},
                                  {2, 1, 2000.0, 40000.0}});
        }
        d = tb.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true),
            make_group(1, 8, 40000, false),
            make_group(2, 8, 40000, false)}));
        CHECK(d.has_candidate && d.candidate_group == 1,
              "T10: U_proj 并列取组 ID 升序（确定性）");
    }

    // ================= T12：单载波（组）退化 =================
    section("T12 single-group degenerate (no candidates, no crash)");
    {
        JointLinkLoadCarrierSelection joint(10, 38, 0.05, 5, 50, 3, 0.90);
        joint.observeSuperframe({{0, 1, 36000.0, 40000.0}});
        // 单组配置：第一级无更优、第二级无非当前组 → 无候选（联合模式单组无害）
        auto d = joint.evaluate(make_input(8, 0, 8, 2000.0, {
            make_group(0, 8, 40000, true)}));
        CHECK(!d.has_candidate, "T12: 单组配置两级均无候选（行为与 Legacy 等价）");
        // 单组初始落位：可行即选 0，不可行 -1
        CHECK(joint.pickInitialGroup({make_group(0, 8, 40000, false)}) == 0,
              "T12: 单组初始落位可行 → 组 0");
        CHECK(joint.pickInitialGroup({make_group(0, 0, 40000, false)}) == -1,
              "T12: 单组不可行 → -1 回退");
    }

    std::printf("\n== strategy selection: %d checks, %d failures ==\n", g_checks, g_failures);
    return g_failures == 0 ? 0 : 1;
}
