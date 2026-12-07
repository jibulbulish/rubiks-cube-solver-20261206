// Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// Own two-phase solver (Kociemba's algorithm, implemented from scratch):
// own coordinates, move tables, pruning tables (BFS at startup) and search.
// Phase 1 drives (twist, flip, slice) to the subgroup H; phase 2 finishes
// inside H with an iterative-deepening search that finds each H-state's
// shortest completion. The phase-1 tree is explored once per cube (not once
// per target length), tracking the best solution found.
// Each cube is also solved in 3 more views (its inverse, and the cube seen
// from the F/B axis, forward and inverse); the shortest valid solution wins.
// Deterministic: every budget is a node count, never the wall clock.
// Node 22, standard library only, no dependencies.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// The six face turns as cubie permutations and orientation changes
// (the kit's cube.mjs move definitions: faces U,R,F,D,L,B).
const FACES = 'URFDLB';
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Facelet string (Kociemba order U,R,F,D,L,B) -> cubie state, or null.
const _f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [_f('U', 9), _f('R', 1), _f('F', 3)], [_f('U', 7), _f('F', 1), _f('L', 3)],
  [_f('U', 1), _f('L', 1), _f('B', 3)], [_f('U', 3), _f('B', 1), _f('R', 3)],
  [_f('D', 3), _f('F', 9), _f('R', 7)], [_f('D', 1), _f('L', 9), _f('F', 7)],
  [_f('D', 7), _f('B', 9), _f('L', 7)], [_f('D', 9), _f('R', 9), _f('B', 7)],
];
const EDGE_FACELET = [
  [_f('U', 6), _f('R', 2)], [_f('U', 8), _f('F', 2)], [_f('U', 4), _f('L', 2)], [_f('U', 2), _f('B', 2)],
  [_f('D', 6), _f('R', 8)], [_f('D', 2), _f('F', 8)], [_f('D', 4), _f('L', 8)], [_f('D', 8), _f('B', 8)],
  [_f('F', 6), _f('R', 4)], [_f('F', 4), _f('L', 6)], [_f('B', 6), _f('L', 4)], [_f('B', 4), _f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function faceletsToCubie(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------- coordinates
// twist (3^7), flip (2^11), slice (colex rank of the 4 slice-edge slots),
// cp (Lehmer of corner perm), ep8 (Lehmer of the 8 U/D edges),
// sperm (Lehmer of the 4 slice edges), urtoul / ubtodf (rank of the
// positions of 3 chosen U/D edges among the 8 U/D slots).
function encodeAll(cp, co, ep, eo) {
  let twist = 0, flip = 0;
  for (let i = 6; i >= 0; i--) twist = twist * 3 + co[i];
  for (let i = 10; i >= 0; i--) flip = flip * 2 + eo[i];
  let slice = 0, k = 0;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) slice += cnk(i, ++k);
  let cpIdx = 0;
  for (let i = 0; i < 8; i++) { let c = 0; for (let j = i + 1; j < 8; j++) if (cp[j] < cp[i]) c++; cpIdx += c * FACT[7 - i]; }
  let ep8Idx = 0;
  for (let i = 0; i < 8; i++) { let c = 0; for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) c++; ep8Idx += c * FACT[7 - i]; }
  let spermIdx = 0;
  for (let i = 0; i < 4; i++) { let c = 0; for (let j = i + 1; j < 4; j++) if (ep[8 + j] < ep[8 + i]) c++; spermIdx += c * FACT[3 - i]; }
  const pos = new Array(12);
  for (let i = 0; i < 12; i++) pos[ep[i]] = i;
  const rank3 = (e0, e1, e2) => {
    const a = pos[e0], b = pos[e1], c = pos[e2];
    const bp = b - (b > a ? 1 : 0);
    const cp2 = c - (c > a ? 1 : 0) - (c > b ? 1 : 0);
    return a * 42 + bp * 6 + cp2;
  };
  return { twist, flip, slice, cp: cpIdx, ep8: ep8Idx, sperm: spermIdx, urtoul: rank3(0, 1, 2), ubtodf: rank3(3, 4, 5) };
}
function lehmerDecode(idx, n) {
  const avail = []; for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const q = (idx / f) | 0; idx -= q * f; out[i] = avail.splice(q, 1)[0]; }
  return out;
}
function unrank3(idx) {
  const a = (idx / 42) | 0; let r = idx % 42;
  const bp = (r / 6) | 0; const cp2 = r % 6;
  let b = bp; if (b >= a) b++;
  const lo = Math.min(a, b), hi = Math.max(a, b);
  let c = cp2; if (c >= lo) c++; if (c >= hi) c++;
  return [a, b, c];
}
function sliceDecode(idx) {
  let rem = idx; const pos = [];
  for (let k = 4; k >= 1; k--) { let p = k - 1; while (cnk(p + 1, k) <= rem) p++; pos.push(p); rem -= cnk(p, k); }
  return pos;
}
// Solved-state coordinates (slice is 494 and ubtodf 147 in these encodings).
const SOLVED = { twist: 0, flip: 0, slice: 494, cp: 0, ep8: 0, sperm: 0, urtoul: 0, ubtodf: 147 };

