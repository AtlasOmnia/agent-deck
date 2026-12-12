# Agent Deck, by Atlas Omnia

An agent-first sidebar plugin for [Hermes Agent](https://github.com/NousResearch/hermes-agent) Desktop's
redesigned interface. An independent community plugin, not made by Nous Research.

> Using the **classic** interface? Install [Hermes Go-To](https://github.com/AtlasOmnia/hermes-goto),
> the classic edition, instead.

Three columns at most: **your agents**, then the selected agent's **main chat** with **all of its
chats**, then the conversation. Hermes's own places (All chats, Group chats, Inbox, Connections,
Hermes Market, Library, Routines, Settings) live in one **Go-To** menu, and plugin pages live in an
**Apps** menu beside it, so the window stays usable in landscape and on small screens.

The agent list sits in the app's own left menu and is drawn in the redesign's style. The menu's own buttons (Chats, Agents, Hermes Market, Inbox) move into Go-To, so
the menu holds just search, your pinned chats and the agents; Go-To and Apps head the chats column
beside it. Folding the menu leaves the pinned chats as small titled chips and the agents' avatars.

![Agent Deck in the redesigned interface: pinned chats and agents in the left menu, the selected agent's chats with Go-To and Apps on top, and the conversation](docs/images/overview-redesign.png)

<sub>Screenshots show made-up sample agents and chats, rendered by the real plugin in a test
copy of Hermes. "Example Plugin" is a stand-in page.</sub>

| Go-To menu | Apps menu | Left menu folded |
| --- | --- | --- |
| <img src="docs/images/goto-redesign.png" alt="Go-To menu: All chats, Group chats, Inbox, Manage agents, Connections, Hermes Market, Library, Routines and Settings" width="250"> | <img src="docs/images/apps-redesign.png" alt="Apps menu: plugin pages, Add this page and Manage plugins" width="250"> | <img src="docs/images/folded-redesign.png" alt="The left menu folded: pinned chats as small titled chips above the agents' avatars" width="250"> |

## Features

- **Agent list**: every agent on the connection, with avatars, a "new activity" dot,
  a working spinner, and a "needs you" marker.
- **Clicking an agent** starts a blank new chat with it, ready to type, and lists its chats.
- **Chats column**: the selected agent's card with **Main chat** (one click back to it), New chat,
  Settings, its pinned chats, then its chats grouped Today / Yesterday / This week / Earlier.
  Searchable.
- **Fits the window**: the chats get their own column only while the conversation keeps at least
  560 px. Below that, clicking an agent slides to its chats in the same column. Turn off
  *Chats in their own column* to always use one column.
- **Pinned chats** are Hermes's own pins (the same ones the Chats list shows). Each agent's pins
  sit above its chats, and every pin is also listed above All agents in the left menu (on by
  default; turn off *Pinned chats in the agent list* in the filter menu to hide them). Folding the
  menu turns them into small chips with the chat's first words and the agent's avatar (hover for
  the full title). Pinned chats are one compact line: the title and its age, in bold while they
  have something you haven't seen. Pin or unpin from any chat row. Agent Deck remembers
  each pin and unpin you make here, because Hermes can only save pins for the window's own agent
  and can put an old pin back when it starts.
- **Pinned agents**: right-click an agent (or drag it) to pin it.
- **Reorder** agents, pinned chats and whole sections: drag, the arrow buttons in
  *Reorder* mode, or Alt+Up / Alt+Down on a focused agent. Up / Down / Home / End move between
  agents.
- **Agents in the left menu**: turn off *Agents in the left menu* in the filter menu
  to put the list in its own column beside the menu instead.
- **Left menu buttons in Go-To**: the menu's Chats, Agents, Hermes Market and Inbox
  buttons (and Agent Deck's own) are hidden while the agents are in the menu; Go-To opens the same
  places. Clicking any agent brings its chats back from anywhere, including Go-To > *All chats*.
  Turn off *Move Chats, Agents, Market, Inbox into Go-To* to keep the buttons.
- **Agent Deck button**: when the left menu keeps its buttons, an Agent Deck button there brings
  the agents and chats back from anywhere.
- **Filter and view** (funnel button): show All / New / Working / Needs you; sort by
  My order / Recent / A-Z; Compact, Comfortable (default) or Detailed rows.
- **Go-To** holds Hermes's own places: All chats, Group chats (group and bot-to-bot chats),
  Inbox, Manage agents, Connections, Hermes Market, Library, Routines and Settings.
- **Apps menu** for plugins: every plugin page on the app's left menu moves into Apps on its own,
  with its icon (turn off *Move plugin pages into Apps* to keep them in the menu), plus pages you
  save with *Add this page*. *Manage plugins* opens the plugin list.
- **Bell**: unread count from the scheduled-reports Inbox, with a quick list and
  *Mark all read*.
- **Mark all read** (double check) clears the new-activity dots.
- Optional: tuck Connections, Library and Routines out of the left menu into Go-To.

## Requirements

- Hermes Desktop with the redesigned interface. Tested with a Hermes build from December 2026
  (`28e99c8`); older redesign builds did not show plugin panes. For the classic interface use
  [Hermes Go-To](https://github.com/AtlasOmnia/hermes-goto).
- Agent Deck's chats column takes the place of the app's own chat list. Cmd+B
  (or *Hide chats*) folds it away. The SDK has no supported way to add to the app's left menu, so
  Agent Deck places its agent list there itself. If a Hermes update changes that menu, the list
  falls back to its own column beside the menu.
- Below 1024 px the app shows the chats column as a sheet (*Show chats*). The agents stay in
  the left menu; clicking one starts a new chat with it.
- On a tall, narrow (portrait) window the chats column may need a smaller zoom (about 90%).
- Hermes itself can only save pin changes for the window's own agent, and can restore an old pin
  when it starts. Agent Deck keeps your pins and unpins as you made them; Hermes's own Chats list
  may still show the old pin.

## Install

**Install link** (opens Hermes, shows the exact commit for review, then installs and enables):

```
hermes://plugin/install?repo=AtlasOmnia/agent-deck&enable=1
```

**Manual install**: copy `desktop/plugin.js` from this repo to

```
<HERMES_HOME>/desktop-plugins/hermes-goto/plugin.js
```

(`~/.hermes` on macOS and Linux, `%USERPROFILE%\.hermes` on Windows). It is on as soon as it is
installed (switch it off in **Hermes Market > Plugins**). The app's own Chats list is one Go-To item
away.

**Web view** (a browser pointed at a Hermes host): install the plugin on the host. Each browser
keeps its own view settings (agent order, pinned agents, filters), and signing in to the web view
again can reset them. Pinned chats come from Hermes, so they are never lost.

To remove it, turn it off in the plugin list, or delete the folder.

Agent Deck grew out of [Hermes Go-To](https://github.com/AtlasOmnia/hermes-goto), now the classic
edition. Both use the plugin id and folder `hermes-goto`, so install one or the other, not both;
switching keeps your saved settings.

## What it reads and stores

- It reads the agent roster, each agent's saved chats, live session status and the Inbox
  through the Desktop plugin SDK, over the window's existing connection. It sends nothing
  anywhere else and has no network code of its own.
- Chat lists are read from saved history, so opening an agent does not start that agent's backend.
- Preferences (order, pins, filters, density, read markers, and your recent pin and unpin
  changes with the chat titles) are kept in the plugin's own local storage on this machine.
- It reads the left menu's plugin buttons (their labels and icons) to list them in
  Apps, and hides them from the menu while *Move plugin pages into Apps* is on.

## For plugin authors: list your pages in Apps

A page you register with a `sidebar.nav` button shows up in Apps by itself, with its icon.

## Develop

```sh
npm test          # unit tests for src/core.mjs (Node 20+)
npm run build     # writes desktop/plugin.js from src/
npm run demo      # serves demo/ at http://127.0.0.1:4317/demo/ with sample data
```

`demo/` renders the built plugin outside Hermes with a stand-in SDK and sample agents, in the
classic layout (`?theme=dark`, `?density=detailed`, `?columns=2`). It is only for quick checks and is
not part of the plugin.

`src/core.mjs` is pure state logic with no imports. `src/app.mjs` holds the views and data adapter.
The build inlines core into one file, because the Desktop loader allows only the SDK and React as imports.
Commit the rebuilt `desktop/plugin.js` with any source change; CI checks that it matches.

## License

Apache-2.0. See [LICENSE](LICENSE).