# 第四轮上游合并报告

日期：2026-12-06

## 结论

已把 fork 在 `f14c28d8..ae599a3e` 范围内的 37 个提交按原顺序重放到
`upstream/main`（`57508abc521cdbe0049119ac66aee357610624c0`）之上，并完成静态检查。
本轮没有修改或推送 `origin/main`。

最终报告对应的产物分支为 `codex/merge-upstream-20261206`；线性历史中最后一个重放后修复提交是
`3fbdcf0f98f05b6a3f268f4ff8d168b9cbd79674`。本报告与进度表作为紧随其后的文档提交归档，
推送后的分支尖端哈希以 `git rev-parse origin/codex/merge-upstream-20261206` 为准。

## 提交落位

| # | 原提交 | 主题 | 新提交 | 结果 |
|---:|---|---|---|---|
| 1 | b9f7a9da | feat(protocol): execute web search through Exa or Tavily | 612e1866 | 解冲突 |
| 2 | c52ef6af | fix(protocol): forward buffered web search streams | 96547bb0 | 直接重放 |
| 3 | 1b9b6604 | docs: verify web search implementation | 322691f4 | 直接重放 |
| 4 | d5001c67 | docs: hand off web search cross validation | e34772cf | 直接重放 |
| 5 | 91ef891d | docs: define streamed first-round reasoning preservation | cda4b5ce | 直接重放 |
| 6 | c7bda6d0 | feat(protocol): stream web search orchestration | 5cc96a7a | 解冲突 |
| 7 | 8919c6dc | fix(web-search): pass client tool calls through | 7d96922e | 直接重放 |
| 8 | 10cd1ae9 | fix(protocol): close failed web search tool items | c8f550c4 | 直接重放 |
| 9 | 76d106c7 | fix(web-search): harden followup protocol compatibility | 31c4ac3f | 直接重放 |
| 10 | 267054c0 | fix(web-search): run parallel searches with partial failure | c19c436e | 直接重放 |
| 11 | 750a3903 | fix(core): harden web search edge cases | 697497d8 | 直接重放 |
| 12 | cfd533ef | chore: remove dead code | 19f01a6c | 直接重放 |
| 13 | 44d5fc5a | fix: harden web search and DMG tests | b712418f | 直接重放 |
| 14 | 600e363c | fix(web-search): support sequential search rounds | 7e13bab6 | 直接重放 |
| 15 | e11f69c4 | fix(web-search): preserve mixed client tool calls | 00c7d532 | 直接重放 |
| 16 | 362f9340 | fix(web-search): keep mixed non-stream tool calls | 0005b200 | 直接重放 |
| 17 | 96f7c94a | fix(web-search): return completed results on followup failure | db45ed42 | 直接重放 |
| 18 | 4e84793d | fix(web-search): inject compact results summary into history | 4a1af3f5 | 直接重放 |
| 19 | e9bf4212 | fix(web-search): make search rounds configurable and degrade gracefully | a9fd9a5b | 直接重放 |
| 20 | c3a4b95b | fix(web-search): show results as reasoning | 271e1559 | 直接重放 |
| 21 | 8763c2e7 | fix(web-search): report latest round usage and keep turn totals | 22bf767a | 直接重放 |
| 22 | 2593dc90 | fix(web-search): tell the model when the search budget is spent | bae09445 | 直接重放 |
| 23 | b441b3ac | fix(web-search): summarize degraded searches | aed8be7b | 直接重放 |
| 24 | ef751642 | fix(core): align merged signatures for build | 6078fe9b | 直接重放 |
| 25 | 2a538b5f | fix(core): align exec stream completion with upstream | 3d5a53b7 | 直接重放 |
| 26 | efb059ec | fix(core): remove duplicated web_search_execution_enabled (E0428) | c6bef4c1 | 解冲突 |
| 27 | 4a9f2c9e | fix(core): expose web_search_action_has_target in production (E0425) | ba38cfa9 | 直接重放 |
| 28 | 97155900 | fix(core): remove duplicate web_search_context fields (E0062) | 157aa396 | 直接重放 |
| 29 | bbaca34d | fix(core): import serde_json Value in proxy stream tests (E0433) | a99b8441 | 直接重放 |
| 30 | dc0defb0 | fix(core): pass buffered web search bytes without extra reference (E0308) | 15424004 | 直接重放 |
| 31 | cb71f07f | fix(core): remove remaining duplicate web_search_context fields in protocol_proxy (E0062) | f7b759b5 | 直接重放 |
| 32 | 3077260b | fix(core): remove duplicate web_search_context field in gateway server (E0062) | 28733131 | 直接重放 |
| 33 | 3805be40 | fix(core): restore enhancements master switch in web_search_execution_enabled | - | 空 pick，跳过 |
| 34 | cd0d02a4 | fix(core): keep native web_search tool in chat projection when executing (round-2 replay inversion) | 9159a6f0 | 直接重放 |
| 35 | 9d555700 | fix(core): restore followup request boundary and adapt buffered stream test to new contract | 741a6e05 | 直接重放 |
| 36 | af1c136a | fix(core): register native web_search as builtin proxy when executing | 50f630f6 | 直接重放 |
| 37 | ae599a3e | fix(core): restore execute_web_search=true in web_search orchestration converter | c352ed74 | 直接重放 |

