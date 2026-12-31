import { describe, test, expect } from "vitest"

import { Duration } from "./duration";

describe("Duration", () => {
    test("creates duration from ticks", () => {
        const duration = Duration.ofTicks(120);
        expect(duration.ticks).toBe(120);
        expect(duration.seconds).toBe(2);
    })
})
