use super::*;
use crate::output_belt::{JoinStack, OutputBelt, NO_CUT};

/// The length of a belt; `Piece::B` is the word for it
const BELTS: i64 = BELT;

fn line(length: i64, feeds: Option<usize>, end: End) -> JoinLine {
    JoinLine { length, feeds, end, side: None, splitter_input: None, cut: NO_CUT, ups: vec![], senders: vec![], stacks: Default::default(), cap: 16 }
}

/// A lane by its lines along the travel, with what `Layout` borrows. The senders of its side loads and the receiving belt stand behind its lines
struct Lane {
    lines: Vec<JoinLine>,
    ids: Vec<String>,
    drops: Vec<(i64, usize, i64)>,
    entrances: Vec<(usize, EntranceEnd)>,
    last: usize,
}

impl Lane {
    fn new(lines: Vec<(String, i64)>, ends: &str, drops: &[(usize, i64)], side_loads: &[usize], entrances: &[usize]) -> Self {
        let last = lines.len() - 1;
        let (mut ids, lengths): (Vec<_>, Vec<_>) = lines.into_iter().unzip();
        let mut lines: Vec<_> = lengths.iter().enumerate().map(|(l, &length)| {
            let mut line = line(length, (l < last).then_some(l + 1), End::None);
            line.ups = l.checked_sub(1).into_iter().collect();
            line
        }).collect();
        for &l in side_loads {
            let sender = lines.len();
            lines[l].senders.push(sender);
            lines.push(JoinLine { side: Some((l, if entrances.contains(&l) { ENTRANCE_POINT } else { 67 })), ..line(BELTS, None, End::None) });
            ids.push(format!("side {l}"));
        }
        let receiver = lines.len();
        lines.push(line(BELTS, None, End::Shut));
        ids.push("receiver".into());
        match ends {
            "loader" => lines[last].end = End::Loader,
            "dead" => lines[last].end = End::Shut,
            _ => {
                lines[last].side = Some((receiver, 67));
                lines[receiver].senders.push(last);
            }
        }
        Lane { lines, ids, drops: drops.iter().enumerate().map(|(at, &(l, spot))| (at as i64 + 1, l, spot)).collect(), entrances: vec![], last }
    }

    /// A lane in the words of split-places.ts, a touched piece with "+d" for a drop, "+s" for a side load or "+sd" for both. "long" is a line of
    /// two belts. `import`: the ids have the form of the import's
    fn of(text: &str, import: bool) -> Self {
        let words: Vec<(&str, &str)> = text.split(' ').map(|word| word.split_once('+').unwrap_or((word, ""))).collect();
        let ends = match words.last().expect("a word").0 { "loader" => "loader", "side" => "side", _ => "dead" };
        let pieces = if ends == "side" { &words[..words.len() - 1] } else { &words[..] };
        let is_entrance = |word: &str| word.starts_with('i') && word != "in";
        let lines: Vec<_> = pieces.iter().enumerate().map(|(at, &(word, _))| {
            let tunnel = word.strip_prefix('t').map(|free| (free.parse::<i64>().expect("free tiles") + 1) * BELTS);
            let length = tunnel.unwrap_or(match word { "b" => BELTS, "in" => 106, "out" => 295, "long" => 2 * BELTS, _ => 128 });
            let (piece, index) = if tunnel.is_some() { (at, 3) } else { (at + 1, 1) };
            (if import { format!("{piece}/{index}") } else { format!("line {piece} {index}") }, length)
        }).collect();
        let touched = |by: char| pieces.iter().enumerate().filter(move |(_, piece)| piece.1.contains(by)).map(|(at, _)| at);
        let drops: Vec<_> = touched('d').map(|at| (at, if is_entrance(pieces[at].0) { 0 } else if lines[at].1 == 128 { 127 } else { lines[at].1 / 2 })).collect();
        let entrances: Vec<_> = (0..pieces.len()).filter(|&at| is_entrance(pieces[at].0)).collect();
        Lane::new(lines, ends, &drops, &touched('s').collect::<Vec<_>>(), &entrances)
    }

    fn splits(&self) -> Option<Vec<i64>> {
        Layout { lines: &self.lines, ids: &self.ids, drops: &self.drops, entrances: &self.entrances }.split_places(self.last)
    }
}

