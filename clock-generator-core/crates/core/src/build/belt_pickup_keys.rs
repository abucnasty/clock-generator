//! The belt pickups recorded in the game (Factorio 2.1.24) for every inserter, and which of them the core runs. The
//! same table as the generator's (inserter-spec.ts `BELT_PICKUP_PLACES`, `BELT_PICKUP_NOT_ADMITTED`; the lookup
//! inserter-scope.ts `cellOfFacts`): a test of the generator sends every key through both.

use super::Belt;
use crate::ItemRef;

/// One recorded place: where the inserter takes from the belt, on which lanes the item lies, and what was recorded
/// there. The recordings of a place hold every combination of its values.
struct Place {
    layout: &'static str,
    /// both, near or far; two-items where each lane has an item of its own
    lanes: &'static str,
    /// The recorded inserters, each with the hands it was recorded with
    hands: &'static [(&'static str, &'static [f64])],
    qualities: &'static [&'static str],
    belts: &'static [&'static str],
    stacks: &'static [f64],
    /// The recorded supplies: true a backed-up lane, false a moving one
    backed: &'static [bool],
}

/// Every kind with each of its hands
const EVERY_HAND: &[(&str, &[f64])] = &[
    ("inserter", &[1.0, 4.0]),
    ("long-handed-inserter", &[1.0, 4.0]),
    ("fast-inserter", &[1.0, 4.0]),
    ("bulk-inserter", &[10.0, 12.0]),
    ("stack-inserter", &[4.0, 15.0, 16.0]),
];
/// The belts by the engine's belt speed (belt-speed.ts)
const BELTS: [(f64, &str); 4] = [(15.0, "transport-belt"), (30.0, "fast-transport-belt"), (45.0, "express-transport-belt"), (60.0, "turbo-transport-belt")];

const EVERY_COMBINATION: Place = Place {
    layout: "side-straight",
    lanes: "both",
    hands: EVERY_HAND,
    qualities: &["normal", "uncommon", "rare", "epic", "legendary"],
    belts: &["transport-belt", "fast-transport-belt", "express-transport-belt", "turbo-transport-belt"],
    stacks: &[1.0, 2.0, 3.0, 4.0],
    backed: &[false, true],
};

/// In front of an underground belt's exit the belt ends, so its lanes are backed up
const FRONT_EXIT: Place = Place { layout: "front-exit", backed: &[true], ..EVERY_COMBINATION };

/// At a bend each kind was recorded with the hand of all the research only, on a turbo belt with belt stacks of 4
const BEND: Place = Place {
    layout: "bend-right-upstream",
    hands: &[("inserter", &[4.0]), ("long-handed-inserter", &[4.0]), ("fast-inserter", &[4.0]), ("bulk-inserter", &[12.0]), ("stack-inserter", &[16.0])],
    belts: &["turbo-transport-belt"],
    stacks: &[4.0],
    ..EVERY_COMBINATION
};
/// A bend where the belt ends
const BEND_END: Place = Place { backed: &[true], ..BEND };
/// In front of the last tile of a straight belt the belt ends. It was recorded as a bend is: the hand of all the research,
/// a turbo belt, belt stacks of 4
const STRAIGHT_END: Place = Place { layout: "front-straight-end", ..BEND_END };

/// The recorded places, one entry for each layout and lane use
const PLACES: &[Place] = &[
    Place { layout: "side-straight", lanes: "both", ..EVERY_COMBINATION },
    Place { layout: "side-entrance", lanes: "both", ..EVERY_COMBINATION },
    Place { layout: "side-exit", lanes: "both", ..EVERY_COMBINATION },
    Place { layout: "side-straight", lanes: "near", ..EVERY_COMBINATION },
    Place { layout: "side-straight", lanes: "far", ..EVERY_COMBINATION },
    Place { layout: "side-entrance", lanes: "near", ..EVERY_COMBINATION },
    Place { layout: "side-entrance", lanes: "far", ..EVERY_COMBINATION },
    Place { layout: "side-exit", lanes: "near", ..EVERY_COMBINATION },
    Place { layout: "side-exit", lanes: "far", ..EVERY_COMBINATION },
    Place { layout: "side-straight", lanes: "two-items", ..EVERY_COMBINATION },
    Place { layout: "side-entrance", lanes: "two-items", ..EVERY_COMBINATION },
    Place { layout: "side-exit", lanes: "two-items", ..EVERY_COMBINATION },
    Place { layout: "front-entrance", lanes: "both", ..EVERY_COMBINATION },
    Place { layout: "front-entrance", lanes: "near", ..EVERY_COMBINATION },
    Place { layout: "front-entrance", lanes: "far", ..EVERY_COMBINATION },
    Place { layout: "front-entrance", lanes: "two-items", ..EVERY_COMBINATION },
    Place { lanes: "both", ..FRONT_EXIT },
    Place { lanes: "near", ..FRONT_EXIT },
    Place { lanes: "far", ..FRONT_EXIT },
    Place { lanes: "two-items", ..FRONT_EXIT },
    Place { layout: "over-hood-exit", lanes: "both", ..EVERY_COMBINATION },
    Place { layout: "over-hood-exit", lanes: "near", ..EVERY_COMBINATION },
    Place { layout: "over-hood-exit", lanes: "far", ..EVERY_COMBINATION },
    Place { layout: "over-hood-exit", lanes: "two-items", ..EVERY_COMBINATION },
    // near is line 1 of the bend, and far line 2
    Place { layout: "bend-right-upstream", lanes: "both", ..BEND },
    Place { layout: "bend-right-open-side", lanes: "both", ..BEND },
    Place { layout: "bend-right-terminal", lanes: "both", ..BEND_END },
    Place { layout: "bend-left-upstream", lanes: "both", ..BEND },
    Place { layout: "bend-left-open-side", lanes: "both", ..BEND },
    Place { layout: "bend-left-terminal", lanes: "both", ..BEND_END },
    Place { layout: "bend-right-upstream", lanes: "near", ..BEND },
    Place { layout: "bend-right-open-side", lanes: "near", ..BEND },
    Place { layout: "bend-right-terminal", lanes: "near", ..BEND_END },
    Place { layout: "bend-left-upstream", lanes: "near", ..BEND },
    Place { layout: "bend-left-open-side", lanes: "near", ..BEND },
    Place { layout: "bend-left-terminal", lanes: "near", ..BEND_END },
    Place { layout: "bend-right-upstream", lanes: "far", ..BEND },
    Place { layout: "bend-right-open-side", lanes: "far", ..BEND },
    Place { layout: "bend-right-terminal", lanes: "far", ..BEND_END },
    Place { layout: "bend-left-upstream", lanes: "far", ..BEND },
    Place { layout: "bend-left-open-side", lanes: "far", ..BEND },
    Place { layout: "bend-left-terminal", lanes: "far", ..BEND_END },
    Place { lanes: "both", ..STRAIGHT_END },
    Place { lanes: "near", ..STRAIGHT_END },
    Place { lanes: "far", ..STRAIGHT_END },
    Place { lanes: "two-items", ..STRAIGHT_END },
];

/// The recorded pickups in which the core's hand differs from the game's, by their key text: not admitted. One of two
/// items stands here too when the same pickup with one item on the far lane differs
const NOT_ADMITTED: &[&str] = &[
    "normal inserter hand 1, express-transport-belt stack 1, moving, side-entrance, far",
    "normal inserter hand 1, express-transport-belt stack 2, moving, side-entrance, far",
    "normal inserter hand 1, express-transport-belt stack 3, moving, side-entrance, far",
    "normal inserter hand 1, express-transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 1, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 2, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 3, moving, side-entrance, far",
    "normal inserter hand 1, transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-entrance, far",
    "normal inserter hand 4, express-transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 4, transport-belt stack 4, moving, side-entrance, far",
    "normal inserter hand 1, fast-transport-belt stack 1, moving, side-exit, far",
    "normal inserter hand 1, fast-transport-belt stack 2, moving, side-exit, far",
    "normal inserter hand 1, fast-transport-belt stack 3, moving, side-exit, far",
    "normal inserter hand 1, fast-transport-belt stack 4, moving, side-exit, far",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-exit, far",
    "normal inserter hand 4, fast-transport-belt stack 4, moving, side-exit, far",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-exit, far",
    "normal inserter hand 4, fast-transport-belt stack 1, backed, side-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 1, backed, side-exit, far",
    "normal inserter hand 1, transport-belt stack 1, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 2, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 3, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 4, moving, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 2, moving, side-straight, far",
    "normal inserter hand 4, express-transport-belt stack 3, moving, side-straight, far",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-straight, far",
    "normal inserter hand 4, transport-belt stack 1, moving, side-exit, both",
    "normal inserter hand 4, transport-belt stack 4, moving, side-straight, far",
    "normal inserter hand 1, transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 1, transport-belt stack 2, moving, side-straight, two-items",
    "normal inserter hand 1, transport-belt stack 3, moving, side-straight, two-items",
    "normal inserter hand 1, transport-belt stack 4, moving, side-straight, two-items",
    "normal inserter hand 4, transport-belt stack 4, moving, side-straight, two-items",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 2, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 3, moving, side-straight, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-straight, two-items",
    "normal inserter hand 1, express-transport-belt stack 1, moving, side-entrance, two-items",
    "normal inserter hand 1, express-transport-belt stack 2, moving, side-entrance, two-items",
    "normal inserter hand 1, express-transport-belt stack 3, moving, side-entrance, two-items",
    "normal inserter hand 1, express-transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 1, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 2, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 3, moving, side-entrance, two-items",
    "normal inserter hand 1, transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, backed, side-entrance, two-items",
    "normal inserter hand 4, express-transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 4, transport-belt stack 4, moving, side-entrance, two-items",
    "normal inserter hand 1, fast-transport-belt stack 1, moving, side-exit, two-items",
    "normal inserter hand 1, fast-transport-belt stack 2, moving, side-exit, two-items",
    "normal inserter hand 1, fast-transport-belt stack 3, moving, side-exit, two-items",
    "normal inserter hand 1, fast-transport-belt stack 4, moving, side-exit, two-items",
    "normal inserter hand 4, fast-transport-belt stack 1, moving, side-exit, two-items",
    "normal inserter hand 4, fast-transport-belt stack 4, moving, side-exit, two-items",
    "normal inserter hand 4, express-transport-belt stack 1, moving, side-exit, two-items",
    "normal inserter hand 4, fast-transport-belt stack 1, backed, side-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 1, backed, side-exit, two-items",
    "normal inserter hand 1, express-transport-belt stack 1, moving, side-straight, two-items",
    "normal inserter hand 1, express-transport-belt stack 4, moving, side-straight, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 1, moving, side-exit, two-items",
    "uncommon long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, side-exit, two-items",
    "normal inserter hand 1, express-transport-belt stack 2, moving, side-straight, two-items",
    "normal inserter hand 1, express-transport-belt stack 3, moving, side-straight, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 2, moving, side-exit, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 3, moving, side-exit, two-items",
    "rare long-handed-inserter hand 1, transport-belt stack 4, moving, side-exit, two-items",
    "uncommon inserter hand 4, fast-transport-belt stack 2, moving, side-exit, two-items",
    "uncommon inserter hand 4, fast-transport-belt stack 3, moving, side-exit, two-items",
    "epic inserter hand 4, transport-belt stack 1, moving, front-entrance, both",
    "uncommon bulk-inserter hand 10, transport-belt stack 1, backed, front-entrance, both",
    "uncommon bulk-inserter hand 12, transport-belt stack 1, backed, front-entrance, both",
    "uncommon stack-inserter hand 15, transport-belt stack 1, backed, front-entrance, both",
    "uncommon stack-inserter hand 16, transport-belt stack 1, backed, front-entrance, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, both",
    "normal fast-inserter hand 4, fast-transport-belt stack 1, moving, front-entrance, both",
    "rare inserter hand 4, transport-belt stack 1, moving, over-hood-exit, both",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, both",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, both",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal fast-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal bulk-inserter hand 10, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal bulk-inserter hand 12, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal stack-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 1, moving, over-hood-exit, both",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "normal bulk-inserter hand 12, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "normal stack-inserter hand 15, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 2, moving, over-hood-exit, both",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal bulk-inserter hand 10, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal bulk-inserter hand 12, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 3, moving, over-hood-exit, both",
    "normal stack-inserter hand 15, fast-transport-belt stack 4, moving, over-hood-exit, both",
    "normal stack-inserter hand 16, fast-transport-belt stack 4, moving, over-hood-exit, both",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, near",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, near",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, near",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, near",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, near",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, far",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, far",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, far",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, far",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, far",
    "rare inserter hand 4, transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 4, transport-belt stack 2, moving, over-hood-exit, two-items",
    "rare inserter hand 4, transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 4, transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "rare inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 1, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "rare inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 2, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "rare inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "rare long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic long-handed-inserter hand 4, fast-transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, fast-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, fast-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, express-transport-belt stack 2, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, express-transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 1, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 1, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 1, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "epic inserter hand 4, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 2, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "epic inserter hand 4, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 3, moving, over-hood-exit, two-items",
    "uncommon inserter hand 1, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "epic inserter hand 1, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "epic inserter hand 4, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 1, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "normal long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, over-hood-exit, two-items",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-upstream, both",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-right-upstream, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-upstream, both",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-right-upstream, both",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-upstream, near",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-right-upstream, near",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-upstream, near",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-right-upstream, near",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, both",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, near",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "uncommon long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "epic long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "rare bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-right-open-side, far",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-upstream, both",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-left-upstream, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-upstream, both",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-left-upstream, both",
    "uncommon inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-upstream, far",
    "uncommon bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-left-upstream, far",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-upstream, far",
    "rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-left-upstream, far",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, both",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "uncommon long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "epic long-handed-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "rare bulk-inserter hand 12, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, near",
    "normal inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
    "epic fast-inserter hand 4, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
    "uncommon stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
    "rare stack-inserter hand 16, turbo-transport-belt stack 4, moving, bend-left-open-side, far",
];

