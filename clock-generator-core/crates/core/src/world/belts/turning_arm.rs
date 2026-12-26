//! The arm of an inserter at a belt as two coordinates about the inserter: the angle it has turned from its pickup
//! direction and how far it is extended. Each update it turns at most `turn` and extends at most `extension` towards
//! where it is going, each coordinate by itself. It is there when each coordinate has less than one more update to go. Used for every kind and quality at every belt pickup, but for the
//! legendary stack inserter at the places where it keeps its calibrated arm (`Arm`; `BeltSource::keeps_calibrated_arm`).
//! Where a stack lies from the inserter is a matter of the place (pickup_geometry.rs).
//!
//! Angles are in turns: 0 at the pickup position, the drop at half a turn either way. Lengths are in tiles.

const TAU: f64 = std::f64::consts::TAU;

/// Half-width of the pickup area, in 1/256-tile units.
const PICKUP_HALF_WIDTH: f64 = 153.0;
/// Half-width of a belt's tile, in 1/256-tile units.
const TILE_HALF_WIDTH: f64 = 128.0;
/// The game counts angles in whole parts of a turn, this many to a turn, and cuts off what is left.
const ANGLES_IN_A_TURN: f64 = 4294967296.0;
/// The electric buffer holds this multiple of the energy that an update can use.
const MOTION_BUFFER_FACTOR: f64 = 16.0 / 15.0;
/// What an inserter uses in an update without moving, as tiles of motion: 0.4 kW beside 5 kJ a tile, for the basic and
/// the long-handed inserter. The other kinds use less beside their motion, but no recording tells the values apart. Of the
/// values tried for all kinds on every belt pickup recording, 0.0013 and 0.0017 agree with them; 0.0011 is too small and
/// 0.0022 too large.
const STANDING_USE: f64 = 0.4 / 60.0 / 5.0;
/// What the game adds to an arm's turning speed, in turns an update. The normal basic inserter needs over 30 updates for
/// half a turn, so there this decides whether the last step still reaches a stack or the drop. Of the values tried on
/// every belt pickup recording, 8e-7 to 2.9e-6 agree with them; 5e-7 is too small and 3.2e-6 too large.
pub const ADDED_TURN: f64 = 1e-6;
/// The updates a hand that is not full waits after its last grab before it leaves (not the stack inserter, which waits
/// for a full hand). A hand that still goes for a stack does not leave
pub const PART_HAND_WAIT: i64 = 21;

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct TurningArm {
    /// Turns an update, `ADDED_TURN` included
    pub turn: f64,
    /// Tiles an update
    pub extension: f64,
    /// The pickup position's distance from the inserter
    pub reach: f64,
    /// The drop position's distance from the inserter
    pub drop: f64,
    pub angle: f64,
    pub radius: f64,
    /// The direction of the last turn: 1 or -1
    pub turned: f64,
    /// The stack the hand goes for: (lane index, its position in the last update)
    pub lock: Option<(usize, f64)>,
    /// Updates at the belt since the last grab in which the hand took nothing. It reaches `PART_HAND_WAIT` only in an
    /// update in which the hand found no stack to go for
    pub since_grab: i64,
    /// Updates in a row the control was closed on a hand that is not full
    pub shut: i64,
    /// The last tick the arm was brought to; none before its first update
    pub at: Option<i64>,
}

/// The whole part of a turn at or below `angle`
fn whole_angle(angle: f64) -> f64 {
    (angle * ANGLES_IN_A_TURN).floor() / ANGLES_IN_A_TURN
}

impl TurningArm {
    pub fn new(turn: f64, extension: f64, reach: f64, drop: f64, rest: f64) -> Self {
        TurningArm { turn: whole_angle(turn), extension, reach, drop, angle: 0.0, radius: rest, turned: 1.0, lock: None, since_grab: 0, shut: 0, at: None }
    }

    /// One step towards (angle, radius). True, with the arm put there, when after the step each coordinate is less than
    /// one more step away.
    pub fn step(&mut self, angle: f64, radius: f64) -> bool {
        let mut budget = self.motion_budget();
        self.step_with_budget(angle, radius, &mut budget)
    }

    /// The motion budget in units of energy per tile, assuming the buffer starts each update full.
    /// These arms have equal energy costs per tile and per turn. A pickup can spend this budget on both the
    /// waypoint and the stack.
    pub fn motion_budget(&self) -> f64 {
        (self.extension + self.turn + STANDING_USE) * MOTION_BUFFER_FACTOR
    }

