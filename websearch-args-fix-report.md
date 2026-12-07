# Web Search 多轮工具参数跨轮串扰修复报告

日期：2026-12-07

目标分支：`codex/websearch-hardening-20261206`

修复基点：`f34ad8dd`

## 根因

问题不在 delta 本身，而在**流式 followup 漏掉了轮次边界复位**：

1. `ChatSseState.tools` 按上游 Chat Completions 的 `tool_calls[].index` 保存当前轮工具调用。`push_tool_call_delta_into` 在 `crates/codex-plus-core/src/protocol_proxy.rs:9677` 通过 `entry(chat_index)` 取状态；已有状态的 `call_id` 非空时不会被新 id 替换，而 `arguments` 在 `crates/codex-plus-core/src/protocol_proxy.rs:9718` 继续 `push_str`。这是同一轮内组装分片所需的逻辑。
2. 第一轮搜索完成后，`complete_web_search_calls` 只负责收敛输出 item，并不清空 `tools`。因此开始下一轮前必须显式调用 `resume_after_web_search`。
3. 原来的 `forward_web_search_protocol_proxy_stream` 只在非流式 followup 分支调用 `converter.resume_after_web_search(&current_parsed.id)`；流式分支直接把字节交给 `forward_web_search_chat_stream`，最终在 `crates/codex-plus-core/src/launcher.rs:6974` 调用同一个 converter 的 `push_bytes`，旧 `tools` 因而被带入新一轮。
4. 第二轮首个调用通常仍为 `index = 0`，于是命中第一轮的 `call_first`：id 保持为 `call_first`，第二轮 `{"query":"Go"}` 被追加到第一轮 `{"query":"Codex"}` 后。`parsed_chat_response` 在 `crates/codex-plus-core/src/protocol_proxy.rs:10257` 从这份污染状态生成 message，随后 followup 提取在 `crates/codex-plus-core/src/launcher.rs:7552` 解析到拼接后的非法 JSON。

所以确切漏复位点是 `crates/codex-plus-core/src/launcher.rs` 的流式 followup 入口，而不是 `push_tool_call_delta_into` 的按 index 聚合，也不是首段与 followup 请求消息的合并逻辑。

## 改动点

- `crates/codex-plus-core/src/launcher.rs:7445`：把 `converter.resume_after_web_search(&current_parsed.id)` 提升到 `if followup.is_stream` 之前的共同入口；删除原非流式分支内的重复调用。流式和非流式 followup 现在都在消费本轮任何响应字节之前复位。
- `crates/codex-plus-core/src/protocol_proxy.rs:4137`：现有 converter 包装层复位逻辑未改；它清 SSE buffer、UTF-8 remainder、失败/完成标志，并调用状态层复位。
- `crates/codex-plus-core/src/protocol_proxy.rs:10308`：现有状态层复位逻辑未改；其中 `crates/codex-plus-core/src/protocol_proxy.rs:10315` 的 `self.tools.clear()` 清空上一轮所有 call 的 id、name、arguments 与输出状态，同时重置 text、reasoning、inline think、finish_reason 和本轮 usage。

实际代码 diff 只有共同入口新增一行、非流式旧位置删除一行；未改转换器聚合算法、测试、fixture 或断言。

## 为什么与分片/时序无关

复位现在由“成功取得本轮 followup 上游响应、开始消费该响应”这一确定边界触发，并且先于流式分支的第一次 `push_bytes`（`crates/codex-plus-core/src/launcher.rs:6974`）和非流式分支的 `push_parsed_chat_response`（`crates/codex-plus-core/src/launcher.rs:7524`）。无论一个 SSE 事件如何拆包、多个事件是否合包，新一轮第一个 tool delta 看到的都只能是空的 `tools`。

本轮内仍按 `index` 聚合，任意 arguments 分片仍按到达顺序拼接；只有跨轮状态被清除。并行工具调用在同轮内仍保留各自 index 对应的状态，未改变既有行为。

## 静态核对的调用点

