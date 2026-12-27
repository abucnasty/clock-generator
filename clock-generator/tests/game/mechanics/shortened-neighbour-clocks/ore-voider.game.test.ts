import {test} from "vitest";
import {playOreVoider} from "./runs";

test("the selected clock of the ore voider with six beacons, with its losses", () => playOreVoider(), 3_600_000);
