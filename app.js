/* Road Trip Trivia: offline pass-and-play trivia. No dependencies. */
(() => {
"use strict";

const VERSION = "1.7.0";
const COLORS = ["#4ea1ff", "#ff7eb6", "#ffc53d", "#3ecf8e", "#b18cff", "#ff8a4c"];
const POINTS = { 1: 100, 2: 200, 3: 300 };
const DIFF_NAME = { 1: "easy", 2: "medium", 3: "hard" };
const MODES = {
  h2h: { name: "Head to head", desc: "Take turns. Miss one and the next player can steal it for half points." },
  draft: { name: "Category draft", desc: "Before each turn, your opponent picks your category from three." },
  strikes: { name: "3 strikes", desc: "A team game. Take turns answering, and talk it over if you like. Three misses between you ends the run. Beat your best streak." },
  marathon: { name: "Mile marker marathon", desc: "No end. Play the whole drive, pause any time, pick it back up later." },
};
const endless = m => m === "marathon" || m === "strikes";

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
  const idx = view.startsWith("g-") ? (pg ? `${pg.turn}.${pg.round}.${pg.data && pg.data.step}` : null) : game ? game.idx : null;
  const same = view === mountedView && idx === mountedIdx;
  window.scrollTo(0, same ? y : 0);
  // slide in only for a new screen or question, not when the same screen redraws
  $app.classList.remove("enter");
  if (!same) { void $app.offsetWidth; $app.classList.add("enter"); }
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
  // too few at this difficulty: any difficulty, still minus hidden questions and true or false if that's off
  const any = all.length ? all : (await loadCat(cat)).filter(q => !hidden.has(q[0]) && (settings.trueFalse || q[3].length > 1));
  const pool = any.length ? any : await loadCat(cat);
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
// iPhones only let a page talk once speech has started inside a tap, and the first question is read after it loads.
if (synth) document.addEventListener("click", () => { const u = new SpeechSynthesisUtterance(" "); u.volume = 0; synth.speak(u); }, { once: true, capture: true });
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
  if (document.visibilityState === "visible" && (view === "play" || view === "g-play" || view === "g-prompt")) keepAwake(true);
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
function totalQuestions() { return endless(game.mode) ? Infinity : game.perPlayer * game.players.length; }
function curPlayer() { return game.players[game.turn]; }
function nextIdx(i) { return (i + 1) % game.players.length; }

async function startGame() {
  store.set("setup", setup);
  game = {
    mode: setup.mode, perPlayer: setup.perPlayer, cats: setup.cats.filter(c => CAT[c]),
    players: setup.players.map(p => ({ name: p.name.trim() || "Player", color: p.color, score: 0, right: 0, asked: 0, cats: {}, strikes: 0, out: false })),
    idx: 0, turn: 0, current: null, started: Date.now(), team: 0, strikes: 0,
  };
  keepAwake(true);
  await nextQuestion(true);
}
async function nextQuestion(first) {
  stopSpeaking(); stopTimer();
  if (!first) game.idx++;
  if (game.idx >= totalQuestions()) return endGame();
  if (game.mode === "strikes" && game.strikes >= 3) return endGame();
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
  if (game.mode === "strikes") { p.score++; game.team++; return; }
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
  return settings.steals && game.mode !== "strikes" && game.players.length > 1 && !(settings.answerStyle === "choices" && c.options.length < 3);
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
  if (game.mode === "strikes") {
    if (result === "wrong") { game.strikes++; cur.strike = game.strikes; }
    saveGame(); render();
    if (result === "right") speak(`Correct! Your run is at ${game.team}.`);
    else if (game.strikes >= 3) speak(`Three strikes. Your run ends at ${game.team}. The answer was ${cur.a}.`);
    else speak(`Strike ${game.strikes === 1 ? "one" : "two"}. The answer is ${cur.a}.`);
    return;
  }
  saveGame(); render();
  if (result === "right") speak(`Correct! ${POINTS[cur.d]} points for ${who.name}.`);
  else if (result === "stolen") speak(`Stolen! ${who.name} gets ${POINTS[cur.d] / 2}.`);
  else speak(`The answer is ${cur.a}.`);
}
function endGame() {
  stopSpeaking(); stopTimer(); keepAwake(false);
  if (game.mode === "strikes") return endTeamRun();
  const ranked = game.players.slice().sort((a, b) => b.score - a.score);
  const top = ranked[0].score;
  const winners = ranked.filter(p => p.score === top && top > 0);
  stats.games++;
  for (const p of game.players) {
    const sp = stats.players[p.name.toLowerCase()];
    if (!sp) continue;
    sp.games++;
    if (winners.length === 1 && winners[0] === p && game.players.length > 1) sp.wins++;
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
function teamKey(players) { return players.map(p => p.name.toLowerCase()).sort().join(" & "); }
function endTeamRun() {
  const runs = stats.teamRuns || (stats.teamRuns = {});
  const k = teamKey(game.players);
  const r = runs[k] || (runs[k] = { name: game.players.map(p => p.name).join(" & "), best: 0, runs: 0 });
  game.prevBest = r.best;
  r.runs++; r.best = Math.max(r.best, game.team);
  stats.games++;
  for (const p of game.players) { const sp = stats.players[p.name.toLowerCase()]; if (sp) sp.games++; }
  store.set("stats", stats);
  game.over = { winners: [], ranked: game.players.map(p => p.name) };
  const finished = game;
  game = null; saveGame();
  lastGame = finished;
  go("end");
  speak(`Run over at ${finished.team}.` + (finished.team > finished.prevBest && finished.prevBest ? " New best!" : ""));
}

/* ---------- views ---------- */
function tile(icon, name, sub, onclick) {
  return h("button", { class: "tile", onclick }, h("div", { class: "ti" }, icon), h("div", { class: "tn" }, name), h("div", { class: "td" }, sub));
}
function continueBtn(title, sub, onclick) {
  return h("button", { class: "primary continue", onclick },
    h("span", { class: "play" }, "▶"), h("span", { class: "grow" }, h("span", { class: "ct" }, "Continue " + title), h("span", { class: "cs" }, sub)));
}
function vHome() {
  const newTrivia = mode => { if (!setup) setup = defaultSetup(); setup.mode = mode; go("setup"); };
  return [
    h("h1", null, "Road trip games"),
    h("div", { class: "muted small", id: "offline-status" }, "Checking offline status…"),
    flash ? h("div", { class: "banner" }, flash) : null,
    game ? continueBtn(game.mode === "strikes" ? "3 Strikes" : MODES[game.mode].name,
      game.mode === "strikes" ? `Run of ${fmt(game.team || 0)} · ${game.strikes || 0} strike${game.strikes === 1 ? "" : "s"}` : game.players.map(p => `${p.name} ${fmt(p.score)}`).join("  ·  "),
      () => { keepAwake(true); go("play"); if (game.current?.phase === "ask") startTimer(); }) : null,
    pg && pg.data ? continueBtn(GAMES[pg.id].icon + " " + GAMES[pg.id].name,
      pg.id === "spectrum" ? `Team score ${pg.team}` : pg.id === "ladder" || pg.id === "banker" ? `${partyTurn().name}'s turn` : pg.players.map(p => `${p.name} ${p.score}`).join("  ·  "),
      () => { keepAwake(true); go("g-play"); }) : null,
    h("h3", null, `Trivia · ${fmt(INDEX.total)} questions · ${fmt(totalSeen())} played`),
    h("div", { class: "tiles" },
      tile("🧠", "Trivia", "Head to head, draft or marathon", () => newTrivia(setup && setup.mode !== "strikes" ? setup.mode : "h2h")),
      tile("⚾", "3 Strikes", "Team streak. How far can you go?", () => newTrivia("strikes")),
      tile(GAMES.ladder.icon, GAMES.ladder.name, GAMES.ladder.short, () => openParty("ladder"))),
    h("h3", null, "Party games"),
    h("div", { class: "tiles" }, ["closest", "great-minds", "spectrum", "twenty", "banker", "name-it", "movie-link"].map(id => tile(GAMES[id].icon, GAMES[id].name, GAMES[id].short, () => openParty(id)))),
    h("div", { class: "row" },
      h("button", { class: "grow", onclick: () => go("stats") }, "📊 Stats"),
      h("button", { class: "grow", onclick: () => go("settings") }, "⚙️ Settings")),
    h("p", { class: "muted small center" },
      `Reading: ${settings.reading === "aloud" ? "phone reads aloud" : "players read"} · Trivia answers: ${settings.answerStyle === "choices" ? "multiple choice" : "open answer"}`),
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
      h("button", { class: "modebtn", "aria-pressed": String(s.mode === id), onclick: () => { s.mode = id; render(); } },
        h("div", null, m.name), h("div", { class: "small desc" }, m.desc)))),
    !endless(s.mode) ? [h("h3", null, "Questions per player"),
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
  if (game.mode === "strikes") {
    const best = ((stats.teamRuns || {})[teamKey(game.players)] || {}).best || 0;
    return h("div", { class: "teamrun" },
      h("div", null, h("div", { class: "muted small" }, "Team run" + (best ? ` · best ${fmt(best)}` : "")), h("div", { class: "pts" }, fmt(game.team))),
      h("div", { class: "strikes big" }, [0, 1, 2].map(i => h("span", { class: i < game.strikes ? "on" : "" }, "✗"))),
      h("div", { class: "who" }, game.players.map((p, i) => h("span", { class: i === game.turn ? "on" : "", style: `--pc:${p.color}` }, h("span", { class: "dot", style: `background:${p.color}` }), p.name, h("b", null, String(p.score))))));
  }
  return h("div", { class: "scores" }, game.players.map((p, i) =>
    h("div", { class: "score" + (i === game.turn ? " turn" : "") + (p.out ? " out" : ""), style: `--pc:${p.color}` },
      h("div", { class: "name" }, h("span", { class: "dot", style: `background:${p.color}` }), p.name),
      h("div", { class: "pts" }, fmt(p.score), game.mode === "strikes" ? h("span", { class: "unit" }, " right") : null))));
}

function vPlay() {
  if (!game) return vHome();
  const cur = game.current, p = curPlayer();
  const total = totalQuestions();
  const menu = h("button", { class: "small ghost", onclick: () => { stopSpeaking(); stopTimer(); keepAwake(false); go("home"); } }, "‹ Pause");
  const endBtn = h("button", { class: "small ghost", onclick: () => { if (confirm("End this game now?")) endGame(); } }, "End");
  const header = topbar(endless(game.mode) ? `Question ${game.idx + 1}` : `Question ${game.idx + 1} of ${total}`, menu, endBtn);
  const prog = endless(game.mode) ? null :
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
    h("span", { class: "pill" }, game.mode === "strikes" ? DIFF_NAME[cur.d] : `${DIFF_NAME[cur.d]} · ${POINTS[cur.d]}`),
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
    const msg = game.mode === "strikes"
      ? cur.result === "right" ? `Correct! Run: ${game.team}` : `${game.strikes >= 3 ? `Three strikes. Run over at ${game.team}` : `Strike ${cur.strike}`} · Answer: ${cur.a}`
      : cur.result === "right" ? `Correct! +${POINTS[cur.d]} for ${p.name}`
      : cur.result === "stolen" ? `Stolen! +${POINTS[cur.d] / 2} for ${game.players[cur.stealer].name}`
      : `Answer: ${cur.a}`;
    feedback = h("div", { class: "feedback " + (cur.result === "wrong" ? "bad" : "good") }, msg);
  }

  const hideBtn = cur.phase === "done" ? h("button", { class: "small ghost", onclick: e => {
    hideQuestion(cur.id); e.target.textContent = "Hidden. You won't see it again."; e.target.disabled = true;
  } }, "🚩 Wrong or outdated? Hide this question") : null;
  const next = cur.phase === "done" ? h("div", { class: "footer-actions" },
    h("button", { class: "primary", onclick: () => nextQuestion() }, game.idx + 1 >= total || (game.mode === "strikes" && game.strikes >= 3) ? "See results" : "Next question")) : null;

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
    cur.timedOut || cur.phase === "steal" ? null : h("button", { class: "primary", onclick: () => judge("right") }, game.mode === "strikes" ? `✓ ${p.name} got it` : `✓ ${p.name} got it · +${POINTS[cur.d]}`),
    steal ? h("button", { onclick: () => judge("stolen") }, `⚡ ${steal.name} stole it · +${POINTS[cur.d] / 2}`) : null,
    h("button", { class: "ghost", onclick: () => judge("wrong") }, game.mode === "strikes" ? "✗ Missed it · strike" : "✗ Nobody"));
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
    const e = Object.entries(p.cats).filter(([, v]) => v[1] >= 2 && v[0] > 0).sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1] || b[1][1] - a[1][1])[0];
    return e ? `${CAT[e[0]].icon} ${CAT[e[0]].name} ${e[1][0]}/${e[1][1]}` : "—";
  };
  if (g.mode === "strikes") {
    const newBest = g.team > (g.prevBest || 0);
    return [
      h("div", { class: "confetti" }, newBest && g.prevBest ? "🎉" : "⚾"),
      h("div", { class: "winner" }, `${fmt(g.team)} in a row`),
      h("p", { class: "center muted" }, newBest && g.prevBest ? `New team best! Old best: ${fmt(g.prevBest)}.` : g.prevBest ? `Team best: ${fmt(g.prevBest)}` : "Your first run. That's the number to beat."),
      h("div", { class: "card list" }, g.players.map(p => h("div", null,
        h("span", null, h("span", { class: "dot", style: `background:${p.color}; margin-right:8px` }), p.name),
        h("span", { class: "muted" }, `${p.right}/${p.asked} right · best: ${best(p)}`)))),
      h("div", { class: "spacer" }),
      h("button", { class: "primary", onclick: () => startGame() }, "Go again"),
      h("button", { onclick: () => go("home") }, "Home"),
    ];
  }
  const solo = g.players.length === 1, unit = "";
  return [
    h("div", { class: "confetti" }, solo ? "🏁" : w.length === 1 ? "🏆" : "🤝"),
    h("div", { class: "winner" }, solo ? `${fmt(g.players[0].score)}${unit || " points"}` : w.length === 1 ? `${w[0]} wins!` : "It's a tie!"),
    h("div", { class: "card list" }, ranked.map(p => h("div", null,
      h("span", null, h("span", { class: "dot", style: `background:${p.color}; margin-right:8px` }), p.name),
      h("strong", null, fmt(p.score) + unit)))),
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
    h("h3", null, "🧠 Trivia"),
    players.length ? h("div", { class: "card list" }, players.map(p => {
      const best = Object.entries(p.cats).filter(([c, v]) => v[1] >= 5 && CAT[c]).sort((a, b) => b[1][0] / b[1][1] - a[1][0] / a[1][1])[0];
      return h("div", { style: "flex-direction:column; align-items:stretch; gap:2px" },
        h("div", { class: "row" }, h("strong", { class: "grow" }, p.name), h("span", null, `${p.wins} wins`)),
        h("div", { class: "muted small" }, `${fmt(p.points || 0)} points · ${p.asked ? Math.round(p.right / p.asked * 100) : 0}% right (${fmt(p.right)}/${fmt(p.asked)})` +
          (best ? ` · best: ${CAT[best[0]].name} ${Math.round(best[1][0] / best[1][1] * 100)}%` : "") +
          ""));
    })) : h("p", { class: "muted" }, "Play a game and your rivalry shows up here."),
    stats.teamRuns && Object.keys(stats.teamRuns).length ? [h("h3", null, "⚾ 3 Strikes"), h("div", { class: "card list" },
      Object.values(stats.teamRuns).sort((a, b) => b.best - a.best).map(r => h("div", null, h("span", null, r.name), h("span", { class: "muted" }, `best ${fmt(r.best)} in a row · ${r.runs} run${r.runs === 1 ? "" : "s"}`))))] : null,
    vPartyStats(),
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
        h("button", { onclick: () => { if (confirm("Forget every question you've played?")) { for (const k in seen) delete seen[k]; saveSeen(); store.del("gseen"); flash = "Question history cleared."; go("home"); } } }, "Reset question history")),
      hidden.size ? h("div", { class: "setting" },
        h("div", { class: "label" }, "Hidden questions"),
        h("div", { class: "muted small" }, `${fmt(hidden.size)} questions you flagged are hidden.`),
        h("button", { onclick: () => { hidden.clear(); store.set("hidden", []); render(); } }, "Show them again")) : null,
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Stats"),
        h("button", { onclick: () => { if (confirm("Erase all wins and stats?")) { stats = { games: 0, players: {} }; store.set("stats", stats); pstats = {}; store.set("pstats", pstats); flash = "Stats cleared."; go("home"); } } }, "Reset stats")),
      h("div", { class: "setting" },
        h("div", { class: "label" }, "Offline"),
        h("div", { class: "muted small", id: "offline-status" }, "Checking…"))),
    h("p", { class: "muted small center" },
      `Version ${VERSION}. Questions from Open Trivia DB (opentdb.com) and OpenTriviaQA (github.com/uberspot/OpenTriviaQA), CC BY-SA 4.0, plus original themed packs. Not affiliated with any franchise named in categories.`),
  ];
}

