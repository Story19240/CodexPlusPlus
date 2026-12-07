# Web Search 加固报告

日期：2026-12-06

工作分支：`codex/websearch-hardening-20261206`

基线：`origin/codex/websearch-summary-fail-20261206`

基线 tip：`180588022d64e31bfe56453185547fc35c149031`（短 SHA `18058802`），开工前已核对与远端分支一致。

代码提交：`22f2ab0a fix(web-search): retry transient followups and mark summary fallbacks`

测试提交：`e8453458 test(web-search): cover marked summary fallback completion`

文档提交：`71eea14f docs(web-search): add hardening report and upstream PR draft`，仅新增本报告与 `pr-body-websearch-hardening-20261206.md`，不包含代码改动。

文档修订提交：`b3620ad1 docs(web-search): record summary fallback regression coverage` 与 `804a4527 docs(web-search): record hardening document revision`，只更新上述两份文档。

## 结论

三项加固均已实现：

1. followup 的瞬时发送失败或 HTTP 429/5xx 先等待 5 秒，再用同一请求体原样重试一次；重试仍失败才进入无工具总结请求及显式失败回退。
2. 仅当 followup 最终失败、随后由模型总结成功并正常结束时，在最终 `response.completed` 的 response metadata 中标记 `answer_source: "summary_fallback"`，答案正文不变。
3. 其他 HTTP 4xx 不重试、不发总结，保留已有 `_web_search_results` 摘要并直接发送 `response.failed`，错误正文包含 HTTP 状态码和最多 1024 字符的上游错误摘要。

本轮没有改变搜索 provider、单轮结果数量、轮次上限或设置语义，没有新增请求头，也没有输出凭据、请求头或完整上游请求体。实际代码范围仅为 Web Search 编排实现及直接相关的 Responses converter，共两个 Rust 文件。

## 任务一：瞬时失败重试一次

### 行为

followup 请求的失败分类如下：

- 瞬时：HTTP 429、HTTP 500-599、网络发送失败、等待响应头超时。
- 永久：除 429 外的 HTTP 4xx。
- HTTP 3xx 不归入重试或快速失败，仍由后续响应路径处理。

瞬时失败固定等待 5 秒，只重试一次。复用同一份 JSON 请求体，不消耗 `webSearch.maxRounds` 轮次；重试请求仍保留 `web_search` 工具。等待期间沿用 Web Search 的 SSE keepalive。

重试取得 2xx 响应后重新进入正常流式编排：模型再次请求搜索则进入下一轮，模型给出答案则正常结束。诊断中的 `succeeded` 表示重试取得 2xx 响应头。流内仍可能报告 `response.failed`，例如已输出部分内容但缺少 `[DONE]` 时，当前路径会保留已有内容并发送 `response.failed`；不会再叠加总结请求。

重试仍失败时，按重试结果决定后继路径：

- 仍为瞬时错误：进入现有总结回退。
- 重试后变为永久错误：采用永久错误分类，跳过总结并快速失败。
- 总结请求不重试。

### 实现

`crates/codex-plus-core/src/launcher.rs`：

- `WebSearchFollowupFailureClass`、`WebSearchFollowupFailure`：保存失败分类、错误类型、状态码、有界摘要和重试状态。
- `classify_web_search_followup_send_error`：将发送失败归为 `network`，等待响应头超时归为 `header_timeout`，均为瞬时错误。
- `classify_web_search_followup_response`：按状态码区分瞬时与永久错误。
- `send_web_search_followup_without_extra_retry`：单次发送并读取响应头。
- `send_web_search_followup_with_transient_retry`：记录决策，固定等待，原样重试一次，记录结果，并在重试报错时继承新的错误分类。
- `web_search_transient_retry_delay`：生产固定 5 秒；测试使用线程本地 guard 归零等待，不改变生产语义。
- `bounded_web_search_followup_error_message`：诊断用上游摘要最多保留 1024 个字符。
- `forward_web_search_protocol_proxy_stream`：接入重试函数，并依据最终失败分类进入总结回退或永久错误快速失败。

`crates/codex-plus-core/src/protocol_proxy.rs`：

