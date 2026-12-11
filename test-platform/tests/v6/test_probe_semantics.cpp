// v6 探针语义单元测试（隔离，不依赖运行中的实体）
// 目的：验证 SAMPLE_LAST 语义、空值状态、名称规范化、终端隔离、重复注册保护。
// 编译：g++ -std=c++17 -I/usr/local/include test_probe_semantics.cpp -L/usr/local/lib \
//        -lopensand_output -lpthread -lrt -o test_probe_semantics
#include <cassert>
#include <cstdio>
#include <memory>
#include <string>
#include <opensand_output/Output.h>

static int failures = 0;
#define CHECK(cond, msg) do { if (!(cond)) { std::printf("  [FAIL] %s\n", msg); ++failures; } \
                              else { std::printf("  [PASS] %s\n", msg); } } while (0)

int main()
{
    auto out = Output::Get();

    // 1) 名称规范化：注册名 "TTP slot start" → probe 名 ttp_slot_start
    auto p1 = out->registerProbe<int>("st1_allocation.TTP slot start", "slot index", true, SAMPLE_LAST);
    CHECK(p1 != nullptr, "ST-1 时隙探针注册成功");
    CHECK(p1->getName() == "st1_allocation.ttp_slot_start", "名称规范化（空格→下划线、小写）");

    // 2) SAMPLE_LAST：多次 put 取最后值（每超帧 put，周期末即最后超帧）
    p1->put(100);
    p1->put(250);
    p1->put(7);
    CHECK(p1->get() == 7, "SAMPLE_LAST 取最后一次 put 值");
    CHECK(p1->getData() == "7", "getData 序列化为最后值");
    CHECK(p1->isEmpty(), "getData 读取后复位为空（下一周期未 put 时为空）");
    CHECK(p1->getData() == "", "未 put 周期序列化为空字符串（CSV 空单元格，非 0）");

    // 3) 终端隔离：ST-1/ST-2 同名探针互不影响
    auto p2 = out->registerProbe<int>("st2_allocation.TTP slot start", "slot index", true, SAMPLE_LAST);
    p2->put(42);
    CHECK(p1->isEmpty(), "ST-1 探针不被 ST-2 put 影响");
    CHECK(p2->get() == 42, "ST-2 探针独立记录");
    CHECK(p2->getName() == "st2_allocation.ttp_slot_start", "ST-2 独立列名");

    // 4) 重复注册保护：同名再次注册返回 nullptr（不覆盖）
    auto dup = out->registerProbe<int>("st1_allocation.TTP slot start", "slot index", true, SAMPLE_LAST);
    CHECK(dup == nullptr, "同名重复注册被拒绝（返回 nullptr）");

    // 5) 7 个字段全部可注册且单位一致
    struct { const char *name; const char *unit; } fields[] = {
        {"dt_ttp_superframe", "superframe number"},
        {"dt_ttp_frame_id", "frame id"},
        {"dt_ttp_slot_start", "slot index"},
        {"dt_ttp_slot_count", "slot count"},
        {"dt_ttp_sym_start", "symbol index"},
        {"dt_ttp_sym_count", "symbol count"},
        {"dt_ttp_plan_kbit", "kbit"},
    };
    bool all_ok = true;
    for (auto &f : fields) {
        auto p = out->registerProbe<int>(std::string("st1_allocation.") + f.name, f.unit, true, SAMPLE_LAST);
        if (p == nullptr || p->getUnit() != f.unit) { all_ok = false; }
    }
    CHECK(all_ok, "7 个字段注册成功且单位与规格一致");

    // 6) frame_id=0 合法（0 不是缺失）
    auto pf = out->registerProbe<int>("st1_allocation.dt_ttp_frame_id2", "frame id", true, SAMPLE_LAST);
    pf->put(0);
    CHECK(pf->getData() == "0", "frame_id=0 序列化为 \"0\"（0 合法，不当作缺失）");

    std::printf(failures == 0 ? "== probe semantics: ALL PASS ==\n" : "== probe semantics: %d FAIL ==\n", failures);
    return failures == 0 ? 0 : 1;
}