/* ================= party games ================= */
const GAMES = {
  closest: { name: "Closest Wins", icon: "🎯", short: "Guess the number", min: 2, rounds: [5, 10, 15, 20], def: 10, roundLabel: "Rounds",
    how: ["The phone asks a question with a number for an answer.", "Everyone says a guess out loud, then types it in (or skip typing and pick the winner yourselves).", "Closest guess gets 1 point. Within 5% of the real answer is a bullseye: 2 points."] },
  spectrum: { name: "Spectrum", icon: "🌈", short: "Find the hidden spot", min: 2, rounds: [5, 8, 10, 15], def: 8, roundLabel: "Rounds",
    how: ["You play as a team and try to beat your best score.", "The clue giver secretly sees a target on a scale like Underrated ↔ Overrated and says one thing that sits there (say, \"pineapple pizza\").", "The guesser slides the needle to where they think it is. Dead on is 4 points, close is 3 or 2.", "Clue giver swaps every round. The passenger works the slider when the driver guesses."] },
  twenty: { name: "20 Questions", icon: "❓", short: "Yes or no, 20 tries", min: 2, rounds: [2, 4, 6, 10], def: 4, roundLabel: "Rounds",
    how: ["One player holds the phone and sees a secret: an animal, person, character, place, thing, food or movie.", "Everyone else asks yes-or-no questions. Tap +1 for each one.", "Get it in N questions and you earn 21 − N points. Stump them all 20 and the holder gets 10.", "Hints are there if you're stuck. Each one costs a question."] },
  ladder: { name: "Money Ladder", icon: "💰", short: "Climb to $1,000,000", min: 1,
    how: ["15 multiple-choice questions, getting harder, from $100 up to $1,000,000.", "Clear $1,000 and $32,000 and that money is safe. Miss a question and you fall back to your last safe level.", "Walk away any time and keep what you've won.", "One time each: 50:50 removes two wrong answers, Ask the car lets you ask everyone, Swap trades the question for a new one.", "Each player gets a climb. Most money wins."] },
  "great-minds": { name: "Great Minds", icon: "💭", short: "Think like the table", min: 2, rounds: [5, 10, 15], def: 10, roundLabel: "First to", firstTo: true,
    how: ["You need paper and a pen each. Put the phone in the middle of the table.", "The phone asks a question with no right answer, like \"Name a breakfast food\". Everyone secretly writes one answer.", "When everyone's done, tap Flip and turn your papers over together.", "Everyone who wrote the most common answer scores a point (close enough counts, like \"pancake\" and \"pancakes\"). If there's no single most common answer, nobody scores. With two players, you both score when you match.", "Black sheep 🐑 (3+ players): if exactly one person wrote an answer nobody else did, tap them and they take the black sheep. It stays with them until someone else is the odd one out.", "First to the target score wins, but not while holding the black sheep: keep playing until someone without it gets there. A tie at the top plays on until it's broken. Don't be clever: think like everyone else."] },
  "name-it": { name: "Name It", icon: "🗣️", short: "Go around the car", prompt: true,
    how: ["The phone gives a category, like pizza toppings or rock bands.", "Go around the car in order. Each person names one thing that fits, on a steady beat (clap twice between turns) or 5 to 10 seconds each.", "Stall, get it wrong or repeat something already said, and you're out for the round.", "Last one left wins and gets the next category."] },
  "movie-link": { name: "Movie Link", icon: "🎞️", short: "Movie, actor, movie…", prompt: true,
    how: ["The phone names a movie to start the chain.", "The next player names an actor in it. The player after that names a different movie with that actor, then a different actor from that movie, and so on.", "Nothing can be named twice in a round. Take 10 to 15 seconds a turn, and give the driver extra time in traffic.", "Freeze, run out of time, make a wrong link or repeat, and you're out. Last one left wins and starts the next round."] },
  banker: { name: "The Banker", icon: "💼", short: "Beat the banker's offer", min: 1,
    how: ["26 cases hide amounts from 1¢ to $1,000,000. Pick one to keep.", "Open the other cases a few at a time. After each round the banker offers to buy your case.", "Take the offer, or keep going and hope your case is big. At the end you can keep your case or swap it.", "Each player plays a game. Biggest take-home wins."] },
};
const LADDER = [100, 200, 300, 500, 1000, 2000, 4000, 8000, 16000, 32000, 64000, 125000, 250000, 500000, 1000000];
const CASE_VALUES = [0.01, 1, 5, 10, 25, 50, 75, 100, 200, 300, 400, 500, 750, 1000, 5000, 10000, 25000, 50000, 75000, 100000, 200000, 300000, 400000, 500000, 750000, 1000000];
const OPEN_PER = [6, 5, 4, 3, 2, 1, 1, 1, 1];
const BANK_FACTOR = [0.18, 0.28, 0.38, 0.48, 0.6, 0.72, 0.82, 0.9, 0.97];
const TWENTY_ARTICLE = { "Animal": "an animal", "Famous person": "a famous person", "Fictional character": "a fictional character", "Place": "a place", "Thing": "a thing", "Food": "a food", "Movie": "a movie" };

