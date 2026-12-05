# Web Search 总结失败静默完成：旧版本修复方案与迁移说明

日期：2026-12-05

验证基线：旧版本 `v1.12.1`，修改前提交 `d89f3da9`，修复提交 `531dbe17`。

重要说明：本次代码修改是在当前工作区的旧版本上完成的，**不是最新版本的修复声明**。本文既记录已经在旧版本验证的实现，也给出迁移到最新版本时需要核对的代码位置和验收标准。迁移时不能只看行号或直接假设 cherry-pick 没有冲突，必须重新确认最新版本的搜索编排和结束语义。

## 1. 问题现象

本次问题出现在一次多轮网络搜索中。客户端先显示“我先做一轮宽泛检索……”之类的前置说明，随后执行搜索，但最后没有得到真正的回答。界面没有显示网络错误，也没有显示模型请求失败，而是停止加载，看起来像搜索以后突然中断。

会话记录显示，客户端在 2026-12-05 14:58:36 收到了 `task_complete`。最后一个可见回答仍然是搜索前的前置说明，搜索结果之后没有新的 assistant message。这说明问题不是简单的界面卡住，而是客户端把一次没有最终回答的响应当成了正常完成。

## 2. 日志证据

Exa 搜索本身正常。当天共有三轮搜索，每轮都返回两条结果。第三轮搜索在 14:57:49 完成，当时搜索轮数为 `3/5`，因此可以排除 `maxRounds` 用尽导致的提前结束。

第三轮搜索完成后，CodexPlusPlus 发起搜索后的模型 followup，希望模型读取搜索结果并继续回答。14:58:20，NEW-API 对该请求返回 HTTP 503，错误正文为：

```text
router policy class "default" queue max_wait_ms limit reached
(current=15000, limit=15000)
```

这段错误表示请求在 NEW-API 的 `default` 路由队列中等待了 15 秒，仍没有分配到可用上游渠道。它属于服务端或网关暂时不可用，不是 Exa 搜索失败，也不是本机到 NEW-API 的网络连接完全中断。具体是渠道繁忙、限流、冷却还是路由配置问题，需要结合 NEW-API 自身日志进一步判断。

第一次 503 后，CodexPlusPlus 又发起了一次去掉 `web_search` 工具的总结请求。14:58:36，第二次请求也收到同样的 503。随后客户端得到搜索结果 reasoning 项和正常完成事件，却没有得到模型总结。

## 3. 旧版本的两级降级

旧版本的流式搜索编排位于 `crates/codex-plus-core/src/launcher.rs`。正常流程是先转换第一轮 Chat Completions SSE，检测 `web_search` 工具调用，执行搜索，再构造 followup 请求，让模型根据搜索结果继续生成。如果模型继续搜索，就进入下一轮；如果不再搜索，就以 `response.completed` 结束。

第一级降级是 `web_search.followup_fallback`。正常 followup 发送失败或返回非 2xx 时，代码调用 `finish_web_search_with_model_summary`，重新构造一次总结请求。该请求移除 `web_search` 工具，带上已有搜索结果和失败原因，要求模型直接总结，避免模型在降级请求里再次发起搜索。

第二级降级是 `web_search.summary_fallback`。如果总结请求也失败，旧实现调用 `complete_web_search_with_results`。该函数先把累计搜索摘要通过 `push_web_search_results` 写成 `_web_search_results` reasoning 项，然后调用 `converter.finish()`。`converter.finish()` 会发送 `response.completed`，所以 Codex 客户端最终将本轮标记为 `task_complete`。

旧版本的测试 `web_search_followup_error_returns_completed_search_results` 还明确断言：两次上游请求都失败时，响应包含 `response.completed`，且不包含 `response.failed`。因此，静默结束不是 Codex 客户端丢失了回调，而是旧版本代理层主动选择的结束方式。

## 4. 根因拆分

直接诱因是 NEW-API 连续两次返回 503，导致搜索后的模型请求和总结请求都没有生成最终回答。这个问题需要在 NEW-API 的渠道健康、限流、并发容量和路由配置上处理，客户端代码无法根除上游 503。

