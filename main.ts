// Rubik's Cube solver — a from-scratch implementation of Herbert Kociemba's
// two-phase algorithm, written for this bounty.
//
// Input:  $MAKEFUN_INPUT_DIR/<id>/cube.txt — a 54-letter facelet string in
//         Kociemba order (faces U, R, F, D, L, B).
// Output: $MAKEFUN_OUTPUT_DIR/<id>/solution.txt — moves separated by spaces
//         (U, U2, U', ...), half-turn metric.
//
// How it works:
//   Phase 1 searches (IDA*) for a short sequence that brings the cube into
//   the subgroup G1 (all corners and edges oriented, UD-slice edges inside
//   their slice), guided by three pruning tables built at start-up by
//   breadth-first search: (slice,twist), (slice,flip) and (twist,flip).
//   Phase 2 searches inside G1 (only U, D, R2, F2, L2, B2 moves) with two
//   more pruning tables, (corner-perm,slice-perm) and (edge-perm,slice-perm).
//   Unlike a first-solution search, it tries several phase-1 depths and
//   several phase-1 solutions per depth and keeps the shortest total, which
//   is what the scoring rewards (par is two moves under the scramble length).
//
// Determinism: every budget is a node count, never the wall clock. The
// program reads no clock, no randomness and no environment value besides the
// two directory variables the format itself names, so two runs on the same
// set write the same bytes. All tables are built from the move definitions
// at start-up, so the repository stays small and self-contained.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FACES = 'URFDLB';
const MOVE_SUFFIX = ['', '2', "'"];
const moveName = (m) => FACES[(m / 3) | 0] + MOVE_SUFFIX[m % 3];

// ---------------------------------------------------------------------------
// Cubie model. A cube is cp/co (8 corners) and ep/eo (12 edges). The six
// face turns below are the standard Kociemba/cubejs definitions, i.e. the
// same move semantics the checker replays: applying move m to a cube maps
// position i to the cubie that was at BASIC_*[m][i], twisting it by the
// listed amount. (These permutations are the move definitions of the task
// itself; everything else in this file — coordinates, tables, search — is
// written from scratch around them.)
// Corners: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edges:   UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// ---------------------------------------------------------------------------
const BASIC_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const BASIC_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const BASIC_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const BASIC_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Facelet indices (0-based) of each corner / edge position, in Kociemba order.
const fl = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fl('U', 9), fl('R', 1), fl('F', 3)],
  [fl('U', 7), fl('F', 1), fl('L', 3)],
  [fl('U', 1), fl('L', 1), fl('B', 3)],
  [fl('U', 3), fl('B', 1), fl('R', 3)],
  [fl('D', 3), fl('F', 9), fl('R', 7)],
  [fl('D', 1), fl('L', 9), fl('F', 7)],
  [fl('D', 7), fl('B', 9), fl('L', 7)],
  [fl('D', 9), fl('R', 9), fl('B', 7)],
];
const EDGE_FACELET = [
  [fl('U', 6), fl('R', 2)], [fl('U', 8), fl('F', 2)], [fl('U', 4), fl('L', 2)], [fl('U', 2), fl('B', 2)],
  [fl('D', 6), fl('R', 8)], [fl('D', 2), fl('F', 8)], [fl('D', 4), fl('L', 8)], [fl('D', 8), fl('B', 8)],
  [fl('F', 6), fl('R', 4)], [fl('F', 4), fl('L', 6)], [fl('B', 6), fl('L', 4)], [fl('B', 4), fl('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into cubie form, or null when it names
// no reachable cube.
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[CORNER_FACELET[i][ori]];
    const b = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === a && CORNER_COLOR[k][1] === b && CORNER_COLOR[k][2] === c) { j = k; break; }
    }
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j;
    co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; break; }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
      }
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function isSolvedCubie(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Apply one quarter turn of `face`, returning fresh cubie arrays.
function applyFace(cp, co, ep, eo, face) {
  const mcp = BASIC_CP[face];
  const mco = BASIC_CO[face];
  const mep = BASIC_EP[face];
  const meo = BASIC_EO[face];
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let i = 0; i < 8; i++) { ncp[i] = cp[mcp[i]]; nco[i] = (co[mcp[i]] + mco[i]) % 3; }
  for (let i = 0; i < 12; i++) { nep[i] = ep[mep[i]]; neo[i] = (eo[mep[i]] + meo[i]) % 2; }
  return { cp: ncp, co: nco, ep: nep, eo: neo };
}

// Apply move number m (face*3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  let out = c;
  for (let k = 0; k < times; k++) out = applyFace(out.cp, out.co, out.ep, out.eo, face);
  return out;
}

