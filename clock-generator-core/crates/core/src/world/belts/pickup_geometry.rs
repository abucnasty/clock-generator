use serde_json::Value;

/// Calibrated belt pickup approach in units of 1/256 tile.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PickupLayout {
    SideStraight,
    SideEntrance,
    SideExit,
    FrontEntrance,
    FrontExit,
    OverHoodExit,
    FrontStraightEnd,
}

impl PickupLayout {
    fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "side-straight" => Self::SideStraight,
            "side-entrance" => Self::SideEntrance,
            "side-exit" => Self::SideExit,
            "front-entrance" => Self::FrontEntrance,
            "front-exit" => Self::FrontExit,
            "over-hood-exit" => Self::OverHoodExit,
            "front-straight-end" => Self::FrontStraightEnd,
            _ => return None,
        })
    }
}

/// Where a stack lies from an inserter whose pickup position is one tile away, in the arm's pickup-facing frame: to the
/// side and ahead, in 1/256 tile. In line with the belt the lanes lie on either side of the arm, the preferred lane's
/// side taken as positive (an arm moves alike to either side).
fn displacement(layout: PickupLayout, preferred: u8, lane: usize, position: f64) -> (f64, f64) {
    let on_preferred = lane + 1 == usize::from(preferred);
    let in_line = |ahead: f64| (if on_preferred { 60.0 } else { -60.0 }, ahead);
    match layout {
        PickupLayout::SideStraight | PickupLayout::SideEntrance | PickupLayout::SideExit => {
            let end = if layout == PickupLayout::SideEntrance {
                0.0
            } else {
                128.0
            };
            (
                end - position,
                if on_preferred { 196.0 } else { 316.0 },
            )
        }
        PickupLayout::FrontEntrance => in_line(256.0 + position),
        PickupLayout::FrontExit | PickupLayout::FrontStraightEnd => in_line(128.0 + position),
        PickupLayout::OverHoodExit => in_line(384.0 - position),
    }
}

fn target_radius(layout: PickupLayout, preferred: u8, lane: usize, position: f64) -> f64 {
    let (x, y) = displacement(layout, preferred, lane, position);
    // Normalize before squaring to reproduce the model’s two-argument Math.hypot rounding.
    let scale = x.abs().max(y.abs());
    let a = x / scale;
    let b = y / scale;
    scale * (a * a + b * b).sqrt()
}

// See https://netlib.org/fdlibm/ for the original kernels and quadrant reduction.
// Polynomial coefficients and compensated operations from Sun's fdlibm kernels
// k_sin.c, k_cos.c and e_rem_pio2.c. Only the first quadrant occurs in a pickup arc.
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
// Developed at SunSoft, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this software is freely
// granted, provided that this notice is preserved.
fn bend_sin_cos(angle: f64) -> (f64, f64) {
    // Valid outer and inner positions yield angles in [0, π/2).
    debug_assert!((0.0..std::f64::consts::FRAC_PI_2).contains(&angle));
    let complement = angle > std::f64::consts::FRAC_PI_4;
    let (x, tail) = if complement {
        let first = angle - 1.57079632673412561417;
        let second = 6.07710050650619224932e-11;
        let reduced = first - second;
        (reduced, (first - reduced) - second)
    } else {
        (angle, 0.0)
    };
    let z = x * x;
    let v = z * x;
    let sin_poly = 8.33333333332248946124e-3
        + z * (-1.98412698298579493134e-4
            + z * (2.75573137070700676789e-6 + z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10)));
    let s1 = -1.66666666666666324348e-1;
    let sin = if complement {
        x - ((z * (0.5 * tail - v * sin_poly) - tail) - v * s1)
    } else {
        x + v * (s1 + z * sin_poly)
    };
    let cos_poly = z
        * (4.16666666666666019037e-2
            + z * (-1.38888888888741095749e-3
                + z * (2.48015872894767294178e-5
                    + z * (-2.75573143513906633035e-7
                        + z * (2.08757232129817482790e-9 + z * -1.13596475577881948265e-11)))));
    let half = z * 0.5;
    let q = if x.abs() < 0.3 {
        0.0
    } else if x.abs() > 0.78125 {
        0.28125
    } else {
        f64::from_bits((x.abs().to_bits() - (2u64 << 52)) & 0xffffffff00000000)
    };
    let cos = (1.0 - q) - ((half - q) - (z * cos_poly - x * tail));
    if complement {
        (cos, -sin)
    } else {
        (sin, cos)
    }
}

