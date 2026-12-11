/*
 * LoadAwareCarrier 配置链单元测试（T11，隔离，不依赖运行中的实体）
 *
 * 使用与 EntityGw::defineProfileMetaModel 相同的真实注册链
 * （createModels → control_plane 组件 → BlockDvbNcc::generateConfiguration →
 *  SpotDownward::generateConfiguration → profile 模型 network 组件），
 * 验证六个新参数在真实 readProfile 下的可解析性、类型正确性与缺省回退。
 *
 * 用法: conf_loadaware_test <infra.xml> <topo_mc_dyn.xml> <profile_default.xml> \
 *                            <profile_joint.xml> <profile_partial.xml>
 *
 * 链接：树内 libopensand_dvb.a（含本轮新注册代码）+ /usr/local 已装 conf/output 库
 */
#include <cstdio>
#include <string>

#include "OpenSandModelConf.h"
#include "Plugin.h"
#include "BlockDvbNcc.h"
#include "BlockDvb.h"
#include "BlockLanAdaptation.h"
#include "BlockPhysicalLayer.h"
#include <opensand_output/Output.h>

static int g_checks = 0;
static int g_failures = 0;

static void check(bool cond, const char *msg)
{
    std::printf("  [%s] %s\n", cond ? "PASS" : "FAIL", msg);
    g_checks++;
    if(!cond)
    {
        g_failures++;
    }
}

static void section(const char *name) { std::printf("\n--- %s ---\n", name); }

// 与 EntityGw::defineProfileMetaModel 完全一致的真实注册链（含全部 Block 贡献）
static void register_models()
{
    auto Conf = OpenSandModelConf::Get();
    Conf->createModels();
    auto types = Conf->getModelTypesDefinition();
    auto ctrl_plane = Conf->getOrCreateComponent("control_plane", "Control plane",
                                                  "Control plane configuration");
    auto disable_ctrl_plane = ctrl_plane->addParameter("disable_control_plane",
                                                       "Disable control plane",
                                                       types->getType("bool"));
    BlockLanAdaptation::generateConfiguration();
    BlockDvb::generateConfiguration();
    BlockDvbNcc::generateConfiguration(disable_ctrl_plane);
    BlockPhysicalLayer::generateConfiguration();
}

int main(int argc, char **argv)
{
    if(argc < 6)
    {
        std::fprintf(stderr,
                     "usage: %s <infra.xml> <topo_mc_dyn.xml> <profile_default.xml>"
                     " <profile_joint.xml> <profile_partial.xml>\n", argv[0]);
        return 2;
    }
    auto output = Output::Get();
    auto log = output->registerLog(LEVEL_ERROR, "ConfLoadAwareTest");
    (void)log;

    // 与 opensand main 相同顺序：先加载插件（GSE/RLE 等注册自身 profile
    // 配置组件如 <encap>），再构建模型——否则 readProfile 对含 encap 的
    // 生产 profile 硬失败（"Loading root from XML failed"）
    if(!Plugin::loadPlugins(true))
    {
        std::printf("RESULT: FAIL — cannot load plugins\n");
        return 100;
    }

    auto Conf = OpenSandModelConf::Get();

    // ---- V-LA0：多载波拓扑回归（引擎新代码不破坏既有解析） ----
    section("V-LA0 multicarrier topology regression");
    register_models();
    if(!Conf->readInfrastructure(argv[1]) || !Conf->readTopology(argv[2]))
    {
        std::printf("RESULT: FAIL — V-LA0 XML parse error\n");
        return 1;
    }
    check(Conf->getReturnMulticarrierMode(),
          "return_multicarrier_mode = true（多载波沙盒）");
    check(Conf->getDynamicCarrierSelection(),
          "dynamic_carrier_selection = true（联合模式前置开关）");

    // ---- V-LA1：缺省 profile（无新参数）向后兼容 ----
    section("V-LA1 default profile backward compatibility");
    register_models();
    check(Conf->readProfile(argv[3]), "缺省 profile 解析成功（旧配置文件直接可用）");
    {
        auto profile_data = Conf->getProfileData();
        auto network = profile_data ? profile_data->getComponent("network") : nullptr;
        check(network != nullptr, "network 组件存在");
        std::string strategy;
        check(!OpenSandModelConf::extractParameterData(
                  network->getParameter("carrier_selection_strategy"), strategy),
              "carrier_selection_strategy 缺失 → extract false（缺省 Legacy）");
        unsigned int confirm = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("carrier_switch_confirm_sf"), confirm)
              && confirm == 10,
              "既有 v5 参数 carrier_switch_confirm_sf=10 原样可读（回归）");
        unsigned int dwell = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("carrier_switch_min_dwell_sf"), dwell)
              && dwell == 38,
              "既有 v5 参数 carrier_switch_min_dwell_sf=38 原样可读（回归）");
    }

    // ---- V-LA2：joint 全参数 profile ----
    section("V-LA2 joint profile full parameters");
    register_models();
    check(Conf->readProfile(argv[4]), "joint profile 解析成功");
    {
        auto profile_data = Conf->getProfileData();
        auto network = profile_data ? profile_data->getComponent("network") : nullptr;
        std::string strategy;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("carrier_selection_strategy"), strategy)
              && strategy == "joint_link_load",
              "carrier_selection_strategy = joint_link_load（string）");
        double threshold = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("load_balance_threshold"), threshold)
              && threshold > 0.079 && threshold < 0.081,
              "load_balance_threshold = 0.08（double）");
        unsigned int load_confirm = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("load_confirm_sf"), load_confirm)
              && load_confirm == 25, "load_confirm_sf = 25（uint）");
        unsigned int load_dwell = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("load_min_dwell_sf"), load_dwell)
              && load_dwell == 250, "load_min_dwell_sf = 250（uint）");
        unsigned int window = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("load_smoothing_window"), window)
              && window == 20, "load_smoothing_window = 20（uint）");
        double maxproj = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("max_projected_utilization"), maxproj)
              && maxproj > 0.849 && maxproj < 0.851,
              "max_projected_utilization = 0.85（double）");
        unsigned int v5_confirm = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("carrier_switch_confirm_sf"), v5_confirm)
              && v5_confirm == 10,
              "v5 参数与新增参数同块共存互不干扰");
    }

    // ---- V-LA3：部分参数 profile（缺项回退缺省） ----
    section("V-LA3 partial profile (missing params fall back)");
    register_models();
    check(Conf->readProfile(argv[5]), "部分参数 profile 解析成功");
    {
        auto profile_data = Conf->getProfileData();
        auto network = profile_data ? profile_data->getComponent("network") : nullptr;
        std::string strategy;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("carrier_selection_strategy"), strategy)
              && strategy == "joint_link_load",
              "部分参数：策略名仍解析");
        double threshold = 0;
        check(OpenSandModelConf::extractParameterData(
                  network->getParameter("load_balance_threshold"), threshold)
              && threshold > 0.019 && threshold < 0.021,
              "部分参数：load_balance_threshold = 0.02");
        unsigned int load_confirm = 0;
        check(!OpenSandModelConf::extractParameterData(
                  network->getParameter("load_confirm_sf"), load_confirm),
              "部分参数：load_confirm_sf 缺失 → extract false（运行期用缺省 38）");
        double maxproj = 0;
        check(!OpenSandModelConf::extractParameterData(
                  network->getParameter("max_projected_utilization"), maxproj),
              "部分参数：max_projected_utilization 缺失 → extract false（缺省 0.90）");
    }

    std::printf("\n== conf loadaware: %d checks, %d failures ==\n", g_checks, g_failures);
    return g_failures == 0 ? 0 : 1;
}
