# feat(web-search): add multi-round server-side web search for Chat Completions

## 背景

Codex 的原生 `web_search` 依赖 Responses 上游执行。经由 Chat Completions 中转时，这条能力通常不可用。本 PR 将整套 Web Search 编排带入 Chat Completions 代理，并在上游短暂拥堵或拒绝时保留可诊断、可识别、可重试的结束语义。

本 PR 相对于 upstream `main` 的 v2.9.7 基线 `57508abc521cdbe0049119ac66aee357610624c0`。以下先说明整套功能，再单列本轮三条加固，便于按模块与文件审阅。

## 整套 Web Search 相对 upstream main

### 功能范围

- **服务端 Web Search（opt-in）**：默认关闭；仅对声明原生 `web_search` 的 Chat Completions 编排开启。Responses 原生搜索仍由上游执行。
- **Exa 搜索接入**：作为默认 provider，调用 Exa Search API，读取标题、URL 与内容片段；同时保留 Tavily 支持。
- **多轮搜索编排**：模型发起搜索后执行 provider，将结果作为 Chat `tool` 消息回填，再发起保留 `web_search` 工具的 followup。模型可继续搜索，也可直接作答。
- **`webSearch.maxRounds`**：限制单次用户请求内实际执行的搜索轮数，默认 3，范围 1-10；达到上限后移除搜索工具并要求模型基于已有结果收尾。上限命中属于正常降级，不会把整轮响应误标为 failed。
- **两级回退**：followup 不可用后发起一次移除工具的模型总结请求；总结成功则返回模型答案，总结失败则保留已取得的结果摘要并以 `response.failed` / `web_search_summary_unavailable` 显式结束，避免静默 `response.completed`。
- **历史与工具兼容**：已执行结果使用紧凑摘要回填，不把全文内容塞回历史；支持单轮多次查询、部分查询失败，以及搜索工具和客户端工具同轮出现时按原工具类型收敛。
- **诊断**：增加 `web_search.*` 事件，覆盖 provider 请求与状态、调用轮次、followup、总结、降级和跨轮 usage。不输出凭据、请求头或完整请求体。
- **本轮三条加固**：瞬时错误重试一次、总结回退答案可识别、永久 4xx 快速失败。

### 按模块审阅

| 文件 | 改动范围 |
| --- | --- |
| `crates/codex-plus-core/src/web_search.rs` | 新增 Web Search 核心模块：查询参数解析、Exa/Tavily HTTP 调用与结果解析、多查询并发及部分失败聚合、紧凑结果摘要、结构化 tool 输出、followup 请求构建、轮次提示、provider 与调用诊断。 |
| `crates/codex-plus-core/src/launcher.rs` | 新增 Chat Completions 流式 Web Search 编排：首轮识别搜索调用、执行 provider、多轮 followup、Search SSE keepalive、usage 汇总、provider/轮次上限降级、无工具总结回退、显式失败；本轮加入错误分类、瞬时重试、总结标记与永久错误快速失败。 |
| `crates/codex-plus-core/src/protocol_proxy.rs` | Web Search tool 投影、Responses/Chat 工具往返、保持原生 `web_search` 调用类型、客户端工具配对与收敛、Web Search followup 发送、相关协议转换；本轮增加最终 completed response metadata 合并，并阻止已经失败的流继续追加文本。 |
| `crates/codex-plus-core/src/settings.rs` | 新增默认关闭的 `WebSearchSettings` 与 provider 设置；保存和 patch 合并时规范化字符串、结果数量、超时及 `maxRounds`；保持旧设置可反序列化。 |
| `crates/codex-plus-core/src/diagnostic_log.rs` | 为确定性测试增加最近诊断事件的内存快照；不改变现有文件诊断日志格式。 |
| `crates/codex-plus-core/src/lib.rs` | 导出 `web_search` 模块。 |
| `apps/codex-plus-manager/src/ExtensionsPage.tsx` | 扩展页 Web Search 设置：启用开关、Exa/Tavily provider、API Key/环境变量、结果数量、最大轮数、超时与校验提示。该文件相对 v2.9.7 同时含有非 Web Search 的扩展页调整。 |
| `apps/codex-plus-manager/src/web-search-settings.ts` | 前端设置类型、默认值、归一化、范围限制及 API Key/环境变量校验。 |
| `apps/codex-plus-manager/src/web-search-settings.test.ts` | `maxRounds` 默认值、合法值保留及范围限制测试。 |
| `apps/codex-plus-manager/src/app-shared.tsx` | 默认设置与反序列化归一化接入 Web Search；校验错误转换成用户提示。 |
| `apps/codex-plus-manager/src/app-types.ts` | `BackendSettings` 增加 `webSearch`。 |
| `apps/codex-plus-manager/src/App.tsx` | 手动保存、设置值保存和自动保存前统一校验 Web Search 配置。 |
| `apps/codex-plus-manager/src/i18n-en.ts` | Web Search 设置及校验文案的英文翻译。 |
| `apps/codex-plus-manager/src-tauri/src/commands.rs` | 相对 v2.9.7 的差异是非 Web Search 的跨平台条件编译修正；Web Search 设置通过既有设置保存命令透传，不依赖额外后端命令。 |

