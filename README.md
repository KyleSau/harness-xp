# Harness XP

An agent harness inside a Windows XP style desktop. You describe a job, pick a folder, and it runs on
Claude Code, using the sign-in Claude Code already has on the PC. It also shows what the machine is doing:
memory, graphics memory, drives, and every program and agent that is running.

It is a Windows program (Windows 10 or 11).

## What is in it

| Program | What it does |
|---|---|
| **New Task** | Runs a job on Claude Code in a folder you pick. Four ways to run it, below. |
| **Sessions** | Your Claude Code sessions (the ones the editor and the terminal make): read one, follow it live, reply to it. |
| **Task Manager** | Applications: what is running out of your project folders and what holds the most memory. Agents: every task and the model calls inside it. Processes: the Claude Code programs alive on the PC. Performance: graphs. |
| **My Computer** | Memory in use, graphics memory, drives, the processor, and where your Claude plan's usage stands. |
| **Models** | The models on offer and how runs are set up. |
| **Clippy** | A desktop assistant you chat with by typing. He sits on your real desktop, outside the XP window, and runs on Claude Code too. |
| Notepad, folders, Recycle Bin | The XP desktop is a real folder on disk (`xp\data\desktop`). A task can work in a folder you make there. |

The four ways to run a task:

- **Plan and build.** A planner reads the folder and turns the goal into a small graph of tasks. You read the
  graph, have it audited or revised if you want, and press Build. Workers then run every task whose
  dependencies are done, several at once.
- **Quick task.** One piece of work, routed by how hard it is: one model; or a fast model whose answer a judge
  accepts or hands to a stronger model; or a model whose work a reviewer can send back once.
- **One model.** Any model on the list, at the effort you pick. A follow-up continues the same Claude Code
  session.
- **Side by side.** Several models answer the same question and one of them merges the answers.

A Quick task or a One model run can only read unless you tick "Let it change files and run commands". A
read-only run is given the tools that look (read, search, web lookup) by name and nothing else. In Plan and
build the planner only reads, and pressing Build is what lets the workers change files and run commands.
Side by side runs have no tools at all.

## What it connects to

- **The apps connect to nothing.** No server, no telemetry, no update check, no account of their own, and they
  do not listen on any port. The desktop page is cut off from the network three ways: no host name resolves
  inside the app, every request that is not one of its own files on disk is cancelled, and the page's own
  policy allows no connection. `npm run test:offline` (in `xp`) checks this from inside the running app.
- **Claude Code is the one program they start that uses the network.** Model calls go from Claude Code to
  wherever your Claude Code sign-in sends them. No key or token is read, stored or asked for here. Claude Code
  is started with the PC's environment as it is, so a key, a proxy or a cloud provider setting works the way
  it does in a terminal. Only Electron's own variables are left out, and, when the app was started from inside
  a Claude Code session, that session's own.
- **A run gets Claude Code's built-in tools and nothing else** unless you change it: no MCP server set up on
  the PC is loaded (`--strict-mcp-config`) and Claude in Chrome is off for the run. What the built-in tools
  may do (web search, for one) is decided by Claude Code's own settings and your organisation's. You can
  switch tools off for every run in `xp\apps.json`.
- **Some built-in tools are always off:** the ones that schedule work for later, start agents in the cloud,
  send a notification or a message to another session, or publish a page. Nobody watches a run, so nobody
  would be there to approve them. The list is `OUTWARD_TOOLS` in `xp\mux\engines.js`.
- **To read the machine they start Windows' own tools,** none of which uses the network: PowerShell (drive
  names once, and the list of running programs every few seconds while Task Manager is open), `nvidia-smi`
  (graphics memory, when the PC has an NVIDIA card) and `taskkill` (to end a run or a program you pick).
- **Plan usage is Claude Code's own `/usage` report,** asked for about once a minute while My Computer or
  Sessions is open. On a subscription sign-in that is not a model call. On a sign-in without that report, the
  first read notices, and it is not asked again until you press "Refresh plan usage".
- **Setup downloads, once:** Electron (its package from the npm registry, the program itself from Electron's
  releases on GitHub), the build packages from the npm registry, the desktop's source from GitHub, and
  Clippy's animation from npm. Nothing is downloaded after that.

