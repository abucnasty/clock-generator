//! Standalone schedule replay of the fixed straight paths in the check set.
//! Main-lane insertions are external traffic. The buffer arm is driven by
//! its supply and the landing rule. Its observed puts are read as assertions.
use super::{blocked_burst_wait, Buffer, GAP};

const JOIN_POINT: i64 = 67; // Downstream side load onto a straight tile.
const DROP_SPOT: i64 = 128;
const TILE: i64 = 256;
const RETURN_TO_FIRST_PUT: i64 = 8; // Legendary stack inserter, return and next forward travel.

type Put = (i64, String, i64, u8);
type Row = Vec<(usize, i64)>;

#[derive(Default)]
struct Replay {
    main: Vec<i64>,
    buffer: Vec<i64>,
    supply: usize,
    held: usize,
    next_attempt: i64,
    puts: Vec<i64>,
}

fn move_stacks(positions: &mut [i64], step: i64, floor: i64) {
    let mut limit = floor;
    for p in positions {
        *p = (*p - step).max(limit).min(*p);
        limit = *p + GAP;
    }
}

fn side_landing(main: &[i64], frame: i64, step: i64, head: i64) -> Option<i64> {
    let point = frame + JOIN_POINT;
    let mut spot = point - step + head;
    for &p in main {
        if p > spot - GAP && (p <= spot || p <= point) {
            spot = p + GAP;
        }
    }
    (spot < point + GAP).then_some(spot)
}

/// A step before the spot, or a gap behind the next stack at or before the spot. None where a stack stands from the spot up to
/// there, both included.
fn drop_landing(buffer: &[i64], step: i64, spot: i64) -> Option<i64> {
    let ahead = buffer.iter().copied().filter(|&p| p <= spot).max();
    let position = ahead.map_or(spot - step, |p| (spot - step).max(p + GAP));
    (!buffer.iter().any(|p| (spot..=position).contains(p)) && ahead != Some(spot)).then_some(position)
}

fn insert(positions: &mut Vec<i64>, position: i64) {
    positions.insert(positions.partition_point(|&p| p < position), position);
}

impl Replay {
    fn move_belts(&mut self, step: i64, join_frame: i64) {
        move_stacks(&mut self.main, step, i64::MIN);
        self.main.retain(|p| *p >= step); // A loader takes below one step.
        if let Some(&head) = self.buffer.first() {
            if head < step {
                if let Some(spot) = side_landing(&self.main, join_frame, step, head) {
                    self.buffer.remove(0);
                    insert(&mut self.main, spot);
                }
            }
        }
        move_stacks(&mut self.buffer, step, 0);
    }

    fn try_drop(&mut self, tick: i64, step: i64, spot: i64, stacks: usize) {
        if tick < self.next_attempt {
            return;
        }
        if self.held == 0 && self.supply > 0 {
            self.held = stacks;
            self.supply -= 1;
        }
        if self.held > 0 {
            if let Some(position) = drop_landing(&self.buffer, step, spot) {
                insert(&mut self.buffer, position);
                self.puts.push(tick);
                self.held -= 1;
                self.next_attempt = tick
                    + if self.held == 0 {
                        RETURN_TO_FIRST_PUT
                    } else {
                        1
                    };
            }
        }
    }
}

pub(in super::super) struct CheckSetResult {
    pub free_swings: usize,
    pub first_wait: Option<(i64, i64)>,
    pub clears_between_bursts: bool,
    pub bound: i64,
}

