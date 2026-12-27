/* SUBJECT（科目ごとの設定）と SUBJECT_DATA（問題データの束）は build.js が先に埋め込む */
const SPFX = "gq_" + (SUBJECT.storagePrefix || "");   // localStorage キーの接頭辞
/* 一次／二次の切り替え（SUBJECT.modes を持つ版だけ）。二次では「二次」グループのセットだけ、一次ではそれ以外だけを使う。
   回答履歴は問題文がキーなので共通のまま。受験日だけはモードごとに別に保存する */
const MODES = SUBJECT.modes ? ["一次"].concat(Object.keys(SUBJECT.modes)) : [];
let MODE = SUBJECT.defaultMode || "一次";
try {
  // スイッチを隠している間は、保存した選択を使わず既定のモードで開く（前に一次を選んだ端末が一次に閉じ込められないように）。
  // URL の ?mode=一次 を付けて開いたときだけ、そのモードで開く
  const um = new URLSearchParams(location.search).get("mode");
  if (MODES.indexOf(um) >= 0) MODE = um;
  else if (!SUBJECT.hideModeSwitch && MODES.indexOf(localStorage.getItem(SPFX + "mode")) >= 0) MODE = localStorage.getItem(SPFX + "mode");
} catch (e) {}
if (MODES.length) {
  SUBJECT.sets = SUBJECT.sets.filter(function (d) { return MODE === "一次" ? !SUBJECT.modes[d.group] : d.group === MODE; });
  if (MODE !== "一次") Object.assign(SUBJECT, SUBJECT.modes[MODE]);
}
function setMode(m) {
  try { localStorage.setItem(SPFX + "mode", m); } catch (e) {}
  location.reload();
}
const HAS_TOPICS = !!SUBJECT.topics;
const FIELD_WEIGHTS = SUBJECT.fieldWeights || null;
const DEFAULT_SET = (SUBJECT.sets.filter(function (d) { return d.default; })[0] || SUBJECT.sets[0]).key;
const Q = [];

const LETTERS = ["1","2","3","4","5"];
/* 解説の根拠の質。誤った知識を覚えないよう、どこまで裏を取ったかを明示する */
const VLABEL = {
  primary:   "◎ 白書・法令・告示など一次資料で確認",
  answer:    "○ 公開正答表との突合により確定",
  calc:      "○ 計算で検算済み（式・定義は教科書・規格どおり）",
  textbook:  "△ 教科書の基本事項（独立した解き直しで正解を確認。規格・一次資料の本文は未確認）",
  knowledge: "△ 教科書的知識にもとづく記述（一次資料は未確認。テキストでの確認を推奨）"
};
// 科目ごとに根拠の表示文を差し替えられる（SCR は白書・法令ではなく国際機関・基準設定主体の公開文書）
if (SUBJECT.vlabel) Object.assign(VLABEL, SUBJECT.vlabel);
let i = 0, correct = 0, answered = false;
const log = [];
const answers = [];
/* 回の最後に、間違えた問題をもう一度出す（記録はしない）。RETRY_FROM はその開始位置。-1 は未追加 */
let RETRY_FROM = -1;
let RESULT_SAVED = false;   // この回の点数を過去問の記録に入れたか（結果画面を開き直しても二重に入れない）
let PARTIAL = false;        // 途中で「ここまでで採点する」を押した回（解いた問題だけで採点し、残りは採点に含めない）
/* 履歴の「解く」から始めた回は、ホームではなく履歴に戻れるようにする */
let FROM_HIST = false;
function goBack() {
  if (!FROM_HIST) { goHome(); return; }
  FROM_HIST = false;
  if (Q.length > 0 && i < Q.length) saveSession();
  selectTab("hist");
}
function inRetry() { return RETRY_FROM >= 0 && i >= RETRY_FROM; }
function origCount() { return RETRY_FROM >= 0 ? RETRY_FROM : Q.length; }
function wrongOriginals() {
  const out = [];
  for (let k = 0; k < origCount(); k++) if (answers[k] && !answers[k].hit) out.push(Q[k]);
  return out;
}
/* 本番の過去問を通しで解いた回（専門・基礎）では、選ばなかった問題も「もう一度」に入れる。問題番号の順 */
function retryOriginals() {
  const ex = examRun(), sk = !!ex && ex.kind !== "適性";
  const out = [];
  for (let k = 0; k < origCount(); k++) if (answers[k] ? !answers[k].hit : sk) out.push(Q[k]);
  return out;
}
/* 「もう一度」の k 問目が、最初の回で選ばなかった（答えていない）問題か */
function retryWasSkipped(k) {
  if (RETRY_FROM < 0 || k < RETRY_FROM) return false;
  for (let j = 0; j < RETRY_FROM; j++) if (Q[j] === Q[k]) return !answers[j];
  return false;
}
function appendRetries() {
  if (RETRY_FROM >= 0) return;
  const w = retryOriginals();
  if (!w.length) return;
  RETRY_FROM = Q.length;
  w.forEach(function (q) { Q.push(q); });
}

const stage = document.getElementById("stage");
const elField = document.getElementById("field");
const elCount = document.getElementById("count");
const elScore = document.getElementById("score");
const elBar = document.getElementById("bar");

function shuffle(n, seed) {
  // 決定論的シャッフル（問題ごとに選択肢の並びを変える）
  // 掛け算は Math.imul で32bitに収める。普通の * だと2^53を超えて下位ビットが消え、
  // 4択の正答がすべて④に固定されていた（2026-09-25 修正）
  const idx = [...Array(n).keys()];
  for (let k = n - 1; k > 0; k--) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const j = Math.floor(seed / 4294967296 * (k + 1));
    [idx[k], idx[j]] = [idx[j], idx[k]];
  }
  return idx;
}

function render() {
  AT_HOME = false;
  setQuizChrome(true);
  document.body.classList.remove("home-mode");
  const hb = document.getElementById("homeBottom");
  if (hb) hb.innerHTML = "";
  if (i >= Q.length) return renderResult();
  const q = Q[i];
  let seed = 0;
  for (let k = 0; k < q.q.length; k++) seed = (seed * 31 + q.q.charCodeAt(k)) & 0x7fffffff;
  // 「〜の数はどれか」の選択肢（2個・0個…）は並べ替えずに小さい順に出す（スマホで探しやすく）
  const isCount = q.c.every(function (c) { return /^\s*[0-9０-９]+\s*(個|つ)?\s*$/.test(c); }) &&
    (q.c.some(function (c) { return /(個|つ)\s*$/.test(c); }) || /の数/.test(q.q.split("<br>")[0]));
  const isPast = /^(過去問|○×) /.test(q.f || "") || q.keep === true;   // 暗記カードの「思い出せた／思い出せなかった」も順番固定   // 取り込んだ本番の過去問は原本の①〜⑤の順のまま（正答番号と合わせる）
  const order = isPast ? q.c.map(function (_, k) { return k; }) : isCount
    ? q.c.map(function (_, k) { return k; }).sort(function (a, b) { return parseInt(q.c[a].replace(/[０-９]/g, function (d) { return "０１２３４５６７８９".indexOf(d); }), 10) - parseInt(q.c[b].replace(/[０-９]/g, function (d) { return "０１２３４５６７８９".indexOf(d); }), 10); })
    : shuffle(q.c.length, seed);
  const prev = answers[i];
  answered = !!prev;

  elField.textContent = q.f;
  elCount.textContent = inRetry() ? "もう一度 " + (i - RETRY_FROM + 1) + " / " + (Q.length - RETRY_FROM) : (i + 1) + " / " + origCount();
  elScore.innerHTML = "正解 <b>" + correct + "</b>";
  elBar.style.width = (i / Q.length * 100) + "%";

  const card = document.createElement("div");
  card.className = "card";
  const h = histOf(q);
  let badge = '';
  if (h) {
    badge = '<span class="hist">これまで ' + h.n + '回中 ' + h.ok + '回正解</span>';
    if (h.last === 0) badge += '<span class="flagmark">前回まちがえた</span>';
    else badge += '<span class="mst m' + mastery(q) + '">' + MASTERY[mastery(q)] + '</span>';
  }
  const bm = isBookmarked(q);
  card.innerHTML =
    '<div class="qmeta"><span class="qn">Q' + (i + 1) + '</span>' + badge +
      '<span class="qtools">' +
        '<button type="button" class="qtool" id="bmTog" aria-pressed="' + bm + '">' + bmLabel(bm) + '</button>' +
        '<button type="button" class="qtool" id="memoTog" aria-expanded="false" aria-controls="memoBox"></button>' +
      '</span></div>' +
    whyChips(whyOf(q), q) +
    '<p class="qt"></p><div class="qimg" hidden></div><p class="qh"></p><div class="choices"></div>' +
    '<div class="memo" id="memoBox" hidden>' +
      '<label for="memoTa">メモ（この端末に自動で保存されます）</label>' +
      '<textarea id="memoTa" rows="3" placeholder="覚え方、間違えた理由など"></textarea>' +
      '<div class="saved" aria-live="polite"></div>' +
    '</div>';
  renderStatements(card, q);
  if (q.hasImg) {
    const box = card.querySelector(".qimg");
    IMGDB.get(imgKey(q)).then(function (src) {
      if (!src || !box.isConnected) return;
      const im = document.createElement("img");
      im.src = src; im.alt = "問題の図（原本より）";
      im.addEventListener("click", function () { box.classList.toggle("zoom"); });
      box.appendChild(im); box.hidden = false;
    });
  }
  card.querySelector(".qh").textContent = q.h;
  wireNoteTools(card, q);

  const box = card.querySelector(".choices");
  order.forEach((origIdx, pos) => {
    const b = document.createElement("button");
    b.className = "ch";
    b.type = "button";
    b.innerHTML = '<span class="key">' + LETTERS[pos] + '</span><span></span>';
    setMxText(b.lastChild, q.c[origIdx]);
    b.dataset.orig = origIdx;
    b.addEventListener("click", () => choose(card, b, origIdx));
    box.appendChild(b);
  });
  // 1つも消去できないときだけ使う。当てずっぽうの正解で「覚えた」扱いにならないよう、不正解として記録する
  const dk = document.createElement("button");
  dk.className = "dk";
  dk.type = "button";
  dk.textContent = "わからない";
  dk.addEventListener("click", () => choose(card, dk, -1));
  box.appendChild(dk);

  stage.replaceChildren(card);

  if (prev) {
    // 解答済みの問題に戻ってきた場合は、そのときの状態を復元する
    const btn = prev.pick === -1 ? card.querySelector(".dk") : Array.prototype.find.call(card.querySelectorAll(".ch"),
      b => Number(b.dataset.orig) === prev.pick);
    showVerdict(card, btn, prev.hit, false);
  } else {
    renderNav(card);
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}

/* (ア)〜(オ) の記述を並べる問題は、各記述に ○／× の印を付けられる行に分け、○の数をその場で数える */
function renderStatements(card, q) {
  const qt = card.querySelector(".qt");
  // 1行に「(ア) …　(イ) …」と複数の記述が並んでいる場合も、記述ごとの行に分ける
  const parts = [].concat.apply([], q.q.split("<br>").map(function (l) {
    return /^\s*[（(][ア-コ][）)]/.test(l) ? l.split(/[\s　]+(?=[（(][ア-コ][）)])/) : [l];
  }));
  const isSt = parts.map(function (l) { return /^\s*[（(][ア-コ][）)]/.test(l); });
  if (isSt.filter(Boolean).length < 2) { setMxText(qt, q.q.replace(/<br>/g, "\n")); return; }
  setMxText(qt, parts.filter(function (_, k) { return !isSt[k]; }).join("\n"));
  const box = document.createElement("div");
  box.className = "stl";
  const tally = document.createElement("div");
  tally.className = "sttally";
  const marks = [];
  function upd() {
    const o = marks.filter(function (m) { return m === "○"; }).length, x = marks.filter(function (m) { return m === "×"; }).length;
    tally.textContent = "○ " + o + "個　× " + x + "個　未 " + (marks.length - o - x) + "個";
  }
  parts.forEach(function (l, k) {
    if (!isSt[k]) return;
    const idx = marks.push("") - 1;
    const row = document.createElement("div");
    row.className = "strow";
    const b = document.createElement("button");
    b.type = "button";
    b.className = "stm";
    b.setAttribute("aria-label", "この記述の判定（タップで ○→×→未）");
    b.textContent = "・";
    b.addEventListener("click", function () {
      marks[idx] = marks[idx] === "" ? "○" : marks[idx] === "○" ? "×" : "";
      b.textContent = marks[idx] || "・";
      b.className = "stm" + (marks[idx] === "○" ? " o" : marks[idx] === "×" ? " x" : "");
      upd();
    });
    const t = document.createElement("span");
    t.className = "stt";
    t.textContent = l.trim();
    row.appendChild(b); row.appendChild(t);
    box.appendChild(row);
  });
  upd();
  box.appendChild(tally);
  qt.insertAdjacentElement("afterend", box);
}

/* 前へ／次へのナビゲーション。解答前でも「前へ」で戻れる */
/* 解答前も解答後も「← 前の問題／ホーム／次の問題 →」を同じ位置に出す */
/* 解答前は「とばす」扱い（控えめな見た目・Enterでは押されない）、解答後は通常の「次へ」 */
function navHtml(answeredNow) {
  let label = i + 1 < Q.length ? "次の問題 →" : "結果を見る";
  const ex = examRun();
  if (!answeredNow && ex && ex.kind !== "適性" && !inRetry() && i + 1 < Q.length) label = "この問題は選ばない →";
  if (selFull()) label = "結果を見る";
  return selCountHtml() + '<div class="navrow one">' +
      (answeredNow
        ? '<button class="btn" id="next">' + label + '</button>'
        : '<button class="btn ghost" id="skip">' + label + '</button>') +
    '</div>' +
    '<div class="navrow two">' +
      '<button class="btn ghost" id="prev"' + (i > 0 ? '' : ' disabled') + '>← 前の問題</button>' +
      '<button class="btn ghost" id="home">' + (FROM_HIST ? "← 履歴に戻る" : "ホーム") + '</button>' +
    '</div>' +
    // 通しで解く回（模試）以外は、途中でやめても解いた分だけで採点できる。解答は1問ごとに記録済みなので復習にも入っている
    (!ex && !inRetry() && log.length > 0 && i + 1 < Q.length
      ? '<div class="navrow one"><button class="btn ghost" id="stop">ここまでで採点する（解いた ' + log.length + ' 問）</button></div>' : '');
}
function wireNav(el) {
  const st = el.querySelector("#stop");
  if (st) st.addEventListener("click", function () { PARTIAL = true; i = Q.length; saveSession(); render(); });
  el.querySelector("#prev").addEventListener("click", goPrev);
  el.querySelector("#home").addEventListener("click", goBack);
  const nb = el.querySelector("#next");
  if (nb) nb.addEventListener("click", goNext);
  const sk = el.querySelector("#skip");
  if (sk) sk.addEventListener("click", goNext);
  return nb;
}
function renderNav(card) {
  const old = card.querySelector(".nav");
  if (old) old.remove();
  const nav = document.createElement("div");
  nav.className = "qnav nav";
  nav.innerHTML = navHtml(false);
  card.insertBefore(nav, card.querySelector(".memo"));
  wireNav(nav);
}
function goPrev() { if (i > 0) { i--; saveSession(); render(); } }
/* 本番の過去問を通しで解く回で、選ぶ数（専門25問・基礎は各群3問）を満たしたか。満たしたら次へで結果画面に進む */
function selFull() {
  const ex = examRun();
  if (!ex || ex.kind === "適性" || inRetry()) return false;
  const n = origCount();
  if (ex.kind === "専門") { let c = 0; for (let k = 0; k < n; k++) if (answers[k]) c++; return c >= 25; }
  const g = {};
  for (let k = 0; k < n; k++) if (answers[k]) { const x = kisoGroup(Q[k]); g[x] = (g[x] || 0) + 1; }
  return ["1", "2", "3", "4", "5"].every(x => (g[x] || 0) >= 3);
}
function goNext() { if (selFull()) i = Q.length; else i++; saveSession(); render(); }
/* 科目が resultJudge を持たないときの結果コメント（正答率の下限ごと） */
const DEFAULT_JUDGE = [
  { min: 90, text: "仕上がっています。間違えた問題だけ見直して、定着させてください。" },
  { min: 70, text: "合格ライン（50%）は超えています。間違えた問題だけ回し直して余裕を広げてください。" },
  { min: 50, text: "曖昧なところが残っています。解説を読み直してから、もう一度解いてください。" },
  { min: 0,  text: "まず解説を読んで、正解の根拠を確認してから解き直しましょう。" }
];
/* 本番の過去問を1年度まるごと解いている回か（専門35問・基礎30問・適性15問）。違えば null */
function examRun() {
  const n = origCount();
  const m = /^【(R\S+) (専門|基礎|適性) /.exec((Q[0] && Q[0].q) || "");
  if (!m || n !== { 専門: 35, 基礎: 30, 適性: 15 }[m[2]]) return null;
  const head = "【" + m[1] + " " + m[2] + " ";
  for (let k = 0; k < n; k++) if ((Q[k].q || "").indexOf(head) !== 0) return null;
  return { kind: m[2], year: m[1] };
}
function kisoGroup(q) { const m = /Ⅰ-(\d)-/.exec((q && q.q) || ""); return m ? m[1] : ""; }
/* 解いている途中の表示：選んで解く科目（専門25問・基礎は各群3問）では今いくつ選んだか、どの回でも飛ばした問題の数 */
function selCountHtml() {
  if (inRetry()) return "";
  const n = origCount();
  let skip = 0;
  for (let k = 0; k < Math.min(i, n); k++) if (!answers[k]) skip++;
  const ex = examRun();
  if (!ex || ex.kind === "適性") return skip ? '<p class="selcnt">とばした問題 <b>' + skip + '</b>問（結果画面から解けます）</p>' : "";
  // 専門は35問中10問、基礎は各群6問中3問まで選ばずに飛ばせる
  let c = 0, cap = 25, sk = skip, skCap = 10, what = "選んで解いた問題", skWhat = "選ばなかった";
  if (ex.kind === "基礎") {
    const g = kisoGroup(Q[i]); cap = 3; skCap = 3; sk = 0; what = g + "群で選んだ"; skWhat = "選ばなかった";
    for (let k = 0; k < n; k++) if (kisoGroup(Q[k]) === g) { if (answers[k]) c++; else if (k < i) sk++; }
  } else { for (let k = 0; k < n; k++) if (answers[k]) c++; }
  return '<p class="selcnt' + (c > cap || sk > skCap ? ' over' : '') + '">' + what + ' <b>' + c + '</b> / ' + cap + '問' +
    '　' + skWhat + ' <b>' + sk + '</b> / ' + skCap + '問' +
    (c > cap ? '（本番では' + cap + '問までしか解答できません）' : sk > skCap ? '（飛ばしすぎで' + cap + '問に届きません）' : '') + '</p>';
}
/* 本番の過去問を1年度まるごと解いたときの点数。本番の選び方・合格基準（各科目50%）で数える。
   全問に答えた回は「正解した問題を選べた」前提、選ばない問題があった回は選んだ問題だけで数える */
function pastExamScore(log, N) {
  const ex = examRun();
  if (!ex || !log.length) return null;
  const ok = log.filter(r => r.hit).length, all = log.length === N;
  if (ex.kind === "適性") return { kind: ex.kind, got: ok, of: 15, need: 8, all: all,
    how: "15問すべて解答し8問以上で合格" + (all ? "" : "（答えていない" + (N - log.length) + "問は0点）") };
  if (ex.kind === "専門") {
    if (all) return { kind: ex.kind, got: Math.min(ok, 25), of: 25, need: 13, all: true, how: "35問から25問を選び13問以上で合格。正解した問題を選べた前提で数えています" };
    if (log.length > 25) return { kind: ex.kind, over: '<b>25問を超えて解答しています（' + log.length + '問）。</b>本番では25問までしか解答できません。' };
    return { kind: ex.kind, got: ok, of: 25, need: 13, all: false, how: "選んだ" + log.length + "問で採点。25問を選び13問以上で合格" + (log.length < 25 ? "（あと" + (25 - log.length) + "問選べました）" : "") };
  }
  const g = {};
  log.forEach(r => { const k = kisoGroup(r); g[k] = g[k] || { n: 0, ok: 0 }; g[k].n++; if (r.hit) g[k].ok++; });
  if (all) return { kind: ex.kind, got: Object.keys(g).reduce((t, k) => t + Math.min(3, g[k].ok), 0), of: 15, need: 8, all: true, how: "各群6問から3問を選ぶ15問中8問以上で合格。各群で正解した問題を3問まで数えています" };
  const over = Object.keys(g).filter(k => g[k].n > 3).sort();
  if (over.length) return { kind: ex.kind, over: '<b>' + over.map(k => k + "群").join("・") + 'で3問を超えて解答しています。</b>本番では各群3問までしか解答できません。' };
  const short = ["1", "2", "3", "4", "5"].filter(k => !g[k] || g[k].n < 3);
  return { kind: ex.kind, got: ok, of: 15, need: 8, all: false, how: "選んだ問題で採点。各群3問・計15問中8問以上で合格" + (short.length ? "（" + short.map(k => k + "群").join("・") + "は3問に足りていません）" : "") };
}
function pastExamVerdict(log, N) {
  const r = pastExamScore(log, N);
  if (!r) return "";
  if (r.over) return r.over;
  return '<b>本番の採点なら' + (r.got >= r.need ? '合格' : '不合格') + '（' + r.got + '/' + r.of + '点）</b>　' + r.how + '。';
}
/* 過去問を通しで解いた回の点数の記録（年度ごと）。おまかせ・復習などで同じ問題を解いても、ここには入らない */
const MKEY = SPFX + "mock_v1";
let MOCKS = {};
try { MOCKS = JSON.parse(localStorage.getItem(MKEY) || "{}") || {}; } catch (e) { MOCKS = {}; }
/* 記録を始める前（2026-10-17 より前）に通しで解いた分を、1問ごとの解答履歴から一度だけ復元する。
   各問の最初の解答が確実に分かる年度（全問が「1回だけ解いた」「毎回正解」「毎回不正解」のどれか）だけ復元し、
   1問でも最初の正誤が分からない年度は復元しない（推測の点数を出さないため） */
function restoreOldMocks() {
  const MIG = SPFX + "mock_restored_v2";   // v2: 記録の不具合で入らなかった 2026-10-17 の回を拾うためにもう一度だけ復元する
  try { if (localStorage.getItem(MIG)) return; } catch (e) { return; }
  const byY = {};
  importedQuestions().forEach(function (q) { (byY[q.f] = byY[q.f] || []).push(q); });
  Object.keys(byY).forEach(function (k) {
    if (MOCKS[k] && MOCKS[k].length) return;
    const kind = k.split(" ")[1], list = byY[k];
    if ({ 専門: 35, 基礎: 30, 適性: 15 }[kind] !== list.length) return;
    let ts = 0; const first = [];
    for (let j = 0; j < list.length; j++) {
      const h = histOf(list[j]);
      if (!h || !h.n) return;
      if (h.ok === h.n) first.push(true);
      else if (h.ok === 0) first.push(false);
      else return;
      if (typeof h.ts === "number") ts = Math.max(ts, h.ts);
    }
    let got, of = kind === "専門" ? 25 : 15, need = kind === "専門" ? 13 : 8;
    if (kind === "基礎") {
      const g = {};
      list.forEach(function (q, j) { const gk = kisoGroup(q); g[gk] = (g[gk] || 0) + (first[j] ? 1 : 0); });
      got = Object.keys(g).reduce(function (t, gk) { return t + Math.min(3, g[gk]); }, 0);
    } else {
      got = first.filter(Boolean).length;
      if (kind === "専門") got = Math.min(got, 25);
    }
    MOCKS[k] = [{ t: ts || Date.now(), got: got, of: of, pass: got >= need, n: list.length, all: true, restored: true }];
  });
  try { localStorage.setItem(MKEY, JSON.stringify(MOCKS)); localStorage.setItem(MIG, "1"); } catch (e) {}
}
function saveMockScore(log, N) {
  const r = pastExamScore(log, N);
  if (!r) return;
  const key = Q[0].f;
  if (r.over) (MOCKS[key] = MOCKS[key] || []).push({ t: Date.now(), over: true, n: log.length, ok: log.filter(function (x) { return x.hit; }).length });
  else (MOCKS[key] = MOCKS[key] || []).push({ t: Date.now(), got: r.got, of: r.of, pass: r.got >= r.need, n: log.length, all: r.all,
    wrong: log.filter(function (x) { return !x.hit; }).map(function (x) { return (x.q.match(/^【[^】]*】/) || [""])[0]; }),
    // 選ばなかった（答えていない）問題も、あとで復習できるように番号を残す
    skip: Q.slice(0, N).filter(function (q, k) { return !answers[k]; }).map(function (q) { return (q.q.match(/^【[^】]*】/) || [""])[0]; }) });
  try { localStorage.setItem(MKEY, JSON.stringify(MOCKS)); } catch (e) {}
}
/* ---------- 合格までの道のり（本番日と期日の目安） ---------- */
/* 受験日はホーム画面から変更でき、この端末に保存する。未設定・壊れた値は既定日にフォールバック */
const EKEY = SPFX + (MODE === "一次" ? "" : "mode2_") + "exam_day";
function pad2(x) { return String(x).padStart(2, "0"); }
function ymd(d) { return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()); }
function mdLabel(d) { return (d.getMonth() + 1) + "/" + d.getDate(); }
function mdJp(d) { return (d.getMonth() + 1) + "月" + d.getDate() + "日"; }
function addDays(d, n) { const r = new Date(d); r.setDate(r.getDate() + n); return r; }
/* "YYYY-MM-DD" 以外・2/30のような存在しない日付はnullを返す（new Dateは繰り上げて解釈してしまうため） */
function parseYmd(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const parts = s.split("-").map(Number);
  const y = parts[0], m = parts[1], dd = parts[2];
  const d = new Date(y, m - 1, dd);
  if (d.getFullYear() !== y || d.getMonth() !== m - 1 || d.getDate() !== dd) return null;
  return d;
}
const EXAM_DAY_DEFAULT = parseYmd(SUBJECT.examDayDefault);
function loadExamDay() {
  try {
    const d = parseYmd(localStorage.getItem(EKEY));
    if (d) return d;
  } catch (e) {}
  return new Date(EXAM_DAY_DEFAULT);
}
let EXAM_DAY = loadExamDay();
let RM_ROUND1, RM_RATE, RM_FINAL;
function computeRoadmapDates() {
  RM_ROUND1 = addDays(EXAM_DAY, -38);  // 全問1周
  RM_RATE = addDays(EXAM_DAY, -21);    // 正答率70%・測定分析の見直し
  RM_FINAL = addDays(EXAM_DAY, -14);   // 以降は苦手とブックマークだけ
}
computeRoadmapDates();
function setExamDay(s) {
  const d = parseYmd(s);
  if (!d) return false;
  EXAM_DAY = d;
  computeRoadmapDates();
  try { localStorage.setItem(EKEY, s); } catch (e) {}
  return true;
}
function todayMid() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function daysLeft() { return Math.round((EXAM_DAY - todayMid()) / 86400000); }
/* 正答率は「直近の解答で正解している問題の割合」。累計だと最初の失点をいつまでも引きずるため */
function progressNow() {
  const all = verifiedOnly(SETS.all);
  let done = 0, ok = 0, md = 0, mo = 0;
  all.forEach(function (q) {
    const h = histOf(q);
    if (!h) return;
    done++; if (h.last === 1) ok++;
    if (SUBJECT.focusField && q.f === SUBJECT.focusField) { md++; if (h.last === 1) mo++; }
  });
  return { total: all.length, done: done, rate: done ? ok / done : null, mRate: md ? mo / md : null };
}
function pct(x) { return x === null ? "—" : Math.round(x * 100) + "%"; }
let RM_ACTIONS = [];
/* 科目ごとの「迷ったときの絞り込み方」。設定がない科目には出さない */
function renderRoadmapTips() {
  const T = SUBJECT.roadmapTips;
  if (!T) return "";
  let steps = "";
  T.steps.forEach(function (x) {
    steps += '<li class=""><span class="d">' + x[0] + '</span><span class="t">' + x[1] + '</span><span class="v">' + x[2] + '</span></li>';
  });
  return '<details><summary>' + T.summary + '</summary><ol class="rm-steps">' + steps + '</ol>' +
    (T.note ? '<p class="rm-note">' + T.note + '</p>' : '') + '</details>';
}
function renderRoadmap() {
  const today = todayMid(), p = progressNow(), left = daysLeft();
  if (left < 0) return "";
  if (MODE !== "一次") return "";   // 道のりの目安は一次（4択・合格13問）向け
  const allDone = p.done >= p.total;
  const st = function (cls, word) { return { c: cls, w: word }; };
  const s1 = allDone ? st("done", "達成") : today > RM_ROUND1 ? st("late", "遅れ") : st("now", "いまここ");
  const s2 = (allDone && p.rate >= 0.7) ? st("done", "達成") : today > RM_RATE ? st("late", "遅れ") : allDone ? st("now", "いまここ") : st("todo", "");
  const s3 = today < RM_RATE ? st("todo", "")
    : (p.mRate !== null && p.mRate < 0.5) ? st("now", "絞る") : st("done", "不要");
  const s4 = today >= RM_FINAL ? st("now", "いまここ") : st("todo", "");
  const li = function (s, d, t, v) {
    return '<li class="' + s.c + '"><span class="d">' + d + '</span><span class="t">' + t +
      (s.w ? '<span class="st">' + s.w + '</span>' : '') + '</span>' + (v ? '<span class="v">' + v + '</span>' : '') + '</li>';
  };
  const tip = function (d, t, v) { return li({ c: "", w: "" }, d, t, v); };

  // 次にやること
  const weak = weakList(), freq = verifiedOnly(SETS.all).filter(function (q) { return whyOf(q).tier >= 2; });
  RM_ACTIONS = [];
  if (today >= RM_FINAL && weak.length) {
    RM_ACTIONS.push({ label: "苦手を解く", sub: weak.length + "問・直近でまちがえた／正答率6割未満", list: weak });
  } else if (!allDone) {
    const un = verifiedOnly(SETS.all).filter(function (q) { return !histOf(q); });
    RM_ACTIONS.push({ label: "まだ解いていない問題を解く", sub: "残り " + un.length + "問（頻出論点から先に出します）", list: un, limit: 20 });
  } else if (p.rate < 0.7) {
    const top = fieldStats().filter(function (r) { return r.loss !== null; })[0];
    if (top) RM_ACTIONS.push({ label: top.f + " を解く", sub: "いちばん点を落としている分野（正答率" + pct(top.rate) + "・" + (FIELD_WEIGHTS ? "本番で年" + top.weight + "問" : "収録の" + Math.round(top.weight * 100) + "%") + "）",
      list: verifiedOnly(SETS.all).filter(function (q) { return q.f === top.f; }) });
  } else if (weak.length) {
    RM_ACTIONS.push({ label: "苦手を解く", sub: weak.length + "問", list: weak });
  }
  if (freq.length) RM_ACTIONS.push({ label: "★ 頻出論点だけ解く", sub: freq.length + "問・過去7年で2回以上出た論点。まずここを固める", list: freq, ghost: true });

  let btns = "";
  RM_ACTIONS.forEach(function (a, k) {
    btns += '<button class="btn' + (a.ghost ? ' ghost' : '') + '" data-rm="' + k + '">' + a.label + '<span class="sub">' + a.sub + '</span></button>';
  });

  return '<div class="roadmap"><h3>合格までの道のり</h3>' +
    '<p class="rm-lead">本番まであと<b>' + left + '日</b>。' + (SUBJECT.roadmapLead || "") + '</p>' +
    '<details><summary>期日ごとの目安を見る</summary><ol class="rm-steps">' +
      li(s1, "〜" + mdLabel(RM_ROUND1), "全問を1周する", "解いた問題 " + p.done + " / " + p.total) +
      li(s2, "〜" + mdLabel(RM_RATE), "正答率を70%以上にする", "いま " + pct(p.rate) + "（直近の解答で正解している割合）") +
      (SUBJECT.focusField ? li(s3, mdLabel(RM_RATE), SUBJECT.focusField + "が50%未満なら、頻出論点だけに絞る", SUBJECT.focusField + " いま " + pct(p.mRate)) : "") +
      li(s4, mdLabel(RM_FINAL) + "〜", "新しい範囲は増やさず、苦手とブックマークだけを回す", "") +
      li(st(left === 0 ? "now" : "todo", left === 0 ? "今日" : ""), mdLabel(EXAM_DAY), "本番", "") +
    '</ol></details>' +
    renderRoadmapTips() +
    '<div class="rm-next"><p class="lab">次にやること</p>' + btns + '</div></div>';
}
function wireRoadmap(card) {
  card.querySelectorAll("[data-rm]").forEach(function (b) {
    b.addEventListener("click", function () {
      const a = RM_ACTIONS[Number(b.dataset.rm)];
      if (!a || !a.list.length) return;
      // 頻出論点から先に出す（同じ段の中は毎回シャッフル）
      const byTier = [5, 4, 3, 2, 1].map(function (r) { return shuffled(a.list.filter(function (q) { return whyOf(q).rank === r; })); });
      let list = [].concat.apply([], byTier);
      if (a.limit) list = list.slice(0, a.limit);
      Q.length = 0; RETRY_FROM = -1; list.forEach(function (q) { Q.push(q); });
      CUSTOM_LIST = list.slice(); CURRENT_SET = "custom";
      i = 0; correct = 0; log.length = 0; RESULT_SAVED = false; PARTIAL = false; answers.length = 0;
      applySetButtons("__none__");
      document.getElementById("pickinfo").textContent = "";
      saveSession(); render();
    });
  });
}
function passLineHtml() {
  return SUBJECT.passLine ? '<br><span class="cd2">合格ライン：' + SUBJECT.passLine + '</span>' : "";
}
function renderCountdown() {
  const el = document.getElementById("countdown");
  if (!el) return;
  const left = daysLeft();
  const editBtn =
    '<button type="button" class="examEditBtn" id="examEditBtn" aria-expanded="false">' +
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l1-4L16 5l3 3L8 19l-4 1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg>' +
      '変更' +
    '</button>';
  let textHtml;
  if (left > 0) {
    textHtml = '本番（' + mdJp(EXAM_DAY) + '）まで あと <span class="cd-days"><b>' + left + '</b>日</span>' + passLineHtml();
  } else if (left === 0) {
    textHtml = '<b>本番は今日です</b>' + passLineHtml();
  } else {
    textHtml = '<b>試験日を過ぎました</b>';
  }
  el.innerHTML =
    '<div class="countdown-row"><div class="countdown-text">' + textHtml + '</div>' + editBtn + '</div>' +
    '<div class="examEdit" id="examEdit" hidden>' +
      '<input type="date" id="examDate" value="' + ymd(EXAM_DAY) + '">' +
      '<button type="button" class="btn" id="examSave">保存</button>' +
      '<button type="button" class="btn ghost" id="examCancel">キャンセル</button>' +
    '</div>';
  wireExamEdit(el);
}
function wireExamEdit(el) {
  const editBtn = el.querySelector("#examEditBtn");
  const editRow = el.querySelector("#examEdit");
  const dateInput = el.querySelector("#examDate");
  const saveBtn = el.querySelector("#examSave");
  const cancelBtn = el.querySelector("#examCancel");
  editBtn.addEventListener("click", function () {
    const opening = editRow.hidden;
    editRow.hidden = !opening;
    editBtn.setAttribute("aria-expanded", String(opening));
    if (opening) dateInput.focus();
  });
  cancelBtn.addEventListener("click", function () {
    editRow.hidden = true;
    editBtn.setAttribute("aria-expanded", "false");
    dateInput.value = ymd(EXAM_DAY);
  });
  saveBtn.addEventListener("click", function () {
    const v = dateInput.value;
    if (!v || !setExamDay(v)) return;
    renderCountdown();
    if (AT_HOME) goHome();   // ホーム表示中は道のりの期日も描き直す（回を中断するだけなので壊れない）
  });
}

