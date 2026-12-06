// twophase.mjs — a two-phase (Kociemba) Rubik's Cube solver, written for this
// entry. Phase 1 brings the cube into the subgroup G1 = <U, D, R2, F2, L2, B2>
// (all corners and edges oriented, the four middle-slice edges in the slice);
// phase 2 solves inside G1. Coordinates, move tables and pruning tables are
// the standard Kociemba ones (cubejs's scheme); the search itself is a batched
// one: enumerate every phase-1 sequence to depth 12 that reaches G1, sort the
// sequences by their phase-2 lower bound, then run phase 2 in that order, so
// the most promising completions are tried first and the bound tightens early.
// Deterministic: every search is cut off by a node count, never by the clock.

import { Cube } from './cube.mjs';

// ---------------------------------------------------------------- small maths

const factorial = (n) => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const binom = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = 0; i < k; i++) {
    s = (s * (n - i)) / (i + 1);
  }
  return s;
};

// Rank of a sorted choice of k positions out of n (combinadic): the sum over
// the chosen positions p of C(p, index+1). Every choice has a distinct rank
// from 0 to C(n, k) - 1.
function combRank(positions) {
  let r = 0;
  for (let i = 0; i < positions.length; i++) r += binom(positions[i], i + 1);
  return r;
}
// Inverse: the choice of k positions out of n with the given rank.
function combUnrank(rank, k, n) {
  const out = new Array(k);
  let r = rank;
  for (let i = k - 1; i >= 0; i--) {
    let p = i;
    while (binom(p + 1, i + 1) <= r) p++;
    out[i] = p;
    r -= binom(p, i + 1);
  }
  return out;
}
// Lehmer rank of an ordering: values are a permutation of 0..k-1.
function lehmerRank(order) {
  let r = 0;
  const seen = new Array(order.length).fill(false);
  for (let i = 0; i < order.length; i++) {
    let smaller = 0;
    for (let v = 0; v < order[i]; v++) if (!seen[v]) smaller++;
    r = r * (order.length - i) + smaller;
    seen[order[i]] = true;
  }
  return r;
}
function lehmerUnrank(rank, k) {
  const avail = Array.from({ length: k }, (_, i) => i);
  const out = new Array(k);
  let r = rank;
  for (let i = 0; i < k; i++) {
    const f = factorial(k - 1 - i);
    const q = (r / f) | 0;
    r -= q * f;
    out[i] = avail.splice(q, 1)[0];
  }
  return out;
}

// A permutation coordinate for a subset of pieces: which positions hold the
// subset (combination rank) times k!, plus the order of the subset pieces in
// those positions (Lehmer rank). `pieces` are the piece numbers, `perm` the
// cube's permutation array, `nPos` its length.
function subsetCoord(pieces, perm, nPos) {
  const k = pieces.length;
  const positions = [];
  const order = [];
  const inSubset = new Uint8Array(nPos);
  for (const p of pieces) inSubset[p] = 1;
  for (let pos = 0; pos < nPos; pos++) {
    if (inSubset[perm[pos]]) {
      positions.push(pos);
      order.push(pieces.indexOf(perm[pos]));
    }
  }
  return combRank(positions) * factorial(k) + lehmerRank(order);
}
function subsetSet(pieces, nPos, coord, perm) {
  const k = pieces.length;
  const f = factorial(k);
  const positions = combUnrank((coord / f) | 0, k, nPos);
  const order = lehmerUnrank(coord % f, k);
  for (let i = 0; i < nPos; i++) perm[i] = -1;
  for (let i = 0; i < k; i++) perm[positions[i]] = pieces[order[i]];
  return perm;
}

// ---------------------------------------------------------------- coordinates
// twist: base-3 digits of co[0..6] (co[7] follows from the orientation sum).
// flip: base-2 digits of eo[0..10] (eo[11] follows). slice: which 4 of the 12
// edge positions hold the slice edges FR, FL, BL, BR (pieces 8..11).
// frToBr: slice rank * 24 + the order of the slice edges in their positions.
// urfToDlf: corners 0..5 (subset coordinate). urToUl / ubToDf: edges 0..2 and
// 3..5. urToDf: edges 0..5, only meaningful while they sit in the eight U/D
// positions (true in G1). slice2: the order of the four slice edges inside
// the slice positions (G1 states only).