- `crates/codex-plus-core/src/launcher.rs:7021`：首段创建 `with_web_search_orchestration` converter。
- `crates/codex-plus-core/src/launcher.rs:7025`：首段进入 `forward_web_search_chat_stream`，实际字节在 `crates/codex-plus-core/src/launcher.rs:6974` 进入 `push_bytes`。
- `crates/codex-plus-core/src/launcher.rs:7101`：首段 `first_parsed.web_search_calls_with_client_tools()` 提取，诊断已证明此处参数干净。
- `crates/codex-plus-core/src/launcher.rs:7253`：当前轮搜索完成后调用 `complete_web_search_calls`；它不复位工具状态，后续共同入口负责复位。
- `crates/codex-plus-core/src/launcher.rs:7353`：followup 经 `send_web_search_followup_with_transient_retry` 发出；重试和失败分类均发生在新响应进入 converter 之前。
- `crates/codex-plus-core/src/launcher.rs:7445`：修复后的流式/非流式共同复位点。
- `crates/codex-plus-core/src/launcher.rs:7449`：流式 followup 进入 `forward_web_search_chat_stream`，在复位之后消费字节。
- `crates/codex-plus-core/src/launcher.rs:7524`：非流式 followup 在复位之后送入 `push_parsed_chat_response`。
- `crates/codex-plus-core/src/launcher.rs:7528`：两条路径统一通过 `converter.parsed_chat_response()` 取得当前轮 message。
- `crates/codex-plus-core/src/launcher.rs:7552`：followup 的 `web_search_calls_with_client_tools()` 只读取本轮干净状态。
- `crates/codex-plus-core/src/launcher.rs:6900`：模型总结路径原有独立复位保持不动，`crates/codex-plus-core/src/launcher.rs:6904` 再送入总结响应。
- `crates/codex-plus-core/src/protocol_proxy.rs:15141`：现有 converter 多轮测试也显式在轮次间调用 `resume_after_web_search`；本次未修改该测试。

## 既有加固语义保持不变

- 瞬时重试：`crates/codex-plus-core/src/launcher.rs:7353` 的调用及其内部重试策略未改；成功响应仍只消费一次。
- 总结回退标记：`crates/codex-plus-core/src/launcher.rs:6901` 至 `crates/codex-plus-core/src/launcher.rs:6902` 的 `mark_web_search_summary_fallback` 路径未改。
- 永久 4xx 显式失败：`crates/codex-plus-core/src/launcher.rs:7376` 的永久错误分支在共同复位点之前返回，失败处理未改。
- 轮数超限与 provider 降级：相关 `degrade_web_search_calls` 调用及参数未改；修复只保证后续提取拿到本轮参数。

## 验证范围

- 已运行 `git diff --check`，通过。
- 已静态核对上述首段、流式 followup、非流式 followup、总结、重试及失败路径。
- `cargo fmt -p codex-plus-core -- --check` 检出 examples/tests 等位置的仓库既有格式差异；本次未自动格式化，也未改动这些无关文件。
- 按工单明确要求，本机不构建、不运行测试；7 条 `launcher::proxy_stream_tests` 及全量验证留待项目主本地电脑执行。

## 第二轮

### 结论与处理边界

逐项对照 `45fb5389`、调用方返回值的用途、重试日志产生位置和搜索执行次数后，剩余三条失败不能归因于 followup 复位过宽：一条是流结果标志的测试预期与既有失败记账语义冲突，另外两条与 `resume_after_web_search` 没有因果路径，且断言分别和同测试的零延迟设置、原加固需求的两轮搜索语义冲突。

依据本单红线「若认为某条测试本身写错，停下、在报告里写明理由，不要动手改」，本轮没有修改测试、fixture 或断言，也没有为了让矛盾断言通过而改坏生产行为。第一轮的工具状态复位原样保留，因此已经修好的参数防累积行为没有回退。

### 三个失败与复位的实际关系

