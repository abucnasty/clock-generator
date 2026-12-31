//! What a lane of the config states, read from its raw members (`LaneConfig`) once: the end, the supply rate and the belt
//! stack. The raw members stay as the request gives them, so that a bad one is refused where and as the reader says.
use super::config::LaneConfig;
use crate::fraction::Fraction;
use crate::shared_lane::Ratio;
use serde_json::Value;

/// What a lane states of its end (`StatedEnd`, stated-lane.ts). `NotStated`: each reader has its own end for that lane.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum StatedEnd {
    NotStated,
    DeadEnd,
    Infinite,
    Unknown,
    /// A lane with a secondary setpoint and no stated end: its end is infinite
    SecondarySetpoint,
}

/// Items a second that come onto a lane: a finite number above 0
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct SupplyRate(f64);

/// The items in a stack on a lane: 1, 2, 3 or 4
#[derive(Clone, Copy, PartialEq, PartialOrd, Debug)]
pub(crate) struct BeltStackSize(f64);

impl SupplyRate {
    pub(crate) fn ratio(self) -> Result<Ratio, String> {
        let rate = Fraction::parse(self.0)?;
        Ok(Ratio { numerator: rate.numerator(), denominator: rate.denominator() })
    }
}

impl BeltStackSize {
    pub(crate) fn items(self) -> f64 {
        self.0
    }
}

impl LaneConfig {
    /// The end the lane states, or the word that is no end. A stated end counts before a secondary setpoint.
    pub(crate) fn stated_end(&self) -> Result<StatedEnd, &str> {
        match self.lane_end.as_ref().map(|end| end.kind.as_str()) {
            Some("dead_end") => Ok(StatedEnd::DeadEnd),
            Some("infinite") => Ok(StatedEnd::Infinite),
            Some("unknown") => Ok(StatedEnd::Unknown),
            Some(word) => Err(word),
            None if self.consumption_per_second.is_some() => Ok(StatedEnd::SecondarySetpoint),
            None => Ok(StatedEnd::NotStated),
        }
    }

    /// The supply rate the lane states; the caller names the belt of a refusal
    pub(crate) fn supply_rate(&self) -> Result<Option<SupplyRate>, String> {
        let Some(stated) = &self.supply_rate else { return Ok(None) };
        match Value::as_f64(stated) {
            Some(rate) if rate.is_finite() && rate > 0.0 => Ok(Some(SupplyRate(rate))),
            _ => Err("a lane's supply_rate must be a positive number".into()),
        }
    }

    pub(crate) fn belt_stack_size(&self) -> Result<BeltStackSize, String> {
        if [1.0, 2.0, 3.0, 4.0].contains(&self.stack_size) {
            Ok(BeltStackSize(self.stack_size))
        } else {
            Err(format!("Invalid stack size: {}", self.stack_size))
        }
    }
}

/// The lane whose end lane `index` of a belt has (`endGiverOf`, stated-lane.ts): an empty lane that states none has the end
/// of a lane beside it with an item
pub(crate) fn end_giver(lanes: &[LaneConfig], index: usize) -> usize {
    let lane = &lanes[index];
    let other = index ^ 1;
    if lane.ingredient.is_none() && lane.stated_end() == Ok(StatedEnd::NotStated) && lanes.get(other).is_some_and(|other| other.ingredient.is_some()) {
        other
    } else {
        index
    }
}