const twistOf = (c) => {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
};
function twistSet(c, v) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    v = (v / 3) | 0;
    sum += c.co[i];
  }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
const flipOf = (c) => {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
};
function flipSet(c, v) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    v = (v / 2) | 0;
    sum += c.eo[i];
  }
  c.eo[11] = sum % 2;
  return c;
}
const SLICE_PIECES = [8, 9, 10, 11];
// The rank counts the slice-edge positions from the far end, so the solved
// slice — the edges in the last four positions — has rank 0, and the pruning
// tables can be read from index 0.
function sliceOf(c) {
  const positions = [];
  for (let pos = 0; pos < 12; pos++) if (c.ep[pos] >= 8) positions.push(11 - pos);
  positions.sort((a, b) => a - b);
  return combRank(positions);
}
function sliceSet(c, rank) {
  const positions = new Set(combUnrank(rank, 4, 12).map((p) => 11 - p));
  for (let pos = 0; pos < 12; pos++) c.ep[pos] = -1;
  const slice = [8, 9, 10, 11];
  let s = 0;
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let r = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (positions.has(pos)) c.ep[pos] = slice[s++];
    else c.ep[pos] = rest[r++];
  }
  return c;
}
const frToBrOf = (c) => {
  const positions = [];
  const order = [];
  for (let pos = 0; pos < 12; pos++) {
    if (c.ep[pos] >= 8) {
      positions.push(pos);
      order.push(c.ep[pos] - 8);
    }
  }
  return combRank(positions) * 24 + lehmerRank(order);
};
function frToBrSet(c, v) {
  const positions = combUnrank((v / 24) | 0, 4, 12);
  const order = lehmerUnrank(v % 24, 4);
  for (let pos = 0; pos < 12; pos++) c.ep[pos] = -1;
  const rest = [0, 1, 2, 3, 4, 5, 6, 7];
  let r = 0;
  const posSet = new Set(positions);
  for (let pos = 0; pos < 12; pos++) if (!posSet.has(pos)) c.ep[pos] = rest[r++];
  for (let i = 0; i < 4; i++) c.ep[positions[i]] = 8 + order[i];
  return c;
}
const urfToDlfOf = (c) => subsetCoord([0, 1, 2, 3, 4, 5], c.cp, 8);
function urfToDlfSet(c, v) {
  subsetSet([0, 1, 2, 3, 4, 5], 8, v, c.cp);
  const rest = [6, 7];
  let r = 0;
  for (let i = 0; i < 8; i++) if (c.cp[i] === -1) c.cp[i] = rest[r++];
  return c;
}
const urToUlOf = (c) => subsetCoord([0, 1, 2], c.ep, 12);
function urToUlSet(c, v) {
  subsetSet([0, 1, 2], 12, v, c.ep);
  const rest = [3, 4, 5, 6, 7, 8, 9, 10, 11];
  let r = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] === -1) c.ep[i] = rest[r++];
  return c;
}
const ubToDfOf = (c) => subsetCoord([3, 4, 5], c.ep, 12);
function ubToDfSet(c, v) {
  subsetSet([3, 4, 5], 12, v, c.ep);
  const rest = [0, 1, 2, 6, 7, 8, 9, 10, 11];
  let r = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] === -1) c.ep[i] = rest[r++];
  return c;
}
const urToDfOf = (c) => subsetCoord([0, 1, 2, 3, 4, 5], c.ep, 12);
function urToDfSet(c, v) {
  subsetSet([0, 1, 2, 3, 4, 5], 12, v, c.ep);
  const rest = [6, 7, 8, 9, 10, 11];
  let r = 0;
  for (let i = 0; i < 12; i++) if (c.ep[i] === -1) c.ep[i] = rest[r++];
  return c;
}
// Order of the slice edges in the four slice positions (8..11); only read on
// G1 states, where the slice edges are exactly there.
function slice2Of(c) {
  const order = [];
  for (let pos = 8; pos < 12; pos++) order.push(c.ep[pos] - 8);
  return lehmerRank(order);
}
function slice2Set(c, v) {
  const order = lehmerUnrank(v, 4);
  for (let pos = 8; pos < 12; pos++) c.ep[pos] = 8 + order[pos - 8];
  return c;
}
function parityOf(c) {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- move tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_FRTOBR = 11880;
const N_URFTODLF = 20160;
const N_URTODF = 20160;
const N_URTOUL = 1320;
const N_UBTODF = 1320;
const N_SLICE2 = 24;

// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
// Moves allowed after a move of face f: never the same face twice running,
// and opposite faces only in the order U D, R L, F B (the other order is the
// same pair of moves, so it would only duplicate work). Index 6 is "start".
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)),
);
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

