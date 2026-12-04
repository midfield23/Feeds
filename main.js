// Feeds: DOM wiring. Connects to LUNA, follows the focused session and the selected bus, and
// keeps one row per send that feeds that bus. Each row's fader, mute and pre/post buttons are
// bound to that send's own controls, so every gesture is one undo step in LUNA.

const $ = (id) => document.getElementById(id);
const PREFS_KEY = `${Feeds.ID}.view`;

let luna;
let session;
let releases = [];
const channelWatches = new Map(); // channel id -> { release, offs: [] }
const rows = new Map(); // row key -> row
let shown = null; // id of the bus whose sources are listed
let targetsSig = '';
let view = loadView();
let diagOpen = false;
let frame = 0;

// ---- small helpers ----------------------------------------------------------------------

function loadView() {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
    return { follow: v.follow !== false, picked: typeof v.picked === 'string' ? v.picked : null, meters: v.meters !== false };
  } catch {
    return { follow: true, picked: null, meters: true };
  }
}

function saveView() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(view));
  } catch {
    /* storage is a convenience only */
  }
}

let toastTimer;
function toast(message, kind = 'error') {
  const el = $('toast');
  el.textContent = message;
  el.className = kind === 'info' ? 'info' : '';
  el.hidden = !message;
  clearTimeout(toastTimer);
  if (message && kind === 'info') toastTimer = setTimeout(() => (el.hidden = true), 2500);
  el.onclick = () => (el.hidden = true);
}

/** Show any error on screen: inside LUNA there is no console to read. */
function reportError(where, e) {
  // WebKit (LUNA's web view) leaves the message out of error.stack, so show both.
  const message = e?.message ?? String(e);
  const stack = String(e?.stack ?? '')
    .split('\n')
    .filter((l) => l && !(message && l.includes(message)))
    .slice(0, 4)
    .map((l) => l.replace(/[a-z-]+:\/\/[^/]+\//g, '')); // ua-content://<id>/main.js:1:2 → main.js:1:2
  console.error(where, e);
  toast(`Feeds error (${where}): ${[message, ...stack].join(' ⟶ ')}`);
}
window.addEventListener('error', (e) => reportError('page', e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => reportError('async', e.reason));

const setText = (el, text) => {
  if (el.textContent !== text) el.textContent = text;
};

/** Redraw at most once per frame, however many pushes arrived. */
function scheduleRender() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    render();
  });
}

// ---- rows -------------------------------------------------------------------------------

const KIND = { bus: 'BUS', folder: 'FOLDER', master: 'MASTER' };

