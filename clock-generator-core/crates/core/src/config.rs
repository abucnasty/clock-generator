//! Config and construction entry points and the shared clock-window calculations.
#![forbid(unsafe_code)]

pub use crate::game_data::{FactorioGameData, RadiusTable};
pub use crate::build::{
    build_for_run, build_of, build_of_copies, build_of_with_every_lane_dead_end, seed_moving_phases,
    world_of, world_of_in, Build, Labels, Single, TakerOrder,
};
pub(crate) use crate::build::world_on_period;
pub use crate::contracts::config::{
    parse_config, BeltConfig, ChestConfig, Config, DrillConfig, DrillOverrides, DrillsConfig, DrillTargetConfig,
    DropSpot, EnableControl, End, InserterConfig, InserterOverrides, LaneConfig, LaneEndConfig, MachineConfig, Range,
};
pub(crate) use crate::contracts::config::{config_input, config_of_input};
#[cfg(test)]
pub use crate::contracts::config::config_of_value;

use crate::world::ControlKind;

type Res<T> = Result<T, String>;

/// Construct the clock of this duration. The decimal search applies only when the duration has no exact pair.
pub(crate) fn clock_kind(w: f64, ranges: &[(f64, f64)], exact: Option<crate::fraction::Fraction>, dark_until: i64) -> Res<ControlKind> {
    let (window_cycle_ticks, scale, starts, ends) = if w.fract() == 0.0 {
        clock_windows(w, ranges)?
    } else {
        let pair = match exact {
            Some(period) => exact_subtick_clock(period),
            None => subtick_clock_for_window_cycle(w),
        };
        let Some((p, q)) = pair else {
            return Ok(ControlKind::FloatClock(crate::world::FloatClock { period: w, ranges: merged_clock_windows(ranges), offset: 0, dark_until }));
        };
        if p == 0 {
            return Err(format!("a part-tick clock of {w} ticks, whose p/q has p = 0"));
        }
        scaled_clock_windows(p, q, ranges)
    };
    Ok(ControlKind::Clock { window_cycle_ticks, scale, starts, ends, offset: 0, dark_until, memo: Default::default() })
}

/// A clock's windows as `ClockWindows` keeps them (enable-control.ts 171-186): sorted by start (stable), merged where a
/// start is not past the last end, an end past the window cycle kept (a configured clock's ranges come clamped by its
/// factory, a planner's do not; no position reaches past the cycle, so both answer alike); then (window cycle, scale,
/// starts, ends) as `clock_ask` reads them: on a whole-tick window cycle (scale 1) each window as the whole ticks inside it
/// (`wholeBounds`, as the exported deciders are open for and the run cache answers), one with none dropped; else the whole
/// 1/q ticks of each window on p/q ticks (`SubtickPositions`).
pub fn clock_windows(w: f64, ranges: &[(f64, f64)]) -> Res<(i64, i64, Vec<i64>, Vec<i64>)> {
    if !(w.is_finite() && w > 0.0) {
        return Err(format!("a clock on a window cycle of {w} ticks"));
    }
    let (w, scale) = if w.fract() == 0.0 && w < 2f64.powi(53) {
        (w as i64, 1)
    } else {
        // a p/q-tick window cycle (`SubtickPositions`): each merged window as the whole 1/q ticks inside it
        let (p, q) = subtick_clock_for_window_cycle(w).ok_or("a part-tick clock with no small p/q (the float path)")?;
        if p == 0 {
            // a window cycle under 1e-6 ticks: TypeScript's positions are then NaN (a modulus of 0); the core's would divide by 0
            return Err(format!("a part-tick clock of {w} ticks, whose p/q has p = 0"));
        }
        (p, q)
    };
    Ok(scaled_clock_windows(w, scale, ranges))
}

pub(crate) fn merged_clock_windows(ranges: &[(f64, f64)]) -> Vec<(f64, f64)> {
    let mut sorted = ranges.to_vec();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut merged: Vec<(f64, f64)> = Vec::new();
    for (start, end) in sorted {
        match merged.last_mut() {
            Some(last) if start <= last.1 => last.1 = last.1.max(end),
            _ => merged.push((start, end)),
        }
    }
    merged
}

fn scaled_clock_windows(period: i64, scale: i64, ranges: &[(f64, f64)]) -> (i64, i64, Vec<i64>, Vec<i64>) {
    let (starts, ends) = merged_clock_windows(ranges).into_iter()
        .filter_map(|(s, e)| whole_bounds(s * scale as f64, e * scale as f64)).unzip();
    (period, scale, starts, ends)
}

/// The exact pair takes precedence over the decimal search, even when it cannot fit a subtick clock.
pub(crate) fn exact_subtick_clock(period: crate::fraction::Fraction) -> Option<(i64, i64)> {
    let (p, q) = (period.numerator(), period.denominator());
    ((2.0..=1000.0).contains(&q) && p * q < 2147483648.0).then_some((p as i64, q as i64))
}

/// `subtickClockForWindowCycle` (common/subtick-window-cycle.ts 19-36) from the float alone (no run gives the exact
/// ratio): a window cycle that is not whole as p/q ticks, the first q of 2 to 1000 with p = `Math.round(w q)` within 1e-6
/// of it and p q under 2^31; none for a whole one or where no q fits
pub fn subtick_clock_for_window_cycle(w: f64) -> Option<(i64, i64)> {
    if w.fract() == 0.0 {
        return None;
    }
    (2..=1000i64).find_map(|q| {
        let p = crate::numbers::js_round(w * q as f64);
        ((p / q as f64 - w).abs() < 1e-6 && p * (q as f64) < 2f64.powi(31)).then_some((p as i64, q))
    })
}

/// `wholeBounds` (subtick-window-cycle.ts 42-46): the whole values inside a window with these bounds, rounded inward
fn whole_bounds(start: f64, end: f64) -> Option<(i64, i64)> {
    let (s, e) = ((start - 1e-9).ceil(), (end + 1e-9).floor());
    (s <= e).then_some((s as i64, e as i64))
}
