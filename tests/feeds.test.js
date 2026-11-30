// Runs against Luna.MockEngine: no LUNA needed. `npm test`.
import { describe, expect, it } from 'vitest';
import { Luna } from '@uaudio/luna-builder-sdk';

globalThis.Luna = Luna; // the page's scripts are classic scripts that read the Luna global
await import('../logic.js');
const Feeds = globalThis.Feeds;

const BASE = '/sessions/abc';
const CTX = `${BASE}/contexts/main`;

/** A session with three tracks, two returns and a folder, every channel followed as main.js does. */
async function connected() {
  const engine = new Luna.MockEngine();
  engine.addSession('abc', { name: 'Demo', tracks: ['Vocal', 'Bass', 'Drums'] });
  engine.addBus('abc', 'verb', { name: 'Verb', busType: 'aux', color: 0xff3366cc });
  engine.addBus('abc', 'delay', { name: 'Delay', busType: 'aux' });
  engine.addBus('abc', 'drumbus', { name: 'Drum Bus', busType: 'aux' });
  engine.setValue(`${BASE}/buses/drumbus`, 'folder_mode', 'summing');
  await engine.settled();
  const luna = await Luna.connect({ port_: engine.port() });
  const session = await luna.session();
  const watches = [session.watch(), session.tracks.watch(), session.buses.watch(), session.context.watch()];
  await Promise.all(watches.map((w) => w.ready));
  await Feeds.load(session);
  await Promise.all(Feeds.channels(session).map((ch) => Feeds.watchChannel(ch).ready));
  return { engine, luna, session };
}

const send = (session, channelId, slot) => Feeds.channel(session, channelId).outputs.byId(`send_${slot}`);

async function route(engine, session, channelId, slot, busId) {
  await send(session, channelId, slot).assign(busId);
  await engine.settled();
}

async function select(engine, ids, last = ids[0] ?? null) {
  engine.setValue(CTX, 'selection_tracks', ids);
  engine.setValue(CTX, 'last_selected_track', last);
  await engine.settled();
}

const names = (session, busId) => Feeds.sources(session, busId).map((r) => `${r.name}:${r.slot}`);

describe('buses', () => {
  it('offers aux buses and folders, never the master or a cue bus', async () => {
    const { session } = await connected();
    const list = Feeds.targets(session).map((t) => [t.name, t.kind]);
    expect(list).toEqual([
      ['Verb', 'bus'],
      ['Delay', 'bus'],
      ['Drum Bus', 'folder'],
    ]);
    expect(Feeds.targets(session)[0].color).toBe('rgb(51, 102, 204)');
  });
});

describe('sources', () => {
  it('finds a send to the bus in any slot', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Vocal', 0, 'verb');
    await route(engine, session, 'Bass', 5, 'verb');
    await route(engine, session, 'Drums', 7, 'verb');
    await route(engine, session, 'Drums', 1, 'delay');
    expect(names(session, 'verb')).toEqual(['Vocal:0', 'Bass:5', 'Drums:7']);
    expect(names(session, 'delay')).toEqual(['Drums:1']);
    expect(names(session, 'drumbus')).toEqual([]);
  });

  it('lists a bus that sends to another bus', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'delay', 2, 'verb');
    expect(Feeds.sources(session, 'verb')).toMatchObject([{ channelId: 'delay', name: 'Delay', kind: 'bus', slot: 2 }]);
  });

  it('gives one row per slot when a channel sends to the bus twice', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Vocal', 0, 'verb');
    await route(engine, session, 'Vocal', 3, 'verb');
    expect(names(session, 'verb')).toEqual(['Vocal:0', 'Vocal:3']);
    expect(new Set(Feeds.sources(session, 'verb').map((r) => r.key)).size).toBe(2);
  });

  it('finds a send routed to several buses at once', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Vocal', 4, 'verb');
    await route(engine, session, 'Vocal', 4, 'delay'); // LUNA appends (fact 43)
    expect(names(session, 'verb')).toEqual(['Vocal:4']);
    expect(names(session, 'delay')).toEqual(['Vocal:4']);
  });

  it('follows sends being removed and retargeted', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Vocal', 0, 'verb');
    await route(engine, session, 'Bass', 1, 'verb');
    expect(names(session, 'verb')).toEqual(['Vocal:0', 'Bass:1']);

    await send(session, 'Bass', 1).unassign();
    await engine.settled();
    expect(names(session, 'verb')).toEqual(['Vocal:0']);

    await send(session, 'Vocal', 0).retarget('delay');
    await engine.settled();
    expect(names(session, 'verb')).toEqual([]);
    expect(names(session, 'delay')).toEqual(['Vocal:0']);
  });

  it('follows a send moved to another slot', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Vocal', 0, 'verb');
    await send(session, 'Vocal', 0).moveTo('Vocal', { index: 6 });
    await engine.settled();
    expect(names(session, 'verb')).toEqual(['Vocal:6']);
  });

  it('sees routing made by someone else (LUNA itself)', async () => {
    const { engine, luna, session } = await connected();
    let changes = 0;
    send(session, 'Drums', 2).assignments.onChange(() => changes++);
    engine.addAssignment(`${BASE}/tracks/Drums/outputs/send_2`, 'verb', `${BASE}/buses/verb`);
    await engine.settled();
    await luna.settled();
    expect(names(session, 'verb')).toEqual(['Drums:2']);
    expect(changes).toBeGreaterThan(0);
  });

  it('follows a renamed source', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Vocal', 0, 'verb');
    engine.setValue(`${BASE}/tracks/Vocal`, 'name', 'Lead Vox');
    await engine.settled();
    expect(names(session, 'verb')).toEqual(['Lead Vox:0']);
  });

  it('lists nothing for no bus', async () => {
    const { session } = await connected();
    expect(Feeds.sources(session, null)).toEqual([]);
  });
});