## 冲突与修复

### `b9f7a9da` / `612e1866`

冲突文件：`crates/codex-plus-core/src/protocol_proxy.rs`。

上游新增了 Copilot Chat 的协议参数与转换检查，fork 新增了 Web 搜索执行参数。解决时同时保留
`copilot_chat` 和 `execute_web_search`，并把 Copilot 判定接入 relay 参数转换。公开 relay 转换入口
保持搜索关闭，只有代理路径显式执行搜索时才开启；这与 fork 的 opt-in 行为一致。

### `c7bda6d0` / `5cc96a7a`

冲突文件：`crates/codex-plus-core/src/protocol_proxy.rs`。

上游重排了响应转换与流接口，fork 的 Web 搜索编排依赖追加执行参数。解决时保留上游流接口和
Copilot 参数，补齐 Web 搜索参数传递，并接入 `WebSearchToolContext`。launcher 的搜索流编排随后
按上游新接口适配。

### `efb059ec` / `c6bef4c1`

冲突文件：`crates/codex-plus-core/src/protocol_proxy.rs`。

上游和 fork 都调整了相邻测试和函数定义。解决时保留上游的 Copilot 测试与 fork 的 Web 搜索主
开关测试，只保留唯一 `web_search_execution_enabled` 定义，并在其中保留
`settings.enhancements_enabled && settings.web_search.enabled` 判定。冲突产生的重复主开关测试
由后续 `6806269b` 删除。

### 跳过的 `3805be40`

`efb059ec` 的冲突解决已经恢复了唯一函数中的 `enhancements_enabled` 主开关，因此
`3805be40` 单独重放后没有任何差异。按订单要求执行 `git cherry-pick --skip`，并确认最终函数与
主开关测试均唯一。

## 重放后补充修复

| 提交 | 说明 |
|---|---|
| 6806269b | 删除解冲突时产生的重复 Web 搜索主开关测试。 |
| 0aef6c1f | 修复重放后公开转换入口反向读取全局搜索开关的问题，恢复执行搜索 opt-in。 |
| 3fbdcf0f | 增量设置合并支持 `webSearch.maxRounds`，前后端统一限制到 1..10，并补充设置测试断言。 |

## 静态检查

- 工作区启动状态与订单一致：`HEAD` / `origin/main` 为 `ae599a3e`，`upstream/main` 为
  `57508abc`；新分支从 `upstream/main` 创建。
- `git diff --check upstream/main..HEAD`：通过。
- 全树冲突标记搜索：未发现 `<<<<<<<`、`=======`、`>>>>>>>`。
- 改动范围核对：相对 `upstream/main` 的提交差异来自本轮重放提交与 3 个补充修复；37 个原提交
  均有落位或符合条件的 skip 记录；`origin/main` 的本地引用保持 `ae599a3e`。
- 286 个文件的较大差异主要来自 fork 的 Web 搜索功能与上游在 `launcher.rs`、
  `protocol_proxy.rs` 上的重构。逐文件粗看已完成，重点检查了 launcher 的搜索流编排、搜索失败
  降级、协议转换参数、设置合并与前端设置入口。
- 定义与关键路径扫描：`web_search_execution_enabled`、公开转换入口、
  `responses_to_chat_completions_with_context`、`WebSearchExecutionContext` 的
  `web_search_context` 字段及主开关测试均唯一；公开入口默认关闭搜索，代理路径显式开启。
- 改动文件的轻量语法检查：Rust 文件使用 `rustfmt --edition 2024 --emit stdout`，JavaScript
  文件使用 `node --check`，全部通过。该检查只证明解析通过，不等价于编译、类型检查或测试。

## 遗留事项

- 未执行 `cargo build`、`cargo test`、`npm run vite:build` 或其他重型构建。本机仅有 8 GB 内存且
  无 swap，按订单和项目约定，构建与验收必须在项目主本地电脑执行。
- 本地电脑至少需要运行受影响 crate、Tauri manager 和前端测试；尤其应覆盖 Web 搜索的流式编排、
  多轮与失败降级、Copilot/Responses 相关上游行为，以及 `web_search.maxRounds` 的设置归一化。
  还要验证本地实例启动和实际 UI 入口。
- 本次没有改动工具链安装或项目环境备忘。
