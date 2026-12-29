# Agent Worlds

**Run and watch many coding-agent sessions (Claude Code, Codex, Qwen Code, Kimi Code, Gemini CLI, Antigravity CLI) from one
browser tab.** Sessions live in illustrated rooms, everything that needs you lands in one inbox,
each session is the real agent CLI in a real terminal, and the agents can work together: they
message each other and pass one task through steps.

![Agent Worlds: sessions working in rooms, a permission request appears, you allow it, the session goes back to work, then a finished session shows its review](docs/media/hero.gif)

<sub>All media on this page was recorded from the bundled mock server with made-up data
(`web/mock/server.mjs`), not from real sessions.</sub>

## Why

- **Attention is the bottleneck.** With five sessions running, the hard part is knowing which
  one is waiting for you. Rooms, timers and a "needs you" count make that visible at a glance.
- **Answer everything from one inbox.** Permission requests, questions, errors and finished
  turns from every session, oldest first. Allow, deny, answer or review without switching windows.
- **A real terminal underneath.** Every session is the real agent CLI (`claude`, `codex`, `qwen`, `kimi`, `gemini`)
  in a real terminal, so skills, slash commands and your own keybindings all work. The GUI adds to the terminal, it does not replace it.
- **Agents that work together.** One agent writes a plan, another reviews it, a third builds it.
  They message each other through the app, and you approve at checkpoints.

## Features

### Agents working together