## Set up

You need [Node.js](https://nodejs.org) 22 or newer, Git, and Claude Code installed and signed in.

1. Clone this repository.
2. Double-click `Harness XP.bat`. The first time, it runs setup (a few minutes), then opens the desktop.
   `setup.cmd` runs the same setup by itself.

To start Clippy without the desktop, use `clippy\Clippy.bat`.

If Claude Code is not found, put the full path of `claude.exe` under `claudePath` in `xp\apps.json`.

## Settings

`xp\apps.json`. Edit it and restart; nothing needs rebuilding. Every key is optional.

| Key | What it sets |
|---|---|
| `user` | The name on the Start menu. Empty means your Windows name. |
| `claudePath` | The full path of `claude.exe`, when it is not found by itself. |
| `permissionMode` | How a run decides what it may do without asking: `auto` (the default), `acceptEdits`, `manual`, `plan` or `dontAsk`. Nobody is there to answer a question during a run, so whatever would ask is refused. |
| `mcpServers` | `none` (the default) or `claude-code`: load whatever MCP servers Claude Code is set up with on this PC. |
| `disallowedTools` | Built-in tools switched off for every run, for example `["WebFetch", "WebSearch"]`. |
| `models` | Your own model list, for a sign-in that names models differently: `[{ "model": "opus", "label": "Opus", "tier": "frontier" }]`. `tier` is `fast`, `balanced` or `frontier`; a job whose tier no model has takes the nearest one, and a list with no tiers uses its first model for every job. |
| `projectRoots` | Folders that hold your projects. Task Manager lists what runs out of them. Folders you pick for a task are watched too. |
| `apps` | The programs on the desktop and the Start menu. |

A picture of your own at `xp\data\wallpaper.jpg` (or `.png`) becomes the desktop background.

Clippy has his own Settings window (right-click him).

### If a run stops as soon as it starts

The task window shows what Claude Code said. Two causes come from the sign-in, not from this app:

- **It does not offer `auto` mode.** Set `permissionMode` to `acceptEdits`. A run can then change files, and it
  runs a command only where Claude Code's own permission rules on the PC allow that command.
- **It names models differently** (a cloud provider's ids, for one). List yours under `models`.

## Where things are kept

Everything the apps write stays in this folder and is ignored by git: `xp\data` (task records, the XP desktop's
files, the Recycle Bin, which folders you picked) and Clippy's own `data` folder. Claude Code keeps its own
sessions where it always does.

## Working on it

```
cd xp
npm test                 unit tests: no window, no model, no network
npm run test:offline     starts the app off-screen and tries to reach the network from the page
npm run test:shots       drives the app off-screen and saves screenshots to xp\data-test\shots
npm run build:next       rebuilds the desktop page while the app is open; it is used at the next start
```

The desktop page is [winXP](https://github.com/ShizukuIchi/winXP) by ShizukuIchi with this app's windows laid
over it. That project's files are not kept here: setup fetches them, at one fixed commit, into `xp\desktop`.
What is kept is `xp\desktop-overlay`: the files added to it and the files of it that were changed. Edit those,
then run `npm run build:next` (or `npm run build:desktop` with the app closed).

The app's icon is the Windows XP flag. Setup makes it from the picture of the flag in that same source
(`xp\tools\make-icon.js --flag`), so it is on your PC and not in this repository. Before setup has run, the app
shows a plain icon of its own (`xp\icon.ico`).

`xp\main.js` is the main process and `xp\mux` holds what it does: `engines.js` (the Claude Code run),
`tasks.js`, `plan.js` and `patterns.js` (how a task is run), `sessions.js`, `usage.js`, `sysinfo.js`,
`programs.js` and `agents.js` (what My Computer and Task Manager show), `files.js` (the desktop's files).

## Credits

- [winXP](https://github.com/ShizukuIchi/winXP) by ShizukuIchi, MIT License. See `NOTICE`.
- [clippyjs](https://www.npmjs.com/package/clippyjs) for Clippy's animation.
- Windows XP, its look and its pictures, and Clippy belong to Microsoft. None of Microsoft's pictures are kept
  in this repository. This project is not connected with Microsoft or with Anthropic.

No license has been chosen yet for this project's own code.
