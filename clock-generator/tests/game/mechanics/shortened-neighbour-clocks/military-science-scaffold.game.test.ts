import {test} from "vitest";
import {playMilitaryScaffold} from "./runs";

test("the selected clock of military science with grenades on all five copies", () => playMilitaryScaffold(), 3_600_000);
