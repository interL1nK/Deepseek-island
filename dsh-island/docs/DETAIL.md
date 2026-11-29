# DeepSeek Island

A desktop Dynamic Island for DeepSeek Harness on Windows: a small always-on-top
pill at the top of the screen that expands into a conversation with a Harness
session.

## What it does

- **Floating window.** A transparent, frameless Electron window pinned above
  every other window. Only the island itself takes mouse input; the rest of the
  window is click-through, so it never blocks what is underneath.
- **Streaming chat.** Messages go to a Harness Session through
  `sessionController.prompt`. The island renders `assistant/chunk` deltas as they
  are logged, then settles on `assistant/message`.
- **Model switching.** The island reads `sessionController.modelCatalog()` and
  applies a switch with `sessionController.selectModel`, so new models appear
  without touching any configuration file.
- **Own default preset.** The island's conversation runs on the `灵动岛模式`
  preset, which carries its own persona and tool set and leaves your main
  conversations untouched.
- **Separate conversation.** One persistent island session, remembered in
  `~/.dsh/island/preferences.json`; the `+` button starts a fresh one.

## Requirements

- Windows. macOS and Linux are not supported by the window layer yet.
- An Electron runtime. The island does not ship one: it reuses the runtime
  `dsh-orb` downloads (`~/.dsh/dsh-orb/electron-runtime`), or takes an explicit
  path from the `electronPath` option of the `island-host` row.

## Configuration

The `island-host` row in your profile patch accepts:

```yaml
- id: island-host
  config:
    autoStart: true          # spawn the window on activation
    electronPath: ''          # explicit Electron executable
    agentPreset: island       # preset id used for new conversations
```

## Limitations

- The window layer is Windows-only: it relies on `screen` DIP geometry that is
  calibrated for Windows scaling.
- Streaming granularity is the session log's `assistant/chunk` cadence
  (90 ms polling), not a socket-level token stream.
- Screen analysis and desktop takeover are not implemented yet; the island
  currently exposes conversation only.

## Status

Working today:

- Transparent always-on-top window, click-through outside the island, tray menu.
- Spring morph between compact / activity / toast / expanded geometry, driven by
  the same stiffness-damping numbers as the original design.
- Halftone star-dust field that animates during morphs and freezes at 0 fps.
- Streaming conversation over a Harness Session, 2.8 s notification pill after a
  turn ends while collapsed.
- Model chip from the live catalog, `selectModel` on switch, session persisted in
  `~/.dsh/island/preferences.json`.
- **File tray** (left wing): pick or drop files, click one to insert its path into
  the prompt, remove or clear. Stored in `~/.dsh/island/shelf.json`.
- **Planner** (right wing): add a timed item, tick it done, delete it, with a 24 h
  progress bar and the seven day-phase palettes. Stored in
  `~/.dsh/island/planner.json`.

Not yet ported:

- Screen sense (screenshot → structured options).
- Desktop takeover: `uia` path via the `agent-desktop` MCP server, `mouse` path via
  the Harness computer-use tools.
- Brand liquid-morph animation between the two hero logos.
- Assistant-written planner patches (`planner-patch` blocks in a reply); the
  planner is manual-entry only for now.

## Development notes

- The Host half (`index.js`, `lib/host/*`) is loaded once by the Loader: changing it
  needs a Harness restart.
- The helper half (`lib/helper/*`, `lib/renderer/*`) lives in its own process and is
  picked up whenever the helper restarts; a diagnostic log is appended to
  `~/.dsh/island/helper.log`.
- Geometry is DIP everywhere. On Windows `display.bounds` is physical pixels while
  `getCursorScreenPoint()` and `getBounds()` are DIP — do not mix them.