function createRow(source) {
  const { send } = source;
  const el = document.createElement('div');
  el.className = 'row';
  el.innerHTML = `
    <div class="line">
      <span class="swatch" aria-hidden="true"></span>
      <button class="name" type="button" title="Select in LUNA"></button>
      <span class="kind" hidden></span>
      <span class="slot" title="Send slot"></span>
      <button class="tog mute" type="button" title="Mute this send" aria-label="Mute send">M</button>
      <button class="tog pre" type="button" title="Pre- or post-fader"></button>
    </div>
    <div class="line">
      <div class="fader">
        <input type="range" min="0" max="1" step="0.001">
        <div class="meter" aria-hidden="true"><i></i></div>
      </div>
      <span class="db"></span>
    </div>`;
  const row = {
    key: source.key,
    channelId: source.channelId,
    send,
    el,
    bindings: new Luna.Bindings(),
    swatch: el.querySelector('.swatch'),
    name: el.querySelector('.name'),
    kind: el.querySelector('.kind'),
    slot: el.querySelector('.slot'),
    mute: el.querySelector('.mute'),
    pre: el.querySelector('.pre'),
    input: el.querySelector('input'),
    db: el.querySelector('.db'),
    meter: el.querySelector('.meter'),
    bar: el.querySelector('.meter i'),
  };
  const b = row.bindings;
  // The send's controls (level, mute, pre-fader), followed for as long as the row is shown.
  // Recursive is safe here: the meter is a sibling of `controls`, not below it.
  const w = send.controls.watch({ recursive: true });
  b.add(w.release);
  w.ready.catch((e) => toast(`Could not read ${send.id}: ${e.message ?? e}`));

  // Level: a gesture touches the control on press and releases it on pointer up, so a whole
  // drag is one undo entry. Double-click puts it back to LUNA's default.
  Luna.bindRange(row.input, send.gain, { bindings: b, onError: (e) => toast(e.message ?? String(e)), onEnd: scheduleRender });
  const paintDb = () => setText(row.db, send.gain.display.value ?? '');
  b.on(send.gain.display, paintDb);

  const paintSwitches = () => {
    const muted = send.mute.on;
    row.mute.classList.toggle('on', muted);
    row.mute.setAttribute('aria-pressed', String(muted));
    const pre = send.preFader.on;
    row.pre.classList.toggle('on', pre);
    setText(row.pre, pre ? 'PRE' : 'POST');
    row.pre.title = pre ? 'Pre-fader: click for post-fader' : 'Post-fader: click for pre-fader';
  };
  b.on(send.mute.real, paintSwitches);
  b.on(send.preFader.real, paintSwitches);
  row.mute.onclick = () => Feeds.toggleMute(send).catch((e) => toast(`LUNA did not mute it: ${e.message ?? e}`));
  row.pre.onclick = () => Feeds.togglePre(send).catch((e) => toast(`LUNA did not switch it: ${e.message ?? e}`));
  row.name.onclick = () => Feeds.select(session, row.channelId).catch((e) => toast(`LUNA did not select it: ${e.message ?? e}`));

  // The meter subscribes only while it has a listener, so a hidden meter costs nothing.
  if (view.meters) {
    b.add(
      send.meter.onChange(() => {
        const level = Math.min(1, send.meter.max);
        row.bar.style.transform = `scaleX(${level})`;
        row.meter.classList.toggle('clip', (send.meter.clip.value ?? []).some((c) => c));
      }),
    );
  }
  paintDb();
  paintSwitches();
  return row;
}

function paintRow(row, source) {
  setText(row.name, source.name);
  row.swatch.style.background = source.color || '';
  row.kind.hidden = !KIND[source.kind];
  setText(row.kind, KIND[source.kind] ?? '');
  setText(row.slot, `S${(source.slot ?? 0) + 1}`);
  row.slot.title = `Send ${(source.slot ?? 0) + 1} (send_${source.slot})`;
  row.input.setAttribute('aria-label', `${source.name} send ${(source.slot ?? 0) + 1} level`);
}

function dropRow(row) {
  row.bindings.dispose();
  row.el.remove();
  rows.delete(row.key);
}

function dropAllRows() {
  for (const row of [...rows.values()]) dropRow(row);
}

// ---- render -----------------------------------------------------------------------------

function render() {
  try {
    renderNow();
  } catch (e) {
    reportError('render', e);
  }
}

function paintPicker(targets) {
  const sel = $('bus');
  const sig = targets.map((t) => `${t.id}\u0000${t.name}\u0000${t.kind}`).join('\u0001');
  if (sig !== targetsSig) {
    targetsSig = sig;
    sel.replaceChildren(...targets.map((t) => new Option(t.kind === 'folder' ? `${t.name} (folder)` : t.name, t.id)));
  }
  sel.disabled = targets.length === 0;
  if (shown && sel.value !== shown) sel.value = shown;
  $('bus-swatch').style.background = targets.find((t) => t.id === shown)?.color || '';
  $('follow').classList.toggle('on', view.follow);
  $('follow').setAttribute('aria-pressed', String(view.follow));
}

