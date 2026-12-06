# Web Search 总结失败处理报告

日期：2026-12-06  
基线：`codex/merge-upstream-20261206` 尖端 `c2a3eb19`  
工作分支：`codex/websearch-summary-fail-20261206`

## 调查结论

新版仍存在“搜索后的 followup 与总结请求都失败，但最终发送
`response.completed`”的问题，属于需要移植修复的情况。

流式 Web Search 的编排入口是
`crates/codex-plus-core/src/launcher.rs` 中的
`forward_web_search_protocol_proxy_stream`。followup 发送失败或返回非 2xx
时，它调用 `finish_web_search_with_model_summary`。该函数在总结请求构造失败、
网络发送失败、非 2xx、错误响应读取失败、成功响应读取失败、解析失败、总结工具
调用无效、总结仍要求搜索或空总结时，统一调用
`complete_web_search_with_results`。修改前该函数先通过
`push_web_search_results` 写出 `_web_search_results` reasoning 项，再调用
`converter.finish()` 发出 `response.completed`，没有 `response.failed`。

证据还来自修改前测试
`web_search_followup_error_returns_completed_search_results`：它把 followup
和总结都模拟为 HTTP 500，并明确断言响应包含
`event: response.completed`、不包含 `event: response.failed`。因此这不是客户端
丢失事件，而是新版代理仍主动选择静默完成。

## 处理方式

已按需求移植，并适配新版两级降级结构：

- `complete_web_search_with_results` 改为 `fail_web_search_with_results`。
- 失败时仍先写已取得的 `_web_search_results` reasoning 项，再调用
  `converter.fail(message, Some("web_search_summary_unavailable".to_string()))`。
- 总结请求的所有失败出口均传入具体、可重试的错误正文，统一收敛到上述失败出口。
- 非 2xx 的用户错误包含 HTTP 状态码和现有的
  `protocol_proxy::upstream_error_message` 有界摘要。
- 未新增请求头、API key 或完整上游请求体的日志输出。
- followup 成功、总结成功、provider 失败后模型成功解释、轮数上限后模型成功收尾
  的路径仍保持 `response.completed`。

## 改动文件

- `crates/codex-plus-core/src/launcher.rs`
- `websearch-summary-fail-report.md`

## 回归测试

- `web_search_followup_and_summary_failure_returns_failed_search_results`
  （由原静默完成用例改名并更新）：followup 和总结均返回 HTTP 503，断言最终
  `response.failed`、错误类型 `web_search_summary_unavailable`、不出现
  `response.completed`、搜索摘要仍可见，错误正文包含 `HTTP 503` 与
  `router queue wait limit reached`，且上游收到两次请求。
- `web_search_followup_error_asks_model_for_summary`（既有对照）：第一次
  followup 失败、第二次总结成功，断言模型总结可见、最终
  `response.completed`、没有 `response.failed`。

下列既有流式用例已静态核对，成功路径及降级工具的结束语义未被本次修改：

- `web_search_provider_failure_degrades_to_completed_response`
- `web_search_round_limit_degrades_to_completed_response`
- `web_search_live_stream_executes_sequential_rounds`
- `web_search_live_stream_mixed_tools_returns_client_tool_and_results`
- `web_search_live_stream_returns_client_tool_after_search_with_results`

这些用例分别覆盖 provider 失败后模型成功解释、轮数上限后模型成功收尾、多轮搜索、
搜索与客户端工具同轮混合，以及搜索后返回客户端工具；它们的链路不经过总结不可用
的新失败出口，原有 `response.completed` 或事件顺序断言保持不变。

## 静态检查

- `git diff --check`：通过。
- 全仓冲突标记扫描：无残留。
- 按要求本机未运行 cargo 构建或测试；本地验证由项目主在主仓库执行。

## 本地验证命令

```sh
cargo test -p codex-plus-core --lib web_search_followup_and_summary_failure_returns_failed_search_results -- --exact
cargo test -p codex-plus-core --lib web_search_followup_error_asks_model_for_summary -- --exact
cargo test -p codex-plus-core --lib web_search
cargo test -p codex-plus-core
cargo build --release -p codex-plus-manager
node scripts/relaunch-local.mjs
```

最后一条会重新构建前端与 release 管理器，使用固定 bundle 启动本地实例，供实际复测。
