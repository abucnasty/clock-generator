import {readControls} from "./clock-controls";

/** The clocks the values of the builds of scaffold-recordings.game.test.ts were seen on, by build name; clock-controls.test.ts checks each against the record's selected clock of the build's job */
export const scaffold_clock_pins = readControls<{cases: Record<string, {config: string; clock_sha256: string; previous?: {id: string; clock_sha256: string; why: string}}>}>(
    "scaffold-recordings-clock-pins.json").cases;
