//! A job's requests as the Node add-on takes them (crates/node), with no Node in it, so that they are tested here:
//! - `run_one(session, request)`: the add-on's `runJob` (the request text in, the answer text out, a refusal for a bad
//!   request, a refusal of the core and a caught panic);
//!   A request with `"kind": "prepare_only"` asks for the prepare step alone (`Session::prepare_only`), no run; one with
//!   `"kind": "part"` the steps of one part of the build (`Session::part`), no tick.
//! - `run_batch(session, requests, threads)`: the same answers for several requests, made on up to `threads`
//!   threads. Each run is admitted first on the calling thread, in request order (`Session::admit`: the config parsed, the
//!   world prepared, the only steps that change the session), then the runs tick against the session shared read-only
//!   (`Session::run_admitted` takes `&Session`), each run on one thread, its answer made on that thread; answers in request
//!   order. A panic of one run is caught on its thread and comes back as that run's refusal.
//!
//! The sharing is checked by the compiler: `std::thread::scope` borrows `&Session` into the threads, which needs `Session`
//! (its game data, radius table, parsed configs and prepared worlds) to be `Sync`, and nothing is written while they run.
#![forbid(unsafe_code)]

use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use engine::codec::{Admitted, RequestKind, Session};
use engine::run::Members;
use serde_json::{json, Value};

/// The stack of a thread that ticks a run: as large as a main thread's usual 8 MiB (a spawned thread's default is 2 MiB)
const RUN_THREAD_STACK: usize = 8 << 20;

pub fn refused(reason: impl Into<String>, panic: bool) -> String {
    json!({"ok": false, "refused": reason.into(), "panic": panic}).to_string()
}

/// The text of a caught panic's payload
pub fn panic_text(payload: Box<dyn std::any::Any + Send>) -> String {
    match payload.downcast::<String>() {
        Ok(s) => *s,
        Err(payload) => payload.downcast::<&'static str>().map(|s| (*s).to_string()).unwrap_or_else(|_| "a panic with no text".into()),
    }
}

/// `work` with a panic caught: Ok of its value, or Err of the panic's text
pub fn caught<T>(work: impl FnOnce() -> T) -> Result<T, String> {
    catch_unwind(AssertUnwindSafe(work)).map_err(panic_text)
}

/// A request read: its config and options texts, the members, the layout of a run of the copies, its kind; or the
/// refusal's text
fn read_request(request: &str) -> Result<(Value, Members, RequestKind), String> {
    let parsed: Value = match serde_json::from_str(request) {
        Ok(v) => v,
        Err(e) => return Err(refused(format!("request: {e}"), false)),
    };
    if parsed.get("config").and_then(Value::as_str).is_none() || parsed.get("options").and_then(Value::as_str).is_none() {
        return Err(refused("request: no config or options text", false));
    }
    let kind = engine::codec::request_kind(&parsed).map_err(|why| refused(why, false))?;
    if kind == RequestKind::PrepareOnly || kind == RequestKind::Part {
        return Ok((parsed, Members::default(), kind));
    }
    let members = match engine::codec::members_of(parsed.get("members")) {
        Ok(m) => m,
        Err(why) => return Err(refused(format!("request: {why}"), false)),
    };
    match parsed.get("copies") {
        None | Some(Value::String(_)) => {}
        Some(_) => return Err(refused("request: copies is not a layout text", false)),
    }
    Ok((parsed, members, kind))
}

/// A prepare-only request's answer (`Session::prepare_only`), a refusal and a caught panic as `run_one` gives them
fn prepare_only(session: &mut Session, parsed: &Value) -> String {
    let (config, options, _) = texts(parsed);
    match caught(|| session.prepare_only(config, options)) {
        Ok(Ok(text)) => text,
        Ok(Err(why)) => refused(why, false),
        Err(panic) => {
            session.forget_prepared();
            refused(format!("panic: {panic}"), true)
        }
    }
}

/// A part request's answer (`Session::part`), a refusal and a caught panic as `run_one` gives them
fn part(session: &mut Session, parsed: &Value) -> String {
    let (config, options, _) = texts(parsed);
    match caught(|| session.part(config, options, &parsed["steps"])) {
        Ok(Ok(text)) => text,
        Ok(Err(why)) => refused(why, false),
        Err(panic) => refused(format!("panic: {panic}"), true),
    }
}