/// A belt pickup as the lookup judges it
pub(super) struct BeltPickup<'a> {
    pub kind: &'a str,
    pub quality: &'a str,
    pub belt_speed: f64,
    pub layout: &'a str,
    pub near_lane: Option<u8>,
    /// The belt's lanes in the config's order: item, belt stack size, and the end the config states (true a dead end)
    pub lanes: Vec<(Option<&'a ItemRef>, f64, Option<bool>)>,
    /// For each lane, whether the config states its end as unknown
    pub unknown: Vec<bool>,
    /// At a bend, the physical line of each lane; None for a pickup elsewhere
    pub physical_lines: Option<&'a [u8]>,
    /// The items the inserter carries, each with the hand it takes it with
    pub items: Vec<(&'a ItemRef, f64)>,
}

impl Place {
    fn hands_of(&self, kind: &str) -> Option<&'static [f64]> {
        self.hands.iter().find(|(k, _)| *k == kind).map(|(_, hands)| *hands)
    }
}

/// The inserter whose arm was measured before the others
fn is_legendary_stack_inserter(kind: &str, quality: &str) -> bool {
    kind == "stack-inserter" && quality == "legendary"
}

/// The hands recorded for a kind in any place, empty for a kind that was not recorded
fn hands_of_kind(kind: &str) -> Vec<f64> {
    PLACES.iter().filter_map(|place| place.hands_of(kind)).flatten().copied().collect()
}

/// The hands recorded for a kind in a layout and lane use. Where the kind was not recorded it is the largest hand
/// recorded elsewhere.
fn recorded_hands(kind: &str, layout: &str, lanes: &str) -> Vec<f64> {
    PLACES.iter().find(|place| place.layout == layout && place.lanes == lanes).and_then(|place| place.hands_of(kind))
        .map_or_else(|| hands_of_kind(kind).into_iter().max_by(f64::total_cmp).into_iter().collect(), <[f64]>::to_vec)
}

