// node scripts/sweep-sample.js <out dir> <KEY>
// Every potential clock of one sample, as <out dir>/<KEY>.json: verdict, rate, wake-ups, belt and windows of each, and
// which one is selected. BACKED_UP=1 turns "Backed-up belts" on, SEARCH=1 "Search for fewer wake-ups", START_DEPENDENCE=1 "Check start dependence". See sweep.sh
// for all samples.
const path = require("path"), fs = require("fs");
const out = path.resolve(process.argv[2]);
const key = process.argv[3];
const { dist, quiet, loadSample } = require("./lib");
const { generateClockAlternatives } = dist("crafting/alternatives/alternatives.js");
const { clockBeltLabel } = dist("crafting/clock/clock.js");
const { describeSharedItem } = dist("crafting/explain/deadlock-risk.js");

(async () => {
    const started = Date.now();
    const row = { key };
    try {
        const config = await loadSample(key, process.env.BACKED_UP === "1");
        const { alternatives, selected_index, skipped_searches, start_dependence_checked } = generateClockAlternatives(config, { logger: quiet });
        row.selected = alternatives[selected_index]?.id;
        // the searches that did not run, since a clock made without one is stable
        row.skipped_searches = skipped_searches;
        row.start_dependence_checked = start_dependence_checked;
        // of the build, the same for every clock: two inserters that bring the same item to a machine
        row.deadlock_risks = (alternatives[0]?.deadlock_risks ?? []).map(describeSharedItem);
        row.alternatives = alternatives.map(a => ({
            id: a.id, label: a.label, is_stable: a.verdict === "stable" && !a.assessment.recovery_not_checked, losses_not_tried: a.assessment.recovery_not_checked === true, holds_expected_output: a.verdict !== "unstable",
            broken_by: a.assessment.disturbance_trial?.broken_by ?? null, meets_target_rate: a.ranking.meets_target_rate,
            items_per_second: a.assessment.items_per_second,
            wake_ups_per_minute: a.assessment.wake_ups_per_minute, start_dependence: a.assessment.start_dependence,
            start_dependence_note: a.insights.find(it => it.id === "start-dependence")?.what ?? null, belt: a.belt === null ? null : clockBeltLabel(a.belt),
            period: a.result.simulation_duration.ticks, window_count: a.inserter_window_count,
            windows: Object.fromEntries(Object.entries(a.result.clock_windows).map(([k, v]) => [k, v.map(r => `${r.start}-${r.end}`).join(",")])),
        }));
    } catch (e) {
        row.error = String(e && e.message || e).slice(0, 300);
    }
    row.seconds = Math.round((Date.now() - started) / 1000);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, key + ".json"), JSON.stringify(row, null, 1));
})();
