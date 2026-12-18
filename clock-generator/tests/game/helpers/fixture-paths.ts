import path from "path";

export const ENGINE_ROOT = path.resolve(__dirname, "../../..");
export const REPOSITORY_ROOT = path.dirname(ENGINE_ROOT);
export const SAMPLE_BUILDS_DIR = path.join(ENGINE_ROOT, "resources/config-samples");
const PICKUP = path.join(ENGINE_ROOT, "tests/game/mechanics/belt-pickup/fixtures");

/** Mechanic fixtures are deliberately separate from ConfigPaths and ordinary sample sweeps. */
export const game_fixture_paths = {
    BUSY_INPUT_OBSERVATIONS: path.join(ENGINE_ROOT, "tests/game/mechanics/busy-input/fixtures/observations.json.zst"),
    SOURCE_SEARCH: path.join(ENGINE_ROOT, "tests/game/mechanics/source-search/fixtures"),
    CIRCUIT_EVALUATION: path.join(ENGINE_ROOT, "tests/game/mechanics/circuit-evaluation/fixtures"),
    ACTIVATION_ORDER: path.join(ENGINE_ROOT, "tests/game/mechanics/activation-order/fixtures"),
    PARTIAL_HAND_NOTIFICATIONS: path.join(ENGINE_ROOT, "tests/game/mechanics/activation-order/fixtures/partial-hand"),
    CONDITION_WRITE_NOTIFICATIONS: path.join(ENGINE_ROOT, "tests/game/mechanics/activation-order/fixtures/condition-writes"),
    INDEPENDENT_SOURCE_ALLOCATIONS: path.join(ENGINE_ROOT, "tests/game/mechanics/source-order/fixtures/independent-source-allocations.json.zst"),
    SAME_ITEM: path.join(PICKUP, "same-item"),
    SAME_ITEM_CONFIG: path.join(PICKUP, "same-item/config.json"),
    SAME_ITEM_STRAIGHT_CONFIG: path.join(PICKUP, "same-item/straight-belt.json"),
    DIFFERENT_ITEMS: path.join(PICKUP, "different-items"),
    /** The belt-pickup recordings of every inserter kind, cut into traces */
    KINDS: path.join(PICKUP, "kinds"),
    DIFFERENT_ITEMS_CONFIG: path.join(PICKUP, "different-items/config.json"),
    FRONT_UNDERGROUND_ENTRANCE: path.join(PICKUP, "front-underground-entrance"),
    FRONT_UNDERGROUND_ENTRANCE_SAME_ITEM_CONFIG: path.join(PICKUP, "front-underground-entrance/same-item-moving.json"),
    FRONT_UNDERGROUND_EXIT: path.join(PICKUP, "front-underground-exit"),
    OVER_THE_HOOD_UNDERGROUND_EXIT: path.join(PICKUP, "over-the-hood-underground-exit"),
    TURBO_BELT_DROP: path.join(ENGINE_ROOT, "tests/game/mechanics/belt-drop/fixtures/turbo-stacks"),
    SPLITTER: path.join(PICKUP, "splitter"),
    SPLITTER_TWO_INSERTERS: path.join(PICKUP, "splitter-two-inserters"),
    /** One copy of the agricultural science build, the staged-start tests' own build (the sample's scaffold until it became five copies) */
    AGRICULTURAL_SCIENCE_ONE_COPY: path.join(ENGINE_ROOT, "tests/game/mechanics/staged-start/fixtures/agricultural-science-one-copy.scaffold"),
    /** Rows of gear assemblers on one dead-end belt of iron plate, `gear-row-<machines>-at-<pitch>.scaffold`, the pitch the tiles from one assembler's input inserter to the next */
    INPUT_LANE_GAP: path.join(ENGINE_ROOT, "tests/game/mechanics/input-lane-gap/fixtures"),
};
