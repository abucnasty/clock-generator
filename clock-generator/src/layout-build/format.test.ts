import { expect, it } from "vitest";
import { layoutBuildFormatMessage, layoutBuildFormatProblem } from "../light";

it("reads a build of format 3 only, and says of any other whether it is old or newer", () => {
    const problems = [{ format: 3 }, { format: 2 }, {}, null, [], { format: "3" }, { format: 3.5 }, { format: 4 }].map(layoutBuildFormatProblem);
    expect(problems).toEqual([null, "old", "old", "old", "old", "old", "old", "newer"]);
    expect(layoutBuildFormatMessage("newer")).toContain("update the clock generator");
    expect(layoutBuildFormatMessage("old")).not.toBe(layoutBuildFormatMessage("newer"));
});