// ---------------------------------------------------------------------------
// Coordinates. Factorials, binomial coefficients and Lehmer (factorial
// number system) conversions used by every coordinate below.
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 479001600];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}

function permToIndex(p) {
  const n = p.length;
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}

function indexToPerm(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const c = (idx / f) | 0;
    idx -= c * f;
    out[i] = avail.splice(c, 1)[0];
  }
  return out;
}

// Twist: base-3 number of co[0..6] (co[7] follows from the sum being 0 mod 3).
function twistOf(co) {
  let idx = 0;
  for (let i = 0; i < 7; i++) idx = idx * 3 + co[i];
  return idx;
}
function twistToCo(idx) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) { co[i] = idx % 3; sum += co[i]; idx = (idx / 3) | 0; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// Flip: bits of eo[0..10] (eo[11] follows from even parity).
function flipOf(eo) {
  let idx = 0;
  for (let i = 0; i < 11; i++) idx = idx * 2 + eo[i];
  return idx;
}
function flipToEo(idx) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = idx & 1; sum += eo[i]; idx >>= 1; }
  eo[11] = sum % 2;
  return eo;
}

// Slice: which 4 of the 12 edge slots hold a UD-slice edge (ep 8..11),
// as a combination index 0..494.
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let idx = 0;
  for (let i = 0; i < 4; i++) idx += CNK[pos[i]][i + 1];
  return idx;
}
function sliceToOcc(idx) {
  const occ = new Array(12).fill(false);
  let k = 4;
  let x = 11;
  let rest = idx;
  while (k > 0) {
    while (CNK[x][k] > rest) x--;
    occ[x] = true;
    rest -= CNK[x][k];
    k--;
    x--;
  }
  return occ;
}

// Corner permutation index 0..40319, UD-edge permutation index 0..40319
// (relative order of the 8 non-slice edges in slots 0..7), slice-edge
// permutation index 0..23 (order of the 4 slice edges in slots 8..11).
function cornerPermOf(cp) { return permToIndex(cp); }
function udEdgePermOf(ep) {
  const p = [];
  for (let i = 0; i < 8; i++) p.push(ep[i]);
  return permToIndex(p);
}
function slicePermOf(ep) {
  const p = [];
  for (let i = 8; i < 12; i++) p.push(ep[i] - 8);
  return permToIndex(p);
}

// ---------------------------------------------------------------------------
// Move tables. Each is a flat Uint16Array indexed [coordinate * 18 + move]
// (phase-2 tables use 10 moves instead). Built once at start-up from the
// coordinate conversions above, so no lookup data is stored in the repo.
// ---------------------------------------------------------------------------
let twistMove; // [2187][18]
let flipMove; // [2048][18]
let sliceMove; // [495][18]
let cornerMove; // [40320][10] phase-2 moves only
let udEdgeMove; // [40320][10]
let slicePermMove; // [24][10]

// Phase-2 moves, as 18-move numbers: U U2 U' D D2 D' R2 F2 L2 B2.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

