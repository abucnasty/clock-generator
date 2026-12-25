//! The bytes a session counts for an answer with compact members: those of the same answer in its ordinary form. So a
//! session keeps and drops the same answers whichever form the caller asks for, and the same calls run again. The counts a
//! caller asks for beside a recording (`wake_count`) are left out, in the request and in the answer, and so is what writing a
//! series as a text adds to it (`stock_texts`).
use super::ANSWER_KEPT_MAX;
use serde::Serialize;
use serde_json::value::RawValue;

#[derive(Default)]
pub(crate) struct AnswerSize {
    /// The bytes of the members in their ordinary form, counted up to the largest answer that is kept
    ordinary: usize,
    /// The bytes of the same members as they are sent
    compact: usize,
}

impl AnswerSize {
    /// The text of `compact`, counted as `ordinary`, whose text is only measured
    pub(crate) fn written_as(&mut self, ordinary: impl Serialize, compact: impl Serialize) -> Box<RawValue> {
        let text = crate::serialization::written::written(compact);
        self.compact += text.get().len();
        if self.ordinary <= ANSWER_KEPT_MAX {
            // it fails only past the largest answer kept (`write` below), where the count no longer matters
            let _ = serde_json::to_writer(&mut *self, &ordinary);
        }
        text
    }

    /// Leaves out the member `wake_count` of this text, with its name and its comma
    pub(super) fn leave_out_wake_count(&mut self, counts: &RawValue) {
        self.compact += WAKE_COUNT.len() + counts.get().len() + 1;
    }

    /// Leaves out the bytes that writing series as texts adds to them
    pub(super) fn leave_out_quoting(&mut self, bytes: usize) {
        self.compact += bytes;
    }

    /// What an answer of `sent` bytes counts
    pub(super) fn bytes(&self, sent: usize) -> usize {
        sent - self.compact + self.ordinary
    }
}

const WAKE_COUNT: &str = r#""wake_count":"#;

/// The bytes of the option `wake_count` in a request's options text, with its name and its comma
pub(super) fn wake_count_option_bytes(options: &str) -> usize {
    options.split_once(WAKE_COUNT)
        .and_then(|(_, asked)| serde_json::Deserializer::from_str(asked).into_iter::<&RawValue>().next()?.ok())
        .map_or(0, |asked| WAKE_COUNT.len() + asked.get().len() + 1)
}

impl std::io::Write for AnswerSize {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.ordinary += bytes.len();
        if self.ordinary > ANSWER_KEPT_MAX {
            return Err(std::io::ErrorKind::WriteZero.into());
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

#[test]
fn compact_members_count_as_their_ordinary_form_up_to_the_largest_answer_kept() {
    let mut size = AnswerSize::default();
    let first = size.written_as(["one", "two"], [1, 2]);
    let second = size.written_as(3, "longer");
    let sent = 20 + first.get().len() + second.get().len();
    assert_eq!(first.get(), "[1,2]");
    assert_eq!(size.bytes(sent), 20 + r#"["one","two"]"#.len() + 1);
    let last = size.written_as("x".repeat(ANSWER_KEPT_MAX), 0);
    assert!(size.bytes(sent + last.get().len()) > ANSWER_KEPT_MAX);
}

#[test]
fn the_counts_of_a_recording_are_left_out_of_request_and_answer() {
    let (with, without) = (r#"{"a":1,"wake_count":{"inserters":[{"inserter_id":"x","sizes":[1]}]},"c":[2]}"#, r#"{"a":1,"c":[2]}"#);
    assert_eq!(with.len() - wake_count_option_bytes(with), without.len());
    assert_eq!(wake_count_option_bytes(without), 0);
    let counts = crate::serialization::written::written([1, 2]);
    let mut size = AnswerSize::default();
    size.leave_out_wake_count(&counts);
    assert_eq!(size.bytes(r#"{"a":1,"wake_count":[1,2],"c":[2]}"#.len()), without.len());
}
