/* Road Trip Trivia: offline pass-and-play trivia. No dependencies. */
(() => {
"use strict";

const VERSION = "1.0.0";
const COLORS = ["#4ea1ff", "#ff7eb6", "#ffc53d", "#3ecf8e", "#b18cff", "#ff8a4c"];
const POINTS = { 1: 100, 2: 200, 3: 300 };
const DIFF_NAME = { 1: "easy", 2: "medium", 3: "hard" };
const MODES = {
  h2h: { name: "Head to head", desc: "Take turns. Miss one and the next player can steal it for half points." },
  draft: { name: "Category draft", desc: "Before each turn, your opponent picks your category from three." },
  marathon: { name: "Mile marker marathon", desc: "No end. Play the whole drive, pause any time, pick it back up later." },
};

/* ---------- storage ---------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem("rtt." + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("rtt." + k, JSON.stringify(v)); } catch (e) { console.warn("save failed", e); } },
  del(k) { localStorage.removeItem("rtt." + k); },
};

const DEFAULT_SETTINGS = {
  reading: "aloud", readChoices: true, rate: 1, voice: "", answerStyle: "choices",
  steals: true, timer: 0, wakeLock: true, theme: "dark", trueFalse: true, difficulty: "any",
};
let settings = Object.assign({}, DEFAULT_SETTINGS, store.get("settings", {}));
let setup = store.get("setup", null);
let game = store.get("game", null);
let stats = store.get("stats", { games: 0, players: {} });

// question memory: { cat: [ids] } on disk, Sets in memory
const seen = {};
for (const [c, ids] of Object.entries(store.get("seen", {}))) seen[c] = new Set(ids);
const hidden = new Set(store.get("hidden", []));
function hideQuestion(id) { hidden.add(id); store.set("hidden", [...hidden]); }
function saveSeen() {
  const out = {};
  for (const [c, s] of Object.entries(seen)) out[c] = [...s];
  store.set("seen", out);
}

let INDEX = null;               // data/index.json
const CAT = {};                  // id -> meta
const DATA = {};                 // id -> questions (loaded lazily)
let view = "home";
let flash = "";                  // one-time banner text

/* ---------- helpers ---------- */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.style.cssText = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $app = document.getElementById("app");
let mountedView = null, mountedIdx = null;
function mount(...nodes) {
  const y = window.scrollY;
  $app.replaceChildren(...nodes.flat(Infinity).filter(Boolean));
  const idx = game ? game.idx : null;
  window.scrollTo(0, view === mountedView && idx === mountedIdx ? y : 0);
  mountedView = view; mountedIdx = idx;
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
function fmt(n) { return Number(n).toLocaleString(); }
function applyTheme() {
  const t = settings.theme === "auto" ? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark") : settings.theme;
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]').content = t === "light" ? "#f4f1ea" : "#11151c";
}
function saveSettings() { store.set("settings", settings); applyTheme(); }
function saveGame() { if (game) store.set("game", game); else store.del("game"); }
function topbar(title, left, right) {
  return h("div", { class: "topbar" }, left || null, h("div", { class: "title" }, title), right || null);
}
function backBtn(to = "home", label = "Back") {
  return h("button", { class: "small ghost", onclick: () => go(to) }, "‹ " + label);
}
function seg(options, value, onpick) {
  return h("div", { class: "seg" }, options.map(([v, label]) =>
    h("button", { "aria-pressed": String(v === value), onclick: () => onpick(v) }, label)));
}
function toggleRow(label, value, onchange, hint) {
  return h("div", { class: "setting" },
    h("div", { class: "toggle" },
      h("div", null, h("div", { class: "label" }, label), hint ? h("div", { class: "muted small" }, hint) : null),
      h("button", { class: "switch", role: "switch", "aria-checked": String(!!value), "aria-label": label, onclick: () => onchange(!value) })));
}
function go(v) { view = v; render(); }

/* ---------- data ---------- */
async function loadIndex() {
  const r = await fetch("data/index.json");
  INDEX = await r.json();
  for (const c of INDEX.categories) CAT[c.id] = c;
}
async function loadCat(id) {
  if (!DATA[id]) {
    const r = await fetch("data/" + id + ".json");
    DATA[id] = await r.json();
  }
  return DATA[id];
}
function eligible(q) {
  if (hidden.has(q[0])) return false;
  if (!settings.trueFalse && q[3].length === 1) return false;
  if (settings.difficulty !== "any" && q[4] !== Number(settings.difficulty)) return false;
  return true;
}
async function drawQuestion(cat) {
  const all = (await loadCat(cat)).filter(eligible);
  const pool = all.length ? all : await loadCat(cat);
  const s = seen[cat] || (seen[cat] = new Set());
  let fresh = pool.filter(q => !s.has(q[0]));
  if (!fresh.length) {
    for (const q of pool) s.delete(q[0]);
    fresh = pool;
    flash = `You've played every ${CAT[cat].name} question. Starting that category over.`;
  }
  const q = pick(fresh);
  s.add(q[0]);
  saveSeen();
  const options = shuffle([q[2], ...q[3]]);
  if (q[3].length === 1) options.sort((a, b) => (/^(true|yes)$/i.test(a) ? -1 : 1));
  return { id: q[0], cat, q: q[1], a: q[2], options, d: q[4] };
}
function seenCount(cat) { return seen[cat] ? seen[cat].size : 0; }
function totalSeen() { return Object.values(seen).reduce((n, s) => n + s.size, 0); }

/* ---------- speech ---------- */
const synth = window.speechSynthesis;
function voices() { return synth ? synth.getVoices().filter(v => /^en/i.test(v.lang)) : []; }
function speak(text, force) {
  if (!synth || (!force && settings.reading !== "aloud")) return;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = settings.rate;
  const v = voices().find(v => v.name === settings.voice);
  if (v) u.voice = v;
  u.lang = v ? v.lang : "en-US";
  synth.speak(u);
}
function stopSpeaking() { if (synth) synth.cancel(); }
function questionSpeech(cur, player) {
  const choices = cur.options.length === 2 && /true|false/i.test(cur.options.join())
    ? "True or false?"
    : settings.answerStyle === "choices" && settings.readChoices
      ? cur.options.map((o, i) => "ABCD"[i] + ". " + o + ".").join(" ")
      : "";
  return `${player.name}. ${CAT[cur.cat].name}. ${cur.q} ${choices}`;
}

/* ---------- wake lock ---------- */
let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && settings.wakeLock && "wakeLock" in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* not allowed right now */ }
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && view === "play") keepAwake(true);
});

