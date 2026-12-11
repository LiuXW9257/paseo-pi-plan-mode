# Pi Plan Mode (Paseo plugin)

A Plan mode switch for [pi](https://pi.dev) agents, in the Paseo composer toolbar: one click flips the running pi
session into read-only planning and back.

```
[+]  ✳ deepseek-v4-flash ▾   🧠 High ▾   🛡 Default ▾
                                          └─ Default / Plan mode
```

Plan mode itself is not implemented here. The switch drives
[`@narumitw/pi-plan-mode`](https://www.npmjs.com/package/@narumitw/pi-plan-mode), which owns the read-only policy:
it takes `edit`/`write` away and restricts bash to a read-only allowlist.

## Requirements

| | |
|---|---|
| Paseo | `>= 0.20.2` (composer items, agent metadata), plugins enabled in Settings → Plugins |
| pi extension | `@narumitw/pi-plan-mode` installed for the same `pi` (`pi install npm:@narumitw/pi-plan-mode`), verified against `0.60.3` and `0.66.0` |

Without the extension the switch stays hidden — Paseo cannot tell otherwise, and a stray `/plan start` would reach the
model as ordinary text.

## Install

```bash
paseo plugin add github:LiuXW9257/paseo-pi-plan-mode
# or, once published:
paseo plugin add npm:paseo-pi-plan-mode
```

Then enable the plugin in Settings → Plugins and trust it when the app asks.

## Use

Open a pi agent, click the switch at the right of the composer, pick **Plan mode**. The plugin sends `/plan start` to
that session; everything afterwards runs read-only until you switch back, which sends `/plan exit`.

## How it works

- The switch is an `addComposerItem` control; it appears only for `provider === "pi"` agents whose live session lists a
  `plan` command.
- A toggle sends `/plan start` / `/plan exit` through the Paseo client SDK. Paseo delivers it to the pi session
  immediately (pi runs extension commands without starting a turn).
- The displayed state comes from the extension's own `ui.notify` lines ("Plan mode enabled…" / "Plan mode disabled…"),
  read back from the agent timeline. Nothing is guessed: if the extension refuses a switch, the switch falls back to the
  state that actually holds.
- The plugin stores two keys in agent metadata, which Paseo never reads: `piPlanMode.mode` (last known state) and
  `piPlanMode.self` (agent id, needed because a composer item is not given one).

## Known limitations

- **New agents cannot start in Plan mode.** Paseo creates the pi process and sends the first message at once, and every
  hook that could deliver a command early is either racing the first turn or firing before the agent exists. An upstream
  PR adds `PI_PLAN_MODE=1` for hosts like Paseo to set at launch; until it ships, the switch is hidden in the draft
  composer and appears once the agent exists. PR: <https://github.com/narumiruna/pi-extensions/pull/2232>
- **Switching during a running turn is refused by the extension** (it only warns). The switch shows the refusal by
  returning to the state that holds, but nothing is interrupted.
- Paseo's own mode selector never lists pi, because the pi provider exposes no modes; this switch is a separate control
  that only looks like it.

## Update

```bash
paseo plugin update pi-plan-mode
```

Once `PI_PLAN_MODE` is available upstream, this plugin gains "start new agent in Plan mode" (v0.2.0): the switch stores
the choice in metadata and a server hook injects `PI_PLAN_MODE=1` on launch via `agent.open.before`.

## License

MIT