客户端体验问题的根因是第二级降级把“无法生成总结”误报成了“正常完成”。搜索摘要只是工具结果，不等同于最终 assistant message。`response.completed` 应该表示响应按预期完成，而不能只表示搜索编排代码执行到了最后一个分支。

因此，本次修复不试图掩盖或消灭所有上游错误，而是确保上游错误不再被转换成一次看似成功、实则没有回答的响应。

## 5. 修复目标与范围

本次最小修复的目标是：正常 followup 和总结请求都失败时，保留已经取得的搜索摘要，同时显式返回 `response.failed`，让用户看到可以重试的失败，而不是停在搜索前的进度文本。

正常路径保持不变。第一次 followup 成功、降级总结成功、搜索 provider 失败但模型成功解释失败、轮数上限后模型成功收尾，这些路径仍应返回 `response.completed`。本次不修改搜索轮数、工具声明、结果格式、前端设置或数据模型。

本次也没有实施指数退避、`Retry-After`、备用 relay 或自动换渠道。这些属于后续减少 503 影响的增强措施，不应与“失败必须可见”的最小修复混在一起。

## 6. 旧版本实现方案

旧版本将 `complete_web_search_with_results` 改为 `fail_web_search_with_results`，位于 `crates/codex-plus-core/src/launcher.rs`。新函数仍然接收累计搜索结果，并在结果非空时先调用 `push_web_search_results`，因此排障信息和已经完成的搜索项不会因为最终失败而消失。

写出搜索摘要后，新函数不再调用 `converter.finish()`，而是调用：

```rust
converter.fail(
    message,
    Some("web_search_summary_unavailable".to_string()),
)
```

这里的 `web_search_summary_unavailable` 写入 Responses 错误的 `type` 字段。下游 HTTP 响应此时通常已经是 200，因为 SSE 第一轮内容早已开始发送；失败必须通过流内的 `response.failed` 表达，而不是尝试修改已经发出的 HTTP 状态码。

结束前的核心语义由旧逻辑：

```text
保留搜索摘要 → response.completed
```

改为：

```text
保留搜索摘要 → response.failed(web_search_summary_unavailable)
```

`finish_web_search_with_model_summary` 中所有无法得到可用总结的统一出口都传入具体错误信息，包括总结请求构造失败、发送失败、上游非 2xx、错误响应读取失败、总结响应读取失败、总结解析失败、总结中的工具调用无效、总结不完整或仍要求搜索，以及空总结。这样可以避免只修 503，而其他同类分支仍然静默完成。

对于上游非 2xx，用户可见错误包含 HTTP 状态码和现有的有界上游错误摘要，例如 `HTTP 503`。诊断日志仍记录具体阶段和原因；不得在修改中新增请求头、API key、完整上游请求体或其他凭据的输出。

## 7. 修改后的预期行为

当正常 followup 返回 503、总结请求也返回 503 时，代理仍向上游发起两次请求，并保留 `_web_search_results` reasoning 项。最终 SSE 必须包含 `response.failed`，不能包含 `response.completed`。错误类型必须为 `web_search_summary_unavailable`，错误正文应说明搜索已经成功、模型总结失败以及可以重试。

当第一次 followup 失败、第二次总结成功时，最终 assistant message 仍按原有方式转发，最终事件仍为 `response.completed`。这条对照路径很重要，因为本次修改针对的是“总结不可用”，不是把所有搜索降级都改成失败。

当混合调用中包含 Codex 客户端工具时，原有客户端工具回传逻辑不在本次修改范围内。`_web_search_results` 仍使用 reasoning 项，不应改成 assistant message，以免把原始搜索摘要误认为模型已经生成的最终回答。

## 8. 回归测试

旧版本将原测试改名为 `web_search_followup_and_summary_failure_returns_failed_search_results`，并把两次上游响应都改成 503。测试断言两次上游请求均发生，搜索摘要仍然可见，最终包含 `response.failed` 和 `web_search_summary_unavailable`，同时不包含 `response.completed`。错误正文还必须包含 `HTTP 503` 和上游队列错误摘要。