1. `web_search_retry_incomplete_stream_fails_without_summary`
   - `45fb5389` 让流式 followup 也执行 `saw_done = false`，所以缺 `[DONE]` 的二段响应现在会被正确识别；`crates/codex-plus-core/src/launcher.rs:7471` 写出 `response.failed` / `stream_incomplete`，测试后半部分要求的正是这两个结果。
   - 当前 panic 发生在 `crates/codex-plus-core/src/launcher.rs:13890` 的 `failure.is_none()`，但同一测试又要求 `response.failed`。外层在 `crates/codex-plus-core/src/launcher.rs:3505` 用 `failure` 调用 `request_log.record_stream`，并在 `crates/codex-plus-core/src/launcher.rs:3506` 记录流失败诊断；把这里改成 `None` 会把真实失败记成成功，不是复位修复。
   - 因此 `saw_done` 复位是必要且正确的。矛盾在测试同时要求「不完整流失败」和「失败结果为 None」，不能通过保留第一轮 `saw_done = true` 来规避；那反而会漏发测试要求的 `response.failed`。

2. `web_search_summary_fallback_marks_completed_answer`
   - 失败值 `0` 来自 `crates/codex-plus-core/src/launcher.rs:12239` 的 `delaySeconds == 5` 断言，不是总结正文、usage 或搜索结果长度。
   - 该测试在 `crates/codex-plus-core/src/launcher.rs:13548` 创建 `WebSearchTestRetryDelayGuard::disable()`，把重试延迟显式设为 `Duration::ZERO`。`crates/codex-plus-core/src/launcher.rs:6269` 的 `web_search_transient_retry_delay` 因而返回 0，`crates/codex-plus-core/src/launcher.rs:6449` 如实记录 `delaySeconds: 0`。
   - 重试决策和日志都在 `crates/codex-plus-core/src/launcher.rs:7353` 的 followup 发送过程中产生；成功返回后才在 `crates/codex-plus-core/src/launcher.rs:7445` 复位。总结回退更是在 followup 重试仍失败的分支内先于共同复位返回，随后走 `crates/codex-plus-core/src/launcher.rs:6900` 的独立总结复位。共同入口的复位不可能把此前日志里的 5 改成 0。
   - 测试自身同时要求「测试延迟为 0」和「诊断记录实际延迟为 5」，两者不可同时成立。生产代码不应为了让断言通过而伪造诊断数值。

3. `web_search_transient_followup_retry_can_continue_searching`
   - fixture 的初始响应包含 `call_first`、查询 `Codex`；503 重试成功后的响应包含 `call_second`、查询 `Rust`。两者是不同 id、不同查询，正常编排必须各执行一次搜索，随后第三次模型请求返回 `both searches`。
   - 这正是原加固单任务一要求的「重试成功且模型继续搜索就照常进入下一轮」。同文件既有的顺序多轮测试 `web_search_live_stream_executes_sequential_rounds` 也在 `crates/codex-plus-core/src/launcher.rs:13018` 断言两个搜索请求。
   - `search_round` 是 launcher 的局部变量，瞬时重试不增加它；重试记账在复位前完成。第二轮搜索来自新的 `current_search_calls`，不是重复进入 followup。第一轮 `Codex` 加第二轮 `Rust` 合计两次，所以 `crates/codex-plus-core/src/launcher.rs:13406` 的 `1` 与该测试自己的 fixture、最终文案和原需求冲突。若让生产代码只搜索一次，就会丢掉重试后模型明确请求的 `Rust` 搜索。

### 复位字段逐项核对

