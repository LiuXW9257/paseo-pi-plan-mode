import type {
  AgentRef,
  PluginClientContext,
  PluginComposer,
  PluginComposerItemProps,
} from "@getpaseo/plugin/client";
import { getPaseoClient, useAgent, useAgents, useComposer } from "@getpaseo/plugin/client";
import { Select } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  MODE_KEY,
  PENDING_KEY,
  PLAN_COMMAND,
  PLAN_MODE_OPTIONS,
  SELF_KEY,
  noticeToMode,
  readMode,
  type PlanMode,
} from "./shared/plan-mode";

type PaseoApi = ReturnType<typeof getPaseoClient>;

/** 反查 agent id 的超时：没命中就放弃，别把临时标记留在 metadata 里。 */
const LOOKUP_TIMEOUT_MS = 5000;
/** 发完命令后等扩展把通知写进时间线：单次轮询间隔与总时长。 */
const SETTLE_POLL_MS = 1500;
const SETTLE_TIMEOUT_MS = 25000;

interface PlanState {
  mode: PlanMode;
  /** 换成 seq 或下标都可以，只用来判断「有没有出现新通知」。 */
  marker: number;
}

/**
 * refetch 的载荷是 entries[]，每条形如 { provider, item, timestamp, seqStart, seqEnd }；
 * 时间线条目本身在 entry.item 里。
 */
interface TimelineEntryLike {
  item?: { type?: string; message?: unknown };
  seqStart?: number;
  seqEnd?: number;
}

/**
 * 确认这个 pi 会话真的加载了计划模式扩展。
 *
 * 别的机器上不一定装了 @narumitw/pi-plan-mode；没有它的时候凡事都得藏着，
 * 否则 /plan start 会被当成普通提示词发给模型，反而更糟。
 */
async function hasPlanCommand(api: PaseoApi, agentId: string): Promise<boolean> {
  try {
    const result = (await api.agents.ref(agentId).commands()) as unknown as {
      commands?: readonly { name?: string }[];
      error?: string;
    };
    if (result.error) {
      return false;
    }
    return (result.commands ?? []).some((command) => command.name === "plan");
  } catch {
    return false;
  }
}

async function deliver(api: PaseoApi, agentId: string, mode: PlanMode): Promise<void> {
  await api.agents.ref(agentId).send(PLAN_COMMAND[mode]);
}

/**
 * 读回计划模式的真实状态：时间线里最后一条「计划模式」通知代表的那个状态。
 *
 * 扩展是唯一权威——它会在进入/退出时发 ui.notify，出场顺序就是真实顺序。
 */
async function readPlanState(api: PaseoApi, agentId: string): Promise<PlanState | null> {
  const payload = (await api.agents.ref(agentId).timeline.refetch({
    direction: "tail",
    limit: 80,
  })) as unknown as { entries?: readonly TimelineEntryLike[] };
  const entries = payload.entries ?? [];
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    const item = entry?.item;
    if (item?.type !== "notification" || typeof item.message !== "string") {
      continue;
    }
    const mode = noticeToMode(item.message);
    if (mode) {
      return { mode, marker: entry.seqEnd ?? entry.seqStart ?? index };
    }
  }
  return null;
}

async function writeMode(composer: PluginComposer, mode: PlanMode): Promise<void> {
  if (readMode(composer.agent.metadata as Record<string, unknown>) === mode) {
    return;
  }
  try {
    await composer.setMetadata({ [MODE_KEY]: mode });
  } catch {
    // 写不进去就保持现状，下一次切换会再校准。
  }
}

/**
 * 切换后等真实结果。
 *
 * 关键：命令「发出去」不等于「生效」——扩展在回合进行中会拒绝切换
 * （只发一条 warning，不发状态通知），而且命令可能排在回合后面才执行。
 * 所以这里盯着时间线：出现新通知就以它为准；等满超时仍无新通知，
 * 就说明这次切换被拒了，回到切换前的状态，绝不保留乐观值。
 */
async function settleAfterSwitch(
  api: PaseoApi,
  agentId: string,
  composer: PluginComposer,
  baseline: PlanState | null | undefined,
): Promise<void> {
  // baseline 为 undefined 表示切换前就读不到时间线：那就什么都不猜，保留乐观值。
  if (baseline === undefined) {
    return;
  }
  const startedAt = Date.now();
  let readAny = false;
  while (Date.now() - startedAt < SETTLE_TIMEOUT_MS) {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_POLL_MS));
    let current: PlanState | null;
    try {
      current = await readPlanState(api, agentId);
    } catch {
      continue;
    }
    readAny = true;
    if (current && current.marker !== baseline?.marker) {
      await writeMode(composer, current.mode);
      return;
    }
  }
  if (!readAny) {
    return;
  }
  // 时间线读得到、但等满窗口没有新通知：这次切换被扩展拒了，回到切换前的状态。
  await writeMode(composer, baseline?.mode ?? "default");
}

function AgentProbe({
  agentRef,
  nonce,
  onFound,
}: {
  agentRef: AgentRef;
  nonce: string;
  onFound(agentId: string): void;
}) {
  const agent = useAgent(agentRef);
  useEffect(() => {
    if (agent && (agent.metadata as Record<string, unknown>)[PENDING_KEY] === nonce) {
      onFound(agent.id);
    }
  }, [agent, nonce, onFound]);
  return null;
}

