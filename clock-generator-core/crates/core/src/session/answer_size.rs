//! The bytes a session counts for an answer with compact members: those of the same answer in its ordinary form. So a
//! session keeps and drops the same answers whichever form the caller asks for, and the same calls run again.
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

    /// What an answer of `sent` bytes counts
    pub(super) fn bytes(&self, sent: usize) -> usize {
        sent - self.compact + self.ordinary
    }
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
