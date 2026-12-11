"use strict";

const probes = (name, amounts, feed, extra = {}) => amounts.map(amount => ({
    id: `${name}-${amount}`, feed, amount, ticks: 600, ...extra,
}));

const pipeAmounts = [999, 1000, 1001];
const fastAmounts = [1000, 1499, 1500];
const cells = [
    ...probes("fed", [900, 999, 1000, 1001, 1380, 1500], "arms"),
    ...probes("stocked", [999, 1000, 1001, 1380, 1750, 1751, 2250], "stock"),
    ...probes("finish", [1000, 1750, 1751], "stock", { seed_craft: 1 }),
    ...probes("bonus", [1250, 1251], "stock", { seed_craft: 2, drain_at: 1040, ticks: 1100 }),
    { id: "release", feed: "arms", amount: 1100, release: [{ at: 60, amount: 1000 }, { at: 120, amount: 999 }], ticks: 600 },
    // a full pipe at 999 tells the box's own limit from the pipe's; an empty pipe cannot be held, as the box drains into it
    ...["arms", "stock"].flatMap(feed => probes(`pipe-full-${feed}`, pipeAmounts, feed, { pipe: "full" })),
    ...probes("fast-fed", fastAmounts, "arms", { fast: true }),
    ...probes("fast-stocked", fastAmounts, "stock", { fast: true }),
];

module.exports = { cells };
