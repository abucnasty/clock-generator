use super::Direction;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FillConditions {
    MatchedDrain {
        requested_per_tick: f64,
        maximum_fill: f64,
    },
    OpenDrain {
        maximum_fill: f64,
    },
    InfinityFeed {
        filter_fill: f64,
        minimum_fill: f64,
        temperature_celsius: f64,
    },
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ConnectionConditions<'a> {
    pub version: &'a str,
    pub prototype: &'a str,
    pub recipe: &'a str,
    pub quality: &'a str,
    pub direction: Direction,
    pub live_ports: u32,
    pub crafting_speed: f64,
    pub box_capacity: f64,
    pub segment_capacity: f64,
    pub fill: FillConditions,
}

#[derive(Clone, Copy, Debug)]
pub struct Observation<'a> {
    pub conditions: ConnectionConditions<'a>,
    pub mean_per_tick: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ConnectionEvidence {
    /// No live connection, so transfer through this connection is zero.
    Disconnected,
    /// A measured achieved rate under these conditions. The clipping threshold is unknown.
    Observed {
        mean_per_tick: f64,
    },
    Unverified,
}

pub fn connection_evidence(
    conditions: &ConnectionConditions<'_>,
    requested_per_tick: f64,
    observations: &[Observation<'_>],
) -> ConnectionEvidence {
    if conditions.live_ports == 0 {
        return ConnectionEvidence::Disconnected;
    }
    if !requested_per_tick.is_finite() || requested_per_tick < 0.0 {
        return ConnectionEvidence::Unverified;
    }
    observations
        .iter()
        .filter(|record| &record.conditions == conditions)
        .map(|record| record.mean_per_tick)
        .filter(|mean| mean.is_finite() && *mean >= requested_per_tick && *mean > 0.0)
        .max_by(f64::total_cmp)
        .map_or(ConnectionEvidence::Unverified, |mean_per_tick| {
            ConnectionEvidence::Observed { mean_per_tick }
        })
}