// ---------------------------------------------------------------- move tables
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U,U2,U',D,D2,D',R2,L2,F2,B2
const _t8 = new Array(8), _t12 = new Array(12);
function basicCo(co, face) {
  const m = BASIC[face];
  for (let i = 0; i < 8; i++) _t8[i] = co[i];
  for (let to = 0; to < 8; to++) co[to] = (_t8[m.cp[to]] + m.co[to]) % 3;
}
function basicEo(eo, face) {
  const m = BASIC[face];
  for (let i = 0; i < 12; i++) _t12[i] = eo[i];
  for (let to = 0; to < 12; to++) eo[to] = (_t12[m.ep[to]] + m.eo[to]) % 2;
}
function basicCp(cp, face) {
  const m = BASIC[face];
  for (let i = 0; i < 8; i++) _t8[i] = cp[i];
  for (let to = 0; to < 8; to++) cp[to] = _t8[m.cp[to]];
}
function basicEp(ep, face) {
  const m = BASIC[face];
  for (let i = 0; i < 12; i++) _t12[i] = ep[i];
  for (let to = 0; to < 12; to++) ep[to] = _t12[m.ep[to]];
}
function moveCo(co, m) { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) basicCo(co, f); }
function moveEo(eo, m) { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) basicEo(eo, f); }
function moveCp(cp, m) { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) basicCp(cp, f); }
function moveEp(ep, m) { const f = (m / 3) | 0; for (let k = 0; k <= m % 3; k++) basicEp(ep, f); }
function encTwist(co) { let t = 0; for (let i = 6; i >= 0; i--) t = t * 3 + co[i]; return t; }
function encFlip(eo) { let t = 0; for (let i = 10; i >= 0; i--) t = t * 2 + eo[i]; return t; }
function encSlice(ep) { let s = 0, k = 0; for (let i = 0; i < 12; i++) if (ep[i] >= 8) s += cnk(i, ++k); return s; }
function encCp(cp) { let r = 0; for (let i = 0; i < 8; i++) { let c = 0; for (let j = i + 1; j < 8; j++) if (cp[j] < cp[i]) c++; r += c * FACT[7 - i]; } return r; }
function encEp8(ep) { let r = 0; for (let i = 0; i < 8; i++) { let c = 0; for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) c++; r += c * FACT[7 - i]; } return r; }
function encSperm(ep) { let r = 0; for (let i = 0; i < 4; i++) { let c = 0; for (let j = i + 1; j < 4; j++) if (ep[8 + j] < ep[8 + i]) c++; r += c * FACT[3 - i]; } return r; }

