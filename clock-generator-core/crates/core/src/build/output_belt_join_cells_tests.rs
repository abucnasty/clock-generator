//! The hands of the game's runs `joins-turbo` and `close-turbo` (clock-generator/tests/game/mechanics/belt-drop-timing: a bend that runs
//! onto another belt from the side, and straight lines that stop) against the core's: its output belt, its inserter and the script's puts,
//! from the first put to the last tick logged. The cells come from cases.ts (join-cells.ts there) and hold nothing of a recording.
//! Ticks count from the fill of the game's chest; a place counts from the end of its line.
use super::*;
use crate::output_belt::{GAP, STEP};
use serde::de::DeserializeOwned;
use std::collections::{BTreeMap, HashMap};

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/belt-drop-timing");
/// The script's clock starts here, before its first put
const START: i64 = -40;
/// The first tick logged, and how far from the drop spot a recording keeps the stacks of its lane (lane.ts)
const LOGGED_FROM: i64 = -2;
const KEPT_AROUND: i64 = 128;

/// Cells in which a hand differs from the game's, each with the first tick that does
const KNOWN_DIFFERENCES: &[(&str, i64)] = &[];

#[derive(Deserialize)]
struct Emptied {
    before: i64,
    ticks: Vec<i64>,
}

#[derive(Deserialize)]
struct Cell {
    run: String,
    name: String,
    go: i64,
    ticks: i64,
    config: Value,
    slots: Vec<i64>,
    puts: Vec<(i64, String, i64)>,
    emptied: Emptied,
    taken: Vec<(i64, usize)>,
}

#[derive(Deserialize)]
struct Recording {
    scenarios: HashMap<String, Scenario>,
}

#[derive(Deserialize)]
struct Scenario {
    hands: Vec<Hand>,
    lane: KeptLane,
}

/// As recording.ts `KeptLane`: every stack that came near the drop spot, a row of the item, the first tick, the place in it, then again and
/// again a number of ticks and the way in each. A place counts from the start of the line with the drop spot
#[derive(Deserialize)]
struct KeptLane {
    length: i64,
    stacks: Vec<Vec<i64>>,
}

/// As recording.ts `TrimmedHand`: a drop is its tick, slot, line, place and count, and whether it is on a belt
#[derive(Deserialize, Clone, Debug, PartialEq)]
struct Hand {
    pickup: i64,
    held: i64,
    drops: Vec<(i64, i64, i64, i64, i64, i64)>,
}

fn read<T: DeserializeOwned>(file: &str) -> T {
    let file = std::fs::File::open(format!("{DIR}/{file}.json.zst")).expect("the file");
    serde_json::from_reader(std::io::BufReader::new(ruzstd::decoding::StreamingDecoder::new(file).expect("zstd"))).expect("JSON")
}

/// A line's place on its lane: the lane's last line, and the distances of the line's two ends from the lane's end
struct Way {
    last: usize,
    start: i64,
    end: i64,
}

struct Lanes<'a> {
    belt: &'a mut OutputBelt,
    ways: &'a [Way],
    /// The last line of the receiving lane, until a stack has stood on that lane
    unused: Option<usize>,
}

