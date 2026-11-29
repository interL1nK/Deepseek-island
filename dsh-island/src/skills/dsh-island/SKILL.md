---
name: dsh-island
description: Control the Windows Dynamic Island floating overlay (Deepseek Island) — launch it, expand/collapse its hover menu, update live status, or push toast notifications.
---

# Deepseek Island (Windows Dynamic Island Overlay)

This plugin provides an always-on-top, iOS Dynamic Island-style floating companion at the top-center of Windows natively bound to Harness via Sidecar (`dsh-island/island`) and zero-API-key `agentapi` conversations.

## Available MCP Tools

When the `dsh-island` MCP server is active, you can use:

- `island_launch` — Start or verify the floating Dynamic Island Host and Electron UI Helper on Windows.
- `island_notify` — Pop a notification pill (`title`, `message`, `type`: `info|success|warning|error`, `durationMs`).
- `island_set_status` — Set the live pill status (`status`: `idle|thinking|tool|success|error`, `label`, `detail`, `toolName`).
- `island_control` — Send overlay actions (`expand`, `collapse`, `toggle`, `show`, `hide`, `pin`, `unpin`, `pulse`, `summon`, `screen-sense`, `open-planner`).

## Unified Session & Modular Task Skills

The Dynamic Island Host routes **Chat/Task**, **Screen Sense**, and **Time Planner** into a single persistent Harness conversation (`session-hub.mjs`) so context, screen captures, and schedules flow seamlessly across modules without opening redundant conversations. Task-specific instructions are decoupled into dedicated on-demand Skills:

- `island-chat` (`skills/island-chat/SKILL.md`) — Concise Chat/Task execution and inline `planner-patch` cross-module schedule syncing.
- `island-screen-sense` (`skills/island-screen-sense/SKILL.md`) — Screen capture recognition generating 3–4 context-aware actions (`chat`, `task`, or `planner`).
- `island-planner` (`skills/island-planner/SKILL.md`) — Delta-patch schedule extraction, merging, and multi-day timeline synchronization.

## Architecture & Maintenance

- Source workspace: the installed plugin directory (the folder containing `package.json`)
- Architecture & developer guide: `docs/DETAIL.md` inside that directory
- Global summon hotkey: `Alt+Space` (fallback `Ctrl+Alt+Space` / `Alt+G`)
- Syntax check: `npm.cmd run check`
- Re-sync plugin manifest/sidecars/hooks/skills to `~/.deepseek/config/plugins/dsh-island`: `npm.cmd run sync-plugin`
