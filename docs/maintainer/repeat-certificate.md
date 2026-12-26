---
$schema: urn:oasis:names:tc:dita:xsd:concept.xsd
id: repeat-certificate
---

# Repeat certificate

The repeat certificate is evidence that the repeat of a simulated clock is safe. It limits drift at a simulator threshold. The clock must be safe for at least 10 hours at 60 UPS (2,160,000 ticks).

A bit-equal repeat certifies at its first match with no safety limit. For a build without modelled casting, two states can also match when each bonus bar differs by at most `epsilon = 1e-10`. The payout threshold lies 1e-6 seconds of recipe time below a full bar, so in crafts it is `1 - 1e-6 / recipe seconds`. The radius is at most a tenth of the gap between a waiting bar at 1 and that threshold for a recipe of up to 1,000 seconds; the longest recipe takes 90. It is a constant of its own and does not follow the payout tolerance. It is about 24 times the observed witness drift per repeat. Craft progress and fluid state remain exact. A casting build also requires bit-equal bonus bars because the fluid model reads them.

Four equally spaced boundaries give three drift readings per bonus bar. The largest and smallest signed readings may differ by at most `2^-50`. Let `d` be the largest absolute reading. The simulator measures the distance below and above each bonus payout test inside the tick. It checks again after deducting a payout. A payout takes one craft off the bar. A bar less than 1e-9 of a craft short of full is set to zero, which can shrink an offset without changing a payout decision. A bar that was shorter keeps what it lacked as a value below zero. When the nonzero readings have the same sign, use the margin on the side they approach. A zero reading keeps the sign of the other readings when they agree. When positive and negative readings both occur, use the smaller of the two margins. Bars with zero drift spend no margin.

The sleep check also compares the bonus bar before and after a machine visit. Bonus additions happen during work, so the machine stays on the update list. A bonus payout changes the finished-products count, which also keeps the machine on the update list for that visit.

For a repeat of `P` ticks, record three bounds.

- Directional safe ticks are `max(0, (m - epsilon) / d) * P`, using the smallest margin in the drift's direction. This bound gates the proof.
- Two-sided safe ticks use the same formula with the smaller margin from either side.
- The arithmetic bound is `max(0, (m_two_sided - max(epsilon, D_ulp)) / (d + D_ulp)) * P`. For each drifting bar, sum the units in the last place of its additions over one repeat. Use the largest sum over these bars and the three observed repeats for `D_ulp`.

The directional and two-sided bounds extrapolate observed drift. The arithmetic bound allows an additional ULP per addition along the observed update path. An exact repeat records all three bounds as unbounded. The repeat check for skipping work during a cut compares raw bits.

## Proof ledger

Each clock assessment records the as-built run with the default taker order and one recovery row per disturbance trial, including the trial with nothing cut and trials on the copies. Each proof records the first and closing bins, the repeat length in ticks, the number of repeats observed and the certificate.

The long run and recoveries still stop on their rounded keys. At each boundary they also read the certificate projection on a copy of the world. The exact key includes the first machine pickup after a clock window opens. Recovery also compares belt-drill progress by raw bits. When both exact keys and every bonus bar match by raw bits at the rounded stop, the row is proved. An exact key read error records a sample with the reason `exact_key_failed`.

A sampled row counts the window cycles it watched. For multi-cycle bins this is the number of bins run times the window cycles per bin. If recovery runs on, its count includes those bins. Recoveries without a proof stride and recoveries judged on sampled counters remain samples. Where the long run did not run, the row counts the first span that was judged.

A stable clock displays a proof line when every row is proved. If any gating row is sampled, its line gives the smallest window-cycle count among those rows. The line is absent when the trials could not run or the answer predates the ledger. Cuts, start phases and the shared-lane rate check have no ledger rows. The verdict and ranking use their existing checks.

## Priced proof

After selection, a clock with sampled rows gets a pilot on its undisturbed recovery. The pilot watches up to 640 bins from restoration. If it certifies a repeat, each sampled recovery can use five times that many bins from its own restoration, or the number of bins already sampled if that is larger. The long run converts the pilot budget to whole repeat bins and keeps at least the bins already sampled. A clock whose check used only the first span keeps that observation. The browser publishes the selected clock before it sends the proof task. A new Generate or Check replaces a worker that is still pricing the previous clock.

The proof replays the selected clock's eligible requests. Each ordinary trial keeps its original stop and judgment. The simulator keeps the observations from restoration, or from the long run's first boundary after warm-up, and extends them on a clone of the world. An extension from a partial long-run bin continues its phase and output counts. A recovery without a repeat stride keeps its sample with the reason `no_stride` and skips the replay.

A bit-equal repeat certifies on its first match. For drift, the proof compares three boundary pairs one repeat apart, ending on three consecutive stride boundaries. Each bar uses the same drift band and direction as the certificate above. The margins cover the whole span of the pairs, and the arithmetic bound uses the largest sum over any repeat-length interval in it. Only the directional bound gates the proof at 2,160,000 ticks. The output checks judge the final repeat and keep the recovery checks from restoration.

A capped or failed extension keeps the original sampled count. If both the certified repeat and the sample fail the row's judgment, the row stays sampled with the reason `judgment_failed`. If the repeat and the sample disagree, the ledger keeps the sample and the conflicting evidence. Selection and the original verdict still use the ordinary checks.
