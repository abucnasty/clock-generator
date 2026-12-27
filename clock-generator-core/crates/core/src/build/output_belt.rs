//! The output belt of a config (`output_belt`) to the run `world/belts/output_belt.rs` moves: the geometry of
//! config/output-belt.ts `outputBeltGeometry`, the lines of entities/belt/join/output-belt-join.ts `outputBeltJoinOf`, the
//! JoinModel's constructor (join-model.ts 138-173, `movementOrder` 271-295), and the one-copy install of
//! crafting/shared-lanes/output-belt-run.ts (`oneCopyOutputBelt`, `putOutputBelt`). Line names are the TypeScript's strings: the build
//! description writes them as ids, and the join finds its lines by them. Every throw and every place the TypeScript
//! leaves to its validator (`outputBeltProblems`, which stays TypeScript) is a refusal by name. Ported: a run of one copy,
//! its unproven parts refused by name.
#![forbid(unsafe_code)]

use crate::belts::Traffic;
use crate::config::{Config, Labels};
use crate::contracts::config::InserterConfig;
use crate::contracts::output_lines::{FallbackRule, LineEnd, OutputDrop, OutputLinesGraph, OutputSplitter, ReceivingEntity, SideLoadSide, SplitterPriority};
use crate::input::OrderedJsonValue;
use crate::output_belt::{End, EntranceEnd, JoinLine, JoinSplitter, OutputBelt};
use crate::world::{Drop, World};
use serde::{Deserialize, Serialize};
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
/// join-rules.ts `CURVE_INNER_DROP_SPOT` and `CURVE_OUTER_DROP_SPOT`: the drop spot on a curve's lane, from its downstream end
const CURVE_INNER_DROP_SPOT: i64 = 53;
const CURVE_OUTER_DROP_SPOT: i64 = 147;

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
    pub drop_tile: Option<CurveDropTile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SideBeltOf {
    pub outputs: Vec<i64>,
    pub lane: String,
    pub tiles: i64,
    pub left_curves: Option<i64>,
    pub right_curves: Option<i64>,
    pub drop_tile: Option<CurveDropTile>,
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

/// The tile an output inserter drops onto where it is not a straight belt beside it (drop-tile.ts): each form refuses a member it does
/// not know, so a tile states one form
#[derive(Deserialize, Clone)]
#[serde(untagged)]
pub enum DropTile {
    Underground(UndergroundDropTile),
    Curve(CurveDropTile),
    InLine(InLineDropTile),
}

#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct UndergroundDropTile {
    pub underground: String,
    pub inserter: String,
    /// The free tiles between an entrance and its exit
    pub tunnel_tiles: Option<i64>,
}

/// A belt curve that turns "left" or "right" in the direction of travel; also the drop tile of a side belt
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct CurveDropTile {
    pub curve: String,
}

/// A straight belt (`belt` "straight") with the inserter in line, "upstream" or "downstream" of it
#[derive(Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct InLineDropTile {
    pub belt: String,
    pub inserter: String,
}

impl DropTile {
    /// The underground form, where it is that
    fn underground(&self) -> Option<&UndergroundDropTile> {
        match self {
            DropTile::Underground(tile) => Some(tile),
            _ => None,
        }
    }
}

/// The length of each lane of a drop tile: a curve's lanes where it is a curve, else a straight tile's
fn drop_tile_lanes(curve: Option<&CurveDropTile>) -> Res<Lanes> {
    Ok(match curve.map(|tile| tile.curve.as_str()) {
        None => run_length(1, 0, 0),
        Some("left") => run_length(1, 1, 0),
        Some("right") => run_length(1, 0, 1),
        Some(other) => return Err(format!("output_belt: a drop tile's curve \"{other}\"")),
    })
}

/// The curve of a point's drop tile, where it is one
fn curve_of(tile: Option<&DropTile>) -> Option<&CurveDropTile> {
    match tile {
        Some(DropTile::Curve(curve)) => Some(curve),
        _ => None,
    }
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
    /// The lane of the drop, 0 left
    lane: usize,
    drop_tile: Option<DropTile>,
}

struct SideBeltGeometry {
    number: i64,
    lane: usize,
    /// The end of the drop tile on the lane of the drop, from the start of the side belt, and the drop tile where it is a curve
    drop_tile_end: i64,
    drop_tile: Option<CurveDropTile>,
}

