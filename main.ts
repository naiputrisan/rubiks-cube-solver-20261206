// Rubik's Cube solver — a from-scratch two-phase (Kociemba-style) solver in pure
// JavaScript, written for make.fun's "Build the best Rubik's Cube solver, 6 December 2026"
// bounty (rubiks-cube-solver-01-run-20261206).
//
// The program answers one set of 10 scrambled 3x3x3 cubes: it reads
//   <input>/<id>/cube.txt   (54-letter Kociemba facelet string, faces U,R,F,D,L,B)
// and writes
//   <output>/<id>/solution.txt   (moves separated by spaces, half-turn metric)
//
// Design notes:
//  * Fully deterministic: the search is bounded by fixed node budgets, never by the
//    wall clock. No clock is read, no randomness is used, so two runs on the same
//    set write byte-identical outputs.
//  * Phase 1 drives the cube into the subgroup H (all corners/edges oriented, the
//    four middle-slice edges in the middle layer) using the twist / flip / slice
//    coordinates with BFS pruning tables. Phase 2 solves inside H using the corner
//    permutation, U/D-edge permutation and middle-slice permutation coordinates,
//    again with BFS pruning tables (including pair tables).
//  * The search first finds any solution of at most 22 moves (the house baseline's
//    bar), then spends a fixed node budget trying to shorten it, one total length
//    at a time, keeping the best solution found. Every solution is verified by
//    replaying it on the cube before it is written out.
//  * All tables are built at start-up by breadth-first search from the solved
//    state; nothing is read from disk besides the input cubes.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cubie model
// ---------------------------------------------------------------------------
//
// A cube is (cp, co, ep, eo): corner permutation/orientation (8 corners) and
// edge permutation/orientation (12 edges). Corners URF, UFL, ULB, UBR, DFR,
// DLF, DBL, DRB are numbered 0..7; edges UR, UF, UL, UB, DR, DF, DL, DB, FR,
// FL, BL, BR are numbered 0..11. A move is face*3 + power, face in U,R,F,D,L,B
// order 0..5, power 0 = quarter turn clockwise, 1 = half turn, 2 = counter-
// clockwise quarter turn, each counting as one move in the half-turn metric.

const FACES = 'URFDLB';
const MOVE_NAMES = [];
for (let f = 0; f < 6; f++) {
  for (let p = 0; p < 3; p++) MOVE_NAMES.push(FACES[f] + ['', '2', "'"][p]);
}

// The six clockwise quarter turns, as cubie permutations and orientation deltas.
// newCp[to] = oldCp[m.cp[to]]; newCo[to] = (oldCo[m.cp[to]] + m.co[to]) % 3
// (same for edges, mod 2). These are the face turns of the cube itself.
const BASIC = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// The 18 moves, each a (cp, co, ep, eo) built by repeating a basic turn.
const MOVES = [];
for (let f = 0; f < 6; f++) {
  const base = BASIC[f];
  // power 0: base itself; power 1: base twice; power 2: base three times.
  let acc = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
              ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
  for (let p = 0; p < 3; p++) {
    acc = multiplyCubie(acc, base);
    MOVES.push(acc);
  }
}

// out = a * b (apply b, then a) on cubie arrays; out arrays are written in place.
function multiplyCubie(a, b) {
  const cp = new Array(8); const co = new Array(8);
  const ep = new Array(12); const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = b.cp[to];
    cp[to] = a.cp[from];
    co[to] = (a.co[from] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = b.ep[to];
    ep[to] = a.ep[from];
    eo[to] = (a.eo[from] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// Apply move m (0..17) to the cubie state in place.
function applyMoveInPlace(s, m) {
  const mv = MOVES[m];
  const cp = s.cp; const co = s.co; const ep = s.ep; const eo = s.eo;
  const ncp = new Array(8); const nco = new Array(8);
  const nep = new Array(12); const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = mv.cp[to];
    ncp[to] = cp[from];
    nco[to] = (co[from] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mv.ep[to];
    nep[to] = ep[from];
    neo[to] = (eo[from] + mv.eo[to]) % 2;
  }
  s.cp = ncp; s.co = nco; s.ep = nep; s.eo = neo;
}

function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
           ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Facelet strings (Kociemba order: faces U,R,F,D,L,B, nine facelets each,
// read row by row as seen from outside, U up for R, F, L, B).
// ---------------------------------------------------------------------------

const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)],
  [fidx('U', 2), fidx('B', 2)], [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)],
  [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)], [fidx('F', 6), fidx('R', 4)],
  [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------
//
// Phase 1 coordinates (Kociemba):
//   twist  0..2186  corner orientations, base 3 over corners 0..6
//   flip   0..2047  edge orientations, base 2 over edges 0..10
//   slice  0..494   combinadic index of the positions of the four middle-slice
//                   edges (FR, FL, BL, BR) among the twelve edge slots; the
//                   solved cube has slice 494 (edges in slots 8, 9, 10, 11).
// Phase 2 coordinates (inside H, where twist = flip = 0 and slice = 494):
//   corn   0..40319  Lehmer code of the corner permutation
//   edge   0..40319  Lehmer code of the permutation of the eight U/D edges
//   slice2 0..23     Lehmer code of the permutation of the four middle edges
//                     among the four middle slots.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
};