- `send_web_search_followup_request`：独立的流式 followup 发送入口，单次调用只发送一次请求；重试调度由 launcher 负责，避免与既有通用代理自动重试叠加。

### 新诊断事件

`web_search.followup_retry_decision`

- `stage`：`"followup"`
- `searchRound`：当前搜索轮次
- `attempt`：`1`，首次 followup 请求
- `statusCode`：HTTP 状态码，网络错误时为 `null`
- `errorKind`：`"http_status"`、`"network"` 或 `"header_timeout"`
- `errorClass`：`"transient"` 或 `"permanent"`
- `retry`：是否准备重试
- `delaySeconds`：重试等待 5 秒；不重试时为 `0`
- `message`：最多 1024 字符的上游错误摘要

`web_search.followup_retry_result`

- `stage`：`"followup"`
- `searchRound`：当前搜索轮次
- `attempt`：`1`，刚完成的是首次 followup 请求的重试
- `statusCode`：重试得到的 HTTP 状态码，网络错误时为 `null`
- `errorKind`：重试失败时的错误类型，成功时为 `null`
- `errorClass`：重试失败时的分类，成功时为 `null`
- `succeeded`：重试是否取得 2xx 响应；不表示整条 SSE 已消费成功

诊断只记录以上结构化字段和现有 `upstream_error_message` 风格的有界摘要，不输出认证信息、完整请求头或完整请求体。

## 任务二：总结回退答案可识别

### 最终标记

在最终正常完成事件的 response 对象上附加：

```json
{
  "response": {
    "metadata": {
      "codex_plus_web_search": {
        "answer_source": "summary_fallback"
      }
    }
  }
}
```

- 顶层事件：`response.completed`
- 对象路径：`response.completed.response.metadata.codex_plus_web_search.answer_source`
- 字段值：`"summary_fallback"`
- 仅在 `WebSearchFollowupNotice::UpstreamFailed` 后总结成功且正常结束时设置。
- 正常 followup 答案、provider 降级后的模型解释、轮次上限收尾、总结失败后 `response.failed` 均不设置。
- 标记不修改答案正文，不认识的客户端会忽略此 metadata 扩展。

标记与原始请求 metadata 合并；普通对象会保留原有键。若原始 metadata 不是对象，则转换为：

```json
{
  "metadata": {
    "codexPlusOriginalMetadata": "<原始 metadata>",
    "codexPlus": {
      "codex_plus_web_search": {
        "answer_source": "summary_fallback"
      }
    }
  }
}
```

### 实现

`crates/codex-plus-core/src/launcher.rs`：

- `mark_web_search_summary_fallback`：设置最终 response metadata，并记录回退答案诊断事件。
- `finish_web_search_with_model_summary`：仅在最终 followup 失败触发总结且总结有效后调用上述函数。

`crates/codex-plus-core/src/protocol_proxy.rs`：

- `ChatSseState.response_metadata`：暂存附加到最终 completed response 的 metadata。
- `ChatSseToResponsesConverter::set_final_response_metadata`：供 Web Search 编排设置标记。
- `append_response_metadata`：合并原 metadata 与附加 metadata，处理原值为非对象的边界。
- `ChatSseState::finalize_into`：在 `response.completed` 的 response 上附加 metadata。
- `ChatSseToResponsesConverter::push_bytes`：已经失败后不再继续接受 Upstream 文本，避免失败流继续追加正文。

### 新诊断事件

`web_search.summary_fallback_answer`

- `stage`：`"summary"`
- `searchRound`：触发总结回退的搜索轮次
- `answerSource`：`"summary_fallback"`

## 任务三：永久错误快速失败

### 行为

followup 返回 HTTP 4xx 且不是 429 时：

- 不等待重试。
- 不发送模型总结请求。
- 保留当前轮及此前已经完成的 `_web_search_results` 摘要。
- 发送 `response.failed`，错误类型仍为 `web_search_summary_unavailable`。
- 错误正文包含 `HTTP <status>` 和有界的上游错误摘要，并注明“已按永久错误跳过模型总结请求”。
- 若首次为瞬时错误、重试才变为永久错误，正文注明“重试后仍为永久错误”，并按永久错误退出。

