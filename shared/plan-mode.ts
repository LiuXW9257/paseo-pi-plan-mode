/**
 * Plan mode 的状态与命令约定。
 *
 * Paseo 的 pi provider 不暴露 modes（getAvailableModes 返回空、setMode 直接抛错），
 * 所以「计划模式」不是 Paseo 的 mode，而是 pi 会话里的一个开关：由已安装的
 * @narumitw/pi-plan-mode 扩展提供，通过 `/plan start` / `/plan exit` 两条命令切换。
 * 本插件只负责把这两条命令投递到正确的 pi 会话，并把选择记在 metadata 上。
 */

export type PlanMode = "default" | "plan";

/** Agent metadata 键，都由本插件独占；Paseo 从不读 metadata。 */
export const MODE_KEY = "piPlanMode.mode";
/** 该 composer 对应的 agent id：composer item 拿不到 agentId，靠这个键反查一次后缓存。 */
export const SELF_KEY = "piPlanMode.self";
/** 反查 agent id 时写入的临时标记。 */
export const PENDING_KEY = "piPlanMode.pending";

export const PLAN_COMMAND: Record<PlanMode, string> = {
  plan: "/plan start",
  default: "/plan exit",
};

/**
 * 扩展在切换后发的 ui.notify 文案（见 pi-plan-mode 的 src/plan-mode.ts）。
 * 用来核对「真实状态」，因为 pill 上的值本身只是我们的记录。
 */
export const PLAN_ON_NOTICES = ["Plan mode enabled", "Plan mode is already active"];
export const PLAN_OFF_NOTICES = [
  "Plan mode disabled",
  "Saved plan cleared.",
  "Active implementation plan cleared.",
  "Plan mode is not active",
];

export function readMode(metadata: Readonly<Record<string, unknown>>): PlanMode {
  return metadata[MODE_KEY] === "plan" ? "plan" : "default";
}

/** 从一条时间线通知里判断它代表哪种状态；无关的通知返回 null。 */
export function noticeToMode(message: string): PlanMode | null {
  const text = message.trim();
  if (PLAN_ON_NOTICES.some((prefix) => text.startsWith(prefix))) {
    return "plan";
  }
  if (PLAN_OFF_NOTICES.some((prefix) => text.startsWith(prefix))) {
    return "default";
  }
  return null;
}

export const PLAN_MODE_OPTIONS: readonly { value: PlanMode; label: string; description: string }[] = [
  { value: "default", label: "Default", description: "正常读写文件" },
  { value: "plan", label: "Plan mode", description: "只读规划，不修改文件" },
];