function twistOf(s) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + s.co[i];
  return t;
}
function flipOf(s) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + s.eo[i];
  return f;
}
function sliceOf(s) {
  let idx = 0; let k = 4;
  for (let i = 11; i >= 0; i--) {
    if (s.ep[i] >= 8) { idx += Cnk(i, k); k--; }
  }
  return idx;
}
const SLICE_SOLVED = 494;

function lehmer(perm) {
  // perm: array of distinct values 0..n-1; returns its Lehmer code.
  const n = perm.length;
  let code = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (perm[j] < perm[i]) smaller++;
    code += smaller * FACT[n - 1 - i];
  }
  return code;
}
function unlehmer(code, n) {
  // Inverse of lehmer: code 0..n!-1 -> permutation of 0..n-1.
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const perm = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(code / f);
    code -= q * f;
    perm[i] = pool.splice(q, 1)[0];
  }
  return perm;
}
function cornOf(s) { return lehmer(s.cp); }
function edgeOf(s) { return lehmer(s.ep.slice(0, 8)); }
function slice2Of(s) { return lehmer(s.ep.slice(8, 12).map((v) => v - 8)); }

// Representative cubes for each coordinate value (everything else solved).
function cubeWithTwist(t) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 7; i++) { c.co[i] = t % 3; sum += c.co[i]; t = Math.floor(t / 3); }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
function cubeWithFlip(f) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 11; i++) { c.eo[i] = f % 2; sum += c.eo[i]; f = Math.floor(f / 2); }
  c.eo[11] = sum % 2;
  return c;
}
function slicePositions(s) {
  // The 4-subset of {0..11} with combinadic index s, ascending.
  const pos = [];
  let k = 4;
  for (let i = 11; i >= 0; i--) {
    if (k === 0) break;
    const c = Cnk(i, k);
    if (s >= c) { s -= c; pos.push(i); k--; }
  }
  return pos.reverse();
}
function cubeWithSlice(s) {
  const c = solvedCube();
  const pos = slicePositions(s);
  const rest = [];
  for (let i = 0; i < 12; i++) if (!pos.includes(i)) rest.push(i);
  for (let k = 0; k < 4; k++) c.ep[pos[k]] = 8 + k;
  for (let k = 0; k < 8; k++) c.ep[rest[k]] = k;
  return c;
}
function cubeWithCorn(p) {
  const c = solvedCube();
  c.cp = unlehmer(p, 8);
  return c;
}
function cubeWithEdge(p) {
  const c = solvedCube();
  c.ep = unlehmer(p, 8).concat([8, 9, 10, 11]);
  return c;
}
function cubeWithSlice2(p) {
  const c = solvedCube();
  const perm = unlehmer(p, 4);
  for (let k = 0; k < 4; k++) c.ep[8 + k] = 8 + perm[k];
  return c;
}

// ---------------------------------------------------------------------------
// Move tables (built once, by applying each move to representative cubes)
// ---------------------------------------------------------------------------

// Phase-2 moves: quarter/half/counter turns of U and D, half turns of R, L, F, B.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

function buildMoveTable(size, repFn, coordFn, moves) {
  const table = new Uint16Array(size * moves.length);
  for (let v = 0; v < size; v++) {
    const base = repFn(v);
    for (let mi = 0; mi < moves.length; mi++) {
      const c = { cp: base.cp.slice(), co: base.co.slice(), ep: base.ep.slice(), eo: base.eo.slice() };
      applyMoveInPlace(c, moves[mi]);
      table[v * moves.length + mi] = coordFn(c);
    }
  }
  return table;
}

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);