function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  const flipMove = new Uint16Array(2048 * 18);
  const sliceMove = new Uint16Array(495 * 18);
  const cpMove = new Uint16Array(40320 * 10);
  const ep8Move = new Uint16Array(40320 * 10);
  const spermMove = new Uint8Array(24 * 10);
  const urtoulMove = new Uint16Array(336 * 10);
  const ubtodfMove = new Uint16Array(336 * 10);
  const co = new Array(8), eo = new Array(12), cp = new Array(8), ep = new Array(12);
  for (let v = 0; v < 2187; v++) {
    let t = v; for (let i = 0; i < 7; i++) { co[i] = t % 3; t = (t / 3) | 0; }
    let s = 0; for (let i = 0; i < 7; i++) s += co[i]; co[7] = (3 - (s % 3)) % 3;
    const save = co.slice();
    for (let m = 0; m < 18; m++) { moveCo(co, m); twistMove[v * 18 + m] = encTwist(co); for (let i = 0; i < 8; i++) co[i] = save[i]; }
  }
  for (let v = 0; v < 2048; v++) {
    let s = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (v >> i) & 1; s += eo[i]; }
    eo[11] = s % 2;
    const save = eo.slice();
    for (let m = 0; m < 18; m++) { moveEo(eo, m); flipMove[v * 18 + m] = encFlip(eo); for (let i = 0; i < 12; i++) eo[i] = save[i]; }
  }
  for (let v = 0; v < 495; v++) {
    const pos = sliceDecode(v);
    const isSlice = new Array(12).fill(false);
    for (const p of pos) isSlice[p] = true;
    let si = 8, ui = 0;
    for (let i = 0; i < 12; i++) ep[i] = isSlice[i] ? si++ : ui++;
    const save = ep.slice();
    for (let m = 0; m < 18; m++) { moveEp(ep, m); sliceMove[v * 18 + m] = encSlice(ep); for (let i = 0; i < 12; i++) ep[i] = save[i]; }
  }
  for (let v = 0; v < 40320; v++) {
    const perm = lehmerDecode(v, 8);
    for (let i = 0; i < 8; i++) cp[i] = perm[i];
    const save = cp.slice();
    for (let j = 0; j < 10; j++) { moveCp(cp, P2MOVES[j]); cpMove[v * 10 + j] = encCp(cp); for (let i = 0; i < 8; i++) cp[i] = save[i]; }
  }
  for (let v = 0; v < 40320; v++) {
    const perm = lehmerDecode(v, 8);
    for (let i = 0; i < 8; i++) ep[i] = perm[i];
    for (let i = 8; i < 12; i++) ep[i] = i;
    const save = ep.slice();
    for (let j = 0; j < 10; j++) { moveEp(ep, P2MOVES[j]); ep8Move[v * 10 + j] = encEp8(ep); for (let i = 0; i < 12; i++) ep[i] = save[i]; }
  }
  for (let v = 0; v < 24; v++) {
    const perm = lehmerDecode(v, 4);
    for (let i = 0; i < 8; i++) ep[i] = i;
    for (let i = 0; i < 4; i++) ep[8 + i] = 8 + perm[i];
    const save = ep.slice();
    for (let j = 0; j < 10; j++) { moveEp(ep, P2MOVES[j]); spermMove[v * 10 + j] = encSperm(ep); for (let i = 0; i < 12; i++) ep[i] = save[i]; }
  }
  const buildRank3 = (table, e0, e1, e2, which) => {
    for (let v = 0; v < 336; v++) {
      const [a, b, c] = unrank3(v);
      const used = new Array(8).fill(false);
      used[a] = used[b] = used[c] = true;
      for (let i = 0; i < 8; i++) ep[i] = i;
      ep[a] = e0; ep[b] = e1; ep[c] = e2;
      const rest = [0, 1, 2, 3, 4, 5, 6, 7].filter((e) => e !== e0 && e !== e1 && e !== e2);
      let ri = 0;
      for (let i = 0; i < 8; i++) if (!used[i]) ep[i] = rest[ri++];
      for (let i = 8; i < 12; i++) ep[i] = i;
      const save = ep.slice();
      for (let j = 0; j < 10; j++) {
        moveEp(ep, P2MOVES[j]);
        const enc = encodeAll([0, 1, 2, 3, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], ep, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        table[v * 10 + j] = which === 0 ? enc.urtoul : enc.ubtodf;
        for (let i = 0; i < 12; i++) ep[i] = save[i];
      }
    }
  };
  buildRank3(urtoulMove, 0, 1, 2, 0);
  buildRank3(ubtodfMove, 3, 4, 5, 1);
  const sliceMove2 = new Uint16Array(495 * 10);
  for (let v = 0; v < 495; v++) for (let j = 0; j < 10; j++) sliceMove2[v * 10 + j] = sliceMove[v * 18 + P2MOVES[j]];
  return { twistMove, flipMove, sliceMove, sliceMove2, cpMove, ep8Move, spermMove, urtoulMove, ubtodfMove };
}

