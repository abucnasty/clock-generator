import { describe, expect, test } from "vitest";
import type { Config } from "../../config/schema";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { requestOf } from "./run-backend";

describe("the request of a run that records the maker log's timetable", () => {
    test("is the quiet request's options text with `record_timetable` and `log_timetable` added: the bytes the core takes off", async () => {
        const config = await loadConfigFromFile(config_paths.METALLURGIC_SCIENCE_45) as Config;
        const options = { cold_start: true, factorio_states: false, simulate_window_cycles: 3, machine_stock: true };
        const quiet = requestOf(config, options).options_text;
        const logged = requestOf(config, { ...options, record_timetable: true, log_timetable: true }).options_text;
        // session/mod.rs LOG_TIMETABLE_OPTION_BYTES
        expect(logged.length - quiet.length).toBe('"record_timetable":true,'.length + '"log_timetable":true,'.length);
        expect(JSON.parse(logged)).toEqual({ ...JSON.parse(quiet), record_timetable: true, log_timetable: true });
    });
});