/* ---------- timer ---------- */
let timerId = null;
function stopTimer() { clearInterval(timerId); timerId = null; }
function startTimer() {
  stopTimer();
  if (!settings.timer || !game || game.current.phase !== "ask") return;
  const end = Date.now() + settings.timer * 1000;
  const tick = () => {
    const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
    const el = document.getElementById("timer");
    if (el) { el.textContent = left + "s"; el.classList.toggle("low", left <= 5); }
    if (left <= 0) { stopTimer(); timeUp(); }
  };
  tick();
  timerId = setInterval(tick, 250);
}

/* ---------- game flow ---------- */
function defaultSetup() {
  return {
    players: [{ name: "Player 1", color: COLORS[0] }, { name: "Player 2", color: COLORS[1] }],
    mode: "h2h", perPlayer: 10, cats: INDEX.categories.map(c => c.id),
  };
}
function totalQuestions() { return game.mode === "marathon" ? Infinity : game.perPlayer * game.players.length; }
function curPlayer() { return game.players[game.turn]; }
function nextIdx(i) { return (i + 1) % game.players.length; }

async function startGame() {
  store.set("setup", setup);
  game = {
    mode: setup.mode, perPlayer: setup.perPlayer, cats: setup.cats.filter(c => CAT[c]),
    players: setup.players.map(p => ({ name: p.name.trim() || "Player", color: p.color, score: 0, right: 0, asked: 0, cats: {} })),
    idx: 0, turn: 0, current: null, started: Date.now(),
  };
  keepAwake(true);
  await nextQuestion(true);
}
async function nextQuestion(first) {
  stopSpeaking(); stopTimer();
  if (!first) game.idx++;
  if (game.idx >= totalQuestions()) return endGame();
  game.turn = game.idx % game.players.length;
  if (game.mode === "draft" && game.players.length > 1) {
    const opts = shuffle(game.cats.slice()).slice(0, Math.min(3, game.cats.length));
    game.current = { phase: "draft", draftOptions: opts };
    saveGame();
    return go("play");
  }
  await loadQuestion(pickCategory());
}
function pickCategory() {
  // spread play across categories, favouring ones with more unplayed questions
  const weights = game.cats.map(c => Math.sqrt(Math.max(1, CAT[c].count - seenCount(c))));
  let r = Math.random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < game.cats.length; i++) { r -= weights[i]; if (r <= 0) return game.cats[i]; }
  return game.cats[game.cats.length - 1];
}
async function loadQuestion(cat) {
  const q = await drawQuestion(cat);
  game.current = Object.assign(q, { phase: "ask", picked: [], result: null, stealer: null, revealed: false });
  saveGame();
  go("play");
  speak(questionSpeech(game.current, curPlayer()));
  startTimer();
}
async function skipQuestion() {
  if (!game.current || game.current.phase !== "ask") return;
  await loadQuestion(game.current.cat);
}
function record(p, cat, ok) {
  p.asked += ok == null ? 0 : 1;
  const c = p.cats[cat] || (p.cats[cat] = [0, 0]);
  c[1]++; if (ok) { c[0]++; p.right++; }
  const key = p.name.toLowerCase();
  const sp = stats.players[key] || (stats.players[key] = { name: p.name, games: 0, wins: 0, right: 0, asked: 0, points: 0, cats: {} });
  sp.name = p.name; sp.asked++; if (ok) sp.right++;
  const sc = sp.cats[cat] || (sp.cats[cat] = [0, 0]);
  sc[1]++; if (ok) sc[0]++;
  store.set("stats", stats);
}
function award(p, pts) {
  p.score += pts;
  const sp = stats.players[p.name.toLowerCase()];
  if (sp) { sp.points = (sp.points || 0) + pts; store.set("stats", stats); }
}
function answer(option) {
  const cur = game.current, p = curPlayer();
  if (cur.phase === "ask") {
    stopTimer();
    cur.picked.push(option);
    const ok = option === cur.a;
    record(p, cur.cat, ok);
    if (ok) { award(p, POINTS[cur.d]); finish("right", p); }
    else missed();
  } else if (cur.phase === "steal") {
    cur.picked.push(option);
    const s = game.players[cur.stealer];
    const ok = option === cur.a;
    if (ok) { s.steals = (s.steals || 0) + 1; award(s, POINTS[cur.d] / 2); finish("stolen", s); }
    else finish("wrong");
  }
}
function canSteal() {
  const c = game.current;
  return settings.steals && game.players.length > 1 && !(settings.answerStyle === "choices" && c.options.length < 3);
}
function missed() {
  const cur = game.current;
  if (canSteal()) {
    cur.phase = "steal"; cur.stealer = nextIdx(game.turn);
    saveGame(); render();
    const s = game.players[cur.stealer];
    speak(`Wrong. ${s.name}, steal for ${POINTS[cur.d] / 2}?`);
  } else finish("wrong");
}
function timeUp() {
  const cur = game.current;
  if (!cur || cur.phase !== "ask") return;
  record(curPlayer(), cur.cat, false);
  cur.timedOut = true;
  if (settings.answerStyle === "open" && cur.options.length > 2) return reveal();
  missed();
}
function finish(result, who) {
  const cur = game.current;
  cur.phase = "done"; cur.result = result; cur.revealed = true;
  saveGame(); render();
  if (result === "right") speak(`Correct! ${POINTS[cur.d]} points for ${who.name}.`);
  else if (result === "stolen") speak(`Stolen! ${who.name} gets ${POINTS[cur.d] / 2}.`);
  else speak(`The answer is ${cur.a}.`);
}
function endGame() {
  stopSpeaking(); stopTimer(); keepAwake(false);
  const ranked = game.players.slice().sort((a, b) => b.score - a.score);
  const top = ranked[0].score;
  const winners = ranked.filter(p => p.score === top && top > 0);
  stats.games++;
  for (const p of game.players) {
    const sp = stats.players[p.name.toLowerCase()];
    if (!sp) continue;
    sp.games++;
    if (winners.length === 1 && winners[0] === p) sp.wins++;
  }
  store.set("stats", stats);
  game.over = { winners: winners.map(w => w.name), ranked: ranked.map(p => p.name) };
  const finished = game;
  game = null; saveGame();
  lastGame = finished;
  go("end");
  if (winners.length === 1) speak(`${winners[0].name} wins with ${fmt(top)} points!`);
  else speak("It's a tie!");
}
let lastGame = null;

