import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { canonName, fetchNextGame, prefillFrom } from "./nextGame.js";
import { loadPostKey, buildPostPayload, postSchedule } from "./postSchedule.js";
import {
  courtsFor,
  courtChoices,
  suggestGames,
  generateSchedule,
  buildPlayerGames,
  fairBlock,
  analyzeSchedule,
  courtCounts,
  gameClock,
  DEFAULT_WARMUP_MIN,
  DEFAULT_GAME_MIN,
  DEFAULT_SESSION_MIN,
} from "./scheduler.js";

// The full men's group, 12 on 3 courts (Rich 2026-12-22). The page opens on the next men's game
// when one is booked (see fetchNextGame), otherwise here; everyone can edit it to their own game.
const DEFAULT_PLAYERS = [
  "Rich", "Kiran", "Martin", "Slater", "Vinny", "Mayank",
  "Solomon", "Tom", "Charles", "Cohen", "Dale", "Alex",
];
const DEFAULT_GENDERS = Object.fromEntries(DEFAULT_PLAYERS.map((n) => [n, "M"]));

// The regulars, offered as a dropdown on each name so a roster is a few taps rather
// than six lots of typing. Whichever of M/F the player is set to picks the list; any
// name can still be typed in free-hand (Rich 2026-09-17). Kept alphabetical.
const MEN_NAMES = [
  "Alex", "Charles", "Cohen", "Dale", "Kiran", "Martin",
  "Mayank", "Rich", "Slater", "Solomon", "Tom", "Vinny",
].sort((a, b) => a.localeCompare(b));
const WOMEN_NAMES = ["Barbara", "Carol", "Harriet", "Julie", "Patti", "Sweta"].sort((a, b) =>
  a.localeCompare(b)
);

const EXTRA_PLAYERS = ["Charles", "Solomon"];

const MIN_PLAYERS = 6;
const MAX_PLAYERS = 12;
const MAX_PAIRS = 4;

const EMPTY_PAIRS = Array.from({ length: MAX_PAIRS }, () => ({ a: "", b: "" }));

// Letter portrait at the 0.4in margins set in index.css: 11in tall, 10.2in of it
// printable = 979 CSS px, less the title line above the table and a little slack so a
// rounding difference in the user's print dialog can't push a row onto page 2.
const PAGE_CONTENT_PX = 979;
const PRINT_TITLE_PX = 52;
const PRINT_FIT_PX = Math.floor((PAGE_CONTENT_PX - PRINT_TITLE_PX) * 0.97);
const PRINT_MIN_PT = 5;
const PRINT_MAX_PT = 26;

