import {expect, test} from "vitest";
import {FULL_RUN} from "./cases";
import {playLabRun} from "./play";

/**
 * A clock with a position for each of the 12 kinds of packs at one biolab, one game (probe.lua, options.full). What the log must hold is
 * checked offline in clock-by-pack.test.ts, so that a game that went wrong keeps its log. LABS_CAPTURE_DIR as in labs.game.test.ts.
 */
test(`labs: ${FULL_RUN.name}`, async context => {
    expect((await playLabRun(FULL_RUN, context)).length).toBeGreaterThan(0);
}, 2_000_000);
