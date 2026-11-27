// Fast drop-in for makefun-diff 1.0.0: run(input) returns make.fun's own patch of
// { old, new }, two texts, as one JSON string (a string). The patch rule is the one
// the competition states: lines cut after every "\n", common prefix then common
// suffix kept, Myers's greedy search between them with the deletion preferred
// when a deletion and an insertion reach the same point, and hunks of up to 3
// kept lines around each change run, runs at most 6 kept lines apart sharing one.
//
// Speed comes from three changes over the reference's linked-list search:
//  - every distinct line of the middle is interned to a small integer once, so
//    the snake test is one integer compare instead of a string compare;
//  - the search keeps its furthest-reached x per diagonal in flat Int32Array
//    rows, one row per edit distance, instead of one heap object per path;
//  - the patch is built from the backtracked op list with plain loops.
// Nothing is cached from one case to the next: every run() call tokenizes,
// interns and searches its own input from scratch.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** A text's lines, each with its "\n" (the last one without, when the text does not end in one). */
function tokenize(text) {
  const parts = text.split('\n');
  const lines = [];
  const last = parts.length - 1;
  for (let i = 0; i < last; i++) lines.push(parts[i] + '\n');
  if (parts[last] !== '') lines.push(parts[last]);
  return lines;
}

/**
 * The edit script of the interned line-id arrays A into B, as merged runs
 * [{ kind, count }] in order, kind one of KEEP / DELETE / INSERT. This is the
 * reference's search, step for step: d = 0, 1, 2, ... edits; each diagonal
 * k = x - y from -d to d in steps of 2; a diagonal's furthest point is the
 * deletion from k - 1 or the insertion from k + 1, whichever reaches further
 * into the old text, the deletion when both reach one point; a move past the
 * end of either text is no candidate; from that point the path follows every
 * run of equal lines as far as it goes; the first path to reach both ends is
 * the script.
 *
 * The rows are kept whole, one Int32Array per edit distance, so the winning
 * path can be walked back. Row d holds, at index k + d, the x (old lines
 * consumed) the furthest path of d edits reaches on diagonal k after its
 * snake, or -1 where no path of d edits reaches that diagonal. The loop
 * below walks cur = k + d from 0 to 2d in steps of 2, so the deletion's
 * predecessor is the previous row's cell cur - 2 and the insertion's is cell
 * cur, with no index arithmetic or bounds test per candidate beyond the
 * row's own edges.
 */
function editRuns(A, B) {
  const N = A.length;
  const M = B.length;
  if (N === 0 && M === 0) return [];

  const rows = [];
  // d = 0: the snake from (0, 0), where x and y stay equal.
  let x = 0;
  let y = 0;
  const span0 = N < M ? N : M;
  while (x < span0 && A[x] === B[x]) x++;
  y = x;
  const row0 = new Int32Array(1);
  row0[0] = x;
  rows.push(row0);

  let D = 0;
  let kFinal = 0;
  if (x < N || y < M) {
    let done = false;
    for (let d = 1; d <= N + M && !done; d++) {
      const row = new Int32Array(2 * d + 1);
      row.fill(-1);
      const prev = rows[d - 1];
      const rowEnd = 2 * d;
      for (let cur = 0; cur <= rowEnd; cur += 2) {
        const k = cur - d;
        let canRemove = false;
        let canAdd = false;
        let byDel = -2;
        let byIns = -2;
        if (cur >= 2) {
          const xp = prev[cur - 2];
          if (xp >= 0 && xp < N) {
            canRemove = true;
            byDel = xp + 1;
          }
        }
        if (cur <= rowEnd - 2) {
          const xp = prev[cur];
          if (xp >= 0 && xp - (k + 1) < M) {
            canAdd = true;
            byIns = xp;
          }
        }
        if (!canRemove && !canAdd) continue;
        let nx;
        let ny;
        if (canRemove && (!canAdd || byDel >= byIns)) {
          nx = byDel;
          ny = nx - k;
        } else {
          nx = byIns;
          ny = nx - k;
        }
        let span = N - nx;
        const spanM = M - ny;
        if (spanM < span) span = spanM;
        let s = 0;
        while (s < span && A[nx + s] === B[ny + s]) s++;
        nx += s;
        ny += s;
        row[cur] = nx;
        if (nx >= N && ny >= M) {
          D = d;
          kFinal = k;
          done = true;
          break;
        }
      }
      rows.push(row);
    }
    if (!done) throw new Error('makefun-diff: the search ended without reaching both ends');
  }

  // Walk the winning path back from (D, kFinal): at each step the predecessor
  // is decided by the same rule the forward pass used, recomputed from the
  // stored row below, so the backtracked script is the forward pass's own.
  const rev = [];
  let k = kFinal;
  x = rows[D][k + D];
  y = x - k;
  for (let d = D; d >= 1; d--) {
    const prev = rows[d - 1];
    const cur = k + d;
    let canRemove = false;
    let canAdd = false;
    let byDel = -2;
    let byIns = -2;
    if (cur >= 2) {
      const xp = prev[cur - 2];
      if (xp >= 0 && xp < N) {
        canRemove = true;
        byDel = xp + 1;
      }
    }
    if (cur <= 2 * d - 2) {
      const xp = prev[cur];
      if (xp >= 0 && xp - (k + 1) < M) {
        canAdd = true;
        byIns = xp;
      }
    }
    let prevK;
    let op;
    if (canRemove && (!canAdd || byDel >= byIns)) {
      prevK = k - 1;
      op = DELETE;
    } else {
      prevK = k + 1;
      op = INSERT;
    }
    const px = prev[prevK + (d - 1)];
    const py = px - prevK;
    const sx = op === DELETE ? px + 1 : px;
    const sy = op === DELETE ? py : py + 1;
    const keeps = x - sx;
    for (let i = 0; i < keeps; i++) rev.push(KEEP);
    rev.push(op);
    x = px;
    y = py;
    k = prevK;
  }
  for (let i = 0; i < x; i++) rev.push(KEEP);
  rev.reverse();

  const runs = [];
  for (let i = 0; i < rev.length; i++) {
    const kind = rev[i];
    const lastRun = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (lastRun !== undefined && lastRun.kind === kind) lastRun.count++;
    else runs.push({ kind, count: 1 });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? op + line : op + line + '\n%\n';
}

/** make.fun's own patch of input.old into input.new (the competition's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const n2 = n - prefix - suffix;
  const m2 = m - prefix - suffix;

  // Intern the middle's lines to ids, so the search compares integers.
  const ids = new Map();
  let nextId = 0;
  const A = new Int32Array(n2);
  for (let i = 0; i < n2; i++) {
    const s = a[prefix + i];
    let id = ids.get(s);
    if (id === undefined) {
      id = nextId++;
      ids.set(s, id);
    }
    A[i] = id;
  }
  const B = new Int32Array(m2);
  for (let j = 0; j < m2; j++) {
    const s = b[prefix + j];
    let id = ids.get(s);
    if (id === undefined) {
      id = nextId++;
      ids.set(s, id);
    }
    B[j] = id;
  }

  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of editRuns(A, B)) {
    const lastRun = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (lastRun !== undefined && lastRun.kind === r.kind) lastRun.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) {
    const lastRun = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (lastRun !== undefined && lastRun.kind === KEEP) lastRun.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.length > 0 ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length > 0 ? hunks[hunks.length - 1] : undefined;
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at]));
  }
  return out.join('');
}