fn splits(text: &str) -> Option<Vec<i64>> {
    Lane::of(text, true).splits()
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct RecordedLane {
    name: String,
    /// The ids and lengths along the travel
    lines: Vec<(String, i64)>,
    ends: String,
    /// The index of the line and the spot on it
    drops: Vec<(usize, i64)>,
    side_loads: Vec<usize>,
    entrances: Vec<usize>,
    /// From the lane's end, the nearest first
    splits: Vec<i64>,
}

/// The lanes and the game's places of clock-generator/tests/game/mechanics/splitter/split-places.test.ts, which writes the file from the
/// recording
#[test]
fn every_recorded_lane_is_split_where_the_game_splits_it() {
    const FILE: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../../clock-generator/tests/game/mechanics/splitter/split-places.json"));
    let recorded: Vec<RecordedLane> = serde_json::from_str(FILE).expect("the lanes");
    assert_eq!(recorded.len(), 60);
    for it in recorded {
        assert_eq!(Lane::new(it.lines, &it.ends, &it.drops, &it.side_loads, &it.entrances).splits(), Some(it.splits), "{}", it.name);
    }
}

/// tunnels-turbo, as cut-places.test.ts has its places
#[test]
fn a_second_drop_one_or_four_belts_before_an_entrance_with_1_free_tile_has_the_recorded_places() {
    assert_eq!(splits("b b b b b+d i1+d t1 o b b b b"), Some(vec![1152]));
    assert_eq!(splits("b b+d b b b i1+d t1 o b b b b"), Some(vec![1024, 2048]));
}

/// Decisions, not recordings: the lanes of split-places.test.ts, in its order
#[test]
fn a_lane_with_a_shape_that_no_list_has_is_not_known() {
    let belts = |count: usize| vec!["b"; count].join(" ");
    for text in [
        "b b+d b b in b b", "b+d in in b b", "b+d i2 t2 o b b", "b+s i3 t3 o b b", "i7+d t7 o b b", "i5+s t5 o b b", "b+d b in loader",
        "b b b b+d b i1+d t1 o b b b b", "b b b+d b b i1+d t1 o b b b b", "b i2+sd t2 o b b", "b+d i3+sd t3 o b b", "i2 t2 o+sd b b b",
        "b+d b b b b+d in in b b", &format!("b+d b b {}", belts(54)), &format!("{} b+d b b b", belts(51)), &belts(70),
        "b long+d b b b", "b+d b long b", "b+d b o b",
    ] {
        assert_eq!(splits(text), None, "{text}");
    }
    // the longest pieces that were seen
    assert_eq!(splits(&format!("b+d b b {}", belts(53))), Some(vec![53 * BELTS]));
    assert_eq!(splits(&belts(69)), Some(vec![]));
}

/// A decision, not a recording
#[test]
fn a_touch_or_a_shape_that_meets_an_entrance_mark_is_not_known() {
    for end in [EntranceEnd::WholeTile, EntranceEnd::OwnHalf] {
        for (text, marked) in [("b b+d b b b", 1), ("b+d b b b b", 2)] {
            let mut lane = Lane::of(text, true);
            assert!(lane.splits().is_some());
            lane.entrances.push((marked, end));
            assert_eq!(lane.splits(), None, "{text}");
            // a mark that no touch meets changes nothing
            lane.drops.clear();
            assert_eq!(lane.splits(), Some(vec![]));
        }
    }
}

/// A decision, not a recording
#[test]
fn a_touch_or_a_shape_that_meets_a_tunnel_or_half_a_tile_without_the_ids_of_the_import_is_not_known() {
    for text in ["b+s i1 t1 o b", "i2+s t2 o b b", "i0+s t0 o b b", "o+s b b b", "b i2 t2 o b+s b b"] {
        assert!(splits(text).is_some(), "{text}");
        assert_eq!(Lane::of(text, false).splits(), None, "{text}");
    }
    assert_eq!(Lane::of("b i1 t1 o b b+s b b loader", false).splits(), Some(vec![BELTS + 128]));
    assert_eq!(Lane::of("b b+d b b loader", false).splits(), Some(vec![]));
}

/// A decision, not a recording
#[test]
fn a_half_at_the_lanes_start_that_takes_a_stack_where_only_an_entrance_does_is_not_known() {
    assert_eq!(splits("o+d b b b"), Some(vec![BELTS]));
    let mut lane = Lane::of("o+d b b b", true);
    lane.drops[0].2 = 0;
    assert_eq!(lane.splits(), None);
    let mut lane = Lane::of("o+s b b b", true);
    let sender = lane.lines[0].senders[0];
    lane.lines[sender].side = Some((0, ENTRANCE_POINT));
    assert_eq!(lane.splits(), None);
}

/// A decision, not a recording
#[test]
fn a_lane_with_two_lines_before_one_is_not_known() {
    let mut lane = Lane::of("b b+d b b b", true);
    let up = lane.lines.len();
    lane.lines.push(line(BELTS, Some(2), End::None));
    lane.ids.push("9/1".into());
    lane.lines[2].ups.push(up);
    assert_eq!(lane.splits(), None);
}

/// A belt whose only touched lane is `text`, which runs onto a standing receiving belt or one that has held no stack, with stacks at
/// `places` from its end
fn belt_of(text: &str, places: &[i64], receiver_stands: bool) -> OutputBelt {
    let Lane { mut lines, ids, drops, entrances, last } = Lane::of(text, true);
    let receiver = lines.len() - 1;
    let splits = (0..lines.len()).map(|l| lines[l].feeds.is_none().then(|| Layout { lines: &lines, ids: &ids, drops: &drops, entrances: &entrances }.split_places(l)).flatten()).collect();
    let mut next_id = 1;
    let mut put = |line: &mut JoinLine, position: i64| {
        line.stacks.push(JoinStack { id: next_id, position });
        next_id += 1;
    };
    let (mut l, mut start) = (last, 0);
    for &place in places {
        while place - start >= lines[l].length {
            start += lines[l].length;
            l -= 1;
        }
        put(&mut lines[l], place - start);
    }
    if receiver_stands {
        [0, 64, 128, 192].into_iter().for_each(|position| put(&mut lines[receiver], position));
    }
    OutputBelt {
        closing: vec![], done: 0, resting: false, next_id: 20, put: vec![], put_cap: drops.len(), order: std::iter::once(receiver).chain((0..=last).rev()).collect(), lines,
        splitters: vec![], drops, ends: Ends { splits, ..Ends::default() }, hands: Default::default(),
    }
}

fn without_entries(mut belt: OutputBelt) -> OutputBelt {
    belt.ends.splits = Default::default();
    belt
}

/// One lane of 874: with its belts as lines of their own its places are known, with two of them as one line they are not
const KNOWN: &str = "b b+d b in+d side";
const NOT_KNOWN: &str = "b long+d in+d side";

/// The row of close-stacks.test.ts from `bend-right-beside-onto-along-long` of joins-turbo, ticks 1613 and 1614
#[test]
fn close_stacks_on_a_lane_that_is_not_known_move_line_by_line() {
    let moved = |mut belt: OutputBelt| {
        let last = belt.lines.len() - 2;
        belt.advance_to(1);
        belt.lines[last].stacks.iter().chain(belt.stacks_before(last)).map(|s| s.position).collect::<Vec<_>>()
    };
    let belt = |text| belt_of(text, &[0, 64, 103, 175, 655], true);
    assert_eq!(moved(belt(KNOWN)), [0, 64, 128, 192, 623]);
    let line_by_line = moved(without_entries(belt(KNOWN)));
    assert_eq!(line_by_line, [0, 64, 103, 167, 623]);
    assert_eq!(moved(belt(NOT_KNOWN)), line_by_line);
    assert_eq!(moved(without_entries(belt(NOT_KNOWN))), line_by_line);
}

/// The stacks 1, 4, 7 and 10 behind the spot of a turn's inner lane, 53 from its end, as landing.test.ts has them from close-turbo: the
/// game's hand drops at once, but waits beside a receiving belt that has never held a stack
#[test]
fn a_drop_near_the_side_loading_end_of_a_lane_that_is_not_known_waits() {
    for behind in [1, 4, 7, 10] {
        let has_room = |text, stands| belt_of(text, &[53 + behind], stands);
        assert_eq!([true, false].map(|stands| has_room(KNOWN, stands).has_room(2, 0)), [true, false], "{behind} behind");
        for stands in [true, false] {
            assert!(!has_room(NOT_KNOWN, stands).has_room(2, 0), "{behind} behind");
            assert!(!without_entries(has_room(KNOWN, stands)).has_room(2, 0), "{behind} behind");
        }
    }
}

/// The build of a section gives each lane its places: `short-before-loader`, lane 2, two belts more behind the drop, and a lane that is not known
#[test]
fn the_build_of_output_lines_has_the_places_of_its_lanes() {
    let splits = |pieces: &[&str]| {
        let lane = Lane::of(&pieces.join(" "), true);
        let lines: Vec<_> = (0..=lane.last).map(|l| match lane.lines[l].feeds {
            Some(next) => serde_json::json!({ "id": lane.ids[l], "length": lane.lines[l].length, "feeds": lane.ids[next] }),
            None => serde_json::json!({ "id": lane.ids[l], "length": lane.lines[l].length, "end": "loader" }),
        }).collect();
        let drops: Vec<_> = lane.drops.iter().map(|&(at, l, spot)| serde_json::json!({ "inserter": at, "copy": 1, "entity": null, "line": lane.ids[l], "spot": spot })).collect();
        let section: crate::contracts::output_lines::OutputLines = serde_json::from_value(serde_json::json!({
            "copies": 1, "fallbacks": [], "splitters": [], "side_loads": [], "terminal_lanes": [], "lines": serde_json::Value::Array(lines), "drops": drops,
        })).expect("a section");
        let (belt, _) = crate::build::output_belt::replay_output_lines(&section.decoded().expect("a graph")).expect("a belt");
        belt.ends.splits[lane.last].clone()
    };
    assert_eq!(splits(&["b", "b", "b+d", "b", "b", "loader"]), Some(vec![]));
    assert_eq!(splits(&["b", "b", "b+d", "b", "b", "b", "b", "loader"]), Some(vec![2 * BELTS + 128]));
    assert_eq!(splits(&["b", "b", "b+d", "b", "b", "in", "b", "loader"]), None);
}

/// Recorded for a drop: 0 and 1 (no split at the entrance), 2, 3, 4, 6, 8 and 9. 5, 7 and 10 are a conclusion, not a recording
#[test]
fn a_drop_splits_an_entrance_from_the_shortest_recorded_length_on() {
    assert_eq!([0, 1].map(drop_splits_entrance), [false; 2]);
    assert_eq!([2, 3, 4, 6, 8, 9].map(drop_splits_entrance), [true; 6], "recorded");
    assert_eq!([5, 7, 10].map(drop_splits_entrance), [true; 3], "a conclusion");
}
