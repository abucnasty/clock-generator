//! The text contract shared by native and WebAssembly jobs.
use crate::serialization::OrderedJsonValue;
use serde::{Deserialize, Deserializer};

fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<OrderedJsonValue>, D::Error> {
    OrderedJsonValue::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct Envelope {
    config: String,
    options: String,
    #[serde(default, deserialize_with = "present")]
    kind: Option<OrderedJsonValue>,
    #[serde(default, deserialize_with = "present")]
    members: Option<OrderedJsonValue>,
    #[serde(default, deserialize_with = "present")]
    copies: Option<OrderedJsonValue>,
    #[serde(default)]
    steps: Option<OrderedJsonValue>,
    #[serde(default)]
    held: Option<(u64, usize)>,
}

pub struct Request {
    pub config: String,
    pub options: String,
    pub operation: Operation,
}

pub enum Operation {
    Run { members: Members, copies: Option<String> },
    Prepare,
    OutputSwingLimit,
    Part(Vec<OrderedJsonValue>),
    /// The series at this place of a recording the session keeps
    HeldSeries(u64, usize),
}

impl Request {
    /// A malformed request takes precedence over a missing job in every binding.
    pub fn read_for_job<J>(text: &str, handle: u32, job: impl FnOnce() -> Option<J>) -> Result<(Self, J), String> {
        let request = Self::read(text)?;
        let job = job().ok_or_else(|| no_job(handle))?;
        Ok((request, job))
    }

    pub fn read(text: &str) -> Result<Self, String> {
        // Parse every JSON value before selecting any fields, including values in unknown members.
        let input: OrderedJsonValue = serde_json::from_str(text).map_err(|e| format!("request: {e}"))?;
        if !matches!(input, OrderedJsonValue::Object(_)) {
            return Err("request: no config or options text".into());
        }
        let envelope: Envelope = input.decode().map_err(|_| "request: no config or options text".to_owned())?;
        let Envelope {
            config,
            options,
            kind,
            members,
            copies,
            steps,
            held,
        } = envelope;
        let operation = match kind {
            None => {
                let members = members_of(members.as_ref()).map_err(|why| format!("request: {why}"))?;
                let copies = copies
                    .map(|v| match v {
                        OrderedJsonValue::Scalar(serde_json::Value::String(layout)) => Ok(layout),
                        _ => Err("request: copies is not a layout text"),
                    })
                    .transpose()?;
                Operation::Run { members, copies }
            }
            Some(kind) => match kind.scalar().as_str() {
                Some("output_swing_limit") if members.is_none() && copies.is_none() && steps.is_none() => Operation::OutputSwingLimit,
                Some("held_series") => match held {
                    Some((id, place)) => Operation::HeldSeries(id, place),
                    None => return Err("request: a held_series request with no held series".into()),
                },
                Some(name @ ("prepare_only" | "part")) => {
                    if members.is_some() || copies.is_some() {
                        return Err(format!("request: a {name} request with members or copies"));
                    }
                    if name == "prepare_only" {
                        Operation::Prepare
                    } else if let Some(OrderedJsonValue::Array(steps)) = steps {
                        Operation::Part(steps)
                    } else {
                        return Err("request: a part request with no list of steps".into());
                    }
                }
                _ => return Err(format!("request: kind {kind}: not a kind the core answers")),
            },
        };
        Ok(Self {
            config,
            options,
            operation,
        })
    }
}

/// The refusal reason for a handle with no open job, in a request's answer and in `jobSizes`' answer
pub(crate) fn no_job(handle: u32) -> String {
    format!("no job {handle}")
}

/// The members of a run's result a caller asks for beyond the fields (the generator's callers read them; each is filled
/// only when asked)
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub struct Members {
    /// The transfer history as recorded (`InventoryTransferHistory` before `finalHistoryOf`)
    pub transfers: bool,
    /// `final_history`: the recorded transfers as `finalHistoryOf` gives them (execution/history.rs)
    pub final_history: bool,
    /// `state_transition_history`: the state transitions, sealed (recording/states.rs)
    pub transitions: bool,
    /// `machine_stock`: the stock recording of a run that makes one (recording/stock.rs)
    pub stock: bool,
    /// The stock as run lists, read only with `stock`
    pub stock_runs: bool,
    /// Encode an attached timetable as runs where the counter advances one position per tick.
    pub timetable_runs: bool,
    /// The stock in its periodic form (`codec::stock_as_periods`) in place of the old one; read only with `stock`; not
    /// with `stock_runs`
    pub stock_periods: bool,
    /// Each series of the periodic form as its JSON text, for a caller that reads few of them; read only with `stock_periods`
    pub stock_texts: bool,
    /// Each series of the periodic form as its place; the session keeps the recording and gives a series when asked (the
    /// kind `held_series`); read only with `stock_periods`
    pub stock_held: bool,
    /// `fuel_levels`: each burner machine's fuel over the span (recording/fuel.rs), in a run with the option `fuel_levels`
    pub fuel_levels: bool,
    /// `timeline_recording`: each entity's signals and events over the span (recording/timeline.rs), in a run with the option
    /// `timeline_recording`
    pub timeline_recording: bool,
    /// The shadow of the warm-up and its ledger row (recording/shadow.rs)
    pub shadow: bool,
    /// `recipe_lcm`, `computed_lcm` and `serializable_transfer_plan` of the run's plan
    pub transfer_plan: bool,
    /// What the lanes verdict reads of a run of the copies (`copyLaneTakes`; recording/copies.rs)
    pub copies: bool,
    /// Encode copies.made as the same flat pairs used at ladder ends.
    pub flat_counts: bool,
    /// Index the takes by their recorder and encode stops and hands as triples.
    pub flat_takes: bool,
    /// At a ladder stop, return just copies.output_belt alongside copies_at_ends.
    pub copies_belt: bool,
    /// The output cycle plan's numbers, the output inserters and machines, the target, the window cycle (execution/outcome.rs)
    pub output_cycle_plan: bool,
    /// `fractionalStartOf`, `plannedTerminalSwingCount`, `plannedWithFractionalSwings` and each entity's total and
    /// needed counts (execution/outcome.rs `PlanMarks`)
    pub plan_marks: bool,
    /// What the lane check's run of one copy alone reads: a drop recorder on every inserter and its hands by item
    /// (`runAlone`'s `recordInserters`; recording/drops.rs)
    pub drops: bool,
    /// Hands and pickups in drops as flat triples with a shared item table.
    pub flat_drops: bool,
    /// `wake_activations`: the span's update list observed, each Activation it made with its cause (world/scheduling.rs
    /// `Event`); observing changes no state, so the run is the same without it
    pub wake_activations: bool,
    /// `output_lines` of a run of the hand section (`output_belt`): each installed drop's status `hand`, the judged window
    /// and no hands. By default, record the member when the config states `output_lines`.
    pub output_lines: Option<bool>,
    /// Encode output line evidence as compact event rows for the ladder judge.
    pub line_events: bool,
    /// `loss_feeds`: what each cut of the loss trials did (session/loss_feeds.rs): every inserter's pickups from the cut to the
    /// restore, and the crafts finished in the cut's last bin. It keeps the run's loss series, so it is asked of a run of few
    /// trials; refused on a run of the copies
    pub loss_feeds: bool,
}

pub(crate) fn members_of(asked: Option<&OrderedJsonValue>) -> Result<Members, String> {
    let Some(asked) = asked else { return Ok(Members::default()) };
    let OrderedJsonValue::Object(object) = asked else {
        return Err(format!("members {asked}: not an object"));
    };
    // Report the first bad member in input order, with the boolean check ahead of the name check.
    let mut m = Members::default();
    for (name, value) in &object.0 {
        let on = value.scalar().as_bool().ok_or_else(|| format!("members.{name}: not a boolean"))?;
        let field = match name.as_str() {
            "transfers" => &mut m.transfers,
            "final_history" => &mut m.final_history,
            "transitions" => &mut m.transitions,
            "stock" => &mut m.stock,
            "stock_runs" => &mut m.stock_runs,
            "timetable_runs" => &mut m.timetable_runs,
            "stock_periods" => &mut m.stock_periods,
            "stock_texts" => &mut m.stock_texts,
            "stock_held" => &mut m.stock_held,
            "fuel_levels" => &mut m.fuel_levels,
            "timeline_recording" => &mut m.timeline_recording,
            "shadow" => &mut m.shadow,
            "transfer_plan" => &mut m.transfer_plan,
            "copies" => &mut m.copies,
            "flat_counts" => &mut m.flat_counts,
            "flat_takes" => &mut m.flat_takes,
            "copies_belt" => &mut m.copies_belt,
            "output_cycle_plan" => &mut m.output_cycle_plan,
            "plan_marks" => &mut m.plan_marks,
            "drops" => &mut m.drops,
            "flat_drops" => &mut m.flat_drops,
            "wake_activations" => &mut m.wake_activations,
            "loss_feeds" => &mut m.loss_feeds,
            "line_events" => &mut m.line_events,
            "output_lines" => {
                m.output_lines = Some(on);
                continue;
            }
            _ => return Err(format!("members.{name}: not a member the core returns")),
        };
        *field = on;
    }
    if m.stock_runs && m.stock_periods {
        return Err("members.stock_periods: with stock_runs (one stock form at a time)".into());
    }
    Ok(m)
}
