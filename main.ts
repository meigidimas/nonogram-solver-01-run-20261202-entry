// Nonogram solver: exact line solving by placement DP, queue propagation,
// probing, and depth-first search. Written fresh for
// nonogram-solver-01-run-20261202. Plain JavaScript, Node 22.
//
// A grid cell is 0 unknown, 1 filled, 2 empty. The solver never reads the
// wall clock: every budget is a count of work (search nodes / line solves),
// so two runs on one set write byte-identical output.
//
// Usage: node main.ts ; reads MAKEFUN_INPUT_DIR (default /input) and writes
// MAKEFUN_OUTPUT_DIR (default /output), one solution.txt per instance id.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export { parsePuzzle, solveLine, propagate, probeSweep, search, solvePuzzle, gridText, work };
export { UNKNOWN, FILLED, EMPTY };

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// Work budgets (counts, never time). A puzzle that exhausts its budget is
// answered with its best partial grid so the run still finishes. The
// per-puzzle cap keeps one hard puzzle from eating the set; the global cap
// keeps the whole run near a third of the 60 s wall (line solves run at
// roughly 20,000/s on this machine, slower under the grader).
const NODES_PER_PUZZLE = 2000;
const PROBE_ROUNDS = 20; // probing sweeps per search node, at most
const WORK_PER_PUZZLE = 120000; // line solves allowed for one puzzle
// (fresh-set i006 needed 93,069; the 90,000 cap cut it off just short)
const WORK_GLOBAL = 300000; // line solves allowed for the whole set

const work = { lineSolves: 0, limit: WORK_PER_PUZZLE, total: 0 };

// Scratch, sized for the largest side the rules allow (70) and the most
// blocks a line can hold. Reused by every line solve: no allocation in the
// hot path, so repeated propagation stays cheap.
const MAXN = 70;
const MAXW = MAXN + 1;
const MAXK = MAXN;
const F = new Uint8Array(MAXK * MAXW);
const B = new Uint8Array(MAXK * MAXW);
const P = new Uint8Array((MAXK + 1) * MAXW);
const S = new Uint8Array((MAXK + 1) * MAXW);
const fp = new Int32Array(MAXW);
const ep = new Int32Array(MAXW);
const possFill = new Uint8Array(MAXN);
const lineBuf = new Int8Array(MAXN);
const forcedBuf = new Int8Array(MAXN);

/** Parse puzzle.txt into {width, height, rows, cols}. */
function parsePuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(/\s+/).map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  return {
    width,
    height,
    rows: lines.slice(1, 1 + height).map(clue),
    cols: lines.slice(1 + height, 1 + height + width).map(clue),
  };
}

/**
 * Solve one line exactly: `cells[0..n)` (0/1/2) against `clue` (block
 * lengths). Writes the forced values into `out[0..n)` (0 = still unknown)
 * and returns true, or false when no placement of the clue fits.
 *
 * Method: forward table F[j][s] (blocks 0..j placeable with block j starting
 * at s) and backward table B[j][s], both built in O(n*k) with running
 * accumulators over the gap between neighbouring blocks; then prefix table
 * P[j][p] (blocks 0..j-1 fit inside [0,p)) and suffix table S[j][p]
 * (blocks j.. fit inside [p,n)). A cell is possibly filled when some block
 * of a jointly valid placement covers it, and possibly empty when some
 * placement leaves it uncovered. A cell forced by every placement is fixed.
 */
