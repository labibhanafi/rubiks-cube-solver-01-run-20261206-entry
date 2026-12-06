// Rubik's Cube solver — entry for make.fun rubiks-cube-solver-01-run-20261206.
// Written in-session, 6 Dec 2026. Single self-contained main.ts (Node 22,
// stdlib only, no network, no clock, fully deterministic — the whole set is
// budgeted in node counts from one shared pool, never by wall time, so two
// runs write byte-identical solutions).
//
// Method: Kociemba two-phase over twist/flip/slice (phase 1) and
// cornerPerm/UDedgePerm/slicePerm (phase 2), with BFS pruning tables built
// at startup; an exact depth-7 phase-2 ball (meet-in-the-middle tail) that
// makes the phase-2 bound exact inside the ball; endpoint audits that
// collect phase-1 endpoints per depth, deduplicate them and try them
// best-first with a slack-capped IDA*; and 12 symmetry variants per cube
// (three two-phase axes, plain / mirrored / inverted). Every candidate is
// replay-verified on the original cube before acceptance, and same-face
// moves at the phase-1/phase-2 seam are merged before writing.
// SPDX-License-Identifier: MIT
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);

// The six quarter-turn face moves in cubie form (Kociemba's cube model,
// as in cubejs 1.3.2, MIT). cp/co: 8 corners; ep/eo: 12 edges.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function compose(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

const IDENTITY = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };

const MOVES = [];
for (let f = 0; f < 6; f++) {
  const q = BASIC[f], h = compose(q, q), c = compose(h, q);
  MOVES.push(q, h, c);
}
function applyMove(s, m) { return compose(s, MOVES[m]); }
function invertState(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[s.cp[i]] = i; co[s.cp[i]] = (3 - s.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[s.ep[i]] = i; eo[s.ep[i]] = s.eo[i]; }
  return { cp, co, ep, eo };
}
function invertMove(m) { const f = (m / 3) | 0, p = m % 3; return f * 3 + (p === 1 ? 1 : 2 - p); }
function eqState(a, b) {
  for (let i = 0; i < 8; i++) if (a.cp[i] !== b.cp[i] || a.co[i] !== b.co[i]) return false;
  for (let i = 0; i < 12; i++) if (a.ep[i] !== b.ep[i] || a.eo[i] !== b.eo[i]) return false;
  return true;
}

// Facelet positions (Kociemba order, faces U R F D L B) of each cubie.
const CORNER_FACELETS = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELETS = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLORS = CORNER_FACELETS.map((fs) => fs.map((x) => FACES[(x / 9) | 0]));
const EDGE_COLORS = EDGE_FACELETS.map((fs) => fs.map((x) => FACES[(x / 9) | 0]));

function parseCube(str) {
  const s = str.trim();
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const got = CORNER_FACELETS[i].map((x) => s[x]);
    let cubie = -1, ori = 0;
    for (let j = 0; j < 8 && cubie < 0; j++) {
      const want = CORNER_COLORS[j];
      if (want.includes(got[0]) && want.includes(got[1]) && want.includes(got[2])) {
        cubie = j;
        while (got[ori] !== want[0]) ori++;
      }
    }
    cp[i] = cubie; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const got = EDGE_FACELETS[i].map((x) => s[x]);
    let cubie = -1, ori = 0;
    for (let j = 0; j < 12 && cubie < 0; j++) {
      const want = EDGE_COLORS[j];
      if (want.includes(got[0]) && want.includes(got[1])) { cubie = j; ori = got[0] === want[0] ? 0 : 1; }
    }
    ep[i] = cubie; eo[i] = ori;
  }
  return { cp, co, ep, eo };
}

// ---- Coordinates, move tables, pruning tables ----
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permRank(p) {
  const n = p.length; let r = 0;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; r += c * FACT[n - 1 - i]; }
  return r;
}
function permUnrank(r, n) {
  const p = [], avail = Array.from({ length: n }, (_, i) => i);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i], k = (r / f) | 0; r -= k * f; p.push(avail.splice(k, 1)[0]); }
  return p;
}
const twistOf = (co) => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; };