    pub fn step_with_budget(&mut self, angle: f64, radius: f64, budget: &mut f64) -> bool {
        let angle = whole_angle(angle);
        let turn = libm::fmax(-self.turn, libm::fmin(self.turn, angle - self.angle));
        let extension = libm::fmax(-self.extension, libm::fmin(self.extension, radius - self.radius));
        let cost = turn.abs() + extension.abs();
        let scale = if cost > *budget { *budget / cost } else { 1.0 };
        *budget = (*budget - cost).max(0.0);
        let turn = if scale < 1.0 { (turn * scale * ANGLES_IN_A_TURN).trunc() / ANGLES_IN_A_TURN } else { turn };
        if turn != 0.0 {
            self.turned = if turn > 0.0 { 1.0 } else { -1.0 };
        }
        self.angle += turn;
        self.radius += extension * scale;
        let there = (angle - self.angle).abs() < self.turn && (radius - self.radius).abs() < self.extension;
        if there {
            if angle != self.angle {
                self.turned = if angle > self.angle { 1.0 } else { -1.0 };
            }
            self.angle = angle;
            self.radius = radius;
        }
        there
    }

    /// Whether the hand is in the box around its pickup position, measured in whole belt position units.
    pub fn in_pickup_area(&self) -> bool {
        self.in_box(PICKUP_HALF_WIDTH)
    }

    /// Whether the hand is over the tile it picks up from
    pub fn over_pickup_tile(&self) -> bool {
        self.in_box(TILE_HALF_WIDTH)
    }

    fn in_box(&self, half_width: f64) -> bool {
        let x = (256.0 * self.radius * libm::sin(TAU * self.angle)).trunc();
        let y = (256.0 * self.radius * libm::cos(TAU * self.angle)).trunc();
        x.abs() <= half_width && (y - (256.0 * self.reach).trunc()).abs() <= half_width
    }

    /// The swing to the drop from where the hand is: the arm is put on the drop and the updates the swing takes after
    /// the one it starts in are returned (the hand drops in the update that many ticks after the swing's first)
    pub fn swing_out(&mut self, tick: i64) -> i64 {
        let side = if self.angle.abs() > 1e-12 { if self.angle < 0.0 { -1.0 } else { 1.0 } } else { self.turned };
        let mut steps = 1;
        while !self.step(side * 0.5, self.drop) {
            steps += 1;
        }
        self.at = Some(tick + steps - 1);
        steps - 1
    }

    /// The way back from the drop: the arm is moved towards its pickup position up to the update before the first in
    /// which it is near it or comes to it, and the number of those updates is returned (the swing back starts in
    /// `tick`; the hand is at the belt that many ticks later)
    pub fn swing_back(&mut self, tick: i64) -> i64 {
        let mut steps = 0;
        loop {
            let mut next = self.clone();
            if next.in_pickup_area() || next.step(0.0, self.reach) {
                break;
            }
            *self = next;
            steps += 1;
        }
        self.at = Some(tick + steps - 1);
        steps
    }

