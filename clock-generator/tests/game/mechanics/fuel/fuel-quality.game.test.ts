import {test} from "vitest";
import {FUEL_QUALITY_RUN} from "./detail-cases";
import {playRun} from "./play-run";

/** An inserter that brings a burner fuel of a higher quality, beside the same with normal fuel. In a file of its own, so that it can be played alone. */
test(`burners: ${FUEL_QUALITY_RUN.name}`, context => playRun(FUEL_QUALITY_RUN, context), 1_000_000);
