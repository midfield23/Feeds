// Feeds: logic that does not touch the DOM, so tests can exercise it against Luna.MockEngine.
//
// LUNA has no "what sends to this bus" query, so Feeds builds the list itself: every track and
// bus has eight send slots (send_0..send_7), and each slot lists its destinations. A channel
// feeds a bus when any of its slots names that bus as a destination, whichever slot it is.

const ID = 'com.tobaccoroadstudios.feeds';

const Feeds = {
  ID,
  /** LUNA's send slots per channel. */
  SLOTS: 8,

  // ---- channels -------------------------------------------------------------------------

  /** What a channel is: track, bus, folder or master. */
  kind(ch) {
    if (ch instanceof Luna.Bus) return ch.isMaster ? 'master' : ch.isFolder ? 'folder' : 'bus';
    return 'track';
  },

  /** A channel the user works with: no click, count-in, cue, input or monitor channels. */
  isUserChannel(ch) {
    if (ch instanceof Luna.Bus) {
      const t = ch.busType.value;
      return t === 'aux' || t === 'master';
    }
    const t = ch.trackType.value;
    return t !== 'click' && t !== 'count_in';
  },

  /** A bus that sends can go to: an aux bus (a return) or a folder. Never the master or a cue. */
  isTarget(ch) {
    return ch instanceof Luna.Bus && ch.busType.value === 'aux' && !ch.isMaster;
  },

  /** A track colour (packed ARGB integer) as CSS, or '' when the channel has none. */
  colorCss(argb) {
    if (typeof argb !== 'number' || argb >>> 24 === 0) return '';
    return `rgb(${(argb >>> 16) & 255}, ${(argb >>> 8) & 255}, ${argb & 255})`;
  },

  /** Every user channel in LUNA's order. */
  channels(session) {
    return session.channelsInOrder.filter((ch) => Feeds.isUserChannel(ch));
  },

  /** Find a track or bus by id. */
  channel(session, id) {
    return session.tracks.byId(id) ?? session.buses.byId(id);
  },

  /** The buses the picker offers, in LUNA's order: `[{ id, name, color, kind }]`. */
  targets(session) {
    return Feeds.channels(session)
      .filter((ch) => Feeds.isTarget(ch))
      .map((ch) => ({ id: ch.id, name: ch.name.value ?? ch.id, color: Feeds.colorCss(ch.color.value), kind: Feeds.kind(ch) }));
  },

  /**
   * Fetch each channel's outputs (send slots and their routing). Call when the channel list
   * changes; a channel already loaded is not fetched again.
   */
  async load(session) {
    await Promise.all(Feeds.channels(session).map((ch) => ch.outputs.load().catch(() => {})));
  },

  /**
   * Follow one channel: its own properties (name, colour) and each send slot's routing. Every
   * node is watched on its own, never recursively: below each output sits a meter that pushes
   * ~30 times a second. Resolves `ready` once loaded; call `release` when done.
   */
  watchChannel(ch) {
    const watches = [ch.watch()];
    const sends = () => ch.outputs.items.filter((o) => o.isSend);
    const ready = Promise.all([watches[0].ready, ch.outputs.load()]).then(async () => {
      for (const send of sends()) watches.push(send.watch());
      await Promise.all(watches.map((w) => w.ready));
    });
    return {
      ready,
      release: () => {
        for (const w of watches) w.release();
      },
    };
  },

  // ---- sends ----------------------------------------------------------------------------

  /** A channel's send slots, send_0 first. Empty until its outputs are loaded. */
  sendsOf(ch) {
    return ch.outputs.items.filter((o) => o.isSend).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  },

  /** Whether a send routes to `busId` (a send can route to more than one bus). */
  routesTo(send, busId) {
    return send.list().some((d) => d.busUid === busId);
  },

  /**
   * Every send that feeds `busId`, in LUNA's channel order, then slot order:
   * `[{ key, channelId, name, color, kind, slot, send }]`. A channel that sends to the bus
   * from two slots has two rows.
   */
  sources(session, busId) {
    if (!busId) return [];
    const rows = [];
    for (const ch of Feeds.channels(session)) {
      if (ch.id === busId) continue;
      for (const send of Feeds.sendsOf(ch)) {
        if (!Feeds.routesTo(send, busId)) continue;
        rows.push({
          key: `${ch.id}:${send.id}`,
          channelId: ch.id,
          name: ch.name.value ?? ch.id,
          color: Feeds.colorCss(ch.color.value),
          kind: Feeds.kind(ch),
          slot: send.index,
          send,
        });
      }
    }
    return rows;
  },

  /** A signature of who feeds `busId`, to tell whether the row list changed. */
  signature(rows) {
    return rows.map((r) => r.key).join('|');
  },

  // ---- which bus ------------------------------------------------------------------------

  /**
   * The bus LUNA's selection points at, or null. `session.focusedTrack` skips buses, so this
   * reads the context itself: the last clicked channel when it is a bus, else the first bus
   * in the selection.
   */
  selectedBusId(session) {
    const ok = (id) => {
      const ch = typeof id === 'string' ? session.buses.byId(id) : undefined;
      return ch !== undefined && Feeds.isTarget(ch);
    };
    const last = session.context.lastSelectedTrack.value;
    if (ok(last)) return last;
    return (session.context.selectionTracks.value ?? []).find(ok) ?? null;
  },

  /**
   * The bus to show. Following, it is the selected bus; when the selection holds no bus (a
   * track was clicked) the bus already shown stays. Not following, it is the picked bus.
   * Either way a bus that no longer exists falls back to the first bus in the session.
   */
  resolveBus(session, { follow, picked, shown }) {
    const exists = (id) => typeof id === 'string' && Feeds.targets(session).some((t) => t.id === id);
    const order = follow ? [Feeds.selectedBusId(session), shown, picked] : [picked, shown];
    for (const id of order) if (exists(id)) return id;
    return Feeds.targets(session)[0]?.id ?? null;
  },

  /** Select one channel in LUNA, as a click on it would. */
  async select(session, id) {
    await session.context.selectionTracks.set([id]);
    await session.context.lastSelectedTrack.set(id);
  },

  // ---- source controls ------------------------------------------------------------------

  /** Mute or unmute a send. One undo entry. */
  toggleMute(send) {
    return send.mute.toggle();
  },

  /** Switch a send between pre- and post-fader. One undo entry. */
  togglePre(send) {
    return send.preFader.toggle();
  },
};

globalThis.Feeds = Feeds;