    /// The updates since `at` in which nothing asked the arm: an empty hand went on to its pickup position
    pub fn catch_up(&mut self, tick: i64, empty: bool) {
        let Some(at) = self.at else {
            self.at = Some(tick - 1);
            return;
        };
        if empty {
            for _ in at + 1..tick {
                if self.step(0.0, self.reach) {
                    break;
                }
            }
        }
        self.at = Some(tick - 1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn arm(turn: f64, extension: f64) -> TurningArm {
        TurningArm::new(turn, extension, 1.0, 1.2, 0.7)
    }

    #[test]
    fn a_step_moves_each_coordinate_by_itself_and_puts_the_arm_on_a_target_one_more_step_away() {
        let mut a = arm(0.04, 0.1);
        assert!(!a.step(-0.2, 1.0));
        assert_eq!((a.angle, a.turned), (-whole_angle(0.04), -1.0));
        assert!((a.radius - 0.8).abs() < 1e-12);
        a.angle = -0.13;
        a.radius = 1.0;
        assert!(a.step(-0.2, 1.0));
        assert_eq!((a.angle, a.radius), (whole_angle(-0.2), 1.0));
    }

    #[test]
    fn a_place_exactly_one_more_update_away_is_not_reached() {
        // binary fractions, so that no rounding decides
        let at = |angle, radius| {
            let mut a = arm(0.0625, 0.125);
            a.radius = 1.0;
            a.step(angle, radius)
        };
        let part = 1.0 / ANGLES_IN_A_TURN;
        assert_eq!([at(0.125, 1.0), at(0.125 - part, 1.0), at(0.0, 1.25), at(0.0, 1.25 - part)], [false, true, false, true]);
    }

    #[test]
    fn an_angle_is_cut_off_to_whole_parts_of_a_turn() {
        let part = 1.0 / ANGLES_IN_A_TURN;
        let mut a = arm(2.75 * part, 0.125);
        assert_eq!(a.turn, 2.0 * part);
        assert!(!a.step(9.5 * part, 0.7));
        assert_eq!(a.angle, 2.0 * part);
        // a target between two parts is the lower one, also on the other side
        assert_eq!([whole_angle(9.5 * part), whole_angle(-9.5 * part)], [9.0 * part, -10.0 * part]);
    }

    #[test]
    fn an_update_can_use_16_fifteenths_of_the_energy_of_a_full_move_and_of_standing() {
        let a = arm(0.03125, 0.0625);
        assert!((a.motion_budget() - (0.09375 + 0.4 / 300.0) * 16.0 / 15.0).abs() < 1e-15);
        // the budget is spent: what is left of a full move is cut, and the turn to whole parts
        let mut a = arm(0.0625, 0.125);
        let mut budget = 0.09375;
        assert!(!a.step_with_budget(0.3, 1.2, &mut budget));
        assert_eq!((a.angle, budget), (0.03125, 0.0));
        assert!((a.radius - 0.7625).abs() < 1e-12);
    }

    #[test]
    fn the_hand_is_over_its_pickup_tile_within_half_a_tile_on_each_axis() {
        let at = |x: f64, y: f64| {
            let mut a = arm(0.04, 0.1);
            (a.angle, a.radius) = (libm::atan2(x, y) / TAU, libm::hypot(x, y) / 256.0);
            [a.over_pickup_tile(), a.in_pickup_area()]
        };
        assert_eq!([at(127.5, 256.0), at(130.0, 256.0), at(0.0, 126.5), at(0.0, 384.5), at(160.0, 256.0)],
            [[true, true], [false, true], [false, true], [true, true], [false, false]]);
    }

    #[test]
    fn the_swing_out_of_a_normal_fast_inserter_from_a_stack_at_192_takes_11_updates() {
        let mut a = arm(0.04, 0.1);
        (a.angle, a.radius) = crate::belts::PickupRadius::of_layout("side-straight", 1, a.reach).unwrap().place(0, 192.0);
        assert_eq!(a.swing_out(2), 10);
        assert_eq!((a.angle, a.radius, a.at), (-0.5, 1.2, Some(12)));
    }

    #[test]
    fn the_added_turn_saves_the_normal_basic_inserter_the_last_update_of_its_swing_out() {
        // from a recorded stack: 34 turns of 0.014 end 8 millionths of a turn short of the drop
        let swing_out = |turn| {
            let mut a = arm(turn, 0.035);
            (a.angle, a.radius) = (0.023992032, 1.0);
            a.swing_out(0)
        };
        assert_eq!([swing_out(0.014), swing_out(0.014 + ADDED_TURN)], [33, 32]);
    }

    #[test]
    fn a_hand_at_the_centre_swings_the_way_it_last_turned() {
        let mut a = arm(0.04, 0.1);
        (a.angle, a.radius, a.turned) = (0.0, 0.766, -1.0);
        a.swing_out(1);
        assert_eq!(a.angle, -0.5);
        (a.angle, a.radius, a.turned) = (0.0, 0.766, 1.0);
        a.swing_out(1);
        assert_eq!(a.angle, 0.5);
    }

    #[test]
    fn the_way_back_stops_before_the_update_in_which_the_hand_can_pick_up() {
        let mut a = arm(0.04, 0.1);
        (a.angle, a.radius) = (-0.5, 1.2);
        // 10 updates bring it to a tenth of a turn, inside the pickup area.
        assert_eq!(a.swing_back(13), 10);
        assert!((a.angle + 0.1).abs() < 1e-8 && a.radius == 1.0);
        assert_eq!(a.at, Some(22));
        assert!(a.in_pickup_area());
    }

    #[test]
    fn an_empty_hand_nobody_asked_goes_on_to_its_pickup_position_and_a_loaded_one_stays() {
        let mut a = arm(0.04, 0.1);
        (a.angle, a.radius, a.at) = (-0.3, 1.2, Some(10));
        a.catch_up(14, true);
        assert!((a.angle + 0.18).abs() < 1e-8 && a.radius == 1.0 && a.at == Some(13));
        a.catch_up(16, false);
        assert!((a.angle + 0.18).abs() < 1e-8 && a.at == Some(15));
    }
}