// Slice coordinate: which 4 of the 12 edge slots hold the middle-layer edges.
const SLICE_RANK = new Int16Array(4096).fill(-1);
const SLICE_MASKS = [];
{
  const home = (1 << 8) | (1 << 9) | (1 << 10) | (1 << 11);
  SLICE_RANK[home] = 0; SLICE_MASKS.push(home);
  for (let m = 0; m < 4096; m++) {
    let bits = 0; for (let x = m; x; x &= x - 1) bits++;
    if (bits === 4 && m !== home) { SLICE_RANK[m] = SLICE_MASKS.length; SLICE_MASKS.push(m); }
  }
}
function sliceOf(ep) {
  let mask = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) mask |= 1 << i;
  return SLICE_RANK[mask];
}
const slicePermOf = (ep) => permRank([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
const udEdgePermOf = (ep) => permRank(ep.slice(0, 8));

function repTwist(t) { const s = { cp: IDENTITY.cp.slice(), co: new Array(8).fill(0), ep: IDENTITY.ep.slice(), eo: new Array(12).fill(0) }; let sum = 0; for (let i = 6; i >= 0; i--) { s.co[i] = t % 3; t = (t / 3) | 0; sum += s.co[i]; } s.co[7] = (3 - (sum % 3)) % 3; return s; }
function repFlip(f) { const s = { cp: IDENTITY.cp.slice(), co: new Array(8).fill(0), ep: IDENTITY.ep.slice(), eo: new Array(12).fill(0) }; let sum = 0; for (let i = 10; i >= 0; i--) { s.eo[i] = f % 2; f = (f / 2) | 0; sum += s.eo[i]; } s.eo[11] = sum % 2; return s; }
function repSlice(r) {
  const s = { cp: IDENTITY.cp.slice(), co: new Array(8).fill(0), ep: new Array(12), eo: new Array(12).fill(0) };
  const mask = SLICE_MASKS[r]; let a = 0, b = 8;
  for (let i = 0; i < 12; i++) s.ep[i] = (mask >> i) & 1 ? b++ : a++;
  return s;
}
function repCornerPerm(r) { return { cp: permUnrank(r, 8), co: new Array(8).fill(0), ep: IDENTITY.ep.slice(), eo: new Array(12).fill(0) }; }
function repUDEdgePerm(r) { return { cp: IDENTITY.cp.slice(), co: new Array(8).fill(0), ep: permUnrank(r, 8).concat([8, 9, 10, 11]), eo: new Array(12).fill(0) }; }
function repSlicePerm(r) { return { cp: IDENTITY.cp.slice(), co: new Array(8).fill(0), ep: [0, 1, 2, 3, 4, 5, 6, 7].concat(permUnrank(r, 4).map((x) => x + 8)), eo: new Array(12).fill(0) }; }

function buildMoveTable(size, rep, coord) {
  const tab = new Uint16Array(size * 18);
  for (let c = 0; c < size; c++) {
    const s = rep(c);
    for (let m = 0; m < 18; m++) tab[c * 18 + m] = coord(applyMove(s, m));
  }
  return tab;
}
const twistMove = buildMoveTable(2187, repTwist, (s) => twistOf(s.co));
const flipMove = buildMoveTable(2048, repFlip, (s) => flipOf(s.eo));
const sliceMove = buildMoveTable(495, repSlice, (s) => sliceOf(s.ep));
const cornerMove = buildMoveTable(40320, repCornerPerm, (s) => permRank(s.cp));
const udEdgeMove = buildMoveTable(40320, repUDEdgePerm, (s) => udEdgePermOf(s.ep));
const slicePermMove = buildMoveTable(24, repSlicePerm, (s) => slicePermOf(s.ep));

function buildPruning(sizeA, sizeB, moveA, moveB, moves) {
  const tab = new Uint8Array(sizeA * sizeB).fill(255);
  tab[0] = 0;
  const queue = new Int32Array(sizeA * sizeB);
  let qh = 0, qt = 0; queue[qt++] = 0;
  while (qh < qt) {
    const cur = queue[qh++], a = (cur / sizeB) | 0, b = cur % sizeB, d = tab[cur] + 1;
    for (const m of moves) {
      const nxt = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (tab[nxt] === 255) { tab[nxt] = d; queue[qt++] = nxt; }
    }
  }
  return tab;
}
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const prunTS = buildPruning(2187, 495, twistMove, sliceMove, ALL_MOVES);
const prunFS = buildPruning(2048, 495, flipMove, sliceMove, ALL_MOVES);
const prunTF = buildPruning(2187, 2048, twistMove, flipMove, ALL_MOVES);
const prunCP = buildPruning(40320, 24, cornerMove, slicePermMove, P2_MOVES);
const prunEP = buildPruning(40320, 24, udEdgeMove, slicePermMove, P2_MOVES);

// ---- Exact depth-7 phase-2 ball (meet-in-the-middle tail) ----
// Every phase-2 subgroup state within 7 moves of solved, with its exact
// distance, in an open-addressing hash keyed by (cornerPerm, udEdgePerm,
// slicePerm). Inside the ball the phase-2 bound is exact, which collapses
// the tail of every phase-2 search.
const BALL_DEPTH = 7;
const ballCap = 1 << 21;
const ballKeys = new Float64Array(ballCap);
const ballDist = new Uint8Array(ballCap);
function ballSlot(key) {
  let h = Math.imul(key % 4294967296, 2654435761) ^ Math.imul(Math.floor(key / 4294967296), 2246822519);
  let slot = h & (ballCap - 1);
  while (ballKeys[slot] !== 0 && ballKeys[slot] !== key + 1) slot = (slot + 1) & (ballCap - 1);
  return slot;
}
function ballGet(cp, ep, sp) {
  const key = (cp * 40320 + ep) * 24 + sp;
  const slot = ballSlot(key);
  return ballKeys[slot] === 0 ? -1 : ballDist[slot];
}
{
  const s0 = ballSlot(0);
  ballKeys[s0] = 1; ballDist[s0] = 0;
  let frontier = [[0, 0, 0]];
  for (let d = 1; d <= BALL_DEPTH; d++) {
    const next = [];
    for (const [cp, ep, sp] of frontier) {
      for (const m of P2_MOVES) {
        const cp2 = cornerMove[cp * 18 + m], ep2 = udEdgeMove[ep * 18 + m], sp2 = slicePermMove[sp * 18 + m];
        const key = (cp2 * 40320 + ep2) * 24 + sp2;
        const slot = ballSlot(key);
        if (ballKeys[slot] === 0) { ballKeys[slot] = key + 1; ballDist[slot] = d; next.push([cp2, ep2, sp2]); }
      }
    }
    frontier = next;
  }
}

// ---- Search: node budget is the only cutoff (deterministic) ----
const ABORT = { tag: 'abort' };
const counter = { used: 0 };

function nextList(moves) {
  const out = [];
  for (let pf = -1; pf < 6; pf++) {
    out.push(moves.filter((m) => {
      const f = (m / 3) | 0;
      return f !== pf && !(f === (pf ^ 3) && f < pf);
    }));
  }
  return out;
}
const NEXT1 = nextList(ALL_MOVES);
const NEXT2 = nextList(P2_MOVES);
function orderedNext(facePriority) {
  return NEXT1.map((list) => list.slice().sort((a, b) =>
    (facePriority[(a / 3) | 0] - facePriority[(b / 3) | 0]) || (a % 3 - b % 3)));
}
const NEXT1_ORDERS = [
  NEXT1,
  orderedNext([2, 2, 0, 0, 1, 1]),
  orderedNext([1, 1, 2, 2, 0, 0]),
];

const p2path = new Int8Array(32);
let p2tt = new Map();
const P2TT_CAP = 1200000;
function dfs2(cp, ep, sp, depth, prevFace, limit) {
  if (counter.used > limit) throw ABORT;
  counter.used++;
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  let bound = Math.max(prunCP[cp * 24 + sp], prunEP[ep * 24 + sp]);
  const bd = ballGet(cp, ep, sp);
  if (bd > bound) bound = bd;
  if (bound > depth) return false;
  const key = ((cp * 40320 + ep) * 24 + sp) * 8 + (prevFace + 1);
  if ((p2tt.get(key) ?? -1) >= depth) return false;
  const moves = NEXT2[prevFace + 1];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    p2path[depth] = m;
    if (dfs2(cornerMove[cp * 18 + m], udEdgeMove[ep * 18 + m], slicePermMove[sp * 18 + m], depth - 1, (m / 3) | 0, limit)) return true;
  }
  if (p2tt.size < P2TT_CAP && (p2tt.get(key) ?? -1) < depth) p2tt.set(key, depth);
  return false;
}
function phase2Search(cp, ep, sp, cap, limit) {
  const lb = Math.max(prunCP[cp * 24 + sp], prunEP[ep * 24 + sp], ballGet(cp, ep, sp));
  for (let d = lb; d <= cap; d++) {
    if (dfs2(cp, ep, sp, d, -1, limit)) {
      const out = [];
      for (let i = d; i >= 1; i--) out.push(p2path[i]);
      return out;
    }
  }
  return null;
}

const p1path = new Int8Array(32);
let enumTopDepth = 0;
let enumStartState = null;
const goalCpArr = new Int8Array(8), goalEpArr = new Int8Array(12);
const repA = new Int8Array(8), repB = new Int8Array(8), repC = new Int8Array(12), repD = new Int8Array(12);
let goalCp = goalCpArr, goalEp = goalEpArr;
function replayPath(d1) {
  let cpS = repA, cpT = repB, epS = repC, epT = repD;
  for (let i = 0; i < 8; i++) cpS[i] = enumStartState.cp[i];
  for (let i = 0; i < 12; i++) epS[i] = enumStartState.ep[i];
  for (let lvl = d1; lvl >= 1; lvl--) {
    const mv = MOVES[p1path[lvl]];
    for (let k = 0; k < 8; k++) cpT[k] = cpS[mv.cp[k]];
    for (let k = 0; k < 12; k++) epT[k] = epS[mv.ep[k]];
    const tc = cpS; cpS = cpT; cpT = tc;
    const te = epS; epS = epT; epT = te;
  }
  for (let i = 0; i < 8; i++) goalCpArr[i] = cpS[i];
  for (let i = 0; i < 12; i++) goalEpArr[i] = epS[i];
}
function enumPhase1(t, f, s, depth, prevFace, cb, limit, next = NEXT1) {
  if (counter.used > limit) throw ABORT;
  counter.used++;
  const bound = Math.max(prunTS[t * 495 + s], prunFS[f * 495 + s], prunTF[t * 2048 + f]);
  if (bound > depth) return false;
  if (depth === 0) {
    if (t !== 0 || f !== 0 || s !== 0) return false;
    replayPath(enumTopDepth);
    return cb();
  }
  const moves = next[prevFace + 1];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    p1path[depth] = m;
    if (enumPhase1(twistMove[t * 18 + m], flipMove[f * 18 + m], sliceMove[s * 18 + m], depth - 1, (m / 3) | 0, cb, limit, next)) return true;
  }
  return false;
}
function mergeMoves(moves) {
  const stack = [];
  for (const m of moves) {
    const f = (m / 3) | 0, p = m % 3;
    const top = stack[stack.length - 1];
    if (top !== undefined && ((top / 3) | 0) === f) {
      const sum = ((top % 3) + 1) + (p + 1);
      stack.pop();
      const q = sum % 4;
      if (q !== 0) stack.push(f * 3 + (q - 1));
    } else stack.push(m);
  }
  return stack;
}

