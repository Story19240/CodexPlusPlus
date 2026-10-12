export type ManagerNavigationIntent = {
  page: "settings" | "enhance" | "pluginMarket" | "weixin";
  /**
   * 旧版悬浮球 / 内置 Codex++ 设置页发出的分节（stepwise / dictation / webSearch）。
   *
   * 内置增强现在在 Codex 自己的 Codex++ 设置页里编辑，管理器的「Codex 增强」页只保留总开关
   * 与独立模式补丁，不再按分节展示服务配置。
   */
  section?: string;
};

export function managerNavigationDestination(intent: ManagerNavigationIntent): {
  route: "settings" | "enhance" | "pluginMarket" | "weixin";
} {
  if (intent.page === "pluginMarket") return { route: "pluginMarket" };
  // Codex 里「微信连接」页的「在 Codex++ 管理工具里打开更多设置」。
  if (intent.page === "weixin") return { route: "weixin" };
  // 旧版悬浮球发出的 settings + section 仍落到增强页（那里提示服务配置在 Codex 里改）。
  return { route: intent.section ? "enhance" : intent.page };
}
