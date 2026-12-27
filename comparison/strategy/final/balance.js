const { key } = require("./model.js");
function balance(model, hands) {
    const arms = model.arms.filter(a => hands.has(a.id)), fixed = [], rate = (a, i) => (hands.get(a.id).get(i.key) ?? 0) * i.hand;
    const sum = (end, node, item) => arms.reduce((s, a) => s + a.items.reduce((x, i) => x + (i[end] === node && i.key === item ? rate(a, i) : 0), 0), 0);
    const loops = new Set();
    for (const n of model.nodes.values()) if (n.loop?.looping_ingredients?.length) loops.add(n.key);
    const visit = (node, depth) => {
        const n = model.nodes.get(node); if (!n || depth > 20 || loops.has(node)) return;
        const need = new Map();
        if (n.kind === "container") { if (n.storage?.constant_supply) return; for (const a of arms) for (const i of a.items) if (i.from === node) need.set(i.key, sum("from", node, i.key)); }
        else if (n.kind === "machine") { const main = n.yield.results.find(r => r.main) ?? n.yield.results[0], crafts = sum("from", node, key(main.item)) / main.expected_per_craft; if (!(crafts > 0)) return; for (const p of n.production.inputs) need.set(key(p.item), crafts * p.per_craft); }
        for (const [item, want] of need) { const got = sum("to", node, item); if (!(got > 0) || Math.abs(got - want) < 1e-6 * want) continue;
            for (const a of arms) for (const i of a.items) if (i.to === node && i.key === item) { const h = hands.get(a.id); h.set(item, h.get(item) * want / got); }
            fixed.push(`${node} ${item} x${+(want / got).toFixed(3)}`);
            for (const a of arms) if (a.items.some(i => i.to === node && i.key === item)) visit(a.items[0].from, depth + 1); }
    };
    for (const n of model.nodes.values()) if (n.kind === "container") visit(n.key, 0);
    return fixed;
}
module.exports = { balance };
