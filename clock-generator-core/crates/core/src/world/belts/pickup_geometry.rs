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
    BendRightUpstream,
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
            "bend-right-upstream" => Self::BendRightUpstream,
            "front-straight-end" => Self::FrontStraightEnd,
            _ => return None,
        })
    }
}

fn displacement(layout: PickupLayout, preferred: u8, lane: usize, position: f64) -> (f64, f64) {
    match layout {
        PickupLayout::BendRightUpstream => {
            let radius = if lane == 0 { 188.0 } else { 68.0 };
            let angle = position / radius;
            let (sin, cos) = bend_sin_cos(angle);
            (-128.0 + radius * cos, 384.0 - radius * sin)
        }
        PickupLayout::SideStraight | PickupLayout::SideEntrance | PickupLayout::SideExit => {
            let end = if layout == PickupLayout::SideEntrance {
                0.0
            } else {
                128.0
            };
            (
                end - position,
                if lane + 1 == usize::from(preferred) {
                    196.0
                } else {
                    316.0
                },
            )
        }
        PickupLayout::FrontEntrance => (-256.0 - position, 60.0),
        PickupLayout::FrontExit | PickupLayout::FrontStraightEnd => (-128.0 - position, 60.0),
        PickupLayout::OverHoodExit => (384.0 - position, 60.0),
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
        Ok(PickupRadius(Geometry::Builtin { layout, preferred }))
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
            Self::BendRightUpstream => {
                if lane == 0 {
                    295
                } else {
                    106
                }
            }
            _ => 128,
        }
    }
}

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
    fn radius(&self, lane: usize) -> f64 {
        if self.right == (self.lines[lane] == 1) { 188.0 } else { 68.0 }
    }

    fn positions(&self, lane: usize) -> usize {
        if self.radius(lane) == 188.0 { 295 } else { 106 }
    }

    /// Transverse and forward displacement from the inserter, in the arm's pickup-facing frame.
    fn displacement(&self, lane: usize, position: f64) -> (f64, f64) {
        let radius = self.radius(lane);
        let (sin, cos) = bend_sin_cos(position / radius);
        let x = -128.0 + radius * cos;
        let y = 128.0 - radius * sin;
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
pub struct PickupRadius(Geometry);

impl PickupRadius {
    pub(crate) fn continuation_clone_bytes(&self) -> usize {
        match &self.0 {
            Geometry::Builtin { .. } => 0,
            Geometry::Bend(bend) => bend.lines.len(),
            Geometry::Rows(rows) => crate::world::clone_bytes::nested_bytes(rows),
        }
    }

    pub fn from_rows(rows: Vec<Vec<f64>>) -> Self {
        Self(Geometry::Rows(rows))
    }

    pub(crate) fn mapped_bend(layout: &str, lines: Vec<u8>) -> Self {
        let approach = if layout.ends_with("-upstream") {
            BendApproach::Upstream
        } else if layout.ends_with("-open-side") {
            BendApproach::OpenSide
        } else {
            BendApproach::Terminal
        };
        Self(Geometry::Bend(Bend { right: layout.starts_with("bend-right-"), approach, lines }))
    }

    pub(crate) fn is_mapped_bend(&self) -> bool { matches!(self.0, Geometry::Bend(_)) }

    /// Which path is searched first once the arm is moving. The first search at the release pose instead follows
    /// the lane order. Through and terminal bends reach the two arcs from different sides.
    pub(crate) fn bend_search_lane(&self) -> Option<usize> {
        let Geometry::Bend(bend) = &self.0 else { return None };
        let outer = bend.approach != BendApproach::Terminal;
        bend.lines.iter().position(|&line| (bend.right == (line == 1)) == outer)
    }

    pub(crate) fn bend_target(&self, lane: usize, position: f64) -> Option<(f64, f64)> {
        let Geometry::Bend(bend) = &self.0 else { return None };
        let (x, y) = bend.displacement(lane, position);
        Some((libm::atan2(x, y) / std::f64::consts::TAU, libm::hypot(x, y) / 256.0))
    }

    pub(crate) fn target(&self, lane: usize, position: f64) -> f64 {
        let length = match &self.0 {
            Geometry::Builtin { layout, .. } => layout.positions(lane),
            Geometry::Bend(bend) => bend.positions(lane),
            Geometry::Rows(rows) => rows[lane].len(),
        };
        assert!(
            position >= 0.0 && position.fract() == 0.0 && (position as usize) < length,
            "a stack at {position}, outside the radius table"
        );
        match &self.0 {
            Geometry::Builtin { layout, preferred } => target_radius(*layout, *preferred, lane, position),
            Geometry::Bend(_) => self.bend_target(lane, position).expect("a bend").1 * 256.0,
            Geometry::Rows(rows) => rows[lane][position as usize],
        }
    }

    /// The part response has always exposed every row in full.
    pub(crate) fn rows(&self, lanes: usize) -> std::borrow::Cow<'_, [Vec<f64>]> {
        match &self.0 {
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
        assert_eq!(count, 4386);
    }

    #[test]
    fn positions_are_whole_and_inside_the_chosen_lane() {
        let radius = RadiusTable::builtin()
            .pickup("bend-right-upstream", 1, [295.0, 106.0].into_iter())
            .unwrap();
        assert_eq!(radius.target(1, -0.0).to_bits(), radius.target(1, 0.0).to_bits());
        assert!(radius.target(0, 294.0).is_finite() && radius.target(1, 105.0).is_finite());
        for invalid in [-1.0, 0.5, 106.0, f64::INFINITY, f64::NEG_INFINITY, f64::NAN] {
            assert!(std::panic::catch_unwind(|| radius.target(1, invalid)).is_err());
        }
        let builtin = RadiusTable::builtin();
        assert!(builtin.pickup("unknown", 1, [256.0].into_iter()).is_err());
        assert!(builtin.pickup("side-exit", 3, [128.0].into_iter()).is_err());
        assert!(builtin.pickup("side-exit", 1, [128.0; 3].into_iter()).is_err());
        assert!(builtin.pickup("side-exit", 1, [127.0].into_iter()).is_err());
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