/// The refusal of a request that cannot be read, where it cannot
pub fn request_refusal(request: &str) -> Option<String> {
    read_request(request).err()
}

fn texts(parsed: &Value) -> (&str, &str, Option<&str>) {
    (parsed["config"].as_str().unwrap_or_default(), parsed["options"].as_str().unwrap_or_default(), parsed.get("copies").and_then(Value::as_str))
}

/// One run (the add-on's `runJob`)
pub fn run_one(session: &mut Session, request: &str) -> String {
    let (parsed, members, kind) = match read_request(request) {
        Ok(read) => read,
        Err(refusal) => return refusal,
    };
    if kind == RequestKind::PrepareOnly {
        return prepare_only(session, &parsed);
    }
    if kind == RequestKind::Part {
        return part(session, &parsed);
    }
    let (config, options, copies) = texts(&parsed);
    match caught(|| session.run(config, options, copies, members)) {
        Ok(Ok(text)) => text,
        Ok(Err(why)) => refused(why, false),
        Err(panic) => {
            // the run may have stopped inside a preparation: none is kept
            session.forget_prepared();
            refused(format!("panic: {panic}"), true)
        }
    }
}

/// What a batch gives: the answers in request order, and each run's ms (its admission on the calling thread plus its ticks
/// and answer on its thread)
pub struct Batch {
    pub answers: Vec<String>,
    pub member_ms: Vec<f64>,
}

/// The runs of `requests`, each answer the same as `run_one`'s, made on up to `threads` threads (1: on the calling thread,
/// one after another, no thread spawned)
pub fn run_batch(session: &mut Session, requests: &[String], threads: usize) -> Batch {
    let n = requests.len();
    let mut answers: Vec<Option<String>> = vec![None; n];
    let mut member_ms = vec![0.0; n];
    let mut admitted: Vec<(usize, Admitted)> = Vec::with_capacity(n);
    // admitted in request order, on the calling thread: the session's caches grow as `run_one` in sequence grows them
    for (i, request) in requests.iter().enumerate() {
        let started = Instant::now();
        match read_request(request) {
            Err(refusal) => answers[i] = Some(refusal),
            // the prepare alone: answered here, at its admission, on the calling thread
            Ok((parsed, _, RequestKind::PrepareOnly)) => answers[i] = Some(prepare_only(session, &parsed)),
            Ok((parsed, _, RequestKind::Part)) => answers[i] = Some(part(session, &parsed)),
            Ok((parsed, members, RequestKind::Run)) => {
                let (config, options, copies) = texts(&parsed);
                match caught(|| session.admit(config, options, copies, members)) {
                    Ok(Ok(a)) => admitted.push((i, a)),
                    Ok(Err(why)) => answers[i] = Some(refused(why, false)),
                    Err(panic) => {
                        session.forget_prepared();
                        answers[i] = Some(refused(format!("panic: {panic}"), true));
                    }
                }
            }
        }
        member_ms[i] += started.elapsed().as_secs_f64() * 1000.0;
    }
    let shared: &Session = session;
    let ticked = each_on_threads(&admitted, threads, |(_, a)| match caught(|| shared.run_admitted(a)) {
        Ok(Ok(text)) => (text, false),
        Ok(Err(why)) => (refused(why, false), false),
        Err(panic) => (refused(format!("panic: {panic}"), true), true),
    });
    let mut panicked = false;
    for ((i, _), ((text, panic), ms)) in admitted.iter().zip(ticked) {
        answers[*i] = Some(text);
        member_ms[*i] += ms;
        panicked |= panic;
    }
    if panicked {
        // as `run_one` after a panic: no preparation is kept
        session.forget_prepared();
    }
    Batch { answers: answers.into_iter().map(|a| a.unwrap_or_else(|| refused("batch: no answer", false))).collect(), member_ms }
}

