// Pure pickleball scheduling engine — no React, fully unit-testable.
//
// Roster size suggests the court count — 12 players → 3 courts, 8 to 11 → 2, fewer → 1 —
// and the caller may pick any count the roster can fill (4 players a court); the rest sit
// out and rotate in. Modes:
//   - coed: every team is 1 M + 1 F
//   - same-gender (non-coed, 8 players, 4M+4F): men on one court, women on the other
//   - open: no gender constraint
// Fixed couples (up to 4) always play together whenever both are in a game;
// leaving them empty lets partners rotate for a richer mix.

export function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export const MAX_COURTS = 3;
export const courtsFor = (n) => (n >= 12 ? 3 : n >= 8 ? 2 : 1);
// Every court count this roster can fill, e.g. 8 players → [1, 2].
export const courtChoices = (n) =>
  Array.from({ length: Math.min(MAX_COURTS, Math.floor(n / 4)) }, (_, i) => i + 1);

// The game count at which a roster's schedule is already as level as the
// arithmetic allows — its natural stopping point.
//   6 players, 1 court  → 9 games: every pair partners once, 3 pairs twice, everyone sits 3.
//   8 players, 2 courts → 7 games: every pair partners exactly once and opposes exactly twice.
//   9 players, 2 courts → 9 games: every pair partners exactly once, everyone sits once.
//  10 players, 2 courts → 9 games: nobody repeats a partner (36 of the 45 pairs).
// Past that point a schedule built in one pass is fair only at the finish line: it
// reaches the same end state, but stop it early and you are mid-pattern, with some
// pairs never having partnered. Building the block first and extending from it is
// fair at BOTH stopping points, which matters because the night ends when it ends
// (Rich 2026-09-17). null → no natural block, build in one pass as before.
export function fairBlock(n, courts) {
  if (courts === 1 && n === 6) return 9;
  if (courts === 2 && n === 8) return 7;
  if (courts === 2 && (n === 9 || n === 10)) return 9;
  return null;
}

// Per-player count maps start empty, or carry a frozen prefix's totals forward.
function seedCounts(players, src) {
  const out = {};
  players.forEach((p) => {
    out[p] = { ...((src && src[p]) || {}) };
  });
  return out;
}

const GAME_TRIES = 40;          // rerolls per game before accepting an over-cap one
const LOPSIDED_PENALTY = 1000000; // outranks everything: a lopsided match is never traded for variety
const OVER_CAP_PENALTY = 5000;  // dwarfs every soft penalty, so caps win ties
const CAP_TIME = 8000;          // ms we will spend chasing a cap-clean schedule
const permutations = (arr) =>
  arr.length <= 1 ? [arr] : arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((r) => [x, ...r]));

// Greedy matching that prefers partners who haven't played together yet.
// poolB given → cross-match A (men) with B (women); otherwise pair A with itself.
function greedyPairs(poolA, poolB, partner) {
  const pairs = [];
  if (poolB) {
    const men = shuffle(poolA);
    let women = shuffle(poolB);
    for (const m of men) {
      women.sort((x, y) => (partner[m][x] || 0) - (partner[m][y] || 0));
      const w = women[0];
      pairs.push([m, w]);
      women = women.filter((p) => p !== w);
    }
  } else {
    let rest = shuffle(poolA);
    while (rest.length) {
      const a = rest.shift();
      rest.sort((x, y) => (partner[a][x] || 0) - (partner[a][y] || 0));
      const b = rest.shift();
      pairs.push([a, b]);
    }
  }
  return pairs;
}

// How often a pair may partner before we call it a repeat too many. Every
// player plays `gamesPer` games and may draw from `pool` partners, so some pair
// must repeat once the games outrun the pool — this is that unavoidable floor.
// null → don't enforce (fixed couples partner every game by design).
export function partnerCap(players, opts = {}) {
  const { genders = {}, coed = false, segregate = false, courts = 1, numGames = 3, fixedPairs = [] } = opts;
  if (fixedPairs.length) return null;
  const n = players.length;
  const men = players.filter((p) => genders[p] === "M").length;
  const women = n - men;
  const floor = (games, pool) => (pool < 1 ? null : Math.max(1, Math.ceil(games / pool)));

  if (coed) {
    // Half the seats go to each gender, and you only ever partner the other one.
    if (!men || !women) return null;
    const seats = 2 * courts * numGames;
    const capM = floor(Math.ceil(seats / men), women);
    const capF = floor(Math.ceil(seats / women), men);
    if (capM == null || capF == null) return null;
    return Math.max(capM, capF); // lenient side, so the target stays reachable
  }
  const pool = segregate ? Math.max(men, women) - 1 : n - 1;
  return floor(Math.ceil((courts * 4 * numGames) / n), pool);
}

