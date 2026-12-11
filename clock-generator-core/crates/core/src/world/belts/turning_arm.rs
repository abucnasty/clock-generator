//! The arm of an inserter at a belt as two coordinates about the inserter: the angle it has turned from its pickup
//! direction and how far it is extended. Each update it turns at most `turn` and extends at most `extension` towards
//! where it is going, each coordinate by itself. Used for every kind and quality at a side pickup of a straight belt or
//! of an underground belt's end, except the legendary stack inserter, which keeps its calibrated arm (`Arm`).
//!
//! Angles are in turns: 0 at the pickup position, the drop at half a turn either way. Lengths are in tiles.

const TAU: f64 = std::f64::consts::TAU;

/// Half-width of the pickup area, in 1/256-tile units.
const PICKUP_HALF_WIDTH: f64 = 153.0;
/// The electric buffer holds this multiple of the energy for one full move.
const MOTION_BUFFER_FACTOR: f64 = 16.0 / 15.0;
/// The updates a hand that is not full waits after its last grab before it leaves (not the stack inserter, which waits
/// for a full hand)
pub const PART_HAND_WAIT: i64 = 21;

#[derive(Debug, Clone)]
#[cfg_attr(any(feature = "wakecount", feature = "wakecheck"), derive(PartialEq))]
pub struct TurningArm {
    /// Turns an update
    pub turn: f64,
    /// Tiles an update
    pub extension: f64,
    /// The pickup position's distance from the inserter
    pub reach: f64,
    /// The drop position's distance from the inserter
    pub drop: f64,
    /// Where position 0 of a lane lies along the belt, in 1/256 tile from the inserter's line (128 on a straight belt)
    pub origin: f64,
    /// The index of the lane on the inserter's side
    pub near_lane: usize,
    pub angle: f64,
    pub radius: f64,
    /// The direction of the last turn: 1 or -1
    pub turned: f64,
    /// The stack the hand goes for: (lane index, its position in the last update)
    pub lock: Option<(usize, f64)>,
    /// Updates at the belt since the last grab in which the hand took nothing
    pub since_grab: i64,
    /// Updates in a row the control was closed on a hand that is not full
    pub shut: i64,
    /// The last tick the arm was brought to; none before its first update
    pub at: Option<i64>,
}

impl TurningArm {
    pub fn new(turn: f64, extension: f64, reach: f64, drop: f64, rest: f64, origin: f64, near_lane: usize) -> Self {
        TurningArm { turn, extension, reach, drop, origin, near_lane, angle: 0.0, radius: rest, turned: 1.0, lock: None, since_grab: 0, shut: 0, at: None }
    }

    /// (angle, radius) of a stack at `position` (1/256 tile from the lane's end) on the lane of index `lane`
    pub fn place(&self, lane: usize, position: f64) -> (f64, f64) {
        let x = (self.origin - position) / 256.0;
        let y = (self.reach - 1.0) + (if lane == self.near_lane { 196.0 } else { 316.0 }) / 256.0;
        (libm::atan2(x, y) / TAU, libm::hypot(x, y))
    }

    /// One step towards (angle, radius). True, with the arm put there, when after the step neither coordinate is more
    /// than one more step away; towards a stack the angle must be less than a step away.
    pub fn step(&mut self, angle: f64, radius: f64, to_stack: bool) -> bool {
        let mut budget = self.motion_budget();
        self.step_with_budget(angle, radius, to_stack, &mut budget)
    }

    /// The motion share of a powered update's buffer, in units of energy per tile. These arms have equal energy
    /// costs per tile and per turn. A pickup can spend this budget on both the waypoint and the stack.
    pub fn motion_budget(&self) -> f64 {
        (self.extension + self.turn) * MOTION_BUFFER_FACTOR
    }

    pub fn step_with_budget(&mut self, angle: f64, radius: f64, to_stack: bool, budget: &mut f64) -> bool {
        let turn = libm::fmax(-self.turn, libm::fmin(self.turn, angle - self.angle));
        let extension = libm::fmax(-self.extension, libm::fmin(self.extension, radius - self.radius));
        let cost = turn.abs() + extension.abs();
        let scale = if cost > *budget { *budget / cost } else { 1.0 };
        *budget = (*budget - cost).max(0.0);
        let turn = turn * scale;
        if turn != 0.0 {
            self.turned = if turn > 0.0 { 1.0 } else { -1.0 };
        }
        self.angle += turn;
        self.radius += extension * scale;
        let slack = if to_stack { -1e-9 } else { 1e-9 };
        let there = (angle - self.angle).abs() <= self.turn + slack && (radius - self.radius).abs() <= self.extension + 1e-9;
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
        let x = (256.0 * self.radius * libm::sin(TAU * self.angle)).trunc();
        let y = (256.0 * self.radius * libm::cos(TAU * self.angle)).trunc();
        x.abs() <= PICKUP_HALF_WIDTH && (y - (256.0 * self.reach).trunc()).abs() <= PICKUP_HALF_WIDTH
    }

