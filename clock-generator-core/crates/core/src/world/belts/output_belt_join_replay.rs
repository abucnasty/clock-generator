//! The kept copies of the belt join family (clock-generator/tests/game/mechanics/belt-join), replayed on this model tick
//! for tick against the game's rows. Each copy's fixture (written by that folder's core-fixtures.ts, zstd-compressed as
//! `<name>.json.zst`) holds its layout, its put-ons and end changes, and every stack's line and position in every tick
//! of the game's recording.
//!
//! The replay builds the `OutputBelt` from the layout as join-model.ts's constructor does, and advances it from
//! tick 0. In tick t: the end changes recorded in t are its cuts (they act from t + 1); a script's insert is put on before
//! the movement; an inserter's drop goes into `put` after it, as a drop of tick t does, and is on its line from the start
//! of t + 1 before anything moves. The row of tick t is every stack on the lines and in `put`.
use super::*;
use super::differential_tests::Rng;
use crate::contracts::output_lines::OutputLines;
use serde::Deserialize;
use std::collections::HashMap;
use std::io::Read;

#[derive(Deserialize)]
struct Line {
    id: String,
    length: i64,
    feeds: Option<String>,
    end: Option<String>,
}

#[derive(Deserialize)]
struct SideLoad {
    sender: String,
    receiver: String,
    /// join-rules.ts `SIDE_LOAD_POINT`, None where the hood shuts the lane
    point: Option<i64>,
}

#[derive(Deserialize)]
struct Sides {
    left: [String; 2],
    right: [String; 2],
}

#[derive(Deserialize)]
struct Splitter {
    inputs: Sides,
    outputs: Sides,
    input_priority: String,
    output_priority: String,
}

#[derive(Deserialize)]
struct Fixture {
    name: String,
    lines: Vec<Line>,
    side_loads: Vec<SideLoad>,
    splitters: Vec<Splitter>,
    /// (tick, line, position, "before-movement" or "after-movement")
    put_ons: Vec<(i64, String, i64, String)>,
    /// (tick, line, "shut" or "loader")
    ends: Vec<(i64, String, String)>,
    /// For each tick, the stacks as line index and position, flat, sorted by line and position
    rows: Vec<Vec<i64>>,
    /// The probe's last tick, present on the variable-length Piece 6 recordings.
    ticks: Option<usize>,
    output_lines: Option<OutputLines>,
}

const DIR: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/belt-join/core-fixtures");

fn end_of(word: &str) -> End {
    match word {
        "loader" => End::Loader,
        "shut" => End::Shut,
        other => panic!("an end {other}"),
    }
}

fn side_of(word: &str) -> usize {
    match word {
        "left" => 0,
        "right" => 1,
        other => panic!("a splitter priority {other}: the model knows left and right only"),
    }
}