impl Lanes<'_> {
    /// The stacks of a lane by their distance from its end, those put down in this tick too
    fn stacks(&self, last: usize) -> Vec<i64> {
        let on_lines = (0..self.ways.len()).flat_map(|l| self.belt.recorded_stacks(l).map(move |s| (l, s.position)));
        let put = self.belt.put.iter().map(|&p| self.belt.recorded_put(p));
        let mut found: Vec<i64> = on_lines.chain(put).filter(|&(l, _)| self.ways[l].last == last).map(|(l, at)| self.ways[l].start + at).collect();
        found.sort_unstable();
        found
    }

    /// A stack of the script, by lane.ts `landingOnOneLine`: a step past the place it asks for, or a gap behind every stack at or past that
    /// place or the landing found so far. A gap or more behind the place it finds no room. Two rules more, both read from the recordings:
    /// - A landing before the start of the lane is at its start, however near the stack ahead stands.
    /// - Beside a receiving lane on which no stack has stood yet, one that would leave in the next tick is refused while another stands less
    ///   than a gap behind it (README.md, "Dropping near the lane end").
    fn put(&mut self, line: usize, place: i64) {
        let last = self.ways[line].last;
        let asked = self.ways[line].start + place;
        let stacks = self.stacks(last);
        let mut landing = asked - STEP;
        for &at in &stacks {
            if at <= asked || at <= landing {
                landing = landing.max(at + GAP);
            }
        }
        let near = || stacks.iter().any(|&at| at > landing && at < landing + GAP);
        if landing >= asked + GAP || (self.unused.is_some_and(|receiving| receiving != last) && landing < STEP && near()) {
            return;
        }
        let on = |way: &Way| way.last == last;
        landing = landing.min(self.ways.iter().filter(|&way| on(way)).map(|way| way.end).max().unwrap() - 1);
        let stack = if self.belt.ends.sections.is_empty() {
            let l = self.ways.iter().position(|way| on(way) && (way.start..way.end).contains(&landing)).expect("a landing on the lane");
            (l, landing - self.ways[l].start)
        } else {
            (last, landing)
        };
        self.belt.put.push(stack);
    }

    /// Takes the `count` stacks of a lane that are nearest to its end, but none put down in this tick
    fn take(&mut self, last: usize, count: usize) {
        for _ in 0..count {
            let on_lines = (0..self.ways.len()).filter(|&l| self.ways[l].last == last && !self.belt.lines[l].stacks.is_empty());
            let Some(l) = on_lines.min_by_key(|&l| self.ways[l].start) else { return };
            self.belt.lines[l].stacks = self.belt.lines[l].stacks.iter().skip(1).collect();
            self.belt.resting = false;
        }
    }

    /// Empties the last belt of a lane
    fn empty(&mut self, last: usize) {
        self.belt.put.retain(|&(l, position)| l != last || position >= STRAIGHT_TILE);
        self.belt.lines[last].stacks = self.belt.lines[last].stacks.iter().filter(|s| s.position >= STRAIGHT_TILE).collect();
        self.belt.resting = false;
    }
}

struct Ran {
    hands: Vec<Hand>,
    /// Whether the split places of the lane with the drop are known
    known: bool,
    /// In each tick logged, the stacks near the drop spot by their distance from the end of the line with it. Only of a belt that is stepped
    near: BTreeMap<i64, Vec<i64>>,
}