/* ---------- views ---------- */
function vHome() {
  const playable = INDEX.total;
  return [
    h("div", { class: "row" }, h("h1", { class: "grow" }, "Road trip trivia"),
      h("button", { class: "small icon ghost", "aria-label": "Settings", onclick: () => go("settings") }, "⚙️")),
    h("div", { class: "hero stack" },
      h("div", { class: "big" }, fmt(playable)),
      h("div", { class: "muted" }, `questions in ${INDEX.categories.length} categories · ${fmt(totalSeen())} played so far`),
      h("div", { class: "muted small", id: "offline-status" }, "Checking offline status…")),
    flash ? h("div", { class: "banner" }, flash) : null,
    game ? h("button", { class: "primary", onclick: () => { keepAwake(true); go("play"); if (game.current?.phase === "ask") startTimer(); } },
      `Continue game · ${game.players.map(p => p.name + " " + fmt(p.score)).join(" – ")}`) : null,
    h("button", { class: game ? "" : "primary", onclick: () => { if (!setup) setup = defaultSetup(); go("setup"); } }, "New game"),
    h("div", { class: "row" },
      h("button", { class: "grow", onclick: () => go("stats") }, "📊 Stats"),
      h("button", { class: "grow", onclick: () => go("settings") }, "⚙️ Settings")),
    h("div", { class: "spacer" }),
    h("p", { class: "muted small center" },
      `Reading: ${settings.reading === "aloud" ? "phone reads aloud" : "players read"} · Answers: ${settings.answerStyle === "choices" ? "multiple choice" : "open answer"}`),
  ];
}