function renderNow() {
  const targets = session ? Feeds.targets(session) : [];
  shown = session ? Feeds.resolveBus(session, { follow: view.follow, picked: view.picked, shown }) : null;
  paintPicker(targets);
  const list = $('list');
  const sources = session ? Feeds.sources(session, shown) : [];
  const keys = new Set(sources.map((s) => s.key));

  // Never pull a row out from under a drag: its release would never reach LUNA (fact 78).
  // The drag's end renders again.
  const dragging = [...rows.values()].some((r) => r.bindings.busy);
  if (!dragging) {
    for (const row of [...rows.values()]) if (!keys.has(row.key) || row.send.disposed) dropRow(row);
    sources.forEach((source, index) => {
      let row = rows.get(source.key);
      if (!row) {
        row = createRow(source);
        rows.set(source.key, row);
      }
      // Only move a row that is out of place: moving one would drop its focus.
      if (list.children[index] !== row.el) list.insertBefore(row.el, list.children[index] ?? null);
    });
  }
  for (const source of sources) {
    const row = rows.get(source.key);
    if (row) paintRow(row, source);
  }
  document.body.classList.toggle('no-meters', !view.meters);

  const busName = targets.find((t) => t.id === shown)?.name ?? '';
  const n = sources.length;
  setText($('summary'), !shown ? '' : n ? `${n} send${n === 1 ? '' : 's'} feed ${busName}` : '');
  const empty = $('empty');
  empty.hidden = !session || n > 0;
  if (!session) empty.textContent = '';
  else if (!targets.length) empty.innerHTML = 'This session has no aux buses.<br>Add a bus in LUNA and its sources show here.';
  else if (!n) {
    empty.innerHTML = '';
    empty.append('Nothing sends to ', Object.assign(document.createElement('b'), { textContent: busName }), ' yet.');
  }
  if (diagOpen) renderDiag();
}

// ---- diagnostics ------------------------------------------------------------------------

function renderDiag() {
  const el = $('diag');
  if (!session) {
    el.textContent = 'No session.';
    return;
  }
  const ctx = session.context;
  const describe = (id) => {
    const ch = id ? Feeds.channel(session, id) : undefined;
    return id ? `${ch?.name.value ?? '?'} (${ch ? Feeds.kind(ch) : 'unknown'}, ${id})` : 'none';
  };
  const channels = Feeds.channels(session);
  const sends = channels.reduce((n, ch) => n + Feeds.sendsOf(ch).length, 0);
  const lines = [
    ['lastSelectedTrack', describe(ctx.lastSelectedTrack.value)],
    ['selectionTracks', (ctx.selectionTracks.value ?? []).map(describe).join(', ') || 'none'],
    ['selected bus', describe(Feeds.selectedBusId(session))],
    ['shown bus', describe(shown)],
    ['channels', `${channels.length}, ${sends} send slots read, ${channelWatches.size} followed`],
    ['rows', String(rows.size)],
  ];
  el.replaceChildren(
    ...lines.map(([k, v]) => {
      const div = document.createElement('div');
      div.append(Object.assign(document.createElement('b'), { textContent: k }), `: ${v}`);
      return div;
    }),
  );
}

// ---- session ----------------------------------------------------------------------------

/** Follow every channel's name, colour and send routing. Called when the channel lists change. */
function watchChannels() {
  const channels = Feeds.channels(session);
  const live = new Set(channels.map((ch) => ch.id));
  for (const [id, entry] of channelWatches) {
    if (!live.has(id)) {
      for (const off of entry.offs) off();
      entry.release();
      channelWatches.delete(id);
    }
  }
  const bound = session;
  for (const ch of channels) {
    if (channelWatches.has(ch.id)) continue;
    const w = Feeds.watchChannel(ch);
    const entry = { release: w.release, offs: [] };
    channelWatches.set(ch.id, entry);
    w.ready.then(
      () => {
        if (session !== bound || channelWatches.get(ch.id) !== entry) return;
        entry.offs.push(ch.name.onChange(scheduleRender), ch.color.onChange(scheduleRender));
        for (const send of Feeds.sendsOf(ch)) entry.offs.push(send.assignments.onChange(scheduleRender));
        scheduleRender();
      },
      (e) => toast(`Could not read ${ch.name.value ?? ch.id}: ${e.message ?? e}`),
    );
  }
  scheduleRender();
}

function releaseChannels() {
  for (const entry of channelWatches.values()) {
    for (const off of entry.offs) off();
    entry.release();
  }
  channelWatches.clear();
}

// LUNA reports a session change through both sessions.focused and sessions.items, and a
// session opened from a template may not answer for a while as it loads. So rebinds run one at
// a time, and a failed one is retried while a session is open, instead of leaving the panel on
// the previous session.
let binding = Promise.resolve();
let bindFailures = 0;
const BIND_RETRIES = 6;
function rebind() {
  binding = binding.then(bindSession).then(
    () => {
      bindFailures = 0;
    },
    (e) => {
      if (luna.sessions.current() && bindFailures < BIND_RETRIES) {
        bindFailures += 1;
        $('status').textContent = 'Opening session…';
        console.warn('rebind failed, retrying', e);
        setTimeout(rebind, 500 * bindFailures);
      } else {
        bindFailures = 0;
        reportError('session', e);
      }
    },
  );
  return binding;
}

