/* Cited cases (cases.html). The user pastes the cases they plan to cite, checks how each line was matched to a
   decision in data/archive.json, then picks their panel; the page sorts the cases by what the panel's judges did in
   them. The list never leaves the browser: it is kept in localStorage and, to move it to another device, in a link
   whose list sits after "#" (browsers don't send that part to the server). Rules: CLAUDE.md, "Cited cases page". */
"use strict";

const STORE = "fedcir-cited-cases-v1";
const VIS = " (visiting)";
let A, F, R;
let D = [];                 // prepared decisions: { i, d, words, compact, first, year, last }
let byDecision = {};        // decision index -> rulings
let issueByCode = {};
let st = { text: "", picks: {}, manual: {}, j: ["", "", ""] };
let lines = [];             // parsed lines, in the user's order

/* ---------- small helpers ---------- */
const $ = (id) => document.getElementById(id);
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k === "value") e.value = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k !== null && k !== undefined && k !== false)
    e.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return e;
}
function titleName(n) {
  return n.replace(VIS, "").toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}
function caseTitle(n) {
  const small = new Set(["v", "of", "and", "the", "in", "re", "for", "llc", "inc", "co", "corp", "ltd", "us"]);
  return n.split(" ").map((w, i) => {
    if (w === "v") return "v.";
    if (["llc", "inc", "ltd", "corp", "co"].includes(w)) return w === "llc" ? "LLC" : w[0].toUpperCase() + w.slice(1) + ".";
    if (w === "us") return "U.S.";
    if (i > 0 && small.has(w)) return w;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(" ");
}
const fmtDate = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
function listNames(xs) { return xs.length < 3 ? xs.join(" and ") : xs.slice(0, -1).join(", ") + ", and " + xs[xs.length - 1]; }
/* One person, one name: Judge Stark's panels as a visiting district judge (before 2022) count as his. Other visiting
   judges keep "(visiting)", so District Judge Moore is not confused with Chief Judge Moore. */
const ident = (name) => name === "STARK" + VIS ? "STARK" : name;
const shortSide = (s) => (s || "").replace(/\s*\(.*?\)\s*/g, " ").split(/\s*[\/,]\s*|\s+or\s+/)[0].trim();
const sideText = (s) => s.split(" ").map((w) => /^[A-Z]{2,}/.test(w) ? w : w.toLowerCase()).join(" ");
const decId = (d) => d[F.appeals] + "@" + d[F.date];     // stable across rebuilds of archive.json

/* ---------- saving: this browser only, plus a private link ---------- */
function save() { try { localStorage.setItem(STORE, JSON.stringify(st)); } catch (e) { /* private window etc. */ } }
function load() {
  try { const s = JSON.parse(localStorage.getItem(STORE) || "null"); if (s) st = Object.assign(st, s); } catch (e) { }
}
function toB64(s) {
  const b = new TextEncoder().encode(s); let bin = "";
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}
function linkFromHash() {
  const m = location.hash.match(/(?:^#|&)list=([^&]+)/);
  if (!m) return;
  try {
    const got = JSON.parse(fromB64(m[1]));
    const have = st.text.trim();
    if (!have || have === (got.text || "").trim() ||
        confirm("This link holds a list of cases. Replace the list saved in this browser with it?")) {
      st = Object.assign({ text: "", picks: {}, manual: {}, j: ["", "", ""] }, got); save();
    }
  } catch (e) { alert("This link's list could not be read."); }
  history.replaceState(null, "", location.pathname);
}

/* ---------- reading a pasted line ---------- */
const STOP = new Set(("inc incorporated llc lp llp ltd limited corp corporation co company plc sa ag gmbh bv nv na ab " +
  "the of and a an in re ex parte et al for to on de us usa united states america " +
  // Bluebook abbreviations (T6/T10): generic, and spelled out in the court's posting titles, so they neither help nor hurt
  "am amer assn assoc bros cmty commcn commcns ctr ctrs dev elec elecs ent envtl equip fin grp hldgs hosp indus info ins " +
  "intl jud lab labs mfg mgmt mktg med natl pharm pharms prod prods pub servs serv sec sols sys tech techs telecomm " +
  "telecomms univ").split(" "));
const IGNORE = /^(cases|statutes|rules|regulations|other authorities|authorities|page\(?s\)?|table of authorities|constitutional provisions)$/i;
function words(s) {
  return s.toLowerCase().replace(/&/g, " and ").replace(/['’`]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
}
/* Join table-of-authorities lines that wrap ("Enfish, LLC v. Microsoft Corp.," / "822 F.3d 1327 (Fed. Cir. 2016) ...5"). */
function splitLines(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    const t = raw.trim();
    if (!t) continue;
    if (out.length && /^(\d+\s+(F\.|U\.\s?S\.|S\.\s?Ct|USPQ|Fed\.?\s?App)|\(|[A-Z][a-z]+\.?,?\s+\d)/.test(t) && /[,v.]$/.test(out[out.length - 1]))
      out[out.length - 1] += " " + t;
    else out.push(t);
  }
  return out;
}
function parseLine(raw) {
  let s = raw.replace(/\t/g, " ").replace(/[*_]/g, "")
    .replace(/\s*\.{3,}.*$/, "")                              // dot leaders and page numbers
    .replace(/\)\s*(?:passim|[\d,\s–-]+)$/i, ")")              // page numbers after the citation
    .replace(/^\s*(?:[-–•·]|\(?\d{1,3}[.)]|#\s?\d+[.:)]?)\s+/, "")   // bullets and list numbers
    .trim();
  const p = { raw, key: raw.trim().toLowerCase().replace(/\s+/g, " "), text: s, year: null, kind: "case" };
  if (!s || IGNORE.test(s.replace(/[:.]$/, ""))) { p.kind = "ignore"; return p; }
  if (/§|U\.\s?S\.\s?C\.|C\.\s?F\.\s?R\.|Fed\.\s?R\.|Fed\.\s?Reg\.|Pub\.\s?L\./.test(s) && !/\bv\.?\s/.test(s)) { p.kind = "ignore"; return p; }
  const parens = [...s.matchAll(/\(([^()]*?)((?:19|20)\d{2})\)/g)];
  const court = parens.length ? parens[parens.length - 1][1] : "";
  if (parens.length) p.year = +parens[parens.length - 1][2];
  if (/\d+\s+U\.\s?S\.\s+\d+|S\.\s?Ct\.|L\.\s?Ed/.test(s)) { p.kind = "supreme"; }
  else if (/Fed\.\s?Cir/.test(court) || /C\.?A\.?F\.?C\./.test(court)) { p.kind = "case"; }
  else if (/[A-Za-z]{2,}/.test(court.replace(/\b(Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)\.?/g, ""))) { p.kind = "other"; }
  p.court = court.trim();
  let name = s.split(/,\s*(?=\d|No\.|Nos\.|Appeal)|\s\(|\s\d+\s+(?=F\.|U\.\s?S\.|S\.\s?Ct|F\.\s?App|USPQ)/)[0];
  name = name.replace(/[,.;:\s]+$/, "").trim();
  p.name = name;
  const parts = name.split(/\s+v(?:s)?\.?\s+/i);
  const clean = (x) => words(x).filter((w) => !STOP.has(w) && (w.length > 1 || /\d/.test(w)));
  p.t1 = clean(parts[0] || ""); p.t2 = clean(parts.slice(1).join(" "));
  if (p.kind === "case" && p.year && p.year < 2015) p.kind = "early";
  return p;
}

/* ---------- matching a line to decisions ---------- */
function prepare() {
  D = [];
  A.decisions.forEach((d, i) => {
    if (d[F.superseded]) return;                       // a replaced opinion: its replacement is offered instead
    const name = d[F.name].replace(/\b(revised|corrected|rev|rehg|scotus|remand|errata|\d{6})\b/g, " ").replace(/\s+/g, " ").trim();
    const w = name.split(" ");
    D.push({ i, d, name, words: new Set(w), compact: w.join(""), first: name.split(" v ")[0].replace(/ /g, ""),
             year: +d[F.date].slice(0, 4), last: name.length >= 40 ? w[w.length - 1] : "" });
  });
}
function hit(x, t) {
  if (t.length <= 3) return x.words.has(t);              // "hp", "lg", "sap": whole words only
  if (x.compact.includes(t)) return true;               // "teashot" in "teashotllc"
  return x.last.length >= 4 && t.startsWith(x.last);    // names cut short in the court's posting title
}
function candidates(p) {
  if (!p.t1.length && !p.t2.length) return [];
  const out = [];
  for (const x of D) {
    if (p.year && Math.abs(x.year - p.year) > 1) continue;
    let got = 0, tot = 0;
    for (const t of p.t1) { tot += 2; if (hit(x, t)) got += 2; }
    for (const t of p.t2) { tot += 1; if (hit(x, t)) got += 1; }
    let score = got / tot;
    if (score < 0.6) continue;
    if (p.t1.length && x.first.includes(p.t1[0])) score += 0.15;   // parties in the same order
    if (p.year && x.year === p.year) score += 0.1;
    if (!x.d[F.rule36]) score += 0.05;
    if (x.d[F.precedential]) score += 0.05;
    out.push({ x, score });
  }
  out.sort((a, b) => b.score - a.score || b.x.d[F.date].localeCompare(a.x.d[F.date]));
  return out.slice(0, 8);
}
/* Match status: "ok" (one clear match), "check" (best guess, please check), "none", or the user's own choice. */
function resolve(p) {
  p.cands = p.kind === "case" ? candidates(p) : [];
  const pick = st.picks[p.key];
  p.manual = st.manual[p.key] || null;
  if (pick === "manual" || (p.kind === "early" && pick !== "none")) { p.status = "manual"; p.match = null; return; }
  if (pick === "none") { p.status = "skip"; p.match = null; return; }
  if (pick) {
    const x = D.find((y) => decId(y.d) === pick);
    if (x) { p.status = "chosen"; p.match = x; if (!p.cands.some((c) => c.x === x)) p.cands.unshift({ x, score: 0 }); return; }
  }
  if (p.kind !== "case") { p.status = p.kind; p.match = null; return; }
  const [a, b] = p.cands;
  if (!a) { p.status = "none"; p.match = null; return; }
  p.match = a.x;
  p.status = a.score >= 1.0 && (!b || b.score < a.score - 0.15) ? "ok" : "check";
}
function parseAll() { lines = splitLines(st.text).map(parseLine).filter((p) => p.kind !== "ignore"); lines.forEach(resolve); }

/* ---------- roles: what each judge did in a case ---------- */
const ROLE = {
  w: "wrote the opinion", c: "concurred", d: "dissented", p: "dissented in part", j: "joined",
  u: "joined (per curiam, unsigned)", r: "on the panel (Rule 36 judgment, no opinion)", e: "sat (en banc)",
};
/* [[judge name, role code, also wrote separately?], ...] for a matched decision */
function archiveRoles(d) {
  const sep = {}; for (const [j, k] of d[F.separate] || []) sep[A.judges[j]] = sep[A.judges[j]] ? sep[A.judges[j]] : k;
  const author = d[F.author] >= 0 ? A.judges[d[F.author]] : null;
  return d[F.panel].map((j) => {
    const n = A.judges[j];
    if (n === author) return [n, "w", sep[n] || ""];
    if (sep[n]) return [n, sep[n], ""];
    if (d[F.rule36]) return [n, "r", ""];
    if (d[F.en_banc]) return [n, "e", ""];
    if (d[F.author] === -1) return [n, "u", ""];
    return [n, "j", ""];
  });
}
function manualRoles(m) {
  const rows = (m && m.rows) || [];
  const anyAuthor = rows.some((r) => r[1] === "w");
  return rows.filter((r) => r[0]).map(([n, k]) => [n, !anyAuthor && k === "j" ? "u" : k, ""]);
}
const roleRank = ([, k]) => k === "w" ? 0 : "cdp".includes(k) ? 1 : 2;
const byRole = (roles) => roles && roles.map((r, i) => [r, i]).sort((a, b) => roleRank(a[0]) - roleRank(b[0]) || a[1] - b[1]).map(([r]) => r);
/* Author first, then judges who wrote separately, then the others (owner, 2026-12-02). */
function rolesOf(p) {
  if (p.status === "manual") { const r = manualRoles(p.manual); return r.length ? byRole(r) : null; }   // no judges yet = not checked
  return p.match && ["ok", "check", "chosen"].includes(p.status) ? byRole(archiveRoles(p.match.d)) : null;
}

/* ---------- section 1: match table ---------- */
let judgeOpts = [];
function buildJudgeOpts() {
  const last = {};
  for (const d of A.decisions) for (const j of d[F.panel]) {
    const n = ident(A.judges[j]);
    if (!last[n] || d[F.date] > last[n]) last[n] = d[F.date];
  }
  const latest = A.meta.latest_decision, yearAgo = (+latest.slice(0, 4) - 1) + latest.slice(4);
  const fc = Object.keys(last).filter((n) => !n.endsWith(VIS)).sort((a, b) => last[b].localeCompare(last[a]) || a.localeCompare(b));
  const vis = Object.keys(last).filter((n) => n.endsWith(VIS)).sort();
  judgeOpts = [
    { group: "Sat in the past year", items: fc.filter((n) => last[n] >= yearAgo).map((n) => [n, titleName(n)]) },
    { group: "Not in the past year", items: fc.filter((n) => last[n] < yearAgo).map((n) => [n, `${titleName(n)} (last ${last[n].slice(0, 4)})`]) },
    { group: "Visiting judges", items: vis.map((n) => [n, titleName(n) + " (visiting)"]) },
  ];
}
function judgeSelect(value, onchange, extra) {
  return h("select", { onchange },
    h("option", { value: "" }, "—"),
    judgeOpts.map((g) => h("optgroup", { label: g.group }, g.items.map(([v, t]) => h("option", { value: v, selected: v === value }, t)))),
    extra || []);
}
function decLabel(x) {
  const d = x.d;
  return `${caseTitle(x.name)} · ${d[F.appeals].replace(/; /g, ", ")} · ${fmtDate(d[F.date])}` +
    (d[F.rule36] ? " · Rule 36" : d[F.precedential] ? " · precedential" : " · nonprecedential") + (d[F.en_banc] ? " · en banc" : "");
}
const STATUS = {
  ok: ["Matched", "ok"], chosen: ["Matched (your choice)", "ok"], check: ["Check", "check"], none: ["Not found", "check"],
  manual: ["Entered by hand", "ok"], early: ["Before 2015: enter by hand", "check"], skip: ["Left out (your choice)", "muted"],
  supreme: ["Skipped", "muted"], other: ["Skipped", "muted"],
};
/* Why a line was skipped: shown as the chip's tooltip and in the results' "Not checked" group. */
const REASON = { supreme: "Supreme Court case: skipped", other: "Not a Federal Circuit case: skipped" };
function renderMatches() {
  const el = $("matches");
  if (!lines.length) { el.replaceChildren(); $("link-tools").hidden = true; return; }
  $("link-tools").hidden = false;
  const has = (p) => p.manual && p.manual.rows && p.manual.rows.some((r) => r[0]);
  const c = { matched: 0, check: 0, hand: 0, entered: 0, skipped: 0, out: 0 };
  for (const p of lines) {
    if (["ok", "chosen"].includes(p.status)) c.matched++;
    else if (["check", "none"].includes(p.status)) c.check++;
    else if (p.status === "manual") has(p) ? c.entered++ : c.hand++;
    else if (p.status === "skip") c.out++;
    else c.skipped++;
  }
  const rows = lines.map((p, n) => {
    const [label, cls] = p.status === "manual" && !has(p) ? ["Enter by hand", "check"] : STATUS[p.status];
    const tip = REASON[p.status] || (p.status === "manual" && p.kind === "early" ? "Before 2015: not in the archive, so enter the panel by hand" : null);
    let pick = null;
    if (p.kind === "case" || p.kind === "early") {
      const val = p.status === "manual" ? "manual" : p.status === "skip" ? "none" : p.match ? decId(p.match.d) : "";
      pick = h("select", { class: "pick", "aria-label": "Matched decision", onchange: (e) => {
        const v = e.target.value;
        if (v) st.picks[p.key] = v; else delete st.picks[p.key];
        save(); update();
      } },
        !p.cands.length && p.kind === "case" ? h("option", { value: "", selected: !val }, "No decision found") : null,
        p.cands.map((c) => h("option", { value: decId(c.x.d), selected: val === decId(c.x.d) }, decLabel(c.x))),
        h("option", { value: "manual", selected: val === "manual" }, "Enter the panel by hand"),
        h("option", { value: "none", selected: val === "none" }, "Leave this case out"));
    }
    const roles = rolesOf(p);
    const panelCell = p.status === "manual" ? manualEditor(p)
      : roles ? roles.map(([nm, k]) => titleName(ident(nm)) + ("wcdp".includes(k) ? ` (${ROLE[k]})` : "")).join(", ")
      : "";
    return h("tr", { class: "st-" + cls },
      h("td", { class: "num muted" }, n + 1),
      h("td", { class: "yours" }, p.text || p.raw),
      h("td", { class: "mstatus" }, h("span", { class: "chip " + cls, title: tip }, label)),
      h("td", { class: "mpick" }, pick || ""),
      h("td", { class: "small" }, panelCell));
  });
  const countLine = [`${lines.length} cases: ${c.matched} matched`, c.check && `${c.check} to check`,
    c.hand && `${c.hand} to enter by hand`, c.entered && `${c.entered} entered by hand`,
    c.skipped && `${c.skipped} skipped (not Federal Circuit)`, c.out && `${c.out} left out by you`].filter(Boolean).join(", ") + ".";
  el.replaceChildren(
    h("p", { class: "hint" }, countLine),
    h("div", { class: "scroll" }, h("table", { class: "match" },
      h("thead", {}, h("tr", {}, h("th", { class: "num" }, "#"), h("th", {}, "Your line"), h("th", {}, "Match"), h("th", {}, "Matched decision"), h("th", {}, "Panel"))),
      h("tbody", {}, rows))));
}
/* Hand entry (pre-2015 cases, or a case the archive doesn't have): three judges and what each did. */
function manualEditor(p) {
  const m = st.manual[p.key] || { rows: [["", "j"], ["", "j"], ["", "j"]] };
  const set = () => { st.manual[p.key] = m; save(); p.manual = m; renderMatches(); renderResults(); };
  return h("div", { class: "manual" }, m.rows.map((r, i) => h("div", { class: "mrow" },
    judgeSelect(r[0], (e) => { r[0] = e.target.value; set(); }, h("option", { value: "OTHER", selected: r[0] === "OTHER" }, "Other judge (not listed)")),
    h("select", { onchange: (e) => { r[1] = e.target.value; set(); }, "aria-label": "Role" },
      [["w", "wrote the opinion"], ["j", "joined"], ["c", "concurred"], ["d", "dissented"], ["p", "dissented in part"]]
        .map(([v, t]) => h("option", { value: v, selected: r[1] === v }, t))))),
    h("div", { class: "hint" }, "No author chosen = per curiam."));
}

/* ---------- section 2: the panel ---------- */
function renderPickers() {
  $("pickers").replaceChildren(...[0, 1, 2].map((i) => h("label", {}, `Judge ${i + 1}`,
    judgeSelect(st.j[i], (e) => { st.j[i] = e.target.value; save(); renderResults(); }))));
}

/* ---------- section 3: cases sorted by what the panel's judges did ---------- */
const GROUPS = [
  ["w", "Written by a judge on your panel"],
  ["s", "A judge on your panel wrote separately (concurrence or dissent)"],
  ["j", "A judge on your panel joined, or sat on an unsigned decision"],
  ["n", "None of your judges"],
  ["x", "Not checked"],
];
function groupOf(roles, mine) {
  if (!roles) return "x";
  const ks = roles.filter(([n]) => mine.has(ident(n))).map(([, k, also]) => [k, also]);
  if (ks.some(([k]) => k === "w")) return "w";
  if (ks.some(([k, also]) => "cdp".includes(k) || also)) return "s";
  if (ks.length) return "j";
  return "n";
}
function issueLine(d) {
  const seen = new Set(), out = [];
  for (const r of byDecision[d] || []) {
    const iss = issueByCode[r[R.code]];
    if (!iss || seen.has(r[R.code])) continue;
    seen.add(r[R.code]);
    const fav = A.favored[r[R.favored]];
    let lab = fav === "side_a" ? iss.side_a_label : fav === "side_b" ? iss.side_b_label : fav === "mixed" ? "mixed" : "unclear";
    const ct = A.case_types[r[R.case_type]];   // generic labels ("for side A") name the side instead
    if (ct) lab = lab.replace(/\bside A\b/, sideText(shortSide(ct.side_a))).replace(/\bside B\b/, sideText(shortSide(ct.side_b)));
    out.push(`${iss.issue}: ${lab}`);
  }
  return out;
}
function renderResults() {
  const mine = new Set(st.j.filter(Boolean).map(ident));
  const sum = $("summary"), res = $("results");
  $("print-line").textContent = mine.size ? `Panel: ${listNames([...mine].map(titleName))}. Printed ${new Date().toLocaleString("en-US")}.` : "";
  if (!lines.length) { sum.replaceChildren(h("p", { class: "hint" }, "Paste your cases above and press “Match cases.”")); res.replaceChildren(); return; }
  if (!mine.size) { sum.replaceChildren(h("p", { class: "hint" }, "Choose your judges above to sort your cases.")); res.replaceChildren(); return; }
  const items = lines.map((p, n) => ({ p, n, roles: rolesOf(p) })).filter((it) => it.p.status !== "skip");
  for (const it of items) it.g = groupOf(it.roles, mine);
  // per judge: how many of the checked cases they wrote, wrote separately in, or joined
  const per = [...mine].map((m) => {
    const c = { w: 0, s: 0, j: 0 };
    for (const it of items) for (const [n, k, also] of it.roles || []) if (ident(n) === m) {
      if (k === "w") c.w++; if ("cdp".includes(k) || also) c.s++; if ("jure".includes(k)) c.j++;
    }
    return h("li", {}, h("strong", {}, titleName(m)), `: wrote ${c.w} · wrote separately ${c.s} · joined or sat on ${c.j}`);
  });
  const checked = items.filter((it) => it.g !== "x").length;
  sum.replaceChildren(h("ul", { class: "per-judge" }, per),
    h("p", { class: "hint" }, `${checked} of your cases checked against the panel; ${items.length - checked} not checked (not matched, entered without judges, or not Federal Circuit).`));
  res.replaceChildren(...GROUPS.map(([g, title]) => {
    const its = items.filter((it) => it.g === g);
    if (!its.length) return null;
    return h("div", { class: "group g-" + g },
      h("h3", {}, `${title} (${its.length})`),
      h("div", { class: "scroll" }, h("table", { class: "results" },
        h("thead", {}, h("tr", {}, h("th", { class: "num" }, "#"), h("th", {}, "Case"), h("th", {}, "Status"), h("th", {}, "Issues and outcomes"), h("th", {}, "Panel and roles"))),
        h("tbody", {}, its.map((it) => resultRow(it, mine))))));
  }).filter(Boolean));
}
function resultRow(it, mine) {
  const p = it.p, d = p.match && p.status !== "manual" ? p.match.d : null;
  const meta = d ? [`Decided ${fmtDate(d[F.date])}`]   // the matched name and appeal number are in the match table above
    : p.status === "manual" ? [it.roles ? "Panel entered by hand" : "Panel not entered yet"] : [REASON[p.status] || STATUS[p.status][0]];
  const status = d ? (d[F.rule36] ? "Rule 36 judgment" : d[F.precedential] ? "Precedential" : "Nonprecedential") : "";
  const issues = d ? issueLine(p.match.i) : [];
  const roles = it.roles || [];
  const panel = roles.length ? h("ul", { class: "roles" }, roles.map(([n, k, also]) => {
    const yours = mine.has(ident(n));
    const sep = "cdp".includes(k) || also;
    return h("li", { class: yours ? "yours" : "" },
      n === "OTHER" ? "Other judge" : titleName(ident(n)), " ",
      h("span", { class: "role" + (yours && sep ? " sep" : "") + (yours && k === "w" ? " wrote" : "") }, ROLE[k] + (also ? ` and ${ROLE[also]}` : "")));
  })) : h("span", { class: "muted" }, "—");
  return h("tr", {},
    h("td", { class: "num muted" }, it.n + 1),
    h("td", { class: "case" }, h("div", { class: "yours" }, p.text || p.raw),
      h("div", { class: "small muted" }, meta, d && d[F.pdf] ? [" · ", h("a", { href: d[F.pdf], target: "_blank", rel: "noopener" }, "PDF")] : "")),
    h("td", { class: "status", "data-label": "Status" }, status ? h("span", { class: "prec" + (d[F.precedential] ? " is-prec" : "") }, status) : h("span", { class: "muted" }, "—"),
      d && d[F.en_banc] ? h("div", { class: "small muted" }, "En banc: who joined which opinion is not recorded.") : null),
    h("td", { class: "issues", "data-label": "Issues and outcomes" }, issues.length
      ? h("ul", { class: "issue-list" }, issues.map((x) => h("li", {}, x)))
      : h("span", { class: "muted" }, d && d[F.rule36] ? "None (no opinion)" : "—")),
    h("td", { class: "panel", "data-label": "Panel and roles" }, panel));
}

/* ---------- wiring ---------- */
function update() { parseAll(); renderMatches(); renderResults(); }
async function main() {
  load(); linkFromHash();
  try { A = await fetch("data/archive.json").then((r) => r.json()); }
  catch (e) { $("status").textContent = "Could not load the data file."; return; }
  F = Object.fromEntries(A.decision_fields.map((n, i) => [n, i]));
  R = Object.fromEntries(A.ruling_fields.map((n, i) => [n, i]));
  for (const r of A.rulings) (byDecision[r[0]] = byDecision[r[0]] || []).push(r);
  for (const i of A.issues) issueByCode[i.code] = i;
  $("status").textContent = `Decisions from ${fmtDate("2015-01-01")} through ${fmtDate(A.meta.latest_decision)}.`;
  prepare(); buildJudgeOpts();
  $("paste").value = st.text;
  $("match").onclick = () => { st.text = $("paste").value; save(); update(); };
  $("clear-list").onclick = () => {
    if (st.text.trim() && !confirm("Clear your list of cases from this browser?")) return;
    st.text = ""; st.picks = {}; st.manual = {}; $("paste").value = ""; save(); update(); $("link-box").hidden = true;
  };
  $("clear-judges").onclick = () => { st.j = ["", "", ""]; save(); renderPickers(); renderResults(); };
  $("print").onclick = () => window.print();
  $("copy-link").onclick = async () => {
    st.text = $("paste").value; save();
    const url = location.origin + location.pathname + "#list=" + toB64(JSON.stringify({ text: st.text, picks: st.picks, manual: st.manual }));
    const box = $("link-box"); box.value = url; box.hidden = false; box.select();
    try { await navigator.clipboard.writeText(url); $("link-status").textContent = "Copied. Anyone with this link can see your list."; }
    catch (e) { $("link-status").textContent = "Copy the link from the box below. Anyone with it can see your list."; }
  };
  renderPickers(); update();
}
main();