无已完成搜索结果时沿用现有行为，回填失败搜索项后再失败；有已完成结果时保留已有摘要。总结失败出口的类型与载荷语义没有扩大改动范围。

### 实现

`crates/codex-plus-core/src/launcher.rs`：

- `fail_web_search_after_permanent_followup_error`：选择可回填的搜索结果并统一进入显式失败出口。
- `fail_web_search_with_results`：先保留搜索摘要，再调用 converter 的 `fail`。
- `forward_web_search_protocol_proxy_stream`：识别永久分类，记录事件，构造带状态码和跳过总结说明的错误正文。

### 新诊断事件

`web_search.followup_fast_fail`

- `stage`：`"followup"`
- `searchRound`：当前搜索轮次
- `statusCode`：永久错误状态码
- `errorKind`：通常为 `"http_status"`
- `message`：最多 1024 字符的上游错误摘要
- `summarySkipped`：`"permanent_error"`

## 测试清单

以下用例已加入代码，但按本单约束未在本机执行。

### `crates/codex-plus-core/src/launcher.rs` 的 `proxy_stream_tests`

| 用例 | 断言要点 |
| --- | --- |
| `web_search_transient_followup_retry_can_continue_searching` | 首次 503 后原样重试，重试 200 再请求搜索；共 3 次 followup 请求，首次和重试 body 相同，重试保留 `web_search` 工具；只执行一次 Exa 搜索；最终一个 `response.completed`、无 failed、无 fallback 标记；决策与结果诊断含轮次、503、`transient`、5 秒、重试成功和 200。 |
| `web_search_summary_fallback_marks_completed_answer` | 503、重试 503、总结 200；总请求 3，前两次 body 相同；第三次总结无 tools；只执行一次 Exa 搜索；最终一个 `response.completed`、无 failed；答案正文为 `fallback answer`；completed 的 response metadata 带 `answer_source="summary_fallback"`；重试结果诊断含 503 且 `succeeded=false`，并有 `web_search.summary_fallback_answer` 诊断。 |
| `web_search_followup_and_summary_failure_returns_failed_search_results` | 503、重试 503、总结 503；总请求 3，前两次 body 相同；最终无 completed，为 `response.failed` / `web_search_summary_unavailable`；保留紧凑搜索摘要，错误含 `HTTP 503` 与 `router queue wait limit reached`；第三次总结无 tools，并带上游传输失败提示。 |
| `web_search_permanent_followup_failure_skips_summary` | 400 只请求 1 次；最终 failed、含 `HTTP 400`、上游错误摘要及“跳过模型总结请求”；搜索摘要保留；诊断记录 `permanent`、不重试，`summarySkipped: "permanent_error"`。 |
| `web_search_retry_incomplete_stream_fails_without_summary` | 503 后重试返回 HTTP 200 但缺 `[DONE]`；只请求 2 次，不再发总结；最终 `stream_incomplete` failed，无 fallback 标记。 |
| 既有 provider 失败、轮次上限、多轮搜索、混合客户端工具、搜索后返回客户端工具等用例 | 保留原有最终事件、错误类型与请求编排断言；轮次上限增加“无 summary fallback 标记”断言。 |

### `crates/codex-plus-core/src/protocol_proxy.rs` 的 `response_compatibility_tests`

| 用例 | 断言要点 |
| --- | --- |
| `final_response_metadata_merges_without_changing_answer_text` | 保留客户端 metadata，附加 `codex_plus_web_search.answer_source=summary_fallback`，答案正文仍为原文本。 |

测试通过 `WebSearchTestRetryDelayGuard::disable()` 将等待归零，避免每次重试测试实际睡 5 秒；生产常量仍为 5 秒。

本轮代码提交将原 `web_search_followup_error_asks_model_for_summary` 用例改为 `web_search_transient_followup_retry_can_continue_searching` 的“503 → 重试 200 → 继续搜索”路径，并把原双失败用例扩展为重试仍失败再到总结失败。原“首次 503、第二次总结成功”的场景由独立测试提交新增的 `web_search_summary_fallback_marks_completed_answer` 补回，覆盖完整的“503 → 重试 503 → 总结成功 → completed 带标记”流式编排；converter 单测继续覆盖 metadata 合并和正文不变。