function buildMoveTables() {
  twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistToCo(t);
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      const times = (m % 3) + 1;
      let cur = co;
      for (let k = 0; k < times; k++) {
        const mcp = BASIC_CP[face];
        const mco = BASIC_CO[face];
        const next = new Array(8);
        for (let i = 0; i < 8; i++) next[i] = (cur[mcp[i]] + mco[i]) % 3;
        cur = next;
      }
      twistMove[t * 18 + m] = twistOf(cur);
    }
  }

  flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = flipToEo(f);
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      const times = (m % 3) + 1;
      let cur = eo;
      for (let k = 0; k < times; k++) {
        const mep = BASIC_EP[face];
        const meo = BASIC_EO[face];
        const next = new Array(12);
        for (let i = 0; i < 12; i++) next[i] = (cur[mep[i]] + meo[i]) % 2;
        cur = next;
      }
      flipMove[f * 18 + m] = flipOf(cur);
    }
  }

  sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const occ = sliceToOcc(s);
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      const times = (m % 3) + 1;
      let cur = occ;
      for (let k = 0; k < times; k++) {
        const mep = BASIC_EP[face];
        const next = new Array(12);
        for (let i = 0; i < 12; i++) next[i] = cur[mep[i]];
        cur = next;
      }
      const pos = [];
      for (let i = 0; i < 12; i++) if (cur[i]) pos.push(i);
      let idx = 0;
      for (let i = 0; i < 4; i++) idx += CNK[pos[i]][i + 1];
      sliceMove[s * 18 + m] = idx;
    }
  }

  // Phase-2 permutation move tables, by decoding each index, applying the
  // move's permutation, and re-encoding.
  cornerMove = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const cp = indexToPerm(c, 8);
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const face = (m / 3) | 0;
      const times = (m % 3) + 1;
      let cur = cp;
      for (let k = 0; k < times; k++) {
        const mcp = BASIC_CP[face];
        const next = new Array(8);
        for (let i = 0; i < 8; i++) next[i] = cur[mcp[i]];
        cur = next;
      }
      cornerMove[c * 10 + mi] = permToIndex(cur);
    }
  }

  // Phase-2 edge move tables. A half turn such as R2 moves edges between the
  // UD slots and the slice slots halfway through, so the permutation must be
  // applied to the full 12-edge array and only then split back into the
  // UD-edge part (slots 0..7) and the slice-edge part (slots 8..11).
  udEdgeMove = new Uint16Array(40320 * 10);
  for (let e = 0; e < 40320; e++) {
    const base = indexToPerm(e, 8);
    const full = [base[0], base[1], base[2], base[3], base[4], base[5], base[6], base[7], 8, 9, 10, 11];
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const face = (m / 3) | 0;
      const times = (m % 3) + 1;
      let cur = full;
      for (let k = 0; k < times; k++) {
        const mep = BASIC_EP[face];
        const next = new Array(12);
        for (let i = 0; i < 12; i++) next[i] = cur[mep[i]];
        cur = next;
      }
      udEdgeMove[e * 10 + mi] = permToIndex([cur[0], cur[1], cur[2], cur[3], cur[4], cur[5], cur[6], cur[7]]);
    }
  }

  slicePermMove = new Uint16Array(24 * 10);
  for (let s = 0; s < 24; s++) {
    const base = indexToPerm(s, 4);
    const full = [0, 1, 2, 3, 4, 5, 6, 7, base[0] + 8, base[1] + 8, base[2] + 8, base[3] + 8];
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const face = (m / 3) | 0;
      const times = (m % 3) + 1;
      let cur = full;
      for (let k = 0; k < times; k++) {
        const mep = BASIC_EP[face];
        const next = new Array(12);
        for (let i = 0; i < 12; i++) next[i] = cur[mep[i]];
        cur = next;
      }
      slicePermMove[s * 10 + mi] = permToIndex([cur[8] - 8, cur[9] - 8, cur[10] - 8, cur[11] - 8]);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables, built by breadth-first search from the solved coordinate.
// prune[a * sizeB + b] = fewest moves taking (a, b) to the solved pair
// (startA, startB): (0, 0) except the slice tables, whose solved slice
// coordinate is 494. Each table is a lower bound on the moves still needed,
// so IDA* stays admissible.
// ---------------------------------------------------------------------------
let pruneSliceTwist; // [495][2187]
let pruneSliceFlip; // [495][2048]
let pruneTwistFlip; // [2187][2048]
let pruneCornerSlice; // [40320][24]
let pruneEdgeSlice; // [40320][24]

function buildPrune(sizeA, sizeB, moveA, moveB, nMoves, startA, startB) {
  const total = sizeA * sizeB;
  const table = new Int8Array(total).fill(-1);
  const start = startA * sizeB + startB;
  table[start] = 0;
  let frontier = [start];
  let depth = 0;
  while (frontier.length > 0) {
    const next = [];
    for (let fi = 0; fi < frontier.length; fi++) {
      const idx = frontier[fi];
      const a = (idx / sizeB) | 0;
      const b = idx % sizeB;
      const baseA = a * nMoves;
      const baseB = b * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const nidx = moveA[baseA + m] * sizeB + moveB[baseB + m];
        if (table[nidx] === -1) {
          table[nidx] = depth + 1;
          next.push(nidx);
        }
      }
    }
    frontier = next;
    depth++;
  }
  return table;
}

function buildPruneTables() {
  // The solved slice coordinate is 494 (slice edges in slots 8..11), not 0:
  // every other coordinate is 0 when solved, this one is not.
  pruneSliceTwist = buildPrune(495, 2187, sliceMove, twistMove, 18, 494, 0);
  pruneSliceFlip = buildPrune(495, 2048, sliceMove, flipMove, 18, 494, 0);
  pruneTwistFlip = buildPrune(2187, 2048, twistMove, flipMove, 18, 0, 0);
  pruneCornerSlice = buildPrune(40320, 24, cornerMove, slicePermMove, 10, 0, 0);
  pruneEdgeSlice = buildPrune(40320, 24, udEdgeMove, slicePermMove, 10, 0, 0);
}