const T = { ready: false };

// The tables, exported for inspection and testing only.
export { T };
// Coordinate helpers, exported for testing only.
export { twistOf, flipOf, sliceOf, frToBrOf, urfToDlfOf, urToUlOf, ubToDfOf, urToDfOf, slice2Of, parityOf, dist1, dist2 };

// Build a move table for one coordinate: set the cube to each value, turn
// each face through its three powers, read the coordinate back.
function moveTable(size, setFn, getFn) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    setFn(cube, i);
    for (let face = 0; face < 6; face++) {
      for (let p = 0; p < 3; p++) {
        cube.turn(face * 3);
        table[i * 18 + face * 3 + p] = getFn(cube);
      }
      cube.turn(face * 3); // fourth quarter turn restores the cube
    }
  }
  return table;
}
// Same, but only for the ten phase-2 moves (used where the coordinate is
// only meaningful inside G1, so other moves could take it out of range).
function moveTable2(size, setFn, getFn) {
  const table = new Int32Array(size * 10);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    for (let mi = 0; mi < 10; mi++) {
      setFn(cube, i);
      cube.turn(MOVES2[mi]);
      table[i * 10 + mi] = getFn(cube);
    }
  }
  return table;
}

// Breadth-first distances from the solved value: table[next] = table[cur]+1
// the first time next is reached. step(cur, moveIndex) gives the neighbour.
function pruningTable(size, moveCount, step) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur] + 1;
    for (let m = 0; m < moveCount; m++) {
      const nxt = step(cur, m);
      if (table[nxt] === 255) {
        table[nxt] = d;
        queue[tail++] = nxt;
      }
    }
  }
  return table;
}