describe('controls', () => {
  it('mutes and switches pre/post, each one undo step bracketed by a touch', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Vocal', 3, 'verb');
    const [row] = Feeds.sources(session, 'verb');
    await row.send.controls.watch({ recursive: true }).ready;
    const touchesBefore = engine.touches.length;

    await Feeds.toggleMute(row.send);
    await engine.settled();
    expect(row.send.mute.on).toBe(true);

    await Feeds.togglePre(row.send);
    await engine.settled();
    expect(row.send.preFader.on).toBe(true);

    const path = `${BASE}/tracks/Vocal/outputs/send_3/controls`;
    expect(engine.touches.slice(touchesBefore)).toEqual([`${path}/mute:on`, `${path}/mute:off`, `${path}/pre_fader:on`, `${path}/pre_fader:off`]);
  });

  it('writes the send level, not the channel fader', async () => {
    const { engine, session } = await connected();
    await route(engine, session, 'Bass', 6, 'verb');
    const [row] = Feeds.sources(session, 'verb');
    await row.send.controls.watch({ recursive: true }).ready;
    const fader = Feeds.channel(session, 'Bass').gain.normalized.value;
    row.send.gain.begin();
    await row.send.gain.normalized.set(0.5);
    row.send.gain.end();
    await engine.settled();
    expect(engine.value(`${BASE}/tracks/Bass/outputs/send_6/controls/gain`, 'normalized_value')).toBeCloseTo(0.5);
    expect(Feeds.channel(session, 'Bass').gain.normalized.value).toBe(fader);
  });
});

describe('which bus', () => {
  it('follows a selected bus, which focusedTrack skips', async () => {
    const { engine, session } = await connected();
    await select(engine, ['delay'], 'delay');
    expect(session.focusedTrack.value?.id).not.toBe('delay');
    expect(Feeds.selectedBusId(session)).toBe('delay');
    expect(Feeds.resolveBus(session, { follow: true, picked: 'verb', shown: 'verb' })).toBe('delay');
  });

  it('finds a bus anywhere in the selection', async () => {
    const { engine, session } = await connected();
    await select(engine, ['Vocal', 'verb'], 'Vocal');
    expect(Feeds.selectedBusId(session)).toBe('verb');
  });

  it('keeps the shown bus when a track is clicked', async () => {
    const { engine, session } = await connected();
    await select(engine, ['Vocal'], 'Vocal');
    expect(Feeds.selectedBusId(session)).toBe(null);
    expect(Feeds.resolveBus(session, { follow: true, picked: null, shown: 'delay' })).toBe('delay');
  });

  it('ignores the selection when a bus is picked by hand', async () => {
    const { engine, session } = await connected();
    await select(engine, ['delay'], 'delay');
    expect(Feeds.resolveBus(session, { follow: false, picked: 'verb', shown: 'delay' })).toBe('verb');
  });

  it('never follows the master bus', async () => {
    const { engine, session } = await connected();
    await select(engine, ['master_abc'], 'master_abc');
    expect(Feeds.selectedBusId(session)).toBe(null);
  });

  it('falls back to the first bus when the shown one is gone', async () => {
    const { session } = await connected();
    expect(Feeds.resolveBus(session, { follow: true, picked: 'gone', shown: 'gone' })).toBe('verb');
    expect(Feeds.resolveBus(session, { follow: false, picked: 'gone', shown: null })).toBe('verb');
  });

  it('selects a source in LUNA', async () => {
    const { engine, session } = await connected();
    await Feeds.select(session, 'Bass');
    await engine.settled();
    expect(engine.value(CTX, 'selection_tracks')).toEqual(['Bass']);
    expect(engine.value(CTX, 'last_selected_track')).toBe('Bass');
  });
});