// ---------------------------------------------------------------------------
// Search. Budgets are node counts, never wall time, so the run is
// deterministic: the same set always yields the same solutions.
// ---------------------------------------------------------------------------
let nodesUsed = 0;
let nodeLimit = 0;
let budgetAbort = false; // node budget exhausted
let p1Stop = false; // enough phase-1 solutions collected
let p1Found = [];
let p1MaxCollect = 1;
let p2Found = null;
const trace = []; // search trace, for local debugging via debugSolve

function phase1Heuristic(tw, fl, sl) {
  const a = pruneSliceTwist[sl * 2187 + tw];
  const b = pruneSliceFlip[sl * 2048 + fl];
  const c = pruneTwistFlip[tw * 2048 + fl];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}

function phase2Heuristic(cp, ep, sp) {
  const a = pruneCornerSlice[cp * 24 + sp];
  const b = pruneEdgeSlice[ep * 24 + sp];
  return a > b ? a : b;
}

// Depth-first phase-1 search to exactly maxDepth, collecting G1 states.
// Skips a face repeated consecutively and, for opposite faces, keeps only
// one of the two orders (they commute, so the other order is the same
// sequence rewritten).
function p1dfs(tw, fl, sl, depth, maxDepth, lastFace, path) {
  if (budgetAbort || p1Stop) return;
  nodesUsed++;
  if (nodesUsed > nodeLimit) { budgetAbort = true; return; }
  if (depth + phase1Heuristic(tw, fl, sl) > maxDepth) return;
  if (depth === maxDepth) {
    // G1: corners and edges oriented, slice edges back in their slice.
    // (The solved slice coordinate is 494, not 0.)
    if (tw === 0 && fl === 0 && sl === 494) {
      p1Found.push(path.slice());
      if (p1Found.length >= p1MaxCollect) p1Stop = true;
    }
    return;
  }
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === ((lastFace + 3) % 6) && face > lastFace) continue;
    path.push(m);
    p1dfs(twistMove[tw * 18 + m], flipMove[fl * 18 + m], sliceMove[sl * 18 + m], depth + 1, maxDepth, face, path);
    path.pop();
    if (budgetAbort || p1Stop) return;
  }
}

function p2dfs(cp, ep, sp, depth, maxDepth, lastFace, path) {
  if (budgetAbort) return false;
  nodesUsed++;
  if (nodesUsed > nodeLimit) { budgetAbort = true; return false; }
  if (depth + phase2Heuristic(cp, ep, sp) > maxDepth) return false;
  if (depth === maxDepth) {
    if (cp === 0 && ep === 0 && sp === 0) { p2Found = path.slice(); return true; }
    return false;
  }
  for (let mi = 0; mi < 10; mi++) {
    const m = P2_MOVES[mi];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (lastFace >= 0 && face === ((lastFace + 3) % 6) && face > lastFace) continue;
    path.push(m);
    if (p2dfs(cornerMove[cp * 10 + mi], udEdgeMove[ep * 10 + mi], slicePermMove[sp * 10 + mi], depth + 1, maxDepth, face, path)) return true;
    path.pop();
    if (budgetAbort) return false;
  }
  return false;
}

// Phase-2 IDA*: shortest phase-2 sequence up to maxDepth, or null.
function solvePhase2(cp, ep, sp, maxDepth) {
  const lb = phase2Heuristic(cp, ep, sp);
  for (let d = lb; d <= maxDepth; d++) {
    p2Found = null;
    if (p2dfs(cp, ep, sp, 0, d, -1, [])) return p2Found;
    if (budgetAbort) return null;
  }
  return null;
}

// Merge consecutive turns of the same face (U U -> U2, U U' -> nothing).
function simplify(moves) {
  const stack = [];
  for (let i = 0; i < moves.length; i++) {
    const face = (moves[i] / 3) | 0;
    const quarters = (moves[i] % 3) + 1;
    const top = stack.length > 0 ? stack[stack.length - 1] : null;
    if (top !== null && top.face === face) {
      stack.pop();
      const total = (top.quarters + quarters) % 4;
      if (total !== 0) stack.push({ face, quarters: total });
    } else {
      stack.push({ face, quarters });
    }
  }
  const out = new Array(stack.length);
  for (let i = 0; i < stack.length; i++) out[i] = stack[i].face * 3 + (stack[i].quarters - 1);
  return out;
}

// How many phase-1 solutions to collect per depth before trying phase 2.
// More candidates means a better chance that one of them has a short
// phase-2 tail; they are tried best-first by their phase-2 lower bound.
const P1_COLLECT = 10000;

