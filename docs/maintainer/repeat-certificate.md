# Short-clock repeat certificate

A short clock must pass the as-built checks. It must supply the target total in a complete repeat. The repeat certificate limits drift at a simulator threshold. The clock must be safe for at least 10 hours at 60 UPS (2,160,000 ticks).

The bonus payout threshold is `1 - 1e-9`. A waiting bar can sit at 1, just `1e-9` above that threshold. The certificate sets `epsilon = 1e-10` to reserve one tenth of this gap for matching. Crafting seconds, bonus progress, and fluid contents keep their simulator units. The absolute difference in each field must be at most `epsilon` across rounding buckets. All other fields of the judging key must have the same value.

Four equally spaced boundaries give three pairs. Each field must have the same signed difference in all three pairs. Let `d` be the largest absolute difference. For a drifting bonus bar, count distances to the thresholds it approaches. An upward drift below a payout or a clamp counts toward the margin. An upward drift above the same threshold moves away. The payout loop checks the next payout after any deduction. Bars with zero drift spend no margin when the craft and fluid state is equal. If craft progress or a fluid pool drifts, use both sides of every observed threshold because its effects can reach other fields. For a comparison that sums two fields, divide its threshold distance by two.

Let `m` be the smallest distance counted across the three observed repeats. Subtract `epsilon` from it to allow for the initial difference. For positive `d` and finite `m`, the safe repeat count is `N = max(0, (m - epsilon) / d)`. Accept the repeat when `N * repeat_ticks >= 2_160_000`. Zero drift or the absence of a threshold in the drift's direction places no limit on `N`. The certificate records `epsilon`, `d`, `m`, and `N`.

The finite bound applies while the update path stays the same and the drift stays linear. The certificate uses the existing long-run duration. The repeat check for skipping work during a cut compares raw bits.