/// `work` of every item, on up to `threads` threads (the calling thread one of them), each item on one thread, taken in
/// order as threads come free; the results in the items' order with each item's ms. A panic of `work` is not caught here
/// (the caller's `work` catches its own): it ends the scope and goes on in the caller.
pub fn each_on_threads<T: Sync, R: Send>(items: &[T], threads: usize, work: impl Fn(&T) -> R + Sync) -> Vec<(R, f64)> {
    let timed = |item: &T| {
        let started = Instant::now();
        let r = work(item);
        (r, started.elapsed().as_secs_f64() * 1000.0)
    };
    let threads = threads.max(1).min(items.len().max(1));
    if threads == 1 {
        return items.iter().map(timed).collect();
    }
    let next = AtomicUsize::new(0);
    let slots: Vec<Mutex<Option<(R, f64)>>> = items.iter().map(|_| Mutex::new(None)).collect();
    let drain = || loop {
        let i = next.fetch_add(1, Ordering::Relaxed);
        if i >= items.len() {
            break;
        }
        let done = timed(&items[i]);
        *slots[i].lock().unwrap_or_else(|e| e.into_inner()) = Some(done);
    };
    std::thread::scope(|scope| {
        let mut spawned = Vec::with_capacity(threads - 1);
        for _ in 1..threads {
            let builder = std::thread::Builder::new().stack_size(RUN_THREAD_STACK);
            match builder.spawn_scoped(scope, &drain) {
                Ok(handle) => spawned.push(handle),
                // no thread to be had: the others (and the calling thread) take its items
                Err(_) => break,
            }
        }
        drain();
        for handle in spawned {
            if let Err(payload) = handle.join() {
                std::panic::resume_unwind(payload);
            }
        }
    });
    slots.into_iter().map(|slot| slot.into_inner().unwrap_or_else(|e| e.into_inner()).expect("every item taken")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_on_threads_keeps_the_order_at_every_count() {
        let items: Vec<u64> = (0..37).collect();
        for threads in [1, 2, 3, 8, 64] {
            let out: Vec<u64> = each_on_threads(&items, threads, |x| x * x).into_iter().map(|(r, _)| r).collect();
            assert_eq!(out, items.iter().map(|x| x * x).collect::<Vec<_>>(), "threads {threads}");
        }
    }

    #[test]
    fn a_panic_of_one_item_is_that_items_refusal() {
        let items: Vec<u32> = (0..9).collect();
        for threads in [1, 2, 8] {
            let out = each_on_threads(&items, threads, |&x| match caught(|| if x == 4 { panic!("member {x}") } else { x * 10 }) {
                Ok(v) => v.to_string(),
                Err(panic) => refused(format!("panic: {panic}"), true),
            });
            for (i, (text, _)) in out.iter().enumerate() {
                if i == 4 {
                    assert!(engine::codec::same_answer(text, r#"{"ok":false,"refused":"panic: member 4","panic":true}"#), "{text}");
                } else {
                    assert_eq!(text, &(i * 10).to_string());
                }
            }
        }
    }

    #[test]
    fn a_bad_request_is_refused_in_a_batch_as_alone() {
        let mut session = Session::new(json!({}), engine::config::RadiusTable::parse(r#"{"layouts":[]}"#).unwrap_or_else(|_| panic!("radius")));
        let requests: Vec<String> = vec!["not json".into(), r#"{"config":1}"#.into(), r#"{"config":"{}","options":"{}","members":{"x":true}}"#.into(),
            r#"{"config":"{}","options":"{}"}"#.into(), r#"{"kind":"prepare_only","config":"{}","options":"{}"}"#.into(),
            r#"{"kind":"prepare","config":"{}","options":"{}"}"#.into(), r#"{"kind":"prepare_only","config":"{}","options":"{}","members":{}}"#.into()];
        let alone: Vec<String> = requests.iter().map(|r| run_one(&mut session, r)).collect();
        // every one a refusal: the kinds by name, the prepare's of a config it cannot read
        assert!(alone.iter().all(|a| a.starts_with(r#"{"ok":false"#)), "{alone:?}");
        assert!(alone[5].contains("kind \\\"prepare\\\"") && alone[6].contains("prepare_only request with members"), "{alone:?}");
        for threads in [1, 2, 8] {
            let batch = run_batch(&mut session, &requests, threads).answers;
            assert_eq!(batch.len(), alone.len());
            assert!(batch.iter().zip(&alone).all(|(a, b)| engine::codec::same_answer(a, b)), "{batch:?} against {alone:?}");
        }
    }
}
