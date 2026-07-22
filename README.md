# Codex Monitor

`codex-monitor` is a local terminal audit viewer for Codex. It lets you choose a Codex task, replays the commands and captured output recorded for that task, and follows new activity as Codex writes it.

It reads local Codex state only. It does not attach to private pseudo-terminals, contact OpenAI, or display prompts, assistant prose, or hidden reasoning.

## Install

Node.js 20 or newer is required.

```sh
npm install -g .
```

From another checkout, pass its path instead of `.`.

## Use

Run the interactive task picker:

```sh
codex-monitor
```

Useful alternatives:

```sh
codex-monitor --last
codex-monitor --task 019f8b49 --all --no-follow
codex-monitor --task "Add Codex" --new
codex-monitor --last --redact
codex-monitor --last --json
codex-monitor doctor
```

The default view replays the last 20 recorded command runs and then follows the selected task. Raw commands and output are shown by default because this is an audit tool; use `--redact` to mask common token and secret patterns.

Interactive output uses bright cyan for commands and green for terminal responses. If a command emits its own ANSI colours, those original colours are preserved.

Run `codex-monitor --help` for every option.

## Optional lifecycle hook

Zero-configuration transcript monitoring works without a hook. For the earliest possible command-start notification across Codex CLI, desktop, and IDE sessions, install the optional lifecycle handlers:

```sh
codex-monitor hook install
```

Then open `/hooks` in Codex, review and trust the handlers, and start a new task or restart Codex. The installer merges with existing `~/.codex/hooks.json` content, makes a timestamped backup, and writes atomically.

```sh
codex-monitor hook status
codex-monitor hook uninstall
```

The hook appends events to `~/.codex/codex-monitor/events.jsonl` with owner-only file permissions. Uninstalling the hook does not delete that audit file.

See the official [Codex hooks documentation](https://learn.chatgpt.com/docs/hooks) for trust and lifecycle behavior.

## Limitations

- “Live” means as soon as Codex records an event. Some code-mode and parallel execution output is written only when its enclosing tool call completes.
- Parallel output is assigned to individual commands when Codex includes numbered result boundaries. Otherwise it is labelled as combined output.
- Codex documents transcript files as an unstable convenience format. Unknown records are ignored, and unfamiliar execution wrappers are printed as unresolved source rather than evaluated or guessed.
- Redaction is best-effort. Do not publish monitor output without reviewing it.

## Development

```sh
npm run check
```
