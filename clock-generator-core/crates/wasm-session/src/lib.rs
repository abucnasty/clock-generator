//! The core's session as WebAssembly (wasm32-unknown-unknown, raw exports, no wasm-bindgen, no imports): the Node add-on's
//! interface (crates/node) with texts in and texts out, so that a run's answer is the add-on's.
//!
//! Text crosses through two buffers in the module's memory, both owned here (no `unsafe`):
//! - in: the host asks `input_alloc(len)` for a buffer of `len` bytes, writes the UTF-8 text at the address it returns, then
//!   calls the function that reads it (`open_builtin_job`, `open_job`, `run_job`), which takes the buffer (it is empty after);
//! - out: a function that answers returns the answer's length in bytes; the host reads them at `out_ptr()` and calls
//!   `out_free()`, which gives the memory back to the allocator (the module's memory itself never shrinks).
//!
//! Exports (names as the add-on's, in snake case):
//! - `open_builtin_job(handle)`: the input holds only the game data. The job computes its pickup distances.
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

use engine::codec::Session;
use engine::request::{Request, refused};
use engine::config::RadiusTable;
use serde_json::json;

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

fn open(data_text: &str, radius_text: Option<&str>, handle: u32) -> Result<String, String> {
    let data: engine::config::FactorioGameData = serde_json::from_str(data_text).map_err(|e| format!("the game data: {e}"))?;
    let radius = match radius_text { Some(text) => RadiusTable::parse(text)?, None => RadiusTable::builtin() };
    Ok(JOBS.with(|jobs| {
        let mut jobs = jobs.borrow_mut();
        let handle = if handle == 0 { jobs.last + 1 } else { handle };
        jobs.last = jobs.last.max(handle);
        jobs.open.insert(handle, Session::new(data, radius));
        json!({"ok": true, "handle": handle}).to_string()
    }))
}

/// Opens a job on just the game data in the input buffer.
#[no_mangle]
pub extern "C" fn open_builtin_job(handle: u32) -> usize {
    hooked();
    let input = take_input();
    let text = match std::str::from_utf8(&input) {
        Ok(data) => open(data, None, handle).unwrap_or_else(|why| refused(why, false)),
        Err(_) => refused("open: a text is not UTF-8", false),
    };
    answer(text)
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
            (Ok(data), Ok(radius)) => open(data, Some(radius), handle).unwrap_or_else(|why| refused(why, false)),
            _ => refused("open: a text is not UTF-8", false),
        }
    };
    answer(text)
}

/// One run: the input holds the request text; the answer's length (the add-on's `runJob`: a bad request is refused as such
/// before the job is looked up)
#[no_mangle]
pub extern "C" fn run_job(handle: u32) -> usize {
    hooked();
    let text = match String::from_utf8(take_input()) {
        Err(_) => refused("request: not UTF-8", false),
        Ok(text) => match Request::read(&text) {
            Err(why) => refused(why, false),
            Ok(request) => JOBS.with(|jobs| match jobs.borrow_mut().open.get_mut(&handle) {
                Some(session) => request.run(session).unwrap_or_else(|why| refused(why,false)),
                None => refused(format!("no job {handle}"),false),
            }),
        },
    };
    answer(text)
}

/// The output lines' preflight of the config text in the input (the add-on's `outputLinesPreflight`; the answer's length)
#[no_mangle]
pub extern "C" fn output_lines_preflight() -> usize {
    hooked();
    let text = match String::from_utf8(take_input()) {
        Err(_) => refused("config: not UTF-8", false),
        Ok(config) => engine::output_belt_config::preflight_text(&config),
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