type Res<T> = Result<T, String>;
type LayoutRows = Vec<(String, Vec<Vec<Vec<f64>>>)>;

/// Built-in belt geometry or a caller-supplied table in the original wire format.
pub struct RadiusTable {
    pub source_commit: String,
    layouts: Option<LayoutRows>,
}

impl RadiusTable {
    /// Compute the historical pickup model at the chosen stack position.
    pub fn builtin() -> Self {
        Self {
            source_commit: "476ee8f5e08d721d83457cf4a57c3e22f8493a84".into(),
            layouts: None,
        }
    }

    pub fn parse(text: &str) -> Res<RadiusTable> {
        let v: Value = serde_json::from_str(text).map_err(|e| format!("radius table: {e}"))?;
        let bits = |x: &Value| -> Res<f64> {
            let t = x
                .as_str()
                .and_then(|t| t.strip_prefix("0x"))
                .ok_or("radius table: a value that is no bit pattern")?;
            u64::from_str_radix(t, 16)
                .map(f64::from_bits)
                .map_err(|e| format!("radius table: {e}"))
        };
        let list =
            |x: &Value| -> Res<Vec<Value>> { x.as_array().cloned().ok_or("radius table: a list expected".into()) };
        let mut layouts = Vec::new();
        for l in list(&v["layouts"])? {
            let name = l["layout"]
                .as_str()
                .ok_or("radius table: a layout without a name")?
                .to_string();
            let by_preferred = list(&l["radius"])?
                .iter()
                .map(|p| {
                    list(p)?
                        .iter()
                        .map(|lane| list(lane)?.iter().map(bits).collect::<Res<Vec<f64>>>())
                        .collect::<Res<Vec<_>>>()
                })
                .collect::<Res<Vec<_>>>()?;
            layouts.push((name, by_preferred));
        }
        Ok(RadiusTable {
            source_commit: v["source_commit"].as_str().unwrap_or("").to_string(),
            layouts: Some(layouts),
        })
    }

    pub(crate) fn pickup(&self, name: &str, preferred: u8, lengths: impl Iterator<Item = f64>) -> Res<PickupRadius> {
        if let Some(layouts) = &self.layouts {
            let mut rows = Vec::new();
            for (lane, length) in lengths.enumerate() {
                let layout = &layouts
                    .iter()
                    .find(|(layout, _)| layout == name)
                    .ok_or_else(|| format!("the radius table has no layout {name}"))?
                    .1;
                let row = preferred
                    .checked_sub(1)
                    .and_then(|i| layout.get(usize::from(i)))
                    .and_then(|p| p.get(lane))
                    .ok_or_else(|| format!("the radius table has no lane {} of {name}", lane + 1))?;
                check_length(name, lane, row.len(), length)?;
                rows.push(row.clone());
            }
            return Ok(PickupRadius::from_rows(rows));
        }
        let layout = PickupLayout::from_name(name).ok_or_else(|| format!("the radius table has no layout {name}"))?;
        for (lane, length) in lengths.enumerate() {
            if !(1..=2).contains(&preferred) || lane >= 2 {
                return Err(format!("the radius table has no lane {} of {name}", lane + 1));
            }
            check_length(name, lane, layout.positions(lane), length)?;
        }
        Ok(PickupRadius { geometry: Geometry::Builtin { layout, preferred }, beyond: 0.0 })
    }
}

fn check_length(name: &str, lane: usize, positions: usize, length: f64) -> Res<()> {
    if positions as f64 != length {
        return Err(format!(
            "the radius table's {name} lane {} holds {positions} positions, the lane {length}",
            lane + 1
        ));
    }
    Ok(())
}

impl PickupLayout {
    fn positions(self, lane: usize) -> usize {
        assert!(lane < 2, "pickup lane {lane} outside the belt");
        match self {
            Self::SideStraight | Self::FrontStraightEnd => 256,
            _ => 128,
        }
    }
}

/// How far each lane of a bend runs from the middle of the tile, in 1/256 tile. A straight belt cuts it off to 60. Every
/// value from 60.08 to 60.30 gives the recorded pickups at bends; 0.235 tile lies in that range.
const BEND_LANE_OFFSET: f64 = 0.235 * 256.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BendApproach {
    Upstream,
    OpenSide,
    Terminal,
}

#[derive(Debug, Clone, PartialEq)]
struct Bend {
    right: bool,
    approach: BendApproach,
    lines: Vec<u8>,
}

impl Bend {
    fn is_outer(&self, lane: usize) -> bool {
        self.right == (self.lines[lane] == 1)
    }

