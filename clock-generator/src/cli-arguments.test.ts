import { describe, expect, it } from "vitest";
import { argValue } from "./cli-arguments";

const cases: { label: string; argv: string[]; name: string; expected: string | undefined }[] = [
    { label: "empty argv", argv: [], name: "config", expected: undefined },
    { label: "absent option", argv: ["node", "script", "--other=value"], name: "config", expected: undefined },
    { label: "value", argv: ["node", "script", "--config=build.json"], name: "config", expected: "build.json" },
    { label: "empty value", argv: ["--config="], name: "config", expected: "" },
    { label: "first repeated value", argv: ["--config=first", "--config=second"], name: "config", expected: "first" },
    { label: "first repeated empty", argv: ["--config=", "--config=second"], name: "config", expected: "" },
    { label: "equals in JSON", argv: ['--overrides={"path":"a=b=c"}'], name: "overrides", expected: '{"path":"a=b=c"}' },
    { label: "equals in path", argv: ["--config=/folder/a=b==.json"], name: "config", expected: "/folder/a=b==.json" },
    { label: "prefix-similar names", argv: ["--configs=wrong", "--config-extra=wrong"], name: "config", expected: undefined },
    { label: "case sensitive", argv: ["--Config=wrong", "--config=right"], name: "config", expected: "right" },
    { label: "bare flag", argv: ["--config"], name: "config", expected: undefined },
    { label: "separate value", argv: ["--config", "build.json"], name: "config", expected: undefined },
    { label: "first argv position", argv: ["--config=early", "script", "--config=late"], name: "config", expected: "early" },
    { label: "second argv position", argv: ["node", "--config=script"], name: "config", expected: "script" },
    { label: "after terminator", argv: ["node", "script", "--", "--config=after"], name: "config", expected: "after" },
    { label: "literal quotes and backslashes", argv: ['--config="C:\\folder\\a=b.json"'], name: "config", expected: '"C:\\folder\\a=b.json"' },
    { label: "leading spaces preserved", argv: ["--config= value "], name: "config", expected: " value " },
    { label: "prefix must start string", argv: ["prefix--config=wrong", " --config=wrong"], name: "config", expected: undefined },
    { label: "empty option name", argv: ["--=value"], name: "", expected: "value" },
    { label: "equals in option name", argv: ["--config=part=value"], name: "config=part", expected: "part=value" },
];

describe("argValue", () => {
    it.each(cases)("$label", ({ argv, name, expected }) => {
        const original = [...argv];
        expect(argValue(Object.freeze(argv), name)).toBe(expected);
        expect(argv).toEqual(original);
    });

    it.each([
        { label: "absent", argv: [], value: undefined, numeric: 600, path: "environment", truthy: false, present: false },
        { label: "empty", argv: ["--option="], value: "", numeric: 0, path: "", truthy: false, present: true },
        { label: "zero", argv: ["--option=0"], value: "0", numeric: 0, path: "0", truthy: true, present: true },
        { label: "value", argv: ["--option=12"], value: "12", numeric: 12, path: "12", truthy: true, present: true },
    ])("preserves consumer default expressions for $label", ({ argv, value, numeric, path, truthy, present }) => {
        const option = argValue(argv, "option");
        expect(option).toBe(value);
        expect(Number(option ?? 600)).toBe(numeric);
        expect(option ?? "environment").toBe(path);
        expect(Boolean(option)).toBe(truthy);
        expect(option !== undefined).toBe(present);
    });
});
