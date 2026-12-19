import {expect, test} from "vitest";
import type {Config} from "../config/schema";
import {config_paths} from "../config/config-paths";
import {loadConfigFromFile} from "../config/loader";
import {clockHash, readControls} from "../../tests/game/builds/clock-controls";
import {searchPicks} from "../../tests/game/builds/filled-start-search-clock-fixtures";
import {SEARCH_CONTROLS_FILE} from "../../tests/game/builds/missing-recordings-clock-fixtures";
import {withSearchFromEveryStart} from "../../tests/game/helpers/search-switch";
import {generateClockAlternatives} from "./generate-blueprint";
import {withSearches} from "./generate-blueprint-test-helpers";

// docs/clock-candidates.md, "Coordinated Sources": CLOCK_SEARCH_FROM_EVERY_START=1 starts the local choice of Coordinated Sources from every
// stable clock, alongside the ordinary search. The Processing Unit 80 circuit export record holds the ordinary pick, with the switch off
// (record/config-PROCESSING_UNIT_80_CIRCUIT_EXPORT.json, checked on every pull request).
// Starting from every stable clock picks 0ef392d2 (1,665 wake-ups a minute), the region layer's lift of Coordinated
// Sources. The build's two groups drop onto one shared output lane.
// The picks the switch moves are recorded in the game (tests/game/builds/filled-start-search-clock-controls.json); each pin is the clock the
// switch makes.
const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

// Both Processing Unit recordings include tightening after the deeper search.
const recordedSearch = (config: Config) =>
    generateClockAlternatives(withSearches(config), {logger: quiet, search_stage: "full"});

async function selectedOfProcessingUnit80() {
    const config = await loadConfigFromFile(config_paths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    const generated = withSearchFromEveryStart(true, () => recordedSearch(config));
    const selected = generated.alternatives[generated.selected_index];
    return {id: selected.id, hash: clockHash(selected.result.subtick ?? selected.result).slice(0, 8), verdict: selected.verdict};
}

test("processing unit 80: the switch on picks the clock that starting from every stable clock finds", async () => {
    expect(await selectedOfProcessingUnit80()).toEqual({id: "coordinated_sources_region", hash: "0ef392d2", verdict: "stable"});
});

// each pick recorded in the game is the clock the switch on makes: its entry's pin (the clock the game ran) is the generation's. The plain
// processing unit 80 job is the test above, which also finds its pin
const controls = readControls(SEARCH_CONTROLS_FILE).cases;
test("processing unit 80: the pin of the game recording is the pick the switch on makes", () => {
    expect(controls["processing-unit-80-from-every-start"].generation!.clock_sha256.slice(0, 8)).toBe("0ef392d2");
});

for (const pick of searchPicks().filter(it => it.name !== "processing-unit-80-from-every-start")) {
    test(`${pick.name}: the pin is the pick the switch on makes for ${pick.job}`, async () => {
        const entry = controls[pick.name];
        expect(entry, `${pick.name} has an entry in ${SEARCH_CONTROLS_FILE}`).toBeDefined();
        const loaded = await loadConfigFromFile(config_paths[pick.config]);
        const config = pick.variant ? pick.variant(loaded) : loaded;
        const generated = withSearchFromEveryStart(true, () => pick.name === 'processing-unit-80-backed-up-from-every-start'
            ? recordedSearch(config) : generateClockAlternatives(config, {logger: quiet}));
        const selected = generated.alternatives[generated.selected_index];
        expect({id: selected.id, hash: clockHash(selected.result.subtick ?? selected.result), verdict: selected.verdict})
            .toEqual({id: entry.generation!.selection.id, hash: entry.generation!.clock_sha256, verdict: entry.generation!.verdict});
    });
}
