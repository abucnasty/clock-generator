//! The core's session as WebAssembly (wasm32-unknown-unknown, raw exports, no wasm-bindgen, no imports): the Node add-on's
//! interface (crates/node) with texts in and texts out, so that a run's answer is the add-on's.
//!
//! Text crosses through two buffers in the module's memory, both owned here (no `unsafe`):
//! - in: the host asks `input_alloc(len)` for a buffer of `len` bytes, writes the UTF-8 text at the address it returns, then
//!   calls the function that reads it (`open_job`, `run_job`), which takes the buffer (it is empty after);
//! - out: a function that answers returns the answer's length in bytes; the host reads them at `out_ptr()` and calls
//!   `out_free()`, which gives the memory back to the allocator (the module's memory itself never shrinks).
//!
//! Exports (names as the add-on's, in snake case):
//! - `open_job(data_len, handle)`: the input holds the game data text (`data_len` bytes) and then the pickup radius table
//!   text; the answer `{"ok":true,"handle":n}` or a refusal. The host reads the files (the add-on takes their paths).
//! - `run_job(handle)`: the input holds the request text (the add-on's `runJob`: `run_one` below); the answer text. A
//!   request with `"kind": "prepare_only"` asks for the prepare step alone (`Session::prepare_only`), one with `"kind":
//!   "part"` the steps of one part of the build (`Session::part`).
//! - `close_job(handle)` 1 or 0, `job_sizes(handle)` (answer text), `panic_for_test()`.
//!
//! A panic: the release profile aborts (and the shipped std for this target is built to abort), so nothing catches it here:
//! the module traps (`unreachable`, a `RuntimeError` in the host). Before it does, the panic hook keeps the refusal the
//! add-on would have returned, `{"ok":false,"refused":"panic: <text>","panic":true}`; `take_panic()` moves it to the answer
//! buffer. After a trap the instance's state is not to be trusted (a borrow left open): the host makes a new instance and
//! opens its jobs again (the session's caches change no answer).
//!
//! No `unsafe` block; the unsafe_code lint is not forbidden here only because it counts `#[no_mangle]`.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Once;

use engine::codec::{RequestKind, Session};
use engine::config::RadiusTable;
use engine::run::Members;
use serde_json::{json, Value};

struct Jobs {
    last: u32,
    open: HashMap<u32, Session>,
}

thread_local! {
    static JOBS: RefCell<Jobs> = RefCell::new(Jobs { last: 0, open: HashMap::new() });
    static INPUT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static OUT: RefCell<String> = const { RefCell::new(String::new()) };
    static PANIC: RefCell<Option<String>> = const { RefCell::new(None) };
}

static HOOK: Once = Once::new();

/// A refusal's text, as the add-on writes it
fn refused(reason: impl Into<String>, panic: bool) -> String {
    json!({"ok": false, "refused": reason.into(), "panic": panic}).to_string()
}

/// The panic hook, installed on the first call: keeps the refusal the add-on returns for a caught panic
fn hooked() {
    HOOK.call_once(|| {
        std::panic::set_hook(Box::new(|info| {
            let text = info.payload_as_str().unwrap_or("a panic with no text");
            let refusal = refused(format!("panic: {text}"), true);
            PANIC.with(|p| {
                if let Ok(mut p) = p.try_borrow_mut() {
                    *p = Some(refusal);
                }
            });
        }));
    });
}

fn take_input() -> Vec<u8> {
    INPUT.with(|i| std::mem::take(&mut *i.borrow_mut()))
}

/// Keeps `text` as the answer; its length in bytes
fn answer(text: String) -> usize {
    OUT.with(|o| {
        let mut o = o.borrow_mut();
        *o = text;
        o.len()
    })
}

/// A buffer of `len` bytes for the next text in; its address in the module's memory
#[no_mangle]
pub extern "C" fn input_alloc(len: usize) -> *mut u8 {
    hooked();
    INPUT.with(|i| {
        let mut i = i.borrow_mut();
        *i = vec![0u8; len];
        i.as_mut_ptr()
    })
}

/// The address of the last answer
#[no_mangle]
pub extern "C" fn out_ptr() -> *const u8 {
    OUT.with(|o| o.borrow().as_ptr())
}

/// Gives the last answer's memory back to the allocator
#[no_mangle]
pub extern "C" fn out_free() {
    OUT.with(|o| *o.borrow_mut() = String::new());
}

fn open(data_text: &str, radius_text: &str) -> Result<Session, String> {
    let data: Value = serde_json::from_str(data_text).map_err(|e| format!("the game data: {e}"))?;
    let radius = RadiusTable::parse(radius_text)?;
    Ok(Session::new(data, radius))
}