// ---- Two attack modes ----
// attackQuick: first solution found, phase-1 depth increasing, phase-2
// capped so total stays under 24 moves. attackImprove: given a best
// length, enumerate phase-1 endpoints for the depths that could beat it,
// deduplicate, try them best-first by phase-2 lower bound with a
// slack-capped IDA* — failures stay cheap, the scan continues until the
// bound proves nothing better remains.
function attackQuick(state, limit) {
  p2tt = new Map();
  const t0 = twistOf(state.co), f0 = flipOf(state.eo), s0 = sliceOf(state.ep);
  const tried = new Map();
  let answer = null;
  for (let d1 = 0; d1 <= 13 && !answer; d1++) {
    const cap = 24 - d1;
    enumTopDepth = d1; enumStartState = state;
    try {
      enumPhase1(t0, f0, s0, d1, -1, () => {
        const cpr = permRank(goalCp), epr = udEdgePermOf(goalEp), spr = slicePermOf(goalEp);
        const lb = Math.max(prunCP[cpr * 24 + spr], prunEP[epr * 24 + spr]);
        if (lb > cap) return false;
        const key = (cpr * 40320 + epr) * 24 + spr;
        if ((tried.get(key) ?? -1) >= cap) return false;
        const attemptLimit = Math.min(limit, counter.used + 500000);
        let sol2 = null, aborted = false;
        try { sol2 = phase2Search(cpr, epr, spr, cap, attemptLimit); }
        catch (e) {
          if (e !== ABORT) throw e;
          aborted = true;
        }
        if (!aborted) tried.set(key, cap);
        if (sol2) {
          answer = [];
          for (let i = d1; i >= 1; i--) answer.push(p1path[i]);
          answer = mergeMoves(answer.concat(sol2));
          return true;
        }
        return false;
      }, limit);
    } catch (e) { if (e !== ABORT) throw e; break; }
  }
  return answer;
}