/* ---------- ホーム（出題範囲を選ぶ画面） ---------- */
/* いまの回は中断するだけで消さない。「続きから」で同じ問題に戻れる */
let AT_HOME = false;
const SET_LABEL = { all: SUBJECT.allSetLabel || "まとめて", imported: "過去問", weak: "苦手", bm: "ブックマーク", custom: "選んだ問題", auto: "おまかせ" };
SUBJECT.sets.forEach(function (d) { SET_LABEL[d.key] = d.short || d.label; });
/* 問題が1問もない科目（準備中）では、出題操作を隠して案内だけを出す */
function isEmptyApp() { return SETS.all.length === 0; }
function setQuizChrome(show) {
  document.querySelector(".status").hidden = !show;
  document.querySelector(".bar").hidden = !show;
}
function goHome() {
  FROM_HIST = false;
  const inProgress = Q.length > 0 && i < Q.length;
  if (inProgress) saveSession();
  AT_HOME = true;
  setQuizChrome(false);
  document.getElementById("resumeHost").innerHTML = "";
  applySetButtons("__none__");
  const pi = document.getElementById("pickinfo");
  if (pi) pi.textContent = "";

  const L = lifetimeStats();
  const card = document.createElement("div");
  card.className = "card homecard";
  const EMPTY = isEmptyApp();
  document.body.classList.toggle("empty-mode", EMPTY);
  card.innerHTML = EMPTY ? '<p class="empty-note"></p>' :
    renderAutoBlock() +
    (inProgress
      ? '<button class="btn wide" id="cont">続きから解く<span class="sub">' +
          (SET_LABEL[CURRENT_SET] || "前回の回") + '　' + (i + 1) + ' / ' + Q.length + '問目・正解 ' + correct + '</span></button>'
      : '') +
    renderTiles();
  const hb = document.getElementById("homeBottom");
  hb.innerHTML = EMPTY ? "" : '<div class="card homecard">' + renderRoadmap() + '</div>';
  stage.replaceChildren(card);
  if (EMPTY) card.querySelector(".empty-note").textContent = SUBJECT.emptyMessage || "問題を準備中です。";
  document.body.classList.add("home-mode");
  if (!EMPTY) {
    wireAutoBlock(card);
    wireRoadmap(hb);
  }
  const tw = card.querySelector("#tileWeak"), tb = card.querySelector("#tileBm");
  if (tw) tw.addEventListener("click", function () { document.getElementById("weakBtn").click(); });
  if (tb) tb.addEventListener("click", function () { document.getElementById("bmBtn").click(); });
  const c = card.querySelector("#cont");
  if (c) c.addEventListener("click", function () {
    applySetButtons(SETS[CURRENT_SET] || CURRENT_SET === "weak" || CURRENT_SET === "bm" || CURRENT_SET === "auto" ? CURRENT_SET : "__none__");
    updatePickInfo();
    render();
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function choose(card, btn, origIdx) {
  if (answered) return;
  answered = true;
  const q = Q[i];
  const hit = origIdx === q.a;
  if (!inRetry()) {
    if (hit) correct++;
    recordAnswer(q, hit);
    log.push({ f: q.f, hit: hit, q: q.q, a: q.c[q.a] });
  } else if (retryWasSkipped(i)) recordAnswer(q, hit);   // 選ばなかった問題は初めて解くので記録する（点数は変えない）
  answers[i] = { pick: origIdx, hit: hit };
  saveSession();
  showVerdict(card, btn, hit, true);
}

/* 行列の表記 [[1,0,0],[a,1,0],[b,c,1]] を、本番の問題用紙と同じ「丸かっこで囲んだ縦並び」で表示する（2026-11-08）。
   過去問の基礎（Ⅰ-3-1 の逆行列・ヤコビ行列など）だけに出てくる。2行以上の [[…],[…]] だけを行列とみなす */
function mxRe() { return /\[(\[[^\[\]]*\](?:\s*,\s*\[[^\[\]]*\])+)\]/g; }
function mxRows(inner) {
  return inner.match(/\[[^\[\]]*\]/g).map(function (r) { return r.slice(1, -1).split(",").map(function (s) { return s.trim().replace(/-/g, "−"); }); });
}
/* セルの「-」は問題用紙と同じ「−」（マイナス記号）にする。
   文字として表示する場所（問題文・選択肢）用。セルも textContent で入れる */
function setMxText(el, text) {
  text = String(text == null ? "" : text);
  if (!mxRe().test(text)) { el.textContent = text; return; }
  el.textContent = "";
  let last = 0;
  text.replace(mxRe(), function (m, inner, off) {
    if (off > last) el.appendChild(document.createTextNode(text.slice(last, off)));
    const wrap = document.createElement("span"); wrap.className = "mx";
    const body = document.createElement("span"); body.className = "mxb";
    mxRows(inner).forEach(function (r) {
      const row = document.createElement("span"); row.className = "mxr";
      r.forEach(function (c) { const cell = document.createElement("span"); cell.className = "mxc"; cell.textContent = c; row.appendChild(cell); });
      body.appendChild(row);
    });
    wrap.appendChild(body); el.appendChild(wrap);
    last = off + m.length;
    return m;
  });
  if (last < text.length) el.appendChild(document.createTextNode(text.slice(last)));
}
/* HTMLとして組み立てる場所（解説）用 */
function mxHtml(html) {
  return String(html).replace(mxRe(), function (m, inner) {
    return '<span class="mx"><span class="mxb">' + mxRows(inner).map(function (r) {
      return '<span class="mxr">' + r.map(function (c) { return '<span class="mxc">' + c + '</span>'; }).join("") + '</span>';
    }).join("") + '</span></span>';
  });
}

/* 専門外の人向けの「やさしい解説」。問題文をキーに別ファイル（easy.js の EASY_NOTES）から引く */
function easyHtml(q) {
  // 取り込んだ過去問は、解説を取り込みファイルの中（q.e）に持つ（本文を公開しないため）
  const t = ((window.EASY_NOTES && window.EASY_NOTES[q.q]) || q.e || "").replace(/<b>(ひとことで|用語|解き方|考え方|覚え方)<\/b>\s*/g, '<span class="ezh">$1</span>')
    .replace(/<b>今の状況<\/b>\s*/g, '<span class="ezh now">今の状況（過去問の当時から変わったか）</span>')
    // 文中に続けて書かれた手順（②③…）と選択肢ごとの理由（・2番：…）は、文の切れ目で改行して読みやすくする
    .replace(/([。）)])\s*(?=[②-⑳])/g, '$1<br>')
    .replace(/。\s*(?=・[1-5①-⑤]番)/g, '。<br>')
    // (ア)〜(オ)の記述ごとの判定と、最後のまとめ（「正しいのは…」など）も文の切れ目で改行する
    .replace(/。\s*(?=[（(][ア-オ][)）])/g, '。<br>')
    .replace(/。\s*(?=(正しいのは|誤っているのは|不適切なのは|適切なのは|したがって|よって|以上から|以上より))/g, '。<br>');
  return t ? '<div class="easy"><div class="easyh">やさしい解説</div><div class="easyb">' + mxHtml(t) + '</div></div><div class="vnoteh">詳しい解説（出典つき）</div>' : "";
}
function showVerdict(card, btn, hit, focusNext) {
  const q = Q[i];
  card.querySelectorAll(".ch").forEach(b => {
    b.disabled = true;
    const oi = Number(b.dataset.orig);
    if (oi === q.a) b.classList.add("ok");
    else if (b === btn) b.classList.add("ng");
    else b.classList.add("dim");
  });
  const dkb = card.querySelector(".dk");
  const unknown = !!btn && btn === dkb;
  if (dkb) { dkb.disabled = true; if (unknown) dkb.classList.add("on"); else dkb.hidden = true; }

  const oldNav = card.querySelector(".nav");
  if (oldNav) oldNav.remove();

  const v = document.createElement("div");
  v.className = "verdict";
  v.innerHTML =
    '<div class="vtag ' + (hit ? "ok" : "ng") + '">' + (inRetry() ? (retryWasSkipped(i) ? (hit ? "選ばなかった問題：正解（記録しました）" : "選ばなかった問題：不正解（記録し、復習に回します）") : hit ? "もう一度：正解（記録はしません）" : "もう一度：不正解（明日の復習で出ます）") : hit ? (q.keep ? "思い出せた" : "正解") : unknown ? "わからない（不正解として記録し、復習に回します）" : q.keep ? "思い出せなかった（明日また出ます）" : "不正解") + '</div>' +
    (q.qj ? '<div class="vqj"><b>問題文の訳</b> ' + mxHtml(q.qj) + '</div>' : '') +
    (Array.isArray(q.g) && q.g.length ? '<div class="vg"><b>用語</b>' + q.g.map(function (t) {
      return '<p><b>' + escH(t[0]) + '</b>' + (t[1] ? '（' + escH(t[1]) + '）' : '') + '：' + escH(t[2]) + '</p>';
    }).join("") + '</div>' : '') +
    easyHtml(q) +
    '<p class="vnote">' + mxHtml(q.n || "") + '</p>' +
    (q.keep || /^過去問 /.test(q.f || "") && whyOf(q).tier < 2 && !pastRank(q) && !kisoTarget(q) ? "" : whyBox(q, whyOf(q))) +
    (q.v ? '<p class="vsrc' + (q.v === "knowledge" ? " k" : "") + '">' + VLABEL[q.v] + '</p>' : '') +
    '<div class="qnav">' + navHtml(true) + '</div>' +
    '<p class="hintkey">← → キーでも移動できます</p>';
  card.insertBefore(v, card.querySelector(".memo"));
  // 解答前はメモを閉じておく（答えを書いたメモが先に見えないように）。解答後に開く
  if (memoOf(q)) showMemo(card, true);
  const nb = wireNav(v);
  if (focusNext) nb.focus();
  elScore.innerHTML = "正解 <b>" + correct + "</b>";
}

function renderResult() {
  clearSession();
  elField.textContent = "結果";
  const N = origCount();
  elCount.textContent = N + " / " + N;
  elBar.style.width = "100%";

  // 選んで解く科目（専門・基礎）で選ばない問題があった回は、本番と同じく選んだ問題だけを採点する
  const exr = examRun();
  const sel = !!exr && exr.kind !== "適性" && log.length < N;
  const D = sel ? (exr.kind === "専門" ? 25 : 15) : (PARTIAL ? log.length : N);
  if (PARTIAL) elCount.textContent = log.length + " / " + N;
  const pct = Math.round(correct / D * 100);
  const byField = {};
  log.forEach(r => {
    byField[r.f] = byField[r.f] || { n: 0, ok: 0 };
    byField[r.f].n++;
    if (r.hit) byField[r.f].ok++;
  });

  let judge = "";
  (SUBJECT.resultJudge || DEFAULT_JUDGE).some(function (r) { if (pct >= r.min) { judge = r.text; return true; } return false; });
  const exam = pastExamVerdict(log, N);
  if (exam && !RESULT_SAVED) { saveMockScore(log, N); RESULT_SAVED = true; }
  if (exam) judge = exam + '<br>' + judge;

  let rows = "";
  Object.keys(byField).forEach(f => {
    const d = byField[f];
    const p = Math.round(d.ok / d.n * 100);
    rows += '<tr><td>' + f + '</td><td>' + d.ok + ' / ' + d.n +
      '<span class="mini"><i style="width:' + p + '%"></i></span></td><td>' + p + '%</td></tr>';
  });

  const missed = log.filter(r => !r.hit);
  const skipped = Q.slice(0, N).filter((q, k) => !answers[k]);
  let missedHtml = "";
  if (missed.length) {
    missedHtml = '<div class="missed"><h3>間違えた ' + missed.length + ' 問</h3><ol>';
    missed.forEach(r => { missedHtml += '<li>' + r.q + ' → <b>' + r.a + '</b></li>'; });
    missedHtml += '</ol></div>';
  }
  if (sel && skipped.length) {
    missedHtml += '<div class="missed"><h3>選ばなかった ' + skipped.length + ' 問</h3><ol>';
    skipped.forEach(q => { missedHtml += '<li>' + String(q.q).split("<br>")[0] + '</li>'; });
    missedHtml += '</ol><p class="segnote">下の「もう一度」で間違えた問題と一緒に解き直せます（選ばなかった問題の解答は記録します。点数は変わりません）。あとからなら履歴の「通しで解いた記録」からも解けます。</p></div>';
  }

  const card = document.createElement("div");
  card.className = "card result";
  card.innerHTML =
    '<h2>採点結果</h2>' +
    '<div class="big">' + correct + '<small> / ' + D + '　（' + pct + '%）</small></div>' +
    '<p class="judge">' + judge + '</p>' +
    (RETRY_FROM >= 0 && Q.length > RETRY_FROM ? (function () {
      let ok = 0, done = 0;
      for (let k = RETRY_FROM; k < Q.length; k++) if (answers[k]) { done++; if (answers[k].hit) ok++; }
      let sk = 0;
      for (let k = RETRY_FROM; k < Q.length; k++) if (answers[k] && retryWasSkipped(k)) sk++;
      return done ? '<p class="judge">もう一度：<b>' + ok + ' / ' + done + '</b> 問正解（' +
        (sk ? '選ばなかった ' + sk + ' 問の解答は記録しました。間違えた問題の解き直しは記録していません。' : '記録はしていません。') +
        '採点は最初の解答のままです）。</p>' : '';
    })() : '') +
    (skipped.length ? (sel
      ? '<p class="judge">選ばなかった問題 <b>' + skipped.length + '問</b>（本番と同じく採点に含めていません）。</p>'
      : (PARTIAL
        ? '<p class="judge">途中で終えました。解いていない <b>' + skipped.length + '問</b> は採点に含めていません（解いた問題は記録済みで、苦手・おまかせの復習に入っています）。</p>'
        : '<p class="judge">とばして答えていない問題が <b>' + skipped.length + '問</b> あります（未解答は不正解として計算）。</p>')) : '') +
    '<table><thead><tr><th>分野</th><th>正答</th><th>率</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    missedHtml +
    (function () {
      const L = lifetimeStats();
      if (!L.answers) return '';
      return '<div class="lifetime"><span>累計 <b>' + L.answers + '</b>回解答・正答率 <b>' +
        Math.round(L.correct / L.answers * 100) + '%</b></span><span>苦手 <b>' + weakList().length +
        '</b>問</span><button class="reset" id="resetHist">履歴をリセット</button></div>';
    })() +
    '<div class="actions">' +
      (LIMIT && baseList().length > N ? '<button class="btn" id="nextBatch">次の ' + LIMIT + '問へ</button>' : '') +
      (sel ? ((missed.length || skipped.length) ? '<button class="btn' + (LIMIT ? ' ghost' : '') + '" id="again">間違えた ' + missed.length + ' 問＋選ばなかった ' + skipped.length + ' 問をもう一度</button>' : '')
        : (missed.length ? '<button class="btn' + (LIMIT ? ' ghost' : '') + '" id="again">間違えた ' + missed.length + ' 問をもう一度（記録しません）</button>' : '') +
          (skipped.length ? '<button class="btn ghost" id="doSkipped">' + (PARTIAL ? '残りの ' : 'とばした ') + skipped.length + ' 問を解く</button>' : '')) +
      '<button class="btn ghost" id="home">' + (FROM_HIST ? "← 履歴に戻る" : "ホーム") + '</button>' +
    '</div>';
  stage.replaceChildren(card);

  // 採点の後に、間違えた問題だけを記録しないでもう一度解く。終わると同じ結果画面に戻り、もう一度の成績も出る
  const ag = card.querySelector("#again");
  if (ag) ag.addEventListener("click", () => {
    if (RETRY_FROM >= 0) { Q.length = RETRY_FROM; RETRY_FROM = -1; }
    appendRetries();
    for (let k = RETRY_FROM; k < Q.length; k++) answers[k] = undefined;
    i = RETRY_FROM; saveSession(); render();
  });
  const ds = card.querySelector("#doSkipped");
  if (ds) ds.addEventListener("click", () => {
    Q.length = 0; RETRY_FROM = -1; skipped.forEach(q => Q.push(q));
    i = 0; correct = 0; log.length = 0; RESULT_SAVED = false; PARTIAL = false; answers.length = 0; saveSession(); render();
  });
  const nb2 = card.querySelector("#nextBatch");
  if (nb2) nb2.addEventListener("click", function () { rebuild(); });
  card.querySelector("#home").addEventListener("click", goBack);
  const rh = card.querySelector("#resetHist");
  if (rh) rh.addEventListener("click", function () {
    if (!confirm("これまでの解答履歴をすべて削除します。よろしいですか。")) return;
    HIST = {}; saveHist(); DAILY = {}; saveDaily(); refreshWeakBtn(); location.reload();
  });
  refreshWeakBtn();
  window.scrollTo({ top: 0, behavior: "instant" });
}

document.addEventListener("keydown", e => {
  if (document.getElementById("pane-quiz").hidden) return;
  if (AT_HOME) return;
  const tg = e.target;
  // メモ入力中の矢印・数字・Enterで問題が進んだり選択肢が押されたりしないように
  if (tg && (tg.tagName === "TEXTAREA" || tg.tagName === "INPUT")) return;
  // フォーカス中のボタン（ホーム・前の問題・ブックマーク等）は Enter でそのボタン自身を押す
  if (tg && tg.tagName === "BUTTON" && tg.id !== "next" && (e.key === "Enter" || e.key === " ")) return;
  if (e.key === "ArrowLeft") { if (i > 0) { e.preventDefault(); goPrev(); } return; }
  if (e.key === "ArrowRight") { if (i < Q.length) { e.preventDefault(); goNext(); } return; }
  if (e.key === "Enter") {
    const n = document.getElementById("next");
    if (n) { e.preventDefault(); n.click(); }
    return;
  }
  const k = LETTERS.indexOf(e.key);
  if (k >= 0 && !answered) {
    const btns = stage.querySelectorAll(".ch");
    if (btns[k]) { e.preventDefault(); btns[k].click(); }
  }
});

/* ---------- 解答履歴（localStorage） ---------- */
const HKEY = SPFX + "history_v1";
let HIST = {};
/* 日ごとの解答記録（2026-11-18から）。{ "2026-11-18": { "基礎 群1": [解答数, 正解数], ... } }。
   HIST は問題ごとの累計で日付を持たないため、日ごとの集計は別に持つ */
const DKEY = SPFX + "daily_v1";
let DAILY = {};
try { DAILY = JSON.parse(localStorage.getItem(DKEY) || "{}") || {}; } catch (e) { DAILY = {}; }
const DAY_CATS = ["専門", "基礎 群1", "基礎 群2", "基礎 群3", "基礎 群4", "基礎 群5", "適性", "二次"];
function dayCat(q) {
  const s = (q && q.q) || "", f = (q && q.f) || "";
  const m = /^【(?:○× )?R\S+ (専門|基礎|適性) (?:Ⅰ-(\d))?/.exec(s);
  if (m) return m[1] === "基礎" ? "基礎 群" + (m[2] || "5") : m[1];
  if (/^基礎:/.test(f)) return "基礎 群" + ({ "設計・計画": 1, "情報・論理": 2, "解析": 3, "材料・化学・バイオ": 4 }[f.slice(3)] || 5);
  if (/^適性/.test(f)) return "適性";
  if (/^二次/.test(f)) return "二次";
  return "専門";
}
function saveDaily() { try { localStorage.setItem(DKEY, JSON.stringify(DAILY)); } catch (e) {} }
function recordDaily(q, hit) {
  const d = ymd(new Date()), c = dayCat(q);
  DAILY[d] = DAILY[d] || {};
  const r = DAILY[d][c] || [0, 0];
  r[0]++; if (hit) r[1]++;
  DAILY[d][c] = r; saveDaily();
}
/* 履歴タブの「日ごとの記録」：直近14日（解いた日だけ） */
function dailyHtml() {
  const days = Object.keys(DAILY).sort().reverse().slice(0, 14);
  if (!days.length) return '<details class="hlist daily" open><summary>日ごとの記録</summary><p class="segnote">11/18から、解いた日ごとに分野別の問題数を記録しています。まだ記録がありません。</p></details>';
  const WD = "日月火水木金土";
  let rows = "";
  days.forEach(function (d) {
    const r = DAILY[d]; let n = 0, ok = 0; const parts = [];
    DAY_CATS.concat(Object.keys(r).filter(function (c) { return DAY_CATS.indexOf(c) < 0; })).forEach(function (c) {
      if (!r[c]) return; n += r[c][0]; ok += r[c][1];
      parts.push(c + " " + r[c][0] + "問（" + Math.round(r[c][1] / r[c][0] * 100) + "%）");
    });
    const t = new Date(d + "T00:00:00");
    rows += '<tr><td>' + (t.getMonth() + 1) + '/' + t.getDate() + '（' + WD[t.getDay()] + '）</td><td>' + n + '問</td><td>' +
      Math.round(ok / n * 100) + '%</td></tr><tr class="dparts"><td colspan="3">' + parts.join("・") + '</td></tr>';
  });
  return '<details class="hlist daily" open><summary>日ごとの記録（直近14日）</summary>' +
    '<table class="seg"><thead><tr><th>日付</th><th>解答数</th><th>正答率</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<p class="segnote">11/18から記録しています。それより前の日は、問題ごとの累計しか残っていないため表示できません。</p></details>';
}
try { HIST = JSON.parse(localStorage.getItem(HKEY) || "{}") || {}; } catch (e) { HIST = {}; }
/* 問題文を書き直した問題は、古い問題文で保存された記録を新しい問題文へ付け替える */
const KEY_RENAMES = {
  "【地域気候変動適応計画・地域気候変動適応センター｜目標】地域適応計画とセンターの現状（2026年3月）は？": "【地域気候変動適応計画・地域気候変動適応センター｜目標】地域適応計画とセンターの現状は？",
  "その2013年度比の削減率は？": "2024年度の日本の温室効果ガス純排出量（排出−吸収）は、2013年度比で何%減った？",
  "同じく2040年度の削減目標は？（2013年度比）": "日本のNDC（2025年2月提出）における2040年度の削減目標は？（2013年度比）"
};
function renameKeys(obj) {
  let changed = false;
  Object.keys(KEY_RENAMES).forEach(function (o) {
    if (obj[o] && !obj[KEY_RENAMES[o]]) { obj[KEY_RENAMES[o]] = obj[o]; delete obj[o]; changed = true; }
  });
  return changed;
}
if (renameKeys(HIST)) { try { localStorage.setItem(HKEY, JSON.stringify(HIST)); } catch (e) {} }
function saveHist() { try { localStorage.setItem(HKEY, JSON.stringify(HIST)); } catch (e) {} }
function hkey(q) { return q.q; }
function histOf(q) { return HIST[hkey(q)] || null; }
function recordAnswer(q, hit) {
  const k = hkey(q);
  const h = HIST[k] || { n: 0, ok: 0, last: null };
  h.n++; if (hit) h.ok++;
  h.last = hit ? 1 : 0;
  h.st = hit ? (h.st || 0) + 1 : 0;
  srSchedule(h, Date.now());
  HIST[k] = h; saveHist();
  recordDaily(q, hit);
  refreshWeakBtn();   // 結果画面まで待たずに「苦手 N問」を更新する
}

/* ---------- おまかせ出題（忘却曲線にもとづく復習日の管理） ---------- */
const DAY = 86400000;
// 連続正解数ごとの、次の復習までの日数。まちがえたら翌日。本番まで約2か月なので最長30日
const SR_DAYS = [1, 2, 4, 7, 14, 30];
const MASTERY = ["未学習", "要復習", "学習中", "定着", "完璧"];
function dayStart(t) { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); }
function srSchedule(h, now) {
  h.ts = now;
  let d = SR_DAYS[Math.min(h.st || 0, SR_DAYS.length - 1)];
  // 本番の2日前までに必ず一度は復習が回るよう、間隔を本番までの残り日数で頭打ちにする
  const left = Math.round((EXAM_DAY - dayStart(now)) / DAY);
  if (left > 2) d = Math.min(d, left - 2);
  h.due = dayStart(now) + d * DAY;
}
/* 解いた日時を持たない古い履歴：まちがえた問題は今日が復習日、正解した問題は今日解いたものとして扱う */
function migrateSR() {
  let changed = false;
  const now = Date.now();
  Object.keys(HIST).forEach(function (k) {
    const h = HIST[k];
    if (typeof h.due === "number") return;
    h.st = h.last === 1 ? (h.ok === h.n ? Math.min(h.ok, 2) : 1) : 0;
    if (h.last === 1) srSchedule(h, now); else { h.ts = now; h.due = dayStart(now); }
    changed = true;
  });
  if (changed) saveHist();
}
migrateSR();
function isDue(h, today) { return !!h && typeof h.due === "number" && h.due <= today; }
function dueList() {
  const t = dayStart(Date.now());
  return verifiedOnly(SETS.all).filter(function (q) { return isDue(histOf(q), t); });
}
/* 習熟度：0未学習 1要復習（直近まちがえた／正答率6割未満） 2学習中 3定着（3回連続正解） 4完璧（5回連続正解） */
function mastery(q) {
  const h = histOf(q);
  if (!h) return 0;
  if (h.last === 0 || h.ok / h.n < 0.6) return 1;
  const st = h.st || 0;
  return st >= 5 ? 4 : st >= 3 ? 3 : 2;
}
/* おまかせの対象科目（全部入り版のみ）。"" はすべて */
let AUTO_G = "";
try { AUTO_G = localStorage.getItem(SPFX + "auto_g") || ""; } catch (e) {}
/* おまかせの出題元。"" は自作問題と過去問、"past" は取り込んだ過去問のうち解いたことがある問題だけ（過去問の復習用） */
let AUTO_SRC = "";
try { AUTO_SRC = localStorage.getItem(SPFX + "auto_src") || ""; } catch (e) {}
function autoPastOnly() { return AUTO_SRC === "past" && (SETS.imported || []).length > 0; }
function autoBase() {
  if (autoPastOnly()) {
    return verifiedOnly((SETS.imported || []).filter(function (q) {
      return histOf(q) && (!AUTO_G || typeof GROUPED === "undefined" || !GROUPED || (q.f || "").split(" ")[1] === AUTO_G);
    }));
  }
  if (!AUTO_G || typeof GROUPED === "undefined" || !GROUPED || GROUPS.indexOf(AUTO_G) < 0) return verifiedOnly(SETS.all);
  // 取り込んだ本番の過去問（f が「過去問 専門 R7」の形）も、選んだ科目の分は復習・出題の対象に入れる
  const imp = (SETS.imported || []).filter(function (q) { return (q.f || "").split(" ")[1] === AUTO_G; });
  return verifiedOnly(uniqQ([].concat.apply([], SUBJECT.sets.filter(function (d) { return d.group === AUTO_G; }).map(function (d) { return SETS[d.key]; })).concat(imp)));
}
function autoDueCount() {
  const t = dayStart(Date.now());
  return autoBase().filter(function (q) { return isDue(histOf(q), t); }).length;
}
function autoDueHtml() {
  const due = autoDueCount();
  if (autoPastOnly()) {
    const n = autoBase().length;
    if (!n) return '解いた過去問がまだありません。';
    return (due ? '過去問の今日の復習 <b>' + due + '</b>問' : '過去問の今日の復習はありません。<br>次の復習日が近い順に出します') +
      '<br><small>解いた過去問 ' + n + '問から出します</small>';
  }
  return due ? '今日の復習 <b>' + due + '</b>問' : '今日の復習はありません。<br>' + (SUBJECT.autoNote || 'まだ解いていない頻出論点から出します');
}
/* 出題の順：①復習日を過ぎた問題（古い順・習熟度の低い順） ②まだ解いていない問題（頻出論点から） ③期限前でも習熟度の低い問題 */
function autoPick(n) {
  const today = dayStart(Date.now());
  const all = autoBase();
  let pick = all.filter(function (q) { return isDue(histOf(q), today); }).sort(function (a, b) {
    return histOf(a).due - histOf(b).due || mastery(a) - mastery(b) || whyOf(b).rank - whyOf(a).rank;
  }).slice(0, n);
  if (pick.length < n) {
    const fresh = [];
    [5, 4, 3, 2, 1].forEach(function (r) {
      fresh.push.apply(fresh, shuffled(all.filter(function (q) { return !histOf(q) && whyOf(q).rank === r; })));
    });
    pick = pick.concat(fresh.slice(0, n - pick.length));
  }
  if (pick.length < n) {
    const ahead = all.filter(function (q) { const h = histOf(q); return h && !isDue(h, today); }).sort(function (a, b) {
      return mastery(a) - mastery(b) || histOf(a).due - histOf(b).due;
    });
    pick = pick.concat(ahead.slice(0, n - pick.length));
  }
  return shuffled(pick);
}
let AUTO_N = 20;
try { AUTO_N = Number(localStorage.getItem(SPFX + "auto_n")) || 20; } catch (e) {}
function startAuto() {
  const list = autoPick(AUTO_N);
  if (!list.length) return;
  Q.length = 0; RETRY_FROM = -1; list.forEach(function (q) { Q.push(q); });
  CUSTOM_LIST = list.slice(); CURRENT_SET = "auto";
  i = 0; correct = 0; log.length = 0; RESULT_SAVED = false; PARTIAL = false; answers.length = 0;
  applySetButtons("auto");
  const pi = document.getElementById("pickinfo");
  if (pi) pi.textContent = "";
  saveSession(); render();
}
function refreshAutoBtn() {
  const b = document.getElementById("autoBtn");
  if (!b) return;
  // おまかせで選んでいる科目の「今日の復習」の数（「すべて」なら全科目）。おまかせの説明と同じ数にそろえる
  const n = autoDueCount();
  b.innerHTML = "おまかせ" + (n ? '<span class="badge">' + n + '</span>' : "");
  const nb = document.getElementById("navBadge");
  if (nb) { nb.textContent = n > 99 ? "99+" : String(n); nb.hidden = !n; }
}
function renderAutoBlock() {
  const m = [0, 0, 0, 0, 0];
  verifiedOnly(SETS.all).forEach(function (q) { m[mastery(q)]++; });
  const grpChips = (typeof GROUPED !== "undefined" && GROUPED)
    ? '<div class="agrps" role="group" aria-label="おまかせの科目">' + [""].concat(GROUPS).map(function (g) {
        return '<button type="button" class="agrp" data-g="' + g + '" aria-pressed="' + (AUTO_G === g) + '">' + (g || "すべて") + '</button>';
      }).join("") + '</div>'
    : "";
  const srcChips = (SETS.imported || []).length
    ? '<div class="agrps asrcs" role="group" aria-label="おまかせの出題元">' + [["", "自作も含める"], ["past", "解いた過去問だけ"]].map(function (o) {
        return '<button type="button" class="asrc" data-src="' + o[0] + '" aria-pressed="' + (AUTO_SRC === o[0]) + '">' + o[1] + '</button>';
      }).join("") + '</div>'
    : "";
  return '<div class="auto hero"><h3>おまかせ出題</h3>' + grpChips + srcChips +
    '<p class="due">' + autoDueHtml() + '</p>' +
    '<div class="auto-n"><label for="autoN">出題数</label><output id="autoNv">' + AUTO_N + '問</output></div>' +
    '<input type="range" id="autoN" min="5" max="100" step="5" value="' + AUTO_N + '">' +
    '<div class="auto-scale"><span>5問</span><span>100問</span></div>' +
    '<button class="btn wide" id="autoGo">スタート</button>' +
    '<details><summary>おまかせ出題とは</summary>' +
      '<p>忘れかけたころに復習が回ってくるよう、問題ごとに次の復習日を決めて出題します。' +
      'まちがえた問題は翌日、続けて正解するほど間隔を空けます（2日→4日→7日→14日→30日）。' +
      '復習日の問題が足りないときは、まだ解いていない頻出論点から出します。' +
      '「解いた過去問だけ」にすると、取り込んだ本番の過去問のうち一度でも解いた問題だけから、復習日の来た順に出します（まだ解いていない過去問は出しません）。</p>' +
      '<div class="mastery">' + MASTERY.map(function (l, k) { return '<span class="m' + k + '">' + l + ' <b>' + m[k] + '</b></span>'; }).join("") + '</div>' +
    '</details>' +
  '</div>';
}
function renderTiles() {
  const p = progressNow(), weak = weakList().length, bm = bookmarkList().length;
  return '<div class="tiles">' +
    '<div class="tile">解いた問題<b>' + p.done + '<small>/ ' + p.total + '</small></b></div>' +
    '<div class="tile">直近の正答率<b>' + pct(p.rate) + '</b></div>' +
    '<button type="button" class="tile' + (weak ? ' warn' : '') + '" id="tileWeak"' + (weak ? '' : ' disabled') + '>苦手<b>' + weak + '<small>問</small></b></button>' +
    '<button type="button" class="tile" id="tileBm"' + (bm ? '' : ' disabled') + '>ブックマーク<b>' + bm + '<small>問</small></b></button>' +
  '</div>';
}
function wireAutoBlock(card) {
  const r = card.querySelector("#autoN"), v = card.querySelector("#autoNv"), go = card.querySelector("#autoGo");
  if (!r) return;
  r.addEventListener("input", function () {
    AUTO_N = Number(r.value);
    v.textContent = AUTO_N + "問";
    try { localStorage.setItem(SPFX + "auto_n", String(AUTO_N)); } catch (e) {}
  });
  go.addEventListener("click", startAuto);
  card.querySelectorAll(".agrp").forEach(function (b) {
    b.addEventListener("click", function () {
      AUTO_G = b.dataset.g;
      try { localStorage.setItem(SPFX + "auto_g", AUTO_G); } catch (e) {}
      card.querySelectorAll(".agrp").forEach(function (o) { o.setAttribute("aria-pressed", String(o === b)); });
      const d = card.querySelector(".due");
      if (d) d.innerHTML = autoDueHtml();
      refreshAutoBtn();
    });
  });
  card.querySelectorAll(".asrc").forEach(function (b) {
    b.addEventListener("click", function () {
      AUTO_SRC = b.dataset.src;
      try { localStorage.setItem(SPFX + "auto_src", AUTO_SRC); } catch (e) {}
      card.querySelectorAll(".asrc").forEach(function (o) { o.setAttribute("aria-pressed", String(o === b)); });
      const d = card.querySelector(".due");
      if (d) d.innerHTML = autoDueHtml();
      refreshAutoBtn();
    });
  });
}
/* 苦手＝直近で誤答した問題、または正答率6割未満の問題 */
function weakList() {
  return SETS.all.filter(function (q) {
    if (!INCLUDE_UNVERIFIED && q.v === "knowledge") return false;
    return true;
  }).filter(function (q) {
    const h = histOf(q);
    return h && (h.last === 0 || h.ok / h.n < 0.6);
  });
}
function refreshWeakBtn() {
  const b = document.getElementById("weakBtn");
  const n = weakList().length;
  b.textContent = "苦手 " + n + "問";
  b.disabled = n === 0;
  if (n === 0 && b.getAttribute("aria-pressed") === "true") b.setAttribute("aria-pressed", "false");
  refreshBmBtn();
  refreshAutoBtn();
}
function lifetimeStats() {
  let n = 0, ok = 0, q = 0;
  Object.keys(HIST).forEach(function (k) { n += HIST[k].n; ok += HIST[k].ok; q++; });
  return { answers: n, correct: ok, questions: q };
}

/* ---------- ブックマーク・メモ（localStorage） ---------- */
const NKEY = SPFX + "notes_v1";
let NOTES = {};
try { NOTES = JSON.parse(localStorage.getItem(NKEY) || "{}") || {}; } catch (e) { NOTES = {}; }
if (renameKeys(NOTES)) { try { localStorage.setItem(NKEY, JSON.stringify(NOTES)); } catch (e) {} }
function saveNotes() { try { localStorage.setItem(NKEY, JSON.stringify(NOTES)); } catch (e) {} }
function noteOf(q) { return NOTES[hkey(q)] || null; }
function setNote(q, patch) {
  const k = hkey(q);
  const n = Object.assign({ bm: false, memo: "" }, NOTES[k] || {}, patch, { t: Date.now() });
  if (!n.bm && !n.memo) delete NOTES[k]; else NOTES[k] = n;
  saveNotes();
}
function isBookmarked(q) { const n = noteOf(q); return !!(n && n.bm); }
function memoOf(q) { const n = noteOf(q); return (n && n.memo) || ""; }
function bmLabel(on) { return on ? "★ ブックマーク済み" : "☆ ブックマーク"; }
function bookmarkList() {
  return verifiedOnly(SETS.all.filter(isBookmarked));
}
function refreshBmBtn() {
  const b = document.getElementById("bmBtn");
  if (!b) return;
  const n = bookmarkList().length;
  b.textContent = "★ ブックマーク " + n + "問";
  b.disabled = n === 0;
  if (n === 0 && b.getAttribute("aria-pressed") === "true") b.setAttribute("aria-pressed", "false");
}
function showMemo(card, open) {
  card.querySelector(".memo").hidden = !open;
  card.querySelector("#memoTog").setAttribute("aria-expanded", String(open));
}
function wireNoteTools(card, q) {
  const bt = card.querySelector("#bmTog");
  bt.addEventListener("click", function () {
    const on = !isBookmarked(q);
    setNote(q, { bm: on });
    bt.setAttribute("aria-pressed", String(on));
    bt.textContent = bmLabel(on);
    refreshBmBtn();
  });

  const mt = card.querySelector("#memoTog");
  const ta = card.querySelector("#memoTa");
  const saved = card.querySelector(".memo .saved");
  function labelMemo() {
    const has = !!ta.value.trim();
    mt.textContent = has ? "メモあり" : "メモ";
    mt.classList.toggle("has", has);
  }
  ta.value = memoOf(q);
  labelMemo();

  let timer = null;
  function commit() {
    clearTimeout(timer); timer = null;
    setNote(q, { memo: ta.value.trim() ? ta.value : "" });
    labelMemo();
    saved.textContent = "保存しました";
  }
  ta.addEventListener("input", function () {
    saved.textContent = "";
    clearTimeout(timer); timer = setTimeout(commit, 600);
  });
  ta.addEventListener("blur", function () { if (timer) commit(); });
  mt.addEventListener("click", function () {
    const open = card.querySelector(".memo").hidden;
    showMemo(card, open);
    if (open) ta.focus();
  });
}

/* ---------- 過去問データの読み込み（端末内のみ） ---------- */
/* 著作権のため、過去問本文はリポジトリに置かず利用者の端末にだけ保存する */
const IKEY = SPFX + "imported_v1";
let IMPORTED = {};
try { IMPORTED = JSON.parse(localStorage.getItem(IKEY) || "{}") || {}; } catch (e) { IMPORTED = {}; }
function saveImported() {
  try { localStorage.setItem(IKEY, JSON.stringify(IMPORTED)); return true; }
  catch (e) { return false; }
}
function importedQuestions() {
  const out = [];
  Object.keys(IMPORTED).sort().forEach(function (k) {
    if ((IMPORTED[k].mode || "一次") !== MODE) return;   // 一次の過去問・SCRの公式テキスト由来の問題などを、モードごとに分ける
    (IMPORTED[k].questions || []).forEach(function (q) { out.push(q); });
  });
  return out;
}
function validateImport(d) {
  if (!d || typeof d !== "object") return "JSONとして読めません";
  if (!d.id || !d.label) return "id / label がありません";
  if (!Array.isArray(d.questions) || !d.questions.length) return "questions が空です";
  for (let i = 0; i < d.questions.length; i++) {
    const q = d.questions[i];
    if (!q.q || !Array.isArray(q.c) || q.c.length < 2 || typeof q.a !== "number") {
      return (i + 1) + "問目の形式が不正です（q / c / a が必要）";
    }
    if (q.a < 0 || q.a >= q.c.length) return (i + 1) + "問目の正答番号が範囲外です";
  }
  return null;
}
/* 取り込んだ過去問の図（q.img＝data URI）は容量が大きいので localStorage ではなく IndexedDB に分けて置く */
const IMGDB = {
  db: null,
  open: function () {
    const self = this;
    return new Promise(function (res, rej) {
      if (self.db) return res(self.db);
      if (!window.indexedDB) return rej(new Error("no idb"));
      const r = indexedDB.open("gq_imgs", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("img"); };
      r.onsuccess = function () { self.db = r.result; res(self.db); };
      r.onerror = function () { rej(r.error); };
    });
  },
  put: function (k, v) {
    return this.open().then(function (db) {
      return new Promise(function (res, rej) {
        const t = db.transaction("img", "readwrite");
        t.objectStore("img").put(v, k);
        t.oncomplete = function () { res(); };
        t.onerror = function () { rej(t.error); };
      });
    });
  },
  get: function (k) {
    return this.open().then(function (db) {
      return new Promise(function (res) {
        const r = db.transaction("img").objectStore("img").get(k);
        r.onsuccess = function () { res(r.result || null); };
        r.onerror = function () { res(null); };
      });
    }).catch(function () { return null; });
  }
};
function imgKey(q) { return SPFX + "img:" + q.q; }
function applyImport(d) {
  const puts = [];
  d.questions.forEach(function (q) {
    if (q.img) { puts.push(IMGDB.put(imgKey(q), q.img).catch(function () {})); delete q.img; q.hasImg = 1; }
  });
  IMPORTED[d.id] = { label: d.label, count: d.questions.length, questions: d.questions, mode: MODES.indexOf(d.mode) >= 0 ? d.mode : "一次" };
  if (!saveImported()) return "端末の保存領域が足りません";
  refreshImportedSet();
  return null;
}
/* 過去問の記述を1つずつ○×で判定する問題を作る（2026-11-22）。
   本番では同じ問題が使い回され、誤りの選択肢だけが別の場所に移ることがある（R8専門 Ⅲ-2・24・26 で去年誤りだった選択肢を選んで失点）。
   「この問題の答えは〇番」ではなく、記述ごとに正誤を判断できるかを練習する。
   対象は「適切／不適切なものはどれか」の記述問題だけ（組合せ・数・並べ替え・計算は除く） */
const CIRC = ["①", "②", "③", "④", "⑤"];
function oxItems(list) {
  const out = [];
  list.forEach(function (q) {
    const tag = (q.q.match(/^【([^】]*)】/) || [])[1];
    if (!tag || !Array.isArray(q.c) || q.c.length < 4 || typeof q.a !== "number") return;
    const stem = q.q.replace(/^【[^】]*】/, "").split("<br>")[0];
    if (!/(適切|妥当|正しい|誤っている|誤り)(な|の)?もの/.test(stem)) return;
    if (/組合せ|組み合わせ|の数|順|並べ|値|式|どれだけ|いくら|何/.test(stem)) return;
    if (!q.c.every(function (c) { return String(c).length >= 15 && !/→|^[○×\s　]+$/.test(c); })) return;
    const wrongAsked = /不適切|妥当でない|誤っている|誤り/.test(stem);
    let topic = stem.replace(/(次の|以下の)?(記述|説明)?のうち.*$/, "").replace(/に関する$/, "").trim();
    if (topic.length > 50) topic = "…" + topic.slice(-45);   // 長い前置き（規格名など）は削り、末尾のテーマを残す
    const grp = (q.f || "").split(" ")[1] || "";
    const year = (q.f || "").split(" ")[2] || "";
    q.c.forEach(function (c, k) {
      const ok = wrongAsked ? k !== q.a : k === q.a;
      const item = {
        f: "○× " + grp + " " + year,
        q: "【○× " + tag + " " + CIRC[k] + "】" + (topic ? topic + "について" : "") + "<br>" + c + "<br>この記述は正しいか。",
        c: ["正しい（○）", "誤り（×）"],
        a: ok ? 0 : 1,
        n: "<b>この記述は" + (ok ? "正しい（○）" : "誤り（×）") + "</b>。元の問題は【" + tag + "】（" + (wrongAsked ? "不適切" : "適切") + "なものを選ぶ問題・正答は" + CIRC[q.a] + "）。<br>" + (q.n || ""),
        e: q.e || ""
      };
      if (q.img) item.img = q.img;
      out.push(item);
    });
  });
  return out;
}
function refreshImportedSet() {
  const list = importedQuestions();   // 取り込んだデータは mode（既定は一次）が今のモードと同じものだけ
  SETS.imported = list;
  SETS.all = baseAll().concat(list);
  const btn = document.getElementById("impBtn");
  if (btn) {
    btn.textContent = "過去問 " + list.length + "問";
    // 全部入り版では科目ごとの「過去問」ボタンに分ける（f が「過去問 専門 R7」の形）
    btn.hidden = list.length === 0 || (typeof GROUPED !== "undefined" && GROUPED);
  }
  const ox = oxItems(list);
  document.querySelectorAll('.set.oxg').forEach(function (b) {
    const g = b.dataset.set.slice(3);
    const sub = ox.filter(function (q) { return (q.f || "").split(" ")[1] === g; });
    SETS[b.dataset.set] = sub;
    b.textContent = "○× 過去問の記述 " + sub.length + "問";
    b.hidden = sub.length === 0;
  });
  document.querySelectorAll('.set.impg').forEach(function (b) {
    const g = b.dataset.set.slice(4);
    const sub = list.filter(function (q) { return (q.f || "").split(" ")[1] === g; });
    SETS[b.dataset.set] = sub;
    b.textContent = "過去問 " + sub.length + "問";
    b.hidden = sub.length === 0;
  });
  // 重要度で分けた過去問（専門のみ）：頻出＝最頻出＋頻出（3年以上出た論点）、捨て候補＝R1〜R5の単発
  document.querySelectorAll('.set.imprk').forEach(function (b) {
    const hot = b.dataset.set.indexOf("imphot:") === 0;
    const g = b.dataset.set.slice(hot ? 7 : 8);
    const sub = list.filter(function (q) {
      if ((q.f || "").split(" ")[1] !== g) return false;
      if (kisoTarget(q)) return hot;
      const r = pastRank(q);
      return r && (hot ? (r.k === "A" || r.k === "B") : r.k === "D");
    });
    SETS[b.dataset.set] = sub;
    const kiso = sub.length && kisoTarget(sub[0]);
    if (kiso) SET_LABEL[b.dataset.set] = g + " 過去問の狙い目";
    b.textContent = (hot ? (kiso ? "★ 過去問の狙い目 " : "★ 過去問の頻出 ") : "過去問の捨て候補 ") + sub.length + "問";
    b.hidden = sub.length === 0;
  });
  refreshWeakBtn();
}

/* ---------- 出題数の絞り込み ---------- */
let LIMIT = 0;              // 0 = 全問
let CUSTOM_LIST = null;     // 履歴タブから渡された任意の問題群

/* 未検証（確度△）の問題は既定で出題しない。誤った知識を覚えないための安全側の既定値 */
let INCLUDE_UNVERIFIED = false;
try { INCLUDE_UNVERIFIED = localStorage.getItem(SPFX + "inc_unverified") === "1"; } catch (e) {}
function verifiedOnly(list) {
  return INCLUDE_UNVERIFIED ? list : list.filter(function (q) { return q.v !== "knowledge"; });
}
function baseList() {
  if (CURRENT_SET === "weak") return verifiedOnly(weakList());
  if (CURRENT_SET === "bm") return bookmarkList();
  if (CURRENT_SET === "auto") return verifiedOnly(CUSTOM_LIST || []);
  if (CURRENT_SET === "custom") return verifiedOnly(CUSTOM_LIST || []);
  return verifiedOnly(SETS[CURRENT_SET] || SETS[DEFAULT_SET]);
}
function updateUnvUI() {
  const all = SETS.all;
  const unv = all.filter(function (q) { return q.v === "knowledge"; }).length;
  const cnt = document.getElementById("unvCnt");
  const note = document.getElementById("unvNote");
  if (cnt) cnt.textContent = "（" + unv + "問）";
  const wrap = document.querySelector(".unvwrap");
  if (wrap) wrap.hidden = (unv === 0);
  if (note) {
    note.hidden = (unv === 0);
    note.className = "unvnote" + (INCLUDE_UNVERIFIED ? " on" : "");
    note.innerHTML = INCLUDE_UNVERIFIED
      ? "<b>未検証の" + unv + "問を含めて出題しています。</b>解説末尾が△の問題は一次資料での裏取りが済んでいません。これまでの検証で実際に5問の誤りが見つかっているため、△の内容はテキストで確認してから覚えてください。"
      : "一次資料または公開正答表で裏を取った <b>" + (all.length - unv) + "問</b> だけを出題しています（未検証の" + unv + "問は除外）。";
  }
}
/* その場でシャッフル（Fisher-Yates）。同じ並びで覚えてしまうのを防ぐ */
function shuffled(list) {
  const a = list.slice();
  for (let k = a.length - 1; k > 0; k--) {
    const j = Math.floor(Math.random() * (k + 1));
    const t = a[k]; a[k] = a[j]; a[j] = t;
  }
  return a;
}
/* 絞り込むときは「未回答 → 直近誤答 → 正答率が低い順」で拾い、拾ったあとに順番を混ぜる */
function pickQuestions(list) {
  if (!LIMIT || list.length <= LIMIT) return shuffled(list);
  const base = shuffled(list);                     // 同点のときの並びも毎回変える
  const scored = base.map(function (q, idx) {
    const h = histOf(q);
    let s;
    if (!h) s = 0;
    else if (h.last === 0) s = 1;
    else s = 2 + (h.ok / h.n);
    return { q: q, s: s, idx: idx };
  });
  // 同じ優先度（未回答どうし等）なら、出題実績のある論点から拾う
  scored.sort(function (a, b) { return a.s - b.s || whyOf(b.q).rank - whyOf(a.q).rank || a.idx - b.idx; });
  return shuffled(scored.slice(0, LIMIT).map(function (x) { return x.q; }));
}
function rebuild() {
  const picked = pickQuestions(baseList());
  if (!picked.length) return false;
  Q.length = 0; RETRY_FROM = -1; picked.forEach(function (q) { Q.push(q); });
  i = 0; correct = 0; log.length = 0; RESULT_SAVED = false; PARTIAL = false; answers.length = 0;
  const host = document.getElementById("resumeHost");
  if (host) host.innerHTML = "";
  clearSession();
  updatePickInfo();
  updateUnvUI();
  render();
  return true;
}
function updatePickInfo() {
  const el = document.getElementById("pickinfo");
  if (!el) return;
  const total = baseList().length;
  el.textContent = (LIMIT && total > LIMIT)
    ? "（" + total + "問中、未回答と苦手を優先して" + LIMIT + "問）" : "";
}

/* ---------- 進捗の保存と再開 ---------- */
const SKEY = SPFX + "session_v1";
let CURRENT_SET = DEFAULT_SET;
let STORAGE_OK = true;
try {
  localStorage.setItem("__gq_test", "1");
  localStorage.removeItem("__gq_test");
} catch (e) { STORAGE_OK = false; }

function saveSession() {
  if (!STORAGE_OK) return;
  try {
    localStorage.setItem(SKEY, JSON.stringify({
      set: CURRENT_SET, limit: LIMIT,
      keys: Q.map(function (q) { return q.q; }),
      i: i, correct: correct, answers: answers, retry: RETRY_FROM, saved: RESULT_SAVED
    }));
  } catch (e) {}
}
function clearSession() { try { localStorage.removeItem(SKEY); } catch (e) {} }
function loadSession() {
  if (!STORAGE_OK) return null;
  try {
    const d = JSON.parse(localStorage.getItem(SKEY) || "null");
    if (!d || !d.keys || !d.keys.length) return null;
    if (typeof d.i !== "number" || d.i >= d.keys.length) return null;
    if (!d.i) return null;                                   // 1問目なら再開扱いにしない
    const byKey = {};
    SETS.all.forEach(function (q) { byKey[q.q] = q; });
    const list = d.keys.map(function (k) { return byKey[k]; });
    if (list.some(function (q) { return !q; })) return null;  // 問題が入れ替わっていたら破棄
    return { set: d.set, limit: d.limit || 0, list: list, i: d.i, correct: d.correct || 0, answers: d.answers || [], retry: typeof d.retry === "number" ? d.retry : -1 };
  } catch (e) { return null; }
}
function applySetButtons(key) {
  document.querySelectorAll(".set").forEach(function (o) {
    o.setAttribute("aria-pressed", String(o.dataset.set === key));
    if (o.dataset.set === key && o.dataset.grp) showGroup(o.dataset.grp);
  });
}
function showResume(n, total) {
  const host = document.getElementById("resumeHost");
  host.innerHTML = '<div class="resume">前回の続き（<b>' + (n + 1) + ' / ' + total +
    '問目</b>）から再開しました<button id="restart">最初から解き直す</button></div>';
  host.querySelector("#restart").addEventListener("click", function () {
    i = 0; correct = 0; log.length = 0; RESULT_SAVED = false; PARTIAL = false; answers.length = 0;
    clearSession(); host.innerHTML = ""; render();
  });
}

/* ---------- 出題範囲の切替 ---------- */

const SETS = {};
SUBJECT.sets.forEach(function (d) { SETS[d.key] = SUBJECT_DATA[d.data]; });
SETS.imported = [];
// 同じ問題が複数のセットに入る（二次の「優先A」と「国の計画」など）ので、問題文で重複を除く
function uniqQ(list) { const seen = {}; return list.filter(function (q) { if (seen[q.q]) return false; seen[q.q] = 1; return true; }); }
function baseAll() {
  return uniqQ([].concat.apply([], SUBJECT.sets.map(function (d) { return SETS[d.key]; })));
}
SETS.all = baseAll();
/* 全部入りでは専門・基礎・適性の大項目で絞ってからセットを選ぶ */
const GROUPS = [];
SUBJECT.sets.forEach(function (d) { if (d.group && GROUPS.indexOf(d.group) < 0) GROUPS.push(d.group); });
const GROUPED = GROUPS.length > 1;
const GROUP_KEY = "gq_" + (SUBJECT.storagePrefix || "") + "homeGroup";
if (GROUPED) GROUPS.forEach(function (g) {
  const ds = SUBJECT.sets.filter(function (d) { return d.group === g; });
  if (ds.length < 2) return;
  SETS["grp:" + g] = uniqQ([].concat.apply([], ds.map(function (d) { return SETS[d.key]; })));
  SET_LABEL["grp:" + g] = g + " まとめて";
});
function showGroup(g) {
  if (!GROUPED) return;
  document.querySelectorAll(".grp").forEach(function (t) { t.setAttribute("aria-selected", String(t.dataset.grp === g)); });
  document.querySelectorAll(".set[data-grp]").forEach(function (b) { b.classList.toggle("offgrp", b.dataset.grp !== g); });
  try { localStorage.setItem(GROUP_KEY, g); } catch (e) {}
}
/* 集合ボタンは SUBJECT.sets から作る。問題数はデータから数える（HTMLに書いた数字は追加のたびに古くなるため） */
(function buildSetButtons() {
  const box = document.getElementById("setsBox");
  const multi = SUBJECT.sets.length > 1;
  function add(cls, key, text, attrs, grp) {
    const b = document.createElement("button");
    b.className = cls;
    b.dataset.set = key;
    if (grp) b.dataset.grp = grp;
    b.setAttribute("aria-pressed", String(key === DEFAULT_SET));
    b.textContent = text;
    Object.keys(attrs || {}).forEach(function (k) { b[k] = attrs[k]; });
    box.appendChild(b);
  }
  add("set auto", "auto", "おまかせ", { id: "autoBtn" });
  if (GROUPED) {
    const tabs = document.createElement("div");
    tabs.className = "grptabs";
    tabs.setAttribute("role", "tablist");
    GROUPS.forEach(function (g) {
      const t = document.createElement("button");
      t.className = "grp";
      t.dataset.grp = g;
      t.setAttribute("role", "tab");
      t.textContent = g;
      t.addEventListener("click", function () { showGroup(g); });
      tabs.appendChild(t);
    });
    box.appendChild(tabs);
  }
  SUBJECT.sets.forEach(function (d) {
    const n = SETS[d.key].length;
    // 複数セットのうち問題がまだ0件のもの（準備中の科目）はボタンを出さない
    add("set", d.key, d.label + " " + n + "問", { hidden: multi && n === 0 }, GROUPED ? d.group : "");
  });
  if (GROUPED) GROUPS.forEach(function (g) {
    if (SETS["grp:" + g]) add("set", "grp:" + g, g + " まとめて " + SETS["grp:" + g].length + "問", {}, g);
    add("set freq", "freq:" + g, "★ 頻出だけ", { hidden: true }, g);
    SETS["imp:" + g] = [];
    SET_LABEL["imp:" + g] = g + " 過去問";
    add("set impg", "imp:" + g, "過去問 0問", { hidden: true }, g);
    SETS["ox:" + g] = []; SET_LABEL["ox:" + g] = g + " 過去問の記述を○×で";
    add("set oxg", "ox:" + g, "○× 過去問の記述 0問", { hidden: true }, g);
    if (HAS_TOPICS) {
      SETS["imphot:" + g] = []; SET_LABEL["imphot:" + g] = g + " 過去問の頻出";
      add("set imprk", "imphot:" + g, "★ 過去問の頻出 0問", { hidden: true }, g);
      SETS["impdrop:" + g] = []; SET_LABEL["impdrop:" + g] = g + " 過去問の捨て候補";
      add("set imprk", "impdrop:" + g, "過去問の捨て候補 0問", { hidden: true }, g);
    }
  });
  else {
    if (multi) add("set", "all", (SUBJECT.allSetLabel || "まとめて") + " 全問");
    add("set freq", "freq:all", "★ 頻出だけ", { hidden: true });
  }
  add("set", "imported", "過去問 0問", { id: "impBtn", hidden: true });
  add("set weak", "weak", "苦手 0問", { id: "weakBtn" });
  add("set bm", "bm", "★ ブックマーク 0問", { id: "bmBtn" });
  if (GROUPED) {
    let g0 = null;
    try { g0 = localStorage.getItem(GROUP_KEY); } catch (e) {}
    const def = SUBJECT.sets.filter(function (d) { return d.key === DEFAULT_SET; })[0];
    showGroup(GROUPS.indexOf(g0) >= 0 ? g0 : (def && def.group) || GROUPS[0]);
  }
})();
document.querySelectorAll(".set").forEach(function (b) {
  b.addEventListener("click", function () {
    if (b.dataset.set === "auto") { startAuto(); return; }
    document.querySelectorAll(".set").forEach(function (o) { o.setAttribute("aria-pressed", String(o === b)); });
    const prevSet = CURRENT_SET;
    CURRENT_SET = b.dataset.set;
    if (!rebuild()) { CURRENT_SET = prevSet; return; }
  });
});



(function () {
  const cb = document.getElementById("incUnv");
  cb.checked = INCLUDE_UNVERIFIED;
  cb.addEventListener("change", function () {
    INCLUDE_UNVERIFIED = cb.checked;
    try { localStorage.setItem(SPFX + "inc_unverified", cb.checked ? "1" : "0"); } catch (e) {}
    updateUnvUI(); refreshWeakBtn();
    if (!AT_HOME) rebuild();
  });
})();

document.querySelectorAll(".lim").forEach(function (b) {
  b.addEventListener("click", function () {
    document.querySelectorAll(".lim").forEach(function (o) { o.setAttribute("aria-pressed", String(o === b)); });
    LIMIT = Number(b.dataset.lim);
    if (!AT_HOME) rebuild();   // ホームでは出題範囲を選んだときに始める
  });
});

/* ---------- 学習診断 ---------- */
/* ---------- 覚える理由：過去問の出題実績から自動で付ける ---------- */
/* 「頻出」は出題年が2年以上ある論点だけ。同じ年に2問出ただけのものは数えない */
function yearsOf(t) {
  const s = {};
  t.cites.forEach(function (c) { s[c.split("-")[0]] = 1; });
  return Object.keys(s).length;
}
/* 頻出テーマ（topics.js）を持たない科目では空のまま。過去問番号による「覚える理由」も付かない */
const TOPIC_LIST = HAS_TOPICS ? TOPICS : [];
const TOPIC_BY_CITE = {};
TOPIC_LIST.forEach(function (t) {
  if (yearsOf(t) < 2) return;
  t.cites.forEach(function (c) {
    if (!TOPIC_BY_CITE[c] || yearsOf(TOPIC_BY_CITE[c]) < yearsOf(t)) TOPIC_BY_CITE[c] = t;
  });
});
// 白書・統計の数値問題は解説に過去問番号を持たないので、分野名で毎年出る廃棄物テーマに結びつける
const WASTE_TOPIC = {};
TOPIC_LIST.forEach(function (t) {
  const m = SUBJECT.wasteTopics || {};
  Object.keys(m).forEach(function (f) { if (t.t === m[f]) WASTE_TOPIC[f] = t; });
});
const WHY_CACHE = new Map();
function whyOf(q) {
  if (WHY_CACHE.has(q)) return WHY_CACHE.get(q);
  const cs = ((q.n || "") + " " + (q.h || "")).match(/R[1-7]-Ⅲ-\d+/g) || [];
  let t = null;
  cs.forEach(function (c) {
    const x = TOPIC_BY_CITE[c];
    if (x && (!t || yearsOf(x) > yearsOf(t))) t = x;
  });
  if (!t && SUBJECT.wasteSet && SETS[SUBJECT.wasteSet] && SETS[SUBJECT.wasteSet].indexOf(q) >= 0 && WASTE_TOPIC[q.f]) t = WASTE_TOPIC[q.f];
  const jm = (q.n || "").match(/〔出題実績:\s*([^〕]*)〕/);
  const jis = jm ? jm[1].split("、").map(function (c) { return c.trim(); }).filter(function (c) { return /^R\d/.test(c); }) : [];
  // 論点単位の記録が薄い分野（適性など）は、分野としての出題年数で頻出を判定する（4年以上＝毎年の過半）
  const fy = (SUBJECT.fieldYears || {})[q.f] || [];
  const fieldHot = fy.length >= 4;
  // rank：出題の確かさで並べる順（頻出3回以上 > 2回 > 1回出た > 今年の予想 > 実績なし）
  let w;
  if (t) {
    const y = yearsOf(t);
    w = { tier: y >= 3 ? 3 : 2, rank: y >= 3 ? 5 : 4, years: y, topic: t, same: t.flag === "選択肢が同一", label: "過去7年で" + y + "回出題" };
  } else if (cs.length) {
    const uniq = cs.filter(function (c, k) { return cs.indexOf(c) === k; });
    w = { tier: 0, rank: 3, once: uniq, label: "" };
  } else if (jis.length || fieldHot) {
    const ys = {};
    jis.forEach(function (c) { ys[c.split(/\s+/)[0]] = 1; });
    const y = Object.keys(ys).length;
    if (y >= 2 && y >= fy.length) w = { tier: y >= 3 ? 3 : 2, rank: y >= 3 ? 5 : 4, years: y, topic: { cites: jis, note: "" }, same: false, label: "過去7年で" + y + "回出題" };
    else if (fieldHot) w = { tier: 3, rank: 5, years: fy.length, topic: { cites: fy, note: "分野としての出題年数です。この論点そのものが出たとは限りません。" + (jis.length ? "論点が近い過去問: " + jis.join("・") + "。" : "") }, same: false, label: "分野は過去7年で" + fy.length + "回出題" };
    else w = { tier: 0, rank: 3, once: jis, label: "" };
  } else if (SUBJECT.forecastField && q.f === SUBJECT.forecastField) {
    w = { tier: 1, rank: 2, label: "今年の新論点（出題実績なし・予想）" };
  } else {
    w = { tier: 0, rank: 1, label: "" };
  }
  WHY_CACHE.set(q, w);
  return w;
}
/* 「★ 頻出だけ」：過去7年で2年以上出た論点（適性は分野で4年以上）の問題だけを科目ごとに集める */
(function fillFreqSets() {
  document.querySelectorAll('.set[data-set^="freq:"]').forEach(function (b) {
    const g = b.dataset.set.slice(5);
    const base = g === "all" ? baseAll() : [].concat.apply([], SUBJECT.sets.filter(function (d) { return d.group === g; }).map(function (d) { return SETS[d.key]; }));
    const list = base.filter(function (q) { return whyOf(q).tier >= 2; });
    SETS[b.dataset.set] = list;
    SET_LABEL[b.dataset.set] = g === "all" ? "頻出だけ" : g + " 頻出だけ";
    b.textContent = "★ 頻出だけ " + list.length + "問";
    b.hidden = !list.length;
  });
})();
/* 取り込んだ専門の過去問の「重要度」。同じ論点が過去7年で何年出たか（topics.js）で4段階に分ける。
   本番の専門は35問から25問を選んで解くので、10問は捨ててよい。1回しか出ていない論点が「捨て候補」。
   ただし R6・R7 の単発は、繰り返すかを確かめる年数がまだ無いので「新しい論点」として分ける */
const PAST_RANKS = {
  A: { label: "最頻出", note: "同じ論点が過去7年で5回以上出ています。毎年のように出るので、必ず取る問題です。" },
  B: { label: "頻出", note: "同じ論点が過去7年で3〜4回出ています。2年に1回は出るので、覚えておく価値が高い問題です。" },
  C: { label: "ときどき", note: "同じ論点が過去7年で2回出ています。頻出を固めたあとに押さえる問題です。" },
  N: { label: "新しい論点", note: "最近の年度（R6・R7）に初めて出た論点です。繰り返し出るかはまだ分かりません。頻出を固めたあと、余力で押さえる問題です。" },
  D: { label: "捨て候補", note: "過去7年で1回しか出ていない論点です（出たあと2年以上、同じ論点は出ていません）。覚える優先度はいちばん低い問題です。本番の専門は35問から25問を選ぶので、10問は飛ばせます。飛ばすのはこの種の単発の問題からにします。ただし最近は単発の問題が年に15問前後あり、全部は飛ばせません。単発の問題でも、消去法で絞れるものは解きます。" }
};
function pastRank(q) {
  if (!HAS_TOPICS || !/^過去問 専門 R\d/.test(q.f || "")) return null;
  const w = whyOf(q);
  const y = w.tier >= 2 ? w.years : 1;
  const k = y >= 5 ? "A" : y >= 3 ? "B" : y === 2 ? "C" : /R[67]$/.test(q.f) ? "N" : "D";
  return { k: k, years: y, label: PAST_RANKS[k].label, note: PAST_RANKS[k].note };
}
/* 基礎の各群で、毎年同じ型が繰り返し出ている「狙い目」の過去問（第5群の科学史は年号の暗記が要るので入れない）。
   各群6問から3問を選ぶので、苦手な群でもこの型だけ取りにいけばよい。キーは問題番号（本文は持たない） */
const KISO_TYPES = {
  ud: { label: "ユニバーサルデザイン", note: "7原則（誰でも公平に使える・使い方の自由度が高い・簡単で直感的・必要な情報がすぐ分かる・うっかりミスが危険につながらない・体への負担が少ない・使いやすい大きさと空間）を押さえれば解ける型です。特定の人だけに向けた記述が誤りになりやすい問題です。" },
  rel: { label: "信頼度・稼働率の計算", note: "直列は信頼度のかけ算（0.9×0.8）、並列は 1−（壊れる確率のかけ算）（1−0.1×0.2）。稼働率＝MTBF÷（MTBF＋MTTR）。2/3多数決は「3個とも正常」と「ちょうど2個が正常」の確率を足します。故障の木（FTA）は故障の確率で計算し、ANDゲートは確率のかけ算（0.1×0.1）、ORゲートは 1−（起きない確率のかけ算）（1−0.9×0.9）です。" },
  lp: { label: "利益最大の生産計画", note: "原料などの制約を式にして、条件を満たす範囲の角（直線どうしの交点や軸との交点）で利益を計算し、最大のものを選ぶ型です。" },
  safe: { label: "安全率と期待損失", note: "期待損失＝損傷が起きる確率×損失額。安全率を上げると製造費は増え、損傷の確率は減ります。その合計が最小になる安全率を求める型で、R1とR4はほぼ同じ問題です。選択肢の値を式に入れて比べても解けます。" },
  pdca: { label: "PDCA・PERT", note: "PDCAは Plan→Do→Check→Act の順に回します。PERTは作業の前後関係を矢印でつなぎ、いちばん時間のかかる経路（クリティカルパス）が全体の工期を決めます。" },
  draw: { label: "製図法", note: "JISの製図の知識の型です。日本の機械製図は第三角法が基本、かくれ線は破線、中心線は細い一点鎖線、を押さえます。" },
  env: { label: "環境（気候変動・プラ・生物多様性・廃棄物・大気）", note: "第5群の前半2問は毎年、環境の問題です。専門科目の勉強がそのまま使えるので、第5群はまずここから取ります。" },
  risk: { label: "科学技術とリスク", note: "リスク評価（リスクの大きさを科学的に見積もる）とリスク管理（どう対処するかを決める）は別のもの、リスクコミュニケーションは関係者どうしの双方向の意見交換、を押さえれば常識で解ける型です。" },
  sec: { label: "情報セキュリティ", note: "毎年1〜2問出る型です。技術より常識で解ける問題が多く、「〜だけで十分」「〜すれば必ず安全」と言い切る選択肢を疑います。" },
  calc: { label: "伝送時間・容量の計算", note: "計算式が問題文に書いてあり、数字を入れるだけの型です。注意するのは単位の換算だけです（1バイト＝8ビット、k＝1000）。" },
  set: { label: "集合の要素数", note: "ベン図を描いて数える型です。A∪Bの要素数＝Aの数＋Bの数−A∩Bの数。直積の要素数は各集合の要素数のかけ算です。" },
  num: { label: "数値解析の精度・誤差", note: "知識の型で、毎年ほぼ同じ考え方が問われます。刻み（メッシュや時間刻み）を細かくする、高次の要素や公式を使う、は精度が上がる側です。" },
  grad: { label: "最急勾配・逆行列", note: "公式1つで解ける型です。最急勾配の大きさは √((∂f/∂x)²＋(∂f/∂y)²) に点の座標を入れます。逆行列は、元の行列と掛けて単位行列になる選択肢を選びます（選択肢を掛けて確かめれば解けます）。" },
  bar: { label: "棒の伸び・応力", note: "フックの法則の型です。応力＝力÷断面積、ひずみ＝応力÷縦弾性係数、伸び＝ひずみ×長さ。mm²とm²、kNとNの換算で間違えやすい問題です。" },
  spring: { label: "ばね・合成抵抗", note: "直列と並列の型です。ばねは並列で k1＋k2、直列で 1÷(1/k1＋1/k2)。抵抗は逆で、直列で R1＋R2、並列で 1÷(1/R1＋1/R2)。固有振動数は √(k/m) に比例します。合成抵抗はR5〜R7で、直列・並列だけでは解けない対称な回路が続きました。左右（上下）対称な回路では、同じ電位になる2点を結ぶ線に電流が流れないので、その線を消すと直列・並列に分けられます。通り道が多く短いほど抵抗は小さくなります。" },
  sho: { label: "ばねの伸びとエネルギー", note: "つり下げたばねは、質点が静止した時点ですでに mg/k だけ伸びています（重さ mg とばねの力 kx がつり合うため）。振動の最下点の伸びは「mg/k ＋ 振幅a」、ばねに蓄えられるエネルギーは (1/2)×k×（伸び）²。振幅aだけを伸びと考えるのがひっかけです。" },
  ox: { label: "酸化数・酸化還元", note: "酸化数の型です。化合物全体で0、酸素は−2、水素は＋1として、残りの原子の値を計算します。" },
  bio: { label: "DNA・アミノ酸・タンパク質", note: "第4群の後半2問は毎年バイオです。DNAは A と T、G と C が対になる、塩基3つで1つのアミノ酸を指定する、PCRは熱変性→アニーリング→伸長の繰り返し、を押さえれば解ける問題が多い型です。" }
};
const KISO_TARGET = {};
(function () {
  const m = {
    ud: ["R2 Ⅰ-1-1", "R3 Ⅰ-1-1", "R6 Ⅰ-1-1"],
    rel: ["R1 Ⅰ-1-3", "R3 Ⅰ-1-2", "R3 Ⅰ-1-4", "R2 Ⅰ-1-6", "R5 Ⅰ-1-4"],
    lp: ["R2 Ⅰ-1-4", "R6 Ⅰ-1-5"],
    safe: ["R1 Ⅰ-1-5", "R4 Ⅰ-1-4"],
    pdca: ["R1 Ⅰ-1-4", "R3 Ⅰ-1-3", "R7 Ⅰ-1-2"],
    draw: ["R2 Ⅰ-1-5", "R3 Ⅰ-1-6"],
    env: [].concat.apply([], ["R1", "R2", "R3", "R4", "R5", "R6", "R7"].map(function (y) { return [y + " Ⅰ-5-1", y + " Ⅰ-5-2"]; })),
    risk: ["R1 Ⅰ-5-6", "R4 Ⅰ-5-5"],
    sec: ["R1 Ⅰ-2-1", "R3 Ⅰ-2-1", "R4 Ⅰ-2-1", "R5 Ⅰ-2-1", "R2 Ⅰ-2-3", "R7 Ⅰ-2-4", "R6 Ⅰ-2-6"],
    calc: ["R1 Ⅰ-2-3", "R3 Ⅰ-2-3", "R7 Ⅰ-2-5"],
    set: ["R1 Ⅰ-2-6", "R4 Ⅰ-2-2", "R5 Ⅰ-2-6", "R7 Ⅰ-2-1"],
    num: ["R1 Ⅰ-3-3", "R2 Ⅰ-3-3", "R4 Ⅰ-3-3", "R5 Ⅰ-3-3"],
    grad: ["R2 Ⅰ-3-2", "R7 Ⅰ-3-2", "R5 Ⅰ-3-1", "R7 Ⅰ-3-1"],
    bar: ["R3 Ⅰ-3-4", "R5 Ⅰ-3-4", "R7 Ⅰ-3-4"],
    spring: ["R2 Ⅰ-3-5", "R6 Ⅰ-3-5", "R7 Ⅰ-3-5", "R5 Ⅰ-3-6", "R6 Ⅰ-3-6"],
    sho: ["R3 Ⅰ-3-5"],
    ox: ["R3 Ⅰ-4-2", "R4 Ⅰ-4-2", "R7 Ⅰ-4-1"],
    bio: [].concat.apply([], ["R1", "R2", "R3", "R4", "R5", "R6", "R7"].map(function (y) { return [y + " Ⅰ-4-5", y + " Ⅰ-4-6"]; }))
  };
  Object.keys(m).forEach(function (k) { m[k].forEach(function (id) { KISO_TARGET[id.replace(" ", " 基礎 ")] = k; }); });
})();
function kisoTarget(q) {
  if (!/^過去問 基礎 /.test(q.f || "")) return null;
  const id = ((q.q || "").match(/^【(R\d 基礎 Ⅰ-\d-\d)】/) || [])[1];
  const k = id && KISO_TARGET[id];
  return k ? KISO_TYPES[k] : null;
}
function whyChips(w, q) {
  const kt = q && kisoTarget(q);
  if (kt) return '<div class="whys"><span class="why prA">★ 狙い目：' + kt.label + '</span></div>';
  const r = q && pastRank(q);
  if (r) {
    return '<div class="whys"><span class="why pr' + r.k + '">' + (r.k === "D" ? "" : r.k === "N" ? "" : "★ ") + r.label +
      (r.k === "N" ? "（R6・R7で初出）" : "・7年で" + r.years + "回") + '</span>' +
      (w.same ? '<span class="why same">選択肢まで同じ再出題</span>' : '') + '</div>';
  }
  let s = "";
  if (w.tier >= 2) s += '<span class="why t' + w.tier + '">★ ' + w.label + '</span>';
  if (w.same) s += '<span class="why same">選択肢まで同じ再出題</span>';
  if (w.tier === 1) s += '<span class="why t1">' + w.label + '</span>';
  return s ? '<div class="whys">' + s + '</div>' : "";
}
function whyBox(q, w) {
  if (SUBJECT.noWhyBox) return "";   // 過去問の出題実績を持たない科目（SCR など）は「位置づけ」を出さない
  const kt = kisoTarget(q);
  if (kt) return '<div class="whybox prA"><span class="wh">狙い目：' + kt.label + '</span>' + kt.note + '</div>';
  const pr = pastRank(q);
  if (pr) {
    return '<div class="whybox pr' + pr.k + '"><span class="wh">重要度：' + pr.label + '</span>' + pr.note +
      (w.tier >= 2 ? '（' + w.topic.cites.join("・") + '）' : '') + '</div>';
  }
  let body;
  if (w.tier >= 2) {
    body = '過去7年で<b>' + w.years + '回</b>出題（' + w.topic.cites.join("・") + '）。' +
      (w.same ? '過去問では、<b>同じ内容の選択肢が並び順だけ変えて繰り返し出ています</b>。' : '') + w.topic.note;
  } else if (w.tier === 1) {
    // 予想の根拠が問題ごとに違うものは、データ側の y に理由を書く
    body = q.y || SUBJECT.forecastNote || "";
  } else {
    const head = w.once
      ? '過去問で<b>1回</b>出題（' + w.once.join("・") + '）。同じ論点が繰り返し出た記録はまだありません。'
      : 'この論点そのものの出題実績は確認できていません。';
    const wt = FIELD_WEIGHTS && FIELD_WEIGHTS[q.f];
    const fnote = (SUBJECT.fieldNotes || {})[q.f];
    body = head + (fnote
      ? fnote
      : (wt ? q.f + 'の分野全体では年' + wt + '問前後出ます。' : '') + '頻出論点を優先し、余力で押さえる問題です。');
  }
  return '<div class="whybox t' + (w.tier >= 2 ? 3 : w.tier) + '"><span class="wh">' +
    (w.tier >= 2 ? '★ 絶対に覚える理由' : w.tier === 1 ? '覚える理由（予想）' : 'この問題の位置づけ') + '</span>' + body + '</div>';
}

function fieldStats() {
  const m = {};
  const totalQ = SETS.all.length;
  SETS.all.forEach(function (q) {
    const h = histOf(q);
    if (!m[q.f]) m[q.f] = { n: 0, ok: 0, q: 0, done: 0 };
    m[q.f].q++;
    if (h) { m[q.f].n += h.n; m[q.f].ok += h.ok; m[q.f].done++; }
  });
  return Object.keys(m).map(function (f) {
    const d = m[f];
    const rate = d.n ? d.ok / d.n : null;
    // 年間出題数の設定がない科目は、収録に占める割合（0〜1）を重みにする
    const w = FIELD_WEIGHTS ? (FIELD_WEIGHTS[f] || 1) : d.q / totalQ;
    return { f: f, rate: rate, n: d.n, done: d.done, total: d.q, weight: w,
             loss: (rate === null || w === 0) ? null : w * (1 - rate) };
  }).sort(function (a, b) {
    if (a.loss === null && b.loss === null) return b.weight - a.weight;
    if (a.loss === null) return 1;
    if (b.loss === null) return -1;
    return b.loss - a.loss;
  });
}
function lossText(loss) { return FIELD_WEIGHTS ? loss.toFixed(1) : (loss * 100).toFixed(1); }
function weightText(r) {
  if (!FIELD_WEIGHTS) return '収録の ' + Math.round(r.weight * 100) + '%';
  return r.weight ? '本試験で年 ' + r.weight + '問前後' : '専門科目とは別の科目';
}
function renderDiagnosis() {
  const fs = fieldStats();
  const scored = fs.filter(function (r) { return r.loss !== null; });
  if (!scored.length) {
    return '<div class="diag"><h3>学習診断</h3><p class="note2">何問か解くと、分野ごとの正答率から' + (FIELD_WEIGHTS ? '「本番で何問落とす計算になるか」' : '「どの分野が全体の正答率を押し下げているか」') + 'を出します。</p></div>';
  }
  let rows = "";
  fs.forEach(function (r, idx) {
    const cls = r.loss === null ? "p3" : (idx === 0 ? "p1" : idx <= 2 ? "p2" : "p3");
    rows += '<div class="drow ' + cls + '">' +
      '<div class="dn">' + r.f + '</div>' +
      '<div class="dv">' + (r.rate === null ? '未着手' : Math.round(r.rate * 100) + '%') + '</div>' +
      '<div class="dloss">' + (r.loss === null ? '—' : '▲' + lossText(r.loss)) + '</div>' +
      '<div class="dsub">' + weightText(r) + ' ／ 収録 ' + r.total + '問中 ' + r.done + '問に解答' +
        (r.n ? '（延べ' + r.n + '回）' : '') + '</div>' +
    '</div>';
  });
  const top = scored.slice(0, 3);
  const totalLoss = scored.reduce(function (a, r) { return a + r.loss; }, 0);
  let rx = '<div class="rx"><b>いまの正答率のままなら、' + (FIELD_WEIGHTS && SUBJECT.diagLoss
    ? SUBJECT.diagLoss.replace("{n}", totalLoss.toFixed(1))
    : '全体の正答率は約' + Math.round((1 - totalLoss) * 100) + '%の見込み</b>') + '。効く順に並べるとこうなります。<ol>';
  top.forEach(function (r) {
    rx += '<li><b>' + r.f + '</b>（正答率' + Math.round(r.rate * 100) + '%・' + (FIELD_WEIGHTS ? '年' + r.weight + '問' : '収録の' + Math.round(r.weight * 100) + '%') + '）— ' +
      (r.rate < 0.5 ? '基礎から。用語の定義と数値をまず1周' :
       r.rate < 0.75 ? '取りこぼしを潰す段階。間違えた問題だけ回す' :
       '仕上がりつつある。維持で十分') + '</li>';
  });
  rx += '</ol></div>';
  return '<div class="diag"><h3>学習診断</h3>' +
    (FIELD_WEIGHTS
      ? '<p class="note2">▲は「本試験でその分野から落とす問題数の見込み」＝ 年間出題数 ×（1 − 正答率）。出題が多い分野ほど、同じ正答率でも損失が大きくなります。</p>'
      : '<p class="note2">▲は「その分野が全体の正答率を押し下げている分（％ポイント）」＝ 収録に占める割合 ×（1 − 正答率）。収録が多い分野ほど、同じ正答率でも影響が大きくなります。</p>') +
    rows + rx +
    '<div class="exp"><button class="btn ghost" id="copyDiag">診断結果をコピー</button>' +
    '<span class="msg" id="copyMsg"></span></div></div>';
}
function diagnosisText() {
  const fs = fieldStats(), L = lifetimeStats();
  let t = "【" + (SUBJECT.shareTitle || "技術士一次試験 学習状況") + "】\n";
  t += "累計 " + L.answers + "回解答／正答率 " + (L.answers ? Math.round(L.correct / L.answers * 100) : 0) + "%／苦手 " + weakList().length + "問\n\n";
  t += FIELD_WEIGHTS ? "分野別（正答率 / 本試験の年間出題数 / 落とす見込み）\n" : "分野別（正答率 / 収録に占める割合 / 全体を押し下げる分）\n";
  fs.forEach(function (r) {
    t += "- " + r.f + "：" + (r.rate === null ? "未着手" : Math.round(r.rate * 100) + "%") +
      " / " + (FIELD_WEIGHTS ? "年" + r.weight + "問" : Math.round(r.weight * 100) + "%") + " / " + (r.loss === null ? "—" : "▲" + lossText(r.loss)) +
      "（収録" + r.total + "問中" + r.done + "問に解答）\n";
  });
  const miss = SETS.all.filter(function (q) { const h = histOf(q); return h && h.last === 0; });
  if (miss.length) {
    t += "\n直近で間違えた問題（" + miss.length + "問）\n";
    miss.forEach(function (q) { t += "- [" + q.f + "] " + q.q.replace(/<br>/g, " ") + "\n"; });
  }
  t += "\n※このテキストをClaudeに貼ると、次に何をやるべきか分析してもらえます。";
  return t;
}


/* ---------- 学習データのバックアップ（機種変更・URL移行用） ---------- */
function exportStudyData() {
  const nh = Object.keys(HIST).length, nn = Object.keys(NOTES).length;
  if (!nh && !nn && !Object.keys(DRAFTS).length && !SLOG.length) return null;
  const d = { app: "gijutsushi-quiz", kind: "study-data", v: 1,
              exported: new Date().toISOString(), history: HIST, notes: NOTES, mocks: MOCKS, daily: DAILY, examDay: ymd(EXAM_DAY),
              drafts: DRAFTS, studylog: SLOG };
  const t = new Date();
  const pad = function (x) { return String(x).padStart(2, "0"); };
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(d)], { type: "application/json" }));
  a.download = "gijutsushi-study-" + t.getFullYear() + pad(t.getMonth() + 1) + pad(t.getDate()) + ".json";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
  return { h: nh, n: nn };
}
function mergeStudyData(d) {
  if (!d || d.app !== "gijutsushi-quiz" || d.kind !== "study-data" ||
      !d.history || typeof d.history !== "object" || !d.notes || typeof d.notes !== "object") {
    return { err: "このアプリの学習データのファイルではありません" };
  }
  let h = 0, n = 0;
  Object.keys(d.history).forEach(function (k) {
    const r = d.history[k];
    if (!r || typeof r.n !== "number" || typeof r.ok !== "number" || r.n < 1 || r.ok < 0 || r.ok > r.n) return;
    const cur = HIST[k];
    // 合算すると同じファイルを2回読んだとき回数が倍になるので、解答回数の多い方を残す
    if (!cur || r.n > cur.n) {
      HIST[k] = { n: r.n, ok: r.ok, last: (r.last === 0 || r.last === 1) ? r.last : null };
      if (typeof r.st === "number" && r.st >= 0) HIST[k].st = r.st;
      if (typeof r.ts === "number") HIST[k].ts = r.ts;
      if (typeof r.due === "number") HIST[k].due = r.due;
      h++;
    }
  });
  Object.keys(d.notes).forEach(function (k) {
    const r = d.notes[k];
    if (!r || typeof r !== "object") return;
    const memo = typeof r.memo === "string" ? r.memo : "";
    const bm = r.bm === true;
    if (!memo && !bm) return;
    const t = typeof r.t === "number" ? r.t : 0;
    const cur = NOTES[k];
    if (!cur || t > (cur.t || 0)) { NOTES[k] = { bm: bm, memo: memo, t: t || Date.now() }; n++; }
  });
  // 過去問を通しで解いた記録：同じ回（解いた日時が同じ）は1回だけ入れる
  if (d.mocks && typeof d.mocks === "object") {
    Object.keys(d.mocks).forEach(function (k) {
      if (!Array.isArray(d.mocks[k])) return;
      const cur = MOCKS[k] = MOCKS[k] || [];
      d.mocks[k].forEach(function (r) {
        if (!r || typeof r.t !== "number" || typeof r.got !== "number" || typeof r.of !== "number") return;
        if (cur.some(function (x) { return x.t === r.t; })) return;
        cur.push({ t: r.t, got: r.got, of: r.of, pass: !!r.pass, n: r.n, all: !!r.all, wrong: Array.isArray(r.wrong) ? r.wrong.filter(function (x) { return typeof x === "string"; }) : undefined, skip: Array.isArray(r.skip) ? r.skip.filter(function (x) { return typeof x === "string"; }) : undefined, restored: !!r.restored });
      });
      cur.sort(function (a, b) { return a.t - b.t; });
    });
    try { localStorage.setItem(MKEY, JSON.stringify(MOCKS)); } catch (e) {}
  }
  // 日ごとの記録：同じ日・同じ分野は、解答数の多い方を残す（同じファイルを2回読んでも倍にならない）
  if (d.daily && typeof d.daily === "object") {
    Object.keys(d.daily).forEach(function (day) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !d.daily[day] || typeof d.daily[day] !== "object") return;
      Object.keys(d.daily[day]).forEach(function (c) {
        const r = d.daily[day][c];
        if (!Array.isArray(r) || typeof r[0] !== "number" || typeof r[1] !== "number" || r[1] > r[0]) return;
        DAILY[day] = DAILY[day] || {};
        if (!DAILY[day][c] || r[0] > DAILY[day][c][0]) DAILY[day][c] = [r[0], r[1]];
      });
    });
    saveDaily();
  }
  // 答案の下書き：あとから書いた方を残す／学習時間：記録した時刻（t）が同じものは1回だけ入れる
  if (d.drafts && typeof d.drafts === "object") {
    Object.keys(d.drafts).forEach(function (k) {
      const r = d.drafts[k]; if (!r || !Array.isArray(r.p) || typeof r.t !== "number") return;
      if (!DRAFTS[k] || r.t > (DRAFTS[k].t || 0)) DRAFTS[k] = { p: r.p.map(String), c: Array.isArray(r.c) ? r.c : [], t: r.t };
    });
    saveDrafts();
  }
  if (Array.isArray(d.studylog)) {
    d.studylog.forEach(function (r) {
      if (!r || typeof r.t !== "number" || typeof r.m !== "number" || !/^\d{4}-\d{2}-\d{2}$/.test(r.d)) return;
      if (SLOG.some(function (x) { return x.t === r.t; })) return;
      SLOG.push({ d: r.d, m: r.m, c: String(r.c || "その他"), t: r.t });
    });
    SLOG.sort(function (a, b) { return a.t - b.t; }); saveSlog();
  }
  saveHist(); saveNotes();
  migrateSR();   // 復習日を持たない古い形式のファイルにも復習日を付ける
  // 受験日はこの端末が既定日のままのときだけ取り込む（すでに変更済みの設定を上書きしないため）
  let examTaken = false;
  if (typeof d.examDay === "string" && ymd(EXAM_DAY) === ymd(EXAM_DAY_DEFAULT) && setExamDay(d.examDay)) {
    examTaken = true;
  }
  return { h: h, n: n, e: examTaken };
}
function renderBackup() {
  return '<div class="datamgr"><h3>学習データのバックアップ</h3>' +
    '<p>解答履歴・ブックマーク・メモは<b>この端末の、このURLにだけ</b>保存されています。' +
    '機種変更や、アプリのURLが変わる前に書き出し、新しい方で読み込んでください。</p>' +
    '<div class="imp">' +
      '<button class="impfile" id="expStudy" type="button">書き出す</button>' +
      '<label class="impfile ghost" for="impStudy">読み込む</label>' +
      '<input type="file" id="impStudy" accept="application/json,.json">' +
      '<span class="impmsg" id="studyMsg"></span>' +
    '</div>' +
    '<p class="privacy">同じ問題の記録が両方にあるときは、解答回数の多い方と、あとから書いたメモの方を残します。' +
    '同じファイルを2回読み込んでも回数は増えません。</p></div>';
}
function wireBackup(p) {
  function say(cls, text) {
    const m = document.getElementById("studyMsg");
    if (m) { m.className = "impmsg " + cls; m.textContent = text; }
  }
  const ex = p.querySelector("#expStudy");
  if (ex) ex.addEventListener("click", function () {
    const r = exportStudyData();
    if (!r) say("ng", "まだ保存された学習データがありません");
    else say("ok", "書き出しました（履歴 " + r.h + "問・ブックマーク/メモ " + r.n + "問）");
  });
  const f = p.querySelector("#impStudy");
  if (f) f.addEventListener("change", function () {
    const file = f.files && f.files[0];
    if (!file) return;
    const rd = new FileReader();
    rd.onload = function () {
      let d = null;
      try { d = JSON.parse(rd.result); } catch (e) { say("ng", "JSONとして読めませんでした"); return; }
      const res = mergeStudyData(d);
      if (res.err) { say("ng", res.err); return; }
      refreshWeakBtn();
      if (res.e) { renderCountdown(); if (AT_HOME) goHome(); }
      renderHistory();   // 画面を描き直してから結果を出す（先に出すと描き直しで消える）
      say("ok", "読み込みました（履歴 " + res.h + "問・ブックマーク/メモ " + res.n + "問を反映" + (res.e ? "・受験日も反映" : "") + "）");
    };
    rd.readAsText(file);
    f.value = "";
  });
}

