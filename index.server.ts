import type { PluginServerContext } from "@getpaseo/plugin/server";

/**
 * 目前没有服务端贡献：计划模式只能由已存在的 pi 会话接收 `/plan start` / `/plan exit`，
 * 三个新建时机实测全部不可用（0.20.2 + @narumitw/pi-plan-mode 0.60.3）：
 *
 * - `agent.create.after`（通知型，与首条消息并发）：命令先到 → 首条消息被吞，回合根本没跑；
 *   消息先到 → 扩展拒绝 `Cannot start Plan mode while an agent run is active`，静默不生效。
 * - `agent.open.before`（等待型，fire-and-forget）：投递时报 `Agent not found: <id>`，
 *   此刻 daemon 还没登记该 agent，plan 完全没生效。
 * - `agent.create.before`（等待型）：agent 还不存在，没有收件人。
 *
 * 要让新会话从第一条消息起就只读，可靠做法只有把 `/plan ` 并进首条消息，
 * 或者让扩展支持「启动即 plan」（例如读 `PI_PLAN_MODE` 环境变量，Paseo 侧可用
 * `agent.open.before` 注入 launch-only 的 env 配合）。
 */
export default function contribute(_server: PluginServerContext) {
  return () => {};
}
