# Feeds

Every track and bus that sends to a bus, in LUNA's side panel, whichever send slot it uses.

LUNA's Bus Spill shows the tracks whose main output goes to a bus, never the ones that reach
it through a send. And sends only line up on the mixer when every track uses the same slot.
Feeds lists them all in one place.

![Feeds in LUNA's side panel, showing the two sends that feed a PLATE bus, each with its color, slot, mute, pre/post, send level and meter](https://raw.githubusercontent.com/midfield23/Feeds/main/.github/screenshot.png)

- **Pick a bus.** Feeds follows the bus selected in LUNA. Clicking a track keeps the bus you
  were on. Choose a bus from the menu to pin it; **Follow** goes back to following.
- **Every source, any slot.** One row for each track or bus whose send_0 to send_7 goes to that
  bus. The tag (S1 to S8) says which slot. A channel that sends to the bus from two slots gets
  two rows.
- **Per source:** name and colour, the send level fader (double-click for LUNA's default), mute,
  and pre/post. Every fader drag or click is one undo step in LUNA. A thin meter under each
  fader shows the send's level (**⋯ > Hide meters** turns them off).
- **Live.** Sends added, removed, moved to another slot or pointed at another bus show up at once.
- Click a source's name to select it in LUNA.

Not in v1: a whole-session send graph, creating sends, and a per-track view of where it sends.

## Install

**[Download the latest release](https://github.com/midfield23/Feeds/releases/latest)**, then double-click `Feeds.lunaaddon`. LUNA installs it.

Requires LUNA 3.1.2 or later. In a session choose **Add Ons > Browsers > Feeds** (Timeline
or Mixer page). Feeds can also open as a floating window, if your LUNA lets you move an Add On
between hosts.

## Develop

Built with Universal Audio's LUNA Builder SDK, expected at `~/luna-builder-sdk` (built,
with `dist/`). From this folder:

```sh
npm install
npm run vendor            # copy the SDK's script-tag bundle into vendor/
npm test                  # against the SDK's mock engine; LUNA is not needed
npx ua-builder serve      # http://localhost:8790/ ; with LUNA running it shows live data
npx ua-builder pack       # build Feeds.lunaaddon, then double-click it to install
```

To try a build in LUNA, install the packed `Feeds.lunaaddon` (double-click it). On macOS,
`npx ua-builder install`, which symlinks this folder into LUNA's Add Ons folder,
listed Feeds but left its Browser panel blank (LUNA's grey, no page at all). The cause is not
pinned down; installing the `.lunaaddon` instead works.

| File | Purpose |
|---|---|
| `manifest.json` | What LUNA reads: id, side-panel target, entry page. |
| `index.html` | The page and its styles. |
| `logic.js` | Channels, buses, the send scan and which bus to show. No DOM; the tests cover it. |
| `main.js` | DOM wiring: connect, follow the session and selection, render the rows, bind the controls. |
| `tests/` | Vitest against `Luna.MockEngine`. |

### How it finds sources

LUNA has no "what sends to this bus" query. Feeds reads every channel's eight send slots and
keeps the ones whose destinations include the bus. Each channel node and each send slot is
watched on its own, never recursively, because every output has a meter below it that pushes
about 30 times a second. A row's controls are watched only while the row is shown, and its
meter only while meters are on.

Feeds stores nothing in the session. The bus choice, Follow and the meter switch are kept in
the panel's own local storage.

### Release

1. Bump `version` in `manifest.json` and `package.json`.
2. `npm test`, then `npx ua-builder pack`.
3. Tag `vX.Y.Z` and publish a GitHub release with `Feeds.lunaaddon` attached.

The id `com.tobaccoroadstudios.feeds` never changes after the first release.

## Licence

Feeds is free software under the [GNU General Public License v3.0](LICENSE). See [NOTICE](NOTICE) for trademarks and credits. The package also includes UA's LUNA Builder SDK bundle (`vendor/luna.global.js`), which is under the Apache License 2.0. Its `LICENSE` and `NOTICE` ship beside it in `vendor/`.

## Credits

Built with [UA's LUNA Builder SDK](https://github.com/uaudio-labs/luna-builder-sdk). Made by John Mulholland at [Tobacco Road Studios](https://tobaccoroadstudios.com).