const SLACK = 4;
function attackImprove(state, bestLen, limit, maxD1, order = 0, slack = SLACK) {
  p2tt = new Map();
  const t0 = twistOf(state.co), f0 = flipOf(state.eo), s0 = sliceOf(state.ep);
  const failedCap = new Map();
  const minD1 = Math.max(0, bestLen - 1 - 14);
  const cand = [];
  const seen = new Set();
  const collectLimit = counter.used + Math.floor((limit - counter.used) * (maxD1 >= 13 ? 0.55 : 0.7));
  for (let d1 = minD1; d1 <= maxD1; d1++) {
    const capHere = bestLen - 1 - d1;
    if (capHere < 0) break;
    enumTopDepth = d1; enumStartState = state;
    try {
      enumPhase1(t0, f0, s0, d1, -1, () => {
        const cpr = permRank(goalCp), epr = udEdgePermOf(goalEp), spr = slicePermOf(goalEp);
        const lb = Math.max(prunCP[cpr * 24 + spr], prunEP[epr * 24 + spr]);
        if (lb > capHere) return false;
        const key = (cpr * 40320 + epr) * 24 + spr;
        if (!seen.has(key)) {
          seen.add(key);
          const path = new Int8Array(d1);
          for (let i = 0; i < d1; i++) path[i] = p1path[d1 - i];
          cand.push({ d1, lb, path, cpr, epr, spr, key });
        }
        return false;
      }, collectLimit, NEXT1_ORDERS[order]);
    } catch (e) { if (e !== ABORT) throw e; break; }
    if (counter.used >= collectLimit) break;
  }
  cand.sort((a, b) => (a.d1 + a.lb - b.d1 - b.lb) || (a.lb - b.lb) || (a.key - b.key));
  let best = null, curBest = bestLen;
  for (const c of cand) {
    if (c.d1 + c.lb >= curBest) break;
    const cap = Math.min(curBest - 1 - c.d1, c.lb + slack);
    if (cap < c.lb) continue;
    if ((failedCap.get(c.key) ?? -1) >= cap) continue;
    const attemptLimit = Math.min(limit, counter.used + 3000000);
    let sol2 = null, aborted = false;
    try { sol2 = phase2Search(c.cpr, c.epr, c.spr, cap, attemptLimit); }
    catch (e) {
      if (e !== ABORT) throw e;
      aborted = true;
      if (counter.used > limit) break;
    }
    if (!aborted) failedCap.set(c.key, cap);
    if (sol2) {
      best = mergeMoves(Array.from(c.path).concat(sol2));
      curBest = best.length;
    }
    if (counter.used > limit) break;
  }
  return best;
}

