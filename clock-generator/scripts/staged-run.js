// node scripts/staged-run.js <config json path or sample key> --out=<dir> [--coverage=deeper-as-today|exhaustive] [--stage=find|find+improve|full|improve]
// The staged generation of one config (generateStaged, src/crafting/alternatives/staged.ts), as `blast.sh run --stages` runs a job, for a build that is no
// blast job. The config's path is only an argument: nothing is read from or written beside it. The generator is the built one (`npm run compile`
// first), or the checkout CLOCK_GENERATOR_ROOT names. --stage=improve runs resumeStaged's fresh Improve (deeper-as-today, no --coverage).
//
// Writes, in --out:
//   maker-log.jsonl     the maker log of the run (scripts/blast/MAKER-LOG.md), the staged events among them
//   staged.json         the coverage, the seconds, the selected clock (id, verdict, wake-ups a minute), the tick ledger by layer and pass and
//                       by maker, the manifest, and with exhaustive the waits and the comparison of picks
//   pool.json.zst       the pool without its clocks (the `staged_pool` event), zstd
//   legacy.json.zst     the legacy result, zstd
const path = require("path"), fs = require("fs"), zlib = require("zlib");
const { dist, quiet, loadSample } = require("./lib");

const args = process.argv.slice(2);
const arg = name => args.find(it => it.startsWith(`--${name}=`))?.slice(name.length + 3);
const [input] = args.filter(it => !it.startsWith("--"));
const out = arg("out");
const coverage = arg("coverage");
const stage = arg("stage") ?? "full";
if (input === undefined || out === undefined || !["find", "find+improve", "full", "improve"].includes(stage) || (stage === "improve" && coverage !== undefined)) {
    console.error("node scripts/staged-run.js <config json path or sample key> --out=<dir> [--coverage=deeper-as-today|exhaustive] [--stage=find|find+improve|full|improve]");
    process.exit(2);
}

(async () => {
    const { generateStaged, resumeStaged, STAGED_POLICY_VERSION } = dist("crafting/alternatives/staged.js");
    const config = await loadSample(input);
    fs.mkdirSync(out, { recursive: true });
    const log = fs.openSync(path.join(out, "maker-log.jsonl"), "w");
    let pool;
    const makerLog = event => {
        if (event.event === "staged_pool") pool = event;
        fs.writeSync(log, JSON.stringify(event) + "\n");
    };
    const started = Date.now();
    const staged = stage === "improve" ? resumeStaged(config, "improve", { logger: quiet, makerLog })
        : generateStaged(config, { stages: stage, ...(coverage !== undefined && { coverage }), policy: { version: STAGED_POLICY_VERSION }, logger: quiet, makerLog });
    fs.closeSync(log);
    const selected = staged.legacy.alternatives[staged.legacy.selected_index];
    fs.writeFileSync(path.join(out, "staged.json"), JSON.stringify({
        stage, coverage: staged.coverage, policy: staged.policy.version, seconds: (Date.now() - started) / 1000,
        selected: selected === undefined ? null : { id: selected.id, verdict: selected.verdict, wake_ups_per_minute: selected.assessment.wake_ups_per_minute },
        find_note: staged.find_note, recommendation: staged.recommendation, stage_ticks: staged.stage_ticks, find_manifest: staged.find_manifest,
        ledger: staged.ledger, manifest: staged.manifest, ...(staged.exhaustive !== undefined && { exhaustive: staged.exhaustive }),
    }, null, 1));
    fs.writeFileSync(path.join(out, "pool.json.zst"), zlib.zstdCompressSync(Buffer.from(JSON.stringify(pool ?? null))));
    fs.writeFileSync(path.join(out, "legacy.json.zst"), zlib.zstdCompressSync(Buffer.from(JSON.stringify(staged.legacy))));
    console.log(`${staged.coverage}: ${staged.ledger.total} ticks, ${staged.pool.length} pool entries, selected ${selected?.id ?? "none"}; ${out}`);
})().catch(error => { console.error(error); process.exit(1); });
