//! The core as a Node add-on (JSON text both ways, nothing held by V8 outside its own
//! heap). It holds no simulator logic: a job handle is an `engine::codec::Session`, and every call returns text.
//! - `openJob(dataPath, radiusPath)`: the game data and the pickup radius table read once a job; `{"ok":true,"handle":n}`
//! - `runJob(handle, request)`: `request` = `{"config": <config codec text>, "options": <options codec text>}` (both JSON
//!   strings, so the core parses the caller's exact bytes), for a run of the copies `"copies": <layout text>` (the
//!   `SharedLaneLayout` `runOnSharedLanes` is given, `{rows, copies: {later}}`), with `"members":
//!   {"transfers", "final_history", "transitions", "stock", "stock_runs", "stock_periods", "shadow", "transfer_plan",
//!   "copies"}` (each a boolean) where the caller reads those
//!   (`codec::members_of`; `stock_runs` gives the stock in its compact form, `codec::stock_as_runs`, `stock_periods` in
//!   its periodic form, `codec::stock_as_periods`, not both); the result is `codec::outcome_as_value_with`, or
//!   `{"ok":false,"refused":<reason>,"panic":<bool>}`. Nothing throws across the boundary: a refusal of the core, a bad
//!   request and a panic of the core (caught: the profile `addon` unwinds) all come back as a refusal.
//! - `closeJob(handle)`, `jobSizes(handle)` (configs parsed, worlds prepared), `panicCaughtForTest()` (the catch, proven)

use std::cell::RefCell;
use std::collections::HashMap;
use std::panic::{catch_unwind, AssertUnwindSafe};

use engine::codec::Session;
use engine::config::RadiusTable;
use napi_derive::napi;
use serde_json::{json, Value};

thread_local! {
    static JOBS: RefCell<(u32, HashMap<u32, Session>)> = RefCell::new((0, HashMap::new()));
}

fn refused(reason: impl Into<String>, panic: bool) -> String {
    json!({"ok": false, "refused": reason.into(), "panic": panic}).to_string()
}

/// The text of a caught panic's payload
fn panic_text(payload: Box<dyn std::any::Any + Send>) -> String {
    match payload.downcast::<String>() {
        Ok(s) => *s,
        Err(payload) => payload.downcast::<&'static str>().map(|s| (*s).to_string()).unwrap_or_else(|_| "a panic with no text".into()),
    }
}

/// `work` with a panic caught: Ok of its value, or Err of the panic's text
fn caught<T>(work: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(work)).map_err(panic_text)
}

fn open(data_path: &str, radius_path: &str) -> Result<Session, String> {
    let data_text = std::fs::read_to_string(data_path).map_err(|e| format!("{data_path}: {e}"))?;
    let data: Value = serde_json::from_str(&data_text).map_err(|e| format!("the game data: {e}"))?;
    let radius_text = std::fs::read_to_string(radius_path).map_err(|e| format!("{radius_path}: {e}"))?;
    let radius = RadiusTable::parse(&radius_text)?;
    Ok(Session::new(data, radius))
}

#[napi]
pub fn open_job(data_path: String, radius_path: String) -> String {
    match caught(|| open(&data_path, &radius_path)) {
        Ok(Ok(session)) => JOBS.with(|jobs| {
            let mut jobs = jobs.borrow_mut();
            jobs.0 += 1;
            let handle = jobs.0;
            jobs.1.insert(handle, session);
            json!({"ok": true, "handle": handle}).to_string()
        }),
        Ok(Err(why)) => refused(why, false),
        Err(panic) => refused(format!("panic: {panic}"), true),
    }
}

#[napi]
pub fn run_job(handle: u32, request: String) -> String {
    let parsed: Value = match serde_json::from_str(&request) {
        Ok(v) => v,
        Err(e) => return refused(format!("request: {e}"), false),
    };
    let (Some(config), Some(options)) = (parsed.get("config").and_then(Value::as_str), parsed.get("options").and_then(Value::as_str)) else {
        return refused("request: no config or options text", false);
    };
    let members = match engine::codec::members_of(parsed.get("members")) {
        Ok(m) => m,
        Err(why) => return refused(format!("request: {why}"), false),
    };
    let copies = match parsed.get("copies") {
        None => None,
        Some(Value::String(layout)) => Some(layout.as_str()),
        Some(_) => return refused("request: copies is not a layout text", false),
    };
    JOBS.with(|jobs| {
        let mut jobs = jobs.borrow_mut();
        let Some(session) = jobs.1.get_mut(&handle) else { return refused(format!("no job {handle}"), false) };
        match caught(|| session.run(config, options, copies, members)) {
            Ok(Ok(value)) => value.to_string(),
            Ok(Err(why)) => refused(why, false),
            Err(panic) => {
                // the run may have stopped inside a preparation: none is kept
                session.forget_prepared();
                refused(format!("panic: {panic}"), true)
            }
        }
    })
}

#[napi]
pub fn close_job(handle: u32) -> bool {
    JOBS.with(|jobs| jobs.borrow_mut().1.remove(&handle).is_some())
}

#[napi]
pub fn job_sizes(handle: u32) -> String {
    JOBS.with(|jobs| match jobs.borrow().1.get(&handle) {
        Some(s) => {
            let (configs, prepared) = s.sizes();
            json!({"configs": configs, "prepared": prepared}).to_string()
        }
        None => refused(format!("no job {handle}"), false),
    })
}

/// A panic raised inside the same catch `runJob` uses: the refusal it comes back as
#[napi]
pub fn panic_caught_for_test() -> String {
    match caught(|| -> String { panic!("a test panic") }) {
        Ok(text) => text,
        Err(panic) => refused(format!("panic: {panic}"), true),
    }
}
