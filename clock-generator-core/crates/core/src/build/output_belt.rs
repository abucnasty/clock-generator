//! The output belt of a config (`output_belt`) to the run `world/belts/output_belt.rs` moves: the geometry of
//! config/output-belt.ts `outputBeltGeometry`, the lines of entities/belt/join/output-belt-join.ts `outputBeltJoinOf`, the
//! JoinModel's constructor (join-model.ts 138-173, `movementOrder` 271-295), and the one-copy install of
//! crafting/output-belt-run.ts (`oneCopyOutputBelt`, `putOutputBelt`). Line names are the TypeScript's strings: the build
//! description writes them as ids, and the join finds its lines by them. Every throw and every place the TypeScript
//! leaves to its validator (`outputBeltProblems`, which stays TypeScript) is a refusal by name. Ported: a run of one copy,
//! its unproven parts refused by name.
#![forbid(unsafe_code)]

use crate::belts::Traffic;
use crate::config::{Config, Labels};
use crate::input::OrderedJsonValue;
use crate::output_belt::{End, JoinLine, JoinSplitter, OutputBelt};
use crate::world::{Drop, World};
use serde::Deserialize;
use serde_json::Value;

type Res<T> = Result<T, String>;

/// output-belt.ts 35-51 and join-rules.ts
const STRAIGHT_TILE: i64 = 256;
const CURVE_OUTER_LANE: i64 = 295;
const CURVE_INNER_LANE: i64 = 106;
const LONE_EXIT_LANE: i64 = 128;
const SPLITTER_INPUT_LANE: i64 = 179;
const SPLITTER_OUTPUT_LANE: i64 = 128;
const UNDERGROUND_END_LINE_LENGTH: i64 = 128;
const LOADER_LINE_LENGTH: i64 = 128;
const TILE_MIDDLE: i64 = 128;
const IN_LINE_DROP_OFFSET: i64 = 51;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Section {
    pub side_belt: Option<SideBelt>,
    pub side_belts: Option<Vec<SideBeltOf>>,
    pub stretch_groups: Option<Vec<Vec<i64>>>,
    pub stretches: Vec<Stretch>,
    pub splitter: Option<SplitterConfig>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SideBelt {
    pub lane: String,
    pub tiles: i64,
    pub left_curves: Option<i64>,
    pub right_curves: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SideBeltOf {
    pub outputs: Vec<i64>,
    pub lane: String,
    pub tiles: i64,
    pub left_curves: Option<i64>,
    pub right_curves: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Stretch {
    pub points: Vec<Point>,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum SideLoadConfig {
    Copies(Vec<i64>),
    Stretch {
        stretch: i64,
    },
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct DropTile {
    pub underground: String,
    pub inserter: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Point {
    pub tiles: Option<i64>,
    pub left_curves: Option<i64>,
    pub right_curves: Option<i64>,
    pub side_load: Option<SideLoadConfig>,
    pub lane: Option<String>,
    pub layout: Option<String>,
    pub drop: Option<i64>,
    pub drop_tile: Option<DropTile>,
    pub splitter_input: Option<String>,
    pub splitter_output: Option<String>,
    pub lane_end: Option<OrderedJsonValue>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SplitterConfig {
    pub input_priority: String,
    pub output_priority: String,
}

const LANES: [&str; 2] = ["left", "right"];

fn lane_index(name: &str) -> Res<usize> {
    LANES.iter().position(|l| *l == name).ok_or(format!("output_belt: a lane \"{name}\" (left or right)"))
}

type Lanes = [i64; 2];

/// `runLength`: the length of a run of tiles on each lane, `left` and `right` curves among them
fn run_length(tiles: i64, left: i64, right: i64) -> Lanes {
    let straight = (tiles - left - right) * STRAIGHT_TILE;
    [straight + left * CURVE_INNER_LANE + right * CURVE_OUTER_LANE, straight + left * CURVE_OUTER_LANE + right * CURVE_INNER_LANE]
}

fn plus(a: Lanes, b: Lanes) -> Lanes {
    [a[0] + b[0], a[1] + b[1]]
}

#[derive(Clone, Copy, PartialEq)]
enum Layout {
    Straight,
    Entrance,
    Exit,
}

fn layout_of(name: &str) -> Res<Layout> {
    match name {
        "side-straight" => Ok(Layout::Straight),
        "side-entrance" => Ok(Layout::Entrance),
        "side-exit" => Ok(Layout::Exit),
        other => Err(format!("output_belt: a side-load layout \"{other}\"")),
    }
}

/// A sender of a side load: a copy's side belt (by its number) or a stretch
#[derive(Clone, Copy, PartialEq)]
enum Sender {
    Copy(i64),
    Stretch(i64),
}

struct Place {
    name: String,
    tile: i64,
    end_at: Lanes,
}

#[derive(PartialEq)]
enum EndKind {
    SideLoad,
    SplitterInput,
    Infinite,
    None,
}

struct StretchGeometry {
    places: Vec<Place>,
    end_kind: EndKind,
    line_end: Lanes,
}

struct LaneLine {
    name: String,
    length: i64,
    feeds: Vec<String>,
}

struct SideLoad {
    sender: Sender,
    stretch: usize,
    lane: usize,
    layout: Layout,
    tile: i64,
    /// By the sender's lane: whether it passes the hood
    passes: [bool; 2],
    receiver_line: Option<String>,
    sender_lines: [String; 2],
}

struct DropGeometry {
    copy: i64,
    line: Option<String>,
    drop_tile: Option<DropTile>,
}

struct SideBeltGeometry {
    number: i64,
    lane: usize,
}

/// The geometry the join reads (`OutputBeltGeometry` without what only the validator reads)
struct Geometry {
    side_belt: Option<usize>,
    side_belts: Vec<SideBeltGeometry>,
    lines: Vec<LaneLine>,
    side_loads: Vec<SideLoad>,
    drops: Vec<DropGeometry>,
    splitter: Option<(usize, usize)>,
    infinite_ends: Vec<(usize, [String; 2])>,
}

/// `sideLoadLanes`: whether each lane of the sender passes onto the receiving tile
fn side_load_passes(layout: Layout, receiving: usize) -> [bool; 2] {
    [0, 1].map(|sender_lane| {
        let downstream = sender_lane == receiving;
        match layout {
            Layout::Straight => true,
            Layout::Exit => downstream,
            Layout::Entrance => !downstream,
        }
    })
}

fn curves(left: Option<i64>, right: Option<i64>) -> (i64, i64) {
    (left.unwrap_or(0), right.unwrap_or(0))
}

/// `isRunOnly`
fn is_run_only(p: &Point) -> bool {
    p.side_load.is_none() && p.drop.is_none() && p.splitter_input.is_none() && p.splitter_output.is_none() && p.lane_end.is_none()
        && p.lane.is_none() && p.layout.is_none()
}

/// `firstTile`
fn first_tile(p: &Point) -> i64 {
    if p.splitter_output.is_some() {
        0
    } else if p.side_load.is_some() && p.layout.as_deref() == Some("side-exit") {
        LONE_EXIT_LANE
    } else {
        STRAIGHT_TILE
    }
}

fn copy_place(copy: i64) -> String {
    format!("side load of copy {copy}")
}

/// `outputBeltGeometry` (output-belt.ts 272-481)
fn geometry(belt: &Section, copy_spacing: f64) -> Res<Geometry> {
    let mut side_loads: Vec<SideLoad> = Vec::new();
    let mut drops: Vec<(i64, usize, usize, Option<DropTile>)> = Vec::new();
    let mut infinite_ends: Vec<usize> = Vec::new();
    let mut stretches: Vec<StretchGeometry> = Vec::new();
    for (index, stretch) in belt.stretches.iter().enumerate() {
        let n = index + 1;
        let mut places: Vec<Place> = Vec::new();
        let first = stretch.points.first().ok_or(format!("output_belt: stretch {n} has no point"))?;
        let mut tile = 0;
        let mut end_at: Lanes = [first_tile(first); 2];
        let mut end: Option<(EndKind, Lanes)> = None;
        for (at, point) in stretch.points.iter().enumerate() {
            let last = at == stretch.points.len() - 1 && at > 0;
            if at > 0 {
                let tiles = point.tiles.ok_or(format!("output_belt: stretch {n} point {} states no tiles", at + 1))?;
                let (left, right) = curves(point.left_curves, point.right_curves);
                if last && (is_run_only(point) || point.splitter_input.is_some() || point.lane_end.is_some()) {
                    let line_end = plus(end_at, run_length(tiles - 1, left, right));
                    let kind = if is_run_only(point) {
                        EndKind::SideLoad
                    } else if point.splitter_input.is_some() {
                        EndKind::SplitterInput
                    } else {
                        EndKind::Infinite
                    };
                    end = Some((kind, line_end));
                    if let Some(e) = &point.lane_end {
                        if e.member("kind").as_str() != Some("infinite") {
                            return Err(format!("output_belt: a lane end {e}"));
                        }
                        infinite_ends.push(n);
                    }
                    continue;
                }
                tile += tiles;
                end_at = plus(end_at, plus(run_length(tiles - 1, left, right), run_length(1, 0, 0)));
            }
            let lane_of = || point.lane.as_deref().ok_or(format!("output_belt: stretch {n} point {} states no lane", at + 1)).and_then(lane_index);
            let layout_here = || point.layout.as_deref().ok_or(format!("output_belt: stretch {n} point {} states no layout", at + 1)).and_then(layout_of);
            match &point.side_load {
                Some(SideLoadConfig::Copies(copies)) => {
                    let head = *copies.first().ok_or(format!("output_belt: stretch {n} point {}: an empty side load", at + 1))?;
                    for (k, &copy) in copies.iter().enumerate() {
                        let steps = (copy - head).abs() as f64 * copy_spacing;
                        if steps.fract() != 0.0 {
                            return Err("output_belt: a copy_offset that is not whole tiles".into());
                        }
                        let steps = steps as i64;
                        let copy_tile = tile + steps;
                        let copy_end = plus(end_at, run_length(steps, 0, 0));
                        places.push(Place { name: copy_place(copy), tile: copy_tile, end_at: copy_end });
                        let (lane, layout) = (lane_of()?, layout_here()?);
                        side_loads.push(SideLoad {
                            sender: Sender::Copy(copy), stretch: n, lane, layout, tile: copy_tile, passes: side_load_passes(layout, lane),
                            receiver_line: None, sender_lines: [String::new(), String::new()],
                        });
                        if k == copies.len() - 1 {
                            tile = copy_tile;
                            end_at = copy_end;
                        }
                    }
                }
                Some(SideLoadConfig::Stretch { stretch: s }) => {
                    places.push(Place { name: format!("side load of stretch {s}"), tile, end_at });
                    let (lane, layout) = (lane_of()?, layout_here()?);
                    side_loads.push(SideLoad {
                        sender: Sender::Stretch(*s), stretch: n, lane, layout, tile, passes: side_load_passes(layout, lane),
                        receiver_line: None, sender_lines: [String::new(), String::new()],
                    });
                }
                None => {
                    if let Some(drop) = point.drop {
                        places.push(Place { name: format!("drop of copy {drop}"), tile, end_at });
                        drops.push((drop, n, lane_of()?, point.drop_tile.clone()));
                    } else if let Some(side) = &point.splitter_output {
                        places.push(Place { name: format!("the splitter's {side} output"), tile, end_at });
                    } else {
                        places.push(Place { name: format!("point {}", at + 1), tile, end_at });
                    }
                }
            }
        }
        let (end_kind, line_end) = end.unwrap_or((EndKind::None, end_at));
        stretches.push(StretchGeometry { places, end_kind, line_end });
    }

    let splitter_inputs: Vec<(String, usize)> = belt
        .stretches
        .iter()
        .enumerate()
        .filter_map(|(i, s)| s.points.last().and_then(|p| p.splitter_input.clone()).filter(|_| s.points.len() > 1).map(|side| (side, i + 1)))
        .collect();
    let splitter_outputs: Vec<(String, usize)> =
        belt.stretches.iter().enumerate().filter_map(|(i, s)| s.points.first().and_then(|p| p.splitter_output.clone()).map(|side| (side, i + 1))).collect();

    let line_name = |n: usize, lane: usize, from: &str, to: &str| format!("stretch {n} {} lane: {from} to {to}", LANES[lane]);
    let first_line_name = |n: usize, lane: usize| format!("stretch {n} {} lane: the tile of the {}", LANES[lane], stretches[n - 1].places[0].name);
    let stretch_of = |n: usize| -> Res<&Stretch> { belt.stretches.get(n.wrapping_sub(1)).ok_or(format!("output_belt: no stretch {n}")) };
    let geometry_of = |n: usize| -> Res<&StretchGeometry> { stretches.get(n.wrapping_sub(1)).ok_or(format!("output_belt: no stretch {n}")) };
    let end_name = |n: usize| -> Res<String> {
        let last = stretch_of(n)?.points.last().expect("a point");
        if let Some(side) = &last.splitter_input {
            return Ok(format!("the splitter's {side} input"));
        }
        if last.lane_end.is_some() {
            return Ok("the infinite end".into());
        }
        Ok(match side_loads.iter().find(|l| l.sender == Sender::Stretch(n as i64)) {
            Some(receiver) => format!("its side load onto stretch {}", receiver.stretch),
            None => "its end".into(),
        })
    };
    // `lineAt`: the line of a lane that holds a place's tile (a place index of -1 as the TypeScript's findIndex gives)
    let line_at = |n: usize, lane: usize, place_index: i64| -> Res<Option<String>> {
        let places = &geometry_of(n)?.places;
        if place_index > 0 {
            let i = place_index as usize;
            return Ok(Some(line_name(n, lane, &places[i - 1].name, &places[i].name)));
        }
        let first = places.first().ok_or(format!("output_belt: stretch {n} has no place"))?;
        Ok(if first.end_at[lane] > 0 { Some(first_line_name(n, lane)) } else { None })
    };
    let splitter_in = |side: &str, lane: usize| format!("the splitter's {side} input, {} lane", LANES[lane]);
    let splitter_out = |side: &str, lane: usize| format!("the splitter's {side} output, {} lane", LANES[lane]);
    // `receivingLine`: the side load of `sender` and the line it feeds on its receiving lane
    let receiving_line = |sender: Sender| -> Res<Option<(usize, Option<String>)>> {
        let Some(k) = side_loads.iter().position(|l| l.sender == sender) else { return Ok(None) };
        let load = &side_loads[k];
        let name = match sender {
            Sender::Copy(c) => copy_place(c),
            Sender::Stretch(s) => format!("side load of stretch {s}"),
        };
        let index = geometry_of(load.stretch)?.places.iter().position(|p| p.tile == load.tile && p.name == name).map_or(-1, |i| i as i64);
        Ok(Some((k, line_at(load.stretch, load.lane, index)?)))
    };
    let feeds_of_end = |n: usize, lane: usize| -> Res<Vec<String>> {
        let last = stretch_of(n)?.points.last().expect("a point");
        if let Some(side) = &last.splitter_input {
            return Ok(vec![splitter_in(side, lane)]);
        }
        if last.lane_end.is_some() {
            return Ok(vec![]);
        }
        Ok(match receiving_line(Sender::Stretch(n as i64))? {
            Some((k, Some(line))) if side_loads[k].passes[lane] => vec![line],
            _ => vec![],
        })
    };

    let mut lines: Vec<LaneLine> = Vec::new();
    // the side belts: a drop tile, then the tiles to the tile each side-loads onto
    let side_belt_of = |number: i64| -> Option<(usize, i64, i64, i64)> {
        if let Some(entry) = belt.side_belts.as_ref().and_then(|e| e.iter().find(|e| e.outputs.contains(&number))) {
            return Some((lane_index(&entry.lane).ok()?, entry.tiles, entry.left_curves.unwrap_or(0), entry.right_curves.unwrap_or(0)));
        }
        belt.side_belt.as_ref().map(|s| (lane_index(&s.lane).unwrap_or(usize::MAX), s.tiles, s.left_curves.unwrap_or(0), s.right_curves.unwrap_or(0)))
    };
    let mut side_belts: Vec<SideBeltGeometry> = Vec::new();
    let copies: Vec<i64> = side_loads.iter().filter_map(|l| if let Sender::Copy(c) = l.sender { Some(c) } else { None }).collect();
    for copy in copies {
        let Some((lane, tiles, left, right)) = side_belt_of(copy) else { continue };
        if lane == usize::MAX {
            return Err("output_belt: side_belt's lane".into());
        }
        let length = plus(run_length(1, 0, 0), run_length(tiles - 1, left, right));
        if !side_belts.iter().any(|s| s.number == copy) {
            side_belts.push(SideBeltGeometry { number: copy, lane });
        }
        let (k, line) = receiving_line(Sender::Copy(copy))?.expect("a copy that side-loads has its side load");
        for (l, &length) in length.iter().enumerate() {
            let passes = side_loads[k].passes[l];
            lines.push(LaneLine {
                name: format!("side belt of copy {copy} {} lane", LANES[l]),
                length,
                feeds: match (&line, passes) {
                    (Some(line), true) => vec![line.clone()],
                    _ => vec![],
                },
            });
        }
    }
    for (index, stretch) in stretches.iter().enumerate() {
        let n = index + 1;
        for lane in 0..2 {
            let places = &stretch.places;
            for (i, place) in places.iter().enumerate() {
                let Some(name) = line_at(n, lane, i as i64)? else { continue };
                let length = if i > 0 { place.end_at[lane] - places[i - 1].end_at[lane] } else { place.end_at[lane] };
                let next = if i + 1 < places.len() {
                    Some(line_name(n, lane, &place.name, &places[i + 1].name))
                } else if stretch.end_kind == EndKind::None {
                    None
                } else {
                    Some(line_name(n, lane, &place.name, &end_name(n)?))
                };
                lines.push(LaneLine { name, length, feeds: next.into_iter().collect() });
            }
            if stretch.end_kind != EndKind::None && !places.is_empty() {
                let last = places.last().expect("a place");
                lines.push(LaneLine {
                    name: line_name(n, lane, &last.name, &end_name(n)?),
                    length: stretch.line_end[lane] - last.end_at[lane],
                    feeds: feeds_of_end(n, lane)?,
                });
            }
        }
    }
    let mut splitter = None;
    if let Some(s) = &belt.splitter {
        let mut outputs = splitter_outputs.clone();
        outputs.sort_by(|a, b| a.0.cmp(&b.0));
        let mut sides: Vec<String> = splitter_inputs.iter().map(|i| i.0.clone()).collect();
        sides.extend(LANES.iter().filter(|side| !splitter_inputs.iter().any(|i| i.0 == **side)).map(|s| s.to_string()));
        for side in &sides {
            for lane in 0..2 {
                lines.push(LaneLine {
                    name: splitter_in(side, lane),
                    length: SPLITTER_INPUT_LANE,
                    feeds: outputs.iter().map(|o| splitter_out(&o.0, lane)).collect(),
                });
            }
        }
        for (side, n) in &splitter_outputs {
            let places = &geometry_of(*n)?.places;
            for lane in 0..2 {
                let first = if places.len() > 1 {
                    line_name(*n, lane, &places[0].name, &places[1].name)
                } else {
                    line_name(*n, lane, &places[0].name, &end_name(*n)?)
                };
                lines.push(LaneLine { name: splitter_out(side, lane), length: SPLITTER_OUTPUT_LANE, feeds: vec![first] });
            }
        }
        splitter = Some((lane_index(&s.input_priority)?, lane_index(&s.output_priority)?));
    }

    let side_belt = match &belt.side_belt {
        Some(s) => Some(lane_index(&s.lane)?),
        None => None,
    };
    let last_line_of = |n: usize, lane: usize| -> Res<String> {
        let places = &geometry_of(n)?.places;
        Ok(line_name(n, lane, &places.last().ok_or("output_belt: a stretch with no place")?.name, &end_name(n)?))
    };
    let mut named_loads = Vec::new();
    for k in 0..side_loads.len() {
        let sender = side_loads[k].sender;
        let receiver_line = receiving_line(sender)?.and_then(|(_, line)| line);
        let sender_lines = match sender {
            Sender::Copy(c) => [0, 1].map(|l| format!("side belt of copy {c} {} lane", LANES[l])),
            Sender::Stretch(s) => [last_line_of(s as usize, 0)?, last_line_of(s as usize, 1)?],
        };
        named_loads.push((receiver_line, sender_lines));
    }
    let mut named_drops = Vec::new();
    for (copy, stretch, lane, drop_tile) in drops {
        let name = format!("drop of copy {copy}");
        let index = geometry_of(stretch)?.places.iter().position(|p| p.name == name).map_or(-1, |i| i as i64);
        named_drops.push(DropGeometry { copy, line: line_at(stretch, lane, index)?, drop_tile });
    }
    let mut named_ends = Vec::new();
    for n in infinite_ends {
        named_ends.push((n, [last_line_of(n, 0)?, last_line_of(n, 1)?]));
    }
    for (load, (receiver_line, sender_lines)) in side_loads.iter_mut().zip(named_loads) {
        load.receiver_line = receiver_line;
        load.sender_lines = sender_lines;
    }
    Ok(Geometry { side_belt, side_belts, lines, side_loads, drops: named_drops, splitter, infinite_ends: named_ends })
}

/// A line of the join's layout (join-model.ts `JoinLine`), its lane kept as the join's Map keeps it
struct LayoutLine {
    id: String,
    length: i64,
    feeds: Option<String>,
    end: Option<End>,
}

/// The join's Map of lines: insertion order, a set of an existing name keeps its place
struct LineMap(Vec<LayoutLine>);

impl LineMap {
    fn find(&self, id: &str) -> Option<usize> {
        self.0.iter().position(|l| l.id == id)
    }

    fn line(&self, id: Option<&str>) -> Res<usize> {
        id.and_then(|id| self.find(id)).ok_or(format!("the output belt has no line {}", id.unwrap_or("undefined")))
    }

    fn set(&mut self, line: LayoutLine) {
        match self.find(&line.id) {
            Some(k) => self.0[k] = line,
            None => self.0.push(line),
        }
    }
}

/// A side load of the join's layout: sender, receiver, downstream (the sender's lane is the receiving lane), the entity
struct LayoutSideLoad {
    sender: String,
    receiver: String,
    downstream: bool,
    entity: Layout,
}

/// What the join gives: the layout, each number's drop (line, spot) in the Map's order, the loader lines
struct Join {
    lines: Vec<LayoutLine>,
    side_loads: Vec<LayoutSideLoad>,
    splitter: Option<(usize, usize)>,
    drops: Vec<(i64, String, i64)>,
    infinite_end_lines: Vec<String>,
}

/// `dropSpotOn` (join-rules.ts 60-64)
fn drop_spot_on(tile: &DropTile) -> Res<i64> {
    let spot = match tile.inserter.as_str() {
        "beside" => TILE_MIDDLE,
        "upstream" => TILE_MIDDLE - IN_LINE_DROP_OFFSET,
        "downstream" => TILE_MIDDLE + IN_LINE_DROP_OFFSET,
        other => return Err(format!("output_belt: a drop tile's inserter \"{other}\"")),
    };
    match tile.underground.as_str() {
        "entrance" => Ok(spot.max(TILE_MIDDLE)),
        "exit" => Ok(spot.min(TILE_MIDDLE)),
        other => Err(format!("output_belt: a drop tile's underground \"{other}\"")),
    }
}

/// `outputBeltJoinOf` (output-belt-join.ts 43-125)
fn join_of(g: &Geometry) -> Res<Join> {
    let mut lines = LineMap(Vec::new());
    for line in &g.lines {
        if line.feeds.len() > 1 && !line.name.starts_with("the splitter's") {
            return Err(format!("line {} feeds {} lines", line.name, line.feeds.len()));
        }
        let feeds = if line.feeds.len() == 1 { Some(line.feeds[0].clone()) } else { None };
        lines.set(LayoutLine { id: line.name.clone(), length: line.length, feeds, end: None });
    }
    let mut side_loads = Vec::new();
    for load in &g.side_loads {
        let receiver = lines.line(load.receiver_line.as_deref())?;
        let receiver_id = lines.0[receiver].id.clone();
        if load.layout == Layout::Entrance {
            // the entrance's own line is the upstream half of its tile; the downstream half is the tunnel's, on each lane
            let own = format!("{} lane:", LANES[load.lane]);
            let other = load.receiver_line.as_deref().expect("found").replacen(&own, &format!("{} lane:", LANES[1 - load.lane]), 1);
            let other = lines.line(Some(&other))?;
            for tile in [receiver, other] {
                let half = LayoutLine {
                    id: format!("{} (its tunnel half)", lines.0[tile].id),
                    length: lines.0[tile].length - UNDERGROUND_END_LINE_LENGTH,
                    feeds: lines.0[tile].feeds.clone(),
                    end: None,
                };
                let half_id = half.id.clone();
                lines.set(half);
                // the Map holds the tile by reference: find it again by its id (a set never moves a line)
                lines.0[tile].length = UNDERGROUND_END_LINE_LENGTH;
                lines.0[tile].feeds = Some(half_id);
            }
        }
        for sender_lane in 0..2 {
            let sender = lines.line(Some(&load.sender_lines[sender_lane]))?;
            lines.0[sender].feeds = None;
            side_loads.push(LayoutSideLoad { sender: lines.0[sender].id.clone(), receiver: receiver_id.clone(), downstream: sender_lane == load.lane, entity: load.layout });
        }
    }
    let mut infinite_end_lines = Vec::new();
    let several = g.infinite_ends.len() > 1;
    for (stretch, ends) in &g.infinite_ends {
        for lane in 0..2 {
            let last = lines.line(Some(&ends[lane]))?;
            let id = if several {
                format!("the infinite end's loader of stretch {stretch}, {} lane", LANES[lane])
            } else {
                format!("the infinite end's loader, {} lane", LANES[lane])
            };
            lines.set(LayoutLine { id: id.clone(), length: LOADER_LINE_LENGTH, feeds: None, end: Some(End::Loader) });
            lines.0[last].feeds = Some(id.clone());
            infinite_end_lines.push(id);
        }
    }
    if g.splitter.is_some() {
        for side in LANES {
            for lane in LANES {
                let id = format!("the splitter's {side} input, {lane} lane");
                let k = lines.line(Some(&id))?;
                lines.0[k].feeds = None;
            }
        }
    }
    let mut drops: Vec<(i64, String, i64)> = Vec::new();
    let mut set_drop = |at: i64, line: String, spot: i64| match drops.iter().position(|d| d.0 == at) {
        Some(k) => drops[k] = (at, line, spot),
        None => drops.push((at, line, spot)),
    };
    for load in &g.side_loads {
        let Sender::Copy(number) = load.sender else { continue };
        let lane = match g.side_belts.iter().find(|s| s.number == number) {
            Some(s) => s.lane,
            None => match g.side_belt {
                Some(lane) => lane,
                None => continue,
            },
        };
        let sender = lines.line(Some(&load.sender_lines[lane]))?;
        set_drop(number, lines.0[sender].id.clone(), lines.0[sender].length - STRAIGHT_TILE + TILE_MIDDLE);
    }
    for drop in &g.drops {
        let line = lines.line(drop.line.as_deref())?;
        let spot = match &drop.drop_tile {
            None => TILE_MIDDLE,
            Some(tile) => drop_spot_on(tile)?,
        };
        set_drop(drop.copy, lines.0[line].id.clone(), spot);
    }
    Ok(Join { lines: lines.0, side_loads, splitter: g.splitter, drops, infinite_end_lines })
}

/// join-rules.ts `SIDE_LOAD_POINT`: the point on the receiving line, or None where the hood shuts the lane
fn side_load_point(entity: Layout, downstream: bool) -> Option<i64> {
    match (entity, downstream) {
        (Layout::Straight, true) => Some(67),
        (Layout::Straight, false) => Some(188),
        (Layout::Exit, true) => Some(67),
        (Layout::Exit, false) => None,
        (Layout::Entrance, true) => None,
        (Layout::Entrance, false) => Some(60),
    }
}

/// The JoinModel's constructor and `movementOrder` (join-model.ts 138-173, 271-295) as the run of world/belts/output_belt.rs moves, at tick `now`,
/// with its loader lines (indices) and its lines' ids
fn model_of(join: &Join, now: i64) -> Res<(OutputBelt, Vec<usize>, Vec<String>)> {
    let ids: Vec<String> = join.lines.iter().map(|l| l.id.clone()).collect();
    let index = |id: &str| ids.iter().position(|x| x == id).ok_or(format!("line {id} is not in the layout"));
    let mut lines: Vec<JoinLine> = join
        .lines
        .iter()
        .map(|l| {
            let cap = ((l.length as f64) / 64.0).ceil() as usize + 2;
            JoinLine { length: l.length, feeds: None, end: l.end.unwrap_or(End::None), side: None, splitter_input: None, ups: vec![], senders: vec![], stacks: vec![], cap }
        })
        .collect();
    for (k, spec) in join.lines.iter().enumerate() {
        if let Some(feeds) = &spec.feeds {
            if lines[k].end != End::None {
                return Err(format!("line {} has an end and feeds {feeds}", spec.id));
            }
            lines[k].feeds = Some(index(feeds)?);
        }
    }
    for load in &join.side_loads {
        let (sender, receiver) = (index(&load.sender)?, index(&load.receiver)?);
        if lines[sender].feeds.is_some() || lines[sender].end != End::None {
            return Err(format!("line {} is a sender of a side load and has a way on of its own", load.sender));
        }
        match side_load_point(load.entity, load.downstream) {
            None => lines[sender].end = End::Shut,
            Some(point) => lines[sender].side = Some((receiver, point)),
        }
    }
    let mut splitters = Vec::new();
    if let Some((input_priority, output_priority)) = join.splitter {
        let pair = |kind: &str, side: &str| -> Res<[usize; 2]> {
            Ok([index(&format!("the splitter's {side} {kind}, left lane"))?, index(&format!("the splitter's {side} {kind}, right lane"))?])
        };
        let s = JoinSplitter {
            inputs: [pair("input", "left")?, pair("input", "right")?],
            outputs: [pair("output", "left")?, pair("output", "right")?],
            input_priority,
            output_priority,
        };
        for side in 0..2 {
            for lane in 0..2 {
                let l = s.inputs[side][lane];
                if lines[l].feeds.is_some() || lines[l].end != End::None || lines[l].side.is_some() {
                    return Err(format!("line {} is a splitter's input and has a way on of its own", ids[l]));
                }
                lines[l].splitter_input = Some((0, lane));
            }
        }
        splitters.push(s);
    }
    for (k, l) in lines.iter().enumerate() {
        if l.feeds.is_none() && l.end == End::None && l.side.is_none() && l.splitter_input.is_none() {
            return Err(format!("line {} has no way on: it feeds no line, has no end, is no sender of a side load and no splitter's input", ids[k]));
        }
    }
    for k in 0..lines.len() {
        if let Some(f) = lines[k].feeds {
            lines[f].ups.push(k);
        }
        if let Some((receiver, _)) = lines[k].side {
            lines[receiver].senders.push(k);
        }
    }
    // movementOrder
    fn visit(lines: &[JoinLine], ids: &[String], l: usize, seen: &mut Vec<bool>, order: &mut Vec<usize>) -> Res<()> {
        if seen[l] {
            return Err(format!("line {} is reached twice: the layout has a loop without a splitter", ids[l]));
        }
        seen[l] = true;
        order.push(l);
        for &up in &lines[l].ups {
            visit(lines, ids, up, seen, order)?;
        }
        for &sender in &lines[l].senders {
            visit(lines, ids, sender, seen, order)?;
        }
        Ok(())
    }
    let mut seen = vec![false; lines.len()];
    let mut order = Vec::new();
    for k in 0..lines.len() {
        if lines[k].feeds.is_none() && lines[k].side.is_none() && lines[k].splitter_input.is_none() {
            visit(&lines, &ids, k, &mut seen, &mut order)?;
        }
    }
    for s in &splitters {
        if !s.outputs.iter().flatten().all(|&l| seen[l]) {
            return Err("a splitter's output is not reached from any end".into());
        }
        for side in [s.input_priority, 1 - s.input_priority] {
            for &l in &s.inputs[side] {
                visit(&lines, &ids, l, &mut seen, &mut order)?;
            }
        }
    }
    let missing: Vec<&str> = (0..lines.len()).filter(|&k| !seen[k]).map(|k| ids[k].as_str()).collect();
    if !missing.is_empty() {
        return Err(format!("lines {} are reached from no end", missing.join(", ")));
    }
    let drops = join.drops.iter().map(|(at, line, spot)| Ok((*at, index(line)?, *spot))).collect::<Res<Vec<_>>>()?;
    let loaders = join.infinite_end_lines.iter().map(|id| index(id)).collect::<Res<Vec<_>>>()?;
    let ends = crate::output_belt::Ends { loaders: loaders.clone(), ..Default::default() };
    let belt = OutputBelt { done: now, next_id: 1, put: vec![], put_cap: drops.len(), order, lines, splitters, drops, ends, hands: Default::default() };
    Ok((belt, loaders, ids))
}

/// The section of a config, read
pub fn section_of(config: &Config) -> Res<Option<Section>> {
    let section: Option<Section> = match &config.output_belt {
        None => return Ok(None),
        Some(v) => v.decode().map(Some).map_err(|e| format!("output_belt: {e}"))?,
    };
    // `stretch_groups` (output-belt.ts 123): read by the validator and by no run; the schema's shape is kept
    if let Some(groups) = section.as_ref().and_then(|s| s.stretch_groups.as_ref()) {
        if groups.is_empty() || groups.iter().any(|g| g.is_empty() || g.iter().any(|&n| n < 1)) {
            return Err("output_belt: stretch_groups must be groups of one stretch number (from 1) or more".into());
        }
    }
    Ok(section)
}

/// `copySpacingOf(setpoint.copy_offset) ?? 0`
fn copy_spacing_of(config: &Config) -> Res<f64> {
    match config.setpoint.get("copy_offset") {
        None | Some(Value::Null) => Ok(0.0),
        Some(o) => {
            let x = o.get("x").and_then(Value::as_f64).ok_or("setpoint.copy_offset without x")?;
            let y = o.get("y").and_then(Value::as_f64).ok_or("setpoint.copy_offset without y")?;
            Ok(x.abs() + y.abs())
        }
    }
}

/// `outputInsertersOf` (output-belt-run.ts 231-240): the numbers of the inserters that drop the target item on a belt
/// that carries it, in the config's order
fn output_inserters_of(config: &Config) -> Res<Vec<u64>> {
    let item = config.setpoint.get("item").and_then(Value::as_str).ok_or("setpoint.item")?;
    let found: Vec<u64> = config
        .inserters
        .iter()
        .enumerate()
        .filter(|(_, a)| a.sink.kind == "belt" && config.belts.iter().any(|b| b.id == a.sink.id && b.lanes.iter().any(|l| l.ingredient == item)))
        .map(|(k, a)| a.id.unwrap_or(k as u64 + 1))
        .collect();
    if found.is_empty() {
        return Err(format!("The output belt needs an output inserter that drops {item} onto a belt; the config has none"));
    }
    Ok(found)
}

/// Whether an inserter of the config drops on a turbo belt whose lanes hold stacks of 4 (the model's only belt)
fn on_a_modelled_belt(config: &Config, number: u64) -> bool {
    let Some((_, a)) = config.inserters.iter().enumerate().find(|(k, a)| a.id.unwrap_or(*k as u64 + 1) == number) else { return false };
    a.sink.kind == "belt"
        && config.belts.iter().any(|b| b.id == a.sink.id && b.kind == "turbo-transport-belt" && b.lanes.iter().all(|l| l.stack_size == 4.0))
}

/// The output belt as installed: the run, its loader lines, its lines' ids
pub struct Installed {
    pub loaders: Vec<usize>,
    pub ids: Vec<String>,
}

/// `installOutputBeltOfOneCopy` (`oneCopyOutputBelt`, then `putOutputBelt`) into a one-copy world at the tick it stands
/// at: None where the config states no output belt, a number of the section is above its output inserters' count, or
/// an output inserter does not drop on a turbo belt with stacks of 4 (the run keeps each drop tile's own lane)
pub fn install_one_copy(world: &mut World, labels: &mut Labels, config: &Config) -> Res<Option<Installed>> {
    let Some(section) = section_of(config)? else { return Ok(None) };
    let outputs = output_inserters_of(config)?;
    let g = geometry(&section, copy_spacing_of(config)?)?;
    let numbers = g.drops.iter().map(|d| d.copy).chain(g.side_loads.iter().filter_map(|l| if let Sender::Copy(c) = l.sender { Some(c) } else { None }));
    if numbers.into_iter().any(|n| n > outputs.len() as i64) {
        return Ok(None);
    }
    if !outputs.iter().all(|&n| on_a_modelled_belt(config, n)) {
        return Ok(None);
    }
    let installed = put_output_belt(world, labels, &g, &outputs, config)?;
    // `installOutputBeltOfOneCopy` keeps the item it takes away (the setpoint's): an output loss of it shuts the end
    let item = config.setpoint.get("item").and_then(Value::as_str).and_then(|name| world.items.iter().position(|i| i == name));
    world.belts.output_belt.as_mut().expect("just put in").ends.item = item;
    Ok(Some(installed))
}

/// `installOutputBelt` (output-belt-run.ts 301-304, from `installSharedLanes`) into a world of the copies at tick 0, with
/// the one-copy config: None where it states no output belt. `putOutputBelt`'s asserts are refusals with their text: a
/// number whose inserter the run does not hold (in `put_output_belt`), a sink that is no turbo belt with stacks of 4.
pub fn install_copies(world: &mut World, labels: &mut Labels, config: &Config) -> Res<Option<Installed>> {
    if world.tick != 0 {
        return Err("The output belt goes in before the first tick".into());
    }
    let Some(section) = section_of(config)? else { return Ok(None) };
    let outputs = output_inserters_of(config)?;
    let g = geometry(&section, copy_spacing_of(config)?)?;
    let installed = put_output_belt(world, labels, &g, &outputs, config)?;
    let item = config.setpoint.get("item").and_then(Value::as_str).and_then(|name| world.items.iter().position(|i| i == name));
    world.belts.output_belt.as_mut().expect("just put in").ends.item = item;
    Ok(Some(installed))
}

/// `putOutputBelt` (output-belt-run.ts 295-315): each number's output inserter gets, in each lane of its belt, a drop
/// slot on the output belt in place of its own local tile (`seedDrop`); its asserts, drop by drop in its order (313-321),
/// refusals with their texts
fn put_output_belt(world: &mut World, labels: &mut Labels, g: &Geometry, outputs: &[u64], config: &Config) -> Res<Installed> {
    let join = join_of(g)?;
    let (mut belt, loaders, ids) = model_of(&join, world.tick)?;
    let mut numbers: Vec<i64> = belt.drops.iter().map(|d| d.0).collect();
    numbers.sort_unstable();
    let k = outputs.len() as i64;
    for at in numbers {
        let copy = (at - 1).div_euclid(k) + 1;
        let id = (copy - 1) * 100_000 + outputs[(at - 1).rem_euclid(k) as usize] as i64;
        let label = format!("inserter:{id}");
        let i = labels
            .inserters
            .iter()
            .position(|(l, _)| *l == label)
            .ok_or(format!("The output belt names output inserter {at}, which the run of the copies does not hold"))?;
        let Drop::Belt { traffics, at_spot, .. } = &world.inserters[i].drop else { return Err(format!("{label} does not drop on a belt")) };
        if !on_a_modelled_belt(config, outputs[(at - 1).rem_euclid(k) as usize]) {
            return Err("The model of the output belt knows turbo belts with stacks of 4 only".into());
        }
        if *at_spot {
            return Err(format!("{label}: an output inserter with a drop spot on the output belt (seedDrop of a hand on the lane's shared traffic)"));
        }
        for &t in traffics {
            let speed = world.belts.traffics[t].speed;
            world.belts.traffics[t] = Traffic { positions: vec![], tick: 0, last_spot_units: f64::NEG_INFINITY, speed, output_drop: Some(at) };
            // each lane's OutputBeltDrop keeps its own hand
            belt.hands.add_drop(t, copy);
        }
    }
    world.belts.output_belt = Some(belt);
    labels.output_belt_lines = ids.clone();
    Ok(Installed { loaders, ids })
}

#[cfg(test)]
#[path = "output_belt_form_tests.rs"]
mod form_tests;
