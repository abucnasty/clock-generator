// Shared by the scripts in this folder. They read the built generator (`npm run compile` first) from this checkout, or from
// the checkout CLOCK_GENERATOR_ROOT names: a worktree of another commit, to sweep it as a baseline.
const path = require("path"), fs = require("fs");

const ROOT = path.resolve(process.env.CLOCK_GENERATOR_ROOT ?? path.join(__dirname, ".."));
// older builds, swept as baselines, read resources/ relative to where they run
const INVOKED_FROM = process.cwd();
process.chdir(ROOT);

const dist = file => {
    const built = path.join(ROOT, "dist", file);
    // a checkout from before the folders of crafting/ has their modules directly in crafting/
    const loose = path.join(ROOT, "dist", "crafting", path.basename(file));
    return require(file.startsWith("crafting/") && !fs.existsSync(built) && fs.existsSync(loose) ? loose : built);
};
// newer ones read the game data from resources/ once this module is loaded
if (fs.existsSync(path.join(ROOT, "dist", "data", "factorio-data-file.js"))) {
    dist("data/factorio-data-file.js");
}
const quiet = { log() { }, info() { }, warn() { }, error() { }, debug() { } };

/**
 * The config of a sample by its key in config_paths, or of a config file by its path; `backedUp` states a dead
 * end on each lane that states no end and no consumption. SEARCH=1 in the environment turns `overrides.search_for_fewer_wake_ups` on for
 * every script: the four searches then run for every sample, and not only where no other clock is stable.
 * START_DEPENDENCE=1 turns `overrides.check_start_dependence` on: every clock is tried from the other starts too.
 */
async function loadSample(key, backedUp = false) {
    const { config_paths } = dist("config/config-paths.js");
    const { loadConfigFromFile } = dist("config/loader.js");
    if (config_paths[key] === undefined && !key.endsWith(".json")) {
        throw new Error(`No sample ${key}. Samples: ${Object.keys(config_paths).join(", ")}`);
    }
    const { withUnstatedLaneEnds } = dist("entities/traits/lane-ends.js");
    const loaded = await loadConfigFromFile(config_paths[key] ?? path.resolve(INVOKED_FROM, key));
    const config = backedUp ? withUnstatedLaneEnds(loaded, "dead_end") : loaded;
    if (process.env.START_DEPENDENCE === "1") {
        config.overrides = { ...config.overrides, check_start_dependence: true };
    }
    if (process.env.SEARCH === "1") {
        config.overrides = { ...config.overrides, search_for_fewer_wake_ups: true };
    }
    return config;
}

/** The keys of the samples the sweeps take: every sample */
function sampleKeys() {
    return Object.keys(dist("config/config-paths.js").config_paths);
}

module.exports = { ROOT, dist, quiet, loadSample, sampleKeys };