    /// The swing to the drop from where the hand is: the arm is put on the drop and the updates the swing takes after
    /// the one it starts in are returned (the hand drops in the update that many ticks after the swing's first)
    pub fn swing_out(&mut self, tick: i64) -> i64 {
        let side = if self.angle.abs() > 1e-12 { if self.angle < 0.0 { -1.0 } else { 1.0 } } else { self.turned };
        let mut steps = 1;
        while !self.step(side * 0.5, self.drop, false) {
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
            if next.in_pickup_area() || next.step(0.0, self.reach, false) {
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
                if self.step(0.0, self.reach, false) {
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
        TurningArm::new(turn, extension, 1.0, 1.2, 0.7, 128.0, 0)
    }

    #[test]
    fn a_stack_is_placed_by_its_lane_and_its_position_along_the_belt() {
        let a = arm(0.04, 0.1);
        let (angle, radius) = a.place(0, 192.0);
        assert!((angle * 360.0 + 18.0835).abs() < 1e-3 && (radius - 0.80541).abs() < 1e-5, "{angle} {radius}");
        let (angle, radius) = a.place(1, 128.0);
        assert_eq!((angle, radius), (0.0, 316.0 / 256.0));
    }

    #[test]
    fn a_step_moves_each_coordinate_by_itself_and_puts_the_arm_on_a_target_one_more_step_away() {
        let mut a = arm(0.04, 0.1);
        assert!(!a.step(-0.2, 1.0, false));
        assert_eq!((a.angle, a.turned), (-0.04, -1.0));
        assert!((a.radius - 0.8).abs() < 1e-12);
        a.angle = -0.13;
        a.radius = 1.0;
        assert!(a.step(-0.2, 1.0, false));
        assert_eq!((a.angle, a.radius), (-0.2, 1.0));
    }

    #[test]
    fn a_stack_exactly_one_more_turn_away_is_not_reached_and_a_fixed_place_is() {
        let mut a = arm(0.035, 0.0875);
        a.radius = 1.0;
        assert!(!a.step(0.07, 1.0, true));
        let mut a = arm(0.035, 0.0875);
        a.radius = 1.0;
        assert!(a.step(0.07, 1.0, false));
    }

    #[test]
    fn the_swing_out_of_a_normal_fast_inserter_from_a_stack_at_192_takes_11_updates() {
        let mut a = arm(0.04, 0.1);
        (a.angle, a.radius) = a.place(0, 192.0);
        assert_eq!(a.swing_out(2), 10);
        assert_eq!((a.angle, a.radius, a.at), (-0.5, 1.2, Some(12)));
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
    fn the_way_back_leaves_the_pickup_waypoint_for_the_arriving_update() {
        let mut a = arm(0.04, 0.1);
        (a.angle, a.radius) = (-0.5, 1.2);
        // 10 updates bring it to a tenth of a turn. The 11th can arrive at the pickup waypoint.
        assert_eq!(a.swing_back(13), 10);
        assert!((a.angle + 0.1).abs() < 1e-12 && a.radius == 1.0);
        assert_eq!(a.at, Some(22));
        assert!(!a.in_pickup_area());
        assert!(a.step(0.0, a.reach, false));
        assert!(a.in_pickup_area());
    }

    #[test]
    fn an_empty_hand_nobody_asked_goes_on_to_its_pickup_position_and_a_loaded_one_stays() {
        let mut a = arm(0.04, 0.1);
        (a.angle, a.radius, a.at) = (-0.3, 1.2, Some(10));
        a.catch_up(14, true);
        assert!((a.angle + 0.18).abs() < 1e-12 && a.radius == 1.0 && a.at == Some(13));
        a.catch_up(16, false);
        assert!((a.angle + 0.18).abs() < 1e-12 && a.at == Some(15));
    }
}