function renderDataManager() {
  let items = "";
  Object.keys(READ_IMP).sort().forEach(function (k) {
    items += '<div class="impitem"><span>' + READ_IMP[k].label + '（答案を読む）</span><span class="n2">' +
      (READ_IMP[k].items || []).length + '問</span><button data-rdel="' + k + '">削除</button></div>';
  });
  Object.keys(IMPORTED).sort().forEach(function (k) {
    const d = IMPORTED[k];
    items += '<div class="impitem"><span>' + d.label + '</span><span class="n2">' +
      (d.questions ? d.questions.length : 0) + '問</span>' +
      '<button data-del="' + k + '">削除</button></div>';
  });
  return '<div class="datamgr"><h3>過去問データの読み込み</h3>' +
    '<p>過去問の本文は<b>この端末の中だけ</b>に保存されます。' +
    'アプリを置いているGitHubには問題文を一切含めていないため、' +
    '読み込みは端末ごとに1回だけ必要です。</p>' +
    '<div class="imp">' +
      '<label class="impfile" for="impFile">JSONファイルを選ぶ</label>' +
      '<input type="file" id="impFile" accept="application/json,.json">' +
      '<span class="impmsg" id="impMsg"></span>' +
    '</div>' +
    (items ? '<div style="margin-top:1rem">' + items + '</div>' : '') +
    '<p class="privacy">保存先はブラウザのローカル領域です。他人には見えません。' +
    'ブラウザのデータを消すと再読み込みが必要になります。</p></div>';
}
function wireDataManager(p) {
  p.querySelectorAll("[data-rdel]").forEach(function (b) {
    b.addEventListener("click", function () {
      if (!confirm(READ_IMP[b.dataset.rdel].label + " を削除します。よろしいですか。")) return;
      delete READ_IMP[b.dataset.rdel];
      try { localStorage.setItem(RIKEY, JSON.stringify(READ_IMP)); } catch (e) {}
      renderHistory();
    });
  });
  const f = p.querySelector("#impFile");
  const msg = p.querySelector("#impMsg");
  if (f) f.addEventListener("change", function () {
    const file = f.files && f.files[0];
    if (!file) return;
    const r = new FileReader();
    r.onload = function () {
      let d = null;
      try { d = JSON.parse(r.result); } catch (e) {
        msg.className = "impmsg ng"; msg.textContent = "JSONとして読めませんでした"; return;
      }
      // 「答案を読む」用のファイル（過去問の問題文・解答例・ガイド）をこちらで選んでも、同じように読み込む
      if (d && d.type === "reading") {
        const e2 = validateReadImport(d);
        if (e2) { msg.className = "impmsg ng"; msg.textContent = e2; return; }
        const e3 = saveReadImport(d);
        if (e3) { msg.className = "impmsg ng"; msg.textContent = e3; return; }
        renderHistory();
        const m3 = document.getElementById("impMsg");
        if (m3) { m3.className = "impmsg ok"; m3.textContent = d.label + " を " + d.items.length + "問 読み込みました（「答案を読む」タブに出ます）"; }
        return;
      }
      const err = validateImport(d) || applyImport(d);
      if (err) { msg.className = "impmsg ng"; msg.textContent = err; return; }
      renderHistory();   // 描き直しで古いメッセージ欄は消えるので、新しい方に出す
      const m2 = document.getElementById("impMsg");
      if (m2) { m2.className = "impmsg ok"; m2.textContent = d.label + " を " + d.questions.length + "問 読み込みました"; }
    };
    r.readAsText(file);
  });
  p.querySelectorAll("[data-del]").forEach(function (b) {
    b.addEventListener("click", function () {
      if (!confirm(IMPORTED[b.dataset.del].label + " を削除します。よろしいですか。")) return;
      delete IMPORTED[b.dataset.del];
      saveImported(); refreshImportedSet(); renderHistory();
    });
  });
}