/// join-model.ts's constructor and `movementOrder`: the lines in the layout's order, their ways on, and the order they move in
fn belt_of(f: &Fixture) -> OutputBelt {
    let index: HashMap<&str, usize> = f.lines.iter().enumerate().map(|(k, l)| (l.id.as_str(), k)).collect();
    let at = |id: &str| *index.get(id).unwrap_or_else(|| panic!("{}: line {id} is not in the layout", f.name));
    let mut lines: Vec<JoinLine> = f
        .lines
        .iter()
        .map(|l| JoinLine {
            length: l.length,
            feeds: l.feeds.as_deref().map(at),
            end: l.end.as_deref().map_or(End::None, end_of),
            side: None,
            splitter_input: None, cut: NO_CUT,
            ups: vec![],
            senders: vec![],
            stacks: Default::default(),
            cap: ((l.length as f64) / 64.0).ceil() as usize + 2,
        })
        .collect();
    for load in &f.side_loads {
        let sender = at(&load.sender);
        assert!(lines[sender].feeds.is_none() && lines[sender].end == End::None, "{}: sender {} has a way on", f.name, load.sender);
        match load.point {
            None => lines[sender].end = End::Shut,
            Some(point) => lines[sender].side = Some((at(&load.receiver), point)),
        }
    }
    let pair = |ids: &[String; 2]| [at(&ids[0]), at(&ids[1])];
    let splitters: Vec<JoinSplitter> = f
        .splitters
        .iter()
        .map(|s| JoinSplitter {
            inputs: [pair(&s.inputs.left), pair(&s.inputs.right)],
            outputs: [pair(&s.outputs.left), pair(&s.outputs.right)],
            input_priority: side_of(&s.input_priority),
            output_priority: side_of(&s.output_priority),
        })
        .collect();
    for (k, s) in splitters.iter().enumerate() {
        for side in 0..2 {
            for lane in 0..2 {
                lines[s.inputs[side][lane]].splitter_input = Some((k, lane));
            }
        }
    }
    for k in 0..lines.len() {
        if let Some(next) = lines[k].feeds {
            lines[next].ups.push(k);
        }
        if let Some((receiver, _)) = lines[k].side {
            lines[receiver].senders.push(k);
        }
    }
    fn visit(lines: &[JoinLine], l: usize, seen: &mut [bool], order: &mut Vec<usize>) {
        assert!(!seen[l], "line {l} is reached twice");
        seen[l] = true;
        order.push(l);
        for &up in &lines[l].ups {
            visit(lines, up, seen, order);
        }
        for &sender in &lines[l].senders {
            visit(lines, sender, seen, order);
        }
    }
    let mut seen = vec![false; lines.len()];
    let mut order = Vec::new();
    for k in 0..lines.len() {
        if lines[k].feeds.is_none() && lines[k].side.is_none() && lines[k].splitter_input.is_none() {
            visit(&lines, k, &mut seen, &mut order);
        }
    }
    // join-model.ts takes the splitters whose outputs are all reached, in rounds
    let mut waiting: Vec<&JoinSplitter> = splitters.iter().collect();
    while !waiting.is_empty() {
        let (ready, rest): (Vec<&JoinSplitter>, Vec<&JoinSplitter>) =
            waiting.into_iter().partition(|s| s.outputs.iter().flatten().all(|&l| seen[l]));
        assert!(!ready.is_empty(), "{}: a splitter's output is reached from no end", f.name);
        for s in ready {
            for side in [s.input_priority, 1 - s.input_priority] {
                for &l in &s.inputs[side] {
                    visit(&lines, l, &mut seen, &mut order);
                }
            }
        }
        waiting = rest;
    }
    assert!(seen.iter().all(|&s| s), "{}: a line is reached from no end", f.name);
    // the lines whose ends a recording shuts and opens
    let loaders = f.lines.iter().enumerate().filter(|(_, l)| l.end.is_some()).map(|(k, _)| k).collect();
    OutputBelt {
        closing: vec![], done: 0, resting: false, next_id: 1, put: vec![], put_cap: 1, order, lines, splitters, drops: vec![],
        ends: Ends { loaders, ..Ends::default() }, hands: Default::default(),
    }
}

/// The stacks of a row as `line@position`
fn named(f: &Fixture, row: &[(usize, i64)]) -> Vec<String> {
    row.iter().map(|&(l, p)| format!("{}@{p}", f.lines[l].id)).collect()
}

/// The first tick where the model's row is not the game's: the tick, the game's row and the model's, and the stacks only
/// the game has and only the model has
fn first_difference(f: &Fixture, mut belt: OutputBelt) -> Option<String> {
    let index: HashMap<&str, usize> = f.lines.iter().enumerate().map(|(k, l)| (l.id.as_str(), k)).collect();
    for (t, game) in f.rows.iter().enumerate() {
        let t = t as i64;
        belt.ends.cuts = f.ends.iter().filter(|e| e.0 == t).map(|e| (index[e.1.as_str()], end_of(&e.2))).collect();
        let puts = |time: &str| -> Vec<(usize, i64)> {
            f.put_ons.iter().filter(|p| p.0 == t && p.3 == time).map(|p| (index[p.1.as_str()], p.2)).collect()
        };
        belt.put.extend(puts("before-movement"));
        belt.advance_to(t + 1);
        for (line, position) in puts("after-movement") {
            // join-model.ts puts these on before an opening loader takes its front stacks; on a line with no end that
            // cleanup cannot reach them, so putting them on at the start of the next tick is the same
            assert_eq!(belt.lines[line].end, End::None, "{}: a drop onto line {} with an end", f.name, f.lines[line].id);
            assert!(position >= 0 && position < belt.lines[line].length, "{}: a drop at {position} is not on line {}", f.name, f.lines[line].id);
            belt.put.push((line, position));
        }
        let mut model: Vec<(usize, i64)> =
            belt.lines.iter().enumerate().flat_map(|(l, line)| line.stacks.iter().map(move |s| (l, s.position))).collect();
        model.extend(belt.put.iter().copied());
        model.sort_unstable();
        assert!(game.len() % 2 == 0, "{}: an odd row at tick {t}", f.name);
        let game: Vec<(usize, i64)> = game.chunks(2).map(|c| (c[0] as usize, c[1])).collect();
        if model != game {
            let (g, m) = (named(f, &game), named(f, &model));
            let only = |a: &[String], b: &[String]| a.iter().filter(|s| !b.contains(s)).cloned().collect::<Vec<_>>().join(" ");
            return Some(format!(
                "{} tick {t}\n  game only:  {}\n  model only: {}\n  game row:  {}\n  model row: {}",
                f.name,
                only(&g, &m),
                only(&m, &g),
                g.join(" "),
                m.join(" ")
            ));
        }
    }
    None
}

