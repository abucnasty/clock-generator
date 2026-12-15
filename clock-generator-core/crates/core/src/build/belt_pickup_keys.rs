//! The belt pickups recorded in the game (Factorio 2.1.24) for every inserter, and which of them the core runs. The
//! same table as the generator's (inserter-spec.ts `BELT_PICKUP_RECORDED_HANDS`, `BELT_PICKUP_NOT_ADMITTED`; the lookup
//! inserter-scope.ts `cellOfFacts`): a test of the generator sends every key through both.
//!
//! Recorded beside a straight belt with the item on both lanes: each kind, in each quality, with each of its hands
//! (the last is the hand that all the research gives), on each of the four belts, in belt stacks of 1 to 4, on a moving
//! and on a backed-up lane. Recorded beside an underground belt's entrance and exit, and beside a straight belt with the
//! item on one lane (near or far): normal and legendary quality, the research hand, a turbo belt, belt stacks of 4.

use super::Belt;
use crate::ItemRef;
/// The recorded hands of each kind; the last is the research hand
const RECORDED_HANDS: [(&str, &[f64]); 5] = [
    ("inserter", &[1.0, 4.0]),
    ("long-handed-inserter", &[1.0, 4.0]),
    ("fast-inserter", &[1.0, 4.0]),
    ("bulk-inserter", &[10.0, 12.0]),
    ("stack-inserter", &[4.0, 15.0, 16.0]),
];
const RECORDED_QUALITIES: [&str; 5] = ["normal", "uncommon", "rare", "epic", "legendary"];
/// The belts by the engine's belt speed (belt-speed.ts)
const RECORDED_BELTS: [(f64, &str); 4] = [(15.0, "transport-belt"), (30.0, "fast-transport-belt"), (45.0, "express-transport-belt"), (60.0, "turbo-transport-belt")];
const RECORDED_LAYOUTS: [&str; 3] = ["side-straight", "side-entrance", "side-exit"];

/// The recorded pickups in which the core's hand differs from the game's, by their key text: not admitted
const NOT_ADMITTED: &[&str] = &[];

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
    /// The items the inserter carries, each with the hand it takes it with
    pub items: Vec<(&'a ItemRef, f64)>,
}

fn recorded_hands(kind: &str, straight_both: bool) -> &'static [f64] {
    let hands = RECORDED_HANDS.iter().find(|(k, _)| *k == kind).map_or(&[][..], |(_, h)| *h);
    if straight_both { hands } else { &hands[hands.len().saturating_sub(1)..] }
}

#[allow(clippy::too_many_arguments)]
fn admitted(kind: &str, quality: &str, hand: f64, belt: &str, stack: f64, backed: bool, layout: &str, lanes: &str) -> bool {
    let straight_both = layout == "side-straight" && lanes == "both";
    if !RECORDED_LAYOUTS.contains(&layout) || (layout != "side-straight" && lanes != "both") || !recorded_hands(kind, straight_both).contains(&hand) {
        return false;
    }
    let recorded = if straight_both {
        RECORDED_QUALITIES.contains(&quality) && RECORDED_BELTS.iter().any(|(_, b)| *b == belt) && [1.0, 2.0, 3.0, 4.0].contains(&stack)
    } else {
        (quality == "normal" || quality == "legendary") && belt == "turbo-transport-belt" && stack == 4.0
    };
    let text = format!("{quality} {kind} hand {hand}, {belt} stack {stack}, {}, {layout}, {lanes}", if backed { "backed" } else { "moving" });
    recorded && !NOT_ADMITTED.contains(&text.as_str())
}

/// The recorded arm and stock for bends with explicit physical lines.
pub(super) fn mapped_bend_refusal(kind: &str, quality: &str, hand: f64, belt: &Belt, items: &[ItemRef], terminal: bool) -> Result<(), &'static str> {
    if belt.speed != 60.0 {
        return Err("This bend pickup requires a turbo belt.");
    }
    if kind != "stack-inserter" || quality != "legendary" || hand != 16.0 {
        return Err("This bend pickup requires a legendary stack inserter with a hand of 16.");
    }
    let carried: Vec<_> = belt.lanes.iter().filter(|lane| lane.item.as_ref().is_some_and(|item| items.contains(item))).collect();
    if carried.iter().any(|lane| lane.stack != 4.0) {
        return Err("This bend pickup requires belt stacks of four.");
    }
    if terminal && carried.iter().any(|lane| lane.stated_end != Some(true)) {
        return Err("A terminal bend needs a dead end on each pickup lane.");
    }
    if let [first, second] = carried.as_slice() {
        if first.item != second.item || first.stated_end != second.stated_end || first.stated_unknown != second.stated_unknown {
            return Err("Both bend lanes must carry the same item with matching lane ends.");
        }
    }
    Ok(())
}

/// Why the core does not run a belt pickup, None for one it runs. The legendary stack inserter is never refused: it
/// keeps every layout, lane use and hand it ran before the other inserters were recorded. A hand that was not recorded
/// runs where the same pickup is admitted at a recorded hand (the generator warns); a recorded hand runs only where it
/// was recorded. A lane that states no end may be moving or backed up, so the pickup must be admitted with both
/// supplies. Two lanes whose ends differ were not recorded: the end is the one the lane states, an infinite end for a
/// lane with a consumption that states none, and a dead end beside an infinite end for a lane that gives neither. An
/// end stated as unknown runs only beside another unknown end.
pub(super) fn refusal(p: &BeltPickup) -> Option<String> {
    if p.kind == "stack-inserter" && p.quality == "legendary" {
        return None;
    }
    let carried: Vec<_> = p.lanes.iter().filter(|lane| p.items.iter().any(|(item, _)| Some(*item) == lane.0)).collect();
    let hand = carried.first().and_then(|lane| p.items.iter().find(|(item, _)| Some(*item) == lane.0))
        .or(p.items.first()).map_or(0.0, |i| i.1);
    let belt = RECORDED_BELTS.iter().find(|(s, _)| *s == p.belt_speed).map(|(_, b)| *b);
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
    if !RECORDED_HANDS.iter().any(|(k, _)| *k == p.kind) || !RECORDED_LAYOUTS.contains(&p.layout) {
        return refused();
    }
    let Some(belt) = belt else { return refused() };
    if carried.is_empty() {
        return None;
    }
    if carried.iter().any(|l| l.0 != carried[0].0) || stacks.len() > 1 {
        return refused();
    }
    let lanes = if carried.len() == 2 {
        "both"
    } else if p.lanes.iter().position(|l| std::ptr::eq(l, carried[0])) == Some(usize::from(p.near_lane.unwrap_or(1)) - 1) {
        "near"
    } else {
        "far"
    };
    let mut supplies: Vec<bool> = Vec::new();
    for l in &carried {
        for backed in match l.2 { Some(end) => vec![end], None => vec![false, true] } {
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
    let unknown = |l: &&(Option<&ItemRef>, f64, Option<bool>)| p.lanes.iter().position(|o| std::ptr::eq(o, *l)).is_some_and(|k| p.unknown.get(k) == Some(&true));
    if carried.iter().any(unknown) && !carried.iter().all(unknown) {
        return refused();
    }
    let admitted_at = |at: f64| supplies.iter().all(|&backed| admitted(p.kind, p.quality, at, belt, stacks[0], backed, p.layout, lanes));
    let recorded = recorded_hands(p.kind, p.layout == "side-straight" && lanes == "both");
    // a hand outside the recorded hands of the kind runs where a recorded hand does; one of them runs only as recorded
    let runs = if recorded.contains(&hand) {
        admitted_at(hand)
    } else {
        !recorded_hands(p.kind, true).contains(&hand) && recorded.iter().any(|&at| admitted_at(at))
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
        BeltPickup { kind, quality, belt_speed: 60.0, layout: "side-straight", near_lane: Some(1), lanes: vec![(Some(&IRON_PLATE), 4.0, end), (Some(&IRON_PLATE), 4.0, end)], unknown: vec![false, false], items: vec![(&IRON_PLATE, hand)] }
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
        layout.layout = "front-exit";
        let mut tier = base();
        tier.belt_speed = 75.0;
        let mut stack = base();
        stack.lanes.iter_mut().for_each(|l| l.1 = 8.0);
        let mut mixed_stacks = base();
        mixed_stacks.lanes[1].1 = 2.0;
        let mut two_items = base();
        two_items.lanes[1].0 = Some(&COPPER_PLATE);
        two_items.items.push((&COPPER_PLATE, 12.0));
        let mut underground_rare = pickup("bulk-inserter", "rare", 12.0, Some(true));
        underground_rare.layout = "side-entrance";
        for refused in [layout, tier, stack, mixed_stacks, two_items, underground_rare, pickup("burner-inserter", "normal", 4.0, Some(true))] {
            assert!(refusal(&refused).is_some(), "{} {} {}", refused.kind, refused.layout, refused.belt_speed);
        }
        // one item on one lane: the lane near to the inserter, or the far one
        let mut one_lane = pickup("long-handed-inserter", "legendary", 4.0, Some(false));
        one_lane.lanes[1].0 = Some(&COPPER_PLATE);
        assert_eq!(refusal(&one_lane), None);
        one_lane.near_lane = Some(2);
        assert_eq!(refusal(&one_lane), None, "the far lane, moving");
    }

    #[test]
    fn every_moving_pickup_that_runs_also_runs_backed_up() {
        // the run with every lane a dead end rebuilds a build that was admitted with its own lane ends
        for text in NOT_ADMITTED {
            assert!(text.contains(", moving, "), "{text}");
        }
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
    fn a_recorded_hand_without_a_recording_for_its_lane_use_is_refused() {
        // hand 1 is a recorded hand of the basic inserter; the item on one lane was recorded with hand 4 only
        let mut one_lane = pickup("inserter", "normal", 4.0, Some(true));
        one_lane.lanes[1] = (Some(&COPPER_PLATE), 4.0, Some(true));
        assert_eq!(refusal(&one_lane), None);
        one_lane.items[0].1 = 1.0;
        assert!(refusal(&one_lane).is_some());
        // a hand outside the recorded hands still runs where the research hand does
        one_lane.items[0].1 = 3.0;
        assert_eq!(refusal(&one_lane), None);
    }
}
