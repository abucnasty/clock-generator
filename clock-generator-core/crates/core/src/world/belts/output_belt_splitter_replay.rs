//! The recorded splitters with priorities (clock-generator/tests/game/mechanics/splitter), replayed on this model tick for
//! tick against the game's rows. The fixture (written by that folder's simulator.test.ts) holds each copy's layout as a
//! config's `output_lines`, with the drops that cut a lane, and the first tick in which the simulator is not the game's; the
//! rows, put-ons and end changes come from the recordings themselves.
use super::differential_tests::Rng;
use super::*;
use crate::contracts::output_lines::OutputLines;
use serde::{de::DeserializeOwned, Deserialize};
use std::io::Read;

#[derive(Deserialize)]
struct Copy {
    recording: String,
    /// The tick by which the game has made the lane's cut, 0 without one
    cut_by: i64,
    from_build: Option<i64>,
    from_cut: Option<i64>,
    output_lines: OutputLines,
}

#[derive(Deserialize)]
struct Recording {
    lines: Vec<(String, i64)>,
    /// (tick, line, position, 1 for an inserter's drop: after the movement)
    put_ons: Vec<(i64, String, i64, u8)>,
    ends: Vec<(i64, String, String)>,
    last_tick: i64,
    /// For each put-on its stack's line and position in each tick from then on, one after the other
    tracks: Vec<Vec<i64>>,
}

type Row = Vec<(usize, i64)>;

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/splitter");

fn read<T: DeserializeOwned>(file: &str) -> T {
    let mut text = String::new();
    let packed = std::fs::File::open(format!("{DIR}/{file}")).unwrap_or_else(|e| panic!("{file}: {e}"));
    ruzstd::decoding::StreamingDecoder::new(packed).unwrap().read_to_string(&mut text).unwrap();
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{file}: {e}"))
}

pub(super) fn belts() -> Vec<(String, OutputBelt)> {
    copies().into_iter().map(|copy| (copy.recording.clone(), belt_of(&copy).0)).collect()
}

fn copies() -> Vec<Copy> {
    let copies: Vec<Copy> = read("core-fixture.json.zst");
    assert_eq!(copies.len(), 30, "the kept copies of the two folders with priorities");
    copies
}

fn belt_of(copy: &Copy) -> (OutputBelt, Vec<String>) {
    let graph = copy.output_lines.decoded().expect("the full graph");
    crate::build::output_belt::replay_output_lines(&graph).unwrap_or_else(|e| panic!("{}: {e}", copy.recording))
}

fn row_of(belt: &OutputBelt) -> Row {
    let mut row: Row = belt.lines.iter().enumerate().flat_map(|(l, line)| line.stacks.iter().map(move |s| (l, s.position))).collect();
    row.extend(belt.put.iter().copied());
    row.sort_unstable();
    row
}

/// The first tick in which the model's stacks are not the game's, from the build on or started with the game's stacks of tick
/// `from`. `skip`: the model is asked only where something is put on or an end changes, so it skips what it can between.
fn first_difference(copy: &Copy, recording: &Recording, from: i64, skip: bool) -> Option<i64> {
    let (mut belt, ids) = belt_of(copy);
    let index = |id: &str| ids.iter().position(|x| x == id).unwrap_or_else(|| panic!("{}: line {id}", copy.recording));
    // a recording can name lines that never hold a stack and that the layout leaves out
    let at: Vec<usize> = recording.lines.iter().map(|(id, _)| ids.iter().position(|x| x == id).unwrap_or(usize::MAX)).collect();
    let mut game: Vec<Row> = vec![vec![]; recording.last_tick as usize + 1];
    for (track, put_on) in recording.tracks.iter().zip(&recording.put_ons) {
        for (k, stack) in track.chunks(2).enumerate() {
            game[put_on.0 as usize + k].push((at[stack[0] as usize], stack[1]));
        }
    }
    game.iter_mut().for_each(|row| row.sort_unstable());
    for (t, row) in game.iter().enumerate() {
        let t = t as i64;
        let ends: Vec<_> = recording.ends.iter().filter(|e| e.0 == t).map(|e| (index(&e.1), if e.2 == "shut" { End::Shut } else { End::Loader })).collect();
        let puts = |drop: u8| recording.put_ons.iter().filter(|p| t >= from && p.0 == t && p.3 == drop).map(|p| (index(&p.1), p.2)).collect::<Vec<_>>();
        let (before, after) = if from > 0 && t == from { (vec![], row.clone()) } else { (puts(0), puts(1)) };
        if skip && ends.is_empty() && before.is_empty() && after.is_empty() && t < recording.last_tick {
            continue;
        }
        if skip && t > from {
            belt.advance_to(t);
            if row_of(&belt) != game[t as usize - 1] {
                return Some(t - 1);
            }
        }
        belt.ends.cuts = ends;
        belt.put.extend(before);
        belt.advance_to(t + 1);
        belt.put.extend(after);
        if t >= from && row_of(&belt) != *row {
            return Some(t);
        }
    }
    None
}