/* ---------- 履歴タブ ---------- */
let HFILTER = "miss";
/* 科目・セットごとの取り組み状況。正答率は「解いた問題のうち、直近の解答が正解の割合」（累計だと最初の失点を引きずるため） */
function segTableHtml() {
  const weakSet = new Set(weakList());
  function row(label, list, head) {
    const ans = list.filter(function (q) { return histOf(q); });
    const ok = ans.filter(function (q) { return histOf(q).last === 1; }).length;
    const rate = ans.length ? Math.round(ok / ans.length * 100) : null;
    const done = list.length ? Math.round(ans.length / list.length * 100) : 0;
    const w = list.filter(function (q) { return weakSet.has(q); }).length;
    const rc = rate === null ? "" : rate >= 70 ? " good" : rate < 50 ? " bad" : "";
    return '<tr class="' + (head ? "gh" : "") + '"><td>' + label + '</td>' +
      '<td>' + ans.length + '/' + list.length + '<span class="segbar"><i style="width:' + done + '%"></i></span></td>' +
      '<td class="rate' + rc + '">' + (rate === null ? "—" : rate + "%") + '</td>' +
      '<td>' + (w || "") + '</td></tr>';
  }
  let rows = "", fields = "";
  SEG_FIELDS = []; SEG_MOCK = [];
  (GROUPED ? GROUPS : [null]).forEach(function (g) {
    const sets = SUBJECT.sets.filter(function (d) { return !g || d.group === g; });
    const all = [].concat.apply([], sets.map(function (d) { return SETS[d.key]; }));
    function withRun(html, list) {
      const k = SEG_FIELDS.push(list) - 1;
      return html.replace("</tr>", '<td><button class="segrun" data-seg="' + k + '">解く</button></td></tr>');
    }
    if (g) rows += withRun(row(g, all, true), all);
    sets.forEach(function (d) { rows += withRun(row(d.label, SETS[d.key], false), SETS[d.key]); });
    // 分野（f）ごと：手をつけていない割合が大きい順、同じなら正答率が低い順
    const byF = {};
    all.forEach(function (q) { (byF[q.f] = byF[q.f] || []).push(q); });
    const fl = Object.keys(byF).map(function (f) {
      const list = byF[f];
      const ans = list.filter(function (q) { return histOf(q); });
      const ok = ans.filter(function (q) { return histOf(q).last === 1; }).length;
      return { f: f, list: list, un: 1 - ans.length / list.length, rate: ans.length ? ok / ans.length : -1 };
    }).sort(function (a, b) { return (b.un - a.un) || (a.rate - b.rate); });
    let fr = "";
    fl.forEach(function (x) {
      const k = SEG_FIELDS.push(x.list) - 1;
      fr += row(x.f.replace(/^(基礎|適性):/, ""), x.list, false).replace("</tr>", '<td><button class="segrun" data-seg="' + k + '">解く</button></td></tr>');
    });
    const nUn = fl.filter(function (x) { return x.un === 1; }).length;
    const nLow = fl.filter(function (x) { return x.rate >= 0 && x.rate < 0.5; }).length;
    const gk = g || "all";
    fields += '<details class="segf" data-g="' + gk + '"' + (SEGF_OPEN[gk] ? " open" : "") + '><summary>' + (g ? g + "の" : "") + '分野別　<span class="segsum">' + fl.length + '分野中 手つかず' + nUn + '・50%未満' + nLow + '</span></summary>' +
      '<table class="seg"><thead><tr><th></th><th>着手</th><th>正答率</th><th>苦手</th><th></th></tr></thead><tbody>' + fr + '</tbody></table></details>';
  });
  // 取り込んだ本番の過去問：年度ごとに問題番号順で通しで解く（模試用）
  let mock = "";
  const imp = importedQuestions();
  if (imp.length) {
    const byY = {};
    imp.forEach(function (q) { (byY[q.f] = byY[q.f] || []).push(q); });
    const order = { "専門": 0, "基礎": 1, "適性": 2 };
    const keys = Object.keys(byY).sort(function (a, b) {
      const pa = a.split(" "), pb = b.split(" ");
      return ((pa[1] in order ? order[pa[1]] : 9) - (pb[1] in order ? order[pb[1]] : 9)) || (parseInt((pb[2] || "").replace(/\D/g, ""), 10) - parseInt((pa[2] || "").replace(/\D/g, ""), 10));
    });
    function numKey(q) { const m = (q.q.match(/^【[^】]*】/) || [""])[0].match(/\d+/g) || []; return m.slice(1).map(function (x) { return ("000" + x).slice(-3); }).join("-"); }
    let mr = "";
    const allRec = [], sortedBy = {};
    keys.forEach(function (k) {
      const list = byY[k].slice().sort(function (a, b) { return numKey(a) < numKey(b) ? -1 : numKey(a) > numKey(b) ? 1 : 0; });
      const idx = SEG_MOCK.push(list) - 1;
      sortedBy[k] = list;
      // 点数は「通しで解く」で最後まで解いた回の記録だけから出す（おまかせ・復習で同じ問題を解いた分は入れない）
      const rec = MOCKS[k] || [], last = rec[rec.length - 1];
      const pc = last && !last.over ? Math.round(last.got / last.of * 100) : null;
      mr += '<tr><td>' + k.replace(/^過去問 /, "") + '</td>' +
        '<td>' + (!last ? "—" : last.over ? "超過" : last.got + '/' + last.of) + '</td>' +
        '<td class="rate' + (last ? (last.pass ? " good" : " bad") : "") + '">' + (pc === null ? "—" : pc + "%") + '</td>' +
        '<td>' + (rec.length || "") + '</td>' +
        '<td><button class="segrun mock" data-mock="' + idx + '">通しで解く</button></td></tr>';
      rec.forEach(function (x) { allRec.push({ k: k, x: x }); });
    });
    allRec.sort(function (a, b) { return b.x.t - a.x.t; });
    const recHtml = allRec.length ? '<details class="segf mockrec"' + (SEGF_OPEN.mockrec ? " open" : "") + ' data-g="mockrec"><summary>通しで解いた記録　<span class="segsum">' + allRec.length + '回</span></summary><table class="seg"><thead><tr><th>日付</th><th></th><th>点数</th><th>合否</th><th></th></tr></thead><tbody>' +
      allRec.map(function (r) {
        const d = new Date(r.x.t);
        // その回に間違えた問題だけを、あとから解き直せるボタン（記録を始めた後の回だけ）
        // 選ばなかった問題（r.x.skip）も一緒に解き直す。問題番号の順に並べる
        const ws = new Set((r.x.wrong || []).concat(r.x.skip || []));
        const nw = (r.x.wrong || []).length, ns = (r.x.skip || []).length;
        const wl = (sortedBy[r.k] || []).filter(function (q) { return ws.has((q.q.match(/^【[^】]*】/) || [""])[0]); });
        const wbtn = wl.length ? '<button class="segrun mock" data-mock="' + (SEG_MOCK.push(wl) - 1) + '">' +
          (ns ? '間違い' + nw + '・選ばず' + ns : '間違えた' + wl.length + '問') + '</button>' : '';
        return '<tr><td>' + (d.getMonth() + 1) + '/' + d.getDate() + '</td><td>' + r.k.replace(/^過去問 /, "") + '</td><td>' + (r.x.over ? '規定数超過<span class="mocksel">（' + r.x.n + '問解答・' + r.x.ok + '問正解）</span>' : r.x.got + '/' + r.x.of + (r.x.restored ? '<span class="mocksel">（復元）</span>' : r.x.all ? "" : '<span class="mocksel">（' + r.x.n + '問選択）</span>')) + '</td><td class="rate ' + (r.x.pass ? "good" : "bad") + '">' + (r.x.over ? "超過" : r.x.pass ? "合格" : "不合格") + '</td><td>' + wbtn + '</td></tr>';
      }).join("") + '</tbody></table></details>' : "";
    mock = '<h3 class="segh">本番の過去問（取り込んだ分）</h3>' +
      '<table class="seg"><thead><tr><th></th><th>最新の点</th><th>得点率</th><th>回数</th><th></th></tr></thead><tbody>' + mr + '</tbody></table>' +
      '<p class="segnote">点数は「通しで解く」で最後まで解いた回だけの記録です（本番の採点どおり：専門25点・基礎15点・適性15点、50%以上で合格。緑＝合格・赤＝不合格）。おまかせや復習で同じ問題を解いても変わりません。</p>' + recHtml +
      '<p class="segnote">「通しで解く」は問題番号の順に全問出します（模試用・選択肢も原本の順）。本番の時間の目安：基礎・適性 各1時間、専門 2時間。</p>';
  }
  return '<h3 class="segh">科目・セットごとの取り組み</h3>' +
    '<table class="seg"><thead><tr><th></th><th>着手</th><th>正答率</th><th>苦手</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<p class="segnote">正答率＝解いた問題のうち直近の解答が正解の割合。緑は70%以上（アプリの目標）、赤は50%未満。</p>' +
    fields +
    '<p class="segnote">「解く」はその科目・セット・分野だけで出題します（まだ解いていない問題と苦手を優先）。</p>' + mock;
}
let SEG_MOCK = [];
let SEG_FIELDS = [];
const SEGF_OPEN = {};
let HLIST_OPEN = false;
function renderHistory() {
  const p = document.getElementById("pane-hist");
  const all = SETS.all;
  const L = lifetimeStats();
  const answered = all.filter(function (q) { return histOf(q); });
  const weak = weakList();

  let list = all.map(function (q) { return { q: q, h: histOf(q) }; });
  if (HFILTER === "miss") list = list.filter(function (r) { return r.h && (r.h.last === 0 || r.h.ok / r.h.n < 0.6); });
  else if (HFILTER === "none") list = list.filter(function (r) { return !r.h; });
  else if (HFILTER === "bm") list = list.filter(function (r) { return isBookmarked(r.q); });
  else if (HFILTER === "memo") list = list.filter(function (r) { return !!memoOf(r.q); });
  const nBm = all.filter(isBookmarked).length;
  const nMemo = all.filter(function (q) { return !!memoOf(q); }).length;
  // 正答率が低い順、未回答は末尾
  list.sort(function (a, b) {
    if (!a.h && !b.h) return 0;
    if (!a.h) return 1;
    if (!b.h) return -1;
    return (a.h.ok / a.h.n) - (b.h.ok / b.h.n);
  });

  let rows = "";
  list.forEach(function (r) {
    const h = r.h;
    const cls = !h ? "none" : (h.last === 0 ? "miss" : "");
    const pct = h ? Math.round(h.ok / h.n * 100) : 0;
    const bad = h && pct < 60 ? " bad" : "";
    rows += '<div class="hrow ' + cls + '">' +
      '<div><div class="hf">' + (isBookmarked(r.q) ? '<span class="bmk" aria-label="ブックマーク">★</span>' : '') +
        r.q.f + '</div><div class="hq"></div></div>' +
      '<div class="hn">' + (h ? '<b>' + h.ok + '</b> / ' + h.n + '　' + pct + '%' : '未回答') +
        (h ? '<span class="hbar' + bad + '"><i style="width:' + pct + '%"></i></span>' : '') + '</div>' +
      '</div>';
  });

  p.innerHTML =
    '<div class="hsum">' +
      '<div>累計解答<b>' + L.answers + '</b></div>' +
      '<div>累計正答率<b>' + (L.answers ? Math.round(L.correct / L.answers * 100) + '%' : '—') + '</b></div>' +
      '<div>着手<b>' + answered.length + ' / ' + all.length + '</b></div>' +
      '<div class="warn">苦手<b>' + weak.length + '</b></div>' +
    '</div>' +
    dailyHtml() + segTableHtml() +
    '<details class="hlist"' + (HLIST_OPEN ? " open" : "") + '><summary>問題ごとの一覧を見る（間違えた問題・未回答・ブックマーク）</summary>' +
    '<div class="filters">' +
      '<button class="flt" data-f="miss" aria-pressed="' + (HFILTER === "miss") + '">間違えた問題</button>' +
      '<button class="flt" data-f="all" aria-pressed="' + (HFILTER === "all") + '">すべて</button>' +
      '<button class="flt" data-f="none" aria-pressed="' + (HFILTER === "none") + '">未回答</button>' +
      '<button class="flt" data-f="bm" aria-pressed="' + (HFILTER === "bm") + '">★ ブックマーク ' + nBm + '</button>' +
      '<button class="flt" data-f="memo" aria-pressed="' + (HFILTER === "memo") + '">メモあり ' + nMemo + '</button>' +
    '</div>' +
    (list.length
      ? '<div class="hact"><button class="btn" id="solveThese">この ' + list.length + '問を解く</button>' +
        (L.answers ? '<button class="reset" id="resetHist2">履歴をリセット</button>' : '') + '</div>' + rows
      : '<p class="empty">' + (HFILTER === "miss"
          ? "間違えた問題はありません。まだ解いていない場合は「未回答」から始めてください。"
          : HFILTER === "none" ? "すべての問題に一度は解答済みです。"
          : HFILTER === "bm" ? "ブックマークした問題はありません。クイズ画面で問題の右上の「☆ ブックマーク」を押すと、ここに集まります。"
          : HFILTER === "memo" ? "メモを書いた問題はありません。クイズ画面で問題の右上の「メモ」から書けます。"
          : "履歴がありません。") + '</p>')
    + '</details>'
    + renderDiagnosis() + renderBackup() + renderDataManager();

  // 問題文・メモは利用者の入力を含むので textContent で入れる
  p.querySelectorAll(".hrow").forEach(function (row, idx) {
    const r = list[idx];
    if (!r) return;
    row.querySelector(".hq").textContent = r.q.q.replace(/<br>/g, "\n");
    const m = memoOf(r.q);
    if (m) {
      const d = document.createElement("div");
      d.className = "hmemo";
      d.textContent = m;
      row.appendChild(d);
    }
  });

  p.querySelectorAll(".flt").forEach(function (b) {
    b.addEventListener("click", function () { HFILTER = b.dataset.f; HLIST_OPEN = true; renderHistory(); });
  });
  const hl = p.querySelector(".hlist");
  if (hl) hl.addEventListener("toggle", function () { HLIST_OPEN = hl.open; });
  p.querySelectorAll(".segf").forEach(function (d) {
    d.addEventListener("toggle", function () { SEGF_OPEN[d.dataset.g] = d.open; });
  });
  p.querySelectorAll(".segrun.mock").forEach(function (b) {
    b.addEventListener("click", function () {
      const list = SEG_MOCK[Number(b.dataset.mock)];
      if (!list || !list.length) return;
      Q.length = 0; RETRY_FROM = -1; list.forEach(function (q) { Q.push(q); });
      CUSTOM_LIST = list.slice(); CURRENT_SET = "custom";
      i = 0; correct = 0; log.length = 0; RESULT_SAVED = false; PARTIAL = false; answers.length = 0;
      document.querySelectorAll(".set").forEach(function (o) { o.setAttribute("aria-pressed", "false"); });
      selectTab("quiz");
      FROM_HIST = true;
      const pi = document.getElementById("pickinfo");
      if (pi) pi.textContent = "";
      saveSession(); render();
    });
  });
  p.querySelectorAll(".segrun:not(.mock)").forEach(function (b) {
    b.addEventListener("click", function () {
      const list = SEG_FIELDS[Number(b.dataset.seg)];
      if (!list || !list.length) return;
      CUSTOM_LIST = list.slice();
      CURRENT_SET = "custom";
      document.querySelectorAll(".set").forEach(function (o) { o.setAttribute("aria-pressed", "false"); });
      selectTab("quiz");
      FROM_HIST = true;
      rebuild();
    });
  });
  const st = p.querySelector("#solveThese");
  if (st) st.addEventListener("click", function () {
    CUSTOM_LIST = list.map(function (r) { return r.q; });
    CURRENT_SET = "custom";
    document.querySelectorAll(".set").forEach(function (o) { o.setAttribute("aria-pressed", "false"); });
    selectTab("quiz");
    FROM_HIST = true;
    rebuild();
  });
  wireBackup(p);
  wireDataManager(p);
  const cd = p.querySelector("#copyDiag");
  if (cd) cd.addEventListener("click", function () {
    const txt = diagnosisText();
    const msg = p.querySelector("#copyMsg");
    function done() { msg.textContent = "コピーしました。Claudeに貼れます"; setTimeout(function () { msg.textContent = ""; }, 4000); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(done, function () { fallback(); });
    } else { fallback(); }
    function fallback() {
      const ta = document.createElement("textarea");
      ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); } catch (e) { msg.textContent = "コピーできませんでした"; }
      document.body.removeChild(ta);
    }
  });
  const rh2 = p.querySelector("#resetHist2");
  if (rh2) rh2.addEventListener("click", function () {
    if (!confirm("これまでの解答履歴をすべて削除します。よろしいですか。")) return;
    HIST = {}; saveHist(); DAILY = {}; saveDaily(); refreshWeakBtn(); renderHistory();
  });
}