/// The core's run of a cell. `stepped`: the belt moves in every tick, line by line. Otherwise as in a run: its lines joined to paths,
/// and moved only up to a tick in which the hand or the script asks for it
fn run(cell: &Cell, stepped: bool) -> Ran {
    let data = serde_json::from_str(include_str!("../../../../../clock-generator/resources/data-filtered.json")).unwrap();
    let config = crate::config::config_of_value(cell.config.clone()).expect("a config");
    let (mut world, mut labels) = crate::config::world_of(&crate::config::build_of(&config, &data).unwrap(), &data, &crate::config::RadiusTable::builtin(), false).unwrap();
    // the install takes belts with stacks of 4 only; the hand keeps the cell's own belt stack
    let mut of_four = cell.config.clone();
    for lane in of_four["belts"][0]["lanes"].as_array_mut().unwrap() {
        lane["stack_size"] = 4.into();
    }
    world.tick = START;
    let ids = install_one_copy(&mut world, &mut labels, &crate::config::config_of_value(of_four).unwrap()).unwrap().installed.expect("the lines install").ids;
    world.tick = 0;

    let belt = world.belts.output_belt.as_mut().unwrap();
    belt.hands.evidence = None;
    let ways: Vec<Way> = (0..ids.len()).map(|line| {
        let (mut last, mut start) = (line, 0);
        while let Some(next) = belt.lines[last].feeds {
            start += belt.lines[next].length;
            last = next;
        }
        Way { last, start, end: start + belt.lines[line].length }
    }).collect();
    let line_of = |id: &str| ids.iter().position(|i| i == id).expect("a line of the cell");
    let end = line_of(cell.config["output_lines"]["terminal_lanes"][0]["line"].as_str().unwrap());
    let known = belt.ends.splits.get(ways[belt.drops[0].1].last).is_some_and(Option::is_some);
    if !stepped {
        belt.join_paths();
        assert!(!belt.ends.sections.is_empty(), "{}: the paths join", cell.name);
    }

    let held = |world: &World| world.inserters[0].held.map_or(0, |(_, count)| count as i64);
    let mut hands: Vec<Hand> = vec![];
    let mut unused = Some(end);
    let (_, drop_line, spot) = world.belts.output_belt.as_ref().unwrap().drops[0];
    let mut near = BTreeMap::new();
    for tick in START + 1..=cell.ticks {
        if tick > 0 {
            let before = held(&world);
            world.run_tick().unwrap();
            let after = held(&world);
            if after > before {
                hands.push(Hand { pickup: tick, held: after, drops: vec![] });
            } else if after < before {
                let belt = world.belts.output_belt.as_ref().unwrap();
                let (l, position) = belt.recorded_put(*belt.put.last().expect("a stack put down"));
                let (piece, line) = ids[l].split_once('/').unwrap();
                let piece: usize = piece.parse().unwrap();
                hands.last_mut().unwrap().drops.push((tick, cell.slots[piece - 1], line.parse().unwrap(), position, before - after, 1));
            }
        }
        let belt = world.belts.output_belt.as_mut().unwrap();
        let empties = tick < cell.emptied.before || cell.emptied.ticks.contains(&tick);
        let taken = cell.taken.iter().find(|t| t.0 == tick);
        if stepped || empties || taken.is_some() || cell.puts.iter().any(|p| p.0 == tick) {
            belt.advance_to(tick);
        }
        let mut lanes = Lanes { belt, ways: &ways, unused };
        if !lanes.stacks(end).is_empty() {
            lanes.unused = None;
        }
        for (_, line, place) in cell.puts.iter().filter(|p| p.0 == tick) {
            lanes.put(line_of(line), *place);
        }
        unused = lanes.unused;
        if let Some(&(_, count)) = taken {
            lanes.take(end, count);
        }
        if stepped && tick >= LOGGED_FROM {
            let way = &ways[drop_line];
            let places: Vec<i64> = lanes.stacks(way.last).into_iter().map(|at| at - way.start).filter(|at| (at - spot).abs() <= KEPT_AROUND).collect();
            if !places.is_empty() {
                near.insert(tick, places);
            }
        }
        if empties {
            lanes.empty(end);
        }
    }
    Ran { hands, known, near }
}

/// The first tick in which two lists of hands differ, with what each has in it
fn first_difference(game: &[Hand], core: &[Hand]) -> Option<(i64, String)> {
    let events = |hands: &[Hand]| -> Vec<(i64, String)> {
        hands.iter().flat_map(|h| {
            std::iter::once((h.pickup, format!("picks up {}", h.held)))
                .chain(h.drops.iter().map(|&(tick, slot, line, position, count, on_belt)| {
                    (tick, format!("puts {count} at {position} on slot {slot}, line {line}, {}", if on_belt == 1 { "on a belt" } else { "not on a belt" }))
                }))
        }).collect()
    };
    let (game, core) = (events(game), events(core));
    let at = (0..game.len().max(core.len())).find(|&k| game.get(k) != core.get(k))?;
    let tick = [&game, &core].iter().filter_map(|e| e.get(at)).map(|e| e.0).min()?;
    let text = |e: Option<&(i64, String)>| e.map_or("nothing more".to_string(), |(tick, what)| format!("{what} in tick {tick}"));
    Some((tick, format!("tick {tick}: the game {}, the core {}", text(game.get(at)), text(core.get(at)))))
}