任务单要求的最低四个流式用例现已全部有对应测试：重试成功继续搜索、总结成功带标记、双失败显式 failed、永久 400 跳过总结。

## 静态检查

本机已执行：

- `git diff --check`：通过。
- 冲突标记、`todo!`、`unimplemented!` 残留扫描：未发现新增残留。
- 两份改动 Rust 源文件的 AST 解析：`launcher.rs`、`protocol_proxy.rs` 均解析成功。
- 两份改动 Rust 源文件的临时 `rustfmt --emit stdout`：成功产出格式化内容，未改动工作区。
- 本轮没有 JS/TS 代码改动，因此没有对应的 JS/TS 语法检查项。

说明：仓库存量文件不是全仓 `rustfmt --check` clean 状态，本次没有把全文件 rustfmt 检查通过作为结论。

## 本机未执行的验证

遵守本单和机器分工，本机未运行 cargo 构建或测试，也未启动本地应用。构建、本地测试与真机/桌面复测应在项目主的本地电脑执行。

推荐本地执行（先跑本轮直接相关用例）：

```sh
cargo test -p codex-plus-core --lib web_search_transient_followup_retry_can_continue_searching -- --exact
cargo test -p codex-plus-core --lib web_search_summary_fallback_marks_completed_answer -- --exact
cargo test -p codex-plus-core --lib web_search_followup_and_summary_failure_returns_failed_search_results -- --exact
cargo test -p codex-plus-core --lib web_search_permanent_followup_failure_skips_summary -- --exact
cargo test -p codex-plus-core --lib web_search_retry_incomplete_stream_fails_without_summary -- --exact
cargo test -p codex-plus-core --lib final_response_metadata_merges_without_changing_answer_text -- --exact
cargo test -p codex-plus-core --lib web_search_round_limit_degrades_to_completed_response -- --exact
```

再跑完整 core 测试与前端设置测试：

```sh
cargo test -p codex-plus-core
node --test apps/codex-plus-manager/src/web-search-settings.test.ts
```

最后构建管理器并启动固定本地实例：

```sh
cargo build --release -p codex-plus-manager
node scripts/relaunch-local.mjs
```

最后一条会重新构建前端与管理器并启动固定 bundle，供项目主实际复测。

## 本地验证修复轮（2026-12-07）

本轮只修复分支 `codex/websearch-hardening-20261206` 在 `0b800a22` 上执行 `cargo test -p codex-plus-core --lib web_search` 时的 7 个编译错误，续加提交，不改写既有历史。代码/测试修复提交为 `5cb668fe fix(web-search): repair hardening test compile errors`；本节随独立文档提交记录。

### 逐条根因与改法

1. `error[E0609]: no field 'status_code' on type 'reqwest::Response'`（原定位 `launcher.rs:6337`）：`WebSearchFollowupFailure.response` 声明为 `Option<reqwest::Response>`，而分类函数构造失败对象时传入的是 `UpstreamProxyResponse`，后续摘要读取又按包装类型取 `status_code`。字段类型改为 `Option<crate::protocol_proxy::UpstreamProxyResponse>`，恢复为分类函数实际持有的包装响应。
2. `error[E0609]: no field 'content_type' on type 'reqwest::Response'`（原定位 `launcher.rs:6338`）：与上一条同源。摘要读取从包装响应取 `content_type`，再继续用 `upstream_error_message` 的既有有界预览逻辑。
3. `error[E0599]: no method named 'take_response' found for struct 'reqwest::Response'`（原定位 `launcher.rs:6340`）：`take_response()` 属于 `UpstreamProxyResponse`。字段类型修正后，摘要读取先用 `take_response()` 从包装响应取出 `reqwest::Response`，再交给 `read_limited_upstream_body` 读取正文。
4. `error[E0308]: mismatched types`（原定位 `launcher.rs:6400`，expected `Response`、found `UpstreamProxyResponse`）：`classify_web_search_followup_response` 接收的是 `UpstreamProxyResponse`，失败对象字段此前却要求 `reqwest::Response`。修正字段类型后，失败对象保存包装响应，接下来仍可基于状态码和有界摘要判断瞬时/永久分类或走总结回退。
5. `error[E0382]: use of moved value: 'notice'`（原定位 `launcher.rs:6904`）：总结请求构造参数按值消费通知，后续 `matches!` 又要判断通知是否为 `UpstreamFailed`。构造参数改为 `Some(notice.clone())`，让后续匹配可安全借用；标记语义未改，只在总结回退且通知为 `UpstreamFailed` 时设置在最终 completed response 上，正常答案、到顶收尾和失败出口不设此标记。
6. `error[E0425]: cannot find value 'settings' in this scope`（原定位 `launcher.rs:12709`）：`web_search_live_stream_preserves_reasoning_and_merges_followup` 在后续 `settings.web_search = ...` 之前漏了 settings 声明。按同模块兄弟测试的既有模式补 `let mut settings = BackendSettings::default();`，再设置 `web_search`。
7. `error[E0425]: cannot find value 'settings' in this scope`（原定位 `launcher.rs:12738`）：同一个测试随后把 `settings` 填入 `WebSearchExecutionContext`，与上一条共用同一缺失声明。补上后构造出的启用 Exa、`result_limit: 1`、`max_rounds: 3`、`timeout_seconds: 5` 与基线同名测试一致，不改变测试断言。