/* ---------- 頻出テーマ ---------- */
const YEARS = ["R1","R2","R3","R4","R5","R6","R7"];
function renderTopics() {
  const p = document.getElementById("pane-topics");
  if (p.dataset.done) return;
  const TP = SUBJECT.topicsPane;

  let stats = '<div class="scroll"><table class="stats"><thead><tr><th>出典・分野</th>' +
    YEARS.map(y => '<th>' + y + '</th>').join('') + '<th>7年計</th><th>比率</th></tr></thead><tbody>';
  FIELD_STATS.forEach(f => {
    const hi = TP.highlight.indexOf(f.name) >= 0 ? ' class="hi"' : '';
    stats += '<tr' + hi + '><td><span class="nm">' + f.name + '</span><span class="sb">' + f.sub + '</span></td>' +
      f.y.map(v => '<td>' + v + '</td>').join('') +
      '<td><b>' + f.total + '</b></td><td>' + Math.round(f.total / TP.total * 100) + '%</td></tr>';
  });
  stats += '</tbody></table></div>';

  let list = '';
  TOPIC_LIST.forEach(t => {
    list += '<div class="topic">' +
      '<div class="cnt">' + t.n + '<small>回</small></div>' +
      '<div class="ti">' + t.t + '</div>' +
      '<div class="meta"><span class="f">' + t.f + '</span>　' + t.cites.join('・') +
      (t.flag ? '　<span class="flag">' + t.flag + '</span>' : '') + '</div>' +
      '<div class="nt">' + t.note + '</div>' +
    '</div>';
  });

  p.innerHTML =
    '<p class="lede">' + TP.lede + '</p>' +
    stats +
    '<p class="lede">' + TP.passNote + '</p>' +
    '<h2 style="font-family:\'Hiragino Mincho ProN\',\'Yu Mincho\',serif;font-size:1.05rem;margin:1.6rem 0 .2rem">' + TP.listHead + '</h2>' +
    '<p class="lede" style="margin-top:.2rem">' + TP.listLede + '</p>' +
    list +
    '<div class="foot">' + TP.foot + '</div>';
  p.dataset.done = "1";
}

