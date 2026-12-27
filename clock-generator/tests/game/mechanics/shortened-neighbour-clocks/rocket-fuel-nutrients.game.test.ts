import {test} from "vitest";
import {playMissingRecording} from "./runs";

test("the selected clock of rocket fuel with hands of 15 jelly, with the nutrients cut alone", () => playMissingRecording("rocket-fuel-60-jelly-hands-15-backed-up-nutrients"), 3_600_000);