let pg = store.get("pg", null);          // the party game in progress
let gsetup = null, lastParty = null;
let pstats = store.get("pstats", {});
function savePg() { if (pg) store.set("pg", pg); else store.del("pg"); }
function money(n) { return n === 0 ? "$0" : n < 1 ? "1¢" : "$" + Math.round(n).toLocaleString(); }
function numFmt(n, unit) { return unit === "year" ? String(n) : Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 }); }
function withUnit(n, unit) { return unit && unit !== "year" ? `${numFmt(n, unit)} ${unit}` : numFmt(n, unit); }
function others(i) { return pg.players.filter((_, j) => j !== i); }
function names(list) { return list.map(p => p.name).join(" & "); }

const GDATA = {};
async function loadDeck(id) {
  if (!GDATA[id]) GDATA[id] = await (await fetch("data/games/" + id + ".json")).json();
  return GDATA[id];
}
const deckKey = { closest: x => x.q, spectrum: x => x.join("|"), twenty: x => x.w, "name-it": x => x, "movie-link": x => x.t, "great-minds": x => x };
async function drawDeck(id) {
  const deck = await loadDeck(id);
  const all = store.get("gseen", {});
  const s = new Set(all[id] || []);
  let fresh = deck.filter(x => !s.has(deckKey[id](x)));
  if (!fresh.length) { s.clear(); fresh = deck; flash = `You've played every ${GAMES[id].name} card. Shuffling the deck.`; }
  const x = pick(fresh);
  s.add(deckKey[id](x)); all[id] = [...s]; store.set("gseen", all);
  return x;
}
// A four-choice trivia question for the Money Ladder, by difficulty, with the same no-repeat memory as trivia.
// When every category has run out at this difficulty, only those questions start over.
function ladderQ(q, cat) { return { id: q[0], cat, q: q[1], a: q[2], options: shuffle([q[2], ...q[3]]), d: q[4] }; }
async function drawChoiceQ(d, again) {
  const pools = [];
  for (const c of shuffle(INDEX.categories.map(c => c.id))) {
    const pool = (await loadCat(c)).filter(q => !hidden.has(q[0]) && q[3].length === 3);
    const byD = pool.filter(q => q[4] === d);
    const use = byD.length >= 15 ? byD : pool;
    const s = seen[c] || (seen[c] = new Set());
    const fresh = use.filter(q => !s.has(q[0]));
    if (fresh.length) {
      const q = pick(fresh);
      s.add(q[0]); saveSeen();
      return ladderQ(q, c);
    }
    pools.push([s, use]);
  }
  if (again) throw new Error("No four-choice questions to play");
  for (const [s, use] of pools) for (const q of use) s.delete(q[0]);
  return drawChoiceQ(d, true);
}
// The top three rungs use the expert set (data/expert.json). Falls back to hard questions if it isn't there.
let EXPERT = null;
async function drawExpertQ() {
  if (!EXPERT) {
    try { EXPERT = INDEX.expert ? await (await fetch("data/expert.json")).json() : []; } catch { EXPERT = []; }
  }
  const pool = EXPERT.filter(q => !hidden.has(q[0]));
  if (!pool.length) return drawChoiceQ(3);
  const s = seen.expert || (seen.expert = new Set());
  let fresh = pool.filter(q => !s.has(q[0]));
  if (!fresh.length) { s.clear(); fresh = pool; }
  const q = pick(fresh);
  s.add(q[0]); saveSeen();
  return ladderQ(q, q[5]);
}