// Pairs partnered more often than the cap allows, and by how much in total.
export function overCap(partner, players, cap) {
  if (cap == null) return 0;
  let excess = 0;
  for (const p of players)
    for (const q of Object.keys(partner[p]))
      if (p < q && partner[p][q] > cap) excess += partner[p][q] - cap;
  return excess;
}

// Lopsided matches: two starred players teamed up against a team with a woman on it (Rich
// 2026-12-30). Two starred players together against two men is fine, and so is one on each side.
export function lopsidedCount(courtList, genders, starred) {
  if (!starred || starred.size < 2) return 0;
  const both = (t) => starred.has(t[0]) && starred.has(t[1]);
  const mixed = (t) => genders[t[0]] === "F" || genders[t[1]] === "F";
  return courtList.filter(([t1, t2]) => (both(t1) && mixed(t2)) || (both(t2) && mixed(t1))).length;
}

// Build one game (all courts) from the playing set. null on failure.
export function formGame(playing, genders, coed, segregate, fixedPairs, partner) {
  const courts = playing.length / 4;

  const used = new Set();
  const locked = [];
  for (const [a, b] of fixedPairs) {
    if (playing.includes(a) && playing.includes(b)) {
      locked.push([a, b]);
      used.add(a);
      used.add(b);
    }
  }
  const rest = playing.filter((p) => !used.has(p));

  let pairs = [...locked];
  if (coed) {
    const men = rest.filter((p) => genders[p] === "M");
    const women = rest.filter((p) => genders[p] === "F");
    if (men.length !== women.length) return null;
    pairs = pairs.concat(greedyPairs(men, women, partner));
  } else if (segregate) {
    const men = rest.filter((p) => genders[p] === "M");
    const women = rest.filter((p) => genders[p] === "F");
    if (men.length % 2 || women.length % 2) return null;
    pairs = pairs.concat(greedyPairs(men, null, partner));
    pairs = pairs.concat(greedyPairs(women, null, partner));
  } else {
    pairs = pairs.concat(greedyPairs(rest, null, partner));
  }

  let courtList;
  if (segregate) {
    const menPairs = pairs.filter((pr) => genders[pr[0]] === "M" && genders[pr[1]] === "M");
    const womenPairs = pairs.filter((pr) => genders[pr[0]] === "F" && genders[pr[1]] === "F");
    if (menPairs.length + womenPairs.length !== pairs.length) return null;
    courtList = [];
    for (let i = 0; i < menPairs.length; i += 2) courtList.push([menPairs[i], menPairs[i + 1]]);
    for (let i = 0; i < womenPairs.length; i += 2) courtList.push([womenPairs[i], womenPairs[i + 1]]);
  } else {
    const sp = shuffle(pairs);
    courtList = [];
    for (let i = 0; i < sp.length; i += 2) courtList.push([sp[i], sp[i + 1]]);
  }

  if (courtList.length !== courts) return null;
  for (const c of courtList) if (c.length !== 2 || !c[0] || !c[1]) return null;
  return courtList;
}