/* ---------- 答案を書く・学習時間（二次） ---------- */
/* 答案は小問ごとに書き、原稿用紙（24字×25行＝1枚）に換算した行数・枚数を出す。下書きは端末に自動保存。
   「添削を頼む」で、設問・骨子・答案・その問題の公式評価項目（令和5年改訂コンピテンシー）をまとめてコピーし、Claudeに貼る */
const DRKEY = SPFX + "draft_v1", SLKEY = SPFX + "studylog_v1", STKEY = SPFX + "studytimer_v1";
function loadJSON(k, def) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? def : v; } catch (e) { return def; } }
let DRAFTS = loadJSON(DRKEY, {});
let SLOG = loadJSON(SLKEY, []);
function saveDrafts() { try { localStorage.setItem(DRKEY, JSON.stringify(DRAFTS)); } catch (e) {} }
function saveSlog() { try { localStorage.setItem(SLKEY, JSON.stringify(SLOG)); } catch (e) {} }
function escH(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
function htmlToText(h) {
  const t = document.createElement("textarea");
  t.innerHTML = String(h || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, "");
  return t.value.replace(/\n{3,}/g, "\n\n").trim();
}
// 本番の答案用紙の枚数（受験申込み案内）：必須Ⅰ3枚・Ⅱ-1 1枚・Ⅱ-2 2枚・Ⅲ3枚（1枚＝24字×25行）
const SHEETS = { "必須Ⅰ": 3, "選択Ⅱ-1": 1, "選択Ⅱ-2": 2, "選択Ⅲ": 3 };
// 行数は段落ごとに24字で折り返して数える（改行すると行の残りは空白になるので、字数÷24より多くなる）
function genkou(t) {
  if (!t) return { chars: 0, rows: 0 };
  let chars = 0, rows = 0;
  String(t).split("\n").forEach(function (p) { const n = Array.from(p).length; chars += n; rows += Math.max(1, Math.ceil(n / 24)); });
  return { chars: chars, rows: rows };
}
function subCount(q) {
  const seen = {};
  (htmlToText(q).match(/[（(]\s*[1-4１-４]\s*[)）]/g) || []).forEach(function (m) { seen[m.replace(/[^1-4１-４]/g, "").replace(/[１-４]/, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xFEE0); })] = 1; });
  return Math.max(1, Object.keys(seen).length);
}
// 評価項目と見るところ（career-master/gijutsushi-nijishi-rubric.md の要約。定義は受験申込み案内 p.11〜12）
const RUBRIC = {
  "専門的学識": ["法律名・計画名・制度名を正確に書いているか", "数字（目標年・削減率など）は一次情報で確かめられるものか", "用語の定義を1文で言えているか（Ⅱ-1）"],
  "問題解決": ["観点を明記して課題を抽出し、観点が重なっていないか", "最重要の課題を選んだ理由を書いているか", "解決策が複数あり、それぞれ課題の要因に対応しているか", "相反する要求（例：コストと削減効果）に触れているか"],
  "評価": ["解決策を実行して生じる懸念事項（新たなリスク）と対応策を書いているか", "波及効果を具体的に書いているか"],
  "技術者倫理": ["倫理と社会の持続可能性の両方の観点に答えているか", "一般論で終わらず、この業務で何を優先し何を確認するかまで書いているか"],
  "マネジメント": ["業務の手順を順番に書いているか", "各手順の留意点・工夫点を書いているか", "体制・人員・期間・費用のどれかに具体的に触れているか"],
  "リーダーシップ": ["関係者を具体的に挙げているか（自治体の担当課・住民・事業者・有識者など）", "誰と何を調整し、利害がぶつかる点はどこかを書いているか"],
  "コミュニケーション": ["設問の番号と答案の見出しが一対一で対応しているか", "1文が長すぎないか（目安60字以内）。結論から書いているか", "指定枚数を埋めているか（各枚の8割以上が目安）"]
};
const RUBRIC_BY = {
  "必須Ⅰ": ["専門的学識", "問題解決", "評価", "技術者倫理", "コミュニケーション"],
  "選択Ⅱ-1": ["専門的学識", "コミュニケーション"],
  "選択Ⅱ-2": ["専門的学識", "マネジメント", "リーダーシップ", "コミュニケーション"],
  "選択Ⅲ": ["専門的学識", "問題解決", "評価", "コミュニケーション"]
};
const HAS_CON = { "必須Ⅰ": 1, "選択Ⅲ": 1 };   // 骨子に「解決策・懸念事項・対応策」の欄を出す区分（設問(3)が懸念事項を問う）
/* 解答例を本番と同じ24字×25行の答案用紙に流し込む（お手本PDFの make_model_answers.py と同じ組み方）。
   英数字は1マス2文字、行頭に来る句読点・閉じ括弧は前の行の最後のマスに入れる */