/**
 * 找到「刚写下 nonce 的这个 agent」。
 * composer item 拿不到 agentId，只能靠 metadata 做一次握手：
 * 写入 nonce，再在 agent 快照里认出唯一命中它的那个。
 */
function AgentFinder({ nonce, onFound }: { nonce: string; onFound(agentId: string): void }) {
  const refs = useAgents();
  return (
    <>
      {refs.map((agentRef) => (
        <AgentProbe key={agentRef.key} agentRef={agentRef} nonce={nonce} onFound={onFound} />
      ))}
    </>
  );
}

function PlanModeControl(props: PluginComposerItemProps) {
  const composer = useComposer();
  const api = useMemo(() => getPaseoClient(props.host.id), [props.host.id]);
  const [lookup, setLookup] = useState<{ nonce: string; mode: PlanMode } | null>(null);
  const [pendingMode, setPendingMode] = useState<PlanMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState<boolean | null>(null);
  const settling = useRef(false);

  const storedMode = readMode(composer.agent.metadata as Record<string, unknown>);
  // 等结果期间先显示目标值，落定后由 settleAfterSwitch 决定最终显示。
  const mode = pendingMode ?? storedMode;
  const isAgent = composer.context === "agent";
  const selfId = composer.agent.metadata[SELF_KEY];
  const knownAgentId = typeof selfId === "string" ? selfId : null;

  // 没有该扩展就不显示开关：别的机器上不一定装了 @narumitw/pi-plan-mode。
  useEffect(() => {
    if (!isAgent || !knownAgentId || available !== null) {
      return;
    }
    void (async () => {
      setAvailable(await hasPlanCommand(api, knownAgentId));
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAgent, knownAgentId, available, api]);

  // 挂载时校准一次：插件装上之前就已经在计划模式里的会话，靠这一步跟上真实状态。
  useEffect(() => {
    if (!isAgent || !knownAgentId) {
      return;
    }
    void (async () => {
      try {
        const state = await readPlanState(api, knownAgentId);
        if (state) {
          await writeMode(composer, state.mode);
        }
      } catch {
        // 校准失败不影响开关本身。
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAgent, knownAgentId, api]);

  const finish = useCallback(
    async (agentId: string, next: PlanMode) => {
      if (settling.current) {
        return;
      }
      settling.current = true;
      setLookup(null);
      setPendingMode(next);
      setBusy(true);
      try {
        if (!(await hasPlanCommand(api, agentId))) {
          setAvailable(false);
          return;
        }
        let baseline: PlanState | null | undefined;
        try {
          baseline = await readPlanState(api, agentId);
        } catch {
          baseline = undefined;
        }
        await deliver(api, agentId, next);
        await composer.setMetadata({ [SELF_KEY]: agentId, [PENDING_KEY]: null });
        await settleAfterSwitch(api, agentId, composer, baseline);
      } catch {
        // 投递失败：回到切换前的值。
        await writeMode(composer, readMode(composer.agent.metadata as Record<string, unknown>));
      } finally {
        setPendingMode(null);
        setBusy(false);
        settling.current = false;
      }
    },
    [api, composer],
  );

  const change = useCallback(
    async (next: PlanMode) => {
      if (next === mode || busy || settling.current) {
        return;
      }
      setBusy(true);
      if (!isAgent) {
        // 新建 / 草稿 composer：此刻还没有 pi 会话可以投递（详见 index.server.ts）。
        try {
          await composer.setMetadata({ [MODE_KEY]: next });
        } finally {
          setBusy(false);
        }
        return;
      }
      if (knownAgentId) {
        await finish(knownAgentId, next);
        return;
      }
      // 第一次切换：先握手拿到 agent id。
      const nonce = `p${Date.now()}${Math.random().toString(36).slice(2, 8)}`;
      setLookup({ nonce, mode: next });
      setBusy(false);
      await composer.setMetadata({ [PENDING_KEY]: nonce });
    },
    [busy, composer, finish, isAgent, knownAgentId, mode],
  );

  // 握手没成（例如快照查询失败）时清掉临时标记，避免 metadata 残留。
  useEffect(() => {
    if (!lookup) {
      return;
    }
    const timer = setTimeout(() => {
      setLookup(null);
      void composer.setMetadata({ [PENDING_KEY]: null });
    }, LOOKUP_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [composer, lookup]);

  // 只在「确认这个会话没有 plan 命令」时隐藏。还没拿到 agent id 时无法检查，先照常显示，
  // 真正发命令前（finish）会再查一次，缺扩展就什么也不发。
  if (composer.agent.provider !== "pi" || !isAgent || available === false) {
    // 新建 / 草稿 composer 还没有 pi 会话，投递不了命令（详见 index.server.ts），
    // 暂不显示开关，免得给一个选了不生效的控件。
    return null;
  }

  return (
    <>
      <Select
        title={mode === "plan" ? "Plan mode" : "Default"}
        icon={mode === "plan" ? "ShieldEllipsis" : "Shield"}
        disabled={busy}
        value={mode}
        options={PLAN_MODE_OPTIONS}
        onValueChange={({ value }) => change(value)}
      />
      {lookup ? <AgentFinder nonce={lookup.nonce} onFound={(agentId) => void finish(agentId, lookup.mode)} /> : null}
    </>
  );
}

export default function contribute(client: PluginClientContext) {
  client.addComposerItem({ id: "pi-plan-mode", Component: PlanModeControl });
  return () => {};
}