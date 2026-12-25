import type { SerializableClockWindows } from "../../src/crafting/clock/clock";

/** The inserters with the same windows, and those windows as `<start>-<end>` */
const WINDOWS: readonly (readonly [readonly string[], string])[] = [
    [["inserter:12"], "0-4,19-23,38-42,57-61,76-80,96-100,115-119,134-138,153-157,172-176,192-196,211-215,230-234,249-253,268-272,288-292,307-311,326-330,345-349,364-368,384-388,403-407,422-426,441-445,460-464"],
    [["inserter:1", "inserter:2"], "73-95,293-315,425-447"],
    [["inserter:11"], "0-39,60-82,102-134,154-328,423-479"],
    [["inserter:3", "inserter:4", "inserter:6", "inserter:7"], "2-115,128-212,232-268,292-394,424-463,476-479"],
    [["inserter:9", "inserter:10"], "4-23,100-119,196-215,292-311,388-407"],
    [["inserter:5"], "8-18,27-37,46-56,65-75,84-94,104-114,123-133,142-152,161-171,180-190,200-210,219-229,238-248,257-267,276-286,296-306,315-325,334-344,353-363,372-382,392-402,411-421,430-440,449-459,468-478"],
    [["inserter:8"], "0-8,18-28,37-47,56-66,75-85,94-104,114-124,133-143,152-162,171-181,190-200,210-220,229-239,248-258,267-277,286-296,306-316,325-335,344-354,363-373,382-392,402-412,421-431,440-450,459-469,478-479"],
];

/**
 * The windows of the Time-Study Windows clock of AGRICULTURAL_SCIENCE_250, on its window cycle of 480 ticks at 1 output swing each output
 * cycle. The job of the build in the record makes the clock and checks that these are its windows (tests/game/builds/job-checks/samples.ts);
 * agricultural-science-loop-windows-ranking.generation.test.ts tries them from every start, which that job does not.
 */
export const EGG_LOOP_WINDOWS: SerializableClockWindows = Object.fromEntries(WINDOWS.flatMap(([ids, windows]) => ids.map(id =>
    [id, windows.split(",").map(window => { const [start, end] = window.split("-").map(Number); return { start, end }; })])));
