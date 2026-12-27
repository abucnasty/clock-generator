import {test} from "vitest";
import {playMissingRecording} from "./runs";

test("the selected clock of military science with grenades, with its losses", () => playMissingRecording("military-science-240"), 3_600_000);