- `tools`：必须在消费新响应前清空；`parsed_chat_response` 和后续 `web_search_calls_with_client_tools` 依赖它只含本轮调用。这是第一轮参数防累积修复的核心，继续保留。
- `text`、`reasoning`、`inline_think`：每轮需要新的进行中 item 状态。前轮内容已由 `pause_for_web_search` 收敛进 `output_items`，清瞬态状态不会删除已产出内容；若保留 `done/added` 状态，后续 delta 会追加到已经 done 的 item。
- `completed`、`saw_done`：每轮必须重新观察终态。前者允许最终 `finish` 生成唯一完成事件，后者用于独立判断当前 followup 是否收到 `[DONE]`；沿用第一轮的 `saw_done` 会掩盖不完整二段流。
- `finish_reason`：必须等待本轮重新设置，否则本轮缺 finish 时会误用前轮的 `tool_calls` / `stop`，绕过 `missing_finish_reason` 检查。
- `final_response_id`、`response_id`：只续接响应 id 和本轮 item id，不持有重试次数或搜索结果；保留既有 id 连续性语义。
- `usage_baseline`、`latest_usage`：前者从保留的 `turn_usage` 建立跨轮累计基线，后者等待本轮 usage；`upstream_usage`、`turn_usage` 和最终请求记账所需的数据没有被清掉。
- `output_items`、`next_output_index`：均未复位，前轮工具项、正文、reasoning 和 output index 序列继续保留；搜索摘要另由 launcher 的 `accumulated_search_outputs` 持有，不在 converter 复位范围内。
- SSE `buffer`、`utf8_remainder`：不同上游响应的边界必须清理，防止前轮未完整 SSE 块或 UTF-8 字节拼进新响应。`failed` 只清转换器瞬态失败标志，`defer_completion` 继续保证由 launcher 决定最终完成时机。

### 复位时机与静态验证

共同复位仍位于 followup 请求及瞬时重试已经成功、消费本轮任何字节之前；永久失败、重试仍失败和总结回退都在此前分流。重试请求体、重试次数、`search_round` 与已累积搜索结果均不经过该复位，因此没有证据支持把复位提前到重试之前，或把完整复位退回成仅清 tools。

本轮按订单只做静态检查，不构建、不运行测试。生产代码与测试均保持 `45fb5389` 原样；待项目主明确处理上述三处测试契约矛盾后，再在本地电脑重跑定向测试和 web_search 全组。

## 第三轮（裁决执行）

依据项目主于 2026-12-07 作出的裁决，按第二轮逐项核查结论修正三条测试断言；生产行为保持不变。

1. `web_search_retry_incomplete_stream_fails_without_summary`
   - 改前：`assert!(failure.is_none(), "web search stream failed: {failure:?}");`
   - 改后：

     ```rust
     assert_eq!(
         failure.as_deref(),
         Some("二段响应缺少完成事件"),
         "incomplete followup stream must fail"
     );
     ```

   - 新断言同时确认 `failure` 为 `Some`，且内容是不完整二段流的真实失败原因；既有 `response.failed` / `stream_incomplete` 断言原样保留。

2. `web_search_summary_fallback_marks_completed_answer`
   - 改前：`assert_eq!(decision["detail"]["delaySeconds"], 5);`
   - 改后：`assert_eq!(decision["detail"]["delaySeconds"], 0);`
   - 期望值与测试自身的 `WebSearchTestRetryDelayGuard::disable()` 零延迟设置一致，延迟设置未改。

3. `web_search_transient_followup_retry_can_continue_searching`
   - 改前：`assert_eq!(search_server.received_requests().await.unwrap().len(), 1);`
   - 改后：`assert_eq!(search_server.received_requests().await.unwrap().len(), 2);`
   - 搜索次数覆盖 fixture 中第一轮 `Codex` 与重试成功后第二轮 `Rust` 的两次搜索，fixture 与 mock 均未改。

本轮未改任何生产代码，也未改上述测试的 fixture、mock 或其他断言。按订单要求，本机不构建、不运行测试；构建与全量验证留在项目主的本地电脑执行。

## 第四轮（诊断日志隔离）

### 根因与四条实测证据

本轮根因是测试间共享诊断日志，而非重试生产行为错误：`recent_diagnostic_records()` 返回进程级全局日志快照，`web_search_retry_diagnostic()` 又用 `.rev().find()` 取最后一个匹配事件；并行测试的同名、同轮次事件因此可能被另一个测试误读。