### 范围与遗留

本轮代码改了两类问题：失败对象的响应类型由裸 `reqwest::Response` 修正为 `UpstreamProxyResponse`，并补上总结通知在 move 后仍可使用所需的克隆语义。未修改 `protocol_proxy.rs`，未放宽、删除或改名任何测试，7 个定向测试的既有断言未改变；没有需要改变既定行为才能编译通过的问题，因此本节没有待决问题。

工作站只做静态检查，本机没有运行 cargo 测试、前端测试或 release 构建，也没有启动本地应用。已通过 `git diff --check`；文件中无冲突标记残留，7 个定向测试名称已核对存在。没有把未在本机实际运行的验证写成通过结论。全仓 `cargo fmt --all -- --check` 仍会报出大量存量格式差异，本轮没有用其失败结果判定代码错误。

项目主本地重验顺序仍为：7 个定向测试 → `web_search` 组 → core 全量 → `node --test apps/codex-plus-manager/src/web-search-settings.test.ts` → release 构建。`pr-body-websearch-hardening-20261206.md` 的测试证据占位保持不动，待本地实际执行后再填写。

### 修复轮二

错误：`error[E0596]: cannot borrow 'response' as mutable, as it is not declared as mutable`（`crates/codex-plus-core/src/launcher.rs:6340`，编译原文中的源行）。
改法：`response_error_summary` 中的绑定改为 `let Some(mut response) = self.response.take()`，不改其他逻辑、行为语义或测试。

### 修复轮三

项目主在本地用 `cargo test -p codex-plus-core --lib web_search` 得到 47 个通过、4 个失败。本轮只定位并修复已列出的行为问题，未放宽、删除或改名任何测试断言；代码/测试修复提交与文档提交分开。

代码提交：`24207444 fix(web-search): repair followup retry fallback state`。

#### 逐条根因与改法

1. `web_search_transient_followup_retry_can_continue_searching` 的 `response.completed` 数量为 2。

   根因：首轮 Chat SSE 已在 `[DONE]` 处把 converter 的 `state.completed` 置为 true。瞬时 503 原样重试成功后，新二段响应经 `resume_after_web_search` 续接，但没有重置这个游标；二段 `[DONE]` 在 `finalize_into` 里直接跳过，最后 `finish()` 又完成一次。重试没有额外执行搜索轮次，多出的是二段结束事件。

   改法：`crates/codex-plus-core/src/protocol_proxy.rs` 的 `ChatSseToResponsesConverter::resume_after_web_search` 在开始新响应段时重置 `self.state.completed = false`，与已有的 `saw_done = false`、文本和工具状态重置保持同一生命周期。搜索计数、重试次数和轮次上限均未改变。

