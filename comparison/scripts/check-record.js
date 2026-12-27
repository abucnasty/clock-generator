// check-record.js <out.json> [i/n]: judges the record's selected clock of each record job and compares verdict, wakeups from a cold start and rate; the config given in CONFIGS must equal the one of this commit's own sample.
// For a difference it also judges the clock without the loop check, with the deciders in the witness order, and with both.
if (process.version !== "v26.15.1") throw new Error("Node is " + process.version);
const fs = require("fs"), path = require("path"), H = require(process.env.SCORER), order = H.dist("crafting/installation/decider-order.js"), given_order = order.withWitnessDeciderOrder;
let forced = false; order.withWitnessDeciderOrder = (on, run) => given_order(on || forced, run); // the engine sets the order itself and unsets it for clocks without a witness program
const [out, part = "0/1"] = process.argv.slice(2), [i, n] = part.split("/").map(Number), lines = [];
const same = (row, got) => { const w = got.wake_ups_cold_start ?? null; return got.verdict === row.verdict && (row.wake_ups === null ? w === null : w !== null && Math.abs(w - row.wake_ups) < 0.001) && got.rate !== null && Math.abs(got.rate - row.rate) < 1e-6 * Math.max(1, row.rate); };
const short = g => [g.verdict, g.wake_ups_cold_start ?? null, g.rate];
(async () => { const dir = path.join(H.REPO, "record");
    for (const f of fs.readdirSync(dir).filter(f => /^(config|blocked|containers|fluid|front|overhood|pickup|variants)-.*\.json$/.test(f)).sort().filter((_, k) => k % n === i)) {
        const key = f.slice(0, -5), record = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), sample = key.startsWith("config-"), given = path.join(process.env.CONFIGS, `${key.replace(/^config-/, "")}.json`);
        const line = { key, id: record.selected };
        try { const { config } = await H.loadJob(sample ? key : given);
            if (sample) line.config_equal = fs.existsSync(given) ? JSON.stringify((await H.loadJob(given)).config) === JSON.stringify(config) : null;
            const { row, clock } = H.recordClock(config, record), got = H.scoreWindows(config, clock); line.record = [row.verdict, row.wake_ups, row.rate]; line.here = short(got); line.ok = same(row, got);
            if (!line.ok) { line.why = got.failures.map(x => x.detail).join("; ").slice(0, 600); line.trials = {};
                for (const [name, loop, on] of [["no loop check", false, false], ["witness order", undefined, true], ["both", false, true]]) { forced = on; const g = H.scoreWindows(config, { ...clock, ...(loop === false && { loop_check: false }) }); forced = false; line.trials[name] = [same(row, g), ...short(g)]; } }
        } catch (e) { line.ok = false; line.error = e.stack.slice(0, 800); }
        lines.push(line); console.log(JSON.stringify(line)); fs.writeFileSync(out, JSON.stringify(lines, null, 1)); }
    console.log(`${lines.filter(l => l.ok).length} of ${lines.length} agree`); })();
