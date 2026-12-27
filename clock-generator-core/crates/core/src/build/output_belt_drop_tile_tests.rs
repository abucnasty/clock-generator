//! Drops onto a belt curve and in line onto a straight belt, from a section written by hand (`drop_tile`): the ticks and places of a hand
//! on an empty lane against the recordings of clock-generator/tests/game/mechanics/belt-drop-timing, and the lines and drops of the sections
//! in `drop-tile-forms.json`, which the TypeScript's test (`drop-tile-forms.test.ts`) reads too. A place counts from the downstream end of
//! the lane of the drop tile.
use super::*;
use serde_json::json;
use std::collections::HashMap;

const RECORDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/belt-drop-timing/recordings");
const FORMS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/src/entities/belt/join/fixtures/drop-tile-forms.json");

#[derive(Deserialize)]
struct Recording {
    scenarios: HashMap<String, Scenario>,
}

#[derive(Deserialize)]
struct Scenario {
    hands: Vec<Hand>,
}

/// As recording.ts `TrimmedHand`: a drop is its tick, slot, line, place from the downstream end of the lane, count, and whether it is on a belt
#[derive(Deserialize)]
struct Hand {
    drops: Vec<(i64, i64, i64, i64, i64, i64)>,
}

/// The first four stacks of the first hand of a scenario: the tick after the first stack, and the place
fn recorded(run: &str, scenario: &str) -> Vec<(i64, i64)> {
    let file = std::fs::File::open(format!("{RECORDINGS}/{run}.json.zst")).expect("the recording");
    let recording: Recording = serde_json::from_reader(std::io::BufReader::new(ruzstd::decoding::StreamingDecoder::new(file).expect("zstd"))).expect("JSON");
    let drops = &recording.scenarios[scenario].hands[0].drops;
    drops.iter().take(4).map(|d| (d.0 - drops[0].0, d.3)).collect()
}

/// A section written by hand, its run, and a hand of number 1 of four stacks of 4 on the empty lane from tick 1: the tick of each stack after
/// the first, and its place. `after` is the length of the drop's line after the drop tile: the rest of a side belt
fn a_hand(section: Value, after: i64) -> Vec<(i64, i64)> {
    let section: Section = serde_json::from_value(section).expect("a section");
    let mut belt = model_of(&join_of(&geometry(&section, 0.0).expect("a geometry")).expect("a join"), 0).expect("a model").0;
    for number in belt.drops.iter().map(|drop| drop.0).collect::<Vec<_>>() {
        belt.hands.add_drop(number as usize, 1);
    }
    let way_on = |belt: &OutputBelt, line: usize| -> i64 { std::iter::successors(belt.lines[line].feeds, |&l| belt.lines[l].feeds).map(|l| belt.lines[l].length).sum() };
    let &(_, drop_line, _) = belt.drops.iter().find(|drop| drop.0 == 1).expect("the drop");
    let tile_end = way_on(&belt, drop_line) + after;
    let mut stacks: Vec<(i64, i64)> = vec![];
    for tick in 1..=40 {
        if stacks.len() == 4 {
            break;
        }
        if belt.try_place_held(1, 1, tick, 4.0 * (4 - stacks.len()) as f64, 4.0) {
            let &(line, position) = belt.put.last().expect("a put");
            stacks.push((tick, way_on(&belt, line) + position - tile_end));
        }
    }
    let first = stacks.first().map_or(0, |s| s.0);
    stacks.into_iter().map(|(tick, place)| (tick - first, place)).collect()
}

fn on_a_stretch(drop_tile: Value, lane: &str, middle: bool) -> Value {
    let drop = json!({ "drop": 1, "lane": lane, "drop_tile": drop_tile });
    let points = if middle {
        let mut drop = drop;
        drop["tiles"] = 3.into();
        vec![json!({ "drop": 2, "lane": lane }), drop, json!({ "tiles": 4, "lane_end": { "kind": "infinite" } })]
    } else {
        vec![drop, json!({ "tiles": 4, "lane_end": { "kind": "infinite" } })]
    };
    json!({ "stretches": [{ "points": points }] })
}

/// A side belt of `tiles` whose drop tile is a curve, the rest straight, in `side_belt` or in an entry of `side_belts`. The recordings are of
/// a curve that flows on; a side belt of one tile is a curve that side-loads, as in `joins-turbo`
fn on_a_side_belt(curve: &str, lane: &str, tiles: i64, entry: bool) -> Value {
    let side_belt = json!({ "lane": lane, "tiles": tiles, "drop_tile": { "curve": curve } });
    let stretch = json!({ "points": [{ "side_load": [1], "lane": "right", "layout": "side-straight" }, { "tiles": 4, "lane_end": { "kind": "infinite" } }] });
    if entry {
        let mut entry = side_belt;
        entry["outputs"] = json!([1]);
        json!({ "side_belts": [entry], "stretches": [stretch] })
    } else {
        json!({ "side_belt": side_belt, "stretches": [stretch] })
    }
}

/// A stretch whose last tile takes the drop and that then side-loads onto another stretch
fn on_a_stretch_that_side_loads(drop_tile: Value, lane: &str, middle: bool) -> Value {
    let mut section = on_a_stretch(drop_tile, lane, middle);
    let points = section["stretches"][0]["points"].as_array_mut().expect("points");
    *points.last_mut().expect("a point") = json!({ "tiles": 1 });
    let receiver = json!({ "points": [{ "side_load": { "stretch": 1 }, "lane": "right", "layout": "side-straight" }, { "tiles": 4, "lane_end": { "kind": "infinite" } }] });
    section["stretches"].as_array_mut().expect("stretches").push(receiver);
    section
}

