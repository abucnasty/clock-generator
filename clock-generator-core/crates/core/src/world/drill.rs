use super::update::{placer_accepts, placer_insert};
use crate::fluid::timeline::Timeline;
use super::belts::Belts;
use super::{Container, Control, Inventory, Item, Machine, Target};

/// DrillStatusCode (status-codes.ts 53-56)
pub const DRILL_WORKING: u8 = 0;
pub const DRILL_DISABLED_BY_CONTROL_BEHAVIOR: u8 = 1;
pub const DRILL_WAITING_FOR_SPACE: u8 = 2;

/// components/mining.ts: a bonus bar that makes an item and keeps this or less is emptied; one this close below a
/// whole mining time makes the item
const BONUS_REMAINDER_DROPPED: f64 = 0.001;
const BONUS_WRAP_TOLERANCE: f64 = 0.0001;
/// fuel-slot.ts ENERGY_BUFFER_TICKS: a burner's buffer holds 16/15 of a tick's work
const ENERGY_BUFFER_TICKS: f64 = 16.0 / 15.0;

/// An electric or burner mining drill (archetypes/mining-drill.ts, state/drill-state.ts, components/mining.ts) placing into a
/// container or a machine (components/placement.ts, `placeDrillInto`): what it holds, both bars, its status and Control
#[derive(Debug, Clone)]
pub struct Drill {
    pub item: Item,
    pub status: u8,
    /// HeldStorage: what it has mined and not yet dropped
    pub held: Inventory,
    pub progress: f64,
    pub bonus: f64,
    pub mining_time: f64,
    pub step: f64,
    pub bonus_step: f64,
    /// Placement.results_placed, a running total
    pub results_placed: f64,
    /// Where it places: a container's storage, or a machine through its placement port (one input: its item)
    pub target: Target,
    pub control: Control,
    /// A burner drill's energy (SuppliedBurnerEnergy); none for an electric drill (ElectricEnergy)
    pub energy: Option<SuppliedBurner>,
    /// The game timeline shows a wait while the first ore is held before the drill tries to drop it.
    pub attempted_drop: bool,
    /// It has had an enabled update: in the first one a drill moves no bar. A burner drill fills its buffer in it.
    pub started: bool,
    /// The last enabled update left ore in the hold after trying to drop it into its receiver.
    pub last_update_blocked: bool,
    /// Burner and electric drills, not a big one. In the chest recordings they show a wait as soon as the chest refuses held
    /// ore, and an electric one shows its first wait on a belt in the update that mines the item (`shows_first_wait_at_once`).
    pub reports_chest_refusal: bool,
}

/// The energy of a burner drill (components/supplied-burner-energy.ts): its fuel supplied without limit, a buffer of 16/15
/// of a tick's work, drawn by each tick of mining and topped up after it; its first tick of mining fills the empty buffer
#[derive(Debug, Clone, Copy)]
pub struct SuppliedBurner {
    /// The energy a tick of work draws, in MJ
    pub per_tick: f64,
    /// The energy it holds to work with, in MJ
    pub buffer: f64,
}

/// mining.ts moveBonusBar: one tick of the bonus bar; returns the items it made
fn move_bonus_bar(bar: &mut f64, step: f64, mining_time: f64) -> f64 {
    let mut next = *bar + step;
    let mut items = 0.0;
    if next >= 2.0 * mining_time {
        let units = next / mining_time;
        items = units.floor();
        next = units - items;
    } else if next >= mining_time {
        next -= mining_time;
        items = 1.0;
    }
    while next >= mining_time - BONUS_WRAP_TOLERANCE {
        next -= mining_time;
        items += 1.0;
    }
    if items > 0.0 && next <= BONUS_REMAINDER_DROPPED {
        next = 0.0;
    }
    *bar = next;
    items
}

/// The ordinary mining bar advances by one paid working tick; returns the items it made. The game takes one mining time
/// off after another, so a drill faster than an item a tick makes several, whatever room its target has.
pub(crate) fn advance_bar(progress: &mut f64, step: f64, mining_time: f64) -> f64 {
    *progress += step;
    let mut items = 0.0;
    while *progress >= mining_time {
        *progress -= mining_time;
        items += 1.0;
    }
    items
}

impl Drill {
    /// A zero bonus bar that cannot cross even the tolerant wrap threshold.
    pub(crate) fn inert_bonus_bar(&self) -> bool {
        self.bonus_step == 0.0 && self.bonus == 0.0 && self.mining_time > BONUS_WRAP_TOLERANCE
    }

    /// Read the control once, using the stock at the start of the tick.
    pub(super) fn read_control(&mut self, machines: &[Machine], containers: &[Container], belts: &Belts, now: i64) -> bool {
        let feed_cut = matches!(self.target, Target::Belt { belt, .. } if belts.belts[belt].withheld[self.item]);
        !feed_cut && self.control.ask(machines, containers, now, 0.0)
    }

    /// Apply the sampled control, then, while working, drop what it holds
    /// (Placement.place into its container, as far as the container takes it from a placer), and only when nothing is
    /// left mine (Mining.mine with the share of the tick its energy pays: an electric drill's whole tick, a burner drill's
    /// buffer over a tick's energy; then the energy spent, which tops a burner drill's buffer up: Mining.keepsWorking)
    /// Returns the change of status of the control rule, where there was one (from, to)
    pub(super) fn tick(&mut self, machines: &mut [Machine], containers: &mut [Container], belts: &mut Belts, now: i64, enabled: bool, fluid_timeline: Option<&mut Timeline>) -> Result<Option<(u8, u8)>, String> {
        let from = self.status;
        let item = self.item;
        let waiting = self.held.get(item);
        let inventory_offer = if enabled && waiting > 0.0 && !matches!(self.target, Target::Belt { .. }) {
            placer_accepts(&self.target, 0, item, waiting, machines, containers)
        } else {
            0.0
        };
        if let Target::Container { container } = self.target {
            if inventory_offer > 0.0 {
                containers[container].check_insert(item, inventory_offer)?;
            }
        }
        self.status = if enabled { DRILL_WORKING } else { DRILL_DISABLED_BY_CONTROL_BEHAVIOR };
        let before_control = if from == DRILL_DISABLED_BY_CONTROL_BEHAVIOR { from } else { DRILL_WORKING };
        let changed = (before_control != self.status).then_some((before_control, self.status));
        if !enabled {
            return Ok(changed);
        }
        self.last_update_blocked = false;
        match self.target {
            Target::Belt { lane, spot, stack, .. } => {
                if waiting >= stack {
                    if !belts.shared_lanes[lane].place_produced_stack(now, spot, stack) {
                        self.status = DRILL_WAITING_FOR_SPACE;
                        return Ok(changed);
                    }
                    self.held.remove(item, stack);
                    self.results_placed += stack;
                    // One drop an update: a drill that still holds a full one waits with it and does not mine
                    if self.held.get(item) >= stack {
                        self.status = DRILL_WAITING_FOR_SPACE;
                        return Ok(changed);
                    }
                }
            }
            _ if waiting > 0.0 => {
                self.attempted_drop = true;
                if inventory_offer > 0.0 {
                    self.held.remove(item, inventory_offer);
                    placer_insert(&self.target, 0, item, inventory_offer, machines, containers, fluid_timeline)?;
                    self.results_placed += inventory_offer;
                }
                if self.held.get(item) > 0.0 {
                    self.last_update_blocked = true;
                    return Ok(changed);
                }
            }
            _ => {}
        }
        if !std::mem::replace(&mut self.started, true) && self.energy.is_none() {
            return Ok(changed);
        }
        // poweredShare: ElectricEnergy's 1, SuppliedBurnerEnergy's min(1, buffer / a tick's energy)
        let share = match &self.energy {
            None => 1.0,
            Some(e) => libm::fminimum(1.0, e.buffer / e.per_tick),
        };
        let from_mining_bar = advance_bar(&mut self.progress, self.step * share, self.mining_time);
        let mined = from_mining_bar + move_bonus_bar(&mut self.bonus, self.bonus_step * share, self.mining_time);
        // spend(true, this): a tick of work draws a tick of energy; a drill keeps working, so the buffer is topped up
        if let Some(e) = self.energy.as_mut() {
            e.buffer -= libm::fminimum(e.buffer, e.per_tick);
            e.buffer = ENERGY_BUFFER_TICKS * e.per_tick;
        }
        if mined > 0.0 {
            if let Target::Belt { lane, spot, .. } = self.target {
                if from_mining_bar > 0.0 && self.shows_first_wait_at_once() && !belts.shared_lanes[lane].has_room_for_produced_stack(now, spot) {
                    self.status = DRILL_WAITING_FOR_SPACE;
                }
            }
            self.held.add(item, mined);
        }
        Ok(changed)
    }

    /// Whether this drill shows a wait in the very update that mines its next item: an electric mining drill before its first item.
    /// Recorded for that kind only; a big drill has no `reports_chest_refusal`, a burner drill has an energy buffer.
    fn shows_first_wait_at_once(&self) -> bool {
        self.reports_chest_refusal && self.energy.is_none() && self.results_placed == 0.0 && self.held.get(self.item) == 0.0
    }

    /// `useControl` (same-tick rule 12): the Control asks `next` from now on; WORKING with both bars at 0; what it holds kept
    pub fn use_control(&mut self, next: Control) {
        self.control = next;
        self.status = DRILL_WORKING;
        self.progress = 0.0;
        self.bonus = 0.0;
    }
}

#[cfg(test)]
#[path = "drill_recordings_tests.rs"]
mod recordings_tests;

#[cfg(test)]
mod tests {
    use super::*;

    /// Items of each tick from an empty bar at a mining time of 1, just under, at and well over one item a tick
    #[test]
    fn the_mining_bar_makes_every_whole_mining_time_it_holds() {
        for (step, items, left) in [
            (0.9375, [0.0, 1.0, 1.0, 1.0], 0.75),
            (1.0, [1.0, 1.0, 1.0, 1.0], 0.0),
            (1.5625, [1.0, 2.0, 1.0, 2.0], 0.25),
            (8.25, [8.0, 8.0, 8.0, 9.0], 0.0),
        ] {
            let mut bar = 0.0;
            assert_eq!([(); 4].map(|()| advance_bar(&mut bar, step, 1.0)), items, "{step} a tick");
            assert_eq!(bar, left, "{step} a tick");
        }
    }

