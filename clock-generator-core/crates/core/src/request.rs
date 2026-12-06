//! The text contract shared by single, batch and WebAssembly jobs.
use crate::codec::Session;
use crate::input::Input;
use crate::run::Members;
use serde::{Deserialize, Deserializer, Serialize};

fn present<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Input>, D::Error> {
    Input::deserialize(d).map(Some)
}

#[derive(Deserialize)]
struct Envelope {
    config: String,
    options: String,
    #[serde(default, deserialize_with = "present")]
    kind: Option<Input>,
    #[serde(default, deserialize_with = "present")]
    members: Option<Input>,
    #[serde(default, deserialize_with = "present")]
    copies: Option<Input>,
    #[serde(default)]
    steps: Option<Input>,
}

pub struct Request {
    pub config: String,
    pub options: String,
    pub operation: Operation,
}

pub enum Operation {
    Run { members: Members, copies: Option<String> },
    Prepare,
    Part(Vec<Input>),
}

impl Request {
    pub fn read(text: &str) -> Result<Self, String> {
        if !text.trim_start().starts_with('{') {
            serde_json::from_str::<serde_json::Value>(text).map_err(|e| format!("request: {e}"))?;
            return Err("request: no config or options text".into());
        }
        let envelope: Envelope = match serde_json::from_str(text) {
            Ok(envelope) => envelope,
            Err(_) => {
                // Preserve syntax diagnostics even after an invalid field; repeated envelope names take the last value.
                let input: Input = serde_json::from_str(text).map_err(|e| format!("request: {e}"))?;
                if !matches!(input, Input::Object(_)) {
                    return Err("request: no config or options text".into());
                }
                input.decode().map_err(|_| "request: no config or options text".to_owned())?
            }
        };
        let Envelope {
            config,
            options,
            kind,
            members,
            copies,
            steps,
        } = envelope;
        let operation = match kind {
            None => {
                let members = members_of(members.as_ref()).map_err(|why| format!("request: {why}"))?;
                let copies = copies
                    .map(|v| match v {
                        Input::Scalar(serde_json::Value::String(layout)) => Ok(layout),
                        _ => Err("request: copies is not a layout text"),
                    })
                    .transpose()?;
                Operation::Run { members, copies }
            }
            Some(kind) => match kind.scalar().as_str() {
                Some(name @ ("prepare_only" | "part")) => {
                    if members.is_some() || copies.is_some() {
                        return Err(format!("request: a {name} request with members or copies"));
                    }
                    if name == "prepare_only" {
                        Operation::Prepare
                    } else if let Some(Input::Array(steps)) = steps {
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

    pub fn run(&self, session: &mut Session) -> Result<String, String> {
        match &self.operation {
            Operation::Run { members, copies } => session.run(&self.config, &self.options, copies.as_deref(), *members),
            Operation::Prepare => session.prepare_only(&self.config, &self.options),
            Operation::Part(steps) => session.part(&self.config, &self.options, steps),
        }
    }
}

pub(crate) fn members_of(asked: Option<&Input>) -> Result<Members, String> {
    let Some(asked) = asked else { return Ok(Members::default()) };
    let Input::Object(object) = asked else {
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
            "stock_periods" => &mut m.stock_periods,
            "fuel_levels" => &mut m.fuel_levels,
            "timeline_recording" => &mut m.timeline_recording,
            "shadow" => &mut m.shadow,
            "transfer_plan" => &mut m.transfer_plan,
            "copies" => &mut m.copies,
            "output_cycle_plan" => &mut m.output_cycle_plan,
            "plan_marks" => &mut m.plan_marks,
            "drops" => &mut m.drops,
            "wake_activations" => &mut m.wake_activations,
            _ => return Err(format!("members.{name}: not a member the core returns")),
        };
        *field = on;
    }
    if m.stock_runs && m.stock_periods {
        return Err("members.stock_periods: with stock_runs (one stock form at a time)".into());
    }
    Ok(m)
}

#[derive(Serialize)]
struct Refusal {
    ok: bool,
    refused: String,
    panic: bool,
}

pub fn refused(reason: impl Into<String>, panic: bool) -> String {
    serde_json::to_string(&Refusal {
        ok: false,
        refused: reason.into(),
        panic,
    })
    .expect("a refusal serializes")
}
