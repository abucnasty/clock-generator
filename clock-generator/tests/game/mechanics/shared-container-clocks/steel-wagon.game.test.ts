import {test} from "vitest";
import {playSteelWagon} from "./runs";

test("the planned clock of the steel plate wagon build, built as in its blueprint", () => playSteelWagon("steel-wagon-belt-slack"), 1_800_000);
test("the same clock with the inserters that fill the wagon built last", () => playSteelWagon("steel-wagon-belt-slack-fill-last"), 1_800_000);