export default function App() {
  // Post-to-group buttons and the Strong tag exist only on a device that opened the setup link (postSchedule.js).
  const [postKey] = useState(loadPostKey);
  const [players, setPlayers] = useState(DEFAULT_PLAYERS);
  const [editingIdx, setEditingIdx] = useState(null);
  const [editVal, setEditVal] = useState("");
  const [pairs, setPairs] = useState(EMPTY_PAIRS);
  const [coed, setCoed] = useState(false);
  const [genders, setGenders] = useState(DEFAULT_GENDERS);
  // Games and minutes follow the suggestion for the roster and courts until one is typed in;
  // changing the number of players or courts goes back to the suggestion (Rich 2026-12-30).
  const [gamesPick, setNumGames] = useState(null);
  const [gameMinPick, setGameMin] = useState(null);
  const applySuggestion = () => {
    setNumGames(null);
    setGameMin(null);
  };
  const [result, setResult] = useState(undefined);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState("schedule");
  // What the club calls each court ("3", "4"); blank falls back to 1, 2.
  const [courtNames, setCourtNames] = useState(["", "", ""]);
  // Game clock: the schedule shows when each game starts.
  // On by default, and remembered on this device, so a refresh never drops the times.
  const [saved] = useState(() => {
    try {
      return JSON.parse(window.localStorage.getItem("pbsched.clock") || "{}") || {};
    } catch {
      return {};
    }
  });
  const [timed, setTimed] = useState(saved.timed !== false);
  const [startTime, setStartTime] = useState("16:00");
  const [warmupMin, setWarmupMin] = useState(saved.warmupMin ?? DEFAULT_WARMUP_MIN);
  const [sessionMin, setSessionMin] = useState(saved.sessionMin ?? DEFAULT_SESSION_MIN);
  useEffect(() => {
    try {
      window.localStorage.setItem("pbsched.clock", JSON.stringify({ timed, warmupMin, sessionMin }));
    } catch {
      // private mode or blocked storage: the settings just don't persist
    }
  }, [timed, warmupMin, sessionMin]);

  // Courts: the roster's usual count unless one was picked, and a pick the roster can no
  // longer fill (players removed) falls back to the usual one.
  const [courtPick, setCourtPick] = useState(null);
  const courtOptions = courtChoices(players.length);
  const courts = courtOptions.includes(courtPick) ? courtPick : courtsFor(players.length);
  const sitPerGame = players.length - courts * 4;
  const suggestion = suggestGames(players.length, courts, sessionMin, warmupMin);
  const numGames = gamesPick ?? suggestion?.games ?? 9;
  const gameMin = gameMinPick ?? suggestion?.minutes ?? DEFAULT_GAME_MIN;

  const usedInPairs = useMemo(() => {
    const used = new Map();
    pairs.forEach((p, i) => {
      if (p.a) used.set(p.a, i);
      if (p.b) used.set(p.b, i);
    });
    return used;
  }, [pairs]);

  // The owner's "Strong" tag (Rich 2026-12-30: "only on my version"): shown and applied only with the
  // posting key. No names here on purpose — this file is public, so the tags live on the device.
  const [stars, setStars] = useState(() => {
    try {
      const out = {};
      const stored = JSON.parse(window.localStorage.getItem("pbsched.stars") || "{}") || {};
      // A tag saved under the other spelling still counts.
      for (const [name, on] of Object.entries(stored)) out[canonName(name)] = out[canonName(name)] || on;
      return out;
    } catch {
      return {};
    }
  }); // { name: true | false }
  const isStarred = (name) => !!postKey && !!stars[name];
  const toggleStar = (name) => {
    const next = { ...stars, [name]: !isStarred(name) };
    setStars(next);
    try {
      window.localStorage.setItem("pbsched.stars", JSON.stringify(next));
    } catch {
      // blocked storage: the star lasts until the page is reloaded
    }
  };

  const activePairs = useMemo(
    () => pairs.filter((p) => p.a && p.b).map((p) => [p.a, p.b]),
    [pairs]
  );

  const validate = () => {
    if (players.some((p) => !p.trim())) return "Every player needs a name.";
    if (new Set(players).size !== players.length) return "Player names must be unique.";
    if (!Number.isInteger(numGames) || numGames < 1 || numGames > 30)
      return "Games must be a whole number from 1 to 30.";

    for (let i = 0; i < pairs.length; i++) {
      const { a, b } = pairs[i];
      if ((a && !b) || (b && !a)) return `Couple ${i + 1}: pick both players or clear the row.`;
      if (a && b && a === b) return `Couple ${i + 1}: a player can't be paired with themselves.`;
    }
    const flat = activePairs.flat();
    if (new Set(flat).size !== flat.length) return "A player appears in more than one couple.";

    const males = players.filter((p) => genders[p] === "M").length;
    const females = players.filter((p) => genders[p] === "F").length;

    if (coed) {
      const missing = players.filter((p) => !genders[p]);
      if (missing.length) return `Set M/F for: ${missing.join(", ")}.`;
      if (males < 2 * courts || females < 2 * courts)
        return `Coed needs at least ${2 * courts} M and ${2 * courts} F (you have ${males} M, ${females} F).`;
      for (const [a, b] of activePairs)
        if (genders[a] === genders[b])
          return `Coed couple ${a} & ${b} are both ${genders[a]} — a couple must be 1 M + 1 F.`;
    }

    const segregate = !coed && courts === 2 && males === 4 && females === 4;
    if (segregate)
      for (const [a, b] of activePairs)
        if (genders[a] !== genders[b])
          return `Same-gender play keeps men and women on separate courts, so couple ${a} & ${b} can't be mixed.`;

    return null;
  };

  const run = useCallback(() => {
    const err = validate();
    if (err) {
      setError(err);
      return;
    }
    setError(null);
    setRunning(true);
    setResult(undefined);
    setTimeout(() => {
      const res = generateSchedule(players, { genders, numGames, coed, fixedPairs: activePairs, courts, starred: players.filter(isStarred) });
      setResult(res && { ...res, gameMin, forPlayers: players.length });
      setRunning(false);
      setActiveTab("schedule");
    }, 50);
  }, [players, genders, numGames, gameMin, coed, activePairs, courts, stars, postKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const startEdit = (i) => {
    touchedRef.current = true;
    setEditingIdx(i);
    setEditVal(players[i]);
  };
  // One rename path for both ways a name can change — typed in, or picked from the
  // dropdown — so the couple rows and the M/F entry follow the name in either case.
  const renameTo = (idx, rawName) => {
    const newName = canonName(rawName);
    if (!newName) return;
    const oldName = players[idx];
    if (oldName === newName) return;
    const np = [...players];
    np[idx] = newName;
    setPlayers(np);
    setPairs((prev) =>
      prev.map((p) => ({
        a: p.a === oldName ? newName : p.a,
        b: p.b === oldName ? newName : p.b,
      }))
    );
    setGenders((prev) => {
      if (!(oldName in prev)) return prev;
      const { [oldName]: g, ...rest } = prev;
      return { ...rest, [newName]: g };
    });
  };

  const saveEdit = () => {
    renameTo(editingIdx, editVal);
    setEditingIdx(null);
  };

  const chooseName = (idx, name) => {
    renameTo(idx, name);
    setEditingIdx(null);
  };

  const addPlayer = () => {
    if (players.length >= MAX_PLAYERS) return;
    touchedRef.current = true;
    // The usual seventh and eighth, then numbered placeholders (Rich 2026-11-17).
    let n = players.length + 1;
    let name = EXTRA_PLAYERS.find((x) => !players.includes(x)) || `Player ${n}`;
    while (players.includes(name)) name = `Player ${++n}`;
    const next = [...players, name];
    setPlayers(next);
    applySuggestion();
    const known = MEN_NAMES.includes(name) || EXTRA_PLAYERS.includes(name) ? "M" : WOMEN_NAMES.includes(name) ? "F" : null;
    if (known) setGenders((prev) => ({ ...prev, [name]: known }));
  };

  const removePlayer = (i) => {
    if (players.length <= MIN_PLAYERS) return;
    touchedRef.current = true;
    const name = players[i];
    const next = players.filter((_, j) => j !== i);
    setPlayers(next);
    applySuggestion();
    setPairs((prev) =>
      prev.map((p) => ({ a: p.a === name ? "" : p.a, b: p.b === name ? "" : p.b }))
    );
    setGenders((prev) => {
      const copy = { ...prev };
      delete copy[name];
      return copy;
    });
    if (editingIdx === i) setEditingIdx(null);
  };

  const setPair = (rowIdx, slot, name) =>
    setPairs((prev) => prev.map((p, i) => (i === rowIdx ? { ...p, [slot]: name } : p)));
  const clearPair = (rowIdx) =>
    setPairs((prev) => prev.map((p, i) => (i === rowIdx ? { a: "", b: "" } : p)));

  const setGender = (name, g) => setGenders((prev) => ({ ...prev, [name]: g }));

  const palette = [
    "text-blue-700", "text-pink-600", "text-green-700", "text-purple-700",
    "text-orange-600", "text-teal-700", "text-red-600", "text-indigo-700",
  ];
  const bgPalette = [
    "bg-blue-100", "bg-pink-100", "bg-green-100", "bg-purple-100",
    "bg-orange-100", "bg-teal-100", "bg-red-100", "bg-indigo-100",
  ];
  const playerColors = {};
  const playerBg = {};
  players.forEach((p, i) => {
    playerColors[p] = palette[i % palette.length];
    playerBg[p] = bgPalette[i % bgPalette.length];
  });

  // Suggestions for one player's name box: the regulars of whichever gender that
  // player is set to, minus anyone already on the roster (so the list can't hand you
  // a duplicate). Free text still wins — this only populates the dropdown.
  const nameOptionsFor = (player) => {
    const pool = genders[player] === "F" ? WOMEN_NAMES : MEN_NAMES;
    const taken = new Set(players.filter((q) => q !== player));
    return pool.filter((n) => !taken.has(n));
  };

  const pairOptionsFor = (rowIdx, slot) => {
    const own = pairs[rowIdx][slot];
    return players.filter((p) => {
      if (p === own) return true;
      const usedRow = usedInPairs.get(p);
      if (usedRow === undefined) return true;
      return usedRow === rowIdx;
    });
  };

  // On open, fill the roster, court names and start time from the next game on the books. Only
  // while the form is still untouched: once a name has been edited, a late answer changes nothing.
  const [prefill, setPrefill] = useState(null);
  const touchedRef = useRef(false);
  useEffect(() => {
    let alive = true;
    fetchNextGame(loadPostKey())
      .then((game) => {
        const fill = prefillFrom(game, { min: MIN_PLAYERS, max: MAX_PLAYERS, women: WOMEN_NAMES });
        if (!alive || !fill || touchedRef.current) return;
        setPlayers(fill.players);
        setGenders(fill.genders);
        applySuggestion();
        setCourtNames([fill.courtNames[0] || "", fill.courtNames[1] || "", fill.courtNames[2] || ""]);
        // A booking with several courts picks that many. One court is left on automatic, so
        // adding a seventh and eighth player still opens the second court.
        if (fill.courtNames.length > 1) setCourtPick(fill.courtNames.length);
        setStartTime(fill.startTime);
        setPrefill(fill);
        setNextSlot({ date: game.date, startMin: game.startMin, club: game.club || "", start: fill.startTime, label: fill.label });
      })
      .catch(() => {}); // offline or nothing published: the usual defaults stay
    return () => {
      alive = false;
    };
  }, []);

  const [posting, setPosting] = useState(false);
  const [postMsg, setPostMsg] = useState(null); // { ok, text }
  const [nextSlot, setNextSlot] = useState(null); // the booking the form was filled from

  const courtLabel = (ci) => (courtNames[ci] || "").trim() || String(ci + 1);
  // One court needs no Court column unless it has been given a name.
  const showCourtCol = courts > 1 || !!(courtNames[0] || "").trim();

  const clockGames = result ? result.schedule.length : numGames;
  // A schedule already on screen keeps its own game length if the roster or courts change under it.
  const outdated = result && (result.forPlayers !== players.length || result.courts !== courts);
  const clockMin = outdated ? result.gameMin : gameMin;
  const clock = timed ? gameClock(startTime, warmupMin, clockMin, clockGames, sessionMin) : null;
  const startLabel = (() => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(startTime || "");
    if (!m) return "";
    const h = +m[1];
    return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? "AM" : "PM"}`;
  })();
  // How the chosen number of games sits inside the court time, in words.
  const clockNote = (() => {
    if (!clock) return "Enter a start time, a game length and the court time.";
    const last = clock.minutes[clockGames - 1];
    if (clockGames > clock.fit)
      return `Only ${clock.fit} games fit before ${clock.sessionEnd} — games ${clock.fit + 1}${clockGames > clock.fit + 1 ? `–${clockGames}` : ""} don't have enough court time left.`;
    if (clockGames === clock.fit)
      return last < Number(clockMin)
        ? `${clockGames} games fill the court time; the last one is only ${last} min (ends ${clock.sessionEnd}).`
        : `${clockGames} full games fit before ${clock.sessionEnd}.`;
    return `${clock.fit} games fit before ${clock.sessionEnd}; you have ${clockGames}.`;
  })();

  const postTo = async (group, label) => {
    if (!result || posting) return;
    if (!window.confirm(`Post this schedule to the ${label} group as Rally?`)) return;
    // Tie the post to the booking only while the form still describes it (same start time).
    const slot = nextSlot && nextSlot.start === startTime ? nextSlot : null;
    const when = slot ? slot.label : clock ? `today, ${startLabel} start` : "today";
    const payload = buildPostPayload({
      group,
      schedule: result.schedule,
      courtNames: Array.from({ length: courts }, (_, ci) => (courtNames[ci] || "").trim()),
      clock,
      warmupMin,
      when,
      slot: slot ? { date: slot.date, startMin: slot.startMin, club: slot.club } : null,
    });
    setPosting(true);
    setPostMsg({ ok: true, text: "Sending…" });
    const out = await postSchedule(postKey, payload, { onStatus: (text) => setPostMsg({ ok: true, text }) });
    setPostMsg({ ok: out.ok, text: out.message });
    setPosting(false);
  };

  const playsPerPlayer = numGames - Math.round((sitPerGame * numGames) / players.length);

  // The printed schedule has to land on ONE sheet, so the type is sized to the page
  // rather than fixed: a 12-game night prints big enough to read taped to the fence,
  // a 30-game two-court one prints small but still whole (Rich 2026-09-17).
  //
  // The size is MEASURED, not estimated — row height depends on how the sitting-out
  // names wrap, which depends on the names themselves, so any formula would be wrong
  // for somebody's roster. A hidden copy of the table sits off-screen at the exact
  // width of a printed page; we binary-search the largest type that still fits inside
  // one page's height and print at that.
  const probeRef = useRef(null);
  const [printFontPt, setPrintFontPt] = useState(PRINT_MIN_PT);
  const subtitle =
    `${players.length} players · ${numGames} games · ${courts} court${courts > 1 ? "s" : ""}` +
    (coed
      ? " · coed (mixed teams)"
      : courts === 2 &&
        players.filter((p) => genders[p] === "M").length === 4 &&
        players.filter((p) => genders[p] === "F").length === 4
      ? " · same-gender courts"
      : "") +
    (clock ? ` · ${warmupMin} min warm-up, ${clockMin} min games, court until ${clock.sessionEnd}` : "");

  const TeamCell = (team) => (
    <>
      <span className={`font-semibold ${playerColors[team[0]]}`}>{team[0]}</span>
      <span className="text-gray-400 mx-1">&amp;</span>
      <span className={`font-semibold ${playerColors[team[1]]}`}>{team[1]}</span>
    </>
  );

  // Binary-search the biggest type that still fits one page (both height and width).
  // Reading offsetHeight/scrollWidth forces a layout each round, so this walks a fixed
  // 11 steps (~0.01pt) rather than looping to convergence, and it runs off the hidden
  // probe so nothing on screen flickers through the candidate sizes.
  useLayoutEffect(() => {
    const probe = probeRef.current;
    const table = probe?.querySelector("table");
    if (!table) return;
    const maxW = probe.clientWidth;
    let lo = PRINT_MIN_PT;
    let hi = PRINT_MAX_PT;
    for (let i = 0; i < 11; i++) {
      const mid = (lo + hi) / 2;
      probe.style.setProperty("--sched-print-font", `${mid}pt`);
      if (table.offsetHeight <= PRINT_FIT_PX && table.scrollWidth <= maxW) lo = mid;
      else hi = mid;
    }
    setPrintFontPt(lo);
  }, [result, players, courts, sitPerGame, timed, startTime, warmupMin, clockMin, sessionMin, courtNames]);

  const cellPad = sitPerGame > 0 ? "p-2.5 sm:p-3.5" : "p-3 sm:p-4";
  const scheduleTable = result ? (
    <table
      className={`sched-table w-full ${
        sitPerGame > 0 ? "text-xl sm:text-2xl lg:text-3xl" : "text-xl sm:text-3xl lg:text-4xl"
      }`}
    >
      <thead>
        <tr className="bg-green-700 text-white">
          <th className={`${cellPad} text-center whitespace-nowrap`}>Game</th>
          {clock && <th className={`${cellPad} text-center whitespace-nowrap`}>Start</th>}
          {showCourtCol && <th className={`${cellPad} text-left whitespace-nowrap`}>Court</th>}
          <th className={`${cellPad} text-left`}>Team 1</th>
          <th className={`${cellPad} text-center whitespace-nowrap`}>vs</th>
          <th className={`${cellPad} text-left`}>Team 2</th>
          {sitPerGame > 0 && <th className={`${cellPad} text-left`}>Sitting Out</th>}
        </tr>
      </thead>
      <tbody>
        {clock && Number(warmupMin) > 0 && (
          <tr className="border-b bg-amber-50">
            <td className={`${cellPad} text-center text-amber-700`}>☀</td>
            <td className={`${cellPad} text-center font-bold text-amber-700 whitespace-nowrap`}>{clock.sessionStart}</td>
            <td colSpan={99} className={`${cellPad} text-amber-800 font-medium`}>
              Warm-up ({warmupMin} min)
            </td>
          </tr>
        )}
        {result.schedule.map((g, gi) =>
          g.courts.map((ct, ci) => (
            <tr
              key={`${g.game}-${ci}`}
              className={`border-b ${gi % 2 === 0 ? "bg-white" : "bg-green-50"}`}
            >
              {ci === 0 && (
                <td
                  rowSpan={g.courts.length}
                  className={`${cellPad} text-center font-bold text-green-700 align-top`}
                >
                  {g.game}
                </td>
              )}
              {clock && ci === 0 && (
                <td
                  rowSpan={g.courts.length}
                  className={`${cellPad} text-center font-bold text-gray-700 align-top whitespace-nowrap`}
                >
                  <span className={clock.minutes[gi] === 0 ? "text-red-600" : ""}>{clock.starts[gi]}</span>
                  {clock.minutes[gi] < Number(clockMin) && (
                    <div className="text-[0.55em] font-medium text-red-600">
                      {clock.minutes[gi] === 0 ? "court time up" : `${clock.minutes[gi]} min`}
                    </div>
                  )}
                </td>
              )}
              {showCourtCol && (
                <td className={`${cellPad} text-gray-500 font-medium whitespace-nowrap`}>{courtLabel(ci)}</td>
              )}
              <td className={cellPad}>{TeamCell(ct[0])}</td>
              <td className={`${cellPad} text-center text-gray-400 font-bold`}>vs</td>
              <td className={cellPad}>{TeamCell(ct[1])}</td>
              {sitPerGame > 0 && ci === 0 && (
                <td
                  rowSpan={g.courts.length}
                  className={`sit-cell ${cellPad} text-gray-500 text-base sm:text-xl lg:text-2xl align-top`}
                >
                  {g.sitting.map((s, si) => (
                    <span key={si} className={`${playerColors[s]} font-medium`}>
                      {s}
                      {si < g.sitting.length - 1 ? ", " : ""}
                    </span>
                  ))}
                </td>
              )}
            </tr>
          ))
        )}
      </tbody>
    </table>
  ) : null;

  return (
    <div className="app-shell min-h-screen bg-gradient-to-br from-green-50 to-teal-50 p-4 sm:p-6">
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <div className="text-center mb-6 no-print">
          <h1 className="text-4xl sm:text-5xl font-bold text-green-800">🏓 PB1 Pickleball Scheduler</h1>
          <p className="text-gray-500 mt-2 text-base sm:text-lg">{subtitle}</p>
        </div>

        {prefill && (
          <div className="no-print bg-green-50 border border-green-200 text-green-800 text-base sm:text-lg rounded-2xl px-5 py-3 mb-5">
            Filled in from the next booking: <span className="font-semibold">{prefill.label}</span>
            {prefill.courtNames.filter(Boolean).length > 0 &&
              ` · court ${prefill.courtNames.filter(Boolean).join(" and ")}`}
            {prefill.dropped > 0 &&
              ` · ${prefill.total} are on it, so the last ${prefill.dropped} did not fit`}
            {prefill.padded > 0 &&
              ` · only ${prefill.total} on it so far, so ${prefill.padded} placeholder${prefill.padded > 1 ? "s were" : " was"} added`}
            . Edit anything below.
          </div>
        )}

        {/* Player Names */}
        <div className="bg-white rounded-2xl shadow p-5 sm:p-6 mb-5 no-print">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-xl sm:text-2xl font-bold text-gray-700">👥 Players (click a name to edit)</h2>
            <button
              onClick={addPlayer}
              disabled={players.length >= MAX_PLAYERS}
              className={`text-base sm:text-lg font-semibold px-4 py-2 rounded-xl border ${
                players.length >= MAX_PLAYERS
                  ? "text-gray-300 border-gray-200 cursor-not-allowed"
                  : "text-green-700 border-green-300 hover:bg-green-50"
              }`}
            >
              ＋ Add player
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {players.map((p, i) => (
              <div key={i} className="flex flex-col gap-1.5">
                <div className="flex items-stretch gap-1 relative">
                  {editingIdx === i ? (
                    <div className="relative flex-1">
                      <input
                        className="border-2 border-green-400 rounded-xl px-3.5 py-2.5 w-full text-lg font-medium focus:outline-none"
                        value={editVal}
                        onChange={(e) => setEditVal(e.target.value)}
                        onBlur={saveEdit}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveEdit();
                          if (e.key === "Escape") setEditingIdx(null);
                        }}
                        placeholder="pick or type a name"
                        autoFocus
                      />
                      {/* A real list, not a <datalist>: browsers show nothing on tap for those, so
                          the regulars were invisible (Rich 2026-09-17). Typing filters it, and any
                          name can still be typed in free-hand. onMouseDown, not onClick — the
                          input's onBlur would commit and unmount this before a click landed. */}
                      {(() => {
                        // Opening the box pre-fills the current name, so filtering on it would
                        // show just that one name — the whole list must be there until you
                        // actually type something different (Rich 2026-09-17).
                        const typed = editVal.trim();
                        const untouched = typed === "" || typed === p;
                        const opts = untouched
                          ? nameOptionsFor(p)
                          : nameOptionsFor(p).filter((n) =>
                              n.toLowerCase().startsWith(typed.toLowerCase())
                            );
                        if (!opts.length) return null;
                        return (
                          <ul className="absolute z-20 left-0 right-0 top-full mt-1 max-h-56 overflow-y-auto bg-white border-2 border-green-300 rounded-xl shadow-lg py-1">
                            {opts.map((n) => (
                              <li key={n}>
                                <button
                                  type="button"
                                  onMouseDown={(e) => {
                                    e.preventDefault();
                                    chooseName(i, n);
                                  }}
                                  className="w-full text-left px-3.5 py-2.5 text-lg font-medium text-gray-700 hover:bg-green-100"
                                >
                                  {n}
                                </button>
                              </li>
                            ))}
                          </ul>
                        );
                      })()}
                    </div>
                  ) : (
                    <button
                      onClick={() => startEdit(i)}
                      className={`flex-1 text-left px-4 py-3 rounded-xl text-lg sm:text-xl font-semibold border-2 border-transparent hover:border-green-300 transition-colors ${playerBg[p]} ${playerColors[p]}`}
                    >
                      {p}
                    </button>
                  )}
                  <button
                    onClick={() => removePlayer(i)}
                    disabled={players.length <= MIN_PLAYERS}
                    className={`px-2.5 rounded-xl text-base ${
                      players.length <= MIN_PLAYERS
                        ? "text-gray-200 cursor-not-allowed"
                        : "text-gray-400 hover:text-red-500 hover:bg-red-50"
                    }`}
                    title="Remove player"
                  >
                    ✕
                  </button>
                </div>
                <div className="flex gap-1.5">
                  {["M", "F"].map((g) => (
                    <button
                      key={g}
                      onClick={() => setGender(p, g)}
                      className={`flex-1 px-2 py-1.5 rounded-lg text-sm sm:text-base font-bold border ${
                        genders[p] === g
                          ? g === "M"
                            ? "bg-blue-600 text-white border-blue-600"
                            : "bg-pink-500 text-white border-pink-500"
                          : "bg-white text-gray-500 border-gray-300 hover:border-gray-400"
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                  {postKey && (
                    <button
                      onClick={() => toggleStar(p)}
                      aria-pressed={isStarred(p)}
                      aria-label={`Strong: ${p}`}
                      title="Two Strong players are never teamed up against a mixed team"
                      className={`flex-[2] px-1 py-1.5 rounded-lg text-sm sm:text-base font-bold border ${
                        isStarred(p)
                          ? "bg-amber-400 text-white border-amber-400"
                          : "bg-white text-gray-400 border-gray-300 hover:border-gray-400"
                      }`}
                    >
                      Strong
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
          <p className="text-sm sm:text-base text-gray-500 mt-4">
            {players.length} players →{" "}
            {sitPerGame === 0
              ? `${courts} court${courts > 1 ? "s" : ""}, everyone plays every game`
              : `${courts} court${courts > 1 ? "s" : ""}, ${sitPerGame} sit${sitPerGame === 1 ? "s" : ""} out each game`}
            . M/F is used for coed teams and same-gender courts.
            {postKey && " Two players tagged Strong are never teamed up against a team with a woman on it."}
          </p>
        </div>

        {/* Options */}
        <div className="bg-white rounded-2xl shadow p-5 sm:p-6 mb-5 no-print">
          <h2 className="text-xl sm:text-2xl font-bold text-gray-700 mb-4">⚙️ Schedule Options</h2>

          <div className="flex flex-wrap items-center gap-6 mb-5">
            <label className="flex items-center gap-2.5">
              <span className="text-base sm:text-lg font-medium text-gray-700">Games</span>
              <input
                type="number"
                min={1}
                max={30}
                value={numGames}
                onChange={(e) => setNumGames(parseInt(e.target.value, 10) || 0)}
                className="border rounded-xl px-3 py-2 text-base sm:text-lg w-24 bg-white"
              />
              <span className="text-sm sm:text-base text-gray-500">≈ each plays {playsPerPlayer}</span>
            </label>

            <label className="flex items-center gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                checked={coed}
                onChange={(e) => setCoed(e.target.checked)}
                className="w-5 h-5 accent-green-700"
              />
              <span className="text-base sm:text-lg font-medium text-gray-700">
                Coed — every team is 1 M + 1 F
              </span>
            </label>
          </div>

          {suggestion && (
            <div className="text-sm sm:text-base text-gray-600 mb-4">
              Suggested for {players.length} players on {courts} court{courts > 1 ? "s" : ""}:{" "}
              <b>
                {suggestion.games} games of {suggestion.minutes} min
              </b>
              {!coed && suggestion.even && ` — everyone plays ${(suggestion.games * courts * 4) / players.length}`}
              {(numGames !== suggestion.games || Number(gameMin) !== suggestion.minutes) && (
                <button type="button" onClick={applySuggestion} className="ml-2 underline text-green-700 font-semibold">
                  Use this
                </button>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 mb-4">
            <span className="text-base sm:text-lg font-medium text-gray-700 mr-1">Courts</span>
            {[1, 2, 3].map((c) => {
              const can = courtOptions.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  disabled={!can}
                  onClick={() => {
                    setCourtPick(c);
                    applySuggestion();
                  }}
                  title={can ? "" : `Needs at least ${c * 4} players`}
                  className={`w-11 h-11 rounded-full text-base sm:text-lg font-semibold border transition-colors ${
                    courts === c
                      ? "bg-green-700 text-white border-green-700"
                      : can
                      ? "bg-white text-gray-600 border-gray-300 hover:bg-gray-100"
                      : "bg-gray-50 text-gray-300 border-gray-200 cursor-not-allowed"
                  }`}
                >
                  {c}
                </button>
              );
            })}
            <span className="text-sm sm:text-base text-gray-500">4 play on each court; everyone else sits and rotates in</span>
          </div>

          <div className="flex flex-wrap items-center gap-3 mb-4">
            <span className="text-base sm:text-lg font-medium text-gray-700">
              Court name{courts > 1 ? "s" : ""}
            </span>
            {Array.from({ length: courts }, (_, ci) => (
              <input
                key={ci}
                type="text"
                maxLength={12}
                value={courtNames[ci] || ""}
                placeholder={String(ci + 1)}
                aria-label={`Name of court ${ci + 1}`}
                onChange={(e) =>
                  setCourtNames((prev) => {
                    const next = [...prev];
                    next[ci] = e.target.value;
                    return next;
                  })
                }
                className="border rounded-xl px-3 py-2 text-base sm:text-lg w-24 bg-white"
              />
            ))}
            <span className="text-sm sm:text-base text-gray-500">e.g. 3 and 4 — shown in the Court column</span>
          </div>

          <div className="mb-4">
            <button
              type="button"
              onClick={() => setTimed((t) => !t)}
              className={`px-4 py-2 rounded-full text-base sm:text-lg font-medium border transition-colors ${
                timed
                  ? "bg-green-700 text-white border-green-700"
                  : "bg-white text-gray-600 border-gray-300 hover:bg-gray-100"
              }`}
            >
              ⏱ {timed ? "Game times on" : "Add game times"}
            </button>
            {timed && (
              <div className="flex flex-wrap items-center gap-4 mt-3">
                <label className="flex items-center gap-2">
                  <span className="text-base sm:text-lg font-medium text-gray-700">Start</span>
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="border rounded-xl px-3 py-2 text-base sm:text-lg bg-white"
                  />
                </label>
                <label className="flex items-center gap-2">
                  <span className="text-base sm:text-lg font-medium text-gray-700">Warm-up</span>
                  <input
                    type="number"
                    min={0}
                    max={30}
                    value={warmupMin}
                    onChange={(e) => setWarmupMin(e.target.value)}
                    className="border rounded-xl px-3 py-2 text-base sm:text-lg w-20 bg-white"
                  />
                  <span className="text-sm sm:text-base text-gray-500">min</span>
                </label>
                <label className="flex items-center gap-2">
                  <span className="text-base sm:text-lg font-medium text-gray-700">Each game</span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    step={0.5}
                    value={gameMin}
                    onChange={(e) => setGameMin(e.target.value)}
                    className="border rounded-xl px-3 py-2 text-base sm:text-lg w-20 bg-white"
                  />
                  <span className="text-sm sm:text-base text-gray-500">min</span>
                </label>
                <label className="flex items-center gap-2">
                  <span className="text-base sm:text-lg font-medium text-gray-700">Court time</span>
                  <input
                    type="number"
                    min={10}
                    max={300}
                    step={5}
                    value={sessionMin}
                    onChange={(e) => setSessionMin(e.target.value)}
                    className="border rounded-xl px-3 py-2 text-base sm:text-lg w-24 bg-white"
                  />
                  <span className="text-sm sm:text-base text-gray-500">min</span>
                </label>
                <span className="text-sm sm:text-base text-gray-600 basis-full">
                  {clockNote}
                  {clock && clockGames !== clock.fit && clock.fit >= 1 && clock.fit <= 30 && (
                    <button
                      type="button"
                      onClick={() => setNumGames(clock.fit)}
                      className="ml-2 underline text-green-700 font-semibold"
                    >
                      Set games to {clock.fit}
                    </button>
                  )}
                </span>
              </div>
            )}
          </div>

          <div className="text-sm sm:text-base font-semibold text-gray-600 mb-1">
            Fixed couples (optional, up to {MAX_PAIRS}) — these two always play together
          </div>
          <div className="text-sm text-gray-500 mb-3">
            Leave empty to rotate partners (everyone plays with many different people — the richer
            mix). Fill in couples to keep them together (e.g. 4 couples → every couple plays every
            other couple).
          </div>
          <div className="flex flex-col gap-2.5">
            {pairs.map((pair, rowIdx) => (
              <div key={rowIdx} className="flex items-center gap-2.5">
                <span className="text-sm sm:text-base text-gray-400 w-5">{rowIdx + 1}.</span>
                <select
                  value={pair.a}
                  onChange={(e) => setPair(rowIdx, "a", e.target.value)}
                  className="border rounded-xl px-3 py-2 text-base sm:text-lg flex-1 bg-white"
                >
                  <option value="">— player —</option>
                  {pairOptionsFor(rowIdx, "a").map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
                <span className="text-gray-400 text-lg">+</span>
                <select
                  value={pair.b}
                  onChange={(e) => setPair(rowIdx, "b", e.target.value)}
                  className="border rounded-xl px-3 py-2 text-base sm:text-lg flex-1 bg-white"
                >
                  <option value="">— player —</option>
                  {pairOptionsFor(rowIdx, "b").map((p) => (
                    <option key={p} value={p}>{p}</option>
                  ))}
                </select>
                <button
                  onClick={() => clearPair(rowIdx)}
                  className="text-gray-400 hover:text-red-500 text-base px-2.5"
                  title="Clear row"
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Generate */}
        <button
          onClick={run}
          disabled={running}
          className={`no-print w-full py-4 rounded-2xl font-bold text-xl sm:text-2xl shadow transition-all mb-6 ${
            running
              ? "bg-gray-300 text-gray-500 cursor-not-allowed"
              : "bg-green-700 text-white hover:bg-green-600 active:scale-95"
          }`}
        >
          {running ? "⏳ Generating..." : "🎯 Generate Schedule"}
        </button>

        {error && !running && (
          <div className="no-print bg-red-50 border border-red-200 rounded-2xl p-5 mb-5 text-center text-red-700 text-lg font-semibold">
            {error}
          </div>
        )}

        {result === undefined && !running && !error && (
          <div className="no-print text-center text-gray-400 py-12">
            <p className="text-6xl mb-3">🏓</p>
            <p className="text-xl sm:text-2xl">Hit Generate to create your schedule!</p>
          </div>
        )}

        {result === null && !running && (
          <div className="no-print bg-red-50 border border-red-200 rounded-2xl p-6 text-center text-red-700 text-lg font-semibold">
            ✗ Couldn't build a schedule with those settings. Try adjusting games, couples, or genders.
          </div>
        )}

        {/* Off-screen twin of the printed table, laid out at the exact width of a
            printed page, so the fitting pass above measures the real thing. */}
        <div ref={probeRef} aria-hidden="true" className="print-probe print-layout">
          {scheduleTable}
        </div>

        {result && (
          <>
            <div className="no-print flex justify-center mb-5 gap-2.5 flex-wrap">
              <span className="bg-green-100 text-green-800 text-base sm:text-lg font-semibold px-5 py-1.5 rounded-full border border-green-300">
                ✓ Found in {result.iterations.toLocaleString()} iteration
                {result.iterations !== 1 ? "s" : ""}
              </span>
              <span className="bg-blue-100 text-blue-800 text-base sm:text-lg font-semibold px-5 py-1.5 rounded-full border border-blue-300">
                {result.coed ? "Coed" : result.segregate ? "Same-gender courts" : "Open"}
              </span>
              {result.score === 0 && (
                <span className="bg-emerald-100 text-emerald-800 text-base sm:text-lg font-semibold px-5 py-1.5 rounded-full border border-emerald-300">
                  ★ Perfect balance
                </span>
              )}
            </div>

            <div className="no-print flex flex-wrap gap-2.5 mb-5 items-center">
              {["schedule", "partnerships", "verification"].map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`px-5 py-2.5 rounded-full text-base sm:text-lg font-medium capitalize transition-colors ${
                    activeTab === tab
                      ? "bg-green-700 text-white"
                      : "bg-white text-gray-600 hover:bg-gray-100 shadow"
                  }`}
                >
                  {tab}
                </button>
              ))}
              <button
                onClick={() => window.print()}
                className="ml-auto px-5 py-2.5 rounded-full text-base sm:text-lg font-medium bg-white text-gray-600 shadow hover:bg-gray-100"
                title="Prints the table below on one page"
              >
                🖨️ Print
              </button>
            </div>

            {postKey && (
              <div className="no-print flex flex-wrap gap-2.5 mb-5 items-center">
                <span className="text-base sm:text-lg font-medium text-gray-600">Post as Rally to</span>
                {[["mens", "Men's"], ["coed", "Coed"]].map(([group, label]) => (
                  <button
                    key={group}
                    onClick={() => postTo(group, label)}
                    disabled={posting}
                    className={`px-5 py-2.5 rounded-full text-base sm:text-lg font-medium shadow ${
                      posting ? "bg-gray-100 text-gray-400" : "bg-green-700 text-white hover:bg-green-800"
                    }`}
                  >
                    📣 {label}
                  </button>
                ))}
                {postMsg && (
                  <span className={`text-base sm:text-lg ${postMsg.ok ? "text-green-700" : "text-red-600 font-semibold"}`}>
                    {postMsg.text}
                  </span>
                )}
              </div>
            )}

            {result.lopsided > 0 && (
              <p className="no-print mb-4 text-base sm:text-lg text-red-600 font-semibold">
                {result.lopsided} match{result.lopsided > 1 ? "es" : ""} still team{result.lopsided > 1 ? "" : "s"} two Strong
                players against a mixed team. Generate again, or remove a Strong tag or a fixed couple.
              </p>
            )}

            {/* Everything from here down is what goes on paper. */}
            <div
              className="print-area"
              style={{ "--sched-print-font": `${printFontPt.toFixed(1)}pt` }}
            >
              <div className="hidden print:block mb-2">
                <h1 className="text-xl font-bold text-green-800">🏓 PB1 Pickleball</h1>
                <p className="text-xs text-gray-500">{subtitle}</p>
              </div>

              {activeTab === "schedule" && (
                <div className="bg-white rounded-2xl shadow overflow-x-auto">
                  {scheduleTable}
                </div>
              )}

              {activeTab === "partnerships" && (
                <div className="bg-white rounded-2xl shadow overflow-hidden">
                  <div className="p-4 bg-green-50 border-b text-sm sm:text-base text-gray-600 flex gap-4 flex-wrap">
                    <span>
                      <span className="inline-block w-4 h-4 rounded bg-green-200 mr-1.5 align-middle"></span>
                      Once
                    </span>
                    <span>
                      <span className="inline-block w-4 h-4 rounded bg-yellow-200 mr-1.5 align-middle"></span>
                      Repeat partner
                    </span>
                    <span>
                      <span className="inline-block w-4 h-4 rounded bg-gray-100 mr-1.5 align-middle"></span>
                      Never partnered
                    </span>
                    {result.partnerCap != null && (
                      <span className={result.overCap ? "text-red-600 font-semibold" : "text-green-700"}>
                        {result.overCap
                          ? `⚠ ${result.overCap} pairing${result.overCap > 1 ? "s" : ""} over the ${result.partnerCap}× limit`
                          : `✓ no pair partners more than ${result.partnerCap}×`}
                      </span>
                    )}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-base sm:text-lg">
                      <thead>
                        <tr className="bg-green-700 text-white">
                          <th className="p-3.5 text-left">Player</th>
                          {players.map((p) => (
                            <th key={p} className="p-3.5 text-center font-semibold">{p}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {players.map((p1, i) => (
                          <tr key={p1} className={i % 2 === 0 ? "bg-white" : "bg-green-50"}>
                            <td className={`p-3.5 font-bold ${playerColors[p1]}`}>{p1}</td>
                            {players.map((p2) => {
                              if (p1 === p2)
                                return (
                                  <td key={p2} className="p-3.5 text-center text-gray-300">—</td>
                                );
                              const count = result.partner[p1][p2] || 0;
                              const over = result.partnerCap != null && count > result.partnerCap;
                              const bg = over
                                ? "bg-red-200 text-red-800 font-bold"
                                : count >= 2
                                ? "bg-yellow-200 text-yellow-800 font-bold"
                                : count === 1
                                ? "bg-green-200 text-green-800"
                                : "text-gray-300";
                              return (
                                <td key={p2} className="p-3.5 text-center">
                                  <span
                                    className={`inline-block w-9 h-9 rounded-full leading-9 text-base font-semibold ${bg}`}
                                  >
                                    {count || "0"}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {activeTab === "verification" && (
                <div className="grid gap-4">
                  {courts > 1 &&
                    (() => {
                      const cc = courtCounts(result.schedule, players);
                      return (
                        <div className="bg-white rounded-2xl shadow p-5 sm:p-6">
                          <h3 className="text-lg sm:text-xl font-bold text-gray-700 mb-1">🏟️ Games on each court</h3>
                          <p className="text-sm sm:text-base text-gray-500 mb-3">
                            Matches are placed so everyone gets as near an equal share of each court as the
                            game count allows.
                          </p>
                          <div className="overflow-x-auto">
                            <table className="w-full text-base sm:text-lg">
                              <thead>
                                <tr className="bg-green-700 text-white">
                                  <th className="p-3 text-left">Player</th>
                                  {Array.from({ length: courts }, (_, ci) => (
                                    <th key={ci} className="p-3 text-center">
                                      Court {courtLabel(ci)}
                                    </th>
                                  ))}
                                </tr>
                              </thead>
                              <tbody>
                                {players.map((p, i) => (
                                  <tr key={p} className={i % 2 === 0 ? "bg-white" : "bg-green-50"}>
                                    <td className={`p-3 font-bold ${playerColors[p]}`}>{p}</td>
                                    {cc[p].map((n, ci) => (
                                      <td key={ci} className="p-3 text-center">
                                        {n}
                                      </td>
                                    ))}
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      );
                    })()}
                  {(() => {
                    // A staged schedule is built as an optimal block plus an extension, so
                    // show it judged at BOTH stopping points: quit at the block and it is
                    // still fair, play on and it is fair at the end too.
                    const block = fairBlock(players.length, courts);
                    const stages =
                      block && result.schedule.length > block
                        ? [block, result.schedule.length]
                        : [result.schedule.length];
                    const rows = stages.map((n) => analyzeSchedule(result.schedule, players, n));
                    const fmt = (h) =>
                      Object.entries(h)
                        .sort((a, b) => a[0] - b[0])
                        .map(([times, pairs]) => `${pairs}×${times === "0" ? "never" : `${times}x`}`)
                        .join(", ");
                    return (
                      <div className="bg-white rounded-2xl shadow p-5 sm:p-6">
                        <h3 className="text-lg sm:text-xl font-bold text-gray-700 mb-1">
                          📊 Fairness{stages.length > 1 ? " at each stopping point" : ""}
                        </h3>
                        <p className="text-sm sm:text-base text-gray-500 mb-3">
                          {stages.length > 1
                            ? `Built as an optimal ${block} then ${
                                result.schedule.length - block
                              } more chosen against those ${block}, so stopping early is still fair.`
                            : "How evenly partners and opponents are spread."}
                        </p>
                        <div className="overflow-x-auto">
                          <table className="w-full text-base sm:text-lg">
                            <thead>
                              <tr className="bg-green-700 text-white">
                                <th className="p-3 text-left">After</th>
                                <th className="p-3 text-left">Partners</th>
                                <th className="p-3 text-left">Opponents</th>
                                <th className="p-3 text-left">Plays</th>
                                {sitPerGame > 0 && <th className="p-3 text-left">Sits</th>}
                                <th className="p-3 text-center">Best possible</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((a, i) => (
                                <tr key={a.games} className={i % 2 === 0 ? "bg-white" : "bg-green-50"}>
                                  <td className="p-3 font-bold text-green-700">{a.games} games</td>
                                  <td className="p-3">
                                    {fmt(a.partners)}
                                    {a.neverPartnered > 0 && (
                                      <span className="text-red-600 font-semibold">
                                        {" "}
                                        — {a.neverPartnered} pair
                                        {a.neverPartnered > 1 ? "s" : ""} never together
                                      </span>
                                    )}
                                  </td>
                                  <td className="p-3 text-gray-600">{fmt(a.opponents)}</td>
                                  <td className="p-3 text-gray-600">
                                    {a.playSpread[0] === a.playSpread[1]
                                      ? `${a.playSpread[0]} each`
                                      : `${a.playSpread[0]}–${a.playSpread[1]}`}
                                  </td>
                                  {sitPerGame > 0 && (
                                    <td className="p-3 text-gray-600">
                                      {a.sitSpread[0] === a.sitSpread[1]
                                        ? `${a.sitSpread[0]} each`
                                        : `${a.sitSpread[0]}–${a.sitSpread[1]}`}
                                    </td>
                                  )}
                                  <td className="p-3 text-center">
                                    {a.partnersOptimal ? (
                                      <span className="text-green-700 font-semibold">★ optimal</span>
                                    ) : (
                                      <span className="text-gray-400" title={`best: ${fmt(a.bestPartners)}`}>
                                        near ({fmt(a.bestPartners)})
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    );
                  })()}

                  <div className="bg-white rounded-2xl shadow p-5 sm:p-6">
                    <h3 className="text-lg sm:text-xl font-bold text-gray-700 mb-3">🎮 Games played</h3>
                    <div className="grid gap-2.5">
                      {players.map((p) => {
                        const games = buildPlayerGames(result.schedule)[p] || [];
                        const allGames = Array.from({ length: numGames }, (_, k) => k + 1);
                        const sits = allGames.filter((g) => !games.includes(g));
                        return (
                          <div key={p} className="flex items-center gap-2.5 text-base sm:text-lg flex-wrap">
                            <span className={`font-bold w-24 ${playerColors[p]}`}>{p}</span>
                            <span className="text-green-600 font-semibold">{games.length}×</span>
                            <div className="flex gap-1.5 flex-wrap">
                              {allGames.map((g) => (
                                <span
                                  key={g}
                                  className={`w-8 h-8 rounded text-sm flex items-center justify-center font-semibold ${
                                    games.includes(g)
                                      ? `${playerBg[p]} ${playerColors[p]}`
                                      : "bg-gray-100 text-gray-300"
                                  }`}
                                >
                                  {g}
                                </span>
                              ))}
                            </div>
                            {sitPerGame > 0 && (
                              <span className="text-gray-500 text-sm sm:text-base">
                                sits: {sits.length ? sits.join(", ") : "none"}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
