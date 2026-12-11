// From page-reader@521bedf:receiver/receiver.js, adapted: the day's cards in place of an item's sections; `day` and `chapter` in place of `doc` and `chunk`
// Later Today's TV page (docs/SPEC.md, "The recap"; LTD-30, LTD-39), on the family's TV page kit (kit/kit.js: the Cast
// start, the finish hold, the keys, touch, the stage, the heartbeat and phone lost, the rest). Plays each card's audio
// from the phone and draws the card being read from the page's own audio clock. Messages on
// urn:x-cast:com.vediapps.latertoday, mirrored in app/src/main/java/com/vediapps/latertoday/cast/TvMessages.kt:
//   day      phone -> TV  the day: date, title, speed, scale, chapters [{id, type, title, ms}]
//   chapter  phone -> TV  what one card says: id, spoken, words [{start, end, from, to}]
//   status   phone -> TV  speed, paused, voicing, scale
//   end      phone -> TV  the day was read to its end
//   want {id} / ended / next / previous / toggle   TV -> phone
// and the kit's envelope: hello, ping, pong, left. Private thoughts are never sent: the phone leaves them out (LTD-24).
// The page decides when a card starts, from its own player, and asks for it by id. ES2017 only (old Cast firmware).
(() => {
  const NAMESPACE = "urn:x-cast:com.vediapps.latertoday";
  const params = new URLSearchParams(location.search);
  const PREVIEW = params.get("preview");
  // Preview only: &at=SECONDS holds the clock at one moment; ?preview=still holds it on the mockup's moment.
  const AT = PREVIEW && params.get("at") != null ? Number(params.get("at")) : null;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // The types' names and marks, as on the phone (ui/AppIcons.kt); "" is the opening, what is still open, and a thought not sorted yet.
  const TYPES = {
    question: ["Question", ["M2,12a10,10 0 1,0 20,0a10,10 0 1,0 -20,0z", "M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3", "M12 17h.01"]],
    research: ["Research", ["M4,11a7,7 0 1,0 14,0a7,7 0 1,0 -14,0z", "M21 21l-4.35-4.35", "M11 8v6", "M8 11h6"]],
    task: ["Task", ["M9 11l3 3L22 4", "M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"]],
    idea: ["Idea", ["M9 18h6", "M10 22h4", "M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"]],
    note: ["Note", ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"]],
    link: ["Link", ["M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71", "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"]],
    "": ["", ["M12 3l1.9 5.6a2 2 0 0 0 1.3 1.3L21 12l-5.8 2.1a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.6a2 2 0 0 0-1.3-1.3L3 12l5.8-2.1a2 2 0 0 0 1.3-1.3z"]]
  };
  const SVG = "http://www.w3.org/2000/svg";
  function mark(type) {
    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    for (const d of (TYPES[type] || TYPES[""])[1]) {
      const p = document.createElementNS(SVG, "path");
      p.setAttribute("d", d);
      for (const a of [["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.75"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]]) p.setAttribute(a[0], a[1]);
      svg.appendChild(p);
    }
    return svg;
  }

  let kit = null;
  /** Milliseconds into the card being played; in preview, a clock that loops. */
  const now = () => (kit && kit.player ? kit.time() * 1000 : AT != null ? AT * 1000 : PREVIEW === "still" ? 4100 : (Date.now() % 9000));

  let day = null;       // the last day message
  let at = -1;          // the card being read, its place in the day
  let shown = null;     // the id of the card that is drawn
  let speed = 1;
  let words = [];       // every word span: [{ el, start, end }]
  let screen = "idle";

  function show(name) {
    screen = name;
    for (const id of ["idle", "reading", "end", "starting"]) $(id).hidden = id !== name;
  }
  const chapters = () => (day && day.chapters) || [];
  function ask(type, extra) { return kit ? kit.ask(type, extra) : console.log("ask", type, extra); }

  // ---- drawing ----

  /** What day and status both carry: the speed (the kit's corner) and the TV text size (Small, Medium, Large: 0.85, 1, 1.2). */
  function settings(m) {
    if (m.speed != null) { speed = Number(m.speed) || speed; if (kit) kit.setSpeed(m.speed); }
    if (m.scale != null && isFinite(Number(m.scale))) document.documentElement.style.setProperty("--scale", String(Math.min(1.5, Math.max(0.75, Number(m.scale)))));
  }

  function renderDay(m) {
    day = m;
    settings(m);
    $("title").textContent = [m.title, m.date].filter(Boolean).join(" · ");
    $("cards").replaceChildren(...chapters().map((c) => { const d = el("div"); d.appendChild(mark(c.type || "")); d.appendChild(el("span", null, c.title)); return d; }));
    // The day changes while it is read: the card being read keeps its place by its id.
    at = chapters().findIndex((c) => c.id === shown);
    if (screen !== "reading") showStarting();
    else if (at >= 0) markCard();
    else { const playing = kit && kit.playingId(); if (playing) ask("want", { id: playing }); }
  }

  function renderChapter(m) {
    const i = chapters().findIndex((c) => c.id === m.id);
    if (i < 0) return;      // not a card of this day any more
    at = i;
    shown = m.id;
    const c = chapters()[i];
    $("mark").replaceChildren(mark(c.type || ""));
    $("kind").textContent = (TYPES[c.type || ""] || TYPES[""])[0];
    $("cardTitle").textContent = c.title;
    const text = m.spoken || "";
    // One sentence for the kit: the word times are the chapter's own.
    const ws = (m.words || []).filter((w) => w.to <= text.length);
    const built = VediKit.spokenText(text, ws.length ? [{ start: 0, end: ws[ws.length - 1].end, from: 0, to: text.length, words: ws }] : []);
    words = built.words;
    $("text").replaceChildren(built.el);
    // Without word times it is simply there to read.
    $("text").classList.toggle("read", words.length === 0);
    $("text").scrollTop = 0;
    wholeLines($("text"));
    $("text").classList.toggle("more", $("text").scrollHeight - $("text").clientHeight > 2);
    last = { word: -2, second: -1 };
    if (screen !== "reading") show("reading");
    markCard();
  }

  function markCard() {
    const box = $("cards");
    for (const [i, d] of [...box.children].entries()) d.classList.toggle("now", i === at);
    $("place").textContent = `${at + 1} of ${chapters().length}`;
    const next = chapters()[at + 1];
    $("next").textContent = next ? `Up next: ${next.title}` : "";
    // A long day's column scrolls: the card being read in the middle of what shows.
    const d = box.children[at];
    if (d) box.scrollTop = Math.max(0, d.offsetTop - box.offsetTop - (box.clientHeight - d.offsetHeight) / 2);
    // Where the column goes on above or below what shows, it fades: a title cut by the edge is not the day's last.
    box.classList.toggle("above", box.scrollTop > 2);
    box.classList.toggle("more", box.scrollHeight - box.scrollTop - box.clientHeight > 2);
    last.second = -1;
  }

  /** Every frame: the word being said, what has been read in ink, the line in view; once a second the bar and its times. */
  let last = { word: -2, second: -1 };
  // A card longer than its box scrolls by whole lines. The box is seldom a whole number of lines high, so the
  // last lines get that much room under them: the end of the card rests on a line's edge too. Gives the line's height.
  function wholeLines(box) {
    const line = parseFloat(getComputedStyle(box).lineHeight) || 1;
    const inner = box.firstElementChild;
    const room = inner && inner.offsetHeight > box.clientHeight ? Math.round(box.clientHeight % line) : 0;
    const want = room ? room + "px" : "";
    if (box.style.paddingBottom !== want) box.style.paddingBottom = want;
    return line;
  }
  function tick() {
    requestAnimationFrame(tick);
    if (screen !== "reading" || at < 0) return;
    const t = now();
    let wi = -1;
    for (let i = 0; i < words.length; i++) if (words[i].start <= t) wi = i;
    if (wi !== last.word) {
      last.word = wi;
      words.forEach((w, i) => { w.el.classList.toggle("now", i === wi); w.el.classList.toggle("read", i <= wi); });
      const box = $("text");
      const line = wholeLines(box);
      if (wi >= 0 && box.scrollHeight > box.clientHeight) {
        // Whole lines only: the word being said about a third of the way down, and no half line under the title.
        const e = words[wi].el;
        box.scrollTop = Math.max(0, Math.floor((e.offsetTop - box.clientHeight / 3) / line) * line);
      }
      box.classList.toggle("more", box.scrollHeight - box.scrollTop - box.clientHeight > 2);
    }
    const sec = Math.floor(t / 1000);
    if (sec === last.second) return;
    last.second = sec;
    const ms = (c) => c.ms || 0;
    const total = chapters().reduce((a, c) => a + ms(c), 0);
    const heard = chapters().slice(0, at).reduce((a, c) => a + ms(c), 0) + Math.min(t, ms(chapters()[at]) || t);
    $("bar").style.width = total ? `${Math.min(100, heard / total * 100)}%` : "0";
    $("elapsed").textContent = VediKit.clock(heard / 1000 / speed);
    $("left").textContent = total ? `-${VediKit.clock(Math.max(0, total - heard) / 1000 / speed)}` : "";
  }

  /** The day was read to its end: the waiting screen after 5 minutes (the kit's rest). */
  function renderEnd() {
    const n = chapters().filter((c) => String(c.id).startsWith("item/")).length; // one not sorted yet counts too
    $("endLine").textContent = [day && day.date, n ? `${n} ${n === 1 ? "thought" : "thoughts"}` : null].filter(Boolean).join(" · ");
    show("end");
    if (kit) kit.restAfter("end");
  }

  function showStarting() {
    if (kit) kit.cancelRest();
    show("starting");
  }

  function onMessage(m) {
    if (!m || !m.type) return;
    if ((m.type === "day" || m.type === "chapter") && kit) kit.cancelRest();
    if (m.type === "day") renderDay(m);
    else if (m.type === "chapter") {
      // A late answer for a card that is no longer playing is dropped.
      const playing = kit && kit.playingId();
      if (!playing || m.id === playing) renderChapter(m);
    } else if (m.type === "status") {
      settings(m);
      if (kit) { kit.setPaused(!!m.paused); kit.setWaiting(!!m.voicing); }
    } else if (m.type === "end") renderEnd();
  }

  // ---- input: the TV remote (the kit names the keys, one per press, at most every 0.7 s) ----

  /** Left and Right step a card, and so do the track keys; OK and Play/Pause play or pause. Back is the kit's: it asks first. */
  function onKey(k) {
    if (screen !== "reading") return;
    const paused = kit ? kit.isPaused() : false;
    if (k === "right" || k === "next" || k === "forward") ask("next");
    else if (k === "left" || k === "previous" || k === "rewind") ask("previous");
    else if (k === "ok" || k === "playpause" || (k === "play" && paused) || (k === "pause" && !paused)) ask("toggle");
  }

  // ---- start ----

  kit = VediKit.start({
    namespace: NAMESPACE,
    // Home on the TV ends the cast and the phone pauses at the TV's place; Back asks first. Nothing is kept on the TV.
    stopOnLeave: true,
    mediaElement: "audio",
    onMessage: onMessage,
    // The TV knows when a card starts: it asks the phone what it says. The old card stays until the answer arrives.
    onItem: (id) => { if (screen === "idle" || screen === "end") showStarting(); ask("want", { id }); },
    onEnded: () => ask("ended"),
    onLoading: () => { if (screen === "idle" || screen === "end") showStarting(); },
    onKey: onKey,
    onPhoneLost: (on) => { $("lost").hidden = !on; },
    onRest: () => { day = null; at = -1; shown = null; words = []; $("text").replaceChildren(); $("cards").replaceChildren(); $("lost").hidden = true; show("idle"); },
    watching: () => screen === "reading" || screen === "starting",
    preview: (state, k) => { kit = k; preview(state); }
  });
  requestAnimationFrame(tick);

  // ---- preview (a browser, no Cast): the TV mockup's own content ----

  function preview(state) {
    if (state === "idle") { if (!params.get("tv")) kit.setTvName("Living Room TV"); return show("idle"); }
    if (state === "starting") return showStarting();
    const many = Number(params.get("cards") || 0);
    const cards = [
      ["open", "", "Your day so far"], ["item/1", "link", "Four-day weeks, two years on"], ["item/2", "research", "Cold-climate heat pumps"],
      ["item/3", "idea", "A dry shelf for printer filament"], ["item/4", "question", "Opened miso"], ["item/5", "task", "Pick up the dry cleaning"], ["close", "", "Still open"]
    ].map((c) => ({ id: c[0], type: c[1], title: c[2], ms: 34000 }));
    for (let i = 6; i < many; i++) cards.splice(cards.length - 1, 0, { id: `item/${i}`, type: "note", title: `Thought ${i}, with a title that runs past the column`, ms: 20000 });
    const d = { type: "day", date: "Thursday, December 10", title: "Your day so far", speed: 1.2, chapters: cards };
    if (params.get("scale")) d.scale = Number(params.get("scale"));
    onMessage(d);
    const text = "Heat pumps built for cold climates keep heating well below freezing, so the question is the size, not the idea. Two brands publish their output at minus fifteen. Ask an installer for those tables before you compare prices.";
    const ws = [];
    let t = 0;
    const re = /\S+/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const w = m[0].replace(/[,.]$/, "");
      ws.push({ start: t, end: t + 300, from: m.index, to: m.index + w.length });
      t += 340;
    }
    onMessage({ type: "chapter", id: params.get("card") || "item/2", spoken: text, words: ws });
    if (state === "paused") kit.setPaused(true);
    else if (state === "voicing") kit.setWaiting(true);
    else if (state === "lost") kit.setLost(true, 24000);
    else if (state === "end") onMessage({ type: "end" });
  }
})();