    fn positions(&self, lane: usize) -> usize {
        if self.is_outer(lane) { 295 } else { 106 }
    }

    /// Transverse and forward displacement from the inserter, in the arm's pickup-facing frame. The positions of a lane
    /// share the quarter turn evenly, and a stack stands on whole 1/256 tiles, cut off towards the corner that the belt
    /// turns about.
    fn displacement(&self, lane: usize, position: f64) -> (f64, f64) {
        let radius = 128.0 + if self.is_outer(lane) { BEND_LANE_OFFSET } else { -BEND_LANE_OFFSET };
        let (sin, cos) = bend_sin_cos(position / self.positions(lane) as f64 * std::f64::consts::FRAC_PI_2);
        let x = -128.0 + (radius * cos).trunc();
        let y = 128.0 - (radius * sin).trunc();
        let world_x = if self.right { x } else { -x };
        match self.approach {
            BendApproach::Upstream => (world_x, y + 256.0),
            BendApproach::OpenSide => (if self.right { y } else { -y }, 256.0 - x),
            BendApproach::Terminal => (-world_x, 256.0 - y),
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Geometry {
    Builtin { layout: PickupLayout, preferred: u8 },
    Bend(Bend),
    Rows(Vec<Vec<f64>>),
}

/// An arm’s geometry. Raw worlds may always supply their own distance rows.
#[derive(Debug, Clone, PartialEq)]
pub struct PickupRadius {
    geometry: Geometry,
    /// How much further than one tile the inserter stands from its pickup position, in 1/256 tile
    beyond: f64,
}

impl PickupRadius {
    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        match &self.geometry {
            Geometry::Builtin { .. } => 0,
            Geometry::Bend(bend) => bend.lines.len(),
            Geometry::Rows(rows) => crate::world::clone_bytes::nested_bytes(rows),
        }
    }

    pub fn from_rows(rows: Vec<Vec<f64>>) -> Self {
        Self { geometry: Geometry::Rows(rows), beyond: 0.0 }
    }

    /// The place a layout names, for an arm that turns and extends from an inserter `reach` tiles from its pickup position
    pub(crate) fn of_layout(name: &str, preferred: u8, reach: f64) -> Res<Self> {
        let layout = PickupLayout::from_name(name).ok_or_else(|| format!("no pickup geometry for the layout {name}"))?;
        Ok(Self { geometry: Geometry::Builtin { layout, preferred }, beyond: (reach - 1.0) * 256.0 })
    }

    /// A bend whose lanes name their physical lines, for an inserter `reach` tiles from its pickup position
    pub(crate) fn mapped_bend(layout: &str, lines: Vec<u8>, reach: f64) -> Self {
        let approach = if layout.ends_with("-upstream") {
            BendApproach::Upstream
        } else if layout.ends_with("-open-side") {
            BendApproach::OpenSide
        } else {
            BendApproach::Terminal
        };
        Self { geometry: Geometry::Bend(Bend { right: layout.starts_with("bend-right-"), approach, lines }), beyond: (reach - 1.0) * 256.0 }
    }

    pub(crate) fn is_mapped_bend(&self) -> bool { matches!(self.geometry, Geometry::Bend(_)) }

    /// Which path is searched first, from an inserter's first search on: the outer one, and the inner one where the belt
    /// ends. The game works it out when an inserter takes the belt as its pickup target.
    pub(crate) fn bend_search_lane(&self) -> Option<usize> {
        let Geometry::Bend(bend) = &self.geometry else { return None };
        let outer = bend.approach != BendApproach::Terminal;
        bend.lines.iter().position(|&line| (bend.right == (line == 1)) == outer)
    }

    /// (angle, radius) of a stack at `position` (1/256 tile from the lane's end) as a turning arm reaches it: in turns from
    /// its pickup direction, and in tiles
    pub(crate) fn place(&self, lane: usize, position: f64) -> (f64, f64) {
        let (side, ahead) = match &self.geometry {
            Geometry::Builtin { layout, preferred } => displacement(*layout, *preferred, lane, position),
            Geometry::Bend(bend) => bend.displacement(lane, position),
            Geometry::Rows(_) => unreachable!("distance rows give a turning arm no angle"),
        };
        let ahead = ahead + self.beyond;
        (libm::atan2(side, ahead) / std::f64::consts::TAU, libm::hypot(side, ahead) / 256.0)
    }

    /// The distance the calibrated arm extends to, in 1/256 tile. Its inserter stands one tile from its pickup position
    pub(crate) fn target(&self, lane: usize, position: f64) -> f64 {
        let length = match &self.geometry {
            Geometry::Builtin { layout, .. } => layout.positions(lane),
            Geometry::Bend(bend) => bend.positions(lane),
            Geometry::Rows(rows) => rows[lane].len(),
        };
        assert!(
            position >= 0.0 && position.fract() == 0.0 && (position as usize) < length,
            "a stack at {position}, outside the radius table"
        );
        match &self.geometry {
            Geometry::Builtin { layout, preferred } => target_radius(*layout, *preferred, lane, position),
            Geometry::Bend(_) => self.place(lane, position).1 * 256.0,
            Geometry::Rows(rows) => rows[lane][position as usize],
        }
    }

    /// The part response has always exposed every row in full.
    pub(crate) fn rows(&self, lanes: usize) -> std::borrow::Cow<'_, [Vec<f64>]> {
        match &self.geometry {
            Geometry::Rows(rows) => std::borrow::Cow::Borrowed(rows),
            Geometry::Bend(bend) => std::borrow::Cow::Owned((0..lanes)
                .map(|lane| (0..bend.positions(lane)).map(|position| self.target(lane, position as f64)).collect())
                .collect()),
            Geometry::Builtin { layout, preferred } => std::borrow::Cow::Owned(
                (0..lanes)
                    .map(|lane| {
                        (0..layout.positions(lane))
                            .map(|p| target_radius(*layout, *preferred, lane, p as f64))
                            .collect()
                    })
                    .collect(),
            ),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORACLE: &str = include_str!("../../../tests/fixtures/pickup-radius.json");

    #[test]
    fn computes_every_historical_radius_word() {
        let supplied = RadiusTable::parse(ORACLE).unwrap();
        let computed = RadiusTable::builtin();
        assert_eq!(supplied.source_commit, computed.source_commit);
        let mut count = 0;
        for (name, near) in supplied.layouts.as_ref().unwrap() {
            for (index, lanes) in near.iter().enumerate() {
                let radius = computed
                    .pickup(name, index as u8 + 1, lanes.iter().map(|r| r.len() as f64))
                    .unwrap();
                for (lane, expected) in lanes.iter().enumerate() {
                    for (position, word) in expected.iter().enumerate() {
                        assert_eq!(
                            radius.target(lane, position as f64).to_bits(),
                            word.to_bits(),
                            "{name} {index} {lane} {position}"
                        );
                        count += 1;
                    }
                }
            }
        }
        assert_eq!(count, 3584);
    }

    #[test]
    fn positions_are_whole_and_inside_the_chosen_lane() {
        let radius = RadiusTable::builtin()
            .pickup("side-entrance", 1, [128.0, 128.0].into_iter())
            .unwrap();
        assert_eq!(radius.target(1, -0.0).to_bits(), radius.target(1, 0.0).to_bits());
        assert!(radius.target(0, 127.0).is_finite() && radius.target(1, 127.0).is_finite());
        for invalid in [-1.0, 0.5, 128.0, f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
            assert!(std::panic::catch_unwind(|| radius.target(1, invalid)).is_err());
        }
        let builtin = RadiusTable::builtin();
        assert!(builtin.pickup("unknown", 1, [256.0].into_iter()).is_err());
        assert!(builtin.pickup("side-exit", 3, [128.0].into_iter()).is_err());
        assert!(builtin.pickup("side-exit", 1, [128.0; 3].into_iter()).is_err());
        assert!(builtin.pickup("side-exit", 1, [127.0].into_iter()).is_err());
    }

    fn place(layout: &str, preferred: u8, reach: f64, lane: usize, position: f64) -> (f64, f64) {
        PickupRadius::of_layout(layout, preferred, reach).unwrap().place(lane, position)
    }

    #[test]
    fn a_turning_arm_reaches_a_stack_beside_the_belt_by_its_lane_and_its_position_along_the_belt() {
        let (angle, radius) = place("side-straight", 1, 1.0, 0, 192.0);
        assert!((angle * 360.0 + 18.0835).abs() < 1e-3 && (radius - 0.80541).abs() < 1e-5, "{angle} {radius}");
        assert_eq!(place("side-straight", 1, 1.0, 1, 128.0), (0.0, 316.0 / 256.0));
        assert_eq!(place("side-straight", 1, 2.0, 1, 128.0), (0.0, 1.0 + 316.0 / 256.0));
    }

    #[test]
    fn in_line_with_the_belt_a_stack_lies_ahead_and_the_two_lanes_on_either_side_of_the_arm() {
        // how far ahead a stack at 64 lies: behind the hood, at the end of the belt, and coming on over the hood
        for (layout, ahead) in [("front-entrance", 320.0), ("front-exit", 192.0), ("front-straight-end", 192.0), ("over-hood-exit", 320.0)] {
            for (reach, further) in [(1.0, 0.0), (2.0, 256.0)] {
                let (angle, radius) = place(layout, 1, reach, 0, 64.0);
                let (side, forward) = (radius * 256.0 * libm::sin(angle * std::f64::consts::TAU), radius * 256.0 * libm::cos(angle * std::f64::consts::TAU));
                assert!((side - 60.0).abs() < 1e-9 && (forward - ahead - further).abs() < 1e-9, "{layout} {reach}: {side} {forward}");
                assert_eq!(place(layout, 1, reach, 1, 64.0), (-angle, radius), "{layout}: the other lane");
                assert_eq!(place(layout, 2, reach, 1, 64.0), (angle, radius), "{layout}: a mirrored inserter");
            }
        }
        // over the hood a stack further from its lane's end lies nearer to the inserter, in front of the belt further away
        assert!(place("over-hood-exit", 1, 1.0, 0, 100.0).1 < place("over-hood-exit", 1, 1.0, 0, 0.0).1);
        assert!(place("front-exit", 1, 1.0, 0, 100.0).1 > place("front-exit", 1, 1.0, 0, 0.0).1);
    }

    /// The forward and transverse distance from the corner that the belt turns about, in 1/256 tile
    #[test]
    fn at_a_bend_the_positions_share_the_quarter_turn_and_a_stack_stands_on_whole_units() {
        let from_corner = |lane: usize, position: f64| {
            let (angle, radius) = PickupRadius::mapped_bend("bend-right-upstream", vec![1, 2], 1.0).place(lane, position);
            let (side, ahead) = (radius * 256.0 * libm::sin(angle * std::f64::consts::TAU), radius * 256.0 * libm::cos(angle * std::f64::consts::TAU));
            [side + 128.0, 384.0 - ahead].map(|at| { assert!((at - at.round()).abs() < 1e-9, "{at}"); at.round() })
        };
        // both ends of the outer lane, and three places of it at which the recorded hands stood
        assert_eq!([0.0, 182.0, 214.0, 263.0].map(|p| from_corner(0, p)), [[188.0, 0.0], [106.0, 155.0], [78.0, 170.0], [31.0, 185.0]]);
        assert_eq!([0.0, 53.0].map(|p| from_corner(1, p)), [[67.0, 0.0], [47.0, 47.0]]);
    }

    #[test]
    fn at_a_bend_a_longer_reach_puts_every_stack_that_much_further_ahead() {
        for layout in ["bend-right-upstream", "bend-left-open-side", "bend-right-terminal"] {
            for (lane, position) in [(0, 10.0), (0, 100.0), (1, 10.0), (1, 100.0)] {
                let at = |reach| {
                    let (angle, radius) = PickupRadius::mapped_bend(layout, vec![1, 2], reach).place(lane, position);
                    (radius * libm::sin(angle * std::f64::consts::TAU), radius * libm::cos(angle * std::f64::consts::TAU))
                };
                let (near, far) = (at(1.0), at(2.0));
                assert!((far.0 - near.0).abs() < 1e-12 && (far.1 - near.1 - 1.0).abs() < 1e-12, "{layout} {lane} {position}: {near:?} {far:?}");
            }
        }
    }

    #[test]
    fn an_explicit_table_keeps_custom_rows_and_the_first_duplicate() {
        let empty = RadiusTable::parse(r#"{"layouts":[]}"#).unwrap();
        assert_eq!(
            empty.pickup("side-straight", 1, [256.0].into_iter()).unwrap_err(),
            "the radius table has no layout side-straight"
        );
        let table = RadiusTable::parse(r#"{"layouts":[{"layout":"custom","radius":[[["0x8000000000000000","0x7ff8000000000001"]]]},{"layout":"custom","radius":[]}]}"#).unwrap();
        assert_eq!(table.source_commit, "");
        let radius = table.pickup("custom", 1, [2.0].into_iter()).unwrap();
        assert_eq!(radius.target(0, 0.0).to_bits(), (-0.0f64).to_bits());
        assert_eq!(radius.target(0, 1.0).to_bits(), 0x7ff8000000000001);
        assert_eq!(
            table.pickup("custom", 1, [3.0].into_iter()).unwrap_err(),
            "the radius table's custom lane 1 holds 2 positions, the lane 3"
        );
    }
}