// Pick this game's sitters: balance sit counts, never sit two games in a row.
export function chooseSitters(players, genders, coed, courts, sitCounts, lastSitters) {
  const sitPerGame = players.length - courts * 4;
  if (sitPerGame <= 0) return [];

  const pickLowest = (pool, k) => {
    if (k <= 0) return [];
    // Fewer than half sit: nobody sits two games running, and the fewest-sat go first.
    if (k * 2 < pool.length) {
      const elig = pool.filter((p) => !lastSitters.has(p));
      if (elig.length < k) return null;
      const sorted = shuffle(elig).sort((a, b) => sitCounts[a] - sitCounts[b]);
      return sorted.slice(0, k);
    }
    // Half or more sit (8 players on one court): "never twice running" would lock the same
    // four together all night, playing and sitting as a block. So it becomes a lean rather
    // than a rule — a little randomness lets people cross between the groups, and the search
    // above keeps whichever night came out with the sits level and the partners mixed.
    const weight = (p) => sitCounts[p] + (lastSitters.has(p) ? 0.75 : 0) + Math.random() * 1.5;
    return pool
      .map((p) => [p, weight(p)])
      .sort((a, b) => a[1] - b[1])
      .slice(0, k)
      .map(([p]) => p);
  };

  if (coed) {
    const men = players.filter((p) => genders[p] === "M");
    const women = players.filter((p) => genders[p] === "F");
    const sitM = men.length - 2 * courts;
    const sitF = women.length - 2 * courts;
    if (sitM < 0 || sitF < 0) return null;
    const sm = pickLowest(men, sitM);
    const sf = pickLowest(women, sitF);
    if (!sm || !sf) return null;
    return [...sm, ...sf];
  }
  return pickLowest(players, sitPerGame);
}

// `seed` continues a frozen earlier stage: its partner/opponent/sit totals carry in,
// so the games built here are chosen against what has already been played.
export function buildOnce(players, genders, numGames, coed, segregate, fixedPairs, courts, cap = null, seed = null, starred = null) {
  const schedule = [];
  const partner = seedCounts(players, seed && seed.partner);
  const opponent = seedCounts(players, seed && seed.opponent);
  const sitCounts = {};
  players.forEach((p) => {
    sitCounts[p] = (seed && seed.sitCounts && seed.sitCounts[p]) || 0;
  });
  let lastSitters = new Set((seed && seed.lastSitters) || []);
  const gameOffset = (seed && seed.schedule && seed.schedule.length) || 0;
  // Games each player has had on each court so far (carried in from a frozen earlier stage).
  const courtSeen = {};
  players.forEach((p) => {
    courtSeen[p] = Array(courts).fill(0);
  });
  ((seed && seed.schedule) || []).forEach((g) =>
    g.courts.forEach((ct, ci) => ct.forEach((t) => t.forEach((p) => courtSeen[p] && courtSeen[p][ci]++)))
  );

  const locked = new Set(fixedPairs.map(([a, b]) => pairKey(a, b)));
  // A game is "clean" when no pair in it exceeds the cap; fixed couples exempt.
  const clean = (courtList) =>
    cap == null ||
    courtList.every((ct) =>
      ct.every(([a, b]) => locked.has(pairKey(a, b)) || (partner[a][b] || 0) + 1 <= cap)
    );

  for (let g = 1; g <= numGames; g++) {
    let sitters = null;
    let sitSet = null;
    let courtList = null;
    let leastBad = Infinity;
    // Both sitter choice and pairing are randomised, so reroll this game a few
    // times before giving up — far cheaper than restarting the whole schedule.
    for (let attempt = 0; attempt < GAME_TRIES; attempt++) {
      const trySitters = chooseSitters(players, genders, coed, courts, sitCounts, lastSitters);
      if (trySitters === null) return null;
      const trySet = new Set(trySitters);
      const playing = players.filter((p) => !trySet.has(p));
      const built = formGame(playing, genders, coed, segregate, fixedPairs, partner);
      if (!built) return null;
      const bad = lopsidedCount(built, genders, starred) * 10 + (clean(built) ? 0 : 1);
      if (bad < leastBad) {
        leastBad = bad;
        courtList = built;
        sitters = trySitters;
        sitSet = trySet;
      }
      if (bad === 0) break;
    }
    if (!courtList) return null;

    // Which match goes on which court is free: take the order that keeps everyone's time on
    // each court most level so far (levelCourts() below finishes the job).
    if (courtList.length > 1) {
      let bestOrder = null;
      let bestCost = Infinity;
      for (const order of permutations(courtList.map((_, i) => i))) {
        let cost = 0;
        order.forEach((mi, ci) =>
          courtList[mi].forEach((t) => t.forEach((p) => {
            cost += 2 * courtSeen[p][ci] + 1; // growth of the sum of squares
          }))
        );
        cost += Math.random() * 0.01; // break ties differently each run
        if (cost < bestCost) {
          bestCost = cost;
          bestOrder = order;
        }
      }
      courtList = bestOrder.map((mi) => courtList[mi]);
      courtList.forEach((ct, ci) => ct.forEach((t) => t.forEach((p) => courtSeen[p][ci]++)));
    }

    courtList.forEach(([t1, t2]) => {
      partner[t1[0]][t1[1]] = (partner[t1[0]][t1[1]] || 0) + 1;
      partner[t1[1]][t1[0]] = (partner[t1[1]][t1[0]] || 0) + 1;
      partner[t2[0]][t2[1]] = (partner[t2[0]][t2[1]] || 0) + 1;
      partner[t2[1]][t2[0]] = (partner[t2[1]][t2[0]] || 0) + 1;
      for (const a of t1) for (const b of t2) {
        opponent[a][b] = (opponent[a][b] || 0) + 1;
        opponent[b][a] = (opponent[b][a] || 0) + 1;
      }
    });

    sitters.forEach((p) => sitCounts[p]++);
    schedule.push({ game: gameOffset + g, courts: courtList, sitting: sitters });
    lastSitters = sitSet;
  }
  // The caller scores the whole night, so hand back the prefix's games too.
  const full = seed && seed.schedule ? [...seed.schedule, ...schedule] : schedule;
  return { schedule: full, partner, opponent, sitCounts, lastSitters: [...lastSitters] };
}