已有的 `web_search_followup_error_asks_model_for_summary` 用作对照：第一次上游失败、第二次总结成功时，仍返回模型总结和 `response.completed`。provider 失败、轮数上限、多轮搜索和混合客户端工具测试也必须继续通过。

旧版本实际验证结果如下：

```text
双 503 定向回归：1 passed
Web Search 测试组：48 passed / 0 failed
core 全量单元测试：1229 passed / 4 ignored / 0 failed
npm run vite:build：成功
cargo build --release -p codex-plus-manager：成功
```

仓库全量 `cargo fmt --all -- --check` 存在大量既有格式漂移，本次没有批量格式化无关文件；`git diff --check` 通过。

## 9. Windows 本地验证实例

旧版本的 Windows release 产物位于：

```text
D:\Codex\codexplusplus\CodexPlusPlus\target\release\codex-plus-plus.exe
```

验证时使用多开模式和独立端口，避免覆盖正在运行的正式实例。管理器 guard 端口为 `64122`，launcher guard 端口为 `64123`，协议代理端口为 `64124`。验证时 Codex++ 窗口正常打开，`manager.start`、`helper.listening` 均已记录，`http://127.0.0.1:64124/proxy-status` 返回 HTTP 200。

测试实例使用独立代理端口，不代表当前 Codex 配置会自动切换过去。实际复现前需要在测试实例中重新应用当前供应商，使客户端流量进入测试代理；完成测试后还应恢复原配置，避免旧测试进程退出后配置指向无效端口。

## 10. 迁移到最新版本的步骤

迁移时首先在最新版本定位 `finish_web_search_with_model_summary`、`complete_web_search_with_results` 或承担相同职责的新函数。如果最新版本已经重构搜索编排，应以“总结失败后的最终 SSE 事件”作为查找入口，不要机械套用旧版本行号。

其次确认最新版本是否仍然在两轮失败后调用 `converter.finish()`。如果已经改为显式失败，只需对照本文的错误类型、搜索摘要保留和测试覆盖，不要重复制造另一套结束路径。如果仍然正常完成，则将最终出口改为失败，同时保持成功路径原样。

然后逐个检查总结请求的所有失败出口。除了 HTTP 503，还要覆盖网络发送失败、响应读取或解析失败、空总结以及总结继续调用搜索等情况。最终应只有一个明确的失败结束语义，避免部分分支 failed、部分分支仍然静默 completed。

测试应至少包含“双 503 必须 failed”和“第一次失败、总结成功必须 completed”两条端到端流式用例。迁移完成后重新运行最新版本的 Web Search 测试、core 全量测试和 release 构建，并启动最新版本实例实测。旧版本的 `48`、`1229` 等数量只是本次基线记录，最新版本应以实际测试数量为准。

最后核对诊断日志中的 `web_search.followup_fallback` 和 `web_search.summary_fallback`，确认日志阶段、客户端 SSE 和界面表现一致。只有日志出现 failed 不够，客户端实际收到的最终事件也必须是 `response.failed`。

## 11. 后续增强建议

在失败可见性修复之后，可以单独评估有限退避。对于 429、502、503、504 和传输错误，可优先遵守 `Retry-After`，否则使用有上限的指数退避和随机抖动；如果已有备用 relay，也可以尝试备用渠道。必须限制总等待时间，不能无限重试。

本次两次上游调用已经消耗约 47 秒，因此不建议直接叠加多轮重试。优先保证错误真实可见，再根据 NEW-API 的渠道状况决定是否增加退避或换路，能够避免把一次明确失败变成长时间无响应。

## 12. 旧版本提交边界

旧版本修复提交为 `531dbe17 fix(web-search): fail when summary is unavailable`，只修改 `crates/codex-plus-core/src/launcher.rs`。工作区中原先存在的其他暂存修改和文档删除没有包含在该提交中。

本文是修复方案和迁移说明，不代表最新版本已经合入相同改动。最新版本需要按第 10 节重新核对、实现、测试和启动验证。