/// The geometry the join reads (`OutputBeltGeometry` without what only the validator reads)
struct Geometry {
    side_belt: Option<SideBeltGeometry>,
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

/// `firstTile`: the length of each lane of a stretch's first tile
fn first_tile(p: &Point) -> Res<Lanes> {
    if p.splitter_output.is_some() {
        Ok([0; 2])
    } else if p.side_load.is_some() && p.layout.as_deref() == Some("side-exit") {
        Ok([LONE_EXIT_LANE; 2])
    } else if p.drop.is_some() {
        drop_tile_lanes(curve_of(p.drop_tile.as_ref()))
    } else {
        Ok(run_length(1, 0, 0))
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
        let mut end_at: Lanes = first_tile(first)?;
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
                // the point's own tile: a drop's tile can be a curve, every other point's is straight
                let own = if point.drop.is_some() { drop_tile_lanes(curve_of(point.drop_tile.as_ref()))? } else { run_length(1, 0, 0) };
                end_at = plus(end_at, plus(run_length(tiles - 1, left, right), own));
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
    // `endsAtDropTile`: a stretch that goes from a drop tile that is a curve or a straight belt in line straight into its end has no line
    // after it; after any other place, a run without a belt is a line of length 0, as saved configs have it
    let ends_at_drop_tile = |n: usize| -> Res<bool> {
        let (points, stretch) = (&stretch_of(n)?.points, geometry_of(n)?);
        let tile = points.len().checked_sub(2).and_then(|at| points[at].drop_tile.as_ref());
        Ok(stretch.end_kind != EndKind::None
            && tile.is_some_and(|tile| tile.underground().is_none())
            && stretch.places.last().is_some_and(|place| place.end_at == stretch.line_end))
    };
    // `lastLineOf`: the line of a lane that ends where the stretch ends
    let last_line_of = |n: usize, lane: usize| -> Res<String> {
        let places = &geometry_of(n)?.places;
        if ends_at_drop_tile(n)? {
            return line_at(n, lane, places.len() as i64 - 1)?.ok_or(format!("output_belt: stretch {n} has no line at its drop"));
        }
        Ok(line_name(n, lane, &places.last().ok_or("output_belt: a stretch with no place")?.name, &end_name(n)?))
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
    let side_belt_of = |number: i64| -> Option<(usize, i64, i64, i64, Option<&CurveDropTile>)> {
        if let Some(entry) = belt.side_belts.as_ref().and_then(|e| e.iter().find(|e| e.outputs.contains(&number))) {
            return Some((lane_index(&entry.lane).ok()?, entry.tiles, entry.left_curves.unwrap_or(0), entry.right_curves.unwrap_or(0), entry.drop_tile.as_ref()));
        }
        belt.side_belt.as_ref().map(|s| (lane_index(&s.lane).unwrap_or(usize::MAX), s.tiles, s.left_curves.unwrap_or(0), s.right_curves.unwrap_or(0), s.drop_tile.as_ref()))
    };
    let mut side_belts: Vec<SideBeltGeometry> = Vec::new();
    let copies: Vec<i64> = side_loads.iter().filter_map(|l| if let Sender::Copy(c) = l.sender { Some(c) } else { None }).collect();
    for copy in copies {
        let Some((lane, tiles, left, right, curve)) = side_belt_of(copy) else { continue };
        if lane == usize::MAX {
            return Err("output_belt: side_belt's lane".into());
        }
        let drop_tile = drop_tile_lanes(curve)?;
        let length = plus(drop_tile, run_length(tiles - 1, left, right));
        if !side_belts.iter().any(|s| s.number == copy) {
            side_belts.push(SideBeltGeometry { number: copy, lane, drop_tile_end: drop_tile[lane], drop_tile: curve.cloned() });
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
        let no_run_to_end = ends_at_drop_tile(n)?;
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
                let feeds = if no_run_to_end && i + 1 == places.len() { feeds_of_end(n, lane)? } else { next.into_iter().collect() };
                lines.push(LaneLine { name, length, feeds });
            }
            if stretch.end_kind != EndKind::None && !places.is_empty() && !no_run_to_end {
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
        Some(s) => {
            let lane = lane_index(&s.lane)?;
            let drop_tile = drop_tile_lanes(s.drop_tile.as_ref())?;
            Some(SideBeltGeometry { number: 0, lane, drop_tile_end: drop_tile[lane], drop_tile: s.drop_tile.clone() })
        }
        None => None,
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
        named_drops.push(DropGeometry { copy, line: line_at(stretch, lane, index)?, lane, drop_tile });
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

/// A splitter of the join's layout by its lines (`[side][lane]`, side 0 left), its priorities as a side
struct LayoutSplitter {
    inputs: [[String; 2]; 2],
    outputs: [[String; 2]; 2],
    input_priority: usize,
    output_priority: usize,
}

/// What the join gives: the layout, each number's drop (line, spot) in the Map's order, the loader lines
struct Join {
    lines: Vec<LayoutLine>,
    side_loads: Vec<LayoutSideLoad>,
    splitters: Vec<LayoutSplitter>,
    drops: Vec<(i64, String, i64)>,
    /// The numbers of the drops that `drop_tile` puts at the edge of an entrance apart from its tunnel (`Ends::apart`)
    apart: Vec<i64>,
    /// The lines of belts that end at an underground entrance that takes a side load or a drop, on both lanes
    entrances: Vec<(String, EntranceEnd)>,
    infinite_end_lines: Vec<String>,
}

/// `dropSpotOn` (join-rules.ts): the spot on the drop tile's lane `lane`, from the downstream end of that lane, or on an underground end
/// from its downstream edge. The left lane of a left curve and the right lane of a right curve are the inner lanes
fn drop_spot_on(tile: &DropTile, lane: usize) -> Res<i64> {
    let tile = match tile {
        DropTile::Curve(curve) => {
            return match curve.curve.as_str() {
                turn if turn == LANES[lane] => Ok(CURVE_INNER_DROP_SPOT),
                "left" | "right" => Ok(CURVE_OUTER_DROP_SPOT),
                other => Err(format!("output_belt: a drop tile's curve \"{other}\"")),
            };
        }
        DropTile::InLine(in_line) => {
            if in_line.belt != "straight" {
                return Err(format!("output_belt: a drop tile's belt \"{}\"", in_line.belt));
            }
            return match in_line.inserter.as_str() {
                "upstream" => Ok(TILE_MIDDLE - IN_LINE_DROP_OFFSET),
                "downstream" => Ok(TILE_MIDDLE + IN_LINE_DROP_OFFSET),
                other => Err(format!("output_belt: a drop tile's inserter \"{other}\" in line with a straight belt")),
            };
        }
        DropTile::Underground(tile) => tile,
    };
    let spot = match tile.inserter.as_str() {
        "beside" => TILE_MIDDLE,
        "upstream" => TILE_MIDDLE - IN_LINE_DROP_OFFSET,
        "downstream" => TILE_MIDDLE + IN_LINE_DROP_OFFSET,
        other => return Err(format!("output_belt: a drop tile's inserter \"{other}\"")),
    };
    match tile.underground.as_str() {
        "entrance" => Ok(spot.max(TILE_MIDDLE)),
        "exit" if tile.tunnel_tiles.is_some() => Err("output_belt: a drop tile's tunnel_tiles on an underground exit".into()),
        // recorded: 1/256 into the exit's half, not at its edge
        "exit" => Ok(spot.min(TILE_MIDDLE - 1)),
        other => Err(format!("output_belt: a drop tile's underground \"{other}\"")),
    }
}

/// Whether a drop on the tile makes its entrance stand apart from its tunnel; without `tunnel_tiles` it is one line with it
fn drops_apart(tile: &DropTile) -> bool {
    tile.underground().is_some_and(|tile| tile.underground == "entrance" && tile.inserter != "downstream"
        && tile.tunnel_tiles.is_some_and(crate::output_belt::drop_splits_entrance))
}

/// The line of one lane of a stretch, and the other lane's line on the same belts
fn both_lanes(lines: &LineMap, id: &str) -> Res<[usize; 2]> {
    let lane = usize::from(id.contains(&format!("{} lane:", LANES[1])));
    let other = id.replacen(&format!("{} lane:", LANES[lane]), &format!("{} lane:", LANES[1 - lane]), 1);
    Ok([lines.line(Some(id))?, lines.line(Some(&other))?])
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
    let mut entrances = Vec::new();
    for load in &g.side_loads {
        let receiver = lines.line(load.receiver_line.as_deref())?;
        let receiver_id = lines.0[receiver].id.clone();
        if load.layout == Layout::Entrance {
            // the downstream half of the entrance's tile, the last of its line, is the tunnel's, on each lane
            for tile in both_lanes(&lines, &receiver_id)? {
                let half = LayoutLine {
                    id: format!("{} (its tunnel half)", lines.0[tile].id),
                    length: UNDERGROUND_END_LINE_LENGTH,
                    feeds: lines.0[tile].feeds.clone(),
                    end: None,
                };
                let half_id = half.id.clone();
                lines.set(half);
                // the Map holds the tile by reference: find it again by its id (a set never moves a line)
                lines.0[tile].length -= UNDERGROUND_END_LINE_LENGTH;
                lines.0[tile].feeds = Some(half_id);
                entrances.push((lines.0[tile].id.clone(), EntranceEnd::OwnHalf));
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
        let Some(side_belt) = g.side_belts.iter().find(|s| s.number == number).or(g.side_belt.as_ref()) else { continue };
        let sender = lines.line(Some(&load.sender_lines[side_belt.lane]))?;
        // the drop tile is the side belt's first tile: the rest of the line after it, and the spot from the downstream end of its lane
        let spot = match &side_belt.drop_tile {
            None => TILE_MIDDLE,
            Some(curve) => drop_spot_on(&DropTile::Curve(curve.clone()), side_belt.lane)?,
        };
        set_drop(number, lines.0[sender].id.clone(), lines.0[sender].length - side_belt.drop_tile_end + spot);
    }
    for drop in &g.drops {
        let line = lines.line(drop.line.as_deref())?;
        if drop.drop_tile.as_ref().and_then(DropTile::underground).is_some_and(|tile| tile.underground == "entrance") {
            for tile in both_lanes(&lines, &lines.0[line].id)? {
                entrances.push((lines.0[tile].id.clone(), EntranceEnd::WholeTile));
            }
        }
        let spot = match &drop.drop_tile {
            None => TILE_MIDDLE,
            Some(tile) => drop_spot_on(tile, drop.lane)?,
        };
        set_drop(drop.copy, lines.0[line].id.clone(), spot);
    }
    let apart = g.drops.iter().filter(|drop| drop.drop_tile.as_ref().is_some_and(drops_apart)).map(|drop| drop.copy).collect();
    let pair = |kind: &str, side: &str| [0, 1].map(|lane| format!("the splitter's {side} {kind}, {} lane", LANES[lane]));
    let splitters = g
        .splitter
        .iter()
        .map(|&(input_priority, output_priority)| LayoutSplitter {
            inputs: [pair("input", "left"), pair("input", "right")],
            outputs: [pair("output", "left"), pair("output", "right")],
            input_priority,
            output_priority,
        })
        .collect();
    Ok(Join { lines: lines.0, side_loads, splitters, drops, apart, entrances, infinite_end_lines })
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
            let cap = crate::world::belts::most_stacks(l.length as f64, crate::output_belt::STEP as f64);
            JoinLine { length: l.length, feeds: None, end: l.end.unwrap_or(End::None), side: None, splitter_input: None, cut: crate::output_belt::NO_CUT, ups: vec![], senders: vec![], stacks: Default::default(), cap }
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
    for (k, spec) in join.splitters.iter().enumerate() {
        let pair = |names: &[String; 2]| -> Res<[usize; 2]> { Ok([index(&names[0])?, index(&names[1])?]) };
        let s = JoinSplitter {
            inputs: [pair(&spec.inputs[0])?, pair(&spec.inputs[1])?],
            outputs: [pair(&spec.outputs[0])?, pair(&spec.outputs[1])?],
            input_priority: spec.input_priority,
            output_priority: spec.output_priority,
        };
        for side in 0..2 {
            for lane in 0..2 {
                let l = s.inputs[side][lane];
                if lines[l].feeds.is_some() || lines[l].end != End::None || lines[l].side.is_some() || lines[l].splitter_input.is_some() {
                    return Err(format!("line {} is a splitter's input and has a way on of its own", ids[l]));
                }
                lines[l].splitter_input = Some((k, lane));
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
    let entrances = join.entrances.iter().map(|(id, end)| Ok((index(id)?, *end))).collect::<Res<Vec<_>>>()?;
    let loaders = join.infinite_end_lines.iter().map(|id| index(id)).collect::<Res<Vec<_>>>()?;
    // near stacks at a splitter are not recorded: a lane that ends there has no known places
    let layout = crate::output_belt::Layout { lines: &lines, ids: &ids, drops: &drops, entrances: &entrances };
    let splits = (0..lines.len())
        .map(|l| if lines[l].feeds.is_none() && lines[l].splitter_input.is_none() { layout.split_places(l) } else { None })
        .collect();
    let apart = drops.iter().filter(|&&(at, line, spot)| join.apart.contains(&at) || layout.drops_apart(line, spot)).map(|drop| drop.0).collect();
    let ends = crate::output_belt::Ends { loaders: loaders.clone(), splits, apart, ..Default::default() };
    for l in 0..lines.len() {
        if lines[l].splitter_input.is_some() {
            lines[l].cut = crate::output_belt::cut_before(&lines, &drops, &entrances, l);
        }
    }
    let belt = OutputBelt { closing: vec![], done: now, resting: false, next_id: 1, put: vec![], put_cap: drops.len(), order, lines, splitters, drops, ends, hands: Default::default() };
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
    match config.setpoint.copy_offset.as_ref() {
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
    let item = &config.setpoint.item;
    let found: Vec<u64> = config
        .inserters
        .iter()
        .enumerate()
        .filter(|(_, a)| a.sink.kind == "belt" && config.belts.iter().any(|b| b.id == a.sink.id && b.lanes.iter().any(|l| l.ingredient.as_ref() == Some(item))))
        .map(|(k, a)| a.id.unwrap_or(k as u64 + 1))
        .collect();
    if found.is_empty() {
        return Err(format!("The output belt needs an output inserter that drops {} onto a belt; the config has none", crate::export::item_label_in_error(&Value::Null, item)));
    }
    Ok(found)
}

fn config_inserter(config: &Config, number: u64) -> Option<&InserterConfig> {
    config.inserters.iter().enumerate()
        .find(|(k, inserter)| inserter.id.unwrap_or(*k as u64 + 1) == number)
        .map(|(_, inserter)| inserter)
}

/// Whether an inserter of the config drops on a turbo belt whose lanes hold stacks of 4 (the model's only belt)
fn on_a_modelled_belt(config: &Config, number: u64) -> bool {
    let Some(a) = config_inserter(config, number) else { return false };
    a.sink.kind == "belt"
        && config.belts.iter().any(|b| b.id == a.sink.id && b.kind == "turbo-transport-belt" && b.lanes.iter().all(|l| l.stack_size == 4.0))
}

/// The output belt as installed: the run, its loader lines, its lines' ids
pub struct Installed {
    pub loaders: Vec<usize>,
    pub ids: Vec<String>,
}

/// One prepared world fixes the one-copy layout, its inserter order and
/// traffic indices. A control swap changes none of them. Keep the model
/// before any movement, with its evidence, so every run can choose whether
/// to record it. The shared lanes of a copies run have their own install.
#[derive(Default)]
pub(crate) struct OneCopyLines(std::sync::OnceLock<Template>);

struct Template {
    belt: Option<Box<OutputBelt>>,
    ids: Vec<String>,
    statuses: Option<Vec<DropStatus>>,
}

impl OneCopyLines {
    pub(crate) fn install(&self, world: &mut World, labels: &mut Labels, config: &Config, record: bool) -> Res<Option<Vec<DropStatus>>> {
        if config.output_lines.is_none() {
            return Ok(install_one_copy(world, labels, config)?.statuses.filter(|_| record));
        }
        if let Some(template) = self.0.get() {
            if let Some(belt) = &template.belt {
                let mut belt = (**belt).clone();
                belt.done = world.tick;
                for &(t, _, at, _) in &belt.hands.evidence.as_ref().expect("output lines record their drops").named {
                    let traffic = &mut world.belts.traffics[t];
                    *traffic = Traffic { output_drop: Some(at), ..Traffic::new(traffic.speed) };
                }
                world.belts.output_belt = Some(belt);
                labels.output_belt_lines.clone_from(&template.ids);
            }
            return Ok(if record { template.statuses.clone() } else { None });
        }
        let outcome = install_one_copy(world, labels, config)?;
        self.0.get_or_init(|| Template {
            belt: outcome.installed.as_ref().map(|_| Box::new(world.belts.output_belt.as_ref().expect("installed").clone())),
            ids: labels.output_belt_lines.clone(),
            statuses: outcome.statuses.clone(),
        });
        Ok(outcome.statuses.filter(|_| record))
    }
}

/// `installOutputBeltOfOneCopy` (`oneCopyOutputBelt`, then `putOutputBelt`) into a one-copy world at the tick it stands
/// at: no belt where the config states no output belt, a number of the section is above its output inserters' count, or
/// an output inserter does not drop on a turbo belt with stacks of 4 (the run keeps each drop tile's own lane). The
/// config's `output_lines` in place of `output_belt`: installed where they hold one copy; lines of more copies are not
/// installed in a run of one copy (the copies run them), and that run gives no status. The hand section's installed
/// drops have the status `hand`
pub fn install_one_copy(world: &mut World, labels: &mut Labels, config: &Config) -> Res<Outcome> {
    if config.output_lines.is_some() {
        let graph = graph_of(config)?.expect("stated");
        if graph.copies > 1 {
            return Ok(Outcome { installed: None, statuses: None });
        }
        return install_lines(world, labels, config, &graph);
    }
    let none = Outcome { installed: None, statuses: None };
    let Some(section) = section_of(config)? else { return Ok(none) };
    let outputs = output_inserters_of(config)?;
    let g = geometry(&section, copy_spacing_of(config)?)?;
    let numbers = g.drops.iter().map(|d| d.copy).chain(g.side_loads.iter().filter_map(|l| if let Sender::Copy(c) = l.sender { Some(c) } else { None }));
    if numbers.into_iter().any(|n| n > outputs.len() as i64) {
        return Ok(none);
    }
    if !outputs.iter().all(|&n| on_a_modelled_belt(config, n)) {
        return Ok(none);
    }
    let installed = put_output_belt(world, labels, &g, &outputs, config)?;
    // `installOutputBeltOfOneCopy` keeps the item it takes away (the setpoint's): an output loss of it shuts the end
    let item = world.items.iter().position(|item| item == &config.setpoint.item);
    world.belts.output_belt.as_mut().expect("just put in").ends.item = item;
    Ok(Outcome { installed: Some(installed), statuses: Some(hand_statuses_of(&g, &outputs)?) })
}

/// `installOutputBelt` (output-belt-run.ts 301-304, from `installSharedLanes`) into a world of the copies at tick 0, with
/// the one-copy config: no belt where it states no output belt. `putOutputBelt`'s asserts are refusals with their text: a
/// number whose inserter the run does not hold (in `put_output_belt`), a sink that is no turbo belt with stacks of 4.
/// The config's `output_lines` in place of `output_belt`: refused where they hold other copies than the run's `copies`.
pub fn install_copies(world: &mut World, labels: &mut Labels, config: &Config, copies: usize) -> Res<Outcome> {
    if world.tick != 0 {
        return Err("The output belt goes in before the first tick".into());
    }
    if config.output_lines.is_some() {
        let graph = graph_of(config)?.expect("stated");
        let stated = !(graph.lines.is_empty() && graph.drops.is_empty());
        if stated && graph.copies != copies as u64 {
            return Err(format!("The output lines hold {} copies, and the run of the copies runs {copies}. The run takes the output lines only at the copies they hold.", graph.copies));
        }
        return install_lines(world, labels, config, &graph);
    }
    let Some(section) = section_of(config)? else { return Ok(Outcome { installed: None, statuses: None }) };
    let outputs = output_inserters_of(config)?;
    let g = geometry(&section, copy_spacing_of(config)?)?;
    let installed = put_output_belt(world, labels, &g, &outputs, config)?;
    let item = world.items.iter().position(|item| item == &config.setpoint.item);
    world.belts.output_belt.as_mut().expect("just put in").ends.item = item;
    Ok(Outcome { installed: Some(installed), statuses: Some(hand_statuses_of(&g, &outputs)?) })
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
            world.belts.traffics[t] = Traffic { output_drop: Some(at), ..Traffic::new(speed) };
            // each lane's OutputBeltDrop keeps its own hand
            belt.hands.add_drop(t, copy);
        }
    }
    world.belts.output_belt = Some(belt);
    labels.output_belt_lines = ids.clone();
    Ok(Installed { loaders, ids })
}

/// The status of one drop by its effective inserter id and copy (from 1): of the preflight (what the config makes it
/// eligible for) or of a run (what it was)
#[derive(Debug, Clone, PartialEq)]
pub enum Status {
    /// A drop of `output_lines` that installs (the preflight: that may install)
    Graph,
    /// A drop of the hand section, `output_belt`
    Hand,
    /// A drop off the lines: an imported record, a component the config shows the model has no rule for, or one the run
    /// refused
    Fallback { rule: FallbackRule, reason: String, entity: Option<u64> },
    /// A marked output drop with no section
    Legacy,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DropStatus {
    pub inserter: u64,
    pub copy: u64,
    pub status: Status,
}

/// The rule's word in `output_lines.fallbacks` (config/output-lines.ts `OUTPUT_LINE_FALLBACK_RULES`)
pub fn rule_word(rule: FallbackRule) -> &'static str {
    match rule {
        FallbackRule::DropNoRule => "drop-no-rule",
        FallbackRule::LoaderEndNotModelled => "loader-end-not-modelled",
        FallbackRule::SplitterPriorityNone => "splitter-priority-none",
        FallbackRule::SplitterSeveral => "splitter-several",
        FallbackRule::SplitterFiltered => "splitter-filtered",
        FallbackRule::BeltNotModelled => "belt-not-modelled",
        FallbackRule::PickupFromLine => "pickup-from-line",
        FallbackRule::OtherFeed => "other-feed",
        FallbackRule::CycleNoEnd => "cycle-no-end",
        FallbackRule::GraphRefused => "graph-refused",
        FallbackRule::RuntimeRefused => "runtime-refused",
    }
}

impl DropStatus {
    /// `{inserter, copy, <field>, rule?, reason?, entity?}`: the preflight names its field `eligible`, a run's `status`
    pub fn value(&self, field: &str) -> Value {
        let mut entry = serde_json::Map::new();
        entry.insert("inserter".into(), self.inserter.into());
        entry.insert("copy".into(), self.copy.into());
        let word = match &self.status {
            Status::Graph => "graph",
            Status::Hand => "hand",
            Status::Fallback { .. } => "fallback",
            Status::Legacy => "legacy",
        };
        entry.insert(field.into(), word.into());
        if let Status::Fallback { rule, reason, entity } = &self.status {
            entry.insert("rule".into(), rule_word(*rule).into());
            entry.insert("reason".into(), reason.clone().into());
            entry.insert("entity".into(), entity.map_or(Value::Null, Value::from));
        }
        Value::Object(entry)
    }
}

/// The effective ids of the config's inserters whose belt drop is marked (`sink.drop_capture`)
fn marked_inserters(config: &Config) -> Vec<u64> {
    config.inserters.iter().enumerate().filter(|(_, a)| a.sink.kind == "belt" && a.sink.drop_capture.is_some()).map(|(k, a)| a.id.unwrap_or(k as u64 + 1)).collect()
}

/// `setpoint.copies`
fn setpoint_copies(config: &Config) -> Res<f64> {
    config.setpoint.copies.ok_or_else(|| "setpoint.copies".to_string())
}

/// The section's lines by component: lines joined in-line, by a side load or by a splitter are of one. By line, the
/// component's number (from 0, in the order of the lines)
fn components_of(graph: &OutputLinesGraph) -> Vec<usize> {
    let n = graph.lines.len();
    let index = |id: &str| graph.lines.iter().position(|l| l.id == id);
    let mut parent: Vec<usize> = (0..n).collect();
    fn root(parent: &mut [usize], mut k: usize) -> usize {
        while parent[k] != k {
            parent[k] = parent[parent[k]];
            k = parent[k];
        }
        k
    }
    let mut join = |a: Option<usize>, b: Option<usize>| {
        if let (Some(a), Some(b)) = (a, b) {
            let (ra, rb) = (root(&mut parent, a), root(&mut parent, b));
            if ra != rb {
                parent[ra.max(rb)] = ra.min(rb);
            }
        }
    };
    for (k, line) in graph.lines.iter().enumerate() {
        join(Some(k), line.feeds.as_deref().and_then(index));
    }
    for load in &graph.side_loads {
        join(index(&load.sender), index(&load.receiver));
    }
    for splitter in &graph.splitters {
        let all: Vec<&String> = splitter.inputs.left.iter().chain(&splitter.inputs.right).chain(&splitter.outputs.left).chain(&splitter.outputs.right).collect();
        for pair in all.windows(2) {
            join(index(pair[0]), index(pair[1]));
        }
    }
    let mut numbers: Vec<Option<usize>> = vec![None; n];
    let mut next = 0;
    (0..n)
        .map(|k| {
            let r = root(&mut parent, k);
            *numbers[r].get_or_insert_with(|| {
                next += 1;
                next - 1
            })
        })
        .collect()
}

/// The rule the config shows a component falls back by, and its words
fn component_rule(graph: &OutputLinesGraph, components: &[usize], component: usize, config: &Config) -> Option<(FallbackRule, String)> {
    let line_of = |id: &str| graph.lines.iter().position(|l| l.id == id);
    let splitters: Vec<&OutputSplitter> =
        graph.splitters.iter().filter(|s| line_of(&s.inputs.left[0]).is_some_and(|l| components[l] == component)).collect();
    if splitters.len() > 1 {
        return Some((FallbackRule::SplitterSeveral, format!("The output lines join {} splitters. The model runs one splitter on a line.", splitters.len())));
    }
    if splitters.iter().any(|s| s.input_priority == SplitterPriority::None || s.output_priority == SplitterPriority::None) {
        return Some((FallbackRule::SplitterPriorityNone, "A splitter on the output lines has no priority. The model runs a splitter with its priorities set.".into()));
    }
    let drops = graph.drops.iter().filter(|d| line_of(&d.line).is_some_and(|l| components[l] == component));
    for drop in drops {
        if config_inserter(config, drop.inserter)
            .is_some_and(|inserter| inserter.sink.kind == "belt" && inserter.sink.drop.is_some_and(|spot| spot.front_end_position.is_some()))
        {
            return Some((FallbackRule::GraphRefused, format!(
                "Inserter {} of copy {} has sink.drop.front_end_position. Its component of output_lines falls back to the local lane.",
                drop.inserter, drop.copy
            )));
        }
        if !on_a_modelled_belt(config, drop.inserter) {
            return Some((FallbackRule::BeltNotModelled, format!("Inserter {} drops onto a belt the model does not have: it runs turbo belts with stacks of 4.", drop.inserter)));
        }
    }
    None
}

/// The section's full form, where the config states one (a `{ fallbacks }` section states none)
fn graph_of(config: &Config) -> Res<Option<OutputLinesGraph>> {
    let Some(lines) = &config.output_lines else { return Ok(None) };
    let graph = lines.decoded()?;
    Ok(Some(graph))
}

/// Refuses a graph whose copies are not the setpoint's: the lines hold the copies the import read
pub fn graph_copies_refused(config: &Config) -> Res<()> {
    let Some(graph) = graph_of(config)? else { return Ok(()) };
    if graph.lines.is_empty() && graph.drops.is_empty() {
        return Ok(());
    }
    let copies = setpoint_copies(config)?;
    if graph.copies as f64 != copies {
        return Err(format!(
            "The output lines hold {} {}, and the setpoint asks for {copies}. The run takes the output lines only at the copies they hold.",
            graph.copies,
            if graph.copies == 1 { "copy" } else { "copies" }
        ));
    }
    Ok(())
}

/// The status `hand` of each drop of the hand section, by its number's output inserter and copy, by inserter then copy
fn hand_statuses_of(g: &Geometry, outputs: &[u64]) -> Res<Vec<DropStatus>> {
    let k = outputs.len() as i64;
    let mut found: Vec<DropStatus> = Vec::new();
    for (at, _, _) in &join_of(g)?.drops {
        let entry = DropStatus { inserter: outputs[(at - 1).rem_euclid(k) as usize], copy: ((at - 1).div_euclid(k) + 1) as u64, status: Status::Hand };
        if !found.iter().any(|d| d.inserter == entry.inserter && d.copy == entry.copy) {
            found.push(entry);
        }
    }
    found.sort_by_key(|d| (d.inserter, d.copy));
    Ok(found)
}

/// The preflight: for each inserter and copy, the status the config makes its drop eligible for, from the config alone.
/// `graph` is eligibility, not coverage: a run can still refuse a component. A refusal the config shows is a fallback of
/// every drop of the component; the imported fallback records are carried, also where no line installs; a marked drop
/// that no section states is `legacy`. By inserter, then copy.
pub fn preflight(config: &Config) -> Res<Vec<DropStatus>> {
    let mut found: Vec<DropStatus> = Vec::new();
    let put = |found: &mut Vec<DropStatus>, entry: DropStatus| {
        match found.iter().position(|d| d.inserter == entry.inserter && d.copy == entry.copy) {
            // a fallback goes before any other entry for the key
            Some(k) => {
                if matches!(entry.status, Status::Fallback { .. }) {
                    found[k] = entry;
                }
            }
            None => found.push(entry),
        }
    };
    let copies;
    if let Some(lines) = &config.output_lines {
        graph_copies_refused(config)?;
        let graph = lines.decoded()?;
        copies = graph.copies;
        for f in &graph.fallbacks {
            put(&mut found, DropStatus { inserter: f.inserter, copy: f.copy, status: Status::Fallback { rule: f.rule, reason: f.reason.clone(), entity: f.entity } });
        }
        let components = components_of(&graph);
        let rules: Vec<Option<(FallbackRule, String)>> =
            (0..components.iter().copied().max().map_or(0, |m| m + 1)).map(|c| component_rule(&graph, &components, c, config)).collect();
        for drop in &graph.drops {
            let component = graph.lines.iter().position(|l| l.id == drop.line).map(|l| components[l]).ok_or(format!("output_lines: no line {}", drop.line))?;
            let status = match &rules[component] {
                None => Status::Graph,
                Some((rule, reason)) => Status::Fallback { rule: *rule, reason: reason.clone(), entity: drop.entity },
            };
            put(&mut found, DropStatus { inserter: drop.inserter, copy: drop.copy, status });
        }
    } else if config.output_belt.is_some() {
        let section = section_of(config)?.expect("stated");
        let outputs = output_inserters_of(config)?;
        for entry in hand_statuses_of(&geometry(&section, copy_spacing_of(config)?)?, &outputs)? {
            put(&mut found, entry);
        }
        copies = 0;
    } else {
        copies = setpoint_copies(config)?.ceil().max(1.0) as u64;
    }
    // a marked drop counts as covered only where the lines state it; with no section it is legacy
    if config.output_belt.is_none() {
        for inserter in marked_inserters(config) {
            for copy in 1..=copies.max(1) {
                put(&mut found, DropStatus { inserter, copy, status: Status::Legacy });
            }
        }
    }
    found.sort_by_key(|d| (d.inserter, d.copy));
    Ok(found)
}

/// The preflight of a config's JSON text, as the add-on and the WASM session give it to the worker:
/// `{"ok":true,"preflight":[{inserter, copy, eligible, rule?, reason?, entity?}, ...]}`, or `{"ok":false,"refused":...}`
pub fn preflight_text(config: &str) -> String {
    let made = serde_json::from_str::<crate::serialization::OrderedJsonValue>(config)
        .map_err(|e| format!("config: {e}"))
        .and_then(|input| crate::contracts::config::config_of_input(&input))
        .and_then(|config| preflight(&config));
    match made {
        Ok(statuses) => serde_json::json!({"ok": true, "preflight": statuses.iter().map(|s| s.value("eligible")).collect::<Vec<_>>()}).to_string(),
        Err(why) => serde_json::json!({"ok": false, "refused": why, "panic": false}).to_string(),
    }
}

/// What an install of a config's output section gives: the run of its belt where one goes in, and for `output_lines`
/// the status of each drop as the run takes it (the preflight's, with the components the run refused as fallbacks)
pub struct Outcome {
    pub installed: Option<Installed>,
    pub statuses: Option<Vec<DropStatus>>,
}

/// The output lines of a config installed into a world at the tick it stands at: the components the preflight finds
/// eligible, each refused whole where the run cannot take one of its drops (a `runtime-refused` record for every drop of
/// it, made before any traffic changes). The keys: drops by effective inserter id and copy, `inserter:<id>` of copy c at
/// (c - 1) * 100000 + id; numbers as the hand section gives them where the inserter is an output inserter.
fn install_lines(world: &mut World, labels: &mut Labels, config: &Config, graph: &OutputLinesGraph) -> Res<Outcome> {
    let mut statuses = preflight(config)?;
    let components = components_of(graph);
    let component_of = |line: &str| graph.lines.iter().position(|l| l.id == line).map(|l| components[l]);
    let outputs = output_inserters_of(config).unwrap_or_default();
    let k = outputs.len() as i64;
    let number_of = |inserter: u64, copy: u64, at: usize| -> i64 {
        match outputs.iter().position(|&o| o == inserter) {
            Some(j) => (copy as i64 - 1) * k + j as i64 + 1,
            None => (graph.copies as i64) * k + at as i64 + 1,
        }
    };
    let eligible = |s: &[DropStatus], inserter: u64, copy: u64| s.iter().any(|d| d.inserter == inserter && d.copy == copy && d.status == Status::Graph);
    let count = components.iter().copied().max().map_or(0, |m| m + 1);
    let mut kept = vec![false; count];
    for c in 0..count {
        let drops: Vec<&OutputDrop> = graph.drops.iter().filter(|d| component_of(&d.line) == Some(c)).collect();
        if drops.is_empty() || !drops.iter().all(|d| eligible(&statuses, d.inserter, d.copy)) {
            continue;
        }
        let mut refusal = None;
        for d in &drops {
            let label = format!("inserter:{}", (d.copy - 1) * 100_000 + d.inserter);
            let Some(i) = labels.inserters.iter().position(|(l, _)| *l == label) else {
                refusal = Some(format!("The run holds no inserter {} of copy {}, whose drop the output lines state.", d.inserter, d.copy));
                break;
            };
            match &world.inserters[i].drop {
                Drop::Belt { at_spot: false, .. } => {}
                Drop::Belt { .. } => {
                    refusal = Some(format!("Inserter {} of copy {} drops at a spot on a lane the copies share.", d.inserter, d.copy));
                    break;
                }
                _ => {
                    refusal = Some(format!("Inserter {} of copy {} does not drop onto a belt in the run.", d.inserter, d.copy));
                    break;
                }
            }
        }
        if refusal.is_none() {
            // the component's own model: a layout the join model cannot move is refused here, before the run
            let only = join_of_graph(graph, &components, &[c], &number_of)?;
            if let Err(e) = model_of(&only, world.tick) {
                refusal = Some(format!("The model cannot run these output lines: {e}."));
            }
        }
        match refusal {
            None => kept[c] = true,
            Some(reason) => {
                for d in drops {
                    let entry = DropStatus { inserter: d.inserter, copy: d.copy, status: Status::Fallback { rule: FallbackRule::RuntimeRefused, reason: reason.clone(), entity: d.entity } };
                    if let Some(s) = statuses.iter_mut().find(|s| s.inserter == d.inserter && s.copy == d.copy) {
                        *s = entry;
                    }
                }
            }
        }
    }
    let keep: Vec<usize> = (0..count).filter(|&c| kept[c]).collect();
    if keep.is_empty() {
        return Ok(Outcome { installed: None, statuses: Some(statuses) });
    }
    let join = join_of_graph(graph, &components, &keep, &number_of)?;
    let (mut belt, loaders, ids) = model_of(&join, world.tick)?;
    let mut named: Vec<(usize, u64, i64)> = Vec::new();
    let mut numbers: Vec<(i64, u64, u64)> =
        graph.drops.iter().enumerate().filter(|(_, d)| component_of(&d.line).is_some_and(|c| kept[c])).map(|(at, d)| (number_of(d.inserter, d.copy, at), d.inserter, d.copy)).collect();
    numbers.sort_unstable();
    for (at, inserter, copy) in numbers {
        let label = format!("inserter:{}", (copy - 1) * 100_000 + inserter);
        let i = labels.inserters.iter().position(|(l, _)| *l == label).expect("checked above");
        let Drop::Belt { traffics, .. } = &world.inserters[i].drop else { unreachable!("checked above") };
        for &t in traffics {
            let speed = world.belts.traffics[t].speed;
            world.belts.traffics[t] = Traffic { output_drop: Some(at), ..Traffic::new(speed) };
            belt.hands.add_drop(t, copy as i64);
            named.push((t, inserter, at));
        }
    }
    belt.record_evidence(&named);
    let item = world.items.iter().position(|item| item == &config.setpoint.item);
    belt.ends.item = item;
    world.belts.output_belt = Some(belt);
    labels.output_belt_lines = ids.clone();
    Ok(Outcome { installed: Some(Installed { loaders, ids }), statuses: Some(statuses) })
}

/// The judged window `[from, to)` of a run whose last tick is `last`, as the copies judge reads its run (`copiesViewOf`,
/// shared-lane-verdict.ts): the whole window cycles of the second half of the run
pub fn judged_window(last: i64, window_cycle_ticks: f64) -> (i64, i64) {
    let start = |k: f64| (k * window_cycle_ticks - 1e-9).ceil() as i64;
    let first = (last as f64 / 2.0 / window_cycle_ticks).ceil();
    let end = ((last as f64 + 1.0) / window_cycle_ticks + 1e-9).floor();
    (start(first), start(end))
}

/// The answer's `output_lines` member: each drop's status, the judged window, and every hand of the installed drops
/// that started before the window's end as it stood then (`HandRecord::at`): its ticks counted from `origin`, each event at
/// or after the end left out (null, or a stack not yet put). Every event carries its tick, so a reader cuts it back to any
/// earlier end exactly.
pub(crate) fn lines_member<'a>(statuses: &'a [DropStatus], window: (i64, i64), records: &'a [crate::output_belt_hands::HandRecord], origin: i64, ids: &'a [String], config: &'a Config) -> impl Serialize + 'a {
    use crate::output_belt_hands::HandRecord;
    use crate::serialization::written::list;
    #[derive(Serialize)]
    struct Lines<H, S> {
        hands: H,
        statuses: S,
        window: (i64, i64),
    }
    #[derive(Serialize)]
    struct LineHand<'a, S> {
        arrival: i64,
        blocked: Option<i64>,
        copy: i64,
        crossed: Option<i64>,
        free_cadence: bool,
        held: Option<i64>,
        inserter: u64,
        join: Option<HeadJoin<'a>>,
        last: Option<i64>,
        line: &'a str,
        queued: Option<i64>,
        stacks: S,
    }
    #[derive(Serialize)]
    struct Stack<'a> {
        merged: Option<i64>,
        put: i64,
        terminal: Option<Terminal<'a>>,
    }
    let (from, to) = window;
    let tick = move |t: Option<i64>| t.map(|t| t - origin);
    let hand = move |r: &HandRecord| {
        let r = r.at(to + origin);
        LineHand {
            arrival: r.arrival - origin, blocked: tick(r.blocked), copy: r.copy, crossed: tick(r.crossed), free_cadence: r.free_cadence,
            held: tick(r.held), inserter: r.inserter,
            join: r.join.map(|j| HeadJoin::of(j, ids)),
            last: tick(r.last), line: line_id(ids, r.line), queued: tick(r.queued),
            stacks: list(r.stacks.into_iter().map(move |s| Stack { merged: tick(s.merged), put: s.put - origin, terminal: s.terminal.map(|l| Terminal::of(l, ids, config)) })),
        }
    };
    Lines {
        hands: list(records.iter().filter(move |r| r.arrival - origin < to).map(hand)),
        statuses: list(statuses.iter().map(|s| s.value("status"))),
        window: (from, to),
    }
}

/// The member `lines_member` writes, compact (`members.line_events`): the lines once in `lines`, and a row for each hand,
/// `[inserter, copy, line, arrival, last, queued, held, crossed, join]` and then `put, merged, terminal` for each of its
/// stacks, a line and a terminal by their place in `lines`. The same hands, cut back alike, without `blocked` and
/// `free_cadence`, which the judge does not read (core-line-hands.ts)
pub(crate) fn line_events<'a>(statuses: &'a [DropStatus], window: (i64, i64), records: &'a [crate::output_belt_hands::HandRecord], origin: i64, ids: &'a [String], config: &'a Config) -> impl Serialize + 'a {
    use crate::output_belt_hands::HandRecord;
    use crate::serialization::written::list;
    use serde::ser::SerializeSeq;
    #[derive(Serialize)]
    struct Lines<E, L, S> {
        events: E,
        lines: L,
        statuses: S,
        window: (i64, i64),
    }
    struct Row<'a> {
        /// The record as it stood at the window's end
        hand: HandRecord,
        origin: i64,
        ids: &'a [String],
    }
    impl Serialize for Row<'_> {
        fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
            let r = &self.hand;
            let tick = |t: Option<i64>| t.map(|t| t - self.origin);
            let mut row = serializer.serialize_seq(Some(9 + 3 * r.stacks.len()))?;
            row.serialize_element(&r.inserter)?;
            row.serialize_element(&r.copy)?;
            row.serialize_element(&r.line)?;
            for t in [Some(r.arrival), r.last, r.queued, r.held, r.crossed] {
                row.serialize_element(&tick(t))?;
            }
            row.serialize_element(&r.join.map(|j| HeadJoin::of(j, self.ids)))?;
            for stack in &r.stacks {
                row.serialize_element(&(stack.put - self.origin))?;
                row.serialize_element(&tick(stack.merged))?;
                row.serialize_element(&stack.terminal)?;
            }
            row.end()
        }
    }
    let to = window.1;
    Lines {
        events: list(records.iter().filter(move |r| r.arrival - origin < to).map(move |r| Row { hand: r.at(to + origin), origin, ids })),
        lines: list((0..ids.len()).map(move |line| Terminal::of(line, ids, config))),
        statuses: list(statuses.iter().map(|s| s.value("status"))),
        window,
    }
}

fn line_id(ids: &[String], line: usize) -> &str {
    ids.get(line).map_or("", String::as_str)
}

/// The join at the head of a hand's queue, as the `output_lines` member gives it
#[derive(Serialize)]
#[serde(untagged)]
enum HeadJoin<'a> {
    SideLoad { kind: &'static str, receiver: &'a str, sender: &'a str },
    Splitter { input: &'a str, kind: &'static str, output: &'a str },
    End { kind: &'static str, line: &'a str },
}

impl<'a> HeadJoin<'a> {
    fn of(join: crate::output_belt_hands::Blocker, ids: &'a [String]) -> HeadJoin<'a> {
        use crate::output_belt_hands::Blocker;
        let id = |line| line_id(ids, line);
        match join {
            Blocker::SideLoad { sender, receiver } => HeadJoin::SideLoad { kind: "side_load", receiver: id(receiver), sender: id(sender) },
            Blocker::Splitter { input, output } => HeadJoin::Splitter { input: id(input), kind: "splitter", output: id(output) },
            Blocker::End { line } => HeadJoin::End { kind: "end", line: id(line) },
        }
    }
}

/// A line of the `output_lines` member, with the belt lane it ends on where the config names it
#[derive(Serialize)]
struct Terminal<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    belt: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lane: Option<u64>,
    line: &'a str,
}

impl<'a> Terminal<'a> {
    fn of(line: usize, ids: &'a [String], config: &Config) -> Terminal<'a> {
        let line = line_id(ids, line);
        let lane = config.output_lines.as_ref().and_then(|l| l.terminal_lanes.as_deref()).unwrap_or_default().iter().find(|t| t.line == line);
        Terminal { belt: lane.map(|t| t.belt), lane: lane.map(|t| t.lane), line }
    }
}

/// The join's layout of the section's components `keep`: its lines, side loads (the hood's side as the join's
/// `downstream`), splitters with their priorities as sides, and drops by number; the loader lines as the infinite ends
fn join_of_graph(graph: &OutputLinesGraph, components: &[usize], keep: &[usize], number_of: &dyn Fn(u64, u64, usize) -> i64) -> Res<Join> {
    let kept = |id: &str| graph.lines.iter().position(|l| l.id == id).is_some_and(|l| keep.contains(&components[l]));
    let lines: Vec<LayoutLine> = graph
        .lines
        .iter()
        .filter(|l| kept(&l.id))
        .map(|l| LayoutLine {
            id: l.id.clone(),
            length: l.length,
            feeds: l.feeds.clone(),
            end: l.end.map(|e| match e {
                LineEnd::Shut => End::Shut,
                LineEnd::Loader => End::Loader,
            }),
        })
        .collect();
    let side_loads = graph
        .side_loads
        .iter()
        .filter(|s| kept(&s.sender))
        .map(|s| LayoutSideLoad {
            sender: s.sender.clone(),
            receiver: s.receiver.clone(),
            downstream: s.side == SideLoadSide::Downstream,
            entity: match s.onto {
                ReceivingEntity::Belt => Layout::Straight,
                ReceivingEntity::UndergroundExit => Layout::Exit,
                ReceivingEntity::UndergroundEntrance => Layout::Entrance,
            },
        })
        .collect();
    let side = |p: SplitterPriority| -> Res<usize> {
        match p {
            SplitterPriority::Left => Ok(0),
            SplitterPriority::Right => Ok(1),
            SplitterPriority::None => Err("output_lines: a splitter with no priority".into()),
        }
    };
    let splitters = graph
        .splitters
        .iter()
        .filter(|s| kept(&s.inputs.left[0]))
        .map(|s| {
            Ok(LayoutSplitter {
                inputs: [s.inputs.left.clone(), s.inputs.right.clone()],
                outputs: [s.outputs.left.clone(), s.outputs.right.clone()],
                input_priority: side(s.input_priority)?,
                output_priority: side(s.output_priority)?,
            })
        })
        .collect::<Res<Vec<_>>>()?;
    let drops = graph.drops.iter().enumerate().filter(|(_, d)| kept(&d.line)).map(|(at, d)| (number_of(d.inserter, d.copy, at), d.line.clone(), d.spot)).collect();
    let infinite_end_lines = lines.iter().filter(|l| l.end == Some(End::Loader)).map(|l| l.id.clone()).collect();
    Ok(Join { lines, side_loads, splitters, drops, apart: vec![], entrances: vec![], infinite_end_lines })
}

/// Replay includes every observed line, including components that carry only a scripted stream.
#[cfg(test)]
pub(crate) fn replay_output_lines(graph: &OutputLinesGraph) -> Res<(OutputBelt, Vec<String>)> {
    let components = components_of(graph);
    let all: Vec<_> = (0..components.iter().copied().max().map_or(0, |last| last + 1)).collect();
    let join = join_of_graph(graph, &components, &all, &|_, _, at| at as i64 + 1)?;
    let (belt, _, ids) = model_of(&join, 0)?;
    Ok((belt, ids))
}

#[cfg(test)]
#[path = "output_belt_entrance_tests.rs"]
mod entrance_tests;

#[cfg(test)]
#[path = "output_belt_tunnel_tests.rs"]
mod tunnel_tests;

#[cfg(test)]
#[path = "output_belt_form_tests.rs"]
mod form_tests;

#[cfg(test)]
#[path = "output_lines_preflight_tests.rs"]
mod preflight_tests;

#[cfg(test)]
#[path = "output_lines_model_tests.rs"]
mod model_tests;

#[cfg(test)]
#[path = "output_belt_join_cells_tests.rs"]
mod join_cells_tests;

#[cfg(test)]
#[path = "output_belt_drop_tile_tests.rs"]
mod drop_tile_tests;

#[path = "output_swing_limit.rs"]
pub(crate) mod swing_limit;

#[cfg(test)]
#[path = "output_swing_limit_tests.rs"]
mod output_swing_limit_tests;
