//! Drops of the game's hands onto one transport line, read back for the tests of the simulator's landing rules. Each is a
//! distinct one of 657,903 ticks in which a hand was ready to drop (Factorio 2.1.24, legendary stack inserters at belt stack
//! size 1, straight belts and bends of all four kinds): every one that the rule before "the next stack at or past the spot"
//! answered wrong, and every 40th of the others. 66 ticks are left out, in which the game departs from its own rule: 2 beside
//! a side load on express belts and 64 with a stack just past the start of the next belt. Places are in 1/256 tile from the
//! drop spot, larger further downstream, after the lane moved in that tick.
use std::io::Read;

pub(crate) struct RecordedDrop {
    pub speed: f64,
    /// The stacks near the spot, downstream first
    pub stacks: Vec<f64>,
    /// Where the lane ends, if it does
    pub end: Option<f64>,
    /// Where the game put the stack, None where the hand waited
    pub landing: Option<f64>,
    pub source: String,
}

pub(crate) fn recorded_drops() -> Vec<RecordedDrop> {
    let mut text = String::new();
    ruzstd::decoding::StreamingDecoder::new(&include_bytes!("../../../tests/fixtures/recorded-landings.json.zst")[..])
        .unwrap()
        .read_to_string(&mut text)
        .unwrap();
    let rows: Vec<(f64, Vec<f64>, Option<f64>, Option<f64>, String)> = serde_json::from_str(&text).unwrap();
    assert!(rows.len() > 2_000);
    rows.into_iter().map(|(speed, stacks, end, landing, source)| RecordedDrop { speed, stacks, end, landing, source }).collect()
}

/// The recorded drops that `landing` answers otherwise than the game: how many, and the first of them
pub(crate) fn wrong_drops<'a>(drops: impl IntoIterator<Item = &'a RecordedDrop>, landing: impl Fn(&RecordedDrop) -> Option<f64>) -> (usize, Vec<String>) {
    let wrong: Vec<String> = drops.into_iter().filter_map(|drop| {
        let got = landing(drop);
        (got != drop.landing).then(|| format!("{}: {:?} on {:?}, the game {:?}", drop.source, got, drop.stacks, drop.landing))
    }).collect();
    (wrong.len(), wrong.into_iter().take(3).collect())
}

mod tests {
    use super::super::shared_lane::{drop_landing, FeederArgs, Ratio, SharedLane, SharedLaneArgs};
    use super::super::Traffic;
    use super::*;

    const SPOT: f64 = 1024.0;

    #[test]
    fn hands_on_a_lane_land_where_the_game_puts_them() {
        let drops = recorded_drops();
        let wrong = wrong_drops(&drops, |drop| {
            let mut lane = Traffic::new(drop.speed);
            lane.positions = drop.stacks.iter().map(|x| SPOT + x).collect();
            lane.end_units = drop.end.map(|x| SPOT + x);
            lane.try_place(0, SPOT / drop.speed).then(|| lane.positions.last().unwrap() - SPOT)
        });
        assert_eq!(wrong, (0, vec![]));
    }

    #[test]
    fn a_stack_on_a_shared_lane_lands_where_the_game_puts_it() {
        let drops = recorded_drops();
        let wrong = wrong_drops(drops.iter().filter(|drop| drop.end.is_none()), |drop| {
            let stacks: Vec<(f64, f64)> = drop.stacks.iter().map(|x| (SPOT + x, 1.0)).collect();
            drop_landing(SPOT, drop.speed, &stacks).map(|x| x - SPOT)
        });
        assert_eq!(wrong, (0, vec![]));
    }

    /// The same drops by an inserter that feeds the shared lane: its hand is ready, and the lane has moved in this tick
    #[test]
    fn an_inserter_that_feeds_a_shared_lane_drops_as_the_game_s_hands_do() {
        let drops = recorded_drops();
        let wrong = wrong_drops(drops.iter().filter(|drop| drop.end.is_none()), |drop| {
            let mut lane = SharedLane::new(SharedLaneArgs {
                speed: drop.speed, stack_size: 1.0, length_tiles: 8.0, supply: Ratio { numerator: 0.0, denominator: 1.0 }, infinite_end: None,
                feeders: vec![FeederArgs { spot_tiles: SPOT / 256.0, hand_items: 1.0, drop_items: 1.0, rotation_ticks: 3.0, pickup_ticks: 1.0 }], cuts_tiles: None,
            });
            lane.feeders[0].hand = 1.0;
            lane.feeders[0].away = 0.0;
            lane.stacks = drop.stacks.iter().map(|x| (SPOT + x, 4.0)).collect();
            assert_eq!(lane.feed_once_for_tests(), lane.stacks.iter().any(|stack| stack.1 == 1.0));
            assert!(lane.stacks.windows(2).all(|pair| pair[0].0 >= pair[1].0));
            lane.stacks.iter().find(|stack| stack.1 == 1.0).map(|stack| stack.0 - SPOT)
        });
        assert_eq!(wrong, (0, vec![]));
    }
}