/// The game's hands of a cell, with ticks from the fill
fn recorded(recording: &Recording, cell: &Cell) -> Vec<Hand> {
    let hands = &recording.scenarios[&cell.name].hands;
    hands.iter().map(|h| Hand {
        pickup: h.pickup - cell.go,
        held: h.held,
        drops: h.drops.iter().map(|d| (d.0 - cell.go, d.1, d.2, d.3, d.4, d.5)).collect(),
    }).collect()
}

/// The game's stacks near the drop spot, as `Ran::near` has them
fn recorded_near(recording: &Recording, cell: &Cell) -> BTreeMap<i64, Vec<i64>> {
    let lane = &recording.scenarios[&cell.name].lane;
    let mut near: BTreeMap<i64, Vec<i64>> = BTreeMap::new();
    for stack in &lane.stacks {
        let (mut tick, mut at) = (stack[1] - cell.go, lane.length - stack[2]);
        near.entry(tick).or_default().push(at);
        for moves in stack[3..].chunks_exact(2) {
            for _ in 0..moves[0] {
                tick += 1;
                at -= moves[1];
                near.entry(tick).or_default().push(at);
            }
        }
    }
    near.values_mut().for_each(|places| places.sort_unstable());
    near
}

/// Of a recording: its cells, those of them without a hand, which prove nothing about hands, its hands and their stacks
type Counts = (usize, usize, usize, usize);

#[test]
fn the_core_makes_every_recorded_hand_at_a_side_loading_bend_and_on_a_line_that_stops() {
    let cells: Vec<Cell> = read("join-cells");
    let (mut differences, mut texts): (Vec<(&str, i64)>, Vec<String>) = (vec![], vec![]);
    // the cells whose stacks near the drop spot are not the game's, and the first tick
    let mut elsewhere: Vec<(&str, i64)> = vec![];
    // the lanes with the drop whose split places the core knows, and does not
    let mut lanes = (0, 0);
    let expected: [(&str, Counts); 2] = [("joins-turbo", (45, 0, 1015, 4135)), ("close-turbo", (37, 8, 794, 2534))];
    for (name, expected) in expected {
        let recording: Recording = read(&format!("recordings/{name}"));
        let cells: Vec<&Cell> = cells.iter().filter(|c| c.run == name).collect();
        assert_eq!(cells.len(), recording.scenarios.len(), "{name}: every cell of the recording");
        let (mut counts, mut wrong): (Counts, usize) = ((0, 0, 0, 0), 0);
        for cell in cells {
            let game = recorded(&recording, cell);
            let Ran { hands: core, known, near } = run(cell, true);
            assert_eq!(run(cell, false).hands, core, "{}: the same hands when the belt skips ticks", cell.name);
            if let Some((tick, what)) = first_difference(&game, &core) {
                differences.push((&cell.name, tick));
                texts.push(format!("{name}, {}, {what}", cell.name));
            }
            // the script's puts too stand where the game's do, also in a cell without a hand
            let lane = recorded_near(&recording, cell);
            if let Some(tick) = (LOGGED_FROM..=cell.ticks).find(|tick| near.get(tick) != lane.get(tick)) {
                elsewhere.push((&cell.name, tick));
            }
            wrong += (0..game.len().max(core.len())).filter(|&k| game.get(k) != core.get(k)).count();
            counts.0 += 1;
            counts.1 += usize::from(game.is_empty());
            counts.2 += game.len();
            counts.3 += game.iter().map(|h| h.drops.len()).sum::<usize>();
            if known { lanes.0 += 1 } else { lanes.1 += 1 }
        }
        assert_eq!(counts, expected, "{name}");
        texts.push(format!("{name}: {wrong} hands differ"));
    }
    assert_eq!(differences, KNOWN_DIFFERENCES, "the cells with a hand that differs, and the first tick:\n{}", texts.join("\n"));
    assert_eq!(elsewhere, [], "the cells whose stacks near the drop spot are not the game's, and the first tick");
    assert_eq!(lanes, (82, 0), "lanes with the drop whose split places are known and not known");
}