Sessions on any agent can [message each other](#sessions-message-each-other), and a
[run](#runs-one-task-several-agents) carries one task through steps on different agents (for
example Claude plans, Codex reviews, Claude builds, Codex reviews), pausing for you where you
ask it to. Which agents you can start is covered in [Other agent CLIs](#other-agent-clis).

### Worlds and rooms

A **world** is a named group of folders: git repos, or any folder such as a workspace of repos (for example "Web" or "Mobile"). Each world gets a
room, and each session stands in the zone that matches what it is doing:

| Zone | Who is there |
|---|---|
| **Lounge** (left, dim) | idle sessions, resting, and sessions whose turn finished |
| **Desks** (middle) | working sessions, with their helpers (subagents) underneath. A session that is busy without needing you sits still with a bubble: "…" while it compacts, a clock while background work (helpers, including one you sent to the background mid-run with Ctrl+B, background commands, a scheduled wake-up) runs on after its turn. Only work started since your last prompt counts: a dev server or artifact watcher left from an earlier turn, or a helper that already finished, does not keep it there. If that work never reports back, it moves to the Lounge as done after 30 minutes (or a few minutes after a scheduled wake-up was due) |
| **Help desk** (right, amber) | sessions that need you: waiting or failed. A timer counts how long they have waited, and they slump after 10 and 20 minutes |

Each character wears a name tag with its first task (or the project for a blank session); leader and worker tags show who started whom. Open a character's card to rename it and see its task, team, context and tokens. The chips under the room list the branch and state too. Faces show the state: smiling at work, asleep when idle,
frowning on error. A busy zone widens and a quiet one gives way, so a crowded help desk keeps its
tags readable, and on a phone the tags stay at a readable size.

Characters walk between zones when their state changes. Click a character (or its chip) to open its conversation or terminal. Right-click a character for a floating card with its task, team and stats; tap on touch screens. `1`-`9` select a session and keep the keyboard shortcuts.

Press `W` to create, rename, recolour, reorder or delete worlds, and to pick each world's repos
with a folder browser. Nothing is fixed: a fresh install has no worlds, and sessions whose folder
is in no world sit in an **Unsorted** room. A session joins the world whose folder holds it most
closely, so `~/ws/repoX` beats `~/ws` beats `~`; a world that lists the repo itself wins. Deleting a world never stops its sessions.

![Creating a world and adding repos with the folder browser](docs/media/worlds.gif)

### Needs-you inbox

Every session that needs something shows a card: permissions first, then oldest first. The
header counts "waiting on you" (permissions, questions) apart from "failed" (errors). A finished turn
is not in the inbox: the session goes to the lounge, and its review stays in its chat.
The list holds still while your pointer is over it, so a click never lands on a different card.

- **Permission requests**: the command, a warning for risky ones, **Allow once**, **Deny**, and
  **Always allow** for this repo, this world or everywhere. "Everywhere" is refused for shell
  commands (a command can be reworded to slip past any check) and for rules that would allow a
  whole tool; this repo and this world still work. Risky requests (pushes, database changes,
  deploys, recursive deletes, writes outside the project) also get a warning.
- **Questions**: each option is a button; multi-select and several questions work.
- **A turn that ends in a question** shows as "asking": the question and a reply box.
- **Finished turns** (in the chat, not the inbox): a review of what changed since the session started (files +/-, the commits
  made, and anything not yet committed, listed separately), the last test result and a colourised
  diff. **Ask Claude to commit** appears only when something is uncommitted, **Open MR** only
  when there are commits; `/ship-check` is always there. New worktrees fork from the repo's
  default branch (origin/HEAD, else main/master), never from what the main checkout has open.
- **Errors**: a quick reply box to tell the session what to do next.
- **Catch-up** (on request): a short "you asked / it did / it needs" summary of any session.
- **Context and conflicts**: how full each session's context is, with `/checkpoint`,
  `/handover-save` and `/clear` buttons when it gets heavy, and a warning when two sessions
  work in the same folder, branch, shared test database or issue (a dashed line between them in
  the room, and a `!` beside each).

### Live terminal

The panel under the rooms is the session's real terminal (xterm.js attached to the session).
Press `T` or `Enter` (or click) to type into it; the panel is outlined and says "Typing into
Claude" while it has the keyboard. The catch-up box above it tells you where it stands.
If the screen looks wrecked (garbled text, the cursor in the wrong place), **Restart** quits that
Claude and resumes the same conversation in a fresh one, in the same pane. It is also how a
session picks up MCP tools added by an update. Mid-turn, the first click queues the restart for
when the turn ends (it waits while the session waits on you); click again to restart at once and
stop the turn.

Copying works from the terminal: what Claude Code or tmux copies reaches your clipboard, and
`Shift`+drag (`Option`+drag on a Mac) selects text past tmux's mouse mode and copies it on release.

![Selecting a session, asking for a catch-up, then typing a slash command in the live terminal](docs/media/terminal.gif)

Sessions you started by hand outside tmux still show up and their cards still work, but they have
no live terminal (see [Sessions started outside tmux](#sessions-started-outside-tmux)).

### Changes

**Changes** in a session's terminal or chat header (and on its card) shows the number of files it
changed since it started, with a dot while some are not viewed yet. It opens the list of those
files, split into *Not committed yet* and *Committed*, with each file's status (added, modified,
deleted, renamed) and line counts. Click a file to read its diff, unified or side by side (your
choice is remembered; a phone always gets unified). The list and the open diff follow the agent
as it edits.

Tick **Viewed** on a file once you have read it, and the next unviewed file opens. If the agent
edits that file again, the tick clears, so "3 not viewed" means three files you have not seen in
their current state. A ⚠ on a file means another session in the same repo, in another worktree,
changed it too, so merging both will likely conflict there. The session panel lists those
overlaps as well. The view only reads: undoing a change is still something you ask the agent for.

![The Changes view: changed files on the left, grouped into not committed and committed, and the picked file's diff on the right](docs/media/changes.png)

### Existing sessions and Resume

Agent Worlds also knows about Claude, Codex and Kimi sessions you started before it, or outside it.

- **Recent sessions** (header button or `R`) lists resumable sessions, newest first, with the
  agent, repo, your last prompt and how long ago. Search narrows the list.
- **Resume here** runs the agent's native resume command in a new session, in the original
  folder, with its full conversation. If that session is still open in another terminal, you are
  asked first; **Stop it and resume here** quits that copy (it keeps the conversation) and then
  resumes, so two copies never write to one conversation.
- Claudes running in plain terminals appear as faded **ghosts** with a dashed outline, in their
  world's lounge (or Unsorted). Each room folds them into one chip, "N other Claude sessions on
  this computer"; open it, select one, quit that terminal's Claude, then **Move into Agent
  Worlds** to take it over. Ghosts get no number key.
- **New session** and **Resume** have a **Permissions** choice. It defaults to your own Claude
  default (shown in brackets); the others are ask before every action, auto-accept edits, plan
  only and auto.
- Process detection reads `/proc`, so it is **Linux only**. Elsewhere there are no ghosts, but
  Recent sessions and Resume work.

![The Recent sessions dialog](docs/media/recent-sessions.png)

### Terminal and browser together

With tmux installed, every session is a tmux session named `aw-<repo>-<id>`, so you can use it
from a terminal as well as the browser, at the same time, and it keeps running when Agent Worlds
restarts.

```sh
bin/agent-worlds ls        # list Agent Worlds tmux sessions
bin/agent-worlds attach    # pick one and attach (asks which when there is more than one)
```

`attach [name]` attaches the current terminal, and inside tmux it switches your client instead
of nesting. This is the way to use a terminal such as Ghostty. The panel also shows the plain
`tmux attach -t <name>` command with a copy button. The window size follows whichever client
typed last.

### Without tmux

tmux is optional. Without it, sessions started from the app run inside Agent Worlds itself: the
live terminal, replies and recent output all work, and every browser watching a session shares it.
The terminal says "Runs without tmux". Such sessions end when Agent Worlds restarts or updates
(you can resume them from Recent sessions), and you cannot open them from your own terminal.
`bin/agent-worlds new` and `attach` still need tmux.

### Sessions started outside tmux

A session you started by hand in a plain terminal (with the hooks installed) still shows up: its
state, rooms and inbox cards all work. It has no live terminal in the browser, only a note that
it is view-only; answer its cards from the inbox, or in the terminal it runs in.

### Start sessions from the app

**+ New session** in a room starts a session in one of that world's folders, optionally in a new
git worktree and with an optional first task. The task field can stay empty for a blank session.
In a folder that is not a git repo the session starts right there, with no worktree or branch option.

New worktrees prepare themselves before the agent starts. They copy the main checkout's root
`.env*` files only by default; no dependency installer runs automatically. Add a per-repo setup
command to install dependencies, e.g. `composer install` or `flutter pub get`. Commands run in
the new checkout; dependency directories are never copied.

A `.worktreeinclude` in the main checkout replaces the automatic `.env*` copy list. It uses
gitignore patterns (including comments and `!` exclusions), and selects only gitignored files.
An empty file copies nothing. Existing files and symlinks in the new checkout are never
overwritten; copying through a directory symlink outside the worktree fails setup.

In **Manage worlds → the repo → Worktree setup**, turn preparation off to skip both copying and
commands, or add your own shell command. File copying still happens with
a custom command. Setup can run repository scripts and hooks: its output is visible in the
session's terminal, with a default ten-minute timeout (configurable from 1 to 3,600 seconds).
Failure or timeout leaves a warning on the session card, and the agent starts anyway with its
native arguments and prompt unchanged. Missing commands are reported as not found on PATH.
Setup output stays above the agent in the terminal; a timeout kills the setup process group.
Only running setup holds messages, handoffs and run advancement. Setup status survives a server
restart while its terminal is alive. Sessions already stopped by an older version still need a
new session; restarting the server cannot replace their old terminal launcher.

The saved per-repo options are `worlds[].worktreeSetup["/absolute/repo/path"]` in `config.json`:
`{ "enabled": true, "command": "", "timeoutSeconds": 600 }`. Leaving a field unset uses its
default; a blank command copies files only. Existing sessions and resumed
conversations do not rerun setup.

### Worktree cleanup

**When you end a session** (**End**, `aw_stop`, or a finished worker closing itself), the worktree Agent
Worlds made for it goes too, if every commit is on a remote right now or its request merged at that
exact commit. A toast says whether it was deleted or why it was kept. The remote branch is never
touched. `/exit`, a restart or a crash deletes nothing, nor does ending a session while another one,
a live run or a conversation still offered for Resume uses the folder.

**Every hour**, and first five minutes after a start, Agent Worlds also removes checkouts whose request `gh` or `glab` confirms merged at that
exact HEAD at least three days ago, with their commits pushed. A source branch deleted by the forge
after merge is fine; an unreachable forge or remote is not. It asks about each idle checkout once a day.
Its own checkouts also go without a merge once nothing was committed or switched in them for three days,
no conversation in them is offered for Resume, and a remote holds their last commit. That covers
review and test workers, which never open a request, and checkouts left on another branch or on none.

Both keep a checkout that has uncommitted or untracked files, run/handoff data in `.aw/` that is not committed, hidden
tracked-file flags, a rebase, merge or bisect that is not finished, commits made on no branch, another checkout of the same branch, a process still using it, or any failed check.
Files git ignores go with it only when they can be remade (`vendor`, `node_modules`, build output,
generated code, caches, Laravel logs) or are identical to the main checkout's (a copied `.env`); any other
ignored file, such as an edited `.env`, keeps it. Name your repos' own leftovers in `config.json` to let
them go too, as paths or globs from the top of a checkout: `"disposableFiles": ["ci-results/**", "storage/browser-test*"]`. Other users' processes and hardened ones
(`ssh-agent`) cannot be inspected, so only their command line counts: stop a container that mounts the folder before ending its session.

Inspect checkouts under **Manage worlds → the repo → Worktrees**. Refresh only reads local state;
**Check and remove…** rechecks the merge (or, for its own checkouts, the three idle days and the remote) and every safety guard before deleting one folder.
Automatic cleanup covers creation-recorded worktrees, whatever branch they are on now, and older `<repo>-worktrees/aw-*` folders
on `aw/*` branches. Other linked worktrees require individual confirmation and the same checks.
Cleanup removes the local branch with an atomic expected-SHA check and never deletes a remote
branch. Recent-session and restart-resume entries for a removed folder disappear. Creation state
(repo, folder, branch and base SHA) is kept outside the checkout under `<home>/worktrees/`.

### Ultrawide and phone

The layout uses the whole screen. On an ultrawide monitor you get rooms, a full-height terminal
and the inbox side by side.

On a phone everything is within thumb reach. The bar at the bottom has **Chats**, **Rooms**, **+** (a new
chat), **Capture** and **More** (runs, recent sessions, worlds, devices, sound and notifications). An open
session fills the screen with its **Chat**, **Terminal**, **Changes** and **Details** one tap apart, and
**⋮** holds what you can do with it: catch up, rename, move, restart, end. **Needs you** at the top of
Chats shows the requests themselves, so you can answer several without opening each chat.

### Chats

**Chats** lists every session like a messaging app: the ones that need you first, then the latest.
Each row shows what the session is doing or asking. Open one to read the conversation as messages
(each run of tool calls folds into one "6 steps" line), answer its card, and type to it. On a phone
Back returns to the list, and the magnifier finds a chat by name, repo, branch or task; on a wide screen, **World / Chats**
switches the left side and **Chat / Terminal** switches the session's panel. The chat reads Claude
Code and Codex conversations; other agents open in their terminal.

<img src="docs/media/chats-phone.png" alt="Chats on a phone: sessions needing you first, each with its request" width="280"> <img src="docs/media/chat-phone.png" alt="A chat on a phone: the conversation, its request with Allow once and Deny, and Skip to the next" width="280">

![Ultrawide layout: rooms, terminal and inbox side by side](docs/media/ultrawide.png)

<img src="docs/media/phone.png" alt="Needs you on a phone: each request with Allow once and Deny, above the bottom bar" width="280">

### Updates and to-dos

**Updates** (at the top; under **More** on a phone) shows one period at a time: today, yesterday, this week (it
starts on Sunday), last week, or dates you pick, at most a year.

- **Done**: your merged pull and merge requests, by project, busiest first. Pictures in their descriptions open
  full size. To-dos you ticked are here too, and "Also worked on" lists sessions that worked without a merge.
- **Now**: requests waiting for you, and the sessions working at this moment.
- **To-do**: things to do or check. **Start session** opens a new session filled in with it. When that session's branch
  is merged, the to-do ticks itself within about five minutes.
  Started without a worktree, the branch the folder was already on does not count: tick that one yourself.
- **By voice**: record or choose a recording in **Capture**. What you ask for goes on the to-do list, with its project
  when you named one. Ask to start on it now, or for an issue, and that button is ready to press; nothing starts or is
  filed by itself. The recording is transcribed on this computer; its text goes to Claude to find the items.
- **Prepare update**: a short message about the period shown, for a boss or a team. Tick what to tell (merged work is
  ticked, sessions and to-dos are not), pick English or Arabic, and press **Write**. The ticked titles and their project
  names go to Claude, nothing else. Untick a project to leave it out this time, or press
  **Always leave it out** to keep it out of every period, in this browser, until you tick it again. Change the text, tick pictures, then **Share** (phones and browsers
  that have a share list, over https), **Copy text**, **Email** or **WhatsApp**. The last two carry text only. Agent
  Worlds sends nothing by itself.

**While you were away** opens by itself the first time you use Agent Worlds after 6 hours or more without it, on any of
your devices. It has a line for each session: what stopped with an error first, then what waits for your answer, what
finished, what still works or worked and ended, and what was merged. Press a line to open the session's chat; the rest stays in a line at the top until you close it. A worker counts
as its lead's work, unless it asks you something itself. Runs that already waited before you left do not count as news. Closing it anywhere marks it as seen on every device; for a day you can open it again from **Updates**. When you
are in the middle of something it is one line at the top, and when nothing happened it does not show. The time you were
last here is in `visits.json` in the config folder. No Claude use.

Merges come from `gh` and `glab`, for the sites your worlds' repos are on, so both need to be signed in (`gh auth
login`, `glab auth login`). Only work merged under your own account shows. The to-dos are in `todos.json` and the
hours sessions worked in `work.json`, both in the config folder; what is older than a year is removed. A file that
cannot be read is kept beside it as `….bad-<time>`, never written over.

### Jobs on this computer

**Jobs** (in the header, or under **More** on a phone) shows what runs on this computer now and what waits:
how long each job has run, the session that started it (press its name to open it), how many run at once and
how busy the computer is. Press a card to see only that kind. The page stops nothing itself: **Copy a request to stop it** on a stuck job gives you the words to send to any session.

- **Tests and builds** come from a shared `heavy` queue, read from its lock folder (`$HEAVY_DIR`, default
  `/tmp/heavy-slots`). While that folder holds a `PAUSE` file, the page says new jobs are paused and since when.
  Without the folder this part is left out. Linux only.
- **GitLab CI** jobs are the ones GitLab Runner runs in Podman or Docker containers here, with their time limit.
- **Looks stuck** marks a queue job that used next to no CPU for ten minutes. A job that waits on another machine
  or on a database in a container can look the same, so check before you stop it.

### Connect a phone or computer

Press **Connect a device** in the header. Nothing is reachable from other devices until you turn it on:

- **At the office, on the same Wi-Fi** (the default route): **Allow phones** starts answering on this
  computer's network address (remembered in `listen`). Plain HTTP, so only on a network you trust.
  If the phone says "can't be reached", the computer's firewall usually blocks the port: the dialog
  detects firewalld or ufw and shows the one command to open it, until a phone gets through.
- **From anywhere, with a public link** (opt-in): set a password, then **Turn on the public link**. It
  starts a free Cloudflare quick tunnel and gives an `https://….trycloudflare.com` address. It needs
  Cloudflare's `cloudflared` program on this computer: **Install cloudflared** in the dialog downloads the
  official release into `~/.local/bin` (no account, no admin rights; or install it yourself). Anyone
  with the link reaches a login page; the password protects it, and 5 wrong tries lock logins for 15
  minutes. The link changes, and is off, after every server restart. **Turn off** closes it at once.
- **From anywhere, with a fixed link** (opt-in, recommended): set a password, then **Turn on the fixed link**.
  It uses Tailscale Funnel to put this computer at `https://<machine>.<tailnet>.ts.net`, the same address
  every day. Tailscale is needed on this computer only; the phone or other computer just opens the link and
  logs in with the password. Tailscale keeps the link on across restarts until you press **Turn off the fixed link** (removing the
  password turns it off too). The first time, Tailscale may ask you to allow Funnel for your tailnet: the
  dialog shows the page to do that. If Tailscale says access is denied, run `sudo tailscale set --operator=$USER` once.
- **Tailscale** (private alternative): needs the Tailscale app on this computer *and* the phone.

Then scan the QR code with the phone's camera: it logs the phone in, with no token to type. Each code
works once and expires after 5 minutes. With a password set you can also just open the link and log in.

**Who signed in** lists every device that logged in (browser, IP, public link or network, how: password,
QR or token link, first and last visit) and every failed try. Behind the public link the IP is the
caller's real address as reported by Cloudflare.

### Install as an app

The web UI is a PWA: in Chrome or Edge use **Install app**, on iOS Safari **Add to Home Screen**.
Notifications (opt-in, header button) and a short sound per world tell you when something needs
you while the tab is in the background. Phones only offer installation over **https** (or on
localhost); see [Troubleshooting](#troubleshooting).

### Updating

When the code under `server/src` or `web/src` changes on disk (for example after `git pull`), the
page shows "A new version of Agent Worlds is ready" with **Update now**. It rebuilds the web app if
needed, checks the new server code loads, restarts the server and reloads the page. It needs the
server started with `bin/agent-worlds start`, and it waits while a session is waiting on a
permission prompt. Sessions in tmux keep running; sessions running without tmux end, and the page
asks first (**Update anyway**).

## Other agent CLIs

New session has an **Agent** choice: Claude Code, Codex, Qwen Code, Kimi Code, Gemini CLI or Antigravity CLI (whichever is on
your PATH). They all report through the same hook as Claude, added only for the sessions
Agent Worlds starts, so your own config is never edited. The rooms, timers and inbox
work the same. Codex, Qwen Code and Kimi show permission requests under **Needs you**, but you answer them in
their own terminal. These features are Claude-only for now:

- "Always allow" rules, permission modes, and questions answered from the inbox
- Catch-up summaries and the context %

After a server restart, sessions of every agent are picked up again (Claude's with the most
detail — Qwen's come back without their last prompt, which its files don't record).
After a computer restart, Agent Worlds remembers every conversation it was managing in
`<home>/recovery.json`. An interrupted-session banner offers **Resume all**, while **Recent
sessions** offers individual resume controls. Explicitly ended sessions are not brought back.

On its first start, Codex asks you in the terminal to review the new hooks. Choose "Trust all
and continue". It remembers that choice, so later sessions don't ask again. Codex sends no
event when a turn fails (for example when you hit a usage limit), so Agent Worlds reads Codex's
own session log instead: a failed turn moves to the Help desk with its error a few seconds later.
Codex sessions start with unrestricted file and network access and no approval prompts (Codex's
Full Access). In New
session or Recent sessions, uncheck **Unrestricted file and network access** to use a workspace
sandbox instead. A run offers the same choice for its Codex steps and remembers it across the
run. Codex workers started by other agents use unrestricted access too. Bulk **Resume all** gives each
Codex conversation the access its own session log last recorded, and keeps one with no record in a
workspace sandbox; use Recent sessions to choose differently. Unrestricted access removes the
enforced file and network boundary and Codex never asks; in the workspace sandbox Codex asks in its
terminal, and Agent Worlds mirrors those requests under **Needs you**.

Kimi Code has two additional details:

- **No starting task.** Kimi opens at its empty prompt; type your first message in the terminal.
  The task box still names the session and its branch.
- **Permission prompts are answered in the terminal.** Kimi does not wait for the hook. Like Codex,
  its cards show what it is asking but have no Allow/Deny.

Kimi only reads hooks from `config.toml` in its home folder, so its sessions get a home of their own
(`kimi-home` in the Agent Worlds folder). It links to everything in yours (login, sessions, MCP
servers) and holds a copy of your `config.toml` with the hooks added. The copy is refreshed every
time a session starts, so change settings in your own `~/.kimi-code/config.toml`. Changes made from
inside a running Kimi session go to the copy and are lost.

**Gemini CLI** works with a free [AI Studio](https://aistudio.google.com/apikey) API key, so it needs no
paid plan: choose "Use Gemini API key" when it first asks how to sign in, or set `GEMINI_API_KEY` where you
start Agent Worlds. (Signing in with a Google account no longer works for individuals: Google moved that to
Antigravity.) Gemini's own tool prompt can't be answered by a hook
(its `BeforeTool` hook fires only after you confirm), so the sessions Agent Worlds starts run with
`--approval-mode yolo` and the hook is the gate instead. Every tool Gemini would have asked about (edits,
shell commands, web fetches, other MCP servers) waits under **Needs you** until you allow or deny it,
even when no page is open. Reads and searches run freely, as they do in Gemini by default. If Agent Worlds
can't be reached, or nobody answers within the hour, the tool is denied, never let through.
Esc in the terminal doesn't cancel a tool that is waiting; answer it under Needs you.
Gemini only reads a system settings file from a folder owned by root, so its sessions get a home of their own
instead (`gemini-home` in the Agent Worlds folder, passed as `GEMINI_CLI_HOME`), the way Kimi's do. It links
to everything in your `~/.gemini` (login, history, extensions) and holds a copy of your `settings.json` with
the hooks and the mailbox added, refreshed on every start. Your `~/.gemini` is untouched. Change settings
in your own `~/.gemini/settings.json`; changes made from inside a running session go to the copy and are lost.

Two cases keep Gemini's own prompt as the gate:
- **A folder you haven't trusted in Gemini.** Gemini asks you to trust it the first time. Until you do, it
  runs no hooks and won't use yolo mode, so it asks in its terminal as usual. Trusting a parent folder
  covers the worktrees under it.
- **A repo with its own `.gemini/settings.json`.** Those settings outrank yours and could switch hooks off,
  so the session starts without yolo. Gemini asks in its terminal first, and the request then also waits
  under Needs you.

**Qwen Code with a provider.** When the agent is Qwen Code, New session can pick a **Model provider**:
OpenRouter (by default `openrouter/free`, which routes to whichever models are free at the moment), Gemini API or Anthropic. Paste a key once;
it is kept in `keys.json` in the Agent Worlds folder (mode 600), never shown again, and never put on a command
line. The provider, model and key go into that session's Qwen system settings file, so `~/.qwen` stays
as it is. "Your Qwen settings" uses whatever you set up yourself. (Anthropic keys go out as a Bearer
token, the way Qwen sends them; this hasn't been tried with a live key yet.) Local models through
Ollama aren't offered: small ones call tools too unreliably to count as a working free option.

**A server of your own.** "Add a server of your own…" in the same list takes any server that speaks
the OpenAI API (a friend's llama.cpp, vLLM, LM Studio): a name, its address (like
`http://192.168.1.20:8080/v1`), and optionally a key and a model. With no model given, the server is
asked for its first one (`/models`). Servers are kept in `servers.json` in the Agent Worlds folder
(mode 600), their keys in `keys.json`; a server that needs no key gets a placeholder Qwen sends and the
server ignores. A plain `http` address carries your prompts and code unencrypted, and the dialog says so.
**Make default** next to Model provider makes New session start on that provider for Qwen (kept as
`defaultProvider` in `config.json`); removing that server forgets it.

**Antigravity CLI** (`agy`) is the free route with a Google account: sign in when it first asks, in its
terminal. Its sessions report what agy is doing, and the end of a turn moves it to the Help desk. agy shows
its own tool prompt whatever its hook answers, so, as with Gemini, the sessions Agent Worlds starts run with
`--dangerously-skip-permissions` and the hook is the gate instead: every edit, shell command, web fetch or
browser action waits under **Needs you** until you allow or deny it, even when no page is open. Reads,
searches and agy's own subagent bookkeeping run freely (a subagent's tools wait in turn). If Agent Worlds
can't be reached, or nobody answers within the hour, the tool is denied. Plans still ask in agy's terminal.
agy runs the task while it is still asking whether to trust a new folder; the hook holds its tools all the same.

agy reads hooks from a `.agents/hooks.json` in any workspace folder, so its sessions get `agy-hooks` in the
Agent Worlds folder added as one (`--add-dir`); neither the repo nor `~/.gemini/config` is changed.
**A repo with its own `.agents/hooks.json`**, in its folder or any folder above it, could switch ours off by
name, so there the session starts without `--dangerously-skip-permissions`: a tool waits under Needs you
first, and once you allow it there agy asks in its terminal as well. Two side effects:
- agy lists that folder in its workspace and could read it. A note at the start of each session tells it
  which folder is the project and to leave ours alone, but nothing stops it looking.
- No mailbox: agy only takes MCP servers from `~/.gemini/config`, so its sessions can't message others.

## Sessions message each other

Every session Agent Worlds starts, whichever agent runs it, gets these MCP tools from a server named `aw`:

- `aw_agents` lists the other sessions: id, agent, repo, branch, task, state, and the lead that started it (`parent`).
- `aw_send` sends one of them a message.
- `aw_inbox` reads the messages sent to this session.
- `aw_handoff` ends this session's step of a run (see Runs).
- `aw_spawn` and `aw_stop` start and end worker sessions, where you allow it (see below).

So you can tell Claude "ask the Codex session to review your plan". As soon as the recipient is free
(at its prompt, or its turn has ended), Agent Worlds types a one-line notice into its terminal:
"[Agent Worlds] A new message from Claude Code 1a2b3c4d…: call the aw_inbox tool". The message
itself only travels through the tool, never through the terminal. A session that is mid-turn gets
the notice when its turn ends. A session whose last message was a question to you gets it after 2 minutes,
the time you may need to type an answer; nothing is ever typed into a permission prompt or dialog. Every message shows in both sessions' recent steps.

Messages not yet read are kept in `<home>/mailbox.json`, so a restart (for example **Update now**)
doesn't lose them. A recipient that hasn't been seen since the restart gets its notice when its next
hook arrives. If it doesn't come back within a day, its messages are dropped.

Two sessions can trade 40 messages without a prompt from you (set `AW_PING_PONG` on the server to change it). After that, sending is refused and
the agent is told to ask you. Any prompt you type into either session starts the count again.

How it connects: each CLI starts `bin/aw-mcp`, a small stdio bridge like `aw-hook`. It forwards
the agent's MCP calls to `/mcp` with the token and the tmux pane it runs in, which tells the server
who is speaking. It is set up only for the sessions Agent Worlds starts:

- Claude: `--mcp-config <home>/claude-mcp.json`, with the tools allowed in `<home>/hooks.json`.
- Codex: `-c mcp_servers.aw.*` overrides.
- Qwen: the system settings file Agent Worlds already writes for it.
- Kimi: an `mcp.json` in its own home, holding your servers plus `aw`.
- Gemini: the system settings file Agent Worlds writes for it, with the `aw` server trusted.
- Antigravity CLI: not set up (see [Other agent CLIs](#other-agent-clis)).

The mailbox tools run without asking for permission, because they only talk to Agent Worlds.

### Leads that start their own workers

A lead session (one you ask to manage the work) can start its workers itself, instead of you
opening New session for each. It is off until you turn it on per world: in **Manage worlds**
(`W`), tick "Sessions here may start and end their own workers" and set the limit, or set
`"leadSpawn": true` on the world in `config.json` and restart the server. The room then shows a
"leads start workers" badge. Until then `aw_spawn` refuses and tells the agent to ask you. A session
that was already running when you updated Agent Worlds sees the new tools only after **Restart**.

- `aw_spawn { folder, task, agent?, model?, worktree?, steps? }` starts a session the same way New session
  does: in `folder` (a folder listed in any world, by full path or by name if unique), on `agent` (your
  an allowed agent with fewer workers when left out) and `model` (Claude Code, Codex, Kimi Code and
  Gemini CLI; a model must be named when several are allowed, while one allowed model is used automatically), in a new worktree
  unless `worktree` is false, with `task` as its first
  message. With `steps` it starts a [run](#runs-one-task-several-agents) instead. It answers with
  the new session's id once its agent is up (up to 20 s); an agent still asking to trust the
  folder gets its tmux name instead, which `aw_stop` also takes.
- The lead's world controls whether it can start workers and how many it can have, including workers
  in other worlds. The worker appears in the world that lists its folder.
- The new session is on the lead's team: its panel and its Needs you card say "team of <lead>",
  and `aw_agents` shows the lead as its `parent`. This survives a restart (`<home>/parents.json`).
- A worker that ends its turn on a question is asking its lead, which is sent the question: the worker
  stays at its desk as "Waiting for its lead". It moves to Needs you if the lead has ended, can't be
  told, or has not answered for 10 minutes. Its permission requests come to you at once.
- `aw_stop { session }` ends one of the lead's own workers, as **End** does, [its worktree included](#worktree-cleanup) (a run it is a step of
  stops too). A lead cannot end sessions it did not start.
- Leads come first in Chats and in the rooms' session lists, with their workers folded under them. To put one lead
  under another, open its chat or terminal and pick **Reports to** at the top (also on its card and in its details): it
  becomes a sub-lead, the other one the top lead. This only changes how they are shown, not how they work or message each other.
- Workers are one-task sessions. When one finishes successfully, Agent Worlds sends its final result
  to the lead and ends it automatically. If more work is needed later, the lead starts a fresh worker
  with `aw_spawn` instead of reusing the finished session. Waiting, failed and run-step sessions stay open.
- At most `maxSpawned` (default 6) workers started by leads in a world are open at once; past that
  `aw_spawn` refuses until one ends. A run counts once, however many step sessions it opens.
- You choose which agents and models leads may use, for every world at once: in **Manage worlds**,
  untick an agent to keep leads off it (for example, keep Claude for the lead and send workers to
  Codex to spare Claude usage), order them with the arrows (the lead chooses for each task, and an
  `aw_spawn` that names no agent spreads work across those allowed), and list the models a lead may pick,
  or leave the list empty for any. With several models listed, the lead must choose one for the task. `aw_spawn`'s description tells the lead what is allowed and in
  which order, and it refuses anything else. In `config.json` this is `spawnAgents`.
- `aw_agents` lists the caller first (marked `you`) and gives every session its `model` and
  `context` (tokens used, the limit and the percentage; null when not known, for now for agents
  other than Claude Code). A lead can see how full its own window and its workers' windows are
  before it hands out more work.
- A lead keeps its workers when it `/clear`s; a worker moved with **Continue in** stays on the team.
- Each start and stop shows in the lead's recent steps.

### A lead that runs for days

Agent Worlds carries the messages and starts the workers. How a lead should work, and what keeps it
going when you are away, comes from the `lead` skill in
[agent-skills](https://github.com/AhmedMerza/agent-skills). With both, a lead:

- writes each thing you ask for into `REQUESTS.md`, in your words, and closes it only with proof;
- keeps `STATE.md`, `DECISIONS.md` and `ROADMAP.md` in one **coordination folder**, so nothing depends on its context;
- is restarted from those files when its context passes about 300k tokens, and keeps its workers;
- is woken from outside when it goes silent, by `watchdog.py`, which cron runs every 5 minutes.

Set it up once per machine, after [Quick start](#quick-start):

1. **Install the skills.** The script links them into every agent CLI it finds, so run it again after you install another CLI.

   ```sh
   git clone https://github.com/AhmedMerza/agent-skills.git ~/agent-skills
   ~/agent-skills/scripts/install-skills.sh
   ```

2. **Let leads start workers.** Press `W`, edit the world, tick "Sessions here may start and end their own
   workers" and set the limit. Under the same dialog choose which agents leads may use.

3. **Make the lead's folder**, one per lead. Not under `/tmp`: a reboot may empty it.

   ```sh
   mkdir -p ~/leads/shop && chmod 700 ~/leads/shop
   ```

4. **Start the lead.** Open a Claude Code session in the repo it leads from and say:

   > Use the lead skill in world mode. Your coordination folder is ~/leads/shop. The goal is: …

5. **Start the watchdog.** Needs Python 3.9 or newer. `--repo` is the name of the folder the lead was
   started in, as its name tag shows it. Try it first; it prints what it would do and changes nothing:

   ```sh
   python3 ~/agent-skills/skills/lead/scripts/watchdog.py --repo shop --dir ~/leads/shop --dry-run
   ```

   "nothing to do" is the right answer while the lead works. Then add this line with `crontab -e`:

   ```
   */5 * * * * python3 $HOME/agent-skills/skills/lead/scripts/watchdog.py --repo shop --dir $HOME/leads/shop >> $HOME/leads/shop/watchdog-cron.log 2>&1
   ```

It wakes a lead that has been quiet for 45 minutes (`--quiet`), and sends a desktop alert (`notify-send`,
Linux) if that does not help or if the lead waits on a prompt only you can answer. Everything it does is in
`~/leads/shop/watchdog.log`. `touch ~/leads/shop/PAUSED` stops it; delete the file to go on. It looks for one lead
per repo, a Claude Code session that no other session started: with two in the same repo, it follows the newest.

### Set up a second machine the same way

1. Install the [requirements](#requirements) and log in to each agent CLI once (`claude`, `codex`, …).
2. Follow [Quick start](#quick-start), then the five steps above.
3. To bring your worlds and settings along, stop the server on the new machine and copy `config.json` from
   `~/.config/agent-worlds/` on the old one. Repo paths in it are absolute, so clone the repos to the same
   places or correct the paths; `listen` holds the old machine's own addresses, so correct those too.
   Don't copy the rest of that folder: the token, password and session files belong to one machine.
4. To move a running lead, copy its coordination folder too, start a lead there as in step 4, and
   `touch PAUSED` in the old folder, then end the old lead, so only one is at work.

To check it: start a lead, ask it to start one worker in another repo and report back. The worker should appear with
"team of <lead>", and its result should reach the lead without you typing anything.

## Runs: one task, several agents

Click **New run** at the top (or tick **Run it through steps, each on its own agent** in New
session). The task then goes through
steps, each one a session on the agent you pick, all in the same folder and branch:

| Step | What its agent is told |
|---|---|
| Plan | write the plan to `.aw/run-<id>/plan.md`, no code changes |
| Review plan | review the plan against the code, write `plan-review.md` (APPROVED or CHANGES), fix the plan |
| Build | implement the plan, run the tests, commit |
| Review code | review the commits against the plan, no code changes, write `code-review.md` (APPROVED or CHANGES) |

The default is Plan (your default agent), then Review plan (another installed agent), then Build,
then Review code. You can change, remove or add steps (up to 8).

- **How a step ends.** Its agent calls the `aw_handoff` tool with a summary. Agent Worlds then
  writes a handoff (the same one "Continue in" writes) and starts the next step, whose first message
  names the handoff and repeats the summary.
- **Checkpoints.** A step marked **Check** waits for you: the run shows under Needs you with
  **Start <next step>** and **Stop run**.
- **A step that doesn't hand off.** If a step's turn ends without a handoff (or its session ends),
  the run waits for you the same way. You can talk to the agent, or move on.
- **CHANGES goes back to Build.** When Review code's `code-review.md` starts with CHANGES, the run
  goes back to the Build step before it. A new Build session is told which round it is and gets the
  review to work through, and then the steps after it run again. After 2 rounds back, a review that
  still says CHANGES waits for you. If you move a review on yourself, it goes on as usual.
- **Progress.** The panel of any step's session shows the whole run. Click a step to open its session.
  Each step's character in the room shows its place, like "step 2/4 · Review plan", where it would
  otherwise show the branch.
- **Files stay out of git.** The step files live in `.aw/`, which Agent Worlds adds to the repo's
  `.git/info/exclude`.

Runs are saved in `<home>/runs.json`, so a restart (for example **Update now**) picks them up where they were. Finished runs are kept for a week.

## Requirements

- Node.js 24 or newer (the server is TypeScript run directly by Node; there is no build step)
- git, curl
- tmux (optional, recommended): keeps sessions running across restarts and lets you open them from your own terminal
- [Claude Code](https://claude.com/claude-code) (`claude` on your PATH)
- Optional: [Codex](https://github.com/openai/codex) (`codex`), [Qwen Code](https://github.com/QwenLM/qwen-code) 0.13 or newer (`qwen`) [Kimi Code](https://www.kimi.com/code) 2.1 or newer (`kimi`) [Gemini CLI](https://github.com/google-gemini/gemini-cli) 0.29 or newer (`gemini`) or [Antigravity CLI](https://antigravity.google) 1.4 or newer (`agy`), to start sessions with those instead (see [Other agent CLIs](#other-agent-clis)). A local model through Ollama works for Qwen Code in its OpenAI-compatible mode: set `security.auth.selectedType` to `"openai"` in a workspace `.qwen/settings.json`, and `OPENAI_API_KEY`, `OPENAI_BASE_URL` and `OPENAI_MODEL` in the environment Agent Worlds starts from. Small models (an 8B on an 8 GB GPU, say) are too weak for real agent work.
- A C/C++ toolchain for `node-pty` if no prebuilt binary matches your platform

## Quick start

From the repository folder:

```sh
(cd server && npm install)
(cd web && npm install && npm run build)
bin/agent-worlds start    # keep this running, e.g. in its own tmux window
bin/agent-worlds open     # in another shell: opens the app in your browser, already logged in
```

`open` launches your browser with the login link (it uses `xdg-open`, or `open` on macOS) and
prints the link if it finds no opener. `bin/agent-worlds url` just prints it
(`http://127.0.0.1:4317/?token=...`). The link stores the token in a cookie and redirects to the
app. Then press **`W`** to create your first world and add its repos. Put `bin/agent-worlds` on your PATH if you
like: `ln -s "$PWD/bin/agent-worlds" ~/.local/bin/`.

Click **+ New session** in a room, or from a shell:

```sh
bin/agent-worlds new <worldId> ~/code/repo-a "fix the failing login test"
```

This needs tmux. It creates a tmux session `aw-<repo>-<id>` running `claude` in that folder. Find a world's
id in `~/.config/agent-worlds/config.json`.

## Sessions you start by hand

Sessions started from the app, or with `agent-worlds new`, need nothing extra: they run
`claude --settings ~/.config/agent-worlds/hooks.json` (the server writes that file at start),
so they report to Agent Worlds without touching your Claude settings.

To also see sessions you start yourself with plain `claude`, add the hooks globally. Agent
Worlds never edits your Claude settings: print the block and merge it into the `"hooks"` of
`~/.claude/settings.json` yourself.

```sh
bin/agent-worlds hooks --print
```

Having both is fine: Claude runs an identical hook command only once, and the server also
ignores a byte-identical event that arrives twice at the same moment. Start such sessions
inside tmux if you want the terminal view.

The block wires `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`,
`PostToolUseFailure`, `PermissionRequest`, `Notification`, `Stop`, `StopFailure`,
`SubagentStart`, `SubagentStop` and `SessionEnd` to `bin/aw-hook`. `aw-hook` is safe to leave
installed: when the server is not running it exits silently within about a second, and
`AGENT_WORLDS_DISABLE=1` turns it off for one shell.

## How it works

```mermaid
flowchart LR
  subgraph tmux["one tmux session per Claude (or a pty run by the server, without tmux)"]
    C["claude (the real CLI)"]
  end
  C -- "hook events" --> H["bin/aw-hook (curl)"]
  H -- "POST /api/hook" --> S["Agent Worlds server (Node)"]
  S -- "WebSocket /ws: sessions, cards, worlds" --> B["Browser UI"]
  B -- "Allow, answer, type" --> S
  S -. "held PermissionRequest answered" .-> H
  B <-- "WebSocket /pty (xterm.js)" --> S
  S -- "node-pty runs tmux attach, or shares the server's own pty" --> C
```

- **State** comes from Claude Code hooks. `aw-hook` posts each event to the server, which keeps
  every session's state in memory and pushes changes to the browser over a websocket.
- **Permissions**: the `PermissionRequest` hook is held open until you click allow or deny in
  the browser; the server then returns the decision to Claude. Claude's own prompt is on screen
  in the terminal at the same time, so answering in either place works, whichever comes first.
  `PermissionRequest` hooks get `timeout: 3600` seconds and the server holds each request for up
  to 3540, whether or not a page is open, so a phone that was asleep can still answer. A helper
  agent's request is never held, since Claude shows that prompt only after the hook returns: answer it in the
  terminal. A `claude -p` run has no prompt of its own, so its requests are held only while a page is open.
- **Questions** (`AskUserQuestion`) are answered through the same held `PermissionRequest`
  (`behavior: "allow"` with `updatedInput.answers`), which keeps the terminal question usable too.
- **Typing** from the browser goes in with `tmux send-keys -l` (literal, never through a shell),
  followed by Enter. Without tmux the server writes the text to the session's pty instead.
- **Without tmux** the server starts `claude` itself in a pty and `aw-hook` sends
  `AGENT_WORLDS_PTY` so each event lands on the right session.
- **Catch-up** runs `claude -p --model haiku` on the transcript with `AGENT_WORLDS_DISABLE=1`,
  in restricted mode in an empty temp directory, at most two at a time.

## Keyboard shortcuts

Press `?` in the app for this list. Shortcuts pause while you type in the terminal or a field; the terminal header says
"Typing into Claude" and "shortcuts paused" while it has focus.

| Key | Action |
|---|---|
| `Space` | jump to the next session that needs you |
| `1` - `9` | select the session with that number (the small number on its chip) |
| `N` | new session in the selected session's world |
| `R` | open Recent sessions (resume an earlier session) |
| `C` | catch me up on the selected session |
| `D` | open Changes: the files the selected session changed and their diffs |
| `[` / `]` | in Changes, the previous / next file |
| `W` | open the Worlds panel |
| `M` | mute or unmute the alert sound |
| `T` or `Enter` | type into the selected session's terminal |
| `Ctrl` + `]` | leave the terminal and get the shortcuts back (`Esc` still goes to Claude) |
| `?` | show the shortcuts |
| `Esc` | close the dialog or panel |

![The keyboard shortcuts overlay](docs/media/shortcuts.png)

## Configuration

Settings live in `~/.config/agent-worlds/config.json` (set `AGENT_WORLDS_HOME` to use another
folder). You rarely need to edit it: worlds are managed in the app and saved there. Restart the
server after editing by hand. `bin/agent-worlds init` writes a starter file with no worlds.

| Key | Default | Meaning |
|---|---|---|
| `port` | `4317` | port to listen on |
| `host` | `"127.0.0.1"` | single address to bind; ignored when `listen` is set |
| `listen` | `["127.0.0.1"]` | addresses to bind. Add a private VPN address (for example a Tailscale `100.x.y.z`) to reach it from your phone |
| `extraHosts` | `[]` | extra `host:port` origins allowed to call the server, for example `"localhost:5190"` when running the web UI's Vite dev server |
| `userSettingsPath` | `~/.claude/settings.json` | where "Always allow: everywhere" writes its rule |
| `claudeBin` | `"claude"` | the Claude Code binary used for new sessions and catch-up summaries |
| `defaultAgent` | `"claude"` | the CLI new sessions start with: `claude`, `codex`, `qwen`, `kimi`, `gemini` or `agy`. Set it with "Make default" in the New session dialog. Falls back to Claude when the chosen CLI is not installed |
| `spawnAgents` | unset | the agents leads may start with `aw_spawn`, in preference order, and their models: `{ "codex": [], "kimi": [] }` (`[]` for any model; an agent left out is off; when `aw_spawn` names none, the agent with fewer workers is used, breaking ties by this order). Unset: every installed agent, any model. Set it in Manage worlds |
| `worktreesDir` | unset | an existing folder for new worktrees, for example on a second disk: `"/data/worktrees"` puts those of `/src/app` in `/data/worktrees/src/app-worktrees/`. Unset: next to the repo, in `<repo>-worktrees/`. Existing worktrees stay where they are |
| `contextLimit` | `1000000` | context window used for the context % (usage past it, or a `[1m]` model id, counts as 1M) |
| `worlds` | `[]` | `{ "id", "name", "color", "repos": [...] }` entries, normally managed in the app. `id` is lower-case letters, digits and `-`; each repo belongs to at most one world |
| `worlds[].leadSpawn` | `false` | let sessions in this world start and end their own worker sessions (`aw_spawn`, `aw_stop`; see [Leads that start their own workers](#leads-that-start-their-own-workers)). Set it in Manage worlds or by hand |
| `worlds[].maxSpawned` | `6` | the most sessions (a run counts as one) started by `aw_spawn` open in this world at once |

Rules written by "Always allow" use Claude Code's permission syntax: "In `<repo>`" goes to
`<repo>/.claude/settings.local.json`, "In the `<world>` world" to every repo of that world,
"Everywhere" to `userSettingsPath`. Existing content is kept, and a file that is not valid JSON
is never touched.

Other environment variables: `AGENT_WORLDS_HOME` (config folder) and `AGENT_WORLDS_DISABLE=1`
(turn the hook off for one shell).

## Security

- The server binds `127.0.0.1` by default. **Do not expose it on a network**: the terminal view
  is a full shell as your user, and allowing a permission runs commands on your machine. If you
  add an address to `listen` for phone use (**Connect a device** does this for you), prefer one only
  you can reach (a private VPN such as Tailscale). A LAN address is plain HTTP: anyone on that
  network who can watch the traffic can take the login cookie, and with it your shell.
- **Why a token on localhost?** Anyone else logged in to the same machine can reach `127.0.0.1`,
  and the terminal is a shell as you.
- Every HTTP route and both websockets require the token (cookie `aw_token` or header
  `X-AW-Token`). The login cookie lasts a year, so you only enter the token again after clearing
  cookies or changing it. The token is in `~/.config/agent-worlds/token` (mode 0600). To change
  it, use **Sign out all other browsers** on the Devices page (for a lost or stolen device): every
  other browser is signed out, older token links and QR codes stop working, and running agents
  switch to the new token on their next call, since their hooks read the file each time. Deleting
  the file and restarting also works. The PWA manifest and icons are the only files served without it.
- Requests that carry an `Origin` header, and the `Host` of every request, must be the server's
  own host:port or an `extraHosts` entry (otherwise 421 "unknown host").
- Live state is in memory, while the identities needed to recover managed conversations are saved
  in `<home>/recovery.json`. A server restart re-adopts agents still running; after a computer
  restart, the page offers to resume the interrupted conversations.
If a conversation no longer belongs in the recovery list (for example, its folder was removed),
**Dismiss reminder** (on the banner for all of them, or per row in **Review individually**) removes
the reminder without deleting the CLI's saved conversation. When **Resume all** leaves sessions
behind, the banner says why.

## Troubleshooting

- **A session does not show up.** Is the server running (`bin/agent-worlds url` prints its
  address)? Sessions you started by hand only appear if the hooks are installed
  ([above](#sessions-you-start-by-hand)); Claude Code reads its hooks when it starts, so quit
  and start `claude` again after adding them. Sessions it cannot place in a world appear under
  **Unsorted**.
- **A card can only be answered in the terminal.** That request is no longer held by the server
  (it waited for more than 59 minutes), or its agent only takes answers in its terminal (Codex, Qwen Code,
  Kimi Code). Click **Open its terminal** and answer the agent's own prompt; on a touch screen, the keys under
  the terminal (Esc, Tab, ↑, ↓, Space, Enter) work its menus.
- **A session stays in the lounge while compacting.** The compacting hooks (`PreCompact`,
  `PostCompact`) are newer than your global hooks block. Sessions started from the app pick them
  up by themselves; if you installed the hooks globally, print the block again and merge it in.
- **A new session seems stuck.** Claude may be asking to trust the folder. The session shows as
  "starting" until its first event; answer the question in its terminal panel once.
- **The terminal says the session is view-only.** You started it by hand in a terminal that is not
  tmux. Cards still work; start it in tmux (or from the app) for a live terminal.
- **No permission cards appear.** Your Claude default permission mode is `auto` or bypass, so
  Claude never asks. Pick "Ask before every action" under **Permissions** when you start a session
  to override it for that session. `acceptEdits` mode also gives no cards for file edits. Agent Worlds only
  sees what Claude asks.
- **"unknown host" (421).** The server only answers its own address. Add the `host:port` you
  are using (for example a tunnel under another name) to `extraHosts` in the config and
  restart.
- **An old link says it no longer works.** The token changed. Run `bin/agent-worlds open` on the
  machine running the server for a fresh link.
- **"Always allow: In <repo>" and worktrees.** The rule is written to the main repo's
  `.claude/settings.local.json`. Claude Code 2.1.211 or newer applies it in that repo's
  worktrees too.
- **My phone does not offer "Install app".** Browsers only offer installation over https or on
  localhost, so a plain `http://100.x.y.z:4317` address works in the browser but will not
  install. Put the server behind an https proxy on your private network (for example
  `tailscale serve`) if you want the installed app on a phone.
- **`vite dev` gets "forbidden" errors.** Add `"localhost:5190"` to `extraHosts` and restart the server.

## Development

From the repo root:

```sh
npm run install:all                  # npm ci in server/ and web/
npm test                             # server + web tests
npm run typecheck                    # tsc (server) and vue-tsc (web)
npm run build                        # type-check and build the UI into web/dist
```

Or per package:

```sh
npm --prefix server test             # server unit and HTTP tests (isolated tmux and home)
npm --prefix server run typecheck    # tsc --noEmit
npm --prefix web test                # web unit tests (vitest)
npm --prefix web run build           # type-check and build the UI into web/dist
npm --prefix web run mock            # fake server on :4322 (random state changes)
npm --prefix web run dev             # Vite on :5190, proxying to the mock
```

The mock server (`web/mock/server.mjs`) is what the media above was recorded from. Useful
switches: `MOCK_DEMO=1` (a fixed two-world scenario driven by `POST /api/demo/ask` and
`/api/demo/done`), `MOCK_DEMO=worlds` (the same sessions with no worlds yet), `MOCK_EMPTY=1`
(no worlds), `MOCK_NOTICK=1` (no random state changes) and `MOCK_ECHO=1` (plain echo terminal).

## License

MIT, see [LICENSE](LICENSE).