#[test]
fn the_model_gives_the_game_rows_of_the_splitters_with_priorities_but_for_the_named_ticks() {
    let mut wrong = vec![];
    for copy in copies() {
        let recording: Recording = read(&copy.recording);
        let mut check = |what: &str, from: i64, expected: Option<i64>| {
            let found = first_difference(&copy, &recording, from, false);
            if found != expected {
                wrong.push(format!("{} from the {what}: {found:?}, not {expected:?}", copy.recording));
            }
            // a run that skips ticks is compared where it is asked: it sees the difference in that tick or at the next question
            let skipping = first_difference(&copy, &recording, from, true);
            if skipping.is_some() != expected.is_some() || skipping < expected {
                wrong.push(format!("{} from the {what}, skipping: {skipping:?}, not {expected:?}", copy.recording));
            }
        };
        check("build", 0, copy.from_build);
        if copy.cut_by > 0 {
            check("cut", copy.cut_by, copy.from_cut);
        }
    }
    assert!(wrong.is_empty(), "{} runs:\n{}", wrong.len(), wrong.join("\n"));
}

/// The output with the priority full, thin stacks on the inputs: heads that wait for long, skipped against stepped
#[test]
fn skipping_a_waiting_head_gives_the_ticks_of_the_tick_model() {
    const TICKS: i64 = 800;
    let mut rng = Rng(0x2545_f491_4f6c_dd1d);
    let mut batches = 0;
    for (name, start) in belts() {
        for round in 0..4 {
            let mut belt = start.clone();
            if round == 3 {
                belt.record_evidence(&[]);
            }
            let splitter = belt.splitters[0].clone();
            for side in 0..2 {
                for output in splitter.outputs[side] {
                    let mut path = vec![output];
                    while let Some(next) = belt.lines[*path.last().unwrap()].feeds {
                        path.push(next);
                    }
                    let (full, last) = (side == splitter.output_priority, *path.last().unwrap());
                    if belt.lines[last].side.is_none() {
                        belt.lines[last].end = if full { End::Shut } else { End::Loader };
                    }
                    let mut place = 0;
                    for &l in path.iter().rev().filter(|_| full) {
                        while place < belt.lines[l].length {
                            belt.put.push((l, place));
                            place += GAP;
                        }
                        place -= belt.lines[l].length;
                    }
                }
            }
            if let Some(e) = belt.hands.evidence.as_mut() {
                e.put_owner = vec![None; belt.put.len()];
            }
            let mut inputs: Vec<usize> = splitter.inputs.iter().flatten().copied().collect();
            for k in 0.. {
                let Some(&l) = inputs.get(k) else { break };
                inputs.extend(belt.lines[l].ups.iter().chain(&belt.lines[l].senders));
            }
            let rare = 5 + rng.below(100);
            let mut oracle = belt.clone();
            while belt.done < TICKS {
                for &l in &inputs {
                    if rng.below(rare) == 0 {
                        let put = (l, rng.below(belt.lines[l].length));
                        for model in [&mut belt, &mut oracle] {
                            model.put.push(put);
                            if let Some(e) = model.hands.evidence.as_mut() {
                                e.put_owner.push(None);
                            }
                        }
                    }
                }
                let tick = (belt.done + 1 + rng.below(40)).min(TICKS);
                let before = super::advance::ADVANCE_BATCHES.get();
                belt.advance_to(tick);
                batches += super::advance::ADVANCE_BATCHES.get() - before;
                oracle.advance_tick_oracle(tick);
                for (l, (line, expected)) in belt.lines.iter().zip(&oracle.lines).enumerate() {
                    assert_eq!(line.stacks, expected.stacks, "{name} round {round} tick {tick} line {l}");
                    assert_eq!(belt.blocker(l), oracle.blocker(l), "{name} round {round} tick {tick} line {l}");
                }
                assert_eq!(belt.hands.evidence, oracle.hands.evidence, "{name} round {round} tick {tick}");
            }
        }
    }
    let ticks = 30 * 4 * TICKS as usize;
    assert!(batches < ticks * 3 / 4, "{batches} advances for {ticks} ticks: no ticks are skipped");
}