#[allow(clippy::too_many_arguments)]
fn admitted(kind: &str, quality: &str, hand: f64, belt: &str, stack: f64, backed: bool, layout: &str, lanes: &str) -> bool {
    let recorded = PLACES.iter().any(|place| {
        place.layout == layout && place.lanes == lanes && place.hands_of(kind).is_some_and(|hands| hands.contains(&hand))
            && place.qualities.contains(&quality) && place.belts.contains(&belt) && place.stacks.contains(&stack) && place.backed.contains(&backed)
    });
    let text = format!("{quality} {kind} hand {hand}, {belt} stack {stack}, {}, {layout}, {lanes}", if backed { "backed" } else { "moving" });
    recorded && !NOT_ADMITTED.contains(&text.as_str())
}

/// The refusal of a bend for a hand that was not recorded there
fn bend_hand_refusal(hand: f64) -> String {
    format!("This bend pickup requires a hand of {hand}.")
}

/// The refusal of a pickup at the end of a straight belt by an inserter without the hand of all the research; None where the
/// hand is right, or the kind was not recorded. `hand` is the inserter's own and `hands` the one for each item, which the
/// item's stack size cuts. The legendary stack inserter is judged by its own hand, as before the others were recorded.
pub(super) fn front_end_hand_refusal(kind: &str, quality: &str, hand: f64, hands: &[f64]) -> Option<String> {
    let hands = if is_legendary_stack_inserter(kind, quality) { &[] } else { hands };
    let full = hands_of_kind(kind).into_iter().max_by(f64::total_cmp)?;
    std::iter::once(&hand).chain(hands).any(|&at| at != full).then(|| format!("This front pickup requires a hand of {full}."))
}

/// The one bend pickup without the limits of the others: the unmirrored legendary stack inserter opposite the way out of a
/// right bend. It runs on a turbo belt with any hand, belt stacks, items and lane ends. The reason: builds have used this
/// pickup since before the other bends were recorded, and all its recordings match the game, two items included. The
/// generator holds the same rule (`runsWithoutBendLimits`, inserter-spec.ts) and warns where a pickup has no recording.
fn runs_without_bend_limits(kind: &str, quality: &str, layout: &str, mirrored: bool) -> bool {
    layout == "bend-right-upstream" && !mirrored && is_legendary_stack_inserter(kind, quality)
}

/// What a bend needs of an inserter: a turbo belt with stacks of 4, the hand of all the research, and lanes that are
/// alike. One pickup needs the turbo belt only (`runs_without_bend_limits`). `hands` holds the hand for each item, which
/// the item's stack size cuts. The legendary stack inserter is judged by its own hand, as before the others were
/// recorded. Which of the pickups within these limits run is `refusal`'s to say.
#[allow(clippy::too_many_arguments)]
pub(super) fn bend_refusal(kind: &str, quality: &str, hand: f64, hands: &[f64], belt: &Belt, items: &[ItemRef], layout: &str, mirrored: bool) -> Result<(), String> {
    if belt.speed != 60.0 {
        return Err("This bend pickup requires a turbo belt.".into());
    }
    if runs_without_bend_limits(kind, quality, layout, mirrored) {
        return Ok(());
    }
    let hands = if is_legendary_stack_inserter(kind, quality) { &[] } else { hands };
    if let Some(full) = hands_of_kind(kind).into_iter().max_by(f64::total_cmp) {
        if std::iter::once(&hand).chain(hands).any(|&at| at != full) {
            return Err(bend_hand_refusal(full));
        }
    }
    let carried: Vec<_> = belt.lanes.iter().filter(|lane| lane.item.as_ref().is_some_and(|item| items.contains(item))).collect();
    if carried.iter().any(|lane| lane.stack != 4.0) {
        return Err("This bend pickup requires belt stacks of four.".into());
    }
    if layout.ends_with("-terminal") && carried.iter().any(|lane| lane.stated_end != Some(true)) {
        return Err("A terminal bend needs a dead end on each pickup lane.".into());
    }
    if let [first, second] = carried.as_slice() {
        if first.item != second.item || first.stated_end != second.stated_end || first.stated_unknown != second.stated_unknown {
            return Err("Both bend lanes must carry the same item with matching lane ends.".into());
        }
    }
    Ok(())
}