/* ---------- flow ---------- */
function openParty(id) {
  if (GAMES[id].prompt) return openPrompt(id);
  gsetup = { id, rounds: GAMES[id].def }; if (!setup) setup = defaultSetup(); go("g-setup");
}
// Name It and Movie Link: the phone only gives the opening prompt, and the car plays the round out loud.
let card = null;
async function openPrompt(id) {
  flash = "";
  const x = await drawDeck(id);
  card = { id, text: id === "movie-link" ? `${x.t} (${x.y})` : x };
  keepAwake(true);
  go("g-prompt");
  speakPrompt();
}
function speakPrompt(force) {
  const p = card;
  speak(p.id === "movie-link" ? `Movie Link. The first movie is ${p.text.replace(/ \((\d{4})\)$/, ", from $1")}. Next player, name an actor in it.` : `Name It. The category is ${p.text}. Go around the car.`, force);
}
function vPrompt() {
  if (!card) return vHome();
  const G = GAMES[card.id];
  return [
    topbar(G.icon + " " + G.name, backBtn()),
    flash ? h("div", { class: "banner" }, flash) : null,
    h("p", { class: "muted center" }, card.id === "movie-link" ? "Start the chain with" : "The category is"),
    h("div", { class: "answerbox" }, card.text),
    h("div", { class: "row" }, h("button", { class: "small", onclick: () => speakPrompt(true) }, "🔊 Read it")),
    h("details", { class: "card" }, h("summary", null, "How to play"), h("ul", { class: "how" }, G.how.map(t => h("li", null, t)))),
    h("div", { class: "footer-actions" },
      h("button", { class: "primary", onclick: () => openPrompt(card.id) }, card.id === "movie-link" ? "New movie" : "New category"),
      h("button", { onclick: () => go("home") }, "Home")),
  ];
}
async function startParty(id, rounds) {
  store.set("setup", setup);
  const players = setup.players.map(p => ({ name: p.name.trim(), color: p.color, score: 0 }));
  pg = { id, players, round: 0, rounds: GAMES[id].rounds ? rounds : players.length, team: 0, data: null };
  keepAwake(true);
  await ROUND[id]();
}
function nextRound() {
  stopSpeaking();
  pg.round++;
  if (GAMES[pg.id].firstTo ? reachedTarget() : pg.round >= pg.rounds) return endParty();
  ROUND[pg.id]();
}
// "First to N" games: over once one player not holding the black sheep leads alone at N or more.
function reachedTarget() {
  const can = pg.players.filter((p, i) => i !== pg.sheep || pg.players.length < 2);
  const top = Math.max(...can.map(p => p.score));
  return top >= pg.rounds && can.filter(p => p.score === top).length === 1;
}
function partyTurn() { return pg.players[pg.round % pg.players.length]; }
const ROUND = {
  async "great-minds"() {
    const x = await drawDeck("great-minds");
    pg.data = { x, phase: "ask", picked: [], won: [], sheep: null };
    savePg(); go("g-play"); speak(x + ". Write your answer.");
  },
  async closest() {
    const x = await drawDeck("closest");
    pg.data = { x, guesses: pg.players.map(() => ""), phase: "ask", won: [], bull: false };
    savePg(); go("g-play"); speak(x.q);
  },
  async spectrum() {
    const pair = await drawDeck("spectrum");
    pg.data = { pair, target: 4 + Math.floor(Math.random() * 93), guess: 50, phase: "pass" };
    savePg(); go("g-play");
    speak(`${partyTurn().name}, you give the clue this round. Everyone else, don't look at the phone.`);
  },
  async twenty() {
    pg.data = { phase: "pass", item: null, asked: 0, hints: 0 };
    savePg(); go("g-play");
    speak(`Pass the phone to ${partyTurn().name}. Only ${partyTurn().name} looks.`);
  },
  async ladder() {
    pg.data = { step: 0, life: { fifty: true, ask: true, swap: true }, won: 0 };
    await ladderQuestion();
  },
  async banker() {
    pg.data = { cases: shuffle(CASE_VALUES.slice()), mine: null, opened: [], r: 0, left: OPEN_PER[0], phase: "pick", offers: [], deal: null, last: null };
    savePg(); go("g-play");
    speak(`${partyTurn().name}, pick your case. One of these 26 holds a million dollars.`);
  },
};
function endParty() {
  stopSpeaking(); keepAwake(false);
  const g = pg;
  const rec = pstats[g.id] || (pstats[g.id] = {});
  if (g.id === "spectrum") {
    g.played = g.round + (g.data && g.data.phase === "reveal" ? 1 : 0);
    const k = names(g.players).toLowerCase();
    const r = rec[k] || (rec[k] = { name: names(g.players), games: 0, wins: 0, best: 0 });
    g.prevBest = r.best;
    r.games++; r.best = Math.max(r.best, g.team);
    speak(`Final score ${g.team}.` + (g.team > g.prevBest && g.prevBest ? " New best!" : ""));
  } else {
    const sheep = g.sheep != null && g.players.length > 1 ? g.players[g.sheep] : null;
    const can = g.players.filter(p => p !== sheep);
    const top = Math.max(...can.map(p => p.score));
    const winners = can.filter(p => p.score === top);
    g.sheepName = sheep ? sheep.name : null;
    g.winners = winners.map(p => p.name);
    for (const p of g.players) {
      const k = p.name.toLowerCase();
      const r = rec[k] || (rec[k] = { name: p.name, games: 0, wins: 0, best: 0 });
      r.name = p.name; r.games++; r.best = Math.max(r.best, p.score);
      if (winners.length === 1 && winners[0] === p && g.players.length > 1) r.wins++;
    }
    const isMoney = g.id === "ladder" || g.id === "banker";
    if (g.players.length === 1) speak(`You finish with ${isMoney ? money(top) : top + " points"}.`);
    else speak((sheep ? `${sheep.name} has the black sheep and can't win. ` : "") + (winners.length === 1 ? `${winners[0].name} wins with ${isMoney ? money(top) : top + " points"}!` : "It's a tie!"));
  }
  store.set("pstats", pstats);
  lastParty = g; pg = null; savePg();
  go("g-end");
}