    /// Raw bar, step, mining time, resulting bar and items recorded in the drill remainder probes.
    #[test]
    fn recorded_drill_bonus_bar_remainders() {
        for (mut bar, step, time, expected, items) in [
            // rem2-base: iron ore, mining time 1
            (0.9250010000000002, 0.075, 1.0, 0.0, 1.0),
            (0.9251000000000001, 0.075, 1.0, 0.0, 1.0),
            (0.9254999999999999, 0.075, 1.0, 0.0, 1.0),
            (0.9269999999999999, 0.075, 1.0, 0.0020000000000000018, 1.0),
            (0.9350000000000002, 0.075, 1.0, 0.010000000000000009, 1.0),
            (0.924999, 0.075, 1.0, 0.0, 1.0),
            (0.9245000000000001, 0.075, 1.0, 0.9995, 0.0),
            (0.923, 0.075, 1.0, 0.998, 0.0),
            (0.915, 0.075, 1.0, 0.99, 0.0),
            (0.025001000000000023, 0.975, 1.0, 0.0, 1.0),
            (0.025100000000000025, 0.975, 1.0, 0.0, 1.0),
            (0.025500000000000026, 0.975, 1.0, 0.0, 1.0),
            (0.027000000000000024, 0.975, 1.0, 0.0020000000000000018, 1.0),
            (0.035000000000000024, 0.975, 1.0, 0.010000000000000009, 1.0),
            (0.02499900000000002, 0.975, 1.0, 0.0, 1.0),
            (0.02450000000000002, 0.975, 1.0, 0.9995, 0.0),
            (0.02300000000000002, 0.975, 1.0, 0.998, 0.0),
            (0.015000000000000022, 0.975, 1.0, 0.99, 0.0),
            (0.025001000000000356, 9.975, 1.0, 0.0, 10.0),
            (0.025100000000000355, 9.975, 1.0, 0.0, 10.0),
            (0.025500000000000352, 9.975, 1.0, 0.0, 10.0),
            (0.027000000000000357, 9.975, 1.0, 0.002000000000000668, 10.0),
            (0.03500000000000036, 9.975, 1.0, 0.009999999999999787, 10.0),
            (0.024999000000000354, 9.975, 1.0, 0.0, 10.0),
            (0.02450000000000036, 9.975, 1.0, 0.9994999999999994, 9.0),
            (0.023000000000000353, 9.975, 1.0, 0.9979999999999993, 9.0),
            (0.015000000000000355, 9.975, 1.0, 0.9900000000000002, 9.0),
            (0.025000999999977264, 999.975, 1.0, 0.0, 1000.0),
            (0.025099999999977262, 999.975, 1.0, 0.0, 1000.0),
            (0.02549999999997726, 999.975, 1.0, 0.0, 1000.0),
            (0.026999999999977264, 999.975, 1.0, 0.0019999999999527063, 1000.0),
            (0.034999999999977265, 999.975, 1.0, 0.009999999999990905, 1000.0),
            (0.02499899999997726, 999.975, 1.0, 0.0, 1000.0),
            (0.024499999999977266, 999.975, 1.0, 0.9995000000000118, 999.0),
            (0.02299999999997726, 999.975, 1.0, 0.9980000000000473, 999.0),
            (0.014999999999977262, 999.975, 1.0, 0.9900000000000091, 999.0),
            (0.0, 0.0005, 1.0, 0.0005, 0.0),
            (0.0005, 0.0005, 1.0, 0.001, 0.0),
            (0.0009, 0.0005, 1.0, 0.0014000000000000002, 0.0),
            // rem2-scrap: scrap, mining time 0.5
            (0.42500099999999996, 0.075, 0.5, 0.0, 1.0),
            (0.4250999999999999, 0.075, 0.5, 0.0, 1.0),
            (0.4255, 0.075, 0.5, 0.0, 1.0),
            (0.42699999999999994, 0.075, 0.5, 0.0020000000000000018, 1.0),
            (0.43499999999999994, 0.075, 0.5, 0.010000000000000009, 1.0),
            (0.424999, 0.075, 0.5, 0.0, 1.0),
            (0.4245, 0.075, 0.5, 0.4995, 0.0),
            (0.42299999999999993, 0.075, 0.5, 0.49800000000000005, 0.0),
            (0.4149999999999999, 0.075, 0.5, 0.49000000000000005, 0.0),
            (0.025001000000000023, 0.975, 0.5, 0.0, 2.0),
            (0.025100000000000025, 0.975, 0.5, 0.0, 2.0),
            (0.025500000000000026, 0.975, 0.5, 0.0, 2.0),
            (0.027000000000000024, 0.975, 0.5, 0.0040000000000000036, 2.0),
            (0.035000000000000024, 0.975, 0.5, 0.020000000000000018, 2.0),
            (0.02499900000000002, 0.975, 0.5, 0.0, 2.0),
            (0.02450000000000002, 0.975, 0.5, 0.4995000000000001, 1.0),
            (0.02300000000000002, 0.975, 0.5, 0.49800000000000005, 1.0),
            (0.015000000000000022, 0.975, 0.5, 0.49000000000000005, 1.0),
            (0.025001000000000356, 9.975, 0.5, 0.0, 20.0),
            (0.025100000000000355, 9.975, 0.5, 0.0, 20.0),
            (0.025500000000000352, 9.975, 0.5, 0.0010000000000012221, 20.0),
            (0.027000000000000357, 9.975, 0.5, 0.004000000000001336, 20.0),
            (0.03500000000000036, 9.975, 0.5, 0.019999999999999574, 20.0),
            (0.024999000000000354, 9.975, 0.5, 0.0, 21.0),
            (0.02450000000000036, 9.975, 0.5, 0.4989999999999988, 20.0),
            (0.023000000000000353, 9.975, 0.5, 0.49599999999999866, 20.0),
            (0.015000000000000355, 9.975, 0.5, 0.4800000000000004, 20.0),
            (0.025000999999977264, 999.975, 0.5, 0.0, 2000.0),
            (0.025099999999977262, 999.975, 0.5, 0.0, 2000.0),
            (0.02549999999997726, 999.975, 0.5, 0.0, 2000.0),
            (0.026999999999977264, 999.975, 0.5, 0.0039999999999054126, 2000.0),
            (0.034999999999977265, 999.975, 0.5, 0.01999999999998181, 2000.0),
            (0.02499899999997726, 999.975, 0.5, 0.0, 2001.0),
            (0.024499999999977266, 999.975, 0.5, 0.49900000000002365, 2000.0),
            (0.02299999999997726, 999.975, 0.5, 0.4960000000000946, 2000.0),
            (0.014999999999977262, 999.975, 0.5, 0.4800000000000182, 2000.0),
            (0.0, 0.0005, 0.5, 0.0005, 0.0),
            (0.0005, 0.0005, 0.5, 0.001, 0.0),
            (0.0009, 0.0005, 0.5, 0.0014000000000000002, 0.0),
            // rem2-tungsten: tungsten ore, mining time 5
            (4.925001, 0.075, 5.0, 0.0, 1.0),
            (4.9251, 0.075, 5.0, 0.0, 1.0),
            (4.9254999999999995, 0.075, 5.0, 0.0, 1.0),
            (4.927, 0.075, 5.0, 0.0019999999999997797, 1.0),
            (4.935, 0.075, 5.0, 0.009999999999999787, 1.0),
            (4.924999, 0.075, 5.0, 0.0, 1.0),
            (4.9245, 0.075, 5.0, 4.9995, 0.0),
            (4.923, 0.075, 5.0, 4.998, 0.0),
            (4.915, 0.075, 5.0, 4.99, 0.0),
            (4.0250010000000005, 0.975, 5.0, 0.0, 1.0),
            (4.0251, 0.975, 5.0, 0.0, 1.0),
            (4.0255, 0.975, 5.0, 0.0, 1.0),
            (4.027, 0.975, 5.0, 0.0019999999999997797, 1.0),
            (4.035, 0.975, 5.0, 0.009999999999999787, 1.0),
            (4.024999, 0.975, 5.0, 0.0, 1.0),
            (4.024500000000001, 0.975, 5.0, 4.9995, 0.0),
            (4.023000000000001, 0.975, 5.0, 4.998, 0.0),
            (4.015000000000001, 0.975, 5.0, 4.99, 0.0),
            (0.025001000000000356, 9.975, 5.0, 0.0, 2.0),
            (0.025100000000000355, 9.975, 5.0, 0.0, 2.0),
            (0.025500000000000352, 9.975, 5.0, 0.0, 2.0),
            (0.027000000000000357, 9.975, 5.0, 0.0, 2.0),
            (0.03500000000000036, 9.975, 5.0, 0.0019999999999997797, 2.0),
            (0.024999000000000354, 9.975, 5.0, 0.0, 2.0),
            (0.02450000000000036, 9.975, 5.0, 4.999499999999999, 1.0),
            (0.023000000000000353, 9.975, 5.0, 4.997999999999999, 1.0),
            (0.015000000000000355, 9.975, 5.0, 4.99, 1.0),
            (0.025000999999977264, 999.975, 5.0, 0.0, 200.0),
            (0.025099999999977262, 999.975, 5.0, 0.0, 200.0),
            (0.02549999999997726, 999.975, 5.0, 0.0, 200.0),
            (0.026999999999977264, 999.975, 5.0, 0.0, 200.0),
            (0.034999999999977265, 999.975, 5.0, 0.0020000000000095497, 200.0),
            (0.02499899999997726, 999.975, 5.0, 0.9999998000000119, 199.0),
            (0.024499999999977266, 999.975, 5.0, 0.9998999999999967, 199.0),
            (0.02299999999997726, 999.975, 5.0, 0.9996000000000151, 199.0),
            (0.014999999999977262, 999.975, 5.0, 0.9979999999999905, 199.0),
            (0.0, 0.0005, 5.0, 0.0005, 0.0),
            (0.0005, 0.0005, 5.0, 0.001, 0.0),
            (0.0009, 0.0005, 5.0, 0.0014000000000000002, 0.0),
            // rem3-base: iron ore, mining time 1
            (0.0, 0.0005, 1.0, 0.0005, 0.0),
            (0.0005, 0.0005, 1.0, 0.001, 0.0),
            (0.0009, 0.0005, 1.0, 0.0014000000000000002, 0.0),
            // rem3-tungsten: tungsten ore, mining time 5
            (0.0, 0.0005, 5.0, 0.0005, 0.0),
            (0.0005, 0.0005, 5.0, 0.001, 0.0),
            (0.0009, 0.0005, 5.0, 0.0014000000000000002, 0.0),
        ] {
            assert_eq!(move_bonus_bar(&mut bar, step, time), items);
            assert!((bar - expected).abs() < 0.5e-12);
        }
    }

