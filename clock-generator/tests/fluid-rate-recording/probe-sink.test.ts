import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { LuaFactory } from "wasmoon";

test("runs the fluid probe plate sink regression in Lua", async () => {
    const factory = new LuaFactory();
    const fixture = path.join(__dirname, "probe-sink.test.lua");
    const probe = path.join(__dirname, "../../scripts/fluid-rate-recording/probe.lua");
    await factory.mountFile("probe-sink.test.lua", await readFile(fixture));
    await factory.mountFile("probe.lua", await readFile(probe));
    const lua = await factory.createEngine();
    try {
        const checks: unknown = lua.doFileSync("probe-sink.test.lua");
        expect(checks).toBe(7);
        console.info(`${checks} plate sink checks passed`);
    } finally {
        lua.global.close();
    }
});