export function scoreSchedule({ schedule, partner, opponent, sitCounts }, players, numGames, cap = null) {
  let score = 0;
  // Squared so the penalty is convex: over a fixed number of partnerships a
  // third pairing costs more than two seconds do, which is what makes the
  // search prefer spreading repeats over stacking them on one pair.
  for (const p of players)
    for (const q of Object.keys(partner[p]))
      if (p < q && partner[p][q] > 1) score += (partner[p][q] - 1) ** 2 * 10;
  score += overCap(partner, players, cap) * OVER_CAP_PENALTY;
  for (const p of players)
    for (const q of Object.keys(opponent[p]))
      if (p < q && opponent[p][q] > 1) score += (opponent[p][q] - 1) ** 2 * 2;
  for (let i = 1; i < schedule.length; i++) {
    const prev = new Set();
    schedule[i - 1].courts.forEach((ct) => ct.forEach((t) => prev.add(pairKey(t[0], t[1]))));
    schedule[i].courts.forEach((ct) =>
      ct.forEach((t) => {
        if (prev.has(pairKey(t[0], t[1]))) score += 5;
      })
    );
  }
  const gp = players.map((p) => numGames - sitCounts[p]);
  if (Math.max(...gp) - Math.min(...gp) > 1) score += 100;
  const sc = players.map((p) => sitCounts[p]);
  if (Math.max(...sc) - Math.min(...sc) > 1) score += 60;
  // Uneven time on the courts, beyond what the arithmetic forces (an odd number of games on
  // two courts can only split 5/4). Weighted below a partner repeat, alongside opponents.
  if (schedule.length && schedule[0].courts.length > 1) score += courtExcess(schedule, players) * 3;
  return score;
}