// ---------------------------------------------------------------- pruning tables
function buildPrun(n1, n2, move1, move2, nMoves, start) {
  const size = n1 * n2;
  const tab = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  let qh = 0, qt = 0;
  tab[start] = 0; q[qt++] = start;
  while (qh < qt) {
    const s = q[qh++];
    const d = tab[s] + 1;
    const a = (s / n2) | 0, b = s - a * n2;
    const ba = a * nMoves, bb = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move1[ba + m] * n2 + move2[bb + m];
      if (tab[ns] === -1) { tab[ns] = d; q[qt++] = ns; }
    }
  }
  return tab;
}
function buildPrun1(n, move, nMoves, start) {
  const tab = new Int8Array(n).fill(-1);
  const q = new Int32Array(n);
  let qh = 0, qt = 0;
  tab[start] = 0; q[qt++] = start;
  while (qh < qt) {
    const s = q[qh++];
    const d = tab[s] + 1;
    const b = s * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const ns = move[b + m];
      if (tab[ns] === -1) { tab[ns] = d; q[qt++] = ns; }
    }
  }
  return tab;
}

let MT, PR;
function initTables() {
  MT = buildMoveTables();
  PR = {
    twistFlip: buildPrun(2187, 2048, MT.twistMove, MT.flipMove, 18, 0),
    flipSlice: buildPrun(2048, 495, MT.flipMove, MT.sliceMove, 18, SOLVED.slice),
    twistSlice: buildPrun(2187, 495, MT.twistMove, MT.sliceMove, 18, SOLVED.slice),
    cpSperm: buildPrun(40320, 24, MT.cpMove, MT.spermMove, 10, 0),
    ep8Sperm: buildPrun(40320, 24, MT.ep8Move, MT.spermMove, 10, 0),
    urtoul: buildPrun1(336, MT.urtoulMove, 10, SOLVED.urtoul),
    ubtodf: buildPrun1(336, MT.ubtodfMove, 10, SOLVED.ubtodf),
    urtoulUbtodf: buildPrun(336, 336, MT.urtoulMove, MT.ubtodfMove, 10, SOLVED.ubtodf),
    cp: buildPrun1(40320, MT.cpMove, 10, 0),
    ep8: buildPrun1(40320, MT.ep8Move, 10, 0),
    sperm: buildPrun1(24, MT.spermMove, 10, 0),
  };
}
function h1(tw, fl, sl) {
  const a = PR.twistFlip[tw * 2048 + fl];
  const b = PR.flipSlice[fl * 495 + sl];
  const c = PR.twistSlice[tw * 495 + sl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function h2(cp, ep8, sp, uu, ud) {
  let h = PR.cpSperm[cp * 24 + sp];
  let v = PR.ep8Sperm[ep8 * 24 + sp]; if (v > h) h = v;
  v = PR.cp[cp]; if (v > h) h = v;
  v = PR.ep8[ep8]; if (v > h) h = v;
  v = PR.sperm[sp]; if (v > h) h = v;
  v = PR.urtoul[uu]; if (v > h) h = v;
  v = PR.ubtodf[ud]; if (v > h) h = v;
  v = PR.urtoulUbtodf[uu * 336 + ud]; if (v > h) h = v;
  return h < 0 ? 0 : h;
}

// ---------------------------------------------------------------- search
const P2FACE = [0, 0, 0, 3, 3, 3, 1, 4, 2, 5];
const opp = (f) => (f < 3 ? f + 3 : f - 3);
const IS_P2 = new Array(18).fill(false);
for (const m of P2MOVES) IS_P2[m] = true;
const BUDGET1 = 15000000; // phase-1 nodes per variation (deterministic)
const BUDGET2 = 60000000; // phase-2 nodes per variation (deterministic)
const D1CAP = 12;         // deepest phase-1 search

let rootCp, rootCo, rootEp, rootEo;
const workCp = new Array(8), workCo = new Array(8), workEp = new Array(12), workEo = new Array(12);
const path = new Array(24);
const sol2 = new Array(24);
let foundLen2 = 0;
let nodes1 = 0, nodes2 = 0;
let bestLen = 23, bestMoves = null;

function replayAndEncode(depth) {
  for (let i = 0; i < 8; i++) { workCp[i] = rootCp[i]; workCo[i] = rootCo[i]; }
  for (let i = 0; i < 12; i++) { workEp[i] = rootEp[i]; workEo[i] = rootEo[i]; }
  for (let d = 0; d < depth; d++) {
    const m = path[d];
    moveCp(workCp, m); moveCo(workCo, m); moveEp(workEp, m); moveEo(workEo, m);
  }
  return encodeAll(workCp, workCo, workEp, workEo);
}
function search2DFS(cp, ep8, sp, uu, ud, depth, maxDepth, lastFace, lastLastFace) {
  if (cp === 0 && ep8 === 0 && sp === 0) { foundLen2 = depth; return true; }
  if (++nodes2 > BUDGET2) return false;
  if (depth + h2(cp, ep8, sp, uu, ud) > maxDepth) return false;
  if (depth === maxDepth) return false;
  for (let j = 0; j < 10; j++) {
    const face = P2FACE[j];
    if (face === lastFace) continue;
    if (lastLastFace >= 0 && face === lastLastFace && lastFace === opp(lastLastFace)) continue;
    sol2[depth] = P2MOVES[j];
    if (search2DFS(
      MT.cpMove[cp * 10 + j], MT.ep8Move[ep8 * 10 + j], MT.spermMove[sp * 10 + j],
      MT.urtoulMove[uu * 10 + j], MT.ubtodfMove[ud * 10 + j],
      depth + 1, maxDepth, face, lastFace)) return true;
    if (nodes2 > BUDGET2) return false;
  }
  return false;
}
function search2ID(cp, ep8, sp, uu, ud, maxDepth, lastFace, lastLastFace) {
  const h = h2(cp, ep8, sp, uu, ud);
  for (let D = h; D <= maxDepth; D++) {
    if (search2DFS(cp, ep8, sp, uu, ud, 0, D, lastFace, lastLastFace)) return true;
    if (nodes2 > BUDGET2) return false;
  }
  return false;
}
function search1(tw, fl, sl, depth, maxDepth1, lastFace, lastLastFace) {
  if (++nodes1 > BUDGET1) return;
  const h = h1(tw, fl, sl);
  if (depth + h > maxDepth1) return;
  if (depth + h >= bestLen) return;
  const inH = (tw === 0 && fl === 0 && sl === SOLVED.slice);
  if (inH) {
    const enc = replayAndEncode(depth);
    const h2v = h2(enc.cp, enc.ep8, enc.sperm, enc.urtoul, enc.ubtodf);
    if (depth + h2v < bestLen) {
      if (search2ID(enc.cp, enc.ep8, enc.sperm, enc.urtoul, enc.ubtodf, bestLen - depth - 1, lastFace, lastLastFace)) {
        bestLen = depth + foundLen2;
        bestMoves = path.slice(0, depth).concat(sol2.slice(0, foundLen2));
      }
    }
    if (nodes1 > BUDGET1 || nodes2 > BUDGET2) return;
  }
  if (depth === maxDepth1) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastLastFace >= 0 && face === lastLastFace && lastFace === opp(lastLastFace)) continue;
    if (inH && IS_P2[m]) continue;
    path[depth] = m;
    search1(MT.twistMove[tw * 18 + m], MT.flipMove[fl * 18 + m], MT.sliceMove[sl * 18 + m],
      depth + 1, maxDepth1, face, lastFace);
    if (nodes1 > BUDGET1 || nodes2 > BUDGET2) return;
  }
}
// Solve one cube (facelet string); returns the move list, or null.
function solveCube(facelets, startBest) {
  const cub = faceletsToCubie(facelets);
  if (!cub) return null;
  const enc = encodeAll(cub.cp, cub.co, cub.ep, cub.eo);
  rootCp = cub.cp.slice(); rootCo = cub.co.slice(); rootEp = cub.ep.slice(); rootEo = cub.eo.slice();
  nodes1 = 0; nodes2 = 0;
  bestLen = startBest !== undefined ? startBest : 23; bestMoves = null;
  search1(enc.twist, enc.flip, enc.slice, 0, D1CAP, -1, -1);
  return bestMoves;
}