export function initTables() {
  if (T.ready) return;
  T.twist = moveTable(N_TWIST, twistSet, twistOf);
  T.flip = moveTable(N_FLIP, flipSet, flipOf);
  T.slice = moveTable(N_SLICE, sliceSet, sliceOf);
  T.frToBr = moveTable(N_FRTOBR, frToBrSet, frToBrOf);
  T.urfToDlf = moveTable(N_URFTODLF, urfToDlfSet, urfToDlfOf);
  T.urToUl = moveTable(N_URTOUL, urToUlSet, urToUlOf);
  T.ubToDf = moveTable(N_UBTODF, ubToDfSet, ubToDfOf);
  T.urToDf2 = moveTable2(N_URTODF, urToDfSet, urToDfOf);
  T.slice2 = moveTable2(N_SLICE2, slice2Set, slice2Of);
  // merge[x][y]: the URtoDF coordinate of the cube whose UR/UF/UL edges are
  // placed as x says and whose UB/DR/DF edges are placed as y says; -1 when
  // the two placements claim the same position. The untracked positions take
  // the untracked pieces 6..11, so the combined cube is a real permutation
  // (filling them with their home piece instead could duplicate a tracked
  // piece and corrupt the coordinate).
  T.merge = new Int32Array(N_URTOUL * N_UBTODF);
  const a = new Cube();
  const b = new Cube();
  const c = new Cube();
  for (let x = 0; x < N_URTOUL; x++) {
    urToUlSet(a, x);
    for (let y = 0; y < N_UBTODF; y++) {
      ubToDfSet(b, y);
      let bad = false;
      const used = new Uint8Array(12);
      for (let pos = 0; pos < 12; pos++) {
        const pa = a.ep[pos] <= 2 ? a.ep[pos] : -1;
        const pb = b.ep[pos] >= 3 && b.ep[pos] <= 5 ? b.ep[pos] : -1;
        if (pa >= 0 && pb >= 0) {
          bad = true;
          break;
        }
        const v = pa >= 0 ? pa : pb;
        c.ep[pos] = v;
        if (v >= 0) used[v] = 1;
      }
      if (bad) {
        T.merge[x * N_UBTODF + y] = -1;
      } else {
        let nxt = 6;
        for (let pos = 0; pos < 12; pos++) {
          if (c.ep[pos] < 0) {
            while (used[nxt]) nxt++;
            c.ep[pos] = nxt;
            used[nxt] = 1;
          }
        }
        T.merge[x * N_UBTODF + y] = urToDfOf(c);
      }
    }
  }
  // Phase-1 pruning: (twist, slice) and (flip, slice) distances to G1.
  T.sliceTwist = pruningTable(N_TWIST * N_SLICE, 18, (i, m) => {
    const twist = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    return T.twist[twist * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  T.sliceFlip = pruningTable(N_FLIP * N_SLICE, 18, (i, m) => {
    const flip = (i / N_SLICE) | 0;
    const slice = i % N_SLICE;
    return T.flip[flip * 18 + m] * N_SLICE + T.slice[slice * 18 + m];
  });
  // Phase-2 pruning: (URFtoDLF, slice2, parity) and (URtoDF, slice2, parity)
  // distances to solved, under the ten phase-2 moves. A quarter turn flips
  // the corner parity, a half turn leaves it.
  const parityStep = (parity, mi) => parity ^ (MOVES2[mi] % 3 !== 1 ? 1 : 0);
  T.sliceUrfParity = pruningTable(N_URFTODLF * N_SLICE2 * 2, 10, (i, mi) => {
    const parity = i % 2;
    const s2 = ((i / 2) | 0) % N_SLICE2;
    const urf = ((i / 2 / N_SLICE2) | 0);
    const m = MOVES2[mi];
    return (T.urfToDlf[urf * 18 + m] * N_SLICE2 + T.slice2[s2 * 10 + mi]) * 2 + parityStep(parity, mi);
  });
  T.sliceUrToDfParity = pruningTable(N_URTODF * N_SLICE2 * 2, 10, (i, mi) => {
    const parity = i % 2;
    const s2 = ((i / 2) | 0) % N_SLICE2;
    const urtodf = ((i / 2 / N_SLICE2) | 0);
    return (T.urToDf2[urtodf * 10 + mi] * N_SLICE2 + T.slice2[s2 * 10 + mi]) * 2 + parityStep(parity, mi);
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search

// Position of each move inside MOVES2 (-1 when it is not a phase-2 move).
const MOVE2_POS = new Int8Array(18).fill(-1);
MOVES2.forEach((m, i) => {
  MOVE2_POS[m] = i;
});

// Work budget for the whole run, in search nodes. The entry answers ten
// cubes in one execution; this caps the total work so a slower machine still
// finishes inside the 60-second wall. Node counts are deterministic, so the
// cap never changes the answers between two runs on the same machine.
const TOTAL_NODE_CAP = 520_000_000;
let totalSpent = 0;

function inverseCube(cube) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) {
    inv.cp[cube.cp[i]] = i;
    inv.co[cube.cp[i]] = (3 - cube.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[cube.ep[i]] = i;
    inv.eo[cube.ep[i]] = cube.eo[i];
  }
  return inv;
}
function inverseMoves(moves) {
  return moves.slice().reverse().map((m) => {
    const face = (m / 3) | 0;
    const power = m % 3;
    return face * 3 + (power === 0 ? 2 : power === 2 ? 0 : 1);
  });
}
const solves = (cube, moves) => moves !== null && cube.clone().apply(moves).isSolved();

// Lower bounds on the moves still needed: phase 1 to G1, phase 2 to solved.
const dist1 = (flip, twist, slice) =>
  Math.max(T.sliceFlip[flip * N_SLICE + slice], T.sliceTwist[twist * N_SLICE + slice]);
const dist2 = (urtodf, urf, s2, parity) =>
  Math.max(
    T.sliceUrToDfParity[(urtodf * N_SLICE2 + s2) * 2 + parity],
    T.sliceUrfParity[(urf * N_SLICE2 + s2) * 2 + parity],
  );

// A first solution, found fast: phase 1 by increasing depth, phase 2 at the
// first G1 sequence it reaches. Used as the guaranteed fallback, so every
// cube is always answered even if the improving search finds nothing.
export function solveFirst(cube, maxLength = 22, nodeCap = 10_000_000) {
  initTables();
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const slice0 = sliceOf(cube);
  const frToBr0 = frToBrOf(cube);
  const parity0 = parityOf(cube);
  const urf0 = urfToDlfOf(cube);
  const urToUl0 = urToUlOf(cube);
  const ubToDf0 = ubToDfOf(cube);
  const path = new Int8Array(48);
  let spent = 0;
  let found = null;

  // Phase-2 coordinates after a phase-1 prefix, tracked incrementally.
  function phase2(depth, togo, urtodf, urf, s2, parity, last) {
    if (++spent > nodeCap) return false;
    if (togo === 0) return dist2(urtodf, urf, s2, parity) === 0;
    if (dist2(urtodf, urf, s2, parity) > togo) return false;
    for (const m of NEXT2[last]) {
      path[depth] = m;
      const mi = MOVE2_POS[m];
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.urToDf2[urtodf * 10 + mi],
          T.urfToDlf[urf * 18 + m],
          T.slice2[s2 * 10 + mi],
          parity ^ (m % 3 !== 1 ? 1 : 0),
          (m / 3) | 0,
        )
      ) {
        return true;
      }
    }
    return false;
  }
  function tryPhase2(d1, urf, frtobr, parity, urtoul, ubtodf, lastMove) {
    const urtodf = T.merge[urtoul * N_UBTODF + ubtodf];
    if (urtodf < 0) return false;
    const s2 = frtobr % N_SLICE2;
    const d2min = dist2(urtodf, urf, s2, parity);
    for (let d2 = d2min; d1 + d2 <= maxLength; d2++) {
      if (phase2(d1, d2, urtodf, urf, s2, parity, lastMove)) {
        found = Array.from(path.subarray(0, d1 + d2));
        return true;
      }
    }
    return false;
  }
  function phase1(depth, togo, flip, twist, slice, urf, frtobr, parity, urtoul, ubtodf, last) {
    if (found !== null || ++spent > nodeCap) return;
    if (togo === 0) {
      if (
        dist1(flip, twist, slice) === 0 &&
        (depth === 0 || !IN_MOVES2[path[depth - 1]])
      ) {
        tryPhase2(depth, urf, frtobr, parity, urtoul, ubtodf, depth === 0 ? 6 : (path[depth - 1] / 3) | 0);
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    for (const m of NEXT1[last]) {
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        T.flip[flip * 18 + m],
        T.twist[twist * 18 + m],
        T.slice[slice * 18 + m],
        T.urfToDlf[urf * 18 + m],
        T.frToBr[frtobr * 18 + m],
        parity ^ (m % 3 !== 1 ? 1 : 0),
        T.urToUl[urtoul * 18 + m],
        T.ubToDf[ubtodf * 18 + m],
        (m / 3) | 0,
      );
      if (found !== null || spent > nodeCap) return;
    }
  }
  for (let d1 = 0; d1 <= maxLength && found === null && spent <= nodeCap; d1++) {
    phase1(0, d1, flip0, twist0, slice0, urf0, frToBr0, parity0, urToUl0, ubToDf0, 6);
  }
  return { moves: found, nodes: spent };
}

// The improving search. Enumerate every phase-1 sequence to depth maxD1 that
// reaches G1, remember each one's phase-2 lower bound, sort by that bound,
// then run phase 2 in that order: the first completions found tighten the
// best length, and every later sequence whose bound cannot beat it is skipped
// without a single phase-2 node. Returns the shortest solution found, or null
// when the node budget runs out before any is found.
export function solveBatched(cube, maxD1 = 12, nodeCap = 45_000_000) {
  initTables();
  const cap = Math.min(nodeCap, TOTAL_NODE_CAP - totalSpent);
  if (cap <= 0) return { moves: null, nodes: 0 };
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const frToBr0 = frToBrOf(cube);
  const slice0 = sliceOf(cube);
  const parity0 = parityOf(cube);
  const urf0 = urfToDlfOf(cube);
  const urToUl0 = urToUlOf(cube);
  const ubToDf0 = ubToDfOf(cube);
  const sliceFlip = T.sliceFlip;
  const sliceTwist = T.sliceTwist;
  const flipT = T.flip;
  const twistT = T.twist;
  const sliceT = T.slice;
  let spent = 0;
  // The enumeration may need most of the budget, but phase 2 must still get
  // a share: a nearly-solved cube has a huge enumeration tree, and without
  // this split the run would spend everything listing sequences and never
  // try completing one.
  const enumCap = Math.min(cap - 1_000_000, 38_000_000);
  let enumStop = false;
  let stop = false;

  // Candidate lists, kept in flat arrays: sequence bytes, phase-1 depth,
  // phase-2 lower bound, and the phase-2 coordinates the sequence leaves.
  let room = 65536;
  let nCand = 0;
  let seqBuf = new Int8Array(room * 13);
  let candD1 = new Uint8Array(room);
  let candD2min = new Uint8Array(room);
  let candUrToDf = new Int32Array(room);
  let candUrf = new Int32Array(room);
  let candS2 = new Uint8Array(room);
  let candParity = new Uint8Array(room);
  let candLast = new Uint8Array(room);
  function grow() {
    const next = room * 2;
    const nb = new Int8Array(next * 13);
    nb.set(seqBuf);
    seqBuf = nb;
    const nd1 = new Uint8Array(next);
    nd1.set(candD1);
    candD1 = nd1;
    const nd2 = new Uint8Array(next);
    nd2.set(candD2min);
    candD2min = nd2;
    const nu = new Int32Array(next);
    nu.set(candUrToDf);
    candUrToDf = nu;
    const nf = new Int32Array(next);
    nf.set(candUrf);
    candUrf = nf;
    const ns = new Uint8Array(next);
    ns.set(candS2);
    candS2 = ns;
    const np = new Uint8Array(next);
    np.set(candParity);
    candParity = np;
    const nl = new Uint8Array(next);
    nl.set(candLast);
    candLast = nl;
    room = next;
  }
  const seq = new Int8Array(13);
  function collect(depth, urf, frtobr, parity, urtoul, ubtodf) {
    if (nCand === room) grow();
    let u = urf;
    let f = frtobr;
    let p = parity;
    let uu = urtoul;
    let ub = ubtodf;
    for (let i = 0; i < depth; i++) {
      const m = seq[i];
      u = T.urfToDlf[u * 18 + m];
      f = T.frToBr[f * 18 + m];
      p ^= m % 3 !== 1 ? 1 : 0;
      uu = T.urToUl[uu * 18 + m];
      ub = T.ubToDf[ub * 18 + m];
    }
    const urtodf = T.merge[uu * N_UBTODF + ub];
    if (urtodf < 0 || urtodf >= N_URTODF) return;
    const s2 = f % N_SLICE2;
    const d2min = dist2(urtodf, u, s2, p);
    seqBuf.set(seq.subarray(0, depth), nCand * 13);
    candD1[nCand] = depth;
    candD2min[nCand] = d2min;
    candUrToDf[nCand] = urtodf;
    candUrf[nCand] = u;
    candS2[nCand] = s2;
    candParity[nCand] = p;
    candLast[nCand] = depth === 0 ? 6 : (seq[depth - 1] / 3) | 0;
    nCand++;
  }
  function enum1(depth, togo, flip, twist, slice, last) {
    if (enumStop) return;
    if (++spent > enumCap) {
      enumStop = true;
      return;
    }
    if (togo === 0) {
      const fi = flip * N_SLICE + slice;
      const ti = twist * N_SLICE + slice;
      if (
        (sliceFlip[fi] > sliceTwist[ti] ? sliceFlip[fi] : sliceTwist[ti]) === 0 &&
        (depth === 0 || !IN_MOVES2[seq[depth - 1]])
      ) {
        collect(depth, urf0, frToBr0, parity0, urToUl0, ubToDf0);
      }
      return;
    }
    const fi = flip * N_SLICE + slice;
    const ti = twist * N_SLICE + slice;
    if ((sliceFlip[fi] > sliceTwist[ti] ? sliceFlip[fi] : sliceTwist[ti]) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      seq[depth] = m;
      enum1(
        depth + 1,
        togo - 1,
        flipT[flip * 18 + m],
        twistT[twist * 18 + m],
        sliceT[slice * 18 + m],
        (m / 3) | 0,
      );
      if (enumStop) return;
    }
  }
  for (let d1 = 0; d1 <= maxD1 && !enumStop; d1++) enum1(0, d1, flip0, twist0, slice0, 6);
  const enumSpent = spent;

  // Most promising first: smallest phase-2 bound, then shortest phase 1,
  // then the order found (keeps the sort fully deterministic).
  const order = new Int32Array(nCand);
  for (let i = 0; i < nCand; i++) order[i] = i;
  order.sort((a, b) => {
    const ba = candD1[a] + candD2min[a] - (candD1[b] + candD2min[b]);
    if (ba !== 0) return ba;
    if (candD1[a] !== candD1[b]) return candD1[a] - candD1[b];
    return a - b;
  });

  let best = null;
  let bestLen = 99;
  const path = new Int8Array(40);
  function phase2(depth, togo, urtodf, urf, s2, parity, last) {
    if (++spent > cap) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urf, s2, parity) === 0;
    if (dist2(urtodf, urf, s2, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      const mi = MOVE2_POS[m];
      if (
        phase2(
          depth + 1,
          togo - 1,
          T.urToDf2[urtodf * 10 + mi],
          T.urfToDlf[urf * 18 + m],
          T.slice2[s2 * 10 + mi],
          parity ^ (m % 3 !== 1 ? 1 : 0),
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }
  for (let oi = 0; oi < nCand && !stop; oi++) {
    const ci = order[oi];
    if (candD1[ci] + candD2min[ci] >= bestLen) break;
    const d1 = candD1[ci];
    // A completion longer than 22 moves can never beat the first-solution
    // fallback, so it is not worth any phase-2 nodes.
    for (let d2 = candD2min[ci]; d1 + d2 < bestLen && d1 + d2 <= 22; d2++) {
      if (
        phase2(
          d1,
          d2,
          candUrToDf[ci],
          candUrf[ci],
          candS2[ci],
          candParity[ci],
          candLast[ci],
        )
      ) {
        const total = d1 + d2;
        best = new Array(total);
        for (let i = 0; i < d1; i++) best[i] = seqBuf[ci * 13 + i];
        for (let i = 0; i < d2; i++) best[d1 + i] = path[d1 + i];
        bestLen = total;
        break;
      }
      if (stop) break;
    }
  }
  totalSpent += spent;
  return { moves: best, nodes: spent, enumNodes: enumSpent, candidates: nCand };
}

// Solve one cube: a guaranteed first solution, then the batched search
// forward, then on the inverse cube when the answer is still long (a cube
// that is hard forward is often easy backwards, and the two searches are
// independent, so the shorter of the two wins).
export function solveCube(cube) {
  initTables();
  const first = solveFirst(cube);
  let best = first.moves;
  const fwd = solveBatched(cube);
  if (fwd.moves !== null && (best === null || fwd.moves.length < best.length) && solves(cube, fwd.moves)) {
    best = fwd.moves;
  }
  if (best !== null && best.length > 18) {
    const inv = solveBatched(inverseCube(cube));
    if (inv.moves !== null) {
      const back = inverseMoves(inv.moves);
      if (back.length < best.length && solves(cube, back)) best = back;
    }
  }
  // best is null only when no search found anything; the caller then writes
  // an empty answer for this cube rather than failing the whole run.
  return { moves: best, first: first.moves === null ? null : first.moves.length, forward: fwd, nodes: totalSpent };
}