    /// Mirrored from `mining.test.ts` 150-168: the bonus bar near a whole item
    #[test]
    fn ts_bonus_bar_drops_a_small_remainder_and_makes_the_item_just_short_of_one() {
        let tick = |bar: f64, step: f64, mining_time: f64| {
            let mut b = bar;
            let items = move_bonus_bar(&mut b, step, mining_time);
            (b, items)
        };
        assert_eq!(tick(0.9284999999999982, 0.07175, 1.0), (0.0, 1.0));
        assert_eq!(tick(0.02499997521158548, 999.9749999993644, 1.0), (0.0, 1000.0));
        assert_eq!(tick(0.8250000000000002, 0.175, 1.0), (0.0, 1.0));
        assert!((tick(0.9733333333333314, 0.028333333333333332, 1.0).0 - 0.0016666666666647).abs() < 5e-16);
        assert_eq!(tick(0.97, 0.028333333333333332, 1.0), (0.9983333333333333, 0.0));
        let mut bar = 0.0;
        for t in 1..=4 {
            bar = tick(bar, 0.0005, 1.0).0;
            assert!((bar - 0.0005 * t as f64).abs() < 5e-16);
        }
    }

    /// 0.001 over a mining time is no double at the game's mining times (0.5 s and up): one of 1/512 holds it exactly
    #[test]
    fn a_bonus_bar_drops_a_rest_of_exactly_a_thousandth() {
        let (time, bit) = (1.0 / 512.0, f64::powi(2.0, -61));
        for (rest, kept) in [(0.001 - bit, 0.0), (0.001, 0.0), (0.001 + bit, 0.001 + bit)] {
            let mut bar = rest;
            assert_eq!(move_bonus_bar(&mut bar, time, time), 1.0, "{rest}");
            assert_eq!(bar, kept, "{rest}");
        }
    }
}