function vSetup() {
  const s = setup;
  const groups = {};
  for (const c of INDEX.categories) (groups[c.group] = groups[c.group] || []).push(c);
  const on = new Set(s.cats);
  const err = h("div", { class: "small", style: "color: var(--bad)" });

  const playerRows = s.players.map((p, i) => h("div", { class: "player-row" },
    h("button", { class: "colorbtn", style: `background:${p.color}`, "aria-label": "Change color",
      onclick: () => { p.color = COLORS[(COLORS.indexOf(p.color) + 1) % COLORS.length]; render(); } }),
    h("input", { type: "text", value: p.name, maxlength: "16", "aria-label": `Player ${i + 1} name`,
      oninput: e => { p.name = e.target.value; err.textContent = ""; } }),
    s.players.length > 1 ? h("button", { class: "small icon ghost", "aria-label": "Remove player",
      onclick: () => { s.players.splice(i, 1); render(); } }, "✕") : null));

  return [
    topbar("New game", backBtn()),
    h("h3", null, "Players"),
    h("div", { class: "stack" }, playerRows,
      s.players.length < 6 ? h("button", { class: "small", onclick: () => {
        s.players.push({ name: "Player " + (s.players.length + 1), color: COLORS.find(c => !s.players.some(p => p.color === c)) || COLORS[0] }); render();
      } }, "+ Add player") : null),
    h("h3", null, "Mode"),
    h("div", { class: "stack" }, Object.entries(MODES).map(([id, m]) =>
      h("button", { "aria-pressed": String(s.mode === id), style: "text-align:left", onclick: () => { s.mode = id; render(); } },
        h("div", null, m.name), h("div", { class: "small", style: "font-weight:400; opacity:.8; margin-top:2px" }, m.desc)))),
    s.mode !== "marathon" ? [h("h3", null, "Questions per player"),
      seg([[5, "5"], [10, "10"], [15, "15"], [20, "20"], [30, "30"]], s.perPlayer, v => { s.perPlayer = v; render(); })] : null,
    h("div", { class: "row" }, h("h3", { class: "grow" }, `Categories · ${on.size} of ${INDEX.categories.length}`),
      h("button", { class: "small ghost", onclick: () => { s.cats = INDEX.categories.map(c => c.id); render(); } }, "All"),
      h("button", { class: "small ghost", onclick: () => { s.cats = []; render(); } }, "None")),
    Object.entries(groups).map(([g, cats]) => h("div", { class: "stack", style: "gap:6px" },
      h("button", { class: "grouphdr", onclick: () => {
        const all = cats.every(c => on.has(c.id));
        s.cats = all ? s.cats.filter(id => !cats.some(c => c.id === id)) : [...new Set([...s.cats, ...cats.map(c => c.id)])];
        render();
      } }, g + (cats.every(c => on.has(c.id)) ? " · tap to clear" : " · tap for all")),
      h("div", { class: "chips" }, cats.map(c => h("button", { class: "chip", "aria-pressed": String(on.has(c.id)), onclick: () => {
        s.cats = on.has(c.id) ? s.cats.filter(x => x !== c.id) : [...s.cats, c.id]; render();
      } }, c.icon + " " + c.name, h("span", { class: "n" }, fmt(c.count))))))),
    h("div", { class: "footer-actions" }, err,
      h("button", { class: "primary", onclick: () => {
        if (!s.cats.length) { err.textContent = "Pick at least one category."; return; }
        if (s.players.some(p => !p.name.trim())) { err.textContent = "Give every player a name."; return; }
        const names = s.players.map(p => p.name.trim().toLowerCase());
        if (new Set(names).size !== names.length) { err.textContent = "Each player needs a different name."; return; }
        flash = ""; startGame();
      } }, "Start game")),
  ];
}