function solveLine(cells, clue, n, out) {
  const k = clue.length;
  work.lineSolves++;
  if (k === 0) {
    for (let i = 0; i < n; i++) {
      if (cells[i] === FILLED) return false;
      out[i] = EMPTY;
    }
    return true;
  }
  // The placement tables are shared scratch: clear them, or a previous
  // line's starts would leak into reads past this line's range.
  F.fill(0, 0, k * MAXW);
  B.fill(0, 0, k * MAXW);
  // Prefix counts of filled / empty cells, for O(1) range checks.
  fp[0] = 0;
  ep[0] = 0;
  for (let i = 0; i < n; i++) {
    fp[i + 1] = fp[i] + (cells[i] === FILLED ? 1 : 0);
    ep[i + 1] = ep[i] + (cells[i] === EMPTY ? 1 : 0);
  }
  // A block may start at s when its cells hold no EMPTY cell and the cells
  // directly beside it (when they exist) hold no FILLED cell.
  const canBlock = (j, s) => {
    const len = clue[j];
    if (s + len > n) return false;
    if (ep[s + len] - ep[s] !== 0) return false;
    if (s > 0 && cells[s - 1] === FILLED) return false;
    if (s + len < n && cells[s + len] === FILLED) return false;
    return true;
  };
  const W = MAXW;
  // Forward: F[j][s].
  for (let s = 0; s + clue[0] <= n; s++) {
    F[s] = canBlock(0, s) && fp[s] === 0 ? 1 : 0;
  }
  for (let j = 1; j < k; j++) {
    const prev = (j - 1) * W;
    const cur = j * W;
    const blen = clue[j - 1];
    let acc = 0; // acc[s]: some earlier block ends before s with a clean gap
    for (let s = 0; s + clue[j] <= n; s++) {
      if (s > 0) {
        // Step from s-1 to s: the gap grows by cells[s-1]; a new earlier
        // block start t = s-1-blen becomes eligible with an empty gap.
        const t = s - 1 - blen;
        if (t >= 0 && F[prev + t]) acc = 1;
        if (cells[s - 1] === FILLED) acc = 0;
      }
      F[cur + s] = acc && canBlock(j, s) ? 1 : 0;
    }
  }
  // Backward: B[j][s].
  for (let s = 0; s + clue[k - 1] <= n; s++) {
    B[(k - 1) * W + s] = canBlock(k - 1, s) && fp[n] - fp[s + clue[k - 1]] === 0 ? 1 : 0;
  }
  for (let j = k - 2; j >= 0; j--) {
    const next = (j + 1) * W;
    const cur = j * W;
    const blen = clue[j];
    let acc = 0; // acc[s]: some later block starts after s with a clean gap
    for (let s = n - blen; s >= 0; s--) {
      if (s < n - blen) {
        // Step from s+1 to s: the gap grows left by cells[s+blen]; a new
        // later block start t = s+blen+1 becomes eligible with an empty gap.
        const t = s + blen + 1;
        if (t + clue[j + 1] <= n && B[next + t]) acc = 1;
        if (cells[s + blen] === FILLED) acc = 0;
      }
      B[cur + s] = acc && canBlock(j, s) ? 1 : 0;
    }
  }
  // At least one joint placement must exist.
  let anyPlacement = false;
  const last = (k - 1) * W;
  for (let s = 0; s + clue[k - 1] <= n; s++) {
    if (F[last + s] && B[last + s]) { anyPlacement = true; break; }
  }
  if (!anyPlacement) return false;
  // Prefix table P[j][p]: blocks 0..j-1 fit inside [0,p).
  // P[0][p]: no blocks inside [0,p) means no filled cell there either.
  for (let p = 0; p <= n; p++) P[p] = fp[p] === 0 ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const row = j * MAXW;
    const frow = (j - 1) * W;
    const blen = clue[j - 1];
    let acc = 0;
    for (let p = 0; p <= n; p++) {
      if (p > 0) {
        // Old starts die when the gap grows over a filled cell; a start
        // whose block ends exactly at p has an empty gap and survives.
        if (cells[p - 1] === FILLED) acc = 0;
        const s = p - blen;
        if (s >= 0 && F[frow + s]) acc = 1;
      }
      P[row + p] = acc;
    }
  }
  // Suffix table S[j][p]: blocks j.. fit inside [p,n).
  // S[k][p]: no blocks left inside [p,n) means no filled cell there either.
  for (let p = 0; p <= n; p++) S[k * MAXW + p] = fp[n] - fp[p] === 0 ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const row = j * MAXW;
    const brow = j * W;
    let acc = 0;
    for (let p = n; p >= 0; p--) {
      if (p < n) {
        // Old starts die when the gap grows over a filled cell; a start
        // exactly at p has an empty gap and survives.
        if (cells[p] === FILLED) acc = 0;
        if (B[brow + p]) acc = 1;
      }
      S[row + p] = acc;
    }
  }
  // Possibly filled: covered by some block of a jointly valid placement.
  possFill.fill(0, 0, n);
  for (let j = 0; j < k; j++) {
    const frow = j * W;
    const brow = j * W;
    for (let s = 0; s + clue[j] <= n; s++) {
      if (F[frow + s] && B[brow + s]) {
        for (let i = s; i < s + clue[j]; i++) possFill[i] = 1;
      }
    }
  }
  // Possibly empty: some split of the blocks leaves the cell uncovered.
  for (let i = 0; i < n; i++) {
    if (cells[i] !== UNKNOWN) { out[i] = cells[i]; continue; }
    let possEmpty = 0;
    for (let j = 0; j <= k; j++) {
      if (P[j * MAXW + i] && S[j * MAXW + i + 1]) { possEmpty = 1; break; }
    }
    if (!possFill[i] && !possEmpty) return false;
    if (!possFill[i]) out[i] = EMPTY;
    else if (!possEmpty) out[i] = FILLED;
    else out[i] = UNKNOWN;
  }
  return true;
}

/**
 * Whether a full grid satisfies every clue. Used when propagation finishes
 * with no unknown cell: a line can become fully known through the other
 * direction's solves, so only a whole-grid check proves it consistent.
 */
