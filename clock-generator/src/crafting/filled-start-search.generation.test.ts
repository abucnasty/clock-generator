import {expect, test, vi} from "vitest";
import {ConfigPaths} from "../config/config-paths";
import {loadConfigFromFile} from "../config/loader";
import type {Config} from "../config/schema";
import {clockHash, readControls, readRecordJob, type ClockHistory} from "../../tests/game/builds/clock-controls";
import {searchPicks} from "../../tests/game/builds/filled-start-search-clock-fixtures";
import {SEARCH_CONTROLS_FILE} from "../../tests/game/builds/missing-recordings-clock-fixtures";
import {withSearchFromEveryStart} from "../../tests/game/helpers/search-switch";
import {generateClockAlternatives} from "./generate-blueprint";
import {withUnstatedLaneEnds} from "../entities/traits/lane-ends";

// docs/clock-candidates.md, "Coordinated Sources": CLOCK_SEARCH_FROM_EVERY_START=1 starts the local choice of Coordinated Sources from every
// stable clock. With whole-bin judging the circuit-export build reaches the same region lift under both settings.
const quiet = {log() {}, info() {}, warn() {}, error() {}, debug() {}};

function selectedClock(config: Config, on: boolean) {
    const generated = withSearchFromEveryStart(on, () => generateClockAlternatives(config, {logger: quiet}));
    const selected = generated.alternatives[generated.selected_index];
    return {id: selected.id, hash: clockHash(selected.result.subtick ?? selected.result), verdict: selected.verdict};
}

test.each([
    {backed: false, on: false}, {backed: false, on: true},
    {backed: true, on: false}, {backed: true, on: true},
])("processing unit 80 keeps its circuit-export clock with backed-up belts $backed and the search $on", async ({backed, on}) => {
    const loaded = await loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    const config = backed ? withUnstatedLaneEnds(loaded, "dead_end") : loaded;
    const job = backed ? "variants-PROCESSING_UNIT_80_CIRCUIT_EXPORT_BACKED_UP" : "config-PROCESSING_UNIT_80_CIRCUIT_EXPORT";
    const record = readRecordJob(job)!;
    const expected = record.alternatives.find(alternative => alternative.id === record.selected)!;
    expect(selectedClock(config, on)).toEqual({id: expected.id, hash: expected.clock_sha256, verdict: expected.verdict});
});

test("processing unit 80 with Orbit Judging opted out still makes the recorded every-start clock", async () => {
    const config = await loadConfigFromFile(ConfigPaths.PROCESSING_UNIT_80_CIRCUIT_EXPORT);
    const history = readControls<ClockHistory>("filled-start-search-clock-history-controls.json");
    const pin = history.cases["processing-unit-80-from-every-start"].at(-1)!.generation!;
    vi.stubEnv("CLOCK_ORBIT_JUDGING", "0");
    try {
        expect(selectedClock(config, true)).toEqual({id: pin.selection.id, hash: pin.clock_sha256, verdict: pin.verdict});
    } finally {
        vi.unstubAllEnvs();
    }
});

// Each remaining game pin names the clock made by the broader search.
const controls = readControls(SEARCH_CONTROLS_FILE).cases;

for (const pick of searchPicks()) {
    test(`${pick.name}: the pin is the pick the switch on makes for ${pick.job}`, async () => {
        const entry = controls[pick.name];
        expect(entry, `${pick.name} has an entry in ${SEARCH_CONTROLS_FILE}`).toBeDefined();
        const loaded = await loadConfigFromFile(ConfigPaths[pick.config]);
        const config = pick.variant ? pick.variant(loaded) : loaded;
        expect(selectedClock(config, true))
            .toEqual({id: entry.generation!.selection.id, hash: entry.generation!.clock_sha256, verdict: entry.generation!.verdict});
    });
}