// ---------------------------------------------------------------- views
// Inverse cube (facelet string of the inverse cubie state).
function invertFacelets(facelets) {
  const c = faceletsToCubie(facelets);
  if (!c) return facelets;
  const icp = new Array(8), ico = new Array(8), iep = new Array(12), ieo = new Array(12);
  for (let i = 0; i < 8; i++) { icp[c.cp[i]] = i; ico[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { iep[c.ep[i]] = i; ieo[c.ep[i]] = c.eo[i]; }
  // cubie state -> facelet string
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + ico[i]) % 3]] = CORNER_COLOR[icp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + ieo[i]) % 2]] = EDGE_COLOR[iep[i]][n];
  return out.join('');
}
const invMove = (m) => (m % 3 === 0 ? m + 2 : m % 3 === 2 ? m - 2 : m);

// Whole-cube rotation (3D coordinates), then relabel colours so the centres
// are standard again: the cube as seen from the rotated frame.
const RINFO = [
  { n: [0, 1, 0], r: [1, 0, 0], d: [0, 0, 1] },
  { n: [1, 0, 0], r: [0, 0, -1], d: [0, -1, 0] },
  { n: [0, 0, 1], r: [1, 0, 0], d: [0, -1, 0] },
  { n: [0, -1, 0], r: [1, 0, 0], d: [0, 0, -1] },
  { n: [-1, 0, 0], r: [0, 0, 1], d: [0, -1, 0] },
  { n: [0, 0, -1], r: [-1, 0, 0], d: [0, -1, 0] },
];
const _add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const _scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const _mat = (M, v) => [M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2], M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2], M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2]];
const _key = (v) => v.join(',');
function _faceletGeom(i) {
  const f = (i / 9) | 0, k = i % 9, row = (k / 3) | 0, col = k % 3;
  const inf = RINFO[f];
  const pos = _add(_add(_scale(inf.n, 2), _scale(inf.r, col - 1)), _scale(inf.d, row - 1));
  return { n: inf.n, pos };
}
const _GEOM = [];
const _byKey = new Map();
for (let i = 0; i < 54; i++) {
  const g = _faceletGeom(i);
  _GEOM.push(g);
  const inf = RINFO[(i / 9) | 0];
  const rel = [g.pos[0] - 2 * inf.n[0], g.pos[1] - 2 * inf.n[1], g.pos[2] - 2 * inf.n[2]];
  const rc = rel[0] * inf.r[0] + rel[1] * inf.r[1] + rel[2] * inf.r[2];
  const dc = rel[0] * inf.d[0] + rel[1] * inf.d[1] + rel[2] * inf.d[2];
  _byKey.set(_key(inf.n) + '|' + rc + '|' + dc, i);
}
function makeRotation(M) {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const g = _GEOM[i];
    const n2 = _mat(M, g.n), p2 = _mat(M, g.pos);
    const inf = RINFO.find((x) => _key(x.n) === _key(n2));
    const rel = [p2[0] - 2 * inf.n[0], p2[1] - 2 * inf.n[1], p2[2] - 2 * inf.n[2]];
    const rc = rel[0] * inf.r[0] + rel[1] * inf.r[1] + rel[2] * inf.r[2];
    const dc = rel[0] * inf.d[0] + rel[1] * inf.d[1] + rel[2] * inf.d[2];
    const j = _byKey.get(_key(n2) + '|' + rc + '|' + dc);
    if (j === undefined) throw new Error('rotation lookup failed');
    perm[i] = j;
  }
  const faceMap = new Array(6);
  for (let f = 0; f < 6; f++) faceMap[f] = (perm[f * 9 + 4] / 9) | 0;
  return { perm, faceMap };
}
function rotateCubeFacelets(s, rot) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[rot.perm[i]] = s[i];
  const map = {};
  for (let f = 0; f < 6; f++) map[FACES[f]] = FACES[rot.faceMap[f]];
  return out.join('').split('').map((ch) => map[ch]).join('');
}
function unrotateMove(m, rot) {
  const face = (m / 3) | 0, pow = m % 3;
  return rot.faceMap.indexOf(face) * 3 + pow;
}
const ROT_ID = makeRotation([[1, 0, 0], [0, 1, 0], [0, 0, 1]]);
// About the R axis: the new U/D axis is the old B/F pair.
const ROT_X = makeRotation([[1, 0, 0], [0, 0, -1], [0, 1, 0]]);
// Four views: as-is, inverse, F/B axis, F/B axis inverse.
const VIEWS = [
  [ROT_ID, false], [ROT_ID, true], [ROT_X, false], [ROT_X, true],
];

// ---------------------------------------------------------------- driver
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? process.env.INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? process.env.OUTPUT_DIR ?? '/output';

initTables();
for (const id of readdirSync(INPUT_DIR).sort()) {
  let facelets = '';
  try { facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim(); } catch { facelets = ''; }
  let best = null;
  if (facelets) {
    for (const [rot, inv] of VIEWS) {
      let f = rotateCubeFacelets(facelets, rot);
      if (inv) f = invertFacelets(f);
      const r = solveCube(f, best ? best.length : 23);
      if (!r) continue;
      let moves = r;
      if (inv) moves = moves.slice().reverse().map(invMove);
      moves = moves.map((m) => unrotateMove(m, rot));
      if (!best || moves.length < best.length) best = moves;
    }
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (best ? best.map(moveName).join(' ') : '') + '\n');
}