function verifyGrid(puzzle, grid) {
  const { width, height, rows, cols } = puzzle;
  for (let y = 0; y < height; y++) {
    const clue = rows[y];
    let bi = 0;
    let run = 0;
    for (let x = 0; x <= width; x++) {
      const filled = x < width && grid[y * width + x] === FILLED;
      if (filled) run++;
      else if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
    if (bi !== clue.length) return false;
  }
  for (let x = 0; x < width; x++) {
    const clue = cols[x];
    let bi = 0;
    let run = 0;
    for (let y = 0; y <= height; y++) {
      const filled = y < height && grid[y * width + x] === FILLED;
      if (filled) run++;
      else if (run > 0) {
        if (bi >= clue.length || clue[bi] !== run) return false;
        bi++;
        run = 0;
      }
    }
    if (bi !== clue.length) return false;
  }
  return true;
}

/**
 * Propagate one puzzle to a fixed point. `grid` is modified in place.
 * With seedRow/seedCol given, only that row and column start dirty (a
 * probe); otherwise the whole grid starts dirty. Returns 'solved',
 * 'stuck', 'contradiction' or 'capped' (the puzzle's work budget ran out).
 * A line with no unknown cell is skipped (nothing to force); the closing
 * whole-grid check is what proves a finished grid consistent.
 */
function propagate(puzzle, grid, seedRow, seedCol) {
  const { width, height, rows, cols } = puzzle;
  const dirtyRow = new Uint8Array(height);
  const dirtyCol = new Uint8Array(width);
  if (seedRow === undefined) { dirtyRow.fill(1); dirtyCol.fill(1); }
  else { dirtyRow[seedRow] = 1; dirtyCol[seedCol] = 1; }
  let changed = true;
  while (changed) {
    changed = false;
    for (let y = 0; y < height; y++) {
      if (!dirtyRow[y]) continue;
      dirtyRow[y] = 0;
      let unknown = 0;
      for (let x = 0; x < width; x++) {
        lineBuf[x] = grid[y * width + x];
        if (lineBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (!solveLine(lineBuf, rows[y], width, forcedBuf)) return 'contradiction';
      for (let x = 0; x < width; x++) {
        if (forcedBuf[x] !== UNKNOWN && grid[y * width + x] === UNKNOWN) {
          grid[y * width + x] = forcedBuf[x];
          dirtyCol[x] = 1;
          changed = true;
        }
      }
      if (work.lineSolves >= work.limit || work.total + work.lineSolves >= WORK_GLOBAL) return 'capped';
    }
    for (let x = 0; x < width; x++) {
      if (!dirtyCol[x]) continue;
      dirtyCol[x] = 0;
      let unknown = 0;
      for (let y = 0; y < height; y++) {
        lineBuf[y] = grid[y * width + x];
        if (lineBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (!solveLine(lineBuf, cols[x], height, forcedBuf)) return 'contradiction';
      for (let y = 0; y < height; y++) {
        if (forcedBuf[y] !== UNKNOWN && grid[y * width + x] === UNKNOWN) {
          grid[y * width + x] = forcedBuf[y];
          dirtyRow[y] = 1;
          changed = true;
        }
      }
      if (work.lineSolves >= work.limit || work.total + work.lineSolves >= WORK_GLOBAL) return 'capped';
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return 'stuck';
  return verifyGrid(puzzle, grid) ? 'solved' : 'contradiction';
}

/**
 * One probing sweep over the unknown cells. For each, try both values with
 * a seeded propagation to a fixed point (a trial's cascade is bounded by
 * the grid, so no per-trial cap is needed):
 * - a value that contradicts fixes the cell to the other value, and the
 *   whole trial grid under that value is sound, so it is adopted at once;
 * - when both values survive, every cell the two trials agree on is forced
 *   no matter what the probed cell is, so those cells are fixed too, and
 *   the grid is re-propagated.
 * Returns {moved} (whether the sweep fixed anything), {solved} (a solved
 * grid found along the way), {contradiction} or {exhausted} (the global
 * work cap was hit). Every fix is a sound deduction from the grid as it
 * stands, so fixes stay valid as more cells are fixed later.
 */
function probeSweep(puzzle, grid) {
  const { width } = puzzle;
  let moved = false;
  for (let idx = 0; idx < grid.length; idx++) {
    if (grid[idx] !== UNKNOWN) continue;
    const y = (idx / width) | 0;
    const x = idx % width;
    const a = grid.slice();
    a[idx] = FILLED;
    const sa = propagate(puzzle, a, y, x);
    if (sa === 'capped') return { exhausted: true };
    if (sa === 'solved') return { solved: a };
    const b = grid.slice();
    b[idx] = EMPTY;
    const sb = propagate(puzzle, b, y, x);
    if (sb === 'capped') return { exhausted: true };
    if (sb === 'solved') return { solved: b };
    if (sa === 'contradiction' && sb === 'contradiction') return { contradiction: true };
    if (sa === 'contradiction') { grid.set(b); moved = true; continue; }
    if (sb === 'contradiction') { grid.set(a); moved = true; continue; }
    let agreed = false;
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === UNKNOWN && a[i] !== UNKNOWN && a[i] === b[i]) {
        grid[i] = a[i];
        agreed = true;
      }
    }
    if (agreed) {
      moved = true;
      const st = propagate(puzzle, grid, undefined, undefined);
      if (st === 'capped') return { exhausted: true };
      if (st === 'solved') return { solved: grid };
      if (st === 'contradiction') return { contradiction: true };
    }
  }
  return { moved };
}

/** Pick the unknown cell of the line (row or column) with fewest unknowns. */
function pickBranch(puzzle, grid) {
  const { width, height } = puzzle;
  let bestIdx = -1;
  let bestUnknowns = Infinity;
  for (let y = 0; y < height; y++) {
    let unknowns = 0;
    let first = -1;
    for (let x = 0; x < width; x++) {
      if (grid[y * width + x] === UNKNOWN) { unknowns++; if (first < 0) first = y * width + x; }
    }
    if (unknowns > 0 && unknowns < bestUnknowns) { bestUnknowns = unknowns; bestIdx = first; }
  }
  for (let x = 0; x < width; x++) {
    let unknowns = 0;
    let first = -1;
    for (let y = 0; y < height; y++) {
      if (grid[y * width + x] === UNKNOWN) { unknowns++; if (first < 0) first = y * width + x; }
    }
    if (unknowns > 0 && unknowns < bestUnknowns) { bestUnknowns = unknowns; bestIdx = first; }
  }
  return bestIdx;
}

/**
 * Depth-first search with probing at every node. Returns a solved grid,
 * null (unsatisfiable under the current branch), or 'exhausted' when a
 * budget ran out.
 */
function search(puzzle, grid, budget) {
  const status = propagate(puzzle, grid, undefined, undefined);
  if (status === 'capped') return 'exhausted';
  if (status === 'contradiction') return null;
  if (status === 'solved') return grid;
  // Probe in sweeps until a sweep moves nothing (each sweep's fixes are
  // sound, so the grid only ever gains forced cells).
  for (let round = 0; round < PROBE_ROUNDS; round++) {
    const res = probeSweep(puzzle, grid);
    if (res.exhausted) return 'exhausted';
    if (res.solved) return res.solved;
    if (res.contradiction) return null;
    if (!res.moved) break;
  }
  if (budget.nodes <= 0) return 'exhausted';
  const idx = pickBranch(puzzle, grid);
  if (idx < 0) return null;
  // Filled first: the planted grids are dense (about half the cells filled).
  for (const value of [FILLED, EMPTY]) {
    budget.nodes--;
    if (budget.nodes < 0) return 'exhausted';
    const next = grid.slice();
    next[idx] = value;
    const found = search(puzzle, next, budget);
    if (found === 'exhausted') return 'exhausted';
    if (found !== null) return found;
  }
  return null;
}

/** Solve one puzzle; always returns a full grid (partial if unsolved). */
function solvePuzzle(puzzle) {
  const grid = new Int8Array(puzzle.width * puzzle.height);
  work.lineSolves = 0;
  work.limit = WORK_PER_PUZZLE;
  const budget = { nodes: NODES_PER_PUZZLE };
  const found = search(puzzle, grid, budget);
  work.total += work.lineSolves;
  if (found !== null && found !== 'exhausted') return found;
  // Best effort: keep whatever propagation settled, leave the rest empty.
  return grid;
}

function gridText(puzzle, grid) {
  const { width, height } = puzzle;
  const rows = [];
  for (let y = 0; y < height; y++) {
    let row = '';
    for (let x = 0; x < width; x++) row += grid[y * width + x] === FILLED ? '#' : '.';
    rows.push(row);
  }
  return rows.join('\n') + '\n';
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Only run the set when executed directly (node main.ts); importing the
// module (for tests) must not touch /input or /output.
const isMain = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  for (const id of readdirSync(INPUT_DIR).sort()) {
    const puzzle = parsePuzzle(readFileSync(join(INPUT_DIR, id, 'puzzle.txt'), 'utf8'));
    // Once the set's work budget is spent, answer the rest trivially so
    // the run still ends well inside the wall.
    const grid = work.total >= WORK_GLOBAL
      ? new Int8Array(puzzle.width * puzzle.height)
      : solvePuzzle(puzzle);
    mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
    writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), gridText(puzzle, grid));
  }
}
