import {test} from "vitest";
import {playMissingRecording} from "./runs";

test("the selected clock of logistic science with direct insertion, with its losses", () => playMissingRecording("logistic-science-240-direct-insert"), 3_600_000);