function sheetRows(ansHtml) {
  const el = document.createElement("textarea");
  el.innerHTML = String(ansHtml).split("<h4>調べる一次資料</h4>")[0].replace(/<\/p>\s*<p>|<br\s*\/?>|<\/(p|div|h\d)>/g, "\n").replace(/<[^>]+>/g, "");
  const NC = 24, half = /[!-~]/, nohead = "、。，．）」』】)・々ー%", rows = [];
  el.value.split("\n").map(function (l) { return l.trim(); }).filter(Boolean).forEach(function (l) {
    const last = rows[rows.length - 1];
    if (l === "以上" && last && last.length <= NC - 3) { while (last.length < NC - 2) last.push(" "); last.push("以", "上"); return; }
    const ch = Array.from(l.replace(/([)）]) /g, "$1")); let row = [];
    for (let i = 0; i < ch.length; i++) {
      let c = ch[i];
      if (half.test(c) && i + 1 < ch.length && half.test(ch[i + 1])) { c += ch[i + 1]; i++; }
      if (row.length === NC && nohead.indexOf(c[0]) >= 0 && row[NC - 1].length === 1) { row[NC - 1] += c; continue; }
      if (row.length === NC) { rows.push(row); row = []; }
      row.push(c);
    }
    rows.push(row);
  });
  return rows;
}
// 問題用紙の画像がない年度は、技術士会が公表しているPDFを開く（[必須Ⅰ, 選択]）
const ORIG_PDF = { R8: ["011/attached/attach_11989_1", "011/attached/attach_11989_2"], R7: ["011/attached/attach_11179_1", "011/attached/attach_11179_2"] };
function origLink(id) {
  const m = String(id).split(" "), u = ORIG_PDF[m[0]];
  return u && m[1] ? '<a class="rdorig" href="https://www.engineer.or.jp/c_topics/' + u[/^Ⅰ/.test(m[1]) ? 0 : 1] + '.pdf" target="_blank" rel="noopener noreferrer">📄 実際の問題用紙（技術士会のPDF）↗</a>' : "";
}
function sheetSvg(rows, no, total) {
  const W = 30, H = 40, NC = 24, NR = 25, w = W * NC, h = H * NR; let s = "";
  for (let r = 0; r <= NR; r++) s += '<path d="M0 ' + r * H + 'H' + w + '"/>';
  for (let c = 0; c <= NC; c++) s += '<path d="M' + c * W + ' 0V' + h + '"/>';
  let t = "";
  rows.forEach(function (row, r) {
    row.forEach(function (c, i) {
      if (!c.trim()) return;
      const two = c.length > 1, asc = /^[!-~]+$/.test(c), z = two && !asc ? 15 : 23;
      const x = "、。".indexOf(c) >= 0 ? i * W + 13 : i * W + W / 2;
      t += '<text x="' + x + '" y="' + (r * H + 28) + '" font-size="' + z + '"' + (asc && two ? ' textLength="26" lengthAdjust="spacingAndGlyphs"' : '') + '>' + escH(c) + '</text>';
    });
  });
  for (let r = 5; r <= NR; r += 5) t += '<text class="n" x="' + (w + 15) + '" y="' + (r * H - 12) + '" font-size="15">' + r + '</text>';
  return '<div class="shn">' + no + '枚目／' + total + '枚</div><svg class="sheet" viewBox="-2 -2 ' + (w + 32) + ' ' + (h + 4) + '" role="img" aria-label="答案用紙 ' + no + '枚目"><g class="g">' + s + '</g>' + t + '</svg>';
}
function sheetHtml(it) {
  const rows = sheetRows(it.ans), lim = SHEETS[it.kind] || 3; let out = '<p class="shp">本番は' + lim + '枚まで。この解答例は' + rows.length + '行です。文字が小さいときは、2本の指で広げるか、横向きにしてください。</p>';
  const n = Math.ceil(rows.length / 25);
  for (let i = 0; i < n; i++) out += sheetSvg(rows.slice(i * 25, i * 25 + 25), i + 1, n);
  return out;
}
function writeHtml(it) {
  const d = DRAFTS[it.id] || {}, p = d.p || [], c = d.c || [], n = subCount(it.q);
  let h = '<p class="wnote">本番は手書きです。ここは中身を作る練習と、添削に出すための下書きに使います。1枚＝24字×25行で換算します。</p>';
  if (HAS_CON[it.kind]) {
    h += '<div class="wcon"><div class="wlab">骨子：解決策ごとの懸念事項と対応策（設問(3)の材料）</div>';
    for (let r = 0; r < 3; r++) {
      const x = c[r] || {};
      h += '<div class="wcrow" data-r="' + r + '"><input class="wci" data-f="s" placeholder="解決策' + (r + 1) + '" value="' + escH(x.s) + '">' +
        '<input class="wci" data-f="k" placeholder="懸念事項" value="' + escH(x.k) + '">' +
        '<input class="wci" data-f="t" placeholder="対応策" value="' + escH(x.t) + '"></div>';
    }
    h += '</div>';
  }
  for (let i = 0; i < n; i++) {
    h += '<div class="wpart"><div class="wlab">' + (n > 1 ? "(" + (i + 1) + ")" : "答案") + ' <span class="wcnt" data-i="' + i + '"></span></div>' +
      '<textarea class="wta" data-i="' + i + '" rows="7" placeholder="' + (n > 1 ? "(" + (i + 1) + ")の答案" : "答案") + '">' + escH(p[i]) + '</textarea></div>';
  }
  h += '<div class="wtot"></div>' +
    '<div class="wbtns"><button type="button" class="wcopy">添削を頼む（コピー）</button><button type="button" class="wclear">消す</button><span class="wmsg"></span></div>' +
    (d.t ? '<div class="wsaved">保存 ' + new Date(d.t).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) + '</div>' : '<div class="wsaved"></div>');
  return h;
}
function refreshWrite(rd, it) {
  const tas = rd.querySelectorAll(".wta"), lim = (SHEETS[it.kind] || 3) * 25;
  let chars = 0, rows = 0;
  tas.forEach(function (ta) {
    const g = genkou(ta.value); chars += g.chars; rows += g.rows;
    const s = rd.querySelector('.wcnt[data-i="' + ta.dataset.i + '"]'); if (s) s.textContent = g.chars + "字・" + g.rows + "行";
  });
  const tot = rd.querySelector(".wtot");
  if (tot) {
    tot.className = "wtot" + (rows > lim ? " over" : "");
    tot.textContent = "合計 " + chars + "字・" + rows + "行（" + (rows / 25).toFixed(1) + "枚／本番 " + (lim / 25) + "枚）" + (rows > lim ? " 枚数を超えています" : (rows && rows < lim * 0.8 ? "　あと" + Math.ceil(lim * 0.8 - rows) + "行で8割" : ""));
  }
  rd.querySelectorAll(".wcrow").forEach(function (row) {
    const v = function (f) { return row.querySelector('[data-f="' + f + '"]').value.trim(); };
    row.classList.toggle("warn", !!v("s") && (!v("k") || !v("t")));
  });
}
function draftFromDom(rd) {
  const p = Array.prototype.map.call(rd.querySelectorAll(".wta"), function (ta) { return ta.value; });
  const c = Array.prototype.map.call(rd.querySelectorAll(".wcrow"), function (row) {
    const v = function (f) { return row.querySelector('[data-f="' + f + '"]').value; };
    return { s: v("s"), k: v("k"), t: v("t") };
  });
  return { p: p, c: c };
}
function reviewText(it, d) {
  const lim = SHEETS[it.kind] || 3, items = RUBRIC_BY[it.kind] || RUBRIC_BY["選択Ⅲ"];
  const g = genkou((d.p || []).join("\n"));
  let t = "技術士第二次試験（環境部門・選択科目 環境保全計画）の答案を、試験官の立場で添削してください。\n" +
    "・下の評価項目ごとに ○△× と理由を1行\n・減点につながる箇所を答案から引用し、直し方を示す\n" +
    "・設問の各小問に答えているか、本番の枚数（24字×25行×" + lim + "枚）に収まっているか\n" +
    "・数字・制度名の誤りがあれば指摘（確かでなければ「要確認」と書く）\n・最後に、次の1本で直すことを1つだけ\n\n" +
    "【区分】" + it.kind + "　【問題】" + it.id + "　" + it.title + "\n\n【設問】\n" + htmlToText(it.q) + "\n";
  const con = (d.c || []).filter(function (x) { return x && (x.s || x.k || x.t); });
  if (con.length) t += "\n【骨子：解決策・懸念事項・対応策】\n" + con.map(function (x, i) { return (i + 1) + ". " + (x.s || "（未記入）") + " ／ 懸念：" + (x.k || "（未記入）") + " ／ 対応：" + (x.t || "（未記入）"); }).join("\n") + "\n";
  t += "\n【答案】（" + g.chars + "字・原稿用紙換算 " + g.rows + "行＝" + (g.rows / 25).toFixed(1) + "枚）\n";
  (d.p || []).forEach(function (x, i) { t += ((d.p.length > 1) ? "(" + (i + 1) + ")\n" : "") + (x || "（未記入）") + "\n"; });
  t += "\n【評価項目】（日本技術士会「技術士に求められる資質能力（令和5年改訂）」のうち、この問題で採点される項目）\n";
  items.forEach(function (k) { t += "■ " + k + "\n" + RUBRIC[k].filter(function (x) { return it.kind === "選択Ⅱ-1" || x.indexOf("（Ⅱ-1）") < 0; }).map(function (x) { return "  - " + x; }).join("\n") + "\n"; });
  return t;
}
function copyToClip(txt, msg) {
  function done() { msg.textContent = "コピーしました。Claudeに貼ってください"; setTimeout(function () { msg.textContent = ""; }, 5000); }
  function fallback() {
    const ta = document.createElement("textarea"); ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { document.execCommand("copy"); done(); } catch (e) { msg.textContent = "コピーできませんでした"; }
    document.body.removeChild(ta);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(txt).then(done, fallback); else fallback();
}
// 学習時間：1/31の判定（11/30〜1/31で127時間）に使う。机で手を動かした時間だけを記録する（計画書の測り方）
const SLOG_FROM = "2026-11-30", SLOG_GOAL_H = 127, SLOG_CATS = ["答案", "骨子", "読む", "カード", "その他"];
function slogHtml() {
  const tot = SLOG.filter(function (r) { return r.d >= SLOG_FROM; }).reduce(function (a, r) { return a + r.m; }, 0);
  const now = new Date(), mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
  const wk = SLOG.filter(function (r) { return r.d >= ymd(mon); }).reduce(function (a, r) { return a + r.m; }, 0);
  const today = SLOG.filter(function (r) { return r.d === ymd(now); }).reduce(function (a, r) { return a + r.m; }, 0);
  const st = loadJSON(STKEY, null);
  const hm = function (m) { return Math.floor(m / 60) + "時間" + (m % 60) + "分"; };
  return '<div class="slog"><div><b>学習時間</b>（11/30から）' + hm(tot) + '／' + SLOG_GOAL_H + '時間　今週 ' + hm(wk) + '・今日 ' + hm(today) + '</div>' +
    '<div class="slbar"><span style="width:' + Math.min(100, tot / (SLOG_GOAL_H * 60) * 100).toFixed(1) + '%"></span></div>' +
    '<div class="slrow"><select id="slCat">' + SLOG_CATS.map(function (c) { return '<option>' + c + '</option>'; }).join("") + '</select>' +
    (st ? '<button type="button" id="slStop">■ 終了（' + new Date(st.t).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" }) + 'から）</button>'
        : '<button type="button" id="slStart">▶ 計測開始</button>') +
    '<input id="slMin" type="number" min="1" max="600" inputmode="numeric" placeholder="分"><button type="button" id="slAdd">記録</button>' +
    (SLOG.length ? '<button type="button" id="slUndo" class="ghost">最後を取消</button>' : '') + '</div>' +
    '<small>机で手を動かした時間だけ（移動中の音声は数えない）。1/31の判定：127時間以上かつ全文答案2本以上で2027年本線</small></div>';
}
function addSlog(m, cat) {
  m = Math.round(m); if (!(m >= 1)) return false;
  SLOG.push({ d: ymd(new Date()), m: Math.min(m, 600), c: cat || "その他", t: Date.now() }); saveSlog(); return true;
}
function wireSlog(p, rerender) {
  const cat = function () { const s = p.querySelector("#slCat"); return s ? s.value : "その他"; };
  const on = function (id, fn) { const b = p.querySelector(id); if (b) b.addEventListener("click", fn); };
  on("#slStart", function () { try { localStorage.setItem(STKEY, JSON.stringify({ t: Date.now(), c: cat() })); } catch (e) {} rerender(); });
  on("#slStop", function () {
    const st = loadJSON(STKEY, null); localStorage.removeItem(STKEY);
    if (st) { const m = (Date.now() - st.t) / 60000; if (m > 600 && !confirm(Math.round(m) + "分経っています（止め忘れ？）。10時間として記録しますか")) { rerender(); return; } addSlog(m, st.c); }
    rerender();
  });
  on("#slAdd", function () { const i = p.querySelector("#slMin"); if (addSlog(+i.value, cat())) rerender(); });
  on("#slUndo", function () { const r = SLOG[SLOG.length - 1]; if (r && confirm(r.d + " の " + r.m + "分（" + r.c + "）を取り消しますか")) { SLOG.pop(); saveSlog(); rerender(); } });
}

/* ---------- 答案を読む（二次：想定問題・骨子の例・解答例） ---------- */
/* 読む順番：問題文 → 自分で観点を3つ考える → 骨子と比べる → 解答例 → 欄外メモ。答えを先に見ないよう、骨子から下は折りたたむ */
const READ = typeof NJ_READ !== "undefined" ? NJ_READ : null;
const RKEY = SPFX + "read_v1";
function readLog() { try { return JSON.parse(localStorage.getItem(RKEY)) || {}; } catch (e) { return {}; } }
/* 過去問（問題文は技術士会の著作物）は公開サイトに置かず、利用者が端末に読み込む（一次の過去問と同じ方式）。
   形式：{"type":"reading","id":"...","label":"...","items":[{id,kind,title,q,sk,ans,memo}]}（q 等は HTML） */
const RIKEY = SPFX + "readimp_v1";
let READ_IMP = {};
try { READ_IMP = JSON.parse(localStorage.getItem(RIKEY) || "{}") || {}; } catch (e) { READ_IMP = {}; }
// 「答案を読む」用ファイルの保存。問題用紙の画像（pages）は容量が大きいので IndexedDB に分けて置く
function saveReadImport(d) {
  const pages = d.pages || {};
  Object.keys(pages).forEach(function (k) { IMGDB.put(SPFX + "rdpg:" + k, pages[k]).catch(function () {}); });
  READ_IMP[d.id] = { label: d.label, items: d.items, guides: Array.isArray(d.guides) ? d.guides : [] };
  try { localStorage.setItem(RIKEY, JSON.stringify(READ_IMP)); return null; } catch (e) { return "端末の保存領域が足りません"; }
}
function readImpItems() {
  const out = [];
  Object.keys(READ_IMP).sort().reverse().forEach(function (k) { (READ_IMP[k].items || []).forEach(function (it) { out.push(it); }); });
  return out;
}
function validateReadImport(d) {
  if (!d || d.type !== "reading" || !d.id || !d.label || !Array.isArray(d.items) || !d.items.length) return "答案を読む用のファイルではありません（type:\"reading\" と items が必要）";
  for (let i = 0; i < d.items.length; i++) { const it = d.items[i]; if (!it.id || !it.title || !it.q) return (i + 1) + "件目の形式が不正です（id / title / q が必要）"; }
  return null;
}
// 本文に文字のまま入っているURL（http〜）を、押せるリンクにする。入力欄と既存のリンクの中は触らない
function linkUrls(root) {
  const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), hit = [];
  while (w.nextNode()) { const n = w.currentNode; if (n.data.indexOf("http") >= 0 && !n.parentElement.closest("a, textarea, button")) hit.push(n); }
  hit.forEach(function (n) {
    const f = document.createDocumentFragment(), re = /https?:\/\/[\x21-\x7e]+/g, s = n.data; let at = 0, m;
    while ((m = re.exec(s))) {
      const u = m[0].replace(/[.,;:'")>\]]+$/, "");
      f.appendChild(document.createTextNode(s.slice(at, m.index)));
      const a = document.createElement("a"); a.href = u; a.textContent = u; a.target = "_blank"; a.rel = "noopener noreferrer"; a.className = "rdurl";
      f.appendChild(a); at = m.index + u.length; re.lastIndex = at;
    }
    f.appendChild(document.createTextNode(s.slice(at))); n.replaceWith(f);
  });
}
function renderReading() {
  const p = document.getElementById("pane-topics");
  const log = readLog();
  const imp = readImpItems();
  const all = imp.concat(READ.items);
  const done = all.filter(function (it) { return log[it.id]; }).length;
  const fold = function (cls, label, body, open) {
    return '<details class="rdf ' + cls + '"' + (open ? " open" : "") + '><summary>' + label + '</summary><div class="rdb">' + body + '</div></details>';
  };
  // 年度などの大きなまとまり。閉じておき、開いた状態は端末に残す（題は画面の上に残るので、途中からでも閉じられる）
  const OKEY = SPFX + "rd_open", opened = (function () { try { return JSON.parse(localStorage.getItem(OKEY)) || {}; } catch (e) { return {}; } })();
  const count = function (l) { return l.length + "問・読んだ " + l.filter(function (it) { return log[it.id]; }).length; };
  const big = function (key, label, sub, body) {
    return '<details class="rdy" data-key="' + key + '"' + (opened[key] ? " open" : "") + '><summary>' + label + (sub ? ' <span class="rdyn">' + sub + '</span>' : '') + '</summary>' + body + '</details>';
  };
  p.innerHTML =
    '<h2 class="rdh">問題と解答例（' + all.length + '問・読んだ ' + done + '問）</h2>' +
    big("想定", "想定問題（自作）", count(READ.items), READ.items.map(itemHtml).join("")) +
    pastHtml(imp) +
    '<h3 class="rdsec">学習時間・読み方・ガイド</h3>' +
    slogHtml() +
    big("読み方", "読み方（1問15分）", "", '<div class="rdlede">' +
      '① 問題文だけ読み、課題を3つ、違う観点で考える<br>' +
      '② 「骨子の例」を開いて、自分の観点と比べる<br>' +
      '③ 「解答例」を読み、文のつなぎを追う<br>' +
      '　・課題：背景 → 困ること → 「このため、〜が課題である」<br>' +
      '　・最重要の理由：ほかの2つの課題と比べている<br>' +
      '　・解決策：何をするか → どう進めるか → 何がよくなるか<br>' +
      '　・懸念：その解決策を実行したから起きること<br>' +
      '④ 解答例を閉じ、見出しだけを見て、1段落を自分の言葉で書く<br>' +
      '⑤ 「欄外メモ」で、自分の業務に置き換えられる箇所を1つ決める<br>' +
      '<b>数字は全部覚えなくてよい。</b>先に、理由のつなぎ方を身につける。<br>' +
      '<small>③の形がいちばん分かりやすいのは、想定問題の Ⅰ-D・Ⅱ-2-A・Ⅲ-A です。</small><br>' +
      '<small>想定問題は自作の予想で、実際の出題ではありません。骨子と解答例は手本で、A評価の保証はありません。</small></div>') +
    (READ.trend ? fold("guide", "出題傾向と対策（令和元〜8年度の分析）", READ.trend, false) : "") +
    Object.keys(READ_IMP).sort().map(function (k) { return (READ_IMP[k].guides || []).map(function (g) { return fold("guide", g.title, g.html, false); }).join(""); }).join("") +
    fold("city", "答案で使い回す架空の市（A市）", READ.city, false) +
    (imp.length ? '<h3 class="rdsec">過去問の使い方</h3>' +
      '<div class="rdplan"><b>全部を解けるようになる必要はありません。</b>本番は区分ごとに選んで答えるので、書くのは10問中4問です。' +
      '目標は「どの区分も、どちらが来ても1問は書ける」こと。過去問と同じテーマはほぼ出ないので、答えを覚えるより型と範囲をつかむ教材として使います。' +
      '<br>1年分の目安＝骨子（1問5分）を10問・全文答案を3本（必須Ⅰ・Ⅱ-2・Ⅲで各1本）</div>' : '') +
    '<p class="rdimpnote">過去問のファイルの読み込み・削除は「履歴」タブの「過去問データの読み込み」から行います。</p>';
  // 過去問は年度×区分ごとに見出しをつけ、本番で何問から選ぶか・どこまでやるかを示す
  function pastHtml(list) {
    const PLAN = {
      "必須Ⅰ": ["2問から1問を選ぶ", "骨子は2問とも・全文はどちらか1問"],
      "選択Ⅱ-1": ["4問から1問を選ぶ", "全文は不要・4問とも要点を1行で言えればよい"],
      "選択Ⅱ-2": ["2問から1問を選ぶ", "骨子は2問とも・全文はどちらか1問"],
      "選択Ⅲ": ["2問から1問を選ぶ", "骨子は2問とも・全文はどちらか1問（気候か循環が毎年どちらか出る。片方だけだと8年中5年しか当たらない）"]
    };
    const yrs = [], by = {};
    list.forEach(function (it) { const y = String(it.id).split(" ")[0]; if (!by[y]) { by[y] = []; yrs.push(y); } by[y].push(it); });
    return yrs.map(function (y) { return big(y, "過去問 " + y.replace(/^R1$/, "令和元年度（R1）").replace(/^R(\d+)$/, "令和$1年度（R$1）"), count(by[y]), yearHtml(by[y], PLAN)); }).join("");
  }
  function yearHtml(list, PLAN) {
    let out = "", kd = "";
    list.forEach(function (it) {
      if (it.kind !== kd && PLAN[it.kind]) { kd = it.kind; out += '<div class="rdgrp"><span class="rdk">' + kd + '</span> 本番は' + PLAN[kd][0] + '<br><span class="rdgoal">やること：' + PLAN[kd][1] + '</span></div>'; }
      out += itemHtml(it);
    });
    return out;
  }
  function itemHtml(it) {
      const d = log[it.id];
      return '<details class="rd" data-id="' + it.id + '"><summary><span class="rdk">' + it.kind + '</span> ' + it.id + '　' + it.title +
        (d ? ' <span class="rdok">✓ ' + d.slice(5).replace("-", "/") + '</span>' : '') + '</summary>' +
        '<div class="rdjump">' + (it.pg && it.pg.length ? '<button type="button" data-go="pg">📄 実際の問題用紙</button>' : origLink(it.id)) + '<button type="button" data-go="sheet">📝 答案用紙に書いた解答例</button></div>' +
        '<div class="rdq">' + it.q + '</div>' +
        (it.pg && it.pg.length ? '<details class="rdf pg" data-pg="' + it.pg.join(",") + '"><summary>実際の問題用紙（技術士会の原文）</summary><div class="rdb"></div></details>' : '') +
        (TTS_OK ? '<div class="rdtts"><button type="button" data-say="q">🔊 問題</button><button type="button" data-say="sk">🔊 骨子</button><button type="button" data-say="ans">🔊 解答例</button><button type="button" data-say="all">🔊 全部続けて</button><button type="button" data-say="stop">■ 止める</button></div>' : '') +
        '<p class="rdstep">ここで一度止まって、' + (/Ⅱ-1/.test(it.kind) ? "問われた項目を見出しにして、それぞれ何を書くかを考える" : /Ⅱ-2/.test(it.kind) ? "手順を3〜5段で並べ、各段の留意点と、調整する相手を考える" : "自分なら課題をどの観点3つで切るかを考える") + '。</p>' +
        fold("write", "✍️ 自分で書く" + (DRAFTS[it.id] && (DRAFTS[it.id].p || []).some(function (x) { return x; }) ? "（下書きあり）" : ""), writeHtml(it)) + fold("sk", "骨子の例（答案の設計図）", it.sk) + fold("ans", "解答例（全文）", it.ans) + fold("sheet", "解答例（答案用紙に書いた形）", "") + fold("memo", "欄外メモ（設定・書き方のポイント・差し替え候補）", it.memo) +
        '<button type="button" class="rdmark">' + (d ? "読んだ印を外す" : "読んだ印をつける") + '</button></details>';
  }
  p.querySelectorAll(".rdy").forEach(function (det) {
    det.querySelector("summary").addEventListener("click", function () {      // 途中で閉じたとき、閉じたまとまりの位置に戻す
      const willOpen = !det.open;
      if (willOpen) opened[det.dataset.key] = 1; else delete opened[det.dataset.key];
      try { localStorage.setItem(OKEY, JSON.stringify(opened)); } catch (e) {}
      if (!willOpen && det.getBoundingClientRect().top < 0) setTimeout(function () { det.scrollIntoView({ block: "start" }); }, 0);
    });
  });
  p.querySelectorAll(".rdf.sheet").forEach(function (det) {      // 用紙は開いたときに描く
    det.addEventListener("toggle", function () {
      if (!det.open || det.dataset.loaded) return;
      det.dataset.loaded = "1";
      const id = det.closest(".rd").dataset.id, it = all.filter(function (x) { return x.id === id; })[0];
      det.querySelector(".rdb").innerHTML = sheetHtml(it);
    });
  });
  p.querySelectorAll("[data-go]").forEach(function (b) {
    b.addEventListener("click", function () {
      const det = b.closest(".rd").querySelector(".rdf." + b.dataset.go); det.open = true;
      setTimeout(function () { det.scrollIntoView({ block: "start" }); }, 60);
    });
  });
  p.querySelectorAll(".rdf.pg").forEach(function (det) {
    det.addEventListener("toggle", function () {
      if (!det.open || det.dataset.loaded) return;
      det.dataset.loaded = "1";
      const box = det.querySelector(".rdb");
      det.dataset.pg.split(",").forEach(function (k) {
        const img = document.createElement("img"); img.className = "rdfig"; img.alt = "問題用紙 " + k; box.appendChild(img);
        IMGDB.get(SPFX + "rdpg:" + k).then(function (v) { if (v) img.src = v; else img.alt = "画像が見つかりません（ファイルを読み込み直してください）"; });
      });
    });
  });
  linkUrls(p);
  if (TTS_OK) {
    const rate = ttsRate();
    p.querySelector(".slog").insertAdjacentHTML("beforebegin", '<div class="rdttsrate">読み上げの速さ ' +
      [0.7, 0.85, 1, 1.2, 1.4].map(function (r) { return '<button type="button" data-rate="' + r + '"' + (r === rate ? ' class="on"' : '') + '>' + r + '倍</button>'; }).join("") + '</div>');
    p.querySelectorAll("[data-rate]").forEach(function (b) {
      b.addEventListener("click", function () {
        try { localStorage.setItem(SPFX + "tts_rate", b.dataset.rate); } catch (e) {}
        p.querySelectorAll("[data-rate]").forEach(function (x) { x.classList.toggle("on", x === b); });
      });
    });
    p.querySelectorAll("[data-say]").forEach(function (b) {
      b.addEventListener("click", function () {
        const rd = b.closest(".rd"), k = b.dataset.say;
        if (k === "stop") { speechSynthesis.cancel(); return; }
        // 見出しや改行で区切りが消えないよう、改行・段落の終わりを句点に置き換えてから文字だけにする
        const part = function (sel) {
          const el = rd.querySelector(sel); if (!el) return "";
          const t = document.createElement("textarea");
          t.innerHTML = el.innerHTML.replace(/<(br|\/p|\/div|\/h\d|\/li)[^>]*>/gi, "。").replace(/<[^>]+>/g, "").replace(/https?:\/\/[\x21-\x7e]+/g, "");      // URLは読み上げない
          return t.value.replace(/([。．])\s*。+/g, "$1").replace(/^。+/, "");
        };
        const txt = k === "q" ? part(".rdq") : k === "sk" ? part(".rdf.sk .rdb") : k === "ans" ? part(".rdf.ans .rdb")
          : "問題。" + part(".rdq") + "。骨子。" + part(".rdf.sk .rdb") + "。解答例。" + part(".rdf.ans .rdb");
        speak(txt);
      });
    });
  }
  wireSlog(p, function () { const y = window.scrollY; renderReading(); window.scrollTo(0, y); });
  const byId = {}; all.forEach(function (it) { byId[it.id] = it; });
  p.querySelectorAll(".rd").forEach(function (rd) {
    const it = byId[rd.dataset.id]; if (!it || !rd.querySelector(".wta")) return;
    let timer = null;
    const save = function () {
      const d = draftFromDom(rd);
      const empty = !d.p.some(function (x) { return x.trim(); }) && !d.c.some(function (x) { return x.s || x.k || x.t; });
      if (empty) delete DRAFTS[it.id]; else { d.t = Date.now(); DRAFTS[it.id] = d; }
      saveDrafts();
      const sv = rd.querySelector(".wsaved"); if (sv) sv.textContent = empty ? "" : "保存しました";
    };
    rd.querySelectorAll(".wta, .wci").forEach(function (el) {
      el.addEventListener("input", function () { refreshWrite(rd, it); clearTimeout(timer); timer = setTimeout(save, 600); });
    });
    refreshWrite(rd, it);
    rd.querySelector(".wcopy").addEventListener("click", function () { save(); copyToClip(reviewText(it, draftFromDom(rd)), rd.querySelector(".wmsg")); });
    rd.querySelector(".wclear").addEventListener("click", function () {
      if (!confirm("この問題の下書き（答案と骨子）を消しますか")) return;
      rd.querySelectorAll(".wta, .wci").forEach(function (el) { el.value = ""; }); save(); refreshWrite(rd, it);
    });
  });
  p.querySelectorAll(".rdmark").forEach(function (b) {
    b.addEventListener("click", function () {
      const id = b.closest(".rd").dataset.id, l = readLog();
      if (l[id]) delete l[id]; else l[id] = ymd(new Date());
      try { localStorage.setItem(RKEY, JSON.stringify(l)); } catch (e) {}
      renderReading();
      const again = p.querySelector('.rd[data-id="' + id + '"]');
      if (again) again.open = true;
    });
  });
}

/* 答案の読み上げ（端末の音声合成。通信不要）。長い文はiPhoneで途中で切れることがあるので、句点ごとに分けて順に読む */
const TTS_OK = typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";
function ttsRate() { const r = parseFloat((function () { try { return localStorage.getItem(SPFX + "tts_rate"); } catch (e) { return null; } })()); return r > 0 ? r : 0.85; }   // iPhoneは1倍でも速めに聞こえるので、既定は0.85
function speak(text) {
  // iPhoneでは、読んでいないのに cancel() した直後の speak() が無音になることがあるので、読み上げ中のときだけ止める
  if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
  speechSynthesis.resume();
  const clean = text
    .replace(/【出典】[\s\S]*$/, "")             // 出典のURLは読まない
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[→⇒]/g, "、").replace(/[／/]/g, "、").replace(/[・]/g, "、")
    .replace(/\s+/g, " ").trim();
  const parts = clean.split(/(?<=[。．！？])/).reduce(function (acc, t) {
    t = t.trim(); if (!t) return acc;
    if (acc.length && (acc[acc.length - 1] + t).length < 120) acc[acc.length - 1] += t; else acc.push(t);
    return acc;
  }, []);
  const voice = speechSynthesis.getVoices().filter(function (v) { return /^ja/.test(v.lang); })[0];
  const rate = ttsRate();
  parts.forEach(function (t) {
    const u = new SpeechSynthesisUtterance(t);
    u.lang = "ja-JP"; u.rate = rate; if (voice) u.voice = voice;
    speechSynthesis.speak(u);
  });
}
function readImportHtml() {
  const rows = Object.keys(READ_IMP).sort().map(function (k) {
    return '<div class="impitem"><span>' + READ_IMP[k].label + '</span><span class="n2">' + READ_IMP[k].items.length + '問</span><button data-rdel="' + k + '">削除</button></div>';
  }).join("");
  return '<div class="datamgr"><h3>過去問の読み込み</h3><p>過去問の問題文は技術士会の著作物なので、公開サイトには置いていません。' +
    'Googleドライブの「技術士過去問」にあるファイル（past_nijishi_*.json）を選ぶと、<b>この端末の中だけ</b>に保存されます。</p>' +
    '<div class="imp"><label class="impfile" for="rdImpFile">JSONファイルを選ぶ</label><input type="file" id="rdImpFile" accept="application/json,.json"><span class="impmsg" id="rdImpMsg"></span></div>' +
    (rows ? '<div style="margin-top:1rem">' + rows + '</div>' : '') + '</div>';
}
function wireReadImport(p) {
  const f = p.querySelector("#rdImpFile");
  if (f) f.addEventListener("change", function () {
    const file = f.files && f.files[0]; if (!file) return;
    const r = new FileReader();
    r.onload = function () {
      const msg = document.getElementById("rdImpMsg");
      let d = null;
      try { d = JSON.parse(r.result); } catch (e) { msg.className = "impmsg ng"; msg.textContent = "JSONとして読めませんでした"; return; }
      const err = validateReadImport(d);
      if (err) { msg.className = "impmsg ng"; msg.textContent = err; return; }
      READ_IMP[d.id] = { label: d.label, items: d.items, guides: Array.isArray(d.guides) ? d.guides : [] };
      try { localStorage.setItem(RIKEY, JSON.stringify(READ_IMP)); } catch (e) { msg.className = "impmsg ng"; msg.textContent = "端末の保存領域が足りません"; return; }
      renderReading();
      const m2 = document.getElementById("rdImpMsg");
      if (m2) { m2.className = "impmsg ok"; m2.textContent = d.label + " を " + d.items.length + "問 読み込みました"; }
    };
    r.readAsText(file);
  });
  p.querySelectorAll("[data-rdel]").forEach(function (b) {
    b.addEventListener("click", function () {
      if (!confirm(READ_IMP[b.dataset.rdel].label + " を削除します。よろしいですか。")) return;
      delete READ_IMP[b.dataset.rdel];
      try { localStorage.setItem(RIKEY, JSON.stringify(READ_IMP)); } catch (e) {}
      renderReading();
    });
  });
}

/* ---------- タブ ---------- */
const PANES = { quiz: "pane-quiz", topics: "pane-topics", hist: "pane-hist" };
const TABS  = { quiz: "tab-quiz",  topics: "tab-topics",  hist: "tab-hist"  };
if (!HAS_TOPICS) {
  document.getElementById(TABS.topics).remove();
  document.getElementById(PANES.topics).remove();
  delete PANES.topics; delete TABS.topics;
}
function selectTab(which) {
  Object.keys(PANES).forEach(function (k) {
    document.getElementById(PANES[k]).hidden = (k !== which);
    document.getElementById(TABS[k]).setAttribute("aria-selected", String(k === which));
  });
  if (which === "topics") { if (MODE === "二次" && READ) renderReading(); else renderTopics(); }
  if (which === "hist") renderHistory();
  window.scrollTo({ top: 0, behavior: "instant" });
}
Object.keys(TABS).forEach(function (k) {
  document.getElementById(TABS[k]).addEventListener("click", function () {
    if (k === "quiz" && !document.getElementById("pane-quiz").hidden && !AT_HOME) { goHome(); return; }
    selectTab(k);
  });
});

refreshImportedSet();
restoreOldMocks();
renderCountdown();
updateUnvUI();
refreshWeakBtn();
(function boot() {
  if (!STORAGE_OK) {
    document.getElementById("resumeHost").innerHTML =
      '<div class="nostore"><b>この端末では学習履歴を保存できません。</b>' +
      'プライベートブラウズを使っている場合は通常のウィンドウで開いてください。' +
      '履歴・進捗ともにページを閉じると消えます。</div>';
  }
  const sv = loadSession();
  if (sv) {
    CURRENT_SET = sv.set;
    LIMIT = sv.limit;
    document.querySelectorAll(".lim").forEach(function (o) {
      o.setAttribute("aria-pressed", String(Number(o.dataset.lim) === LIMIT));
    });
    Q.length = 0; RETRY_FROM = -1; sv.list.forEach(function (q) { Q.push(q); });
    i = sv.i; correct = sv.correct; RETRY_FROM = sv.retry;
    answers.length = 0; sv.answers.forEach(function (a, idx) { answers[idx] = a; });
    // 途中から再開した回でも、結果画面の採点（過去問の合否・点数の記録）が最初からの解答で数えられるよう、解答の一覧を作り直す
    log.length = 0; RESULT_SAVED = !!sv.saved;
    for (let k = 0; k < origCount(); k++) if (answers[k]) log.push({ f: Q[k].f, hit: answers[k].hit, q: Q[k].q, a: Q[k].c[Q[k].a] });
    if (SETS[sv.set] || sv.set === "weak" || sv.set === "bm" || sv.set === "auto") applySetButtons(sv.set); else applySetButtons("__none__");
    updatePickInfo();
    showResume(sv.i, Q.length);
    render();
  } else {
    Q.length = 0; RETRY_FROM = -1;   // 初期値のまま「続きから」が出ないように
    goHome();       // 解きかけの回がないときは、道のりと出題範囲を選ぶ画面から始める
  }
})();

/* ---------- 一次／二次の切り替えスイッチ（ヘッダーの一番上） ---------- */
(function () {
  if (!MODES.length) return;
  const hd = document.querySelector("header");
  if (!hd) return;
  if (MODE !== "一次") {
    document.title = SUBJECT.title;
    const set = function (sel, v, isHtml) { const el = hd.querySelector(sel); if (el && v) el[isHtml ? "innerHTML" : "textContent"] = v; };
    set(".eyebrow", SUBJECT.eyebrow); set("h1", SUBJECT.h1); set(".intro", SUBJECT.intro, true);
    // 頻出テーマは一次の過去問の分析なので、二次では同じ場所を「答案を読む」（想定問題・骨子・解答例）に使う。データがなければタブごと隠す
    const tt = document.getElementById("tab-topics");
    if (tt && READ && MODE === "二次") tt.querySelector("span").textContent = "答案を読む";
    else if (tt) tt.style.display = "none";
  }
  if (SUBJECT.hideModeSwitch) return;
  const sw = document.createElement("div");
  sw.className = "modesw";
  sw.setAttribute("role", "tablist");
  sw.setAttribute("aria-label", "試験の切り替え");
  (SUBJECT.visibleModes || MODES).forEach(function (m) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = /^[一二]次$/.test(m) ? m + "試験" : m;
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", m === MODE ? "true" : "false");
    if (m === MODE) b.className = "on";
    b.addEventListener("click", function () { if (m !== MODE) setMode(m); });
    sw.appendChild(b);
  });
  hd.insertBefore(sw, hd.firstChild);
})();