/// Opens a job: the input holds the game data text (its first `data_len` bytes) and then the radius table text. `handle`
/// 0 takes the next handle (as the add-on's `openJob`); another number opens the job under that handle (the host's
/// reopening of its jobs in a new instance after a trap, so that a job keeps its handle)
#[no_mangle]
pub extern "C" fn open_job(data_len: usize, handle: u32) -> usize {
    hooked();
    let input = take_input();
    let text = if data_len > input.len() {
        refused("open: the game data is longer than the input", false)
    } else {
        let (data, radius) = input.split_at(data_len);
        match (std::str::from_utf8(data), std::str::from_utf8(radius)) {
            (Ok(data), Ok(radius)) => match open(data, radius) {
                Ok(session) => JOBS.with(|jobs| {
                    let mut jobs = jobs.borrow_mut();
                    let handle = if handle == 0 { jobs.last + 1 } else { handle };
                    jobs.last = jobs.last.max(handle);
                    jobs.open.insert(handle, session);
                    json!({"ok": true, "handle": handle}).to_string()
                }),
                Err(why) => refused(why, false),
            },
            _ => refused("open: a text is not UTF-8", false),
        }
    };
    answer(text)
}

/// A request's parts, as the add-on's `runJob` reads them: the config and options texts, the members, the copies' layout
struct Request<'a> {
    config: &'a str,
    options: &'a str,
    members: Members,
    copies: Option<&'a str>,
    kind: RequestKind,
    /// A part request's steps
    steps: Option<&'a Value>,
}

/// Reads a parsed request as the add-on's `runJob` does, with its refusals in its order
fn request_of(parsed: &Value) -> Result<Request<'_>, String> {
    let (Some(config), Some(options)) = (parsed.get("config").and_then(Value::as_str), parsed.get("options").and_then(Value::as_str)) else {
        return Err(refused("request: no config or options text", false));
    };
    let kind = engine::codec::request_kind(parsed).map_err(|why| refused(why, false))?;
    if kind == RequestKind::PrepareOnly || kind == RequestKind::Part {
        return Ok(Request { config, options, members: Members::default(), copies: None, kind, steps: parsed.get("steps") });
    }
    let members = engine::codec::members_of(parsed.get("members")).map_err(|why| refused(format!("request: {why}"), false))?;
    let copies = match parsed.get("copies") {
        None => None,
        Some(Value::String(layout)) => Some(layout.as_str()),
        Some(_) => return Err(refused("request: copies is not a layout text", false)),
    };
    Ok(Request { config, options, members, copies, kind, steps: None })
}

/// One run: the input holds the request text; the answer's length (the add-on's `runJob`: a bad request is refused as such
/// before the job is looked up)
#[no_mangle]
pub extern "C" fn run_job(handle: u32) -> usize {
    hooked();
    let text = match String::from_utf8(take_input()) {
        Err(_) => refused("request: not UTF-8", false),
        Ok(request) => match serde_json::from_str::<Value>(&request) {
            Err(e) => refused(format!("request: {e}"), false),
            Ok(parsed) => match request_of(&parsed) {
                Err(refusal) => refusal,
                Ok(r) => JOBS.with(|jobs| {
                    let mut jobs = jobs.borrow_mut();
                    let answered = |session: &mut Session| match r.kind {
                        RequestKind::Run => session.run(r.config, r.options, r.copies, r.members),
                        RequestKind::PrepareOnly => session.prepare_only(r.config, r.options),
                        RequestKind::Part => session.part(r.config, r.options, r.steps.unwrap_or(&Value::Null)),
                    };
                    match jobs.open.get_mut(&handle) {
                        Some(session) => match answered(session) {
                            Ok(text) => text,
                            Err(why) => refused(why, false),
                        },
                        None => refused(format!("no job {handle}"), false),
                    }
                }),
            },
        },
    };
    answer(text)
}

#[no_mangle]
pub extern "C" fn close_job(handle: u32) -> u32 {
    JOBS.with(|jobs| jobs.borrow_mut().open.remove(&handle).is_some() as u32)
}

/// Configs parsed and worlds prepared (the answer's length)
#[no_mangle]
pub extern "C" fn job_sizes(handle: u32) -> usize {
    let text = JOBS.with(|jobs| match jobs.borrow().open.get(&handle) {
        Some(s) => {
            let (configs, prepared) = s.sizes();
            json!({"configs": configs, "prepared": prepared}).to_string()
        }
        None => refused(format!("no job {handle}"), false),
    });
    answer(text)
}

/// A panic, as `panicCaughtForTest` raises one: here the module traps, and `take_panic` gives the refusal
#[no_mangle]
pub extern "C" fn panic_for_test() {
    hooked();
    panic!("a test panic");
}

/// After a trap: the refusal the panic hook kept, moved to the answer (its length; 0 where no panic was kept, as for a
/// trap that was not a panic: memory exhausted, the stack overflowed)
#[no_mangle]
pub extern "C" fn take_panic() -> usize {
    let kept = PANIC.with(|p| p.try_borrow_mut().ok().and_then(|mut p| p.take()));
    match kept {
        Some(text) => OUT.with(|o| match o.try_borrow_mut() {
            Ok(mut o) => {
                *o = text;
                o.len()
            }
            Err(_) => 0,
        }),
        None => 0,
    }
}