fn graph_difference(f: &Fixture) -> Option<String> {
    let graph = f.output_lines.as_ref().expect("the fixture has output_lines").decoded().expect("the full graph");
    let (belt, ids) = crate::build::output_belt::replay_output_lines(&graph).unwrap_or_else(|e| panic!("{}: {e}", f.name));
    assert_eq!(ids.iter().map(String::as_str).collect::<Vec<_>>(), f.lines.iter().map(|l| l.id.as_str()).collect::<Vec<_>>());
    first_difference(f, belt)
}

fn fixture_paths() -> Vec<std::path::PathBuf> {
    let mut files: Vec<_> = std::fs::read_dir(DIR).expect("the core fixtures").map(|e| e.unwrap().path()).collect();
    files.sort();
    assert_eq!(files.len(), 63, "all turbo fixtures in {DIR}");
    files
}

fn read_fixture(file: &std::path::Path) -> Fixture {
    assert!(file.to_string_lossy().ends_with(".json.zst"), "{} is not a .json.zst fixture", file.display());
    let mut text = String::new();
    ruzstd::decoding::StreamingDecoder::new(std::fs::File::open(file).unwrap())
        .unwrap_or_else(|e| panic!("{}: {e}", file.display()))
        .read_to_string(&mut text)
        .unwrap_or_else(|e| panic!("{}: {e}", file.display()));
    let f: Fixture = serde_json::from_str(&text).unwrap();
    assert_eq!(file.file_name().unwrap().to_str().unwrap(), format!("{}.json.zst", f.name));
    f
}

/// Random put-ons and end changes on the recorded layouts. Leave some intervals quiet
/// so the computed model can jump across multiple ticks before the next comparison.
#[test]
fn computed_movement_matches_the_tick_model_on_every_kept_layout() {
    const ROUNDS: usize = 6;
    const TICKS: i64 = 1200;
    let files = fixture_paths();
    let mut rng = Rng(0x9e37_79b9_7f4a_7c15);
    let mut queries = 0;
    for file in &files {
        let fixture = read_fixture(file);
        for round in 0..ROUNDS {
            let mut belt = belt_of(&fixture);
            let ends: Vec<_> = belt.order.iter().copied().filter(|&l| {
                let line = &belt.lines[l];
                line.feeds.is_none() && line.side.is_none() && line.splitter_input.is_none()
            }).collect();
            belt.ends.loaders = ends.clone();
            belt.ends.splits = belt.lines.iter().enumerate().map(|(l, line)| {
                let mut places: Vec<_> = (0..rng.below(4)).map(|_| GAP + rng.below(1500)).collect();
                places.sort_unstable();
                places.dedup();
                (line.splitter_input.is_none() && l % 5 != 4).then_some(places)
            }).collect();
            if round == 0 {
                belt.record_evidence(&[]);
            }
            let mut oracle = belt.clone();
            let n = belt.lines.len() as i64;
            let density = 1 + rng.below(6);
            while belt.done < TICKS {
                if !ends.is_empty() && rng.below(if round % 2 == 0 { 60 } else { 400 }) == 0 {
                    let l = ends[rng.below(ends.len() as i64) as usize];
                    let end = match rng.below(3) { 0 => End::Shut, 1 => End::Loader, _ => End::None };
                    belt.ends.cuts.push((l, end));
                    oracle.ends.cuts.push((l, end));
                }
                for _ in 0..rng.below(density + 1) {
                    let l = rng.below(n) as usize;
                    let length = belt.lines[l].length;
                    if length > 0 {
                        let put = (l, rng.below(length));
                        for model in [&mut belt, &mut oracle] {
                            model.put.push(put);
                            if let Some(e) = model.hands.evidence.as_mut() {
                                e.put_owner.push(None);
                            }
                        }
                    }
                }
                let gap = if rng.below(8) == 0 { 1 + rng.below(32) } else { 1 };
                let tick = (belt.done + gap).min(TICKS);
                belt.advance_to(tick);
                oracle.advance_tick_oracle(tick);
                queries += 1;
                for (l, (line, expected)) in belt.lines.iter().zip(&oracle.lines).enumerate() {
                    assert_eq!(line.stacks, expected.stacks, "{} round {round} tick {tick} line {l}", fixture.name);
                    assert_eq!(line.end, expected.end, "{} round {round} tick {tick} line {l}", fixture.name);
                }
                assert_eq!(belt.ends.pending, oracle.ends.pending, "{} round {round} tick {tick}", fixture.name);
                assert_eq!(belt.next_id, oracle.next_id, "{} round {round} tick {tick}", fixture.name);
                assert_eq!(belt.hands.evidence, oracle.hands.evidence, "{} round {round} tick {tick}", fixture.name);
            }
        }
    }
    eprintln!("{} layouts, {} ticks, {queries} queries", files.len(), files.len() * ROUNDS * TICKS as usize);
}