let twistMove, flipMove, sliceMove; // phase 1, 18 moves each
let cornMove, edgeMove, slice2Move; // phase 2, 10 moves each

function buildTables() {
  twistMove = buildMoveTable(2187, cubeWithTwist, twistOf, ALL_MOVES);
  flipMove = buildMoveTable(2048, cubeWithFlip, flipOf, ALL_MOVES);
  sliceMove = buildMoveTable(495, cubeWithSlice, sliceOf, ALL_MOVES);
  cornMove = buildMoveTable(40320, cubeWithCorn, cornOf, PHASE2_MOVES);
  edgeMove = buildMoveTable(40320, cubeWithEdge, edgeOf, PHASE2_MOVES);
  slice2Move = buildMoveTable(24, cubeWithSlice2, slice2Of, PHASE2_MOVES);
}

// ---------------------------------------------------------------------------
// Pruning tables: BFS depths from the solved state, one table per coordinate
// combination. A depth of -1 means unvisited (never happens: every table is
// fully reachable from solved).
// ---------------------------------------------------------------------------

function bfsPrune(size, start, moveTable, nMoves) {
  const depth = new Int8Array(size);
  depth.fill(-1);
  const queue = new Int32Array(size);
  let head = 0; let tail = 0;
  depth[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur];
    const base = cur * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveTable[base + m];
      if (depth[nxt] < 0) { depth[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  return depth;
}

// BFS over a pair of coordinates: index = a * sizeB + b; each move updates both.
function bfsPrunePair(sizeA, sizeB, startA, startB, moveA, moveB, nMoves) {
  const size = sizeA * sizeB;
  const depth = new Int8Array(size);
  depth.fill(-1);
  const queue = new Int32Array(size);
  let head = 0; let tail = 0;
  const start = startA * sizeB + startB;
  depth[start] = 0;
  queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++];
    const d = depth[cur];
    const a = Math.floor(cur / sizeB);
    const b = cur - a * sizeB;
    const baseA = a * nMoves;
    const baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const nxt = moveA[baseA + m] * sizeB + moveB[baseB + m];
      if (depth[nxt] < 0) { depth[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
  return depth;
}

let twistFlipPrun, sliceTwistPrun, sliceFlipPrun; // phase 1
let cornDepth, edgeDepth, sliceDepth;             // phase 2, single coords
let cornSlicePrun, edgeSlicePrun;                 // phase 2, pairs

function buildPruning() {
  // Phase 1: combined twist+flip is the strongest single table.
  twistFlipPrun = bfsPrunePair(2187, 2048, 0, 0, twistMove, flipMove, 18);
  sliceTwistPrun = bfsPrunePair(495, 2187, SLICE_SOLVED, 0, sliceMove, twistMove, 18);
  sliceFlipPrun = bfsPrunePair(495, 2048, SLICE_SOLVED, 0, sliceMove, flipMove, 18);
  // Phase 2.
  cornDepth = bfsPrune(40320, 0, cornMove, 10);
  edgeDepth = bfsPrune(40320, 0, edgeMove, 10);
  sliceDepth = bfsPrune(24, 0, slice2Move, 10);
  cornSlicePrun = bfsPrunePair(40320, 24, 0, 0, cornMove, slice2Move, 10);
  edgeSlicePrun = bfsPrunePair(40320, 24, 0, 0, edgeMove, slice2Move, 10);
}

function phase1Heuristic(twist, flip, slice) {
  const a = twistFlipPrun[twist * 2048 + flip];
  const b = sliceTwistPrun[slice * 2187 + twist];
  const c = sliceFlipPrun[slice * 2048 + flip];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function phase2Heuristic(corn, edge, slice2) {
  const a = cornDepth[corn];
  const b = edgeDepth[edge];
  const c = sliceDepth[slice2];
  const d = cornSlicePrun[corn * 24 + slice2];
  const e = edgeSlicePrun[edge * 24 + slice2];
  let h = a;
  if (b > h) h = b;
  if (c > h) h = c;
  if (d > h) h = d;
  if (e > h) h = e;
  return h;
}

// ---------------------------------------------------------------------------
// Search: two-phase IDA*, bounded by node counts (never by the clock).
// ---------------------------------------------------------------------------

// Node budget: the only cutoff the search knows. A fixed count makes the
// search's result identical on every run, whatever the machine's speed.
let nodeCount = 0;
let nodeLimit = 0;
class BudgetOut extends Error {}

const PHASE_A_NODES = 100000000; // safety valve for the first solution
const IMPROVE_TOTAL = 20000000;  // total shortening budget per cube, in nodes

// Phase 2: IDA* inside H over the 10 phase-2 moves. seq carries the moves
// found so far (phase 1's moves are already in it); on success the phase-2
// moves are appended to seq.
function p2Search(corn, edge, slice2, depth, maxDepth, prevFace, seq) {
  if (++nodeCount > nodeLimit) throw new BudgetOut();
  const h = phase2Heuristic(corn, edge, slice2);
  if (depth + h > maxDepth) return false;
  if (corn === 0 && edge === 0 && slice2 === 0) return true;
  if (depth === maxDepth) return false;
  for (let mi = 0; mi < 10; mi++) {
    const m = PHASE2_MOVES[mi];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === (prevFace ^ 3) && face < prevFace) continue;
    seq.push(m);
    if (p2Search(cornMove[corn * 10 + mi], edgeMove[edge * 10 + mi], slice2Move[slice2 * 10 + mi],
        depth + 1, maxDepth, face, seq)) return true;
    seq.pop();
  }
  return false;
}

// Phase 1: IDA* over all 18 moves toward H. When H is reached, the phase-1
// sequence is replayed from the root cube to read the phase-2 coordinates,
// and phase 2 is tried with the remaining length. Returns true with the full
// solution in seq, or false.
function p1Search(twist, flip, slice, depth, maxDepth, prevFace, seq, rootCube, maxTotal) {
  if (++nodeCount > nodeLimit) throw new BudgetOut();
  const h = phase1Heuristic(twist, flip, slice);
  if (depth + h > maxDepth) return false;
  if (twist === 0 && flip === 0 && slice === SLICE_SOLVED) {
    const cube = { cp: rootCube.cp.slice(), co: rootCube.co.slice(),
                   ep: rootCube.ep.slice(), eo: rootCube.eo.slice() };
    for (const m of seq) applyMoveInPlace(cube, m);
    if (p2Search(cornOf(cube), edgeOf(cube), slice2Of(cube), 0, maxTotal - depth, -1, seq)) return true;
    return false;
  }
  if (depth === maxDepth) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (prevFace >= 0 && face === (prevFace ^ 3) && face < prevFace) continue;
    seq.push(m);
    if (p1Search(twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
        depth + 1, maxDepth, face, seq, rootCube, maxTotal)) return true;
    seq.pop();
  }
  return false;
}

// First solution of total length at most maxTotal (phase-1 depth at most 12),
// or null when none is found within the node budget.
function searchWithCap(rootCube, maxTotal) {
  const seq = [];
  const phase1Max = Math.min(12, maxTotal);
  const ok = p1Search(twistOf(rootCube), flipOf(rootCube), sliceOf(rootCube),
    0, phase1Max, -1, seq, rootCube, maxTotal);
  return ok ? seq : null;
}

function solveCube(rootCube) {
  // Phase A: any solution of at most 22 moves, as fast as the search finds one.
  nodeLimit = PHASE_A_NODES;
  nodeCount = 0;
  let best = searchWithCap(rootCube, 22);
  if (best === null) {
    nodeLimit = PHASE_A_NODES;
    nodeCount = 0;
    best = searchWithCap(rootCube, 26);
  }
  if (best === null) return null;
  // Phase B: shorten it, one total length at a time, on a fixed node budget
  // shared across the attempts for this cube. A failed attempt (no solution
  // at that length, or the budget spent) keeps the best solution found so far.
  let remaining = IMPROVE_TOTAL;
  let target = best.length - 1;
  while (target >= 15 && remaining > 0) {
    nodeLimit = remaining;
    nodeCount = 0;
    let shorter = null;
    try {
      shorter = searchWithCap(rootCube, target);
    } catch (e) {
      if (!(e instanceof BudgetOut)) throw e;
    }
    remaining -= nodeCount;
    if (remaining < 0) remaining = 0;
    if (shorter === null) break;
    best = shorter;
    target = best.length - 1;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Driver
// ---------------------------------------------------------------------------

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildTables();
  buildPruning();
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const cube = cubeFromFacelets(facelets);
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    if (moves === null) throw new Error(`no solution found for ${id}`);
    // Verify by replay before writing anything out.
    const check = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    for (const m of moves) applyMoveInPlace(check, m);
    if (!isSolved(check)) throw new Error(`solution does not solve ${id}`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

main();
