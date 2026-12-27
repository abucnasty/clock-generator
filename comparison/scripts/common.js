const path = require("path"), fs = require("fs");
const ROOT = process.env.CLOCK_GENERATOR_ROOT;
const lib = require(path.join(ROOT, "scripts/lib.js"));
const module_of = (...files) => { for (const f of files) if (fs.existsSync(path.join(ROOT, "dist", f))) return require(path.join(ROOT, "dist", f)); throw new Error("no module " + files); };
const { withTickLedger } = module_of("crafting/run-log/tick-ledger.js", "crafting/tick-ledger.js");
const { generateClockAlternatives } = module_of("crafting/alternatives/alternatives.js", "crafting/alternatives.js");
function counted(work) {
    const out = { runs: 0, ticks: 0, loops: {} }, cpu = process.cpuUsage(), t = process.hrtime.bigint();
    const value = withTickLedger(count => { for (const row of count.rows) {
        out.loops[row.loop] = (out.loops[row.loop] ?? 0) + (row.ticks ?? 0);
        if (row.loop === "prepare_step") out.runs += row.runs;
        out.ticks += row.ticks ?? 0; } }, work);
    const used = process.cpuUsage(cpu);
    return { value, ...out, s: Number(process.hrtime.bigint() - t) / 1e9, cpu: (used.user + used.system) / 1e6 };
}
module.exports = { ROOT, lib, module_of, counted, generateClockAlternatives };