async function bindSession() {
  for (const off of releases) off();
  releases = [];
  dropAllRows();
  releaseChannels();
  targetsSig = '';
  shown = null;
  session = luna.sessions.current();
  if (!session) {
    $('status').textContent = 'No session open';
    render();
    return;
  }
  const bound = session;
  // Watch only what Feeds reads. session.ready() subscribes to the whole session tree, meters
  // included, which on a large session floods the connection (see Margin's notes).
  const watches = [session.watch(), session.tracks.watch(), session.buses.watch(), session.context.watch()];
  releases.push(...watches.map((w) => w.release));
  await Promise.all(watches.map((w) => w.ready));
  if (session !== bound) return; // the user switched sessions while this one was loading
  const paintStatus = () => ($('status').textContent = session.name.value ?? session.uid);
  paintStatus();
  releases.push(session.name.onChange(paintStatus));
  releases.push(session.tracks.onChange(watchChannels));
  releases.push(session.buses.onChange(watchChannels));
  releases.push(session.context.selectionTracks.onChange(scheduleRender));
  releases.push(session.context.lastSelectedTrack.onChange(scheduleRender));
  watchChannels();
}

// ---- toolbar ----------------------------------------------------------------------------

function wireToolbar() {
  $('bus').onchange = () => {
    view.follow = false;
    view.picked = $('bus').value || null;
    shown = view.picked;
    saveView();
    render();
  };
  $('follow').onclick = () => {
    view.follow = !view.follow;
    if (!view.follow) view.picked = shown;
    saveView();
    render();
  };
  const menu = $('menu');
  const metersItem = menu.querySelector('[data-act=meters]');
  const paintMenu = () => (metersItem.textContent = view.meters ? 'Hide meters' : 'Show meters');
  paintMenu();
  const menuButton = $('menu-button');
  const showMenu = (open) => {
    menu.hidden = !open;
    menuButton.setAttribute('aria-expanded', String(open));
  };
  menuButton.onclick = (e) => {
    e.stopPropagation();
    showMenu(menu.hidden);
  };
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !menu.contains(e.target)) showMenu(false);
  });
  // Escape is LUNA's key: claim it only while the menu is open, and only inside it.
  menu.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    showMenu(false);
    menuButton.focus();
  });
  menu.onclick = (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    showMenu(false);
    if (act === 'reload') {
      // LUNA keeps a closed panel's page running; this loads Feeds' files afresh.
      location.reload();
    } else if (act === 'meters') {
      view.meters = !view.meters;
      saveView();
      paintMenu();
      dropAllRows(); // rebuilt with or without their meter subscriptions
      render();
    } else if (act === 'diag') {
      diagOpen = !diagOpen;
      $('diag').hidden = !diagOpen;
      if (diagOpen) renderDiag();
    }
  };
}

async function connect() {
  wireToolbar();
  for (;;) {
    try {
      // Inside LUNA the page URL carries ?port=; in a browser this falls back to LUNA on localhost.
      luna = await Luna.connect();
      break;
    } catch (e) {
      $('status').textContent = e instanceof Luna.NotRunning ? 'Waiting for LUNA…' : e.message;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  // LUNA's standard undo, redo, play and record keys for keys this page does not handle.
  Luna.bindShortcuts(luna);
  await luna.sessions.ready();
  luna.sessions.focused.onChange(rebind);
  luna.sessions.items.onChange(rebind);
  // The status line must follow the connection both ways: after a drop the SDK reconnects,
  // re-subscribes and reloads by itself, and the page re-binds so nothing is left stale.
  let dropped = false;
  luna.status.onChange(() => {
    const state = luna.status.value;
    if (state === 'disconnected' || state === 'connecting') {
      dropped = true;
      $('status').textContent = 'Reconnecting to LUNA…';
    } else if (state === 'closed') {
      $('status').textContent = 'Disconnected from LUNA. Use ⋯ › Reload Feeds';
    } else if (state === 'connected' && dropped) {
      dropped = false;
      rebind();
    }
  });
  await rebind();
}

connect();