function vScores() {
  return h("div", { class: "scores" }, game.players.map((p, i) =>
    h("div", { class: "score" + (i === game.turn ? " turn" : ""), style: `--pc:${p.color}` },
      h("div", { class: "name" }, h("span", { class: "dot", style: `background:${p.color}` }), p.name),
      h("div", { class: "pts" }, fmt(p.score)))));
}

function vPlay() {
  if (!game) return vHome();
  const cur = game.current, p = curPlayer();
  const total = totalQuestions();
  const menu = h("button", { class: "small ghost", onclick: () => { stopSpeaking(); stopTimer(); keepAwake(false); go("home"); } }, "‹ Pause");
  const endBtn = h("button", { class: "small ghost", onclick: () => { if (confirm("End this game now?")) endGame(); } }, "End");
  const header = topbar(game.mode === "marathon" ? `Question ${game.idx + 1}` : `Question ${game.idx + 1} of ${total}`, menu, endBtn);
  const prog = game.mode === "marathon" ? null :
    h("div", { class: "progress" }, h("div", { style: `width:${Math.round(game.idx / total * 100)}%` }));

  if (cur.phase === "draft") {
    const picker = game.players[nextIdx(game.turn)];
    return [header, prog, vScores(),
      h("h2", null, `${picker.name}, pick ${p.name}'s category`),
      h("p", { class: "muted" }, "Pass the phone. Choose wisely."),
      h("div", { class: "draftpick" }, cur.draftOptions.map(c =>
        h("button", { onclick: () => loadQuestion(c) }, CAT[c].icon + " " + CAT[c].name))),
    ];
  }

  const isTF = cur.options.length === 2;
  const meta = h("div", { class: "qmeta" },
    h("span", { class: "turnpill", style: `background:${cur.phase === "steal" ? game.players[cur.stealer].color : p.color}` },
      cur.phase === "steal" ? `${game.players[cur.stealer].name} steals` : `${p.name}'s turn`),
    h("span", { class: "pill" }, CAT[cur.cat].icon + " " + CAT[cur.cat].name),
    h("span", { class: "pill" }, `${DIFF_NAME[cur.d]} · ${POINTS[cur.d]}`),
    h("span", { class: "spacer" }),
    settings.timer && cur.phase === "ask" ? h("span", { class: "timer", id: "timer" }, settings.timer + "s") : null);

  const qText = h("div", { class: "question" + (cur.q.length > 150 ? " long" : "") }, isTF ? "True or false: " + cur.q : cur.q);
  const tools = h("div", { class: "row" },
    h("button", { class: "small", onclick: () => speak(questionSpeech(cur, p), true) }, "🔊 Read it"),
    cur.phase === "ask" ? h("button", { class: "small ghost", onclick: skipQuestion }, "Skip question") : null);

  let body;
  if (settings.answerStyle === "choices" || isTF) {
    body = h("div", { class: "choices" }, cur.options.map((o, i) => {
      let cls = "choice";
      const done = cur.phase === "done";
      if (done && o === cur.a) cls += " right";
      else if (cur.picked.includes(o)) cls += " wrong";
      else if (done) cls += " dim";
      return h("button", { class: cls, disabled: done || cur.picked.includes(o), onclick: () => answer(o) },
        h("span", { class: "letter" }, "ABCD"[i]), o);
    }));
  } else {
    body = vOpenAnswer(cur, p);
  }

  let feedback = null;
  if (cur.phase === "steal" && (settings.answerStyle === "choices" || isTF)) {
    const s = game.players[cur.stealer];
    feedback = h("div", { class: "stack" },
      h("div", { class: "feedback bad" }, (cur.timedOut ? "Time's up. " : "Not quite. ") + `${s.name}, steal for ${POINTS[cur.d] / 2}?`),
      settings.answerStyle === "choices" ? h("button", { class: "small ghost", onclick: () => finish("wrong") }, "No steal, show answer") : null);
  } else if (cur.phase === "done") {
    const msg = cur.result === "right" ? `Correct! +${POINTS[cur.d]} for ${p.name}`
      : cur.result === "stolen" ? `Stolen! +${POINTS[cur.d] / 2} for ${game.players[cur.stealer].name}`
      : `Answer: ${cur.a}`;
    feedback = h("div", { class: "feedback " + (cur.result === "wrong" ? "bad" : "good") }, msg);
  }

  const hideBtn = cur.phase === "done" ? h("button", { class: "small ghost", onclick: e => {
    hideQuestion(cur.id); e.target.textContent = "Hidden. You won't see it again."; e.target.disabled = true;
  } }, "🚩 Wrong or outdated? Hide this question") : null;
  const next = cur.phase === "done" ? h("div", { class: "footer-actions" },
    h("button", { class: "primary", onclick: () => nextQuestion() }, game.idx + 1 >= total ? "See results" : "Next question")) : null;

  return [header, prog, vScores(), flash ? h("div", { class: "banner" }, flash) : null, meta, qText, tools, body, feedback, hideBtn, next];
}