/// Every kept copy, every tick: the model's stacks are the game's, line and position.
#[test]
fn the_model_gives_the_game_rows_of_every_kept_belt_join_copy() {
    const GRAPH_COPIES: [&str; 6] = [
        "pck-lane-change-120-north",
        "pck-lane-change-120-south",
        "pck-lone-exit-curved",
        "pck-lone-exit-empty",
        "pck-r085-loader-void-full",
        "pck-shared-buffer-14-9-3-busy",
    ];
    let files = fixture_paths();
    let mut legacy = 0;
    let mut graph_copies = vec![];
    let mut differences = vec![];
    for file in &files {
        let f = read_fixture(file);
        let ticks = if f.name.starts_with("pck-") { f.ticks.expect("the fixture's last tick") } else {
            legacy += 1;
            720
        };
        assert_eq!(f.rows.len(), ticks + 1, "{}: ticks 0 to {ticks}", f.name);
        assert!(!f.put_ons.is_empty(), "{}: no put-ons", f.name);
        if let Some(difference) = first_difference(&f, belt_of(&f)) {
            differences.push(difference);
        }
        if f.output_lines.is_some() {
            graph_copies.push(f.name.clone());
            if let Some(difference) = graph_difference(&f) {
                differences.push(format!("output_lines: {difference}"));
            }
        }
    }
    assert_eq!(legacy, 41, "the original kept copies' fixtures in {DIR}");
    assert_eq!(graph_copies, GRAPH_COPIES, "fixtures replayed through output_lines");
    assert!(differences.is_empty(), "{} divergences across {} copies:\n{}", differences.len(), files.len(), differences.join("\n"));
}

#[test]
fn output_lines_replays_an_inner_curve_upstream_lane_change() {
    use serde_json::json;

    let mut fixture: Fixture = serde_json::from_value(json!({
        "name": "synthetic-lane-change",
        "lines": [
            {"id": "send", "length": 106},
            {"id": "receive", "length": 256, "feeds": "loader"},
            {"id": "loader", "length": 128, "end": "loader"}
        ],
        "side_loads": [{"sender": "send", "receiver": "receive", "point": 188}],
        "splitters": [],
        "put_ons": [[0, "send", 7, "after-movement"]],
        "ends": [],
        "rows": [[0, 7], [1, 163], [1, 131]],
        "output_lines": {
            "copies": 1, "fallbacks": [], "splitters": [], "drops": [], "terminal_lanes": [],
            "lines": [
                {"id": "send", "length": 106},
                {"id": "receive", "length": 256, "feeds": "loader"},
                {"id": "loader", "length": 128, "end": "loader"}
            ],
            "side_loads": [{"sender": "send", "receiver": "receive", "side": "upstream", "onto": "belt"}]
        }
    })).unwrap();
    assert_eq!(graph_difference(&fixture), None);
    fixture.output_lines.as_mut().unwrap().side_loads.as_mut().unwrap()[0].side = crate::contracts::output_lines::SideLoadSide::Downstream;
    assert!(graph_difference(&fixture).unwrap().starts_with("synthetic-lane-change tick 1"));
}