`App.tsx`、`ExtensionsPage.tsx` 和 `protocol_proxy.rs` 也承载其他功能，不能把文件级差异整体当作 Web Search。上游审阅应以本 PR 提取出的提交差异为准，按上述功能范围筛选，不整文件搬运无关改动。

仓库在 v2.9.7 后合并过其他 upstream 变更及修复，Web Search 历史提交里也有合并冲突修复。拟提交上游的分支应在最终创建 PR 前从当时 upstream `main` 重建并提取功能差异，不能直接推送包含其他无关合并历史的整条 fork 分支。

## 本轮三条加固

### 1. followup 瞬时失败重试一次

**问题**

真实运行中，中转站返回 HTTP 503，正文为路由队列等满 15 秒被拒：

```text
router policy class "default" queue max_wait_ms limit reached (current=15000, limit=15000)
```

这是瞬时拥堵，但原流程首次失败就进入总结回退；总结请求经常很快恢复，导致原本可由模型继续搜索的轮次被提前结束。

**行为变化**

- HTTP 429、HTTP 500-599、网络发送失败、等待响应头超时归为瞬时错误。
- 瞬时错误固定等待 5 秒，使用同一个 Value 请求体原样重试一次。
- 重试请求保留 `web_search` 工具，不消耗 `webSearch.maxRounds`。
- 重试成功回到正常多轮编排；重试仍失败才进入总结回退。
- 重试后若变为永久 4xx，则以永久错误快速失败。
- 只重试 followup，不重试总结，不增加第二次重试，不做指数退避。
- 重试取得 2xx 响应头后，继续消费 SSE 并检查结束事件；`succeeded=true` 不代表整条流已完成。

**诊断**

- `web_search.followup_retry_decision`：记录 `stage`、`searchRound`、`attempt`、`statusCode`、`errorKind`、`errorClass`、`retry`、`delaySeconds`、`message`。
- `web_search.followup_retry_result`：记录重试的轮次、状态码、错误分类与 `succeeded`。
- `message` 最多 1024 个字符；不记录请求头、API Key 或完整请求体。

**对应测试**

- `web_search_transient_followup_retry_can_continue_searching`
- `web_search_followup_and_summary_failure_returns_failed_search_results`
- `web_search_retry_incomplete_stream_fails_without_summary`

### 2. 总结回退答案可识别

**问题**

总结回退成功时，客户端看到的是普通 completed 答案，无法区分模型正常读取搜索结果后作答，还是由于 followup 失败而根据摘要补答。这会影响诊断、前端标识和后续行为扩展。

**行为变化**

仅当最终 followup 失败后总结成功并正常结束时，在 SSE `response.completed` 的 response 上附加：

```json
{
  "metadata": {
    "codex_plus_web_search": {
      "answer_source": "summary_fallback"
    }
  }
}
```

机器可读路径为：

```text
response.completed.response.metadata.codex_plus_web_search.answer_source
```

