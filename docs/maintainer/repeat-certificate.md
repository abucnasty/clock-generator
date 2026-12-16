# Short-clock repeat certificate

A short clock must pass the as-built checks. It must supply the target total in a complete repeat. The repeat certificate limits drift at a simulator threshold. The clock must be safe for at least 10 hours at 60 UPS (2,160,000 ticks).

The simulator uses `1e-9` as the tolerance at the bonus payout threshold. The certificate uses that tolerance for comparison and subtracts it from the margin. Crafting seconds, bonus progress, and fluid pool contents keep their simulator units. The absolute difference in each field must be at most `1e-9` across rounding buckets. All other fields of the judging key must have the same value.

Four equally spaced boundaries give three pairs. Each field must have the same signed difference in all three pairs. Let `d` be the largest absolute difference. Let `m` be the smallest distance to a comparison threshold in these repeats. For a comparison that sums two fields, divide its threshold distance by two. Subtract `epsilon` to allow for the initial difference. If `d > 0`, the safe repeat count is `N = max(0, (m - epsilon) / d)`. Accept the repeat when `N * repeat_ticks >= 2_160_000`. If `d = 0`, there is no limit on `N`. The certificate records `epsilon`, `d`, `m`, and `N`.

The finite bound applies while the update path stays the same and the drift stays linear. The certificate uses the existing long-run duration. The repeat check for skipping work during a cut compares raw bits.
