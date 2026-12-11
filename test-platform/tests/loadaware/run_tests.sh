#!/bin/bash
# LoadAwareCarrier 离线测试统一入口（隔离，不运行实体，不触碰生产配置）
# 产出：results/ 下三份结果文件 + 汇总
# 用法：bash tests/loadaware/run_tests.sh
set -u
CORE=/home/zpwei/opensand/opensand-core
HERE="$(cd "$(dirname "$0")" && pwd)"
GW=${GW:-/home/zpwei/opensand/.temp/loadaware/tests/gw}
RESULTS="$HERE/results"
mkdir -p "$RESULTS"
PASS=0; FAIL=0

build_strategy() {
  g++ -std=c++17 -Wall -I"$CORE/src/dvb/dama" \
      "$HERE/test_strategy_selection.cpp" -o "$HERE/test_strategy_selection"
}

build_conf() {
  g++ -std=c++17 -g -O0 -o "$HERE/conf_loadaware_test" "$HERE/conf_loadaware_test.cpp" \
    -I"$CORE/src/conf" -I"$CORE/src/common" -I"$CORE/src/dvb/core" -I"$CORE/src/dvb/utils" \
    -I"$CORE/src/dvb/dama" -I"$CORE/src/dvb/ncc_interface" -I"$CORE/src/dvb/fmt" \
    -I"$CORE/src/dvb/saloha" -I"$CORE/src/lan_adaptation" -I"$CORE/src/interconnect" \
    -I"$CORE/src/physical_layer" -I"$CORE/src/sat_carrier" -I/usr/local/include \
    "$CORE/src/dvb/.libs/libopensand_dvb.a" \
    "$CORE/src/dvb/dama/.libs/libopensand_dama.so" \
    "$CORE/src/dvb/ncc_interface/.libs/libopensand_dvb_ncc_interface.a" \
    "$CORE/src/dvb/saloha/.libs/libopensand_dvb_saloha.a" \
    "$CORE/src/dvb/utils/.libs/libopensand_dvb_utils.a" \
    "$CORE/src/physical_layer/.libs/libopensand_physical_layer.a" \
    "$CORE/src/sat_carrier/.libs/libopensand_satcarrier.a" \
    "$CORE/src/interconnect/.libs/libopensand_interconnect.a" \
    "$CORE/src/conf/.libs/libopensand_conf_core.a" \
    "$CORE/src/lan_adaptation/.libs/libopensand_lan_adaptation.a" \
    "$CORE/src/sat/.libs/libopensand_sat.a" \
    "$CORE/src/common/.libs/libopensand_plugin.so" \
    "$CORE/src/common/.libs/libopensand_plugin_utils.a" \
    "$CORE/src/common/.libs/libopensand_utils.a" \
    -L/usr/local/lib -lopensand_rt -lopensand_output -lopensand_conf \
    -lxml++-2.6 -lxml2 -lglibmm-2.4 -lgobject-2.0 -lglib-2.0 -lsigc-2.0 \
    -lpthread -lrt -ldl -lstdc++fs
}

report() { # name status detail
  if [ "${2:-}" = "PASS" ]; then PASS=$((PASS+1)); else FAIL=$((FAIL+1)); fi
  printf "%-28s %s %s\n" "$1" "${2:-FAIL}" "${3:-}"
}

echo "== LoadAwareCarrier offline test suite =="
echo "date: $(date '+%F %T')"

echo "--- build ---"
if build_strategy 2>"$RESULTS/build_strategy.log"; then report "build strategy" PASS; else report "build strategy" FAIL "(see build_strategy.log)"; fi
if build_conf 2>"$RESULTS/build_conf.log"; then report "build conf" PASS; else report "build conf" FAIL "(see build_conf.log)"; fi

echo "--- run: strategy algorithm (T1/T2/T3-T8/T10/T12) ---"
if "$HERE/test_strategy_selection" >"$RESULTS/strategy_selection_result.txt" 2>&1; then
  report "strategy selection" PASS "$(grep -o '[0-9]* checks, [0-9]* failures' "$RESULTS/strategy_selection_result.txt" | tail -1)"
else
  report "strategy selection" FAIL "$(tail -2 "$RESULTS/strategy_selection_result.txt" | head -1)"
fi

echo "--- run: config chain (T11) ---"
if LD_LIBRARY_PATH="$CORE/src/dvb/dama/.libs:$CORE/src/common/.libs" \
   "$HERE/conf_loadaware_test" "$GW/infrastructure.xml" "$GW/topology_mc_dyn.xml" \
   "$GW/profile_default.xml" "$GW/profile_joint.xml" "$GW/profile_partial.xml" \
   >"$RESULTS/conf_loadaware_result.txt" 2>"$RESULTS/conf_loadaware_stderr.txt"; then
  report "conf loadaware" PASS "$(grep -o '[0-9]* checks, [0-9]* failures' "$RESULTS/conf_loadaware_result.txt" | tail -1)"
else
  report "conf loadaware" FAIL "$(tail -2 "$RESULTS/conf_loadaware_result.txt" | head -1)"
fi

echo "--- run: static assertions (red lines) ---"
if (cd /home/zpwei/opensand/test-platform && python3 tests/loadaware/test_loadaware_static.py) \
   >"$RESULTS/static_result.txt" 2>&1; then
  report "static assertions" PASS "15 tests OK"
else
  report "static assertions" FAIL "(see static_result.txt)"
fi

echo "--- run: params write chain sandbox (T11 platform) ---"
if (cd /home/zpwei/opensand/test-platform && python3 tests/loadaware/test_params_write.py) \
   >"$RESULTS/params_write_result.txt" 2>&1; then
  report "params write chain" PASS "6 tests OK"
else
  report "params write chain" FAIL "(see params_write_result.txt)"
fi

echo ""
echo "== summary: $PASS pass / $FAIL fail =="
exit $FAIL