/* ---------- closest wins ---------- */
function closestAward(won) {
  const d = pg.data;
  d.won = won;
  const a = d.x.a;
  d.bull = won.length > 0 && d.parsed && won.every(i => d.parsed[i] != null && (a === 0 ? d.parsed[i] === 0 : Math.abs(d.parsed[i] - a) <= Math.abs(a) * 0.05));
  for (const i of won) pg.players[i].score += d.bull ? 2 : 1;
  d.phase = "reveal"; savePg(); render();
  const who = won.length === 0 ? "No points this time." : won.length === pg.players.length && won.length > 1 ? "It's a tie, everyone scores." : `${names(won.map(i => pg.players[i]))} ${won.length > 1 ? "take" : "takes"} it.`;
  speak(`The answer is ${withUnit(a, d.x.unit)}. ${who}${d.bull ? " Bullseye!" : ""}`);
}
function closestReveal() {
  const d = pg.data;
  d.parsed = d.guesses.map(v => { const s = String(v).replace(/[^0-9.\-]/g, ""); const n = parseFloat(s); return s && isFinite(n) ? n : null; });
  if (d.parsed.every(v => v != null)) {
    const diffs = d.parsed.map(v => Math.abs(v - d.x.a));
    const m = Math.min(...diffs);
    return closestAward(diffs.map((x, i) => x === m ? i : -1).filter(i => i >= 0));
  }
  d.phase = "judge"; savePg(); render();
  speak(`The answer is ${withUnit(d.x.a, d.x.unit)}. Who was closer?`);
}
function vClosest() {
  const d = pg.data, x = d.x;
  const out = [h("div", { class: "question" }, x.q),
    h("div", { class: "row" }, h("button", { class: "small", onclick: () => speak(x.q, true) }, "🔊 Read it"))];
  if (d.phase === "ask") {
    out.push(h("p", { class: "muted small" }, "Say your guesses out loud, then type them in. Or leave them blank and pick the winner after the reveal."),
      h("div", { class: "stack" }, pg.players.map((p, i) => h("div", { class: "player-row" },
        h("span", { class: "dot", style: `background:${p.color}` }), h("div", { style: "min-width:84px" }, p.name),
        h("input", { type: "text", inputmode: "decimal", placeholder: x.unit === "year" ? "Year" : "Guess" + (x.unit ? ` (${x.unit})` : ""),
          value: d.guesses[i], "aria-label": `${p.name}'s guess`, oninput: e => { d.guesses[i] = e.target.value; savePg(); } })))),
      h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: closestReveal }, "Reveal answer")));
  } else {
    out.push(h("div", { class: "answerbox" }, withUnit(x.a, x.unit)), x.note ? h("p", { class: "muted center" }, x.note) : null);
    if (d.phase === "judge") {
      out.push(h("p", { class: "center" }, "Who was closer?"),
        pg.players.map((p, i) => h("button", { onclick: () => closestAward([i]) }, `🎯 ${p.name}`)),
        h("button", { class: "ghost", onclick: () => closestAward(pg.players.map((_, i) => i)) }, "🤝 Tie"));
    } else {
      out.push(d.parsed && d.parsed.some(v => v != null) ? h("div", { class: "card list" }, pg.players.map((p, i) => h("div", null,
        h("span", null, h("span", { class: "dot", style: `background:${p.color}; margin-right:8px` }), p.name),
        h("span", { class: "muted" }, d.parsed && d.parsed[i] != null
          ? `${numFmt(d.parsed[i], x.unit)} · ${d.parsed[i] === x.a ? "exact!" : "off by " + numFmt(Math.round(Math.abs(d.parsed[i] - x.a) * 100) / 100, x.unit === "year" ? "" : x.unit)}` : "—")))) : null,
        h("div", { class: "feedback good" }, d.won.length ? `${names(d.won.map(i => pg.players[i]))} +${d.bull ? 2 : 1}${d.bull ? " · bullseye!" : ""}` : "No points"),
        nextBtn());
    }
  }
  return out;
}

/* ---------- great minds ---------- */
const holder = () => pg && pg.sheep != null ? pg.players[pg.sheep] : null;
function vGreatMinds() {
  const d = pg.data;
  const out = [h("p", { class: "muted center" }, "No right answer. Write what everyone else will write."),
    h("div", { class: "answerbox" }, d.x),
    h("div", { class: "row" }, h("button", { class: "small", onclick: () => speak(d.x, true) }, "🔊 Read it"))];
  if (d.phase === "ask") {
    out.push(h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: () => {
      d.phase = "judge"; savePg(); render(); speak("Three. Two. One. Flip!", true);
    } }, "Everyone's written it · Flip!")),
      h("p", { class: "muted center small" }, "✏️ Write your answer secretly. No peeking."));
  } else if (d.phase === "judge") {
    out.push(h("h2", { class: "center" }, "Who wrote the most common answer?"),
      h("p", { class: "muted center small" }, "Tap each of them. If it was a tie for most common, tap nobody."),
      h("div", { class: "chips center-chips" }, pg.players.map((p, i) => h("button", { class: "chip big", "aria-pressed": String(d.picked.includes(i)),
        style: `--pc:${p.color}`, onclick: () => { d.picked = d.picked.includes(i) ? d.picked.filter(j => j !== i) : [...d.picked, i]; if (d.sheep === i) d.sheep = null; savePg(); render(); } },
        h("span", { class: "dot", style: `background:${p.color}; margin-right:6px` }), p.name))),
      pg.players.length >= 3 ? [h("h3", { class: "center" }, "🐑 Odd one out?"),
        h("p", { class: "muted center small" }, holder() ? `${holder().name} has the black sheep. Tap the one person who wrote something nobody else did to pass it on, or leave it.` : "Tap the one person who wrote something nobody else did, if anyone. They take the black sheep and can't win while they hold it."),
        h("div", { class: "chips center-chips" }, pg.players.map((p, i) => h("button", { class: "chip big sheep", "aria-pressed": String(d.sheep === i),
          onclick: () => { d.sheep = d.sheep === i ? null : i; d.picked = d.picked.filter(j => j !== i); savePg(); render(); } },
          pg.sheep === i ? "🐑 " : "", p.name)))] : null,
      h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: () => {
        d.won = d.picked.slice(); for (const i of d.won) pg.players[i].score++;
        d.passed = d.sheep !== null && d.sheep !== pg.sheep; if (d.sheep !== null) pg.sheep = d.sheep;
        d.phase = "done"; savePg(); render();
        speak((d.won.length ? `A point for ${names(d.won.map(i => pg.players[i]))}.` : "No points this round.") + (d.passed ? ` ${holder().name} takes the black sheep.` : ""));
      } }, d.picked.length ? `Score it · +1 for ${d.picked.length === pg.players.length ? "everyone" : d.picked.length === 1 ? pg.players[d.picked[0]].name : d.picked.length + " players"}` : "Nobody scores this round")));
  } else {
    out.push(h("div", { class: "feedback " + (d.won.length ? "good" : "bad") }, d.won.length ? `+1 for ${names(d.won.map(i => pg.players[i]))}` : "No points this round"),
      d.passed ? h("div", { class: "feedback bad" }, `🐑 ${holder().name} takes the black sheep`) : null, nextBtn());
  }
  return out;
}

/* ---------- spectrum ---------- */
function scaleEl(pair, target, guess) {
  const band = (w, cls) => {
    const l = Math.max(0, target - w), r = Math.min(100, target + w);
    return h("div", { class: "band " + cls, style: `left:${l}%; width:${r - l}%` });
  };
  return h("div", { class: "scalewrap" },
    h("div", { class: "ends" }, h("span", null, pair[0]), h("span", null, pair[1])),
    h("div", { class: "scale" },
      target != null ? [band(14, "b2"), band(8, "b3"), band(3, "b4")] : null,
      guess != null ? h("div", { class: "needle", id: "needle", style: `left:${guess}%` }) : null));
}
function spectrumPoints(d) { const x = Math.abs(d.guess - d.target); return x <= 3 ? 4 : x <= 8 ? 3 : x <= 14 ? 2 : 0; }
function vSpectrum() {
  const d = pg.data, giver = partyTurn(), guessers = others(pg.players.indexOf(giver));
  if (d.phase === "pass") return [
    h("h2", null, `${giver.name} gives the clue`), h("p", { class: "muted" }, `${names(guessers)}, look away.`),
    scaleEl(d.pair, null, null),
    h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: () => { d.phase = "peek"; savePg(); render(); } }, `I'm ${giver.name}. Show me the target`))];
  if (d.phase === "peek") return [
    h("h2", null, "Your target"), h("p", { class: "muted" }, "Think of one thing that sits right in the bright middle, and say it out loud."),
    scaleEl(d.pair, d.target, null),
    h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: () => { d.phase = "guess"; savePg(); render(); speak(`${names(guessers)}, where does it go between ${d.pair[0]} and ${d.pair[1]}?`); } }, "Hide it. I said my clue"))];
  if (d.phase === "guess") return [
    h("h2", null, `${names(guessers)}, place the needle`), h("p", { class: "muted" }, "Talk it out, then lock it in."),
    scaleEl(d.pair, null, d.guess),
    h("input", { type: "range", min: "0", max: "100", step: "1", value: String(d.guess), class: "bigrange", "aria-label": "Your guess",
      oninput: e => { d.guess = Number(e.target.value); const n = document.getElementById("needle"); if (n) n.style.left = d.guess + "%"; },
      onchange: () => savePg() }),
    h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: () => {
      d.pts = spectrumPoints(d); pg.team += d.pts; d.phase = "reveal"; savePg(); render();
      speak(d.pts === 4 ? "Bullseye! Four points." : d.pts ? `${d.pts} points.` : "Missed it. No points.");
    } }, "Lock it in"))];
  return [
    h("h2", null, d.pts === 4 ? "Bullseye! 🎯" : d.pts ? `${d.pts} points` : "No points"),
    scaleEl(d.pair, d.target, d.guess),
    h("p", { class: "muted center" }, `Team score: ${pg.team} of ${(pg.round + 1) * 4} possible`),
    nextBtn()];
}

