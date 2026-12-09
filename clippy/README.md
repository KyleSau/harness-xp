# Clippy Desktop

Clippy on the Windows desktop. He stands on top of your other windows, and you type to him in a small Windows XP
style chat window. He does his work through Claude Code, with the sign-in Claude Code already has on this PC.

It is an Electron app. It has no voice, no microphone, no web page and no server of its own.

## What you need

- Windows, and Node.js 22 or newer (it comes with npm).
- Claude Code, installed and signed in. Clippy looks for `claude.exe` on your PATH, then in the VS Code extension,
  then in `%USERPROFILE%\.local\bin`.
- Electron. Clippy uses the one in the `xp` folder next to this folder: run `npm install` there once.

## Setup

In this folder, run one command:

```
node tools\setup.js
```

It does two things.

1. It fetches the `clippyjs` package (version 0.1.0) from the npm registry with `npm pack`, checks four of its files
   against their SHA-256 hashes, and puts them in `ui\vendor\clippyjs`. That package holds the character: his sprite
   sheet and his animations.
2. It builds the tray and window icons from the sprite sheet, into `assets\`.

The Clippy artwork is Microsoft's. It is not part of this repository. Setup fetches it from the `clippyjs` npm
package, and it stays on your PC: `.gitignore` keeps `ui\vendor\` and the icons out of git.

## Start

Double-click `Clippy.bat`. Clippy appears in the lower right corner and there is an icon in the tray. Starting it a
second time shows him again. `Clippy.bat --hidden` starts him put away, with only the tray icon.

If Electron or the artwork is missing, `Clippy.bat` says which command to run.

## What you can do

- Drag him anywhere. He remembers the place.
- Double-click him, or press Ctrl+Alt+C, to open the chat. One click on him shows a reminder.
- Type in the chat. Enter sends, Shift+Enter starts a new line. The reply streams in as it is written.
- Watch what he does. Each tool Claude Code uses is a grey line in the chat, for example "Reading a file".
- Read the short version in his balloon. It shows the start of the reply and goes away after a few seconds. The whole
  reply is in the chat. Click the balloon to open the chat.
- Stop a turn with the Stop button (in the chat, or under him while he works). New Chat starts a new conversation.
- Pick the Claude model and the effort in the chat toolbar or in Settings.
- Right-click him for Open Chat, Stop, Settings, Hide Clippy and Quit. The tray icon has the same and a Start with
  Windows switch.

## What asks first

Claude Code decides which actions need an OK, the same way it does in a terminal. When it asks, Clippy shows a card
in the chat and the same question in his balloon, with the tool and the exact command or file. The buttons are Allow,
an allow for this chat (that exact command, or that one file inside the work folder), and Don't allow. Whichever
window you answer in counts. No answer within five minutes means no. Stop and New Chat forget the "for this chat"
answers.

The default permission mode is `auto`. See Settings below to change it.

## What it connects to

Clippy's own code opens no connection and listens on no port. Its windows load only from the app's own files
(a private `clippy://ui/` address) and Electron is started with its network turned off.

The one program Clippy starts is Claude Code, and Claude Code talks to Claude the way it does in a terminal on this
PC. It gets this PC's environment unchanged, so an API key, a key helper, a proxy or a cloud provider setting works
here as it does there. Two kinds of variables are left out: Electron's own (`ELECTRON_RUN_AS_NODE`,
`ELECTRON_NO_ATTACH_CONSOLE`, `CHROME_CRASHPAD_PIPE_NAME`), and, only when Clippy is itself started from inside a
Claude Code session, that session's own variables (`CLAUDECODE`, its session id and the like).

Some of Claude Code's built-in tools are always off in Clippy: the ones that schedule work for later, start a run
somewhere else, send a message or a file to another session, project or device, or publish a page. The list is
`DISALLOWED` in `lib\claude-host.js`.

A web link you click in the chat does not open at once. Clippy shows the whole address and asks. Open hands it to
Windows, which opens your browser. Copy Link puts it on the clipboard. Clippy never loads the page himself.

## Settings

The Settings dialog has the Claude model (Haiku 5.5, Sonnet 5.5, Opus 5.5, Fable 5.2), the effort, the work folder,
the chat hotkey and Start with Windows. Changes apply at once.

The work folder is where Claude Code runs. It starts as `data\work` in this folder. Browse picks another one. A new
folder starts a new conversation.

Settings are saved in `data\settings.json`. Two of them have no control in the dialog. Quit Clippy, edit the file,
and start him again.

- `permissionMode`: `"auto"` (the default), `"acceptEdits"`, `"manual"` or `"plan"`. It is passed to Claude Code as
  `--permission-mode`. Any other value counts as `"auto"`.
- `mcpServers`: `"none"` (the default) or `"claude-code"`. With `"none"`, Claude Code starts with
  `--strict-mcp-config` and no MCP servers, and with Claude in Chrome off. With `"claude-code"`, it loads the MCP
  servers it is set up with on this PC.

`claudeModel` can also be set by hand to any model name Claude Code accepts, such as an alias or a cloud provider's
model id.

Claude Code reads its own settings as usual (user, project and local), so its permission rules and hooks apply.

## Files

```
Clippy.bat            starts the app
main.js               the Electron main process: windows, tray, hotkey, the private page address
preload.js            the only calls the pages can make
lib/claude-host.js    starts Claude Code and speaks its stream-json protocol
lib/brain.js          one conversation: turns, tools, permission questions, Stop
lib/approvals.js      questions that wait for an answer on screen
lib/persona.js        the short text Clippy's Claude is told at the start
lib/settings.js       data\settings.json
ui/                   the three pages: overlay (Clippy), chat, settings
tools/setup.js        fetches the character and builds the icons
assets/make-icon.js   builds the icons (setup runs it)
test/                 the tests
data/                 settings, the log, the default work folder (made at first start, not in git)
```

`data\clippy.log` has timings and errors. It never has what you typed or what Clippy answered.

## Tests

The unit tests run in plain Node, with a stand-in for Claude Code:

```
node --test "test/*.test.js"
```

Two more checks run the real app with every window off-screen. Test mode (`CLIPPY_TEST=1`) keeps its data in
`data-test`, never takes the keyboard, and has no tray icon, hotkey or start-up entry. In a Command Prompt:

```
set ELECTRON_RUN_AS_NODE=
set CLIPPY_TEST=1
set CLIPPY_STUBS=1
set CLIPPY_SCRIPT=test\ui-check.js
..\xp\node_modules\electron\dist\electron.exe .
```

That is the UI check. It uses a stand-in brain, drives the three windows and saves screenshots in `data-test\shots`.

```
set CLIPPY_STUBS=
set CLIPPY_SCRIPT=test\live-check.js
..\xp\node_modules\electron\dist\electron.exe .
```

That is the live check. It sends one short message through the real Claude Code, on Claude Haiku at low effort, so it
uses a little of your account. With `set CLIPPY_LIVE_ASK=1` it also sends one message that needs an OK.
