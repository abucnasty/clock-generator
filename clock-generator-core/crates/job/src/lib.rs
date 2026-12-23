//! A job's requests as the Node add-on takes them (crates/node), with no Node in it, so that they are tested here:
//! - `run_at(handle, request, lookup)`: the add-on's `runJob` (the request text in, the answer text out, a refusal for a bad
//!   request, a refusal of the core and a caught panic);
//!   A request with `"kind": "prepare_only"` asks for the prepare step alone (`Session::prepare_only`), no run; one with
//!   `"kind": "part"` the steps of one part of the build (`Session::part`), no tick.
#![forbid(unsafe_code)]

use std::panic::{catch_unwind, AssertUnwindSafe};

use engine::codec::Session;
use engine::request::{Operation, Request};
pub use engine::request::refused;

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

fn run_request(session: &mut Session, request: &Request) -> String {
    match caught(|| request.run(session)) {
        Ok(Ok(text)) => text,
        Ok(Err(why)) => refused(why,false),
        Err(panic) => {
            if !matches!(request.operation, Operation::Part(_)) { session.forget_prepared(); }
            refused(format!("panic: {panic}"),true)
        }
    }
}

/// Decode before looking up the session, then contain any panic from running the request.
pub fn run_at<'s>(handle: u32, text: &str, job: impl FnOnce() -> Option<&'s mut Session>) -> String {
    match Request::read_for_job(text, handle, job) {
        Ok((request, session)) => run_request(session, &request),
        Err(why) => refused(why, false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bad_request_is_refused() {
        let mut session = Session::new(engine::config::FactorioGameData::default(), engine::config::RadiusTable::parse(r#"{"layouts":[]}"#).unwrap_or_else(|_| panic!("radius")));
        let answers: Vec<String> = ["not json", r#"{"config":1}"#, r#"{"config":"{}","options":"{}","members":{"x":true}}"#,
            r#"{"config":"{}","options":"{}"}"#, r#"{"kind":"prepare_only","config":"{}","options":"{}"}"#,
            r#"{"kind":"prepare","config":"{}","options":"{}"}"#, r#"{"kind":"prepare_only","config":"{}","options":"{}","members":{}}"#]
            .iter().map(|r| run_at(7, r, || Some(&mut session))).collect();
        // every one a refusal: the kinds by name, the prepare's of a config it cannot read
        assert!(answers.iter().all(|a| a.starts_with(r#"{"ok":false"#)), "{answers:?}");
        assert!(answers[5].contains("kind \\\"prepare\\\"") && answers[6].contains("prepare_only request with members"), "{answers:?}");
    }

    #[test]
    fn a_panic_is_caught_with_its_text() {
        assert_eq!(caught(|| 4), Ok(4));
        assert_eq!(caught(|| -> u32 { panic!("member {}", 4) }), Err("member 4".to_string()));
    }
}