export function generateSchedule(players, opts = {}) {
  const { genders = {}, numGames = 3, coed = false, fixedPairs = [] } = opts;
  const starred = new Set(opts.starred || []);
  // The caller's court count wins when the roster can fill it; otherwise the usual one.
  const courts = courtChoices(players.length).includes(opts.courts) ? opts.courts : courtsFor(players.length);
  const males = players.filter((p) => genders[p] === "M").length;
  const females = players.filter((p) => genders[p] === "F").length;
  const segregate = !coed && courts === 2 && males === 4 && females === 4;

  const MAX = 120000;
  const STALL = 25000;
  const TIME = 2500;
  const STAGE_TIME = 1500; // two stages, so keep the pair inside the one-pass budget

  // One search pass: build `count` games on top of `seed` (null → from scratch).
  // Scoring always judges the WHOLE night, so an extension game is chosen against
  // what the frozen stage before it already played.
  const searchBest = (count, seed, totalGames, budget) => {
    const cap = partnerCap(players, { genders, coed, segregate, courts, numGames: totalGames, fixedPairs });
    const start = Date.now();
    let best = null;
    let bestScore = Infinity;
    let bestOver = Infinity;
    let lastImprove = 0;

    for (let iter = 1; iter <= MAX; iter++) {
      const built = buildOnce(players, genders, count, coed, segregate, fixedPairs, courts, cap, seed, starred);
      if (built) {
        const lopsided = built.schedule.reduce((n, g) => n + lopsidedCount(g.courts, genders, starred), 0);
        const s = scoreSchedule(built, players, totalGames, cap) + lopsided * LOPSIDED_PENALTY;
        if (s < bestScore) {
          bestScore = s;
          bestOver = overCap(built.partner, players, cap);
          best = {
            ...built,
            iterations: iter,
            coed,
            segregate,
            courts,
            numGames: totalGames,
            score: s,
            partnerCap: cap,
            overCap: bestOver,
            lopsided,
          };
          lastImprove = iter;
          if (s === 0) break;
        }
      }
      const elapsed = Date.now() - start;
      // Keep hunting past the normal budget while any pair is still over the cap
      // — that is the one flaw worth extra wall-clock to fix.
      if (best && (bestOver > 0 || best.lopsided > 0) && elapsed < CAP_TIME) continue;
      if (iter - lastImprove > STALL) break;
      if (elapsed > budget) break;
    }
    return best;
  };

  // Past a roster's fair block, build the block first and extend from it, so the
  // schedule is fair if you stop at the block AND when you finish. Fixed couples
  // partner every game by design, so there is no pattern to complete — those build
  // in one pass, as does any roster with no natural block.
  const block = fairBlock(players.length, courts);
  if (block && numGames > block && !fixedPairs.length) {
    const first = searchBest(block, null, block, STAGE_TIME);
    if (first) {
      const staged = searchBest(numGames - block, first, numGames, STAGE_TIME);
      if (staged) return levelCourts(staged, players);
    }
  }
  return levelCourts(searchBest(numGames, null, numGames, TIME), players);
}

// ---- Even time on each court (Rich 2026-11-17) ----
// The search above decides who plays with and against whom; which of those matches goes on
// which court is free. Left alone it came out lopsided — one player on court 4 for seven of ten
// games, another for three. This only reorders the matches inside each game, so partners,
// opponents and sitters are untouched.

// { player: [games on court 0, games on court 1, …] }
export function courtCounts(schedule, players, upto = schedule.length) {
  const courts = Math.max(1, ...schedule.map((g) => g.courts.length));
  const out = {};
  players.forEach((p) => {
    out[p] = Array(courts).fill(0);
  });
  schedule.slice(0, upto).forEach((g) =>
    g.courts.forEach((ct, ci) => ct.forEach((t) => t.forEach((p) => out[p] && out[p][ci]++)))
  );
  return out;
}

// Court imbalance above the unavoidable minimum: a player with 9 games on 2 courts can do no
// better than 5/4, and that costs nothing here.
function courtExcess(schedule, players) {
  const counts = courtCounts(schedule, players);
  let cost = 0;
  for (const p of players) {
    const n = counts[p].length;
    const total = counts[p].reduce((a, b) => a + b, 0);
    const lo = Math.floor(total / n);
    const extra = total - lo * n; // this many courts get lo + 1
    const share = total / n;
    const floorCost = extra * (lo + 1 - share) ** 2 + (n - extra) * (lo - share) ** 2;
    cost += counts[p].reduce((a, c) => a + (c - share) ** 2, 0) - floorCost;
  }
  return Math.round(cost * 1000) / 1000;
}

// How far from level: each player's count on each court against an equal share of their games.
function courtImbalance(schedule, players) {
  const counts = courtCounts(schedule, players);
  let cost = 0;
  for (const p of players) {
    const share = counts[p].reduce((a, b) => a + b, 0) / counts[p].length;
    for (const c of counts[p]) cost += (c - share) ** 2;
  }
  return cost;
}

