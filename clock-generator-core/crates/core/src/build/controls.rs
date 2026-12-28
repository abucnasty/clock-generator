//! Configured inserter and drill override resolution.
use super::{Build, Res};
use crate::config::clock_kind;
use crate::contracts::config::EnableControl;
use crate::world::{Control, ControlKind};

/// The run's window cycle, which a window without one of its own counts on: its ticks, and its exact ratio where it has one
pub type WindowCycle = (f64, Option<crate::fraction::Fraction>);

/// The always control, as fromConfig gives every inserter
pub(super) fn always() -> Control {
    Control { is_game_clock: false, looks_ahead: true, decider_build_order: None, kind: ControlKind::Always }
}

/// The control coldControlledTrialBuild puts an inserter on from its config's override (ConfigurableEnableControlFactory),
/// after `resetAll(true)`: a clock of the game on a whole-tick window cycle starts at tick 0, dark for its latency
pub(super) fn control_of(id: &str, c: &Option<EnableControl>, exact: Option<crate::fraction::Fraction>, window_cycle: Option<WindowCycle>) -> Res<Control> {
    let Some(c) = c else { return Err(format!("{id}: planning control (no override)")) };
    match c.mode.as_str() {
        "ALWAYS" => Ok(always()),
        "CLOCKED" => {
            let (w, matching) = match (c.window_cycle_ticks, window_cycle) {
                (Some(w), _) => (w, exact.filter(|p| p.to_decimal() == w)),
                (None, Some(run)) => run,
                (None, None) => return Err(format!("{id}: a clock on the plan's window cycle")),
            };
            if !(w.is_finite() && w > 0.0) {
                return Err(format!("{id}: a clock on a window cycle of {w} ticks"));
            }
            let latency = c.latency_ticks.unwrap_or(0.0);
            if !(latency.fract() == 0.0 && latency.abs() < 2f64.powi(53)) {
                return Err(format!("{id}: a clock latency that is not whole"));
            }
            // the configurable factory clamps each window's end to the window cycle (configurable-enable-control-factory.ts
            // 113-121); the planner's factory does not
            let ranges: Vec<(f64, f64)> = c.ranges.iter().flatten().map(|r| (r.start, r.end.min(w))).collect();
            let kind = clock_kind(w, &ranges, matching, latency as i64).map_err(|e| format!("{id}: {e}"))?;
            Ok(Control {
                is_game_clock: true,
                looks_ahead: true,
                decider_build_order: c.decider_build_order,
                kind,
            })
        }
        "AUTO" => Err(format!("{id}: planning control")),
        other => Err(format!("{id}: a {other} control")),
    }
}

impl Build {
    /// The inserters the planner's factory makes the control of (`hasOverride` false: an override AUTO or none), by id,
    /// in the context's order
    pub fn planner_inserter_ids(&self) -> Vec<String> {
        self.inserters.iter().filter(|a| a.control.as_ref().is_none_or(|c| c.mode == "AUTO")).map(|a| a.id.clone()).collect()
    }

    /// Only configured overrides go in this map. Absent and AUTO use the entity's planner control.
    /// `exact`: the ratio of the run's options, for a window cycle that a control names.
    pub fn configured_controls(&self, exact: Option<crate::fraction::Fraction>, window_cycle: WindowCycle) -> Res<std::collections::HashMap<String, Control>> {
        self.inserters.iter().map(|a| (&a.id, &a.control))
            .chain(self.drills.iter().map(|d| (&d.id, &d.control)))
            .filter(|(_, c)| c.as_ref().is_some_and(|c| c.mode != "AUTO"))
            .map(|(id, c)| Ok((id.clone(), control_of(id, c, exact, Some(window_cycle))?)))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contracts::config::Range;

    #[test]
    fn configured_clock_uses_the_exact_trial_period_only_at_its_own_duration() {
        let period = crate::fraction::Fraction::of(10499999999.0, 100000000.0).unwrap();
        let configured = |w| Some(EnableControl {
            mode: "CLOCKED".into(), ranges: Some(vec![Range { start: 104.0, end: 110.0 }]),
            latency_ticks: Some(2.0), window_cycle_ticks: Some(w), decider_build_order: None,
        });
        let same = control_of("inserter:2", &configured(period.to_decimal()), Some(period), None).unwrap();
        let ControlKind::FloatClock(clock) = same.kind else { panic!("the matching noneligible pair uses float positions") };
        assert_eq!(clock.ranges, vec![(104.0, period.to_decimal())]);
        assert_eq!(clock.dark_until, 2);
        let different = control_of("inserter:2", &configured(640.0 / 3.0), Some(period), None).unwrap();
        assert!(matches!(different.kind, ControlKind::Clock { window_cycle_ticks: 640, scale: 3, .. }));
    }

    #[test]
    fn unscaled_car_clock_keeps_its_fractional_position_and_next_tick_wake() {
        let period = 356.52389205248824;
        let configured = Some(EnableControl {
            mode: "CLOCKED".into(), ranges: Some(vec![Range { start: 3.0, end: 48.0 },
                Range { start: 122.0, end: 179.0 }, Range { start: 241.0, end: 286.0 }]),
            latency_ticks: Some(2.0), window_cycle_ticks: Some(period), decider_build_order: None,
        });
        let mut control = control_of("inserter:1", &configured, None, None).unwrap();
        assert!(control.is_game_clock && control.looks_ahead && matches!(control.kind, ControlKind::FloatClock(_)));
        // Consecutive-tick decisions of the original car clock, including where flooring its period opens a tick early.
        for (tick, enabled, next) in [(0, false, false), (1, false, false), (2, false, true), (3, true, true),
            (359, false, true), (478, false, true), (597, false, true), (715, false, false), (716, false, true), (761, true, false)] {
            assert_eq!((control.enabled(tick), control.enabled_in(tick, 1)), (enabled, next), "tick {tick}");
            assert_eq!(crate::world::next_due(&mut control, tick), tick + 1);
        }
    }
}