/* ---------- 20 questions ---------- */
function vTwenty() {
  const d = pg.data, holder = partyTurn(), hi = pg.players.indexOf(holder), guessers = others(hi);
  if (d.phase === "pass") return [
    h("h2", null, `${holder.name} holds the secret`), h("p", { class: "muted" }, `Hand the phone to ${holder.name}. ${names(guessers)}, no peeking.`),
    h("div", { class: "spacer" }),
    h("div", { class: "footer-actions" },
      h("button", { class: "primary", onclick: async () => { d.item = await drawDeck("twenty"); d.phase = "secret"; savePg(); render(); } }, "Show me a secret"),
      h("button", { onclick: () => { d.item = null; d.phase = "asking"; savePg(); render(); speak(`${holder.name} is thinking of something. Start asking.`); } }, "I'll think of my own"))];
  if (d.phase === "secret") return [
    h("p", { class: "muted center" }, "Only you see this"),
    h("div", { class: "secret" }, h("div", { class: "muted" }, d.item.c), h("div", { class: "word" }, d.item.w)),
    h("p", { class: "muted small" }, "Answer only yes or no. Hints for later, if they get stuck:"),
    h("ol", { class: "hints" }, d.item.h.map(t => h("li", null, t))),
    h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: () => {
      d.phase = "asking"; savePg(); render();
      speak(`${names(guessers)}, ${holder.name} is thinking of ${TWENTY_ARTICLE[d.item.c] || "something"}. Start asking.`);
    } }, "Got it. Start asking"))];
  if (d.phase === "asking") {
    const left = 20 - d.asked;
    return [
      h("div", { class: "row" }, h("span", { class: "pill" }, d.item ? "It's " + (TWENTY_ARTICLE[d.item.c] || d.item.c) : `${holder.name}'s own pick`), h("span", { class: "spacer" }),
        d.item ? h("button", { class: "small ghost", onclick: () => { d.peek = !d.peek; render(); } }, d.peek ? d.item.w : "Peek 👀") : null),
      h("div", { class: "counter" }, h("div", { class: "n" }, String(d.asked)), h("div", { class: "muted" }, `of 20 questions · ${left} left`)),
      h("div", { class: "dots20" }, Array.from({ length: 20 }, (_, i) => h("span", { class: i < d.asked ? "on" : "" }))),
      d.hints ? h("div", { class: "banner" }, d.item.h.slice(0, d.hints).map((t, i) => h("div", null, `Hint ${i + 1}: ${t}`))) : null,
      left <= 0 ? h("div", { class: "feedback bad" }, "That's 20. Final guess!") : null,
      h("div", { class: "row" },
        h("button", { class: "primary grow", disabled: left <= 0, onclick: () => { d.asked++; savePg(); render(); if (20 - d.asked === 5) speak("Five questions left."); } }, "+1 question"),
        h("button", { class: "icon", "aria-label": "Undo", disabled: d.asked === 0, onclick: () => { d.asked--; savePg(); render(); } }, "↺")),
      d.item && d.hints < 3 && left > 0 ? h("button", { class: "small", onclick: () => { d.hints++; d.asked++; savePg(); render(); speak("Hint. " + d.item.h[d.hints - 1]); } }, "💡 Give a hint (costs a question)") : null,
      h("div", { class: "footer-actions" },
        guessers.map(g => h("button", { onclick: () => twentyDone(pg.players.indexOf(g)) }, `🎉 ${g.name} got it`)),
        h("button", { class: "ghost", onclick: () => twentyDone(-1) }, "😵 Stumped. Reveal it"))];
  }
  const pts = d.winner >= 0 ? Math.max(1, 21 - Math.max(1, d.asked)) : 10;
  return [
    h("div", { class: "secret" }, h("div", { class: "muted" }, d.item ? d.item.c : "Secret"), h("div", { class: "word" }, d.item ? d.item.w : "🤐")),
    h("div", { class: "feedback good" }, d.winner >= 0 ? `${pg.players[d.winner].name} got it in ${Math.max(1, d.asked)} · +${pts}` : `${holder.name} stumped everyone · +10`),
    nextBtn()];
}
function twentyDone(winner) {
  const d = pg.data, holder = partyTurn();
  d.winner = winner; d.phase = "done";
  const n = Math.max(1, d.asked);
  if (winner >= 0) pg.players[winner].score += Math.max(1, 21 - n);
  else holder.score += 10;
  savePg(); render();
  speak(winner >= 0 ? `${pg.players[winner].name} got it in ${n}!` : `Stumped! It was ${d.item ? d.item.w : "a secret"}. ${holder.name} gets 10.`);
}

/* ---------- money ladder ---------- */
function ladderSafe(step) { return step >= 10 ? LADDER[9] : step >= 5 ? LADDER[4] : 0; }
function ladderSpeech() {
  const d = pg.data, c = d.cur;
  return `For ${money(LADDER[d.step])}. ${c.q} ` + c.options.map((o, i) => d.removed.includes(o) ? "" : `${"ABCD"[i]}. ${o}.`).join(" ");
}
async function ladderQuestion() {
  const d = pg.data;
  d.cur = d.step >= 12 ? await drawExpertQ() : await drawChoiceQ(d.step < 5 ? 1 : d.step < 10 ? 2 : 3);
  d.removed = []; d.sel = null; d.phase = "ask"; d.asking = false;
  savePg(); go("g-play"); speak(ladderSpeech());
}
function ladderLock() {
  const d = pg.data, p = partyTurn();
  if (d.sel === d.cur.a) {
    d.step++;
    if (d.step >= LADDER.length) { d.won = LADDER[LADDER.length - 1]; d.phase = "won"; p.score = d.won; speak(`Correct! ${p.name}, you just won a million dollars!`); }
    else { d.phase = "right"; speak(`Correct! You have ${money(LADDER[d.step - 1])}.` + ([5, 10].includes(d.step) ? " That money is safe." : "")); }
  } else {
    d.won = ladderSafe(d.step); d.phase = "wrong"; p.score = d.won;
    speak(`Sorry. The answer was ${d.cur.a}. You leave with ${money(d.won)}.`);
  }
  savePg(); render();
}
function vLadder() {
  const d = pg.data, p = partyTurn(), c = d.cur;
  const have = d.step > 0 ? LADDER[d.step - 1] : 0;
  const climbDone = ["wrong", "walked", "won"].includes(d.phase);
  const ladder = h("details", { class: "ladder" }, h("summary", null, `Question ${Math.min(d.step + 1, 15)} of 15 · playing for ${money(LADDER[Math.min(d.step, 14)])} · safe: ${money(ladderSafe(d.step))}`),
    h("div", { class: "rungs" }, LADDER.map((v, i) => [i, v]).reverse().map(([i, v]) =>
      h("div", { class: (i === d.step && !climbDone ? "cur " : "") + (i < d.step ? "done " : "") + (i === 4 || i === 9 || i === 14 ? "safe" : "") }, h("span", null, i + 1), h("span", null, money(v))))));
  if (d.phase === "right") return [ladder,
    h("div", { class: "feedback good" }, `Correct! ${p.name} has ${money(have)}`),
    [5, 10].includes(d.step) ? h("p", { class: "center muted" }, `${money(have)} is locked in. You can't leave with less.`) : null,
    h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: ladderQuestion }, `Next question · for ${money(LADDER[d.step])}`))];
  const opts = h("div", { class: "choices" }, c.options.map((o, i) => {
    let cls = "choice";
    if (d.removed.includes(o)) cls += " gone";
    if (climbDone && o === c.a) cls += " right";
    else if (climbDone && o === d.sel) cls += " wrong";
    else if (o === d.sel) cls += " sel";
    return h("button", { class: cls, disabled: climbDone || d.removed.includes(o), onclick: () => { d.sel = o; d.phase = "confirm"; savePg(); render(); } },
      h("span", { class: "letter" }, "ABCD"[i]), d.removed.includes(o) ? "" : o);
  }));
  const out = [ladder, h("div", { class: "qmeta" }, h("span", { class: "turnpill", style: `background:${p.color}` }, p.name), h("span", { class: "pill" }, CAT[c.cat].icon + " " + CAT[c.cat].name), c.d === 4 ? h("span", { class: "pill" }, "🔥 Expert") : null),
    h("div", { class: "question" + (c.q.length > 150 ? " long" : "") }, c.q),
    h("div", { class: "row" }, h("button", { class: "small", onclick: () => speak(ladderSpeech(), true) }, "🔊 Read it")), opts];
  if (d.phase === "ask") {
    const others_ = others(pg.players.indexOf(p));
    out.push(d.asking ? h("div", { class: "banner" }, `Ask ${others_.length ? names(others_) : "the car"}. What do they think?`) : null,
      h("div", { class: "lifelines" },
        h("button", { class: "small", disabled: !d.life.fifty, onclick: () => {
          d.life.fifty = false;
          d.removed = shuffle(c.options.filter(o => o !== c.a)).slice(0, 2);
          savePg(); render(); speak("Two wrong answers are gone. " + c.options.filter(o => !d.removed.includes(o)).join(", or "));
        } }, h("span", { class: "li" }, "✂️"), "50:50"),
        h("button", { class: "small", disabled: !d.life.ask, onclick: () => { d.life.ask = false; d.asking = true; savePg(); render(); speak(`Ask ${others_.length ? names(others_) : "the car"}.`); } }, h("span", { class: "li" }, "📣"), "Ask the car"),
        h("button", { class: "small", disabled: !d.life.swap, onclick: () => { d.life.swap = false; ladderQuestion(); } }, h("span", { class: "li" }, "🔄"), "Swap")),
      have > 0 && h("button", { class: "ghost", onclick: () => {
        if (!confirm(`Walk away with ${money(have)}?`)) return;
        d.won = have; p.score = have; d.phase = "walked"; savePg(); render();
        speak(`${p.name} walks away with ${money(have)}. The answer was ${c.a}.`);
      } }, `Walk away with ${money(have)}`));
  } else if (d.phase === "confirm") {
    out.push(h("div", { class: "footer-actions" },
      h("button", { class: "primary", onclick: ladderLock }, `Lock in ${"ABCD"[c.options.indexOf(d.sel)]}`),
      h("button", { class: "ghost", onclick: () => { d.sel = null; d.phase = "ask"; savePg(); render(); } }, "Let me think")));
  } else {
    out.push(h("div", { class: "feedback " + (d.phase === "wrong" ? "bad" : "good") },
      d.phase === "won" ? `🏆 ${p.name} wins $1,000,000!` : d.phase === "walked" ? `${p.name} walks away with ${money(d.won)}` : `Wrong. ${p.name} leaves with ${money(d.won)}`),
      d.phase !== "won" ? h("p", { class: "muted center" }, `Answer: ${c.a}`) : null,
      nextBtn(pg.round + 1 < pg.rounds ? `Next climb: ${pg.players[pg.round + 1].name}` : null));
  }
  return out;
}