// Reorder each game's matches across the courts until nobody's share can be improved by moving
// one game. Greedy passes from several shuffled starts; the best result wins. A schedule on one
// court, or none at all, is handed back as it came.
export function levelCourts(result, players) {
  if (!result || !result.schedule || !result.schedule.length) return result;
  const courts = result.schedule[0].courts.length;
  if (courts < 2) return result;
  const orders = permutations(Array.from({ length: courts }, (_, i) => i));
  const arrange = (g, order) => ({ ...g, courts: order.map((i) => g.courts[i]) });
  let best = result.schedule;
  let bestCost = courtImbalance(best, players);
  // Few enough arrangements (two courts, up to 14 games): try every one, with game 1 pinned
  // since swapping every game at once changes nothing but the court labels.
  const G = result.schedule.length;
  if (orders.length ** (G - 1) <= 10000) {
    const pick = Array(G).fill(0);
    for (let n = 0, total = orders.length ** (G - 1); n < total; n++) {
      for (let k = 1, r = n; k < G; k++, r = Math.floor(r / orders.length)) pick[k] = r % orders.length;
      const sched = result.schedule.map((g, j) => (pick[j] ? arrange(g, orders[pick[j]]) : g));
      const c = courtImbalance(sched, players);
      if (c < bestCost - 1e-9) {
        best = sched;
        bestCost = c;
      }
    }
    return { ...result, schedule: best };
  }
  for (let start = 0; start < 12 && bestCost > 0; start++) {
    let sched = start === 0 ? result.schedule : result.schedule.map((g) => arrange(g, orders[Math.floor(Math.random() * orders.length)]));
    let cost = courtImbalance(sched, players);
    for (let pass = 0, improved = true; improved && pass < 50; pass++) {
      improved = false;
      for (let gi = 0; gi < sched.length; gi++) {
        for (const order of orders) {
          const trial = sched.map((g, j) => (j === gi ? arrange(g, order) : g));
          const c = courtImbalance(trial, players);
          if (c < cost - 1e-9) {
            sched = trial;
            cost = c;
            improved = true;
          }
        }
      }
    }
    if (cost < bestCost - 1e-9) {
      best = sched;
      bestCost = cost;
    }
  }
  return { ...result, schedule: best };
}

