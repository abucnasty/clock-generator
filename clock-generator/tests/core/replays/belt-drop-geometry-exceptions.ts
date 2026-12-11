/**
 * The geometry cases of the kinds runs in which the core's tick and the game differ, each with the first thing that
 * differs. The remaining gap is a landing behind the first tile beside a stack of a half-full stream.
 */
export const GEOMETRY_EXCEPTIONS: Record<string, string> = {
    "kinds-1 back-east-long-handed-inserter-legendary-d50-p0": "hand 2, drop 1: the game puts down 1 at 79 on lane 2, at 211, the core 1 at 79 on lane 2, at 193",
    "kinds-1 back-east-bulk-inserter-normal-d50-p2": "hand 1, drop 1: the game puts down 1 at 53 on lane 2, at 211, the core 1 at 53 on lane 2, at 193",
    "kinds-1 back-east-stack-inserter-legendary-d50-p2": "hand 1, drop 1: the game puts down 1 at 45 on lane 2, at 211, the core 1 at 45 on lane 2, at 193",
    "kinds-3 back-east-long-handed-inserter-legendary-d50-p0": "hand 2, drop 1: the game puts down 1 at 79 on lane 2, at 211, the core 1 at 79 on lane 2, at 193",
    "kinds-3 back-east-bulk-inserter-normal-d50-p2": "hand 1, drop 1: the game puts down 1 at 53 on lane 2, at 211, the core 1 at 53 on lane 2, at 193",
    "kinds-3 back-east-stack-inserter-legendary-d50-p2": "hand 1, drop 1: the game puts down 3 at 45 on lane 2, at 211, the core 3 at 45 on lane 2, at 193",
    "kinds-4 back-east-long-handed-inserter-legendary-d50-p0": "hand 2, drop 1: the game puts down 1 at 79 on lane 2, at 211, the core 1 at 79 on lane 2, at 193",
    "kinds-4 back-east-bulk-inserter-normal-d50-p2": "hand 1, drop 1: the game puts down 1 at 53 on lane 2, at 211, the core 1 at 53 on lane 2, at 193",
    "kinds-4 back-east-stack-inserter-legendary-d50-p2": "hand 1, drop 1: the game puts down 4 at 45 on lane 2, at 211, the core 4 at 45 on lane 2, at 193",
};
