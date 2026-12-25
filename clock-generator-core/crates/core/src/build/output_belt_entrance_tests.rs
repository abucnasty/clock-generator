//! A side load onto an underground entrance at the end of a run of belts, as a config's `output_belt` states it: the lines
//! of `join_of(geometry(section))` against the game's rows of `entrance-free-1` and `entrance-free-2`
//! (clock-generator/tests/game/mechanics/belt-join/recordings), as output-belt-join.test.ts has them. The replay of the
//! belt join fixtures has the lines of these copies written out one by one, so it does not read this join.
use super::*;
use std::io::Read;

const RECORDINGS: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/belt-join/recordings");

#[derive(Deserialize)]
struct Recording {
    /// Every line of the copy and its length
    lines: Vec<(String, i64)>,
    /// (tick, line, position, 0 for a script's insert, which is on its line before the movement)
    put_ons: Vec<(i64, String, i64, u8)>,
    /// For each tick, the stacks as (index into `lines`, position)
    rows: Vec<Vec<(usize, i64)>>,
}

fn recording(name: &str) -> Recording {
    let file = std::fs::File::open(format!("{RECORDINGS}/{name}.json.zst")).expect("the recording");
    let mut text = String::new();
    ruzstd::decoding::StreamingDecoder::new(file).expect("zstd").read_to_string(&mut text).expect("text");
    serde_json::from_str(&text).expect("a recording")
}

/// Five belts, the entrance with a side belt of four tiles onto it, and seven tiles more to the loader
fn belt_of_config(from: &str, onto: &str) -> (OutputBelt, Vec<String>) {
    let section: Section = serde_json::from_value(serde_json::json!({
        "side_belt": { "lane": from, "tiles": 4 },
        "stretches": [{ "points": [
            { "drop": 1, "lane": onto },
            { "tiles": 5, "side_load": [2], "lane": onto, "layout": "side-entrance" },
            { "tiles": 7, "lane_end": { "kind": "infinite" } },
        ] }],
    }))
    .expect("a section");
    let (belt, _, ids) = model_of(&join_of(&geometry(&section, 0.0).expect("a geometry")).expect("a join"), 0).expect("a model");
    (belt, ids)
}

/// Every stack in every tick, as its way (the side belt or the receiving lane) and its distance to that way's end. `receiving`
/// and `side` are the game's lines of each way, from its end back. The recording's other side belt stands at an entrance's hood
/// and never lands, so its stacks are left out.
fn assert_the_games_rows(name: &str, (from, onto): (&str, &str), receiving: &[&str], side: &[&str]) {
    let game = recording(name);
    let (mut belt, ids) = belt_of_config(from, onto);
    let sender = ids.iter().position(|id| *id == format!("side belt of copy 2 {from} lane")).expect("the side belt's lane");

    let mut distances: Vec<(&str, &str, i64)> = vec![];
    for (way, lines) in [("receiving", receiving), ("side", side)] {
        let mut distance = 0;
        for &id in lines {
            distances.push((id, way, distance));
            distance += game.lines.iter().find(|line| line.0 == id).expect("a line of the recording").1;
        }
    }
    let in_game = |id: &str, position: i64| distances.iter().find(|line| line.0 == id).map(|line| (line.1, line.2 + position));

    let mut landed = 0;
    for (t, row) in game.rows.iter().enumerate() {
        for (_, line, position, drop) in game.put_ons.iter().filter(|put| put.0 == t as i64) {
            assert_eq!(*drop, 0, "{name}: a script's insert");
            if let Some((_, distance)) = in_game(line, *position) {
                belt.put.push((sender, distance));
            }
        }
        belt.advance_to(t as i64 + 1);

        let mut theirs: Vec<(&str, i64)> = row.iter().filter_map(|&(line, position)| in_game(&game.lines[line].0, position)).collect();
        let mut ours: Vec<(&str, i64)> = vec![];
        for (k, line) in belt.lines.iter().enumerate() {
            let mut after = 0;
            let mut next = line.feeds;
            while let Some(n) = next {
                after += belt.lines[n].length;
                next = belt.lines[n].feeds;
            }
            let way = if k == sender { "side" } else { "receiving" };
            ours.extend(line.stacks.iter().map(|stack| (way, after + stack.position)));
        }
        theirs.sort_unstable();
        ours.sort_unstable();
        assert!(ours == theirs, "{name}: the first tick that differs is {t}\n game {theirs:?}\nmodel {ours:?}");
        landed = landed.max(ours.iter().filter(|stack| stack.0 == "receiving").count());
    }
    assert_eq!(game.rows.len(), 721, "{name}");
    assert!(landed > 0, "{name}: no stack landed");
}

#[test]
fn a_side_load_onto_an_entrance_after_a_run_of_belts_lands_where_the_game_has_it_from_the_right() {
    assert_the_games_rows(
        "entrance-free-1",
        ("left", "right"),
        &["12,9/2", "11,9/2", "10,9/2", "9,9/2", "5,9/4", "5,9/2", "4,9/2", "3,9/2", "2,9/2", "1,9/2", "0,9/2"],
        &["5,10/1", "5,11/1", "5,12/1", "5,13/1"],
    );
}

#[test]
fn a_side_load_onto_an_entrance_after_a_run_of_belts_lands_where_the_game_has_it_from_the_left() {
    assert_the_games_rows(
        "entrance-free-2",
        ("right", "left"),
        &["12,4/1", "11,4/1", "10,4/1", "9,4/1", "5,4/3", "5,4/1", "4,4/1", "3,4/1", "2,4/1", "1,4/1", "0,4/1"],
        &["5,3/2", "5,2/2", "5,1/2", "5,0/2"],
    );
}