/* ---------- the banker ---------- */
function niceRound(n) { const step = n >= 100000 ? 1000 : n >= 10000 ? 500 : n >= 1000 ? 50 : n >= 100 ? 5 : 1; return Math.max(1, Math.round(n / step) * step); }
function bankerRemaining(d) { return d.cases.map((v, i) => i).filter(i => !d.opened.includes(i)); }
function bankerOpen(i) {
  const d = pg.data, p = partyTurn();
  if (d.phase === "pick") {
    d.mine = i; d.phase = "open"; savePg(); render();
    return speak(`Case ${i + 1} is yours. Open ${d.left} cases.`);
  }
  if (d.phase !== "open" || i === d.mine || d.opened.includes(i)) return;
  d.opened.push(i); d.last = i; d.left--;
  const v = d.cases[i];
  if (d.left > 0) { savePg(); render(); return speak(`${money(v)}.`); }
  const rem = bankerRemaining(d).map(j => d.cases[j]);
  const ev = rem.reduce((a, b) => a + b, 0) / rem.length;
  d.offer = niceRound(ev * BANK_FACTOR[d.r] * (0.93 + Math.random() * 0.14));
  d.offers.push(d.offer); d.phase = "offer";
  savePg(); render();
  speak(`${money(v)}. The phone rings. The banker offers ${p.name} ${money(d.offer)}.`);
}
function bankerFinish(amount, how) {
  const d = pg.data, p = partyTurn();
  d.phase = "done"; d.how = how; p.score = amount; d.won = amount;
  savePg(); render();
  speak(how === "deal" ? `${p.name} takes ${money(amount)}. Case ${d.mine + 1} had ${money(d.cases[d.mine])}.` : `${p.name}'s case has ${money(amount)}!`);
}
function vBanker() {
  const d = pg.data, p = partyTurn();
  const goneVals = new Set(d.opened.map(i => d.cases[i]));
  const sorted = CASE_VALUES.slice();
  const board = h("div", { class: "board" }, [sorted.slice(0, 13), sorted.slice(13)].map(col =>
    h("div", null, col.map(v => h("div", { class: (goneVals.has(v) ? "gone " : "") + (v >= 100000 ? "hi" : "") }, money(v))))));
  const grid = h("div", { class: "cases" }, d.cases.map((v, i) => {
    const opened = d.opened.includes(i), mine = i === d.mine;
    return h("button", { class: "case" + (mine ? " mine" : "") + (opened ? " open" : "") + (i === d.last ? " last" : ""),
      disabled: opened || mine || !["pick", "open"].includes(d.phase), onclick: () => bankerOpen(i) },
      opened ? money(v) : String(i + 1));
  }));
  const head = h("div", { class: "qmeta" }, h("span", { class: "turnpill", style: `background:${p.color}` }, p.name),
    d.mine != null ? h("span", { class: "pill" }, `💼 Your case: ${d.mine + 1}`) : null,
    d.offers.length ? h("span", { class: "pill" }, "Offers: " + d.offers.map(money).join(" · ")) : null);
  const lastMsg = d.last != null ? h("div", { class: "feedback " + (d.cases[d.last] >= 100000 ? "bad" : "good") }, `Case ${d.last + 1}: ${money(d.cases[d.last])}`) : null;
  if (d.phase === "pick") return [head, h("h2", null, "Pick your case"), h("p", { class: "muted" }, "It's yours to keep until the end, unless you sell it."), grid, board];
  if (d.phase === "open") return [head, lastMsg, h("h2", null, `Open ${d.left} more case${d.left > 1 ? "s" : ""}`), grid, board];
  if (d.phase === "offer") return [head, lastMsg,
    h("div", { class: "offer" }, h("div", { class: "muted" }, "📞 The banker offers"), h("div", { class: "amt" }, money(d.offer))),
    board,
    h("div", { class: "footer-actions" },
      h("button", { class: "primary", onclick: () => bankerFinish(d.offer, "deal") }, `Take ${money(d.offer)}`),
      h("button", { onclick: () => {
        d.r++; d.last = null;
        if (d.r >= OPEN_PER.length) { d.phase = "final"; savePg(); render(); return speak("Two cases left. Keep yours, or swap?"); }
        d.left = OPEN_PER[d.r]; d.phase = "open"; savePg(); render(); speak(`No deal. Open ${d.left} case${d.left > 1 ? "s" : ""}.`);
      } }, "No deal · keep playing"))];
  if (d.phase === "final") {
    const other = bankerRemaining(d).find(i => i !== d.mine);
    return [head, h("h2", null, "Last two cases"), h("p", { class: "muted" }, `One has ${money(d.cases[d.mine] < d.cases[other] ? d.cases[d.mine] : d.cases[other])}, the other ${money(Math.max(d.cases[d.mine], d.cases[other]))}.`), board,
      h("div", { class: "footer-actions" },
        h("button", { class: "primary", onclick: () => { d.swapped = false; bankerFinish(d.cases[d.mine], "case"); } }, `Keep case ${d.mine + 1}`),
        h("button", { onclick: () => { d.swapped = true; d.mine = other; bankerFinish(d.cases[other], "case"); } }, `Swap for case ${other + 1}`))];
  }
  const mineVal = d.cases[d.mine];
  const verdict = d.how === "deal" ? (d.won >= mineVal ? `Good deal. Case ${d.mine + 1} only had ${money(mineVal)}.` : `Ouch. Case ${d.mine + 1} had ${money(mineVal)}.`) : `Case ${d.mine + 1} had ${money(mineVal)}.`;
  return [head, h("div", { class: "offer" }, h("div", { class: "muted" }, `${p.name} takes home`), h("div", { class: "amt" }, money(d.won))),
    h("p", { class: "center" }, verdict),
    nextBtn(pg.round + 1 < pg.rounds ? `Next up: ${pg.players[pg.round + 1].name}` : null)];
}