// Fairness of the first `upto` games, for showing that a staged schedule is fair at
// its block AND at the finish — not only at the finish (Rich 2026-09-17).
// Counts are histograms: { [timesTogether]: howManyPairs }.
export function analyzeSchedule(schedule, players, upto = schedule.length) {
  const pc = {};
  const oc = {};
  const sits = {};
  players.forEach((p) => (sits[p] = 0));
  const bump = (m, a, b) => {
    const k = pairKey(a, b);
    m[k] = (m[k] || 0) + 1;
  };
  schedule.slice(0, upto).forEach((g) => {
    g.courts.forEach(([t1, t2]) => {
      bump(pc, t1[0], t1[1]);
      bump(pc, t2[0], t2[1]);
      for (const a of t1) for (const b of t2) bump(oc, a, b);
    });
    (g.sitting || []).forEach((p) => {
      if (p in sits) sits[p]++;
    });
  });

  const allPairs = [];
  for (let i = 0; i < players.length; i++)
    for (let j = i + 1; j < players.length; j++) allPairs.push(pairKey(players[i], players[j]));
  const histogram = (m) => {
    const h = {};
    allPairs.forEach((k) => {
      const v = m[k] || 0;
      h[v] = (h[v] || 0) + 1;
    });
    return h;
  };
  const partnerCounts = allPairs.map((k) => pc[k] || 0);
  const plays = players.map((p) => upto - sits[p]);

  // The best any schedule of this length could do: spread the available slots as
  // evenly as the arithmetic allows. Partner slots are 2 per court per game.
  const courts = schedule[0] ? schedule[0].courts.length : 1;
  const level = (slots, buckets) => {
    const base = Math.floor(slots / buckets);
    const over = slots % buckets;
    const h = {};
    if (buckets - over > 0) h[base] = buckets - over;
    if (over > 0) h[base + 1] = over;
    return h;
  };
  const best = {
    partners: level(2 * courts * upto, allPairs.length),
    opponents: level(4 * courts * upto, allPairs.length),
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  return {
    games: upto,
    partners: histogram(pc),
    opponents: histogram(oc),
    bestPartners: best.partners,
    bestOpponents: best.opponents,
    partnersOptimal: same(histogram(pc), best.partners),
    opponentsOptimal: same(histogram(oc), best.opponents),
    neverPartnered: partnerCounts.filter((c) => c === 0).length,
    maxPartner: Math.max(...partnerCounts),
    sits: { ...sits },
    playSpread: [Math.min(...plays), Math.max(...plays)],
    sitSpread: [Math.min(...players.map((p) => sits[p])), Math.max(...players.map((p) => sits[p]))],
  };
}

export function buildPlayerGames(schedule) {
  const pg = {};
  schedule.forEach((g) => {
    g.courts.forEach((ct) =>
      ct.forEach((team) =>
        team.forEach((p) => {
          if (!pg[p]) pg[p] = [];
          pg[p].push(g.game);
        })
      )
    );
  });
  return pg;
}

// ---- Game clock (Rich 2026-11-17) ----
// A session is a warm-up followed by games of a set length. The schedule prints the time each game
// STARTS — game 1 right after the warm-up — so every court switches together. With a 4:00 court,
// a 2 min warm-up and 12 min games: 4:02, 4:14 … game 9 at 5:38, and a tenth at 5:50 that only
// gets the 10 minutes left before the court time is up at 6:00.
export const DEFAULT_WARMUP_MIN = 2;
export const DEFAULT_GAME_MIN = 12;
export const DEFAULT_SESSION_MIN = 120;

// Minutes after midnight → "4:15" (12-hour, no AM/PM: a court session never spans both).
export function clockLabel(totalMin) {
  const m = ((Math.round(totalMin) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  return `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, "0")}`;
}

// How many games fit: a short last game counts only when at least half of it can be played.
const gamesThatFit = (available, gameMin) => {
  const full = Math.floor(available / gameMin);
  return full + (available - full * gameMin >= gameMin / 2 ? 1 : 0);
};

export const MIN_GAME_MIN = 11;
export const MAX_GAME_MIN = 13;

// The number and length of games to suggest for a roster (Rich 2026-12-30: games of 11 to 13
// minutes). Looks at every count that fills the court time to within one game, prefers one where
// everybody plays equally often, then the one that uses the most court time, then fewer, longer
// games. In two hours that is 9 games of 13, except 10 players on 2 courts: 10 games of 11.
// null when the court time is unusable or too short for one game.
export function suggestGames(n, courts, sessionMin = DEFAULT_SESSION_MIN, warmupMin = DEFAULT_WARMUP_MIN) {
  const available = Number(sessionMin) - Number(warmupMin);
  if (!Number.isFinite(available) || Number(warmupMin) < 0) return null;
  let best = null;
  for (let games = 1; games <= 30 && games * MIN_GAME_MIN <= available; games++) {
    const minutes = Math.min(MAX_GAME_MIN, Math.floor(available / games));
    const used = games * minutes;
    if (available - used >= MAX_GAME_MIN && games < 30) continue; // room for another game
    const even = (games * courts * 4) % n === 0;
    if (!best || (even && !best.even) || (even === best.even && used > best.used)) best = { games, minutes, even, used };
  }
  return best && { games: best.games, minutes: best.minutes, even: best.even };
}

// start "16:00" → {
//   sessionStart, sessionEnd,          labels for the court time
//   starts: [label per game],          when each game begins
//   minutes: [per game],               its length; the last one that fits may be cut short, and a
//                                      game that would begin at or after the end gets 0
//   fit,                               how many games begin before the court time is up
// } or null when the inputs don't describe a real clock (blank start, zero-length games).
export function gameClock(start, warmupMin, gameMin, numGames, sessionMin = DEFAULT_SESSION_MIN) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(start || ""));
  const w = Number(warmupMin);
  const g = Number(gameMin);
  const len = Number(sessionMin);
  if (!m || !Number.isFinite(w) || w < 0 || !Number.isFinite(g) || g <= 0 || !(numGames > 0)) return null;
  if (!Number.isFinite(len) || len <= w) return null;
  const t0 = +m[1] * 60 + +m[2];
  const starts = [];
  const minutes = [];
  for (let i = 0; i < numGames; i++) {
    const at = w + i * g; // minutes into the session
    starts.push(clockLabel(t0 + at));
    minutes.push(Math.max(0, Math.round(Math.min(g, len - at))));
  }
  return {
    sessionStart: clockLabel(t0),
    sessionEnd: clockLabel(t0 + len),
    starts,
    minutes,
    fit: gamesThatFit(len - w, g),
  };
}