function vOpenAnswer(cur, p) {
  if (cur.phase === "done") return h("div", { class: "answerbox" }, cur.a);
  const steal = canSteal() ? game.players[nextIdx(game.turn)] : null;
  if (!cur.revealed) {
    return h("div", { class: "stack" },
      h("p", { class: "muted center" }, `${p.name}, say your answer out loud.` +
        (steal ? ` ${steal.name}, if you think that's wrong, say yours before the reveal.` : "")),
      h("button", { class: "primary", onclick: () => reveal() }, "Show answer"));
  }
  return h("div", { class: "stack" },
    h("div", { class: "answerbox" }, cur.a),
    h("p", { class: "center muted" }, cur.timedOut ? "Time's up. Who had it?" : "Who got it?"),
    cur.timedOut || cur.phase === "steal" ? null : h("button", { class: "primary", onclick: () => judge("right") }, `✓ ${p.name} got it · +${POINTS[cur.d]}`),
    steal ? h("button", { onclick: () => judge("stolen") }, `⚡ ${steal.name} stole it · +${POINTS[cur.d] / 2}`) : null,
    h("button", { class: "ghost", onclick: () => judge("wrong") }, "✗ Nobody"));
}
function reveal() {
  const cur = game.current;
  cur.revealed = true; stopTimer(); saveGame(); render();
  speak(`The answer is ${cur.a}.`);
}
function judge(result) {
  const cur = game.current, p = curPlayer();
  if (!cur.timedOut && cur.phase === "ask") record(p, cur.cat, result === "right");
  if (result === "right") { award(p, POINTS[cur.d]); finish("right", p); }
  else if (result === "stolen") {
    cur.stealer = nextIdx(game.turn);
    const s = game.players[cur.stealer];
    s.steals = (s.steals || 0) + 1;
    award(s, POINTS[cur.d] / 2); finish("stolen", s);
  } else finish("wrong");
}