/* ---------- party views ---------- */
function nextBtn(label) {
  return h("div", { class: "footer-actions" }, h("button", { class: "primary", onclick: nextRound }, label || ((GAMES[pg.id].firstTo ? reachedTarget() : pg.round + 1 >= pg.rounds) ? "See results" : "Next round")));
}
function playersEditor(s, err) {
  return h("div", { class: "stack" }, s.players.map((p, i) => h("div", { class: "player-row" },
    h("button", { class: "colorbtn", style: `background:${p.color}`, "aria-label": "Change color",
      onclick: () => { p.color = COLORS[(COLORS.indexOf(p.color) + 1) % COLORS.length]; render(); } }),
    h("input", { type: "text", value: p.name, maxlength: "16", "aria-label": `Player ${i + 1} name`,
      oninput: e => { p.name = e.target.value; if (err) err.textContent = ""; } }),
    s.players.length > 1 ? h("button", { class: "small icon ghost", "aria-label": "Remove player",
      onclick: () => { s.players.splice(i, 1); render(); } }, "✕") : null)),
    s.players.length < 6 ? h("button", { class: "small", onclick: () => {
      s.players.push({ name: "Player " + (s.players.length + 1), color: COLORS.find(c => !s.players.some(p => p.color === c)) || COLORS[0] }); render();
    } }, "+ Add player") : null);
}
function playersError(s, min) {
  if (s.players.length < min) return `This game needs at least ${min} players.`;
  if (s.players.some(p => !p.name.trim())) return "Give every player a name.";
  const n = s.players.map(p => p.name.trim().toLowerCase());
  if (new Set(n).size !== n.length) return "Each player needs a different name.";
  return "";
}
function vGSetup() {
  const G = GAMES[gsetup.id];
  const err = h("div", { class: "small", style: "color: var(--bad)" });
  return [
    topbar(G.icon + " " + G.name, backBtn()),
    h("div", { class: "card" }, h("ul", { class: "how" }, G.how.map(t => h("li", null, t)))),
    h("h3", null, "Players"), playersEditor(setup, err),
    G.rounds ? [h("h3", null, G.roundLabel), seg(G.rounds.map(r => [r, String(r)]), gsetup.rounds, v => { gsetup.rounds = v; render(); })] : null,
    h("div", { class: "footer-actions" }, err, h("button", { class: "primary", onclick: () => {
      const e = playersError(setup, G.min);
      if (e) { err.textContent = e; return; }
      if (pg && pg.data && !confirm(`Starting this ends your paused ${GAMES[pg.id].name} game. Go ahead?`)) return;
      flash = ""; startParty(gsetup.id, gsetup.rounds);
    } }, "Start")),
  ];
}
function vGPlay() {
  if (!pg || !pg.data) return vHome();
  const G = GAMES[pg.id];
  const pause = h("button", { class: "small ghost", onclick: () => { stopSpeaking(); keepAwake(false); go("home"); } }, "‹ Pause");
  const end = h("button", { class: "small ghost", onclick: () => { if (confirm("End this game now?")) endParty(); } }, "End");
  const one = pg.id === "ladder" || pg.id === "banker";
  const title = one ? `${G.icon} ${partyTurn().name}'s ${pg.id === "ladder" ? "climb" : "game"}` : G.firstTo ? `${G.icon} Round ${pg.round + 1} · first to ${pg.rounds}` : `${G.icon} Round ${pg.round + 1} of ${pg.rounds}`;
  const isMoney = one;
  const scores = pg.id === "spectrum"
    ? h("div", { class: "scores" }, h("div", { class: "score" }, h("div", { class: "name" }, "Team " + names(pg.players)), h("div", { class: "pts" }, String(pg.team))))
    : pg.players.length > 1 || !one ? h("div", { class: "scores" }, pg.players.map((p, i) => h("div", { class: "score" + (one && i === pg.round ? " turn" : ""), style: `--pc:${p.color}` },
        h("div", { class: "name" }, h("span", { class: "dot", style: `background:${p.color}` }), p.name, pg.sheep === i ? " 🐑" : ""),
        h("div", { class: "pts" }, isMoney ? (i < pg.round || (i === pg.round && ["done", "wrong", "walked", "won"].includes(pg.data.phase)) ? money(p.score) : h("span", { class: "wait" }, i === pg.round ? "playing" : "up next")) : fmt(p.score))))) : null;
  const body = { closest: vClosest, "great-minds": vGreatMinds, spectrum: vSpectrum, twenty: vTwenty, ladder: vLadder, banker: vBanker }[pg.id]();
  return [topbar(title, pause, end), !one ? h("div", { class: "progress" }, h("div", { style: `width:${Math.min(100, Math.round((G.firstTo ? Math.max(...pg.players.map(p => p.score)) : pg.round) / pg.rounds * 100))}%` })) : null,
    scores, flash ? h("div", { class: "banner" }, flash) : null, body];
}
function vGEnd() {
  const g = lastParty;
  if (!g) return vHome();
  const G = GAMES[g.id];
  const isMoney = g.id === "ladder" || g.id === "banker";
  const show = n => isMoney ? money(n) : fmt(n);
  const again = h("button", { class: "primary", onclick: () => startParty(g.id, g.rounds) }, "Play again");
  const home = h("button", { onclick: () => go("home") }, "Home");
  if (g.id === "spectrum") {
    const max = g.played * 4;
    return [h("div", { class: "confetti" }, g.team > (g.prevBest || 0) ? "🌈" : "🙂"),
      h("div", { class: "winner" }, `${g.team} of ${max}`),
      h("p", { class: "center muted" }, g.prevBest && g.team > g.prevBest ? `New team best! Old best: ${g.prevBest}.` : g.prevBest ? `Team best: ${g.prevBest}` : "Your first game. That's the score to beat."),
      h("div", { class: "spacer" }), again, home];
  }
  const ranked = g.players.slice().sort((a, b) => b.score - a.score);
  const rec = pstats[g.id] || {};
  return [
    h("div", { class: "confetti" }, g.players.length === 1 ? G.icon : g.winners.length === 1 ? "🏆" : "🤝"),
    h("div", { class: "winner" }, g.players.length === 1 ? show(g.players[0].score) : g.winners.length === 1 ? `${g.winners[0]} wins!` : "It's a tie!"),
    g.sheepName ? h("p", { class: "center muted" }, `🐑 ${g.sheepName} ended with the black sheep, so they can't win.`) : null,
    h("div", { class: "card list" }, ranked.map(p => h("div", null,
      h("span", null, h("span", { class: "dot", style: `background:${p.color}; margin-right:8px` }), p.name, p.name === g.sheepName ? " 🐑" : ""),
      h("span", null, h("strong", null, show(p.score)), h("span", { class: "muted small" }, `  best ${show((rec[p.name.toLowerCase()] || {}).best || p.score)}`))))),
    h("div", { class: "spacer" }), again, home];
}
function vPartyStats() {
  const blocks = Object.entries(GAMES).filter(([id]) => pstats[id] && Object.keys(pstats[id]).length).map(([id, G]) => {
    const isMoney = id === "ladder" || id === "banker";
    const rows = Object.values(pstats[id]).sort((a, b) => b.wins - a.wins || b.best - a.best);
    return [h("h3", null, `${G.icon} ${G.name}`), h("div", { class: "card list" }, rows.map(r => h("div", null,
      h("span", null, r.name), h("span", { class: "muted" }, (id === "spectrum" ? "" : `${r.wins} wins · `) + `best ${isMoney ? money(r.best) : fmt(r.best)} · ${r.games} played`))))];
  });
  return blocks;
}

function render() {
  const views = { home: vHome, setup: vSetup, play: vPlay, end: vEnd, stats: vStats, settings: vSettings, "g-setup": vGSetup, "g-play": vGPlay, "g-end": vGEnd, "g-prompt": vPrompt };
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
      for (const g of INDEX.games || []) if (await c.match("data/games/" + g + ".json")) have++;
      if (INDEX.expert && await c.match("data/expert.json")) have++;
    }
    const all = INDEX.categories.length + (INDEX.games || []).length + (INDEX.expert ? 1 : 0);
    el.textContent = have >= all ? "✓ All games saved for offline play. Airplane mode is fine." : `Saving for offline… ${have}/${all} packs`;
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
  if (pg && !pg.data) { pg = null; savePg(); }
  render();
  if (synth && synth.onvoiceschanged !== undefined) synth.onvoiceschanged = () => { if (view === "settings") render(); };
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").then(() => setTimeout(updateOfflineStatus, 1000)).catch(() => {});
  }
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
boot();
})();