#[test]
fn a_hand_onto_a_curve_or_in_line_onto_a_straight_belt_lands_at_the_recorded_ticks_and_places() {
    let inner = recorded("bends-turbo", "bend-right-beside-empty-late");
    let outer = recorded("lanes-turbo", "bend-right-over-empty-late");
    let upstream = recorded("stack-4", "back-east-legendary-stack-empty");
    let downstream = recorded("stack-4", "front-east-legendary-stack-empty");
    assert_eq!([&inner, &outer, &upstream, &downstream], [
        &vec![(0, 21), (1, 53), (2, 85), (4, 85)], &vec![(0, 115), (1, 147), (2, 179), (4, 179)],
        &vec![(0, 45), (1, 77), (2, 109), (4, 109)], &vec![(0, 147), (1, 179), (2, 211), (4, 211)],
    ], "the recordings");
    let inner_before_a_side_load = recorded("joins-turbo", "bend-right-beside-onto-along-none-stops");
    let outer_before_a_side_load = recorded("joins-turbo", "bend-right-over-onto-along-none-stops");
    assert_eq!(inner_before_a_side_load, [(0, 21), (1, 21), (2, 21), (3, 21)], "the recording");
    assert_eq!(outer_before_a_side_load, outer, "the recording");
    let curve = |turn: &str| json!({ "curve": turn });
    let in_line = |inserter: &str| json!({ "belt": "straight", "inserter": inserter });
    let cases: Vec<(&str, Value, i64, &Vec<(i64, i64)>)> = vec![
        ("a left curve first on a stretch, its inner lane", on_a_stretch(curve("left"), "left", false), 0, &inner),
        ("a right curve in the middle of a stretch, its inner lane", on_a_stretch(curve("right"), "right", true), 0, &inner),
        ("a left curve first on a stretch, its outer lane", on_a_stretch(curve("left"), "right", false), 0, &outer),
        ("a right curve in the middle of a stretch, its outer lane", on_a_stretch(curve("right"), "left", true), 0, &outer),
        ("a side belt of three tiles from a right curve, its inner lane (side_belt)", on_a_side_belt("right", "right", 3, false), 512, &inner),
        ("a side belt of two tiles from a left curve, its inner lane (side_belts)", on_a_side_belt("left", "left", 2, true), 256, &inner),
        ("a side belt of two tiles from a right curve, its outer lane (side_belt)", on_a_side_belt("right", "left", 2, false), 256, &outer),
        ("a side belt of two tiles from a left curve, its outer lane (side_belts)", on_a_side_belt("left", "right", 2, true), 256, &outer),
        ("a side belt of one tile, a right curve that side-loads, its inner lane (side_belt)", on_a_side_belt("right", "right", 1, false), 0, &inner_before_a_side_load),
        ("a side belt of one tile, a right curve that side-loads, its outer lane (side_belts)", on_a_side_belt("right", "left", 1, true), 0, &outer_before_a_side_load),
        ("a stretch of a right curve that side-loads, its inner lane", on_a_stretch_that_side_loads(curve("right"), "right", false), 0, &inner_before_a_side_load),
        ("a stretch that side-loads from a left curve after another drop, its inner lane", on_a_stretch_that_side_loads(curve("left"), "left", true), 0, &inner_before_a_side_load),
        ("a stretch of a right curve that side-loads, its outer lane", on_a_stretch_that_side_loads(curve("right"), "left", false), 0, &outer_before_a_side_load),
        ("in line from upstream, first on a stretch", on_a_stretch(in_line("upstream"), "right", false), 0, &upstream),
        ("in line from upstream, in the middle of a stretch", on_a_stretch(in_line("upstream"), "left", true), 0, &upstream),
        ("in line from downstream, first on a stretch", on_a_stretch(in_line("downstream"), "left", false), 0, &downstream),
        ("in line from downstream, in the middle of a stretch", on_a_stretch(in_line("downstream"), "right", true), 0, &downstream),
    ];
    for (name, section, after, game) in cases {
        let core = a_hand(section, after);
        if let Some(k) = (0..4).find(|&k| core.get(k) != game.get(k)) {
            panic!("{name}: stack {}: the game {:?}, the core {:?} (tick after the first stack, place)", k + 1, game.get(k), core.get(k));
        }
    }
}

#[derive(Deserialize)]
struct FormCase {
    name: String,
    copy_spacing: f64,
    output_belt: Value,
    lines: Vec<Value>,
    drops: Vec<Value>,
}

#[test]
fn the_lines_and_drops_of_a_drop_tile_section_are_those_of_the_shared_file() {
    #[derive(Deserialize)]
    struct Forms {
        cases: Vec<FormCase>,
    }
    let forms: Forms = serde_json::from_str(&std::fs::read_to_string(FORMS).expect("the forms")).expect("JSON");
    assert_eq!(forms.cases.len(), 21);
    for case in forms.cases {
        let section: Section = serde_json::from_value(case.output_belt).unwrap_or_else(|e| panic!("{}: {e}", case.name));
        let join = join_of(&geometry(&section, case.copy_spacing).expect("a geometry")).expect("a join");
        let lines: Vec<Value> = join.lines.iter().map(|l| {
            let mut line = json!({ "id": l.id, "length": l.length });
            if let Some(feeds) = &l.feeds {
                line["feeds"] = json!(feeds);
            }
            line
        }).collect();
        let mut drops = join.drops.clone();
        drops.sort_by_key(|d| d.0);
        let drops: Vec<Value> = drops.iter().map(|(number, line, spot)| json!({ "number": number, "line": line, "spot": spot })).collect();
        assert_eq!(lines, case.lines, "{}: the lines", case.name);
        assert_eq!(drops, case.drops, "{}: the drops", case.name);
        model_of(&join, 0).unwrap_or_else(|e| panic!("{}: {e}", case.name));
    }
}