// ---- Symmetry variants ----
// Each facelet has a 3D position and an outward normal; a cube rotation /
// reflection maps positions and normals, which gives both the facelet
// permutation and the face map (hence the move map; reflections flip move
// powers on the way back). Three axes (identity, x-mirror, and two
// 90-degree rotations with their mirrors) x plain/inverted = 12 variants.
function faceletFrame(i) {
  const face = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
  switch (face) {
    case 0: return [[c - 1, 1, r - 1], [0, 1, 0]];
    case 1: return [[1, 1 - r, 1 - c], [1, 0, 0]];
    case 2: return [[c - 1, 1 - r, 1], [0, 0, 1]];
    case 3: return [[c - 1, -1, 1 - r], [0, -1, 0]];
    case 4: return [[-1, 1 - r, c - 1], [-1, 0, 0]];
    default: return [[1 - c, 1 - r, -1], [0, 0, -1]];
  }
}
function frameIndex(pos, nrm) {
  const face = nrm[1] === 1 ? 0 : nrm[0] === 1 ? 1 : nrm[2] === 1 ? 2 : nrm[1] === -1 ? 3 : nrm[0] === -1 ? 4 : 5;
  let r, c;
  if (face === 0) { c = pos[0] + 1; r = pos[2] + 1; }
  else if (face === 3) { c = pos[0] + 1; r = 1 - pos[2]; }
  else if (face === 2) { c = pos[0] + 1; r = 1 - pos[1]; }
  else if (face === 5) { c = 1 - pos[0]; r = 1 - pos[1]; }
  else if (face === 1) { c = 1 - pos[2]; r = 1 - pos[1]; }
  else { c = pos[2] + 1; r = 1 - pos[1]; }
  return face * 9 + r * 3 + c;
}
const NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function buildSymmetry(M, improper) {
  const perm = new Int8Array(54);
  const faceMap = new Int8Array(6);
  for (let i = 0; i < 54; i++) {
    const [p, n] = faceletFrame(i);
    perm[frameIndex(M(p), M(n))] = i;
  }
  for (let f = 0; f < 6; f++) {
    const n2 = M(NORMAL[f]);
    for (let g = 0; g < 6; g++) if (NORMAL[g][0] === n2[0] && NORMAL[g][1] === n2[1] && NORMAL[g][2] === n2[2]) faceMap[g] = f;
  }
  const moveMap = new Int8Array(18);
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0, p = m % 3;
    moveMap[m] = faceMap[f] * 3 + (improper ? (p === 1 ? 1 : 2 - p) : p);
  }
  return { perm, moveMap };
}
const SYMMETRIES = [
  null,
  buildSymmetry(([x, y, z]) => [-x, y, z], true),
  buildSymmetry(([x, y, z]) => [x, -z, y], false),
  buildSymmetry(([x, y, z]) => [-x, -z, y], true),
  buildSymmetry(([x, y, z]) => [-y, x, z], false),
  buildSymmetry(([x, y, z]) => [y, x, z], true),
];

