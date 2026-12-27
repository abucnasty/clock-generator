import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { OutputBeltSchema, outputBeltGeometry } from "../../../config/output-belt";
import { outputBeltJoinOf } from "./output-belt-join";

/**
 * Sections whose drop tile is a curve or a straight belt in line with the inserter, with the lines and drops that they give: written
 * once by hand, and read by this test and by the core's (`output_belt_drop_tile_tests.rs`), so that both front ends give the same.
 * Neither test writes the file.
 */
interface FormCase {
    name: string;
    copy_spacing: number;
    output_belt: unknown;
    lines: { id: string; length: number; feeds?: string }[];
    drops: { number: number; line: string; spot: number }[];
}
const CASES = (JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "drop-tile-forms.json"), "utf8")) as { cases: FormCase[] }).cases;

describe("the lines and drops of a section with a drop tile that is a curve or in line with a straight belt", () => {
    it.each(CASES.map(each => [each.name, each] as const))("%s", (_, form) => {
        const join = outputBeltJoinOf(outputBeltGeometry(OutputBeltSchema.parse(form.output_belt), form.copy_spacing));
        expect(join.layout.lines.map(line => ({ id: line.id, length: line.length, ...(line.feeds !== undefined && { feeds: line.feeds }) }))).toEqual(form.lines);
        expect([...join.drops].map(([number, drop]) => ({ number, line: drop.line, spot: drop.spot })).sort((a, b) => a.number - b.number)).toEqual(form.drops);
    });
});