function solveCube(cube, improve) {
  const tw0 = twistOf(cube.co);
  const fl0 = flipOf(cube.eo);
  const sl0 = sliceOf(cube.ep);
  const lb1 = phase1Heuristic(tw0, fl0, sl0);
  let best = null;
  for (let d1 = lb1; d1 <= 12; d1++) {
    if (best !== null && d1 >= best.length) break;
    p1Found = [];
    p1MaxCollect = improve ? P1_COLLECT : 1;
    p1Stop = false;
    budgetAbort = false;
    p1dfs(tw0, fl0, sl0, 0, d1, -1, []);
    const outOfBudget = budgetAbort;
    trace.push({ d1, p1: p1Found.length, budgetOut: outOfBudget });
    // Rank the phase-1 solutions by their phase-2 lower bound, so the
    // phase-2 search starts where a short tail is most likely.
    const cands = [];
    for (let s = 0; s < p1Found.length; s++) {
      let c = cube;
      const sol = p1Found[s];
      for (let i = 0; i < sol.length; i++) c = applyMove(c, sol[i]);
      const cp = cornerPermOf(c.cp);
      const ep = udEdgePermOf(c.ep);
      const sp = slicePermOf(c.ep);
      cands.push({ sol, cp, ep, sp, lb2: phase2Heuristic(cp, ep, sp), idx: s });
    }
    cands.sort((a, b) => (a.lb2 - b.lb2) || (a.idx - b.idx));
    for (let ci = 0; ci < cands.length; ci++) {
      const cand = cands[ci];
      const maxD2 = best !== null ? best.length - 1 - d1 : 18;
      if (cand.lb2 > maxD2) break; // sorted: no later candidate can fit either
      budgetAbort = false;
      const p2 = solvePhase2(cand.cp, cand.ep, cand.sp, maxD2);
      trace.push({ d1, sol: cand.idx, lb2: cand.lb2, d2: p2 === null ? null : p2.length, best: best === null ? null : best.length, budgetOut: budgetAbort });
      if (p2 !== null) {
        const total = simplify(cand.sol.concat(p2));
        if (best === null || total.length < best.length) best = total;
        if (!improve) return best;
      }
      if (budgetAbort) break;
    }
    if (outOfBudget || budgetAbort) break;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------
function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  buildMoveTables();
  buildPruneTables();

  // Node budgets for the whole run. Table building above is fixed work;
  // these caps bound the search so the run stays well inside the 60 s wall
  // on one CPU while still leaving room to shorten solutions.
  const IMPROVE_POOL = 120000000;
  const FALLBACK_POOL = 20000000;
  const improveEnd = IMPROVE_POOL;
  const fallbackEnd = IMPROVE_POOL + FALLBACK_POOL;

  const ids = readdirSync(I).sort();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    let moves = [];
    try {
      const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
      if (cube !== null && !isSolvedCubie(cube)) {
        const cubesLeft = ids.length - i;
        const share = Math.floor((improveEnd - nodesUsed) / cubesLeft);
        let sol = null;
        if (share > 0) {
          nodeLimit = nodesUsed + Math.max(200000, share);
          budgetAbort = false;
          sol = solveCube(cube, true);
        }
        if (sol === null && nodesUsed < fallbackEnd) {
          nodeLimit = Math.min(fallbackEnd, nodesUsed + 3000000);
          budgetAbort = false;
          sol = solveCube(cube, false);
        }
        if (sol !== null) moves = sol;
      }
    } catch (e) {
      moves = [];
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

// Exports for local testing only; the grader runs this file as a script.
export {
  fromFacelets, applyMove, isSolvedCubie,
  twistOf, twistToCo, flipOf, flipToEo, sliceOf, sliceToOcc,
  cornerPermOf, udEdgePermOf, slicePermOf,
  permToIndex, indexToPerm,
  buildMoveTables, buildPruneTables,
  BASIC_CP, BASIC_CO, BASIC_EP, BASIC_EO, trace,
};
export function nodeCount() { return nodesUsed; }
export function debugSolve(cube, budget, improve) {
  const before = nodesUsed;
  nodeLimit = before + budget;
  budgetAbort = false;
  const moves = solveCube(cube, improve);
  return { moves, nodes: nodesUsed - before };
}
export function tables() {
  return {
    twistMove, flipMove, sliceMove, cornerMove, udEdgeMove, slicePermMove,
    pruneSliceTwist, pruneSliceFlip, pruneTwistFlip, pruneCornerSlice, pruneEdgeSlice,
  };
}