/// Why the core does not run a belt pickup, None for one it runs. The legendary stack inserter is never refused: it
/// keeps every layout, lane use and hand it ran before the other inserters were recorded. A hand that was not recorded
/// runs where the same pickup is admitted at a recorded hand (the generator warns); a recorded hand runs only where it
/// was recorded. A lane that states no end may be moving or backed up, so the pickup must be admitted with both
/// supplies; in front of an underground belt's exit the belt ends, so there it is backed up. Two lanes whose ends
/// differ were not recorded: the end is the one the lane states, an infinite end for a lane with a consumption that
/// states none, and a dead end beside an infinite end for a lane that gives neither. An end stated as unknown runs only
/// beside another unknown end. Of two items, one on each lane, each must be admitted with its own hand, and both hands
/// must be recorded ones. At a bend the lane use is read from the physical lines.
pub(super) fn refusal(p: &BeltPickup) -> Option<String> {
    if is_legendary_stack_inserter(p.kind, p.quality) {
        return None;
    }
    let carried: Vec<_> = p.lanes.iter().filter(|lane| p.items.iter().any(|(item, _)| Some(*item) == lane.0)).collect();
    // the hand of each lane's item
    let hands: Vec<f64> = carried.iter().filter_map(|lane| p.items.iter().find(|(item, _)| Some(*item) == lane.0)).map(|i| i.1).collect();
    let hand = hands.first().copied().or(p.items.first().map(|i| i.1)).unwrap_or(0.0);
    let belt = BELTS.iter().find(|(s, _)| *s == p.belt_speed).map(|(_, b)| *b);
    let mut stacks: Vec<f64> = Vec::new();
    for l in &carried {
        if !stacks.contains(&l.1) {
            stacks.push(l.1);
        }
    }
    stacks.sort_by(f64::total_cmp);
    let kind = format!("{} {}", p.quality, p.kind);
    let refused = || {
        let stacks = if stacks.is_empty() { "none".to_string() } else { stacks.iter().map(f64::to_string).collect::<Vec<_>>().join(" and ") };
        Some(format!(
            "picking up from a belt with {} {kind} (hand {hand}, belt stack {stacks}, {}) is not supported yet: this combination is not in the game recordings, or does not match them",
            if kind.starts_with(['a', 'e', 'i', 'o', 'u']) { "an" } else { "a" },
            belt.unwrap_or("a belt of no recorded speed"),
        ))
    };
    let of_the_kind = hands_of_kind(p.kind);
    if of_the_kind.is_empty() || !PLACES.iter().any(|place| place.layout == p.layout) {
        return refused();
    }
    let Some(belt) = belt else { return refused() };
    if carried.is_empty() {
        return None;
    }
    if stacks.len() > 1 {
        return refused();
    }
    let two_items = carried.iter().any(|l| l.0 != carried[0].0);
    let lanes = if two_items {
        "two-items"
    } else if carried.len() == 2 {
        "both"
    } else {
        let lane = p.lanes.iter().position(|l| std::ptr::eq(l, carried[0]));
        let near = match p.physical_lines {
            Some(lines) => lane.and_then(|lane| lines.get(lane)) == Some(&1),
            None => lane == Some(usize::from(p.near_lane.unwrap_or(1)) - 1),
        };
        if near { "near" } else { "far" }
    };
    let unknown = |l: &&(Option<&ItemRef>, f64, Option<bool>)| p.lanes.iter().position(|o| std::ptr::eq(o, *l)).is_some_and(|k| p.unknown.get(k) == Some(&true));
    let mut supplies: Vec<bool> = Vec::new();
    for l in &carried {
        for backed in match l.2 {
            Some(end) => vec![end],
            None if p.layout == FRONT_EXIT.layout && !unknown(l) => vec![true],
            None => vec![false, true],
        } {
            if !supplies.contains(&backed) {
                supplies.push(backed);
            }
        }
    }
    // no recording has one lane backed up and the other moving; a lane that states no end is built as a dead end
    if carried.iter().any(|l| l.2 == Some(false)) && carried.iter().any(|l| l.2 != Some(false)) {
        return refused();
    }
    // an end stated as unknown is built as an infinite end: it runs only beside another unknown end
    if carried.iter().any(unknown) && !carried.iter().all(unknown) {
        return refused();
    }
    let admitted_at = |at: f64| supplies.iter().all(|&backed| admitted(p.kind, p.quality, at, belt, stacks[0], backed, p.layout, lanes));
    let recorded = recorded_hands(p.kind, p.layout, lanes);
    // a hand outside the recorded hands of the kind runs with one item where a recorded hand does; one of them runs only as recorded
    let runs = if two_items {
        hands.iter().all(|&at| admitted_at(at))
    } else if recorded.contains(&hand) {
        admitted_at(hand)
    } else {
        !of_the_kind.contains(&hand) && recorded.iter().any(|&at| admitted_at(at))
    };
    if runs { None } else { refused() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::LazyLock;

    static IRON_PLATE: LazyLock<ItemRef> = LazyLock::new(|| ItemRef::normal("iron-plate"));
    static COPPER_PLATE: LazyLock<ItemRef> = LazyLock::new(|| ItemRef::normal("copper-plate"));

    fn pickup<'a>(kind: &'a str, quality: &'a str, hand: f64, end: Option<bool>) -> BeltPickup<'a> {
        BeltPickup { kind, quality, belt_speed: 60.0, layout: "side-straight", near_lane: Some(1), lanes: vec![(Some(&IRON_PLATE), 4.0, end), (Some(&IRON_PLATE), 4.0, end)], unknown: vec![false, false], physical_lines: None, items: vec![(&IRON_PLATE, hand)] }
    }

    #[test]
    fn recorded_pickups_run_with_their_lane_end_stated_or_omitted() {
        assert_eq!(refusal(&pickup("bulk-inserter", "normal", 12.0, Some(false))), None);
        for end in [Some(false), Some(true), None] {
            let mut long_handed = pickup("long-handed-inserter", "rare", 4.0, end);
            long_handed.lanes.iter_mut().for_each(|lane| lane.1 = 2.0);
            assert_eq!(refusal(&long_handed), None);
        }
    }

    #[test]
    fn the_legendary_stack_inserter_is_never_refused_and_a_hand_not_recorded_runs() {
        let mut legacy = pickup("stack-inserter", "legendary", 20.0, None);
        legacy.layout = "bend-right-upstream";
        legacy.lanes[1] = (Some(&COPPER_PLATE), 2.0, None);
        legacy.items.push((&COPPER_PLATE, 20.0));
        assert_eq!(refusal(&legacy), None);
        assert_eq!(refusal(&pickup("bulk-inserter", "epic", 11.0, Some(true))), None);
        assert_eq!(refusal(&pickup("bulk-inserter", "epic", 6.0, Some(true))), None);
    }

    #[test]
    fn unrecorded_pickups_are_refused_and_recorded_one_lane_pickups_run() {
        let base = || pickup("bulk-inserter", "normal", 12.0, Some(true));
        let mut layout = base();
        layout.layout = "a layout with no recording";
        let mut tier = base();
        tier.belt_speed = 75.0;
        let mut stack = base();
        stack.lanes.iter_mut().for_each(|l| l.1 = 8.0);
        let mut mixed_stacks = base();
        mixed_stacks.lanes[1].1 = 2.0;
        for refused in [layout, tier, stack, mixed_stacks, pickup("burner-inserter", "normal", 4.0, Some(true))] {
            assert!(refusal(&refused).is_some(), "{} {} {}", refused.kind, refused.layout, refused.belt_speed);
        }
        // one item on one lane: the lane near to the inserter, or the far one
        let mut one_lane = pickup("long-handed-inserter", "legendary", 4.0, Some(false));
        one_lane.lanes[1].0 = Some(&COPPER_PLATE);
        assert_eq!(refusal(&one_lane), None);
        one_lane.near_lane = Some(2);
        assert_eq!(refusal(&one_lane), None, "the far lane, moving");
    }

    /// One item on one lane: every inserter as recorded, beside a straight belt and beside an underground belt's entrance and exit
    #[test]
    fn one_lane_runs_but_for_the_keys_that_differ() {
        let one_lane = |kind, quality, hand, layout, far: bool, belt_speed, stack, end| {
            let mut p = pickup(kind, quality, hand, Some(end));
            (p.layout, p.belt_speed, p.near_lane) = (layout, belt_speed, Some(if far { 2 } else { 1 }));
            p.lanes.iter_mut().for_each(|lane| lane.1 = stack);
            p.lanes[1].0 = None;
            refusal(&p)
        };
        for layout in ["side-straight", "side-entrance", "side-exit"] {
            for far in [false, true] {
                for (kind, quality, hand) in [("bulk-inserter", "legendary", 12.0), ("long-handed-inserter", "epic", 1.0), ("stack-inserter", "rare", 15.0)] {
                    assert_eq!(one_lane(kind, quality, hand, layout, far, 15.0, 1.0, true), None, "{kind} {layout}");
                }
            }
        }
        // the normal inserter at the far lane, stacks of 1: [hand 4 backed up, hand 4 moving, hand 1 backed up, hand 1 moving]
        let normal = |layout, far, speed| [(4.0, true), (4.0, false), (1.0, true), (1.0, false)].map(|(hand, end)| one_lane("inserter", "normal", hand, layout, far, speed, 1.0, end).is_none());
        assert_eq!(normal("side-entrance", true, 45.0), [false, true, true, false], "an express belt's entrance");
        assert_eq!(normal("side-exit", true, 45.0), [true, false, true, true], "an express belt's exit");
        assert_eq!(normal("side-exit", true, 30.0), [false, false, true, false], "a fast belt's exit");
        assert_eq!(normal("side-straight", true, 45.0), [false, false, true, true], "a straight express belt");
        assert_eq!(normal("side-straight", true, 15.0), [true, true, true, false], "a straight transport belt");
        assert_eq!([normal("side-entrance", false, 45.0), normal("side-exit", false, 30.0), normal("side-straight", false, 45.0)], [[true; 4]; 3], "the near lane");
        let epic = |end| one_lane("inserter", "epic", 4.0, "side-exit", true, 30.0, 1.0, end).is_none();
        assert_eq!([epic(true), epic(false)], [false, true], "the epic inserter differs backed up only");
    }

    /// One item on both lanes beside an underground belt: every inserter as recorded, but for one key at the exit
    #[test]
    fn both_lanes_beside_an_underground_belt_run_but_for_the_key_that_differs() {
        let both = |kind, quality, hand, layout, belt_speed, stack, end| {
            let mut p = pickup(kind, quality, hand, Some(end));
            (p.layout, p.belt_speed) = (layout, belt_speed);
            p.lanes.iter_mut().for_each(|lane| lane.1 = stack);
            refusal(&p).is_none()
        };
        for layout in ["side-entrance", "side-exit"] {
            for (kind, quality, hand) in [("bulk-inserter", "rare", 12.0), ("long-handed-inserter", "epic", 1.0), ("stack-inserter", "uncommon", 15.0)] {
                for stack in [1.0, 2.0, 3.0, 4.0] {
                    assert!(both(kind, quality, hand, layout, 15.0, stack, true) && both(kind, quality, hand, layout, 60.0, stack, false), "{kind} {layout} {stack}");
                }
            }
        }
        let normal = |layout, stack, end| both("inserter", "normal", 4.0, layout, 15.0, stack, end);
        assert_eq!([normal("side-exit", 1.0, false), normal("side-exit", 1.0, true), normal("side-exit", 2.0, false), normal("side-entrance", 1.0, false)], [false, true, true, true]);
    }

    /// Two items, one off each lane: beside a straight belt and beside both ends of an underground belt
    #[test]
    fn two_items_run_with_a_recorded_hand_each_and_lanes_that_are_alike() {
        let two_items = |kind, quality, hands: [f64; 2], layout| {
            let mut p = pickup(kind, quality, hands[0], Some(true));
            p.layout = layout;
            p.lanes[1].0 = Some(&COPPER_PLATE);
            p.items.push((&COPPER_PLATE, hands[1]));
            p
        };
        for layout in ["side-straight", "side-entrance", "side-exit"] {
            for (kind, quality, hand) in [("bulk-inserter", "legendary", 12.0), ("inserter", "normal", 4.0), ("long-handed-inserter", "epic", 1.0), ("stack-inserter", "rare", 15.0)] {
                let mut p = two_items(kind, quality, [hand; 2], layout);
                p.lanes.iter_mut().for_each(|lane| lane.1 = 1.0);
                assert_eq!(refusal(&p), None, "{kind} {layout}");
            }
        }
        // an item that stacks to less than the hand cuts it: 10 is a recorded hand of the bulk inserter, 11 is none
        let bulk = |hands| refusal(&two_items("bulk-inserter", "normal", hands, "side-straight"));
        assert_eq!([bulk([12.0, 10.0]), bulk([10.0, 12.0])], [None, None]);
        assert!([[11.0, 11.0], [12.0, 11.0], [11.0, 12.0]].into_iter().all(|hands| bulk(hands).is_some()));
        // the lanes differ in belt stack, or one is backed up and the other moves
        let mut stacks = two_items("bulk-inserter", "legendary", [12.0; 2], "side-straight");
        stacks.lanes[1].1 = 2.0;
        let mut ends = two_items("bulk-inserter", "legendary", [12.0; 2], "side-straight");
        ends.lanes[1].2 = Some(false);
        assert!(refusal(&stacks).is_some() && refusal(&ends).is_some());
        // at the end of a straight belt with the hand of all the research alone
        let end = |hand| refusal(&two_items("bulk-inserter", "legendary", [hand; 2], "front-straight-end"));
        assert_eq!(end(12.0), None);
        assert!(end(10.0).is_some());
    }

    /// In line with an underground belt: in front of its entrance and of its exit, and over the hood of its exit
    #[test]
    fn pickups_in_line_with_an_underground_belt_run_as_recorded() {
        let at = |kind, quality, hand, layout, belt_speed, stack, end| {
            let mut p = pickup(kind, quality, hand, end);
            (p.layout, p.belt_speed) = (layout, belt_speed);
            p.lanes.iter_mut().for_each(|lane| lane.1 = stack);
            p
        };
        for layout in ["front-entrance", "front-exit", "over-hood-exit"] {
            for (kind, quality, hand) in [("inserter", "normal", 1.0), ("long-handed-inserter", "epic", 1.0), ("bulk-inserter", "rare", 12.0), ("stack-inserter", "uncommon", 15.0)] {
                let mut p = at(kind, quality, hand, layout, 60.0, 4.0, Some(true));
                assert_eq!(refusal(&p), None, "{kind} {layout}, both lanes");
                p.lanes[1].0 = None;
                assert_eq!(refusal(&p), None, "{kind} {layout}, the near lane");
                p.near_lane = Some(2);
                assert_eq!(refusal(&p), None, "{kind} {layout}, the far lane");
                p.lanes[1].0 = Some(&COPPER_PLATE);
                p.items.push((&COPPER_PLATE, hand));
                assert_eq!(refusal(&p), None, "{kind} {layout}, two items");
            }
        }
        // in front of an exit the belt ends: a lane that states no end is backed up, one that goes on or whose end is unknown is refused
        let front_exit = |end| at("long-handed-inserter", "normal", 4.0, "front-exit", 60.0, 4.0, end);
        assert_eq!([refusal(&front_exit(Some(true))), refusal(&front_exit(None))], [None, None]);
        assert!(refusal(&front_exit(Some(false))).is_some());
        let mut unknown = front_exit(None);
        unknown.unknown = vec![true, true];
        assert!(refusal(&unknown).is_some());
        // a rare basic inserter over the hood differs on a moving fast belt, and runs backed up
        let rare = |end| refusal(&at("inserter", "rare", 4.0, "over-hood-exit", 30.0, 4.0, Some(end))).is_none();
        let single = |end| refusal(&at("inserter", "rare", 4.0, "over-hood-exit", 30.0, 1.0, Some(end))).is_none();
        assert_eq!([rare(false), rare(true), single(false), single(true)], [true, true, false, true]);
    }

    /// The refusal of a pickup at a bend with physical line 1 on lane 1 and line 2 on lane 2, as the build asks for it
    fn at_bend(kind: &str, quality: &str, hand: f64, layout: &str, lanes: [bool; 2], end: Option<bool>) -> Option<String> {
        let mut p = pickup(kind, quality, hand, end);
        (p.layout, p.physical_lines) = (layout, Some([1, 2].as_slice()));
        for (lane, filled) in p.lanes.iter_mut().zip(lanes) {
            if !filled { lane.0 = None }
        }
        refusal(&p)
    }

    /// At a bend every inserter as recorded, with the hand of all the research; the lane use is read from the physical lines
    #[test]
    fn pickups_at_a_bend_run_as_recorded() {
        for layout in ["bend-right-upstream", "bend-right-open-side", "bend-right-terminal", "bend-left-upstream", "bend-left-open-side", "bend-left-terminal"] {
            for (kind, hand) in [("inserter", 4.0), ("long-handed-inserter", 4.0), ("fast-inserter", 4.0), ("bulk-inserter", 12.0), ("stack-inserter", 16.0)] {
                for lanes in [[true, true], [true, false], [false, true]] {
                    assert_eq!(at_bend(kind, "epic", hand, layout, lanes, Some(true)), None, "{kind} {layout} {lanes:?}");
                }
            }
        }
        // an uncommon stack inserter differs on the longer line alone: line 1 of a right bend, line 2 of a left one
        let uncommon = |layout, lanes| at_bend("stack-inserter", "uncommon", 16.0, layout, lanes, Some(false)).is_none();
        assert_eq!([[true, false], [false, true], [true, true]].map(|lanes| uncommon("bend-right-upstream", lanes)), [false, true, false]);
        assert_eq!([[true, false], [false, true], [true, true]].map(|lanes| uncommon("bend-left-upstream", lanes)), [true, false, false]);
        // a lane that states no end is judged with both supplies
        let normal = |end| at_bend("inserter", "normal", 4.0, "bend-left-open-side", [true, true], end).is_none();
        assert_eq!([Some(true), Some(false), None].map(normal), [true, false, false]);
        // one lane on physical line 2: it is the preferred lane of the configuration, and the far one of the recordings
        let mut one_lane = pickup("stack-inserter", "uncommon", 16.0, Some(false));
        (one_lane.layout, one_lane.physical_lines) = ("bend-right-upstream", Some([2].as_slice()));
        one_lane.lanes.truncate(1);
        one_lane.unknown.truncate(1);
        assert_eq!(refusal(&one_lane), None);
        one_lane.physical_lines = Some(&[1]);
        assert!(refusal(&one_lane).is_some());
    }

    #[test]
    fn a_layout_and_lane_use_has_one_place() {
        for (at, place) in PLACES.iter().enumerate() {
            assert!(!PLACES[..at].iter().any(|other| other.layout == place.layout && other.lanes == place.lanes), "{} {}", place.layout, place.lanes);
        }
    }

    #[test]
    fn every_moving_pickup_that_runs_also_runs_backed_up() {
        // the run with every lane a dead end rebuilds a build that was admitted with its own lane ends. In these
        // exceptions the core's hand differs from the game's only when the lane is backed up
        let backed: Vec<_> = NOT_ADMITTED.iter().filter(|text| text.contains(", backed, ") && !NOT_ADMITTED.contains(&text.replace(", backed, ", ", moving, ").as_str())).collect();
        assert_eq!(backed, [
            &"normal inserter hand 4, express-transport-belt stack 1, backed, side-entrance, far",
            &"epic inserter hand 4, fast-transport-belt stack 1, backed, side-exit, far",
            &"normal inserter hand 4, express-transport-belt stack 1, backed, side-entrance, two-items",
            &"epic inserter hand 4, fast-transport-belt stack 1, backed, side-exit, two-items",
            &"uncommon bulk-inserter hand 10, transport-belt stack 1, backed, front-entrance, both",
            &"uncommon bulk-inserter hand 12, transport-belt stack 1, backed, front-entrance, both",
            &"uncommon stack-inserter hand 15, transport-belt stack 1, backed, front-entrance, both",
            &"uncommon stack-inserter hand 16, transport-belt stack 1, backed, front-entrance, both",
            &"rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-right-upstream, both",
            &"rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-right-upstream, near",
            &"rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-left-upstream, both",
            &"rare inserter hand 4, turbo-transport-belt stack 4, backed, bend-left-upstream, far",
        ]);
    }

    #[test]
    fn two_lanes_whose_ends_differ_are_refused() {
        // a legendary fast inserter on a fast belt of belt stack 1 runs with each supply; no recording has one of each
        let mut mixed = pickup("fast-inserter", "legendary", 4.0, Some(true));
        mixed.belt_speed = 30.0;
        mixed.lanes.iter_mut().for_each(|l| l.1 = 1.0);
        assert_eq!(refusal(&mixed), None);
        mixed.lanes[1].2 = Some(false);
        assert!(refusal(&mixed).is_some());
        // a lane that states no end is built as a dead end: beside an infinite end it differs too, in either order
        mixed.lanes[0].2 = None;
        assert!(refusal(&mixed).is_some());
        (mixed.lanes[0].2, mixed.lanes[1].2) = (Some(false), None);
        assert!(refusal(&mixed).is_some());
        // an end stated as unknown beside a dead end, in either order; two unknown ends are judged with both supplies
        (mixed.lanes[0].2, mixed.lanes[1].2) = (None, Some(true));
        assert_eq!(refusal(&mixed), None);
        mixed.unknown = vec![true, false];
        assert!(refusal(&mixed).is_some());
        (mixed.lanes[0].2, mixed.lanes[1].2) = (Some(true), None);
        mixed.unknown = vec![false, true];
        assert!(refusal(&mixed).is_some());
        (mixed.lanes[0].2, mixed.unknown) = (None, vec![true, true]);
        assert_eq!(refusal(&mixed), None);
        mixed.unknown = vec![false, false];
        // the item on one lane: the other lane's end is not the pickup's
        mixed.lanes[1] = (Some(&COPPER_PLATE), 1.0, Some(false));
        mixed.belt_speed = 60.0;
        mixed.lanes.iter_mut().for_each(|l| l.1 = 4.0);
        assert_eq!(refusal(&mixed), None);
    }

    #[test]
    fn a_recorded_hand_that_differs_is_refused_and_a_hand_not_recorded_runs_beside_it() {
        // the far lane of a moving transport belt with stacks of 1: hand 1 of the normal basic inserter differs, hand 4 matches
        let mut one_lane = pickup("inserter", "normal", 4.0, Some(false));
        one_lane.belt_speed = 15.0;
        one_lane.near_lane = Some(2);
        one_lane.lanes[0].1 = 1.0;
        one_lane.lanes[1] = (Some(&COPPER_PLATE), 1.0, Some(false));
        assert_eq!(refusal(&one_lane), None);
        one_lane.items[0].1 = 1.0;
        assert!(refusal(&one_lane).is_some());
        // a hand outside the recorded hands runs where a recorded one does
        one_lane.items[0].1 = 3.0;
        assert_eq!(refusal(&one_lane), None);
    }
}