function vEnd() {
  const g = lastGame;
  if (!g) return vHome();
  const ranked = g.players.slice().sort((a, b) => b.score - a.score);
  const w = g.over.winners;
  const best = p => {
    const e = Object.entries(p.cats).filter(([, v]) => v[1] >= 2).sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1] || b[1][1] - a[1][1])[0];
    return e ? `${CAT[e[0]].icon} ${CAT[e[0]].name} ${e[1][0]}/${e[1][1]}` : "—";
  };
  return [
    h("div", { class: "confetti" }, w.length === 1 ? "🏆" : "🤝"),
    h("div", { class: "winner" }, w.length === 1 ? `${w[0]} wins!` : "It's a tie!"),
    h("div", { class: "card list" }, ranked.map(p => h("div", null,
      h("span", null, h("span", { class: "dot", style: `background:${p.color}; margin-right:8px` }), p.name),
      h("strong", null, fmt(p.score))))),
    h("h3", null, "This game"),
    h("div", { class: "card list" }, ranked.map(p => h("div", null,
      h("span", null, p.name), h("span", { class: "muted" }, `${p.right}/${p.asked} right` + (p.steals ? ` · ${p.steals} steal${p.steals > 1 ? "s" : ""}` : "") + ` · best: ${best(p)}`)))),
    h("div", { class: "spacer" }),
    h("button", { class: "primary", onclick: () => startGame() }, "Rematch"),
    h("button", { onclick: () => go("home") }, "Home"),
  ];
}

function vStats() {
  const players = Object.values(stats.players).sort((a, b) => b.wins - a.wins || b.points - a.points);
  const cats = INDEX.categories.slice().sort((a, b) => a.name.localeCompare(b.name));
  return [
    topbar("Stats", backBtn()),
    h("h3", null, `Lifetime · ${fmt(stats.games)} games`),
    players.length ? h("div", { class: "card list" }, players.map(p => {
      const best = Object.entries(p.cats).filter(([c, v]) => v[1] >= 5 && CAT[c]).sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1])[0];
      return h("div", { style: "flex-direction:column; align-items:stretch; gap:2px" },
        h("div", { class: "row" }, h("strong", { class: "grow" }, p.name), h("span", null, `${p.wins} wins`)),
        h("div", { class: "muted small" }, `${fmt(p.points || 0)} points · ${p.asked ? Math.round(p.right / p.asked * 100) : 0}% right (${fmt(p.right)}/${fmt(p.asked)})` +
          (best ? ` · best: ${CAT[best[0]].name} ${Math.round(best[1][0] / best[1][1] * 100)}%` : "")));
    })) : h("p", { class: "muted" }, "Play a game and your rivalry shows up here."),
    h("h3", null, `Questions played · ${fmt(totalSeen())} of ${fmt(INDEX.total)}`),
    h("p", { class: "muted small" }, "New games pull unplayed questions first. A category starts over on its own once you've seen all of it."),
    h("div", { class: "card list" }, cats.map(c => h("div", null,
      h("span", null, c.icon + " " + c.name),
      h("span", { class: "muted" }, `${fmt(seenCount(c.id))} / ${fmt(c.count)}`)))),
  ];
}

