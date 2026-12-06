// main.ts — Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261206.
//
// One program answers all ten instances of a set in a single run. Each
// instance is a 54-letter facelet string in /input/<id>/cube.txt; the answer
// is a move string in /output/<id>/solution.txt, as short as the search can
// make it in the half-turn metric.
//
// How each cube is solved (see twophase.mjs for the search itself):
//   1. A first solution is found fast, so every cube always has an answer.
//   2. A batched two-phase search then looks for a shorter one: it lists
//      every phase-1 sequence to depth 12 that reaches the subgroup, sorts
//      them by their phase-2 lower bound, and completes the most promising
//      ones first.
//   3. When the answer is still long, the same search runs on the inverse
//      cube, since a cube that is hard forward is often easy backwards.
// The work is budgeted by node counts, never by the clock, so two runs write
// the same bytes. No network, no randomness, no dependencies beyond Node's
// built-ins.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Cube, moveName } from './cube.mjs';
import { initTables, solveCube } from './twophase.mjs';

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Solve one cube, returning its move numbers, or null when no search found
// anything (the caller then writes an empty answer for that cube).
function answerCube(cube) {
  const result = solveCube(cube);
  return result.moves;
}

initTables();
for (const id of readdirSync(I).sort()) {
  const cube = Cube.fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  const moves = answerCube(cube);
  // A null answer (no search found anything) is written as an empty move
  // string: that cube scores 0, but the run still answers every other cube.
  const text = moves === null ? '\n' : moves.map(moveName).join(' ') + '\n';
  if (moves !== null && !cube.clone().apply(moves).isSolved()) {
    throw new Error(`${id}: solution does not solve the cube`);
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}
