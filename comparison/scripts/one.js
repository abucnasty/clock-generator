const path = require("path"), fs = require("fs");
const PROTO = process.env.PROTO, invoked = process.cwd();
const H = require(process.env.SCORER ?? path.join(PROTO, "harness/score.js"));
const { counted, generateClockAlternatives, lib } = require("./common.js");
const [step, job, config_name, out_arg] = process.argv.slice(2), out = path.resolve(invoked, out_arg);
const file = kind => path.join(out, `${job}.${kind}.json`);
const save = (kind, value) => { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(file(kind) + ".tmp", JSON.stringify(value)); fs.renameSync(file(kind) + ".tmp", file(kind)); };
const judged = (config, clock) => { let listed; const { value: g, ticks, s, cpu } = counted(() => H.scoreWindows(config, clock, { margin: true, onListed: it => { listed = it; } }));
    const longer = H.selectedCheck && listed && g.verdict === "stable" ? counted(() => H.selectedCheck(config, listed)) : null;
    return { ...(longer && { longer: { ...longer.value, ticks: longer.ticks, cpu: longer.cpu } }), not_tried: listed?.assessment.disturbance_trial_not_tried ?? null, broken_by: listed?.assessment.disturbance_trial?.broken_by ?? null, trial_counts: listed?.assessment.disturbance_trial?.trial_counts ?? null, v: g.verdict, w: g.wake_ups_per_minute, cold: g.wake_ups_cold_start ?? null, sig: g.signals_per_minute ?? null, win: g.ranking_window_count ?? null, window_count: g.window_count, cycle: clock.window_cycle_ticks,
        rate: g.rate, target: g.target_per_second ?? null, margin: g.margin_ok ?? null, recovery: g.recovery_window_cycles ?? null, on_copies: g.copies_tried ?? null, ticks, s, cpu, plan: g.plan, checks: [...new Set(g.failures.map(f => f.check))], fail: g.failures.map(f => `${f.check}: ${f.detail}`).join("; ").slice(0, 1500) }; };
(async () => {
    const { config, given } = await H.loadJob(config_name);
    if (step === "ours" || step === "propose") {
        const { propose } = require(path.join(PROTO, "final/propose.js"));
        const r = counted(() => propose(config)), d = r.value.diagnostics;
        save("propose", { job, s: r.s, cpu: r.cpu, engine_ticks: r.ticks, T: d.T, engine_repeat: d.engine, walks: d.walks, arith_ticks: d.ticks, tried: d.tried, proven: d.proven, hand_over: d.hand_over ?? null, abstain: r.value.abstain ?? null, notes: d.notes, clocks: r.value.clocks });
        if (step === "ours") save("judge", { job, clocks: r.value.clocks.map(c => judged(config, c)) });
    } else if (step === "judge") {
        const { clocks } = JSON.parse(fs.readFileSync(file("propose"), "utf8"));
        save("judge", { job, clocks: clocks.map(c => judged(config, c)) });
    } else if (step === "recheck") {
        const old = kind => { const f = path.join(process.env.EARLIER, `${job}.${kind}.json`); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null; };
        const offer = old("propose")?.clocks ?? [], today = old("today-clock");
        save("recheck", { job, today: today && judged(config, today), clocks: offer.map(c => judged(config, c)) });
    } else if (step === "today") {
        const r = counted(() => generateClockAlternatives(given, { logger: lib.quiet })), g = r.value;
        const own = a => ({ id: a.id, maker: a.maker ?? null, v: a.verdict, w: a.assessment.wake_ups_per_minute, sig: a.assessment.signals_per_minute ?? null, win: a.ranking_window_count ?? null, rate: a.assessment.items_per_second,
            cycle: a.result.simulation_duration.exact_ticks ?? a.result.simulation_duration.ticks, trial: a.assessment.disturbance_trial?.survives ?? null, broken_by: a.assessment.disturbance_trial?.broken_by ?? null });
        const chosen = g.alternatives[g.selected_index], base = { job, s: r.s, cpu: r.cpu, ticks: r.ticks, runs: r.runs, loops: r.loops, selected: chosen ? own(chosen) : null, alternatives: g.alternatives.map(own), why_not_stable: g.why_not_stable ?? null };
        save("gen", base);
        if (chosen) { const { ticks, exact_ticks } = chosen.result.simulation_duration;
            const clock = { window_cycle_ticks: exact_ticks ?? ticks, windows: chosen.result.clock_windows, plan: { swings: chosen.result.used_terminal_swing_count, ...(/^euclidean/.test(chosen.id) && { fractional: true }) } };
            save("today-clock", clock); save("gen", { ...base, rescored: judged(config, clock) }); }
    }
})().catch(e => { console.error(job, step, e); process.exit(1); });