function vSettings() {
  const set = (k, v) => { settings[k] = v; saveSettings(); render(); };
  const vs = voices();
  return [
    topbar("Settings", backBtn()),
    h("div", { class: "card" },
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Who reads the questions"),
        seg([["aloud", "🔊 Phone reads aloud"], ["players", "🗣️ A player reads"]], settings.reading, v => set("reading", v)),
        h("div", { class: "muted small" }, settings.reading === "aloud"
          ? "The phone speaks each question so the driver can play without looking. Works offline with your phone's built-in voices."
          : "Whoever's holding the phone reads out loud. You can still tap 🔊 on any question.")),
      settings.reading === "aloud" ? [
        toggleRow("Read the answer choices too", settings.readChoices, v => set("readChoices", v)),
        h("div", { class: "setting" },
          h("div", { class: "label" }, `Speaking speed · ${settings.rate.toFixed(1)}×`),
          h("input", { type: "range", min: "0.6", max: "1.4", step: "0.1", value: String(settings.rate),
            onchange: e => { settings.rate = Number(e.target.value); saveSettings(); render(); speak("This is how fast I'll read.", true); } })),
        vs.length ? h("div", { class: "setting" },
          h("div", { class: "label" }, "Voice"),
          h("select", { onchange: e => { settings.voice = e.target.value; saveSettings(); speak("Hi! Ready for some trivia?", true); } },
            h("option", { value: "" }, "Default"),
            vs.map(v => h("option", { value: v.name, selected: v.name === settings.voice }, `${v.name} (${v.lang})`)))) : null,
      ] : null),
    h("div", { class: "card" },
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Answer style"),
        seg([["choices", "Multiple choice"], ["open", "Open answer"]], settings.answerStyle, v => set("answerStyle", v)),
        h("div", { class: "muted small" }, settings.answerStyle === "choices"
          ? "Tap one of four choices."
          : "Harder. No choices shown. Say your answer, then reveal it and mark right or wrong.")),
      toggleRow("Steals", settings.steals, v => set("steals", v), "A missed question passes to the next player for half points."),
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Answer timer"),
        seg([[0, "Off"], [20, "20s"], [30, "30s"], [45, "45s"]], settings.timer, v => set("timer", v))),
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Difficulty"),
        seg([["any", "Mixed"], ["1", "Easy"], ["2", "Medium"], ["3", "Hard"]], settings.difficulty, v => set("difficulty", v)),
        h("div", { class: "muted small" }, "Most of the big open banks are rated medium, so easy and hard draw from fewer questions.")),
      toggleRow("Include true or false questions", settings.trueFalse, v => set("trueFalse", v))),
    h("div", { class: "card" },
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Theme"),
        seg([["dark", "Dark"], ["light", "Light"], ["auto", "Auto"]], settings.theme, v => set("theme", v))),
      toggleRow("Keep screen on during games", settings.wakeLock, v => set("wakeLock", v))),
    h("div", { class: "card" },
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Question history"),
        h("div", { class: "muted small" }, `${fmt(totalSeen())} questions played. Reset to make every question fair game again.`),
        h("button", { onclick: () => { if (confirm("Forget every question you've played?")) { for (const k in seen) delete seen[k]; saveSeen(); flash = "Question history cleared."; go("home"); } } }, "Reset question history")),
      hidden.size ? h("div", { class: "setting" },
        h("div", { class: "label" }, "Hidden questions"),
        h("div", { class: "muted small" }, `${fmt(hidden.size)} questions you flagged are hidden.`),
        h("button", { onclick: () => { hidden.clear(); store.set("hidden", []); render(); } }, "Show them again")) : null,
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Stats"),
        h("button", { onclick: () => { if (confirm("Erase all wins and stats?")) { stats = { games: 0, players: {} }; store.set("stats", stats); flash = "Stats cleared."; go("home"); } } }, "Reset stats")),
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Offline"),
        h("div", { class: "muted small", id: "offline-status" }, "Checking…"))),
    h("p", { class: "muted small center" },
      `Version ${VERSION}. Questions from Open Trivia DB (opentdb.com) and OpenTriviaQA (github.com/uberspot/OpenTriviaQA), CC BY-SA 4.0, plus original themed packs. Not affiliated with any franchise named in categories.`),
  ];
}

function render() {
  const views = { home: vHome, setup: vSetup, play: vPlay, end: vEnd, stats: vStats, settings: vSettings };
  mount((views[view] || vHome)());
  if (view !== "play") stopTimer();
  updateOfflineStatus();
}

/* ---------- offline ---------- */
async function updateOfflineStatus() {
  const el = document.getElementById("offline-status");
  if (!el) return;
  if (!("serviceWorker" in navigator) || !("caches" in window)) { el.textContent = "This browser can't save the game for offline use."; return; }
  try {
    const keys = await caches.keys();
    let have = 0;
    for (const k of keys) {
      const c = await caches.open(k);
      for (const cat of INDEX.categories) if (await c.match("data/" + cat.id + ".json")) have++;
    }
    const all = INDEX.categories.length;
    el.textContent = have >= all ? "✓ Saved for offline play. Airplane mode is fine." : `Saving for offline… ${have}/${all} packs`;
    if (have < all) setTimeout(updateOfflineStatus, 1500);
  } catch { el.textContent = ""; }
}

/* ---------- boot ---------- */
async function boot() {
  applyTheme();
  try { await loadIndex(); }
  catch { mount(h("h1", null, "Road trip trivia"), h("p", null, "Couldn't load the questions. Open the app once with a connection so it can save them.")); return; }
  if (!setup) setup = defaultSetup();
  if (game && !game.current) game = null;
  render();
  if (synth && synth.onvoiceschanged !== undefined) synth.onvoiceschanged = () => { if (view === "settings") render(); };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => setTimeout(updateOfflineStatus, 1000)).catch(() => {});
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
boot();
})();
