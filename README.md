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

![Agent Deck with pinned chats, the coder agent’s conversations, toolbar notifications and Kestrel beside a reply](docs/images/overview-redesign.png)

Open **Apps → Agent Deck** to change the layout or turn on **Animated companion**. The companion is off by default. The bell beside **Search chats** shows unread notifications; the document-and-clock icon opens scheduled reports.

| Go-To | Apps | Agent Deck settings | Folded sidebar |
| --- | --- | --- | --- |
| <img src="docs/images/goto-redesign.png" alt="Go-To with Update available above Settings" width="230"> | <img src="docs/images/apps-redesign.png" alt="Apps with Agent Deck above the other plugin pages" width="230"> | <img src="docs/images/settings-redesign.png" alt="Agent Deck settings with Kestrel enabled, medium size, normal activity and sound off" width="230"> | <img src="docs/images/folded-redesign.png" alt="Folded agent sidebar beside the chat list and notification bell" width="230"> |

<sub>These screenshots show the built plugin in a simulated Hermes redesign with sample agents, chats and notifications. The overview shows the optional Kestrel companion.</sub>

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
- **Beside Search chats**, in this order: **Mark all read** (double check; clears the agent's
  new-activity dots), the app's own **Notifications** bell, **Scheduled reports** and **New chat**.
  - *Notifications* is the bell from the foot of the app's left menu. It shows the app's unread
    count, live, and only while it is above zero. Clicking it opens the app's own tray, beside the
    chats column; Esc returns focus to the bell.
  - *Scheduled reports* (a page with a clock) has its own unread count from the scheduled-reports
    Inbox, a quick list, *Mark all read* and *Open Inbox*.
- **Update and Settings in Go-To**: while the app offers an update, Go-To shows it just above
  Settings, with the app's own label (*Update available*, then the download or restart steps), and a
  dot on the Go-To button. Choosing it opens the app's Updates window, as the left menu's row does.
  Go-To always has exactly one *Settings*.
- **A tidier left-menu foot**: while those replacements are on screen, the foot's Notifications,
  Update and Settings rows are hidden. The other foot rows stay. So does a Settings row that opens a
  menu of its own, as some older builds have. The rows come back as soon as the replacements leave
  the screen: on a page without the chats column, in a closed sheet on a small window, if the app
  changes those rows, or when Agent Deck is turned off.
- Optional: tuck Connections, Library and Routines out of the left menu into Go-To.
- **Animated companion** (off by default): turn on *Animated companion* in **Apps → Agent Deck** or the filter menu for an
  original winged, armored flyer. It perches by the composer while you type, fires a bolt when you
  send, patrols while the agent thinks, follows the reply as it streams, and celebrates (or
  droops on an error) when the reply ends. Choose the character (Kestrel or Aurora), size, activity
  (Subtle, Normal, Cinematic) and optional quiet sound effects. When it rests it keeps off the
  newest reply, your newest prompt and the composer (in a narrow window filled by the reply it
  tucks against the right edge). It never takes clicks or focus, pauses in hidden windows, follows
  *Reduce motion*, and leaves nothing running when turned off.

## Requirements

- Hermes Desktop with the redesigned interface. Earlier versions of Agent Deck were tested with
  Hermes `28e99c8`. The 0.4.0 companion and navigation changes were tested in an isolated browser
  with simulated chat events, not in a live desktop session. For the classic interface use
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
- From the left menu's foot it reads the Notifications bell's label, unread count and open state,
  and the Update row's label. Clicking the replacements presses the app's own buttons. Agent Deck
  never moves or edits those rows; it hides them with a page style that goes away with the plugin.
- The animated companion, while on, uses only chat event types, session and turn ids, reply status
  and where the composer, the newest prompt and the newest reply sit on screen. It never reads
  message or draft text and makes no requests. Its sounds are synthesized locally, and only when you
  turn sound on.

## For plugin authors: list your pages in Apps

A page you register with a `sidebar.nav` button shows up in Apps by itself, with its icon.

## Develop

```sh
npm test          # unit tests (Node 20.6+; module stubs use module.registerHooks, else module.register)
npm run build     # writes desktop/plugin.js from src/
npm run demo      # serves demo/ at http://127.0.0.1:4317/demo/ with sample data
npm run smoke:flight  # browser smoke of the built companion and navigation (needs Chrome and a local React)
```

`demo/` renders the built plugin outside Hermes with a stand-in SDK and sample agents, in the
classic layout (`?theme=dark`, `?density=detailed`, `?columns=2`). It is only for quick checks and is
not part of the plugin.

`npm run smoke:flight` loads the built `desktop/plugin.js` into `demo/flight.html`, a fixture chat
page that uses the app's composer and thread slot names. It runs in a headless Chrome with a
temporary profile and no network beyond 127.0.0.1. It drives the page with real keys, clicks and
scrolls plus synthetic chat events. It checks the settings, the default-off state, the guards
against other chats and replays, the hidden tab, reduced motion, a narrow window, navigation,
disable, reset, unload and reload. It checks that the resting flyer keeps off the newest reply,
prompt and composer at 1280×800, 900×700 and 420×760 (also after scrolling, and with the edge
retreat when a reply fills the narrow view), and that the send bolt and the completion roll show in
real frames. It compares frame pacing and input lag with the companion off, on, then off. Screenshots, motion sheets and `results.json` go to
`$TMPDIR/agent-deck-flight-smoke-*` (or `--out DIR`). React comes from a local install: pass
`--react-from DIR` (a folder where `react` and `react-dom` resolve). By default it uses Hermes
Desktop's checkout under `~/.hermes`, read-only. Use `--chrome PATH` for another browser, or `--serve`
to only serve the fixture page. This is a fixture, not the Hermes plugin loader or a live chat.

The same run then loads the plugin into `demo/nav.html`, a stand-in for the redesigned shell. Its
left-menu foot copies the DOM of the app's Notifications, Update and Settings rows, and the tray
opens and closes like the app's. The checks cover:
- the order beside Search chats, and the Notifications count going 2, then 0 when the tray opens,
  then positive again;
- real clicks on every control (each opens only its own thing), Tab, Enter and Esc;
- Update appearing, changing label and going in Go-To, and exactly one Settings;
- app and Agent Deck re-renders, a Settings row with its own menu;
- page routes, the folded menu, 900×700 and 420×760 (sheet closed and open);
- a changed foot, unload and reload.

Results go to `nav/` in the same evidence folder. `--only nav` or `--only flight` runs one part.
This is also a fixture: the real app's rows were read from its source, not driven.

`src/core.mjs` is pure state logic with no imports. `src/app.mjs` holds the views and data adapter.
`src/flight.mjs` (motion) and `src/flyer.mjs` (the drawn character) are the animated companion.
The build inlines all of them into one file, flight and flyer as isolated namespaces, because the
Desktop loader allows only the SDK and React as imports.
Commit the rebuilt `desktop/plugin.js` with any source change; CI checks that it matches.

## License

Apache-2.0. See [LICENSE](LICENSE).