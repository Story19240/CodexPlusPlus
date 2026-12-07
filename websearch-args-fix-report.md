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