- 答案正文不改变。
- 原客户端 metadata 保留；扩展 metadata 与普通对象合并。
- 原 metadata 不是对象时，使用 `codexPlusOriginalMetadata` 保存原值，使用 `codexPlus` 保存扩展。
- 旧客户端忽略 metadata 时行为与原来一致。
- 正常 followup、轮次上限收尾和 `response.failed` 不带该 completed 标记。

**诊断**

- `web_search.summary_fallback_answer`：`stage="summary"`、`searchRound`、`answerSource="summary_fallback"`。

**对应测试**

- `web_search_transient_followup_retry_can_continue_searching`（正常答案不得带标记）
- `web_search_summary_fallback_marks_completed_answer`（503 → 重试 503 → 总结成功，completed 带标记）
- `web_search_round_limit_degrades_to_completed_response`（轮次上限收尾不得带标记）
- `final_response_metadata_merges_without_changing_answer_text`

### 3. 永久错误快速失败

**问题**

HTTP 4xx（429 除外）通常不会是数秒内自行恢复的队列问题。再发几乎同载荷的总结请求通常只会增加等待和调用，最后仍旧失败。

**行为变化**

- 其他 HTTP 4xx 不等待、不重试、不发总结。
- 保留已有 `_web_search_results`，直接发送 `response.failed`。
- 错误类型仍为 `web_search_summary_unavailable`。
- 错误正文包含 HTTP 状态码和最多 1024 字符的上游摘要，并注明已因永久错误跳过总结。
- 首次瞬时、重试变永久时，错误正文说明“重试后仍为永久错误”。
- HTTP 3xx 不纳入快速失败，也不重试；仍由后续响应路径处理。

**诊断**

- `web_search.followup_fast_fail`：记录 `stage`、`searchRound`、`statusCode`、`errorKind`、有界 `message`、`summarySkipped="permanent_error"`。

**对应测试**

- `web_search_permanent_followup_failure_skips_summary`

## 回归覆盖

本轮改动保持以下既有链路的事件和错误类型断言：

- followup 与总结都失败时仍为 `response.failed` / `web_search_summary_unavailable`
- 首次 followup 失败、重试仍失败、总结成功时仍为 `response.completed`，完整流式路径带 `summary_fallback` 标记
- provider 失败后模型解释仍为 `response.completed`
- 轮次上限收尾仍为 `response.completed`
- 多轮搜索、单轮多个搜索、混合客户端工具与搜索后返回客户端工具

本轮实际代码改动仅：

- `crates/codex-plus-core/src/launcher.rs`
- `crates/codex-plus-core/src/protocol_proxy.rs`

上述“整套 Web Search”增量中的其他文件来自本功能在此之前已有的实现提交。报告与 PR 草案应在上游 PR 中单独管理，不计入拟合并的代码范围。

## 测试证据

本地验证结果待项目主执行后补全。

`web_search_summary_fallback_marks_completed_answer` 覆盖“首次 503、重试仍失败、总结成功且带 fallback 标记”的完整流式路径；`final_response_metadata_merges_without_changing_answer_text` 继续覆盖 metadata 合并和答案正文不变。以下结果均需由项目主在本地实际执行后填写，本单未编造测试通过数据。

建议先在项目主本地执行：

```sh
cargo test -p codex-plus-core --lib web_search_transient_followup_retry_can_continue_searching -- --exact
cargo test -p codex-plus-core --lib web_search_summary_fallback_marks_completed_answer -- --exact
cargo test -p codex-plus-core --lib web_search_followup_and_summary_failure_returns_failed_search_results -- --exact
cargo test -p codex-plus-core --lib web_search_permanent_followup_failure_skips_summary -- --exact
cargo test -p codex-plus-core --lib web_search_retry_incomplete_stream_fails_without_summary -- --exact
cargo test -p codex-plus-core --lib final_response_metadata_merges_without_changing_answer_text -- --exact
cargo test -p codex-plus-core --lib web_search_round_limit_degrades_to_completed_response -- --exact
cargo test -p codex-plus-core
```

再构建管理器并启动固定本地实例做实际复测：

```sh
cargo build --release -p codex-plus-manager
node scripts/relaunch-local.mjs
```