function makeJob(id, str) {
  const base = parseCube(str);
  const raw = str.trim();
  const variants = [];
  for (const sym of SYMMETRIES) {
    let st = base, moveMap = null;
    if (sym) {
      const t = new Array(54);
      for (let j = 0; j < 54; j++) t[j] = raw[sym.perm[j]];
      st = parseCube(t.join(''));
      moveMap = sym.moveMap;
    }
    variants.push({ st, moveMap, inv: false });
    variants.push({ st: invertState(st), moveMap, inv: true });
  }
  return { id, str, base, variants, best: null, bestVi: -1, perVi: new Map() };
}
function toOriginal(job, v, moves) {
  let out = v.inv ? moves.slice().reverse().map(invertMove) : moves.slice();
  if (v.moveMap) out = out.map((m) => v.moveMap[m]);
  return out;
}
function solvesJob(job, moves) {
  let s = job.base;
  for (const m of moves) s = applyMove(s, m);
  return eqState(s, IDENTITY);
}

// ---- Set-level driver: one shared node pool, worst-first passes ----
// One shared node pool for the whole set. Sized so the worst set still
// finishes well inside the grader's 60 s wall on a single CPU: at 600M
// nodes this VM (contended, load ~4) took 50–54 s per set, too close to
// the wall — 600M keeps the same search order and only truncates the
// least productive late pours.
const pool = { left: 600000000 };
function runAudit(job, vi, budget, maxD1, order = 0, slack = SLACK) {
  if (!job.best || job.best.length <= 15) return;
  const limit = Math.min(budget, pool.left);
  if (limit <= 0) return;
  counter.used = 0;
  const got = attackImprove(job.variants[vi].st, job.best.length, limit, maxD1, order, slack);
  pool.left -= counter.used;
  if (got) {
    const mapped = toOriginal(job, job.variants[vi], got);
    if (mapped.length < job.best.length && solvesJob(job, mapped)) {
      job.best = mapped;
      job.bestVi = vi;
    }
    const prev = job.perVi.get(vi);
    if (prev === undefined || mapped.length < prev) job.perVi.set(vi, mapped.length);
  }
}
function runQuick(job, vi, budget) {
  const limit = Math.min(budget, pool.left);
  if (limit <= 0) return;
  counter.used = 0;
  const got = attackQuick(job.variants[vi].st, limit);
  pool.left -= counter.used;
  if (got) {
    const mapped = toOriginal(job, job.variants[vi], got);
    if (solvesJob(job, mapped) && (!job.best || mapped.length < job.best.length)) {
      job.best = mapped;
      job.bestVi = vi;
      job.perVi.set(vi, mapped.length);
    }
  }
}
function solveJobs(jobs) {
  const worstFirst = () => jobs.slice().sort((a, b) =>
    ((b.best ? b.best.length : 99) - (a.best ? a.best.length : 99)) || (a.id < b.id ? -1 : 1));
  for (const job of jobs) runQuick(job, 0, 4000000);
  for (const job of jobs) if (!job.best) runQuick(job, 1, 12000000);
  for (const job of jobs) { runAudit(job, 0, 16000000, 12); runAudit(job, 1, 16000000, 12); }
  for (const job of worstFirst()) if (job.best && job.best.length >= 18) { runAudit(job, 2, 13000000, 12); runAudit(job, 3, 13000000, 12); }
  for (const job of worstFirst()) if (job.best && job.best.length >= 17) { runAudit(job, 4, 13000000, 12); runAudit(job, 5, 13000000, 12); runAudit(job, 8, 13000000, 12); runAudit(job, 9, 13000000, 12); }
  for (const job of worstFirst()) {
    if (!job.best) continue;
    if (job.best.length >= 19) runAudit(job, job.bestVi, 54000000, 13, 0, 5);
    else if (job.best.length === 18) runAudit(job, job.bestVi, 33000000, 12);
  }
  for (const job of worstFirst()) {
    if (!job.best || job.best.length !== 19) continue;
    const ranked = [...job.perVi.entries()].sort((a, b) => (a[1] - b[1]) || (a[0] - b[0]));
    const second = ranked.find(([vi]) => vi !== job.bestVi);
    runAudit(job, second ? second[0] : 1, 33000000, 13, 0, 5);
  }
  let longPoured = false;
  for (const job of worstFirst()) {
    if (job.best && job.best.length >= 20) { runAudit(job, 1, longPoured ? 165000000 : 270000000, 13, 0, 6); longPoured = true; }
  }
  for (const job of worstFirst()) {
    if (job.best && job.best.length === 19 && job.bestVi === 0) runAudit(job, 1, 81000000, 13, 0, 6);
  }
  for (const job of jobs) if (!job.best) { runQuick(job, 0, 24000000); if (!job.best) runQuick(job, 1, 36000000); }
}

// ---- Entry point ----
const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
mkdirSync(outputDir, { recursive: true });
const ids = readdirSync(inputDir, { withFileTypes: true })
  .filter((d) => d.isDirectory()).map((d) => d.name).sort();
const jobs = ids.map((id) => makeJob(id, readFileSync(inputDir + '/' + id + '/cube.txt', 'utf8')));
solveJobs(jobs);
for (const job of jobs) {
  mkdirSync(outputDir + '/' + job.id, { recursive: true });
  writeFileSync(outputDir + '/' + job.id + '/solution.txt', (job.best ?? []).map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