1. **单测通过**：调度方在 Legion 单独运行 `cargo test -p codex-plus-core --lib web_search_transient_followup_retry_can_continue_searching`，结果为 `1 passed`。代码复核也确认 `classify_web_search_followup_response` 对 200 响应返回 `Ok`，该测试自己的 `followup_retry_result` 应为 `succeeded=true`。
2. **整组稳定复现**：调度方在 Legion 两次运行 `cargo test -p codex-plus-core --lib web_search`，均为 **50 通过 / 1 失败**，且都只有上述测试在诊断断言处失败。
3. **全局内存日志**：`diagnostic_log.rs` 的 `MEMORY_LOG` 是进程内静态 `OnceLock<Mutex<VecDeque<DiagnosticRecord>>>`，`recent_diagnostic_records()` 直接遍历它的只读快照；web_search 测试流程开始前不会清空该日志。
4. **并行失败事件来源**：`web_search_summary_fallback_marks_completed_answer` 的真实重试结果就是 `succeeded=false, statusCode=503`，其断言也明确期望这两个值。该事件若成为全局快照中最后一个匹配项，就会被期望 `true, Some(200)` 的测试通过 `.rev().find()` 错取。

### 测试辅助层改动对照

- `web_search_diagnostic_events()` 保持原样，仍负责取得并过滤全局快照；`web_search_retry_diagnostic()` 的事件名、字段名、轮次匹配、`.rev().find()` 及 decision 断言也保持原样。
- `assert_transient_followup_diagnostic()` 新增 `diagnostic_baseline: usize` 参数，并先把事件切片再交给原查找辅助函数：

  改前：

  ```rust
  let (_, result) = web_search_retry_diagnostic(events, search_round);
  ```

  改后：

  ```rust
  let events = &events[diagnostic_baseline..];
  let (_, result) = web_search_retry_diagnostic(events, search_round);
  ```

  因此决策与结果事件都只在 `events[diagnostic_baseline..]` 内查找。

- `web_search_transient_followup_retry_can_continue_searching` 在启动 mock 和被测流程前记录基线：

  ```rust
  let diagnostic_baseline = web_search_diagnostic_events().len();
  ```

  调用点由 `assert_transient_followup_diagnostic(&events, 1, true, Some(200))` 改为：

  ```rust
  assert_transient_followup_diagnostic(&events, diagnostic_baseline, 1, true, Some(200));
  ```

- `web_search_summary_fallback_marks_completed_answer` 同样在启动 mock 和被测流程前记录相同基线，调用点由 `assert_transient_followup_diagnostic(&events, 1, false, Some(503))` 改为：

  ```rust
  assert_transient_followup_diagnostic(&events, diagnostic_baseline, 1, false, Some(503));
  ```

两个调用点的 `true/false`、状态码、搜索轮次及其他端到端断言均未改变。

### 改动范围声明

本轮只改 `launcher.rs` 的 `#[cfg(test)]` 测试辅助层与两个测试调用点，以及本报告；未改任何生产代码，`diagnostic_log.rs` 也完全未改。未改 fixture、mock、上游响应或期望值，未调用 `clear_diagnostic_log()`，未调整测试并行度。

按订单要求，本工作站未构建、未运行测试；测试验收仍由项目主的本地电脑执行。

## 第五轮（诊断测试串行化）

### 修正后的根因与对照实验

第四轮的 `diagnostic_baseline` 只能排除本测试开始之前已写入的事件，挡不住本测试窗口内由另一个并行测试写入的事件。`web_search_summary_fallback_marks_completed_answer` 的 `succeeded=false` 的 `followup_retry_result` 可能在本测试自己的事件之后写入；`assert_transient_followup_diagnostic` 内的 `.rev().find()` 因而仍会取到其他测试的结果。触发条件是共享日志上的并发读写，因此本轮在 `proxy_stream_tests` 内加入模块级 `WEB_SEARCH_DIAGNOSTIC_LOCK`，串行化所有相关读写测试。

调度方 2026-12-07 晚在 Legion、尖端 `759ef205` 的三组对照实验为：