2. `web_search_summary_fallback_marks_completed_answer` 的 `codex_plus_web_search.answer_source` 为 0（JSON `Number(0)`，即查询路径不存在）。

   根因：`append_response_metadata` 对两个 metadata 对象使用 `existing.extend(additional)`，属于浅合并。附加对象中的同名键会整体覆盖原值，嵌套键无法合并；已有的 `final_response_metadata_merges_without_changing_answer_text` 要求客户端 `metadata.client` 保留并附加 `codex_plus_web_search.answer_source`，浅合并不满足这一约定，导致 completed response 中找不到回退标记。

   改法：`append_response_metadata` 保留原来的非对象边界处理，通过 `merge_json_object` 递归合并对象。标量、数组和类型不同时仍由附加值覆盖；对象值逐层合并。最终正常 completed response 的路径为 `response.completed.response.metadata.codex_plus_web_search.answer_source = "summary_fallback"`，客户端原有 metadata 保留，答案正文不修改。

3. `web_search_followup_and_summary_failure_returns_failed_search_results` 的 failed 响应缺少 `router queue wait limit reached`。

   实现根因与改法：瞬时错误第一次 503 后，重试结果再次失败时，原实现会再次读取同一个已经消费的 `UpstreamProxyResponse`，在不计 `stream_prefix` 的路径上得到空摘要或二次读取错误，覆盖首次摘要，也可能补上“重试后”改写首次上游正文。复核时还发现：本单把原始失败对象的 `summary` 置空，等待后续再读；而 fixture 的上游响应已经完成预读，`take_response()` 不能从缓存 body 中取到错误正文。`WebSearchFollowupFailure.summary` 改为 `Option<String>` 缓存，首次摘要只读取一次，包括读取失败；后续 retry → summary fallback 复用缓存，不再消费同一个响应。摘要读取从 `take_response()` 改为抽象层的 `UpstreamProxyResponse::read_body()`，优先读取包装中的预读 body 与 `stream_prefix`，仅在无缓冲时消费原始响应；`read_limited_upstream_body` 仍用于需要按既有 body 上限直接校验的流路径。重试后失败时，最终 failed 摘要保留缓存，总结通知仍根据最终失败类型说明这是上游传输问题。首次与重试的 503 状态都保留时，沿用既定的有界摘要组合形式。

   测试 fixture 与断言存在待决冲突：本测试唯一的模型 mock 返回 `{"error":{"message":"summary unreachable"}}` 的 503；而断言要求最终 failed 正文包含 `router queue wait limit reached`。该测试基线 `22f2ab0a` 的上游 mock 文案就是 `router queue wait limit reached`，新增带标记总结回退用例也使用相同队列错误；复核时其他重试 fixture 也使用队列错误。`upstream_error_message` 只从实际 HTTP body 提取消息，所以在本 fixture 下实现重建不出未由上游返回的关键句。测试还同时断言第三次总结请求包含固定提示 `upstream transport failure`，该固定提示在 `WebSearchFollowupNotice::UpstreamFailed::reminder_text()` 中，不是 failed 响应的错误正文来源。

   本轮没有修改 mock 或断言，也没有为过测试把固定提示文本拼进用户失败的搜索错误。此处需要项目主裁决：若意图是让最终 failed 延续上游真实错误，回复到 `summary unreachable` 与之不匹配；若意图是复现路由队列事故，应将本测试 mock 文案恢复为 `router queue wait limit reached`，但不属于实现修复可自行改变的测试口径。因此本条本地定向测试仍会因 fixture 与断言不一致失败，直到裁决落地。

4. `web_search_retry_incomplete_stream_fails_without_summary` 报 `web search stream failed: Some("二段响应缺少完成事件")`。

   根因：与第 1 条相同。重试取得 HTTP 200 后，二段流缺少 `[DONE]`，但 `resume_after_web_search` 没有清掉首轮 `state.completed`，`converter.saw_done()` 读取到的是首轮完成状态，未走二段不完整失败的出口。

   改法：第 1 条的 `resume_after_web_search` 状态重置同时覆盖此路径。现在重试二段必须自身收到 `[DONE]` 才通过，否则保留已收到正文，发送 `stream_incomplete` 的 `response.failed`，且不再请求总结。

#### 静态检查与本地遗留

