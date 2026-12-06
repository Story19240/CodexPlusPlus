# 第四轮上游合并进度

- 起点：`upstream/main` = `57508abc521cdbe0049119ac66aee357610624c0`
- 重放范围：`f14c28d8..ae599a3e`，共 37 个提交
- 分支：`codex/merge-upstream-20261206`
- 启动前现场：工作区干净；`origin/main` 与 `HEAD` 均为 `ae599a3ed394342c28fa597e502dba9a176c23fa`

## 提交进度

| # | 原提交 | 主题 | 结果 |
|---:|---|---|---|
| 1 | b9f7a9da | feat(protocol): execute web search through Exa or Tavily | 已重放：`612e1866`；冲突 `protocol_proxy.rs`，合并 Copilot 与 Web 搜索参数 |
| 2 | c52ef6af | fix(protocol): forward buffered web search streams | 已重放：`96547bb0` |
| 3 | 1b9b6604 | docs: verify web search implementation | 已重放：`322691f4` |
| 4 | d5001c67 | docs: hand off web search cross validation | 已重放：`e34772cf` |
| 5 | 91ef891d | docs: define streamed first-round reasoning preservation | 已重放：`cda4b5ce` |
| 6 | c7bda6d0 | feat(protocol): stream web search orchestration | 已重放：`5cc96a7a`；冲突 `protocol_proxy.rs`，保留 Copilot 参数与 Web 搜索执行参数 |
| 7 | 8919c6dc | fix(web-search): pass client tool calls through | 已重放：`7d96922e` |
| 8 | 10cd1ae9 | fix(protocol): close failed web search tool items | 已重放：`c8f550c4` |
| 9 | 76d106c7 | fix(web-search): harden followup protocol compatibility | 已重放：`31c4ac3f` |
| 10 | 267054c0 | fix(web-search): run parallel searches with partial failure | 已重放：`c19c436e` |
| 11 | 750a3903 | fix(core): harden web search edge cases | 已重放：`697497d8` |
| 12 | cfd533ef | chore: remove dead code | 已重放：`19f01a6c` |
| 13 | 44d5fc5a | fix: harden web search and DMG tests | 已重放：`b712418f` |
| 14 | 600e363c | fix(web-search): support sequential search rounds | 已重放：`7e13bab6` |
| 15 | e11f69c4 | fix(web-search): preserve mixed client tool calls | 已重放：`00c7d532` |
| 16 | 362f9340 | fix(web-search): keep mixed non-stream tool calls | 已重放：`0005b200` |
| 17 | 96f7c94a | fix(web-search): return completed results on followup failure | 已重放：`db45ed42` |
| 18 | 4e84793d | fix(web-search): inject compact results summary into history | 已重放：`4a1af3f5` |
| 19 | e9bf4212 | fix(web-search): make search rounds configurable and degrade gracefully | 已重放：`a9fd9a5b` |
| 20 | c3a4b95b | fix(web-search): show results as reasoning | 已重放：`271e1559` |
| 21 | 8763c2e7 | fix(web-search): report latest round usage and keep turn totals | 已重放：`22bf767a` |
| 22 | 2593dc90 | fix(web-search): tell the model when the search budget is spent | 已重放：`bae09445` |
| 23 | b441b3ac | fix(web-search): summarize degraded searches | 已重放：`aed8be7b` |
| 24 | ef751642 | fix(core): align merged signatures for build | 已重放：`6078fe9b` |
| 25 | 2a538b5f | fix(core): align exec stream completion with upstream | 已重放：`3d5a53b7` |
| 26 | efb059ec | fix(core): remove duplicated web_search_execution_enabled (E0428) | 已重放：`c6bef4c1`；冲突 `protocol_proxy.rs`，保留两个独立测试、唯一函数和主开关 |
| 27 | 4a9f2c9e | fix(core): expose web_search_action_has_target in production (E0425) | 已重放：`ba38cfa9` |
| 28 | 97155900 | fix(core): remove duplicate web_search_context fields (E0062) | 已重放：`157aa396` |
| 29 | bbaca34d | fix(core): import serde_json Value in proxy stream tests (E0433) | 已重放：`a99b8441` |
| 30 | dc0defb0 | fix(core): pass buffered web search bytes without extra reference (E0308) | 已重放：`15424004` |
| 31 | cb71f07f | fix(core): remove remaining duplicate web_search_context fields in protocol_proxy (E0062) | 已重放：`f7b759b5` |
| 32 | 3077260b | fix(core): remove duplicate web_search_context field in gateway server (E0062) | 已重放：`28733131` |
| 33 | 3805be40 | fix(core): restore enhancements master switch in web_search_execution_enabled | 已跳过：pick 为空；`enhancements_enabled` 已在 `c6bef4c1` 的冲突解法中等价恢复 |
| 34 | cd0d02a4 | fix(core): keep native web_search tool in chat projection when executing (round-2 replay inversion) | 已重放：`9159a6f0` |
| 35 | 9d555700 | fix(core): restore followup request boundary and adapt buffered stream test to new contract | 已重放：`741a6e05` |
| 36 | af1c136a | fix(core): register native web_search as builtin proxy when executing | 已重放：`50f630f6` |
| 37 | ae599a3e | fix(core): restore execute_web_search=true in web_search orchestration converter | 已重放：`c352ed74` |

## 重放后补充修复

| 提交 | 主题 | 说明 |
|---|---|---|
| 6806269b | fix(core): remove duplicated web search master switch test | 删除重复测试副本 |
| 0aef6c1f | fix(core): keep web search execution opt-in after replay | 公开转换入口默认不执行搜索，仅代理路径显式开启 |
| 3fbdcf0f | fix(settings): merge and clamp web search max rounds | 增量设置合并 `maxRounds` 并限制到 1..10 |

## 静态检查

- `git diff --check upstream/main..HEAD`：通过。
- 全树冲突标记扫描：零命中。
- 改动范围核对：相对 `upstream/main` 只新增 37 个重放提交、3 个重放后修复提交和本轮进度/报告文档；`origin/main` 未改。
- 改动文件的轻量语法检查：Rust 使用 `rustfmt --edition 2024 --emit stdout`，JavaScript 使用 `node --check`，全部通过。
- 重要语义复核：公开转换入口默认不执行 Web 搜索，执行只在代理路径显式开启；主开关在唯一
  `web_search_execution_enabled` 中生效；`web_search_context` 和转换函数定义均唯一；`maxRounds`
  前后端归一化一致为 1..10。
- 未执行 `cargo build`、`cargo test` 或其他重型构建。

## 待推送

补充文档提交完成后，只推送 `codex/merge-upstream-20261206` 到 `origin`，不动 `origin/main`。
