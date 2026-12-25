// node scripts/count-runs.js <KEY> [on|off]
// How many runs of the build it takes to generate every potential clock of a sample, and how many ticks they simulate:
// the planning runs and every trial of a clock (clock-only checks from each start phase, long runs, loss trials, fuel
// views). One line: runs, ticks simulated, seconds. For comparing a change of the searches against the build before
// it: generation must not get slower. [on|off] is "Backed-up belts"; SEARCH=1 turns "Search for fewer wake-ups" on.
// CLOCK_GENERATOR_ROOT names the build to count.
const [key, belts = "off"] = process.argv.slice(2);
const { dist, quiet, loadSample } = require("./lib");
const { generateClockAlternatives } = dist("crafting/alternatives/alternatives.js");
const { withTickLedger } = dist("crafting/run-log/tick-ledger.js");

(async () => {
    const started = Date.now();
    const config = await loadSample(key, belts === "on");
    let error = "";
    let runs = 0;
    let ticks = 0;
    try {
        withTickLedger(count => {
            for (const row of count.rows) {
                if (row.loop === "prepare_step") runs += row.runs;
                if (row.loop === "warmup_step" || row.loop === "simulate_step") ticks += row.ticks;
            }
        }, () => generateClockAlternatives(config, { logger: quiet }));
    } catch (e) {
        error = ` error: ${String(e && e.message || e).slice(0, 120)}`;
    }
    console.log(`${key} runs ${runs} ticks ${ticks} seconds ${Math.round((Date.now() - started) / 1000)}${error}`);
})();