pub(in super::super) fn replay_check_set(
    name: &str,
    tier: &str,
    stack: usize,
    lines: &[(String, i64)],
    puts: &[Put],
    rows: &[Row],
) -> CheckSetResult {
    let (step, period) = match tier {
        "yellow" => (8, 320),
        "red" => (16, 192),
        "blue" => (24, 192),
        "turbo" => (32, 160),
        _ => panic!("{name}: unknown tier"),
    };
    // The inputs are the fixture's programmed supply (pck-cases.ts,
    // checkSet). The slow-tier labels name schedules of two and three
    // swings. Both schedules can have a one-swing wait-free prefix.
    let swings: usize = match name.rsplit('-').next().unwrap() {
        "nfree" => 2,
        "nwait" => 3,
        other => other[1..].parse().unwrap(),
    };
    let stacks = if stack == 1 { 4 } else { 16 / stack };
    let wall_start = if name.contains("-l100-") {
        196
    } else {
        match tier {
            "yellow" => 320,
            "red" => 216,
            "blue" => 194,
            _ if stack == 1 => 172,
            _ => 184,
        }
    };
    let mut main_offsets = Vec::new();
    let mut buffer_offsets = Vec::new();
    for (at, (line, length)) in lines.iter().enumerate() {
        let (tile, lane) = line.split_once('/').unwrap();
        if lane != "1" {
            continue;
        }
        let (x, y) = tile.split_once(',').unwrap();
        let (x, y): (i64, i64) = (x.parse().unwrap(), y.parse().unwrap());
        if y == 4 {
            main_offsets.push((at, x, *length));
        } else {
            assert_eq!(x, 15);
            assert_eq!(*length, TILE);
            buffer_offsets.push((at, y, *length));
        }
    }
    main_offsets.sort_by_key(|entry| entry.1);
    buffer_offsets.sort_by_key(|entry| entry.1);
    let offsets = |path: &[(usize, i64, i64)]| {
        let mut result = vec![None; lines.len()];
        let mut offset = 0;
        for &(at, _, length) in path.iter().rev() {
            result[at] = Some(offset);
            offset += length;
        }
        result
    };
    let main = offsets(&main_offsets);
    let buffer = offsets(&buffer_offsets);
    let join_frame = main[main_offsets.iter().find(|entry| entry.1 == 15).unwrap().0].unwrap();
    let (drop_line, _, _) = buffer_offsets[0];
    let buffer_geometry = Buffer {
        route_after_drop: buffer[drop_line].unwrap(),
        spot: DROP_SPOT,
        step,
        join_point: JOIN_POINT,
    };
    let spot = buffer_geometry.route_after_drop + DROP_SPOT;
    let travel = (spot - step + step - 1) / step;
    let refill = if name.contains("-l0-") {
        120
    } else {
        wall_start - 5 - travel
    };
    let mut traffic = vec![Vec::new(); rows.len()];
    for &(tick, ref line, position, time) in puts {
        let index = lines.iter().position(|(id, _)| id == line).unwrap();
        if let Some(offset) = main[index] {
            traffic[tick as usize].push((offset + position, time));
        }
    }
    let mut loaded = Replay::default();
    let mut empty = Replay::default();
    let mut main_only = Replay::default();
    let mut optimistic_service = None;
    let mut first_possible_head = refill + 5 + buffer_geometry.free_join().1 .0;
    let mut complete: Option<CheckSetResult> = None;
    let mut clears_between_bursts = true;
    for (tick, row) in rows.iter().enumerate() {
        let t = tick as i64;
        for &(position, time) in &traffic[tick] {
            if time == 0 {
                insert(&mut loaded.main, position);
                insert(&mut main_only.main, position);
            }
        }
        loaded.move_belts(step, join_frame);
        empty.move_belts(step, join_frame);
        main_only.move_belts(step, join_frame);
        // Until the first possible side landing nothing from the buffer can
        // change the main lane. Give the head every possible sub-tile phase.
        if optimistic_service.is_none()
            && t >= first_possible_head
            && (0..step).any(|head| side_landing(&main_only.main, join_frame, step, head).is_some())
        {
            optimistic_service = Some(t);
        }
        for &(position, time) in &traffic[tick] {
            if time == 1 {
                insert(&mut loaded.main, position);
                insert(&mut main_only.main, position);
            }
        }
        if t >= refill && (t - refill) % period == 0 {
            if t > refill {
                clears_between_bursts &=
                    loaded.supply == 0 && loaded.held == 0 && loaded.buffer.is_empty();
                let previous = t - period;
                let burst = |replay: &Replay| {
                    replay
                        .puts
                        .iter()
                        .copied()
                        .filter(|&put| previous <= put && put < t)
                        .collect::<Vec<_>>()
                };
                let loaded_puts = burst(&loaded);
                let free_puts = burst(&empty);
                assert_eq!(
                    loaded_puts.len(),
                    swings * stacks,
                    "{name}, refill {previous}"
                );
                assert_eq!(
                    free_puts.len(),
                    swings * stacks,
                    "{name}, refill {previous}"
                );
                let different = free_puts.iter().zip(&loaded_puts).position(|(a, b)| a != b);
                let first_wait = different.map(|at| (free_puts[at], loaded_puts[at]));
                let free_swings = different.map_or(swings, |at| at / stacks);
                let bound = blocked_burst_wait(
                    buffer_geometry.room(),
                    &free_puts,
                    optimistic_service,
                    &[previous..t],
                )
                .unwrap_or(0);
                if let Some(prior) = &complete {
                    assert_eq!(free_swings, prior.free_swings, "{name}, refill {previous}");
                    assert_eq!(
                        first_wait,
                        prior
                            .first_wait
                            .map(|(a, b)| (a + previous - refill, b + previous - refill)),
                        "{name}, refill {previous}"
                    );
                } else {
                    complete = Some(CheckSetResult {
                        free_swings,
                        first_wait,
                        bound,
                        clears_between_bursts,
                    });
                }
            }
            optimistic_service = None;
            first_possible_head = t + 5 + buffer_geometry.free_join().1 .0;
            for replay in [&mut loaded, &mut empty] {
                replay.supply += swings;
                replay.next_attempt = replay.next_attempt.max(t + 5);
            }
        }
        loaded.try_drop(t, step, spot, stacks);
        empty.try_drop(t, step, spot, stacks);
        let compare = |positions: &[i64], system: &[Option<i64>]| {
            let mut game: Vec<_> = row
                .iter()
                .filter_map(|&(index, position)| system[index].map(|offset| offset + position))
                .collect();
            game.sort_unstable();
            assert_eq!(positions, game, "{name}, tick {tick}");
        };
        compare(&loaded.main, &main);
        compare(&loaded.buffer, &buffer);
    }
    CheckSetResult {
        clears_between_bursts,
        ..complete.unwrap()
    }
}

/// The game's own drops, on this file's axis: larger is further from the front
#[test]
fn a_drop_lands_where_the_game_puts_it() {
    let drops = crate::world::belts::recorded_landings::recorded_drops();
    let wrong = crate::world::belts::recorded_landings::wrong_drops(drops.iter().filter(|drop| drop.end.is_none()), |drop| {
        let buffer: Vec<i64> = drop.stacks.iter().map(|&x| 1024 - x as i64).collect();
        drop_landing(&buffer, drop.speed as i64, 1024).map(|position| (1024 - position) as f64)
    });
    assert_eq!(wrong, (0, vec![]));
}
