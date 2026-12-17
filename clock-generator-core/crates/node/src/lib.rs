//! The core as a Node add-on (JSON text both ways, nothing held by V8 outside its own
//! heap). It holds no simulator logic: a job handle is an `engine::codec::Session`, and every call returns text.
//! - `openBuiltinJob(dataPath, dataJson?)`: open on the game data with computed pickup distances.
//! - `openJob(dataPath, radiusPath, dataJson?)`: caller-supplied game data or the data file, and the pickup radius table, read once a job; `{"ok":true,"handle":n}`
//! - `runJob(handle, request)`: `request` = `{"config": <config codec text>, "options": <options codec text>}` (both JSON
//!   strings, so the core parses the caller's exact bytes), for a run of the copies `"copies": <layout text>` (the
//!   `SharedLaneLayout` `runOnSharedLanes` is given, `{rows, copies: {later}}`), with `"members":
//!   {"transfers", "final_history", "transitions", "stock", "stock_runs", "stock_periods", "shadow", "transfer_plan",
//!   "copies"}` (each a boolean) where the caller reads those
//!   (`contracts::request::members_of`; `stock_runs` gives the stock as run lists, `stock_periods` in its periodic form,
//!   `codec::stock_as_periods`, not both); the result is the answer text (`answer_text::outcome_text`), or
//!   `{"ok":false,"refused":<reason>,"panic":<bool>}`. Nothing throws across the boundary: a refusal of the core, a bad
//!   request and a panic of the core (caught: the profile `addon` unwinds) all come back as a refusal.
//! - `runJobBatch(handle, requests)`: `{answers, memberMs}`: the answer of each request, the same as `runJob`'s, in request
//!   order, made on up to CORE_BATCH_THREADS threads (default 1: on the calling thread, one after another), each run on one
//!   thread (`engine_batch::run_batch`); each run's ms. A panic of one run is that run's refusal.
//! - `outputLinesPreflight(config)`: the eligible status of each drop of a config's output lines, from the config alone
//! - `closeJob(handle)`, `jobSizes(handle)` (configs parsed, worlds prepared), `panicCaughtForTest()` (the catch, proven)

use std::cell::RefCell;
use std::collections::HashMap;

use engine::codec::Session;
use engine::config::RadiusTable;
use engine_batch::{caught, refused};
use napi_derive::napi;
use serde_json::json;

thread_local! {
    static JOBS: RefCell<(u32, HashMap<u32, Session>)> = RefCell::new((0, HashMap::new()));
}

fn open(data_path: &str, radius_path: Option<&str>, supplied: Option<String>) -> Result<Session, String> {
    let data_text = match supplied {
        Some(text) => text,
        None => std::fs::read_to_string(data_path).map_err(|e| format!("{data_path}: {e}"))?,
    };
    let data: engine::config::FactorioGameData = serde_json::from_str(&data_text).map_err(|e| format!("the game data: {e}"))?;
    let radius = match radius_path {
        Some(path) => {
            let text = std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))?;
            RadiusTable::parse(&text)?
        }
        None => RadiusTable::builtin(),
    };
    Ok(Session::new(data, radius))
}

#[napi]
pub fn open_job(data_path: String, radius_path: String, data_json: Option<String>) -> String {
    install(&data_path, Some(&radius_path), data_json)
}

#[napi]
pub fn open_builtin_job(data_path: String, data_json: Option<String>) -> String {
    install(&data_path, None, data_json)
}

fn install(data_path: &str, radius_path: Option<&str>, data_json: Option<String>) -> String {
    match caught(|| open(data_path, radius_path, data_json)) {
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
    JOBS.with(|jobs| {
        let mut jobs = jobs.borrow_mut();
        match jobs.1.get_mut(&handle) {
            Some(session) => engine_batch::run_one(session, &request),
            // a bad request is refused as such before the job is looked up
            None => engine_batch::request_refusal(&request).unwrap_or_else(|| refused(format!("no job {handle}"), false)),
        }
    })
}

/// What `runJobBatch` returns
#[napi(object)]
pub struct BatchAnswers {
    /// Each request's answer text, the same as `runJob`'s, in request order
    pub answers: Vec<String>,
    /// Each run's ms: its admission on the calling thread and its ticks and answer on its thread
    pub member_ms: Vec<f64>,
}

/// The threads of a batch: CORE_BATCH_THREADS, default 1
fn batch_threads() -> usize {
    std::env::var("CORE_BATCH_THREADS").ok().and_then(|t| t.trim().parse::<usize>().ok()).filter(|t| *t >= 1).unwrap_or(1)
}

#[napi]
pub fn run_job_batch(handle: u32, requests: Vec<String>) -> BatchAnswers {
    JOBS.with(|jobs| {
        let mut jobs = jobs.borrow_mut();
        let Some(session) = jobs.1.get_mut(&handle) else {
            let answers = requests.iter().map(|r| engine_batch::request_refusal(r).unwrap_or_else(|| refused(format!("no job {handle}"), false))).collect();
            return BatchAnswers { answers, member_ms: vec![0.0; requests.len()] };
        };
        let batch = engine_batch::run_batch(session, &requests, batch_threads());
        BatchAnswers { answers: batch.answers, member_ms: batch.member_ms }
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

/// The output lines' preflight of a config (JSON text): each drop's eligible status, from the config alone
/// (`engine::output_belt_config::preflight_text`); a panic comes back as a refusal
#[napi]
pub fn output_lines_preflight(config: String) -> String {
    match caught(|| engine::output_belt_config::preflight_text(&config)) {
        Ok(text) => text,
        Err(panic) => refused(format!("panic: {panic}"), true),
    }
}

/// A panic raised inside the same catch `runJob` uses: the refusal it comes back as
#[napi]
pub fn panic_caught_for_test() -> String {
    match caught(|| -> String { panic!("a test panic") }) {
        Ok(text) => text,
        Err(panic) => refused(format!("panic: {panic}"), true),
    }
}

#[napi]
pub fn begin_proof_cache(handle: u32, epoch: u32, budget: u32, minimum_bin: u32) {
    engine::loss::continuation::begin(handle, epoch, budget as usize, i64::from(minimum_bin));
}

#[napi]
pub fn proof_cache_counts(handle: u32) -> String {
    json!(engine::loss::continuation::counts(handle)).to_string()
}

#[napi]
pub fn end_proof_cache(handle: u32) -> String {
    json!(engine::loss::continuation::end(handle)).to_string()
}

#[napi]
pub fn run_proof_request(handle: u32, request: String, key: String) -> String {
    engine::loss::continuation::with_request(handle, key, || run_job(handle, request))
}