- `git diff --check`：通过。
- `launcher.rs`、`protocol_proxy.rs` 中冲突标记扫描：无残留。
- 两份改动 Rust 文件通过 `rustfmt --edition 2024 --emit stdout` 静态解析；未修改完整文件格式。
- 核对 4 个定向测试及既有相关测试名称和断言未弱化、未删除、未改名。
- 按工作站分工未运行 `cargo test`、cargo 构建或启动本地应用；结论不以未实际执行的测试结果为通过。

#### 待决问题

**已裁决（修复轮四）**：项目主裁决恢复本测试的基线 mock 文案；实际基线与报告所述口径不一致的差异见「修复轮四（测试口径裁决）」，该待决问题仍未实际结案。

`web_search_followup_and_summary_failure_returns_failed_search_results` 的模型 503 mock 文案（`summary unreachable`）与对 `router queue wait limit reached` 的断言矛盾。建议项目主裁决是修正 fixture 还是调整这项错误正文口径；本轮没有自行改测试或实现文案来消除这种矛盾。除该 fixture/断言冲突外，其余 3 条失败均已有对应修复，四条的本地定向复验仍待项目主执行。

## 修复轮四（测试口径裁决）

项目主裁决：恢复 `web_search_followup_and_summary_failure_returns_failed_search_results` 的上游 mock 文案为基线口径；断言与实现均不修改。实施时以任务单背景所述、被预期用于恢复的队列文案 `router queue wait limit reached` 作为目标，并在下方记录其与任务指定 `22f2ab0a` 实际内容的冲突。

### 实际出处与复核

- 任务指定的基线提交 `22f2ab0a` 的 `crates/codex-plus-core/src/launcher.rs:13118-13119` 实际为 `ResponseTemplate::new(503).set_body_json(serde_json::json!({ "error": { "message": "summary unreachable" } }))`，即 HTTP 503、`error.message` 单字段 JSON，文案是 `summary unreachable`，不是任务单背景所述队列文案。
- 队列 mock `ResponseTemplate::new(503).set_body_json(serde_json::json!({ "error": { "message": "router queue wait limit reached" } }))` 的引入点是更早的 `0742c1c1`（`crates/codex-plus-core/src/launcher.rs:12726-12727`）；任务所述“基线中该测试 mock 本就是队列错误”与 `22f2ab0a` 的实际内容不符。
- 现行 `launcher.rs:13116-13117` 已改为 HTTP 503、`error.message` 单字段 JSON，文案 `router queue wait limit reached`，与上述更早的队列版本逐字一致，但与任务指定基线 `22f2ab0a` 的 `summary unreachable` 不一致。不能同时满足“恢复 `22f2ab0a` 原文”和“恢复任务单所述队列文案”。
- 本次测试提交仅改动该 fixture 的错误文案；断言和实现均无改动，测试提交的静态 diff 为 `1 file changed, 1 insertion(+), 1 deletion(-)`。

### 待决问题

任务单指定基线与背景事实冲突：若按“以 `22f2ab0a` 逐字恢复”的字面要求，应恢复为 `summary unreachable`；若按项目主裁决所描述的“基线队列文案”，则应为当前修改的 `router queue wait limit reached`。`22f2ab0a` 的断言要求最终响应包含队列文案，恢复 `summary unreachable` 后仍会存在 fixture 与断言不一致的静态疑点，需项目主明确最终基线口径后才能将修复轮三待决问题结案。本轮未改断言或实现。

### 静态检查与本地遗留

- `git diff --check`：通过。
- 全仓冲突标记扫描：无残留。
- `launcher.rs` 通过 `rustfmt --edition 2024 --emit stdout` 静态解析。
- 按工作站分工未运行 `cargo test`、cargo 构建或启动本地应用；定向测试与全量回归仍待项目主在本地执行。

## PR 材料

上游 PR 标题与正文草案：`pr-body-websearch-hardening-20261206.md`，路径已在上述文档提交和后续文档修订提交中。

本单未创建 PR，也未调用 `gh pr create`。PR 计划在项目主本地验证通过后另行创建；文档提交与代码提交独立，便于向上游提 PR 时只摘取代码改动。