1. 单独运行 `web_search_transient_followup_retry_can_continue_searching`：`1 passed`。
2. 整组串行运行 `cargo test -p codex-plus-core --lib web_search -- --test-threads=1`：**51/51 全过**。这里仅记录诊断实验，没有把该参数写入配置或命令。
3. 整组默认并行运行：**50 通过 / 1 失败**，失败仍是该测试的 `followup_retry_result.succeeded` 断言，期望 `true`、实际读到 `false`。

### 持锁测试完整清单

锁使用 `unwrap_or_else(|poisoned| poisoned.into_inner())` 获取，避免前一条失败测试的 panic 造成后续测试全部失败。五个测试均在测试本体中等待被测 `tokio::spawn` 任务结束，guard 覆盖整个流程及断言。

类别 A：读取 web_search 诊断事件。

1. `web_search_transient_followup_retry_can_continue_searching`
   - 持锁后调用 `web_search_diagnostic_events()` 记录基线，并在末尾再次读取事件、调用 `assert_transient_followup_diagnostic`。
   - 同属于类别 B：`POST /v1/chat/completions` 的第一个 mock 返回 503 和 `router policy class ... max_wait_ms limit reached` 错误体，`up_to_n_times(1)` 后接 200 搜索调用，必然产生瞬时重试 decision/result。
2. `web_search_summary_fallback_marks_completed_answer`
   - 持锁后调用 `web_search_diagnostic_events()` 记录基线，并在末尾读取事件、调用 `assert_transient_followup_diagnostic`，同时检查 `summary_fallback_answer`。
   - 同属于类别 B：同一 followup 路径的前两个 mock 分别返回 503，错误体为 `router policy class ... max_wait_ms limit reached` 和 `router queue wait limit reached`，各限一次，第三个 200 mock 是总结请求。
3. `web_search_permanent_followup_failure_skips_summary`
   - 调用 `web_search_diagnostic_events()` 后检查永久失败 decision 与 fast-fail 事件，必须与其他写入者互斥。
   - 其 followup mock 仅返回 400 和 `invalid tool history`，属于永久失败，不产生 `followup_retry_result`，故不属于类别 B。

类别 B：产生瞬时 followup 重试 decision/result 事件。

1. `web_search_followup_and_summary_failure_returns_failed_search_results`
   - `POST /v1/chat/completions` mock 对 followup、瞬时重试及总结请求持续返回 503，错误体为 `router queue wait limit reached`；请求数断言要求前两次为同体 followup，第三次为无工具总结。
   - 不读取诊断事件，但其 result 事件可能污染类别 A 的快照，因此必须持锁。
2. `web_search_transient_followup_retry_can_continue_searching`
   - 枚举依据见类别 A，第 1 条。
3. `web_search_summary_fallback_marks_completed_answer`
   - 枚举依据见类别 A，第 2 条。
4. `web_search_retry_incomplete_stream_fails_without_summary`
   - 第一个 followup mock 返回一次 503 和 `router queue wait limit reached`，第二个 mock 返回 200 但 SSE 缺少 `[DONE]`，请求数断言为两次；瞬时重试 decision/result 在消费不完整流之前已写入。
   - 不读取诊断事件，仍按产生者持锁。

其余 web_search 测试的 followup mock 均返回 200，或无 followup 请求；搜索 provider 的 500 只走 provider 降级，不是 followup 瞬时失败，均不列入类别 B。全仓 Rust 测试扫描确认，没有其他模块调用上述诊断辅助函数或 `send_web_search_followup_with_transient_retry`，因此无其他模块需要加锁。

### 改动范围声明

本轮只在 `launcher.rs` 的 `#[cfg(test)]` 测试模块增加锁定义和五处持锁，并追加本报告。未改动任何生产代码、fixture、mock、上游响应或期望值；两条诊断断言的 `true/false` 和状态码期望均保持原样。第四轮的基线切片原样保留，未调用 `clear_diagnostic_log()`，也未通过调整测试并行度绕过问题。

按订单要求，本工作站只做静态检索、编辑和 `git diff --check`，未构建、未运行测试；构建与全量验证留在项目主的本地电脑执行。
