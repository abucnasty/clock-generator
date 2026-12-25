// node record-belt-pickups.js <built clock-generator dir> <new out dir> --belt <transport|fast|express|turbo>
//     --stack <1..4> --supply <moving|backed> [--lanes both|1|2|two-items] [--cells pilot|control|full|<json file>]
//     [--ticks 2400] [--warmup 400] [--feed-every N] [--window open,period] [--at belt|entrance|exit]
//     [--keep lane,ticks,period]
// --window wires each inserter to a constant combinator the script switches on for `open` ticks in every `period`
// (the inserter's condition: signal-A > 0); each tick then also records the signal the inserter reads, whether its
// status is other than disabled_by_control_behavior (open), and the combinator's switch.
// --warmup sets the tick the inserters are let go (400 to 407 gives the eight phases of a moving stream of stacks);
// --feed-every N puts one stack on each fed lane every N ticks (a lane that is not saturated) in place of a full lane.
// --at entrance|exit makes the pickup tile an underground belt entrance or exit (one tile of tunnel between the two
// ends); the upstream columns then hold, as one line, every line upstream of the pickup piece's own half tile (for an
// exit: the tunnel line, the entrance's half tile, the belt before it), each stack's position counted on from the line before.
// --lanes two-items puts steel plates on lane 1 and iron gear wheels on lane 2. The sink is then an assembling machine set to
// engine units: it takes both items, and never crafts, because the pipes are missing. The script empties it every tick, so
// it always takes both. --keep 2,240,480 does not empty lane 2's item in the first 240 of every 480 ticks after the
// release: the machine takes that item up to its insertion limit, then no more of it until the 240 ticks are over. Each
// tick then also records the item in the hand (0 none, else its lane), what the machine holds of each lane's item before
// the script empties it, and whether an item was kept. The script stops on an item on the wrong lane.
// One headless game (the harness save): one cell per inserter kind, quality and hand, side by side, each with its own
// belt of the tier, fed at the back with stacks of the size asked, and an infinity chest that removes what arrives.
// A moving cell's belt runs on past the pickup tile into belts emptied every tick; a backed-up cell's belt ends at the
// pickup tile. Every tick it writes, per cell: the held count, the hand position and both lanes of the pickup tile
// (position, count and id of each stack), then both lanes of the tile upstream of it. Observation only after the build: nothing is cleared or refilled in place.
// The cells as built are also written as a blueprint string (oin-scaffold.txt): the scaffold; the lanes are fed by script.
// FACTORIO_PATH and FACTORIO_HARNESS_SAVE are read from the environment, else from the .env of the built clock-generator
// folder (never printed).
const path = require("path"), fs = require("fs"), { execFileSync } = require("child_process");

const [ROOT_ARG, OUT_ARG, ...rest] = process.argv.slice(2);
if (!ROOT_ARG || !OUT_ARG) { console.error("usage: see the header"); process.exit(2); }
const opt = {};
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, "")] = rest[i + 1];
const ROOT = path.resolve(ROOT_ARG), OUT = path.resolve(OUT_ARG);
const BELTS = { transport: "transport-belt", fast: "fast-transport-belt", express: "express-transport-belt", turbo: "turbo-transport-belt" };
const belt = BELTS[opt.belt], stack = Number(opt.stack), supply = opt.supply, lanes = opt.lanes ?? "both";
const two_items = lanes === "two-items";
if (!belt || ![1, 2, 3, 4].includes(stack) || !["moving", "backed"].includes(supply) || !["both", "1", "2", "two-items"].includes(lanes)) {
    console.error("bad --belt, --stack, --supply or --lanes"); process.exit(2);
}
const ticks = Number(opt.ticks ?? 2400), warmup = Number(opt.warmup ?? 400), feed_every = Number(opt["feed-every"] ?? 1);
const at = opt.at ?? "belt";
if (!["belt", "entrance", "exit"].includes(at) || (at !== "belt" && opt.window)) { console.error("bad --at"); process.exit(2); }
const window = opt.window ? opt.window.split(",").map(Number) : null; // open ticks, period
const keep = opt.keep ? opt.keep.split(",").map(Number) : null; // lane, ticks kept, period
if (keep && !(two_items && keep.length === 3 && keep.every(Number.isInteger) && [1, 2].includes(keep[0]) && keep[1] > 0 && keep[1] < keep[2])) {
    console.error("bad --keep"); process.exit(2);
}
if (two_items && window) { console.error("--window takes one item"); process.exit(2); }

const QUALITIES = ["normal", "uncommon", "rare", "epic", "legendary"];
const HANDS = { "inserter": [4, 1], "long-handed-inserter": [4, 1], "fast-inserter": [4, 1], "bulk-inserter": [12, 10], "stack-inserter": [16, 15, 4] };
function cellsOf(name) {
    if (name === "control") return [{ kind: "stack-inserter", quality: "legendary", hand: 16 }];
    if (name === "pilot") return [{ kind: "stack-inserter", quality: "legendary", hand: 16 }, { kind: "bulk-inserter", quality: "legendary", hand: 12 }, { kind: "bulk-inserter", quality: "legendary", hand: 10 }];
    if (name === "full") return Object.entries(HANDS).flatMap(([kind, hands]) => QUALITIES.flatMap(quality => hands.map(hand => ({ kind, quality, hand }))));
    return JSON.parse(fs.readFileSync(name, "utf8"));
}
const cells = cellsOf(opt.cells ?? "pilot");

// .env names the dedicated install and the harness save
for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split("\n")) {
    const m = /^\s*(FACTORIO_PATH|FACTORIO_HARNESS_SAVE)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
}
// a relative path in .env is relative to the clock-generator package folder
for (const name of ["FACTORIO_PATH", "FACTORIO_HARNESS_SAVE"]) {
    if (process.env[name] && !path.isAbsolute(process.env[name])) process.env[name] = path.resolve(ROOT, process.env[name]);
}
if (!fs.existsSync(process.env.FACTORIO_HARNESS_SAVE)) { console.error("the harness save is not at the path .env names, under " + ROOT); process.exit(2); }

require(path.join(ROOT, "dist/data/factorio-data-file"));
const { HarnessSession } = require(path.join(ROOT, "dist/harness/factorio-harness"));
const sleep = ms => new Promise(r => setTimeout(r, ms));

const job = { cells, belt, stack, supply, lanes: lanes === "both" || two_items ? [1, 2] : [Number(lanes)], ticks, warmup, feed_every, window, at, file: "oin-belt-pickups.jsonl" };
if (two_items) Object.assign(job, { items: ["steel-plate", "iron-gear-wheel"], machine: "assembling-machine-1", recipe: "engine-unit" }, keep && { keep });
// What the script does otherwise with two items. A game with one item gets the script that made the committed recordings.
const lua = two_items ? {
    sink: `force.recipes[job.recipe].enabled = true
  local sink = s.create_entity({ name = job.machine, position = {math.floor(dp.x) + 0.5, math.floor(dp.y) + 0.5 + (dp.y > pp.y and 1 or -1)}, force = force })
  sink.set_recipe(job.recipe)`,
    sink_of_cell: "sink = sink, ",
    check_item: `if d.stack.name ~= S.job.items[(l - 1) % 2 + 1] then error("lane " .. l .. " holds " .. d.stack.name) end `,
    sample: `
    local hand, kept = 0, 0
    if n > 0 then hand = h.name == S.job.items[1] and 1 or 2 end
    if S.job.keep and t >= S.job.warmup and (t - S.job.warmup) % S.job.keep[3] < S.job.keep[2] then kept = S.job.keep[1] end
    local in_sink = {}
    for l = 1, 2 do
      in_sink[l] = c.sink.get_item_count(S.job.items[l])
      if in_sink[l] > 0 and kept ~= l then c.sink.remove_item({ name = S.job.items[l], count = in_sink[l] }) end
    end
    extra = string.format(",%d,%d,%d,%d", hand, in_sink[1], in_sink[2], kept > 0 and 1 or 0)`,
    item: "S.job.items[l]",
} : {
    sink: `local sink = s.create_entity({ name = "infinity-chest", position = {math.floor(dp.x) + 0.5, math.floor(dp.y) + 0.5}, force = force })
  sink.remove_unfiltered_items = true`,
    sink_of_cell: "", check_item: "", sample: "", item: `"iron-plate"`,
};
const SETUP = `
local job = helpers.json_to_table([==[${JSON.stringify(job)}]==])
local s = game.surfaces[1]
if not s.has_global_electric_network then s.create_global_electric_network() end
local force = game.forces.player
local S = { cells = {}, job = job, done = false }
storage.oin = S
local meta = { job = job, base = script.active_mods.base, mods = script.active_mods,
  inserter_stack_size_bonus = force.inserter_stack_size_bonus, bulk_inserter_capacity_bonus = force.bulk_inserter_capacity_bonus,
  belt_stack_size_bonus = force.belt_stack_size_bonus, cells = {} }
for i, c in ipairs(job.cells) do
  local col, row = (i - 1) % 11, math.floor((i - 1) / 11)
  local x, y = 3000 + col * 16, 3000 + row * 12
  s.request_to_generate_chunks({x, y}, 2) s.force_generate_chunk_requests()
  local area = {{x - 10, y - 6}, {x + 6, y + 6}}
  for _, e in pairs(s.find_entities_filtered({ area = area })) do if e.type ~= "character" then e.destroy() end end
  local tiles = {}
  for tx = x - 10, x + 5 do for ty = y - 6, y + 5 do tiles[#tiles + 1] = { name = "refined-concrete", position = {tx, ty} } end end
  s.set_tiles(tiles, true)
  local ins = s.create_entity({ name = c.kind, quality = c.quality, position = {x + 0.5, y + 0.5}, direction = defines.direction.north, force = force })
  ins.inserter_stack_size_override = c.hand
  ins.disabled_by_script = true
  local pp, dp = ins.pickup_position, ins.drop_position
  local px, py = math.floor(pp.x) + 0.5, math.floor(pp.y) + 0.5
  local feed, pick, drain, chain = nil, nil, {}, {}
  local ug = string.gsub(job.belt, "transport%-belt", "underground-belt")
  local function belt_at(k) return s.create_entity({ name = job.belt, position = {px + k, py}, direction = defines.direction.east, force = force }) end
  local function ug_at(k, type) return s.create_entity({ name = ug, position = {px + k, py}, direction = defines.direction.east, force = force, type = type }) end
  local last = 0
  if job.at == "exit" then
    for k = -6, -3 do local b = belt_at(k) if k == -6 then feed = b end if k == -3 then chain[3] = { e = b, base = 0 } end end
    local entrance = ug_at(-2, "input")
    pick = ug_at(0, "output")
    chain[1] = { e = entrance, base = 2 } chain[2] = { e = entrance, base = 0 }
  else
    for k = -6, -1 do local b = belt_at(k) if k == -6 then feed = b end if k == -1 then chain[1] = { e = b, base = 0 } end end
    if job.at == "entrance" then pick = ug_at(0, "input") ug_at(2, "output") last = 2 else pick = belt_at(0) end
  end
  if job.supply == "moving" then
    for k = last + 1, last + 2 do drain[#drain + 1] = belt_at(k) end
  end
  ${lua.sink}
  local comb = nil
  if job.window then
    local c2 = s.create_entity({ name = "constant-combinator", position = {x + 2.5, y + 0.5}, force = force })
    comb = c2.get_or_create_control_behavior()
    if comb.sections_count == 0 then comb.add_section() end
    comb.get_section(1).set_slot(1, { value = { type = "virtual", name = "signal-A", quality = "normal" }, min = 1 })
    comb.enabled = false
    c2.get_wire_connector(defines.wire_connector_id.circuit_red, true).connect_to(ins.get_wire_connector(defines.wire_connector_id.circuit_red, true))
    local ib = ins.get_or_create_control_behavior()
    ib.circuit_enable_disable = true
    ib.circuit_condition = { first_signal = { type = "virtual", name = "signal-A" }, comparator = ">", constant = 0 }
    ins.disabled_by_script = false
  end
  S.cells[i] = { ${lua.sink_of_cell}comb = comb, ins = ins, feed = feed, pick = pick, chain = chain, drain = drain, x = ins.position.x, y = ins.position.y }
  meta.cells[i] = { kind = c.kind, quality = c.quality, hand = c.hand, override = ins.inserter_stack_size_override,
    target_pickup_count = ins.inserter_target_pickup_count, position = ins.position, pickup = pp, drop = dp,
    at = job.at, belt = pick.name, belt_type = pick.type == "underground-belt" and pick.belt_to_ground_type or "belt",
    chain_length = (function() local out = {} for l = 1, 2 do out[l] = {} for n, seg in ipairs(chain) do out[l][n] = seg.e.get_transport_line(seg.base + l).line_length end end return out end)(),
    belt_speed = pick.prototype.belt_speed, belt_position = pick.position,
    line_length = { pick.get_transport_line(1).line_length, pick.get_transport_line(2).line_length },
    sink = sink.name, sink_position = sink.position }
end
local inv = game.create_inventory(1)
inv.insert({ name = "blueprint" })
local rows = math.floor((#job.cells - 1) / 11)
inv[1].create_blueprint({ surface = s, force = force, area = {{3000 - 10, 3000 - 6}, {3000 + 10 * 16 + 6, 3000 + rows * 12 + 6}} })
helpers.write_file("oin-scaffold.txt", inv[1].export_stack(), false)
inv.destroy()
helpers.write_file("oin-meta.json", helpers.table_to_json(meta), false)
helpers.write_file(job.file, "", false)
S.start = game.tick
script.on_event(defines.events.on_tick, function(ev)
  local S = storage.oin
  if S.done then return end
  local t = ev.tick - S.start
  local parts = {}
  for i, c in ipairs(S.cells) do
    if t == S.job.warmup and not c.comb then c.ins.disabled_by_script = false end
    if c.comb then c.comb.enabled = t >= S.job.warmup and ((t - S.job.warmup) % S.job.window[2]) < S.job.window[1] end
    local h = c.ins.held_stack
    local n = h.valid_for_read and h.count or 0
    local hp = c.ins.held_stack_position
    local lanes = {}
    for l = 1, 4 do
      local items = {}
      if l <= 2 then
        for _, d in pairs(c.pick.get_transport_line(l).get_detailed_contents()) do
          ${lua.check_item}items[#items + 1] = string.format("[%.5f,%d,%d]", d.position, d.stack.count, d.unique_id)
        end
      else
        local offset = 0
        for _, seg in ipairs(c.chain) do
          local line = seg.e.get_transport_line(seg.base + l - 2)
          for _, d in pairs(line.get_detailed_contents()) do
            ${lua.check_item}items[#items + 1] = string.format("[%.5f,%d,%d]", d.position + offset, d.stack.count, d.unique_id)
          end
          offset = offset + line.line_length
        end
      end
      lanes[l] = "[" .. table.concat(items, ",") .. "]"
    end
    local extra = ""
    if c.comb then
      extra = string.format(",%d,%d,%d", c.ins.get_signal({ type = "virtual", name = "signal-A" }, defines.wire_connector_id.circuit_red),
        c.ins.status == defines.entity_status.disabled_by_control_behavior and 0 or 1, c.comb.enabled and 1 or 0)
    end${lua.sample}
    parts[i] = string.format("[%d,%.4f,%.4f,%s,%s,%s,%s%s]", n, hp.x - c.x, hp.y - c.y, lanes[1], lanes[2], lanes[3], lanes[4], extra)
    if t % S.job.feed_every == 0 then for _, l in ipairs(S.job.lanes) do
      local line = c.feed.get_transport_line(l)
      for _ = 1, 8 do
        if not (line.can_insert_at_back() and line.insert_at_back({ name = ${lua.item}, count = S.job.stack }, S.job.stack)) then break end
        if S.job.feed_every > 1 then break end
      end
    end end
    for _, b in pairs(c.drain) do for l = 1, 2 do b.get_transport_line(l).clear() end end
  end
  helpers.write_file(S.job.file, string.format('{"t":%d,"c":[%s]}\\n', t - S.job.warmup, table.concat(parts, ",")), true)
  if t >= S.job.warmup + S.job.ticks then S.done = true end
end)
game.speed = 100
game.tick_paused = false
rcon.print(#S.cells)
`.replace(/\n/g, " ");

(async () => {
    fs.mkdirSync(OUT, { recursive: false });
    const work_dir = path.join(OUT, "game");
    const session = await HarnessSession.start({ factorio: process.env.FACTORIO_PATH, save: process.env.FACTORIO_HARNESS_SAVE, timeout_seconds: 180, work_dir, log: () => {} });
    try {
        const built = (await session.command("/sc " + SETUP)).trim();
        if (Number(built) !== cells.length) throw new Error("the build failed in the game: " + built);
        console.log("cells:", built);
        const deadline = Date.now() + 40 * 60 * 1000;
        for (;;) {
            await sleep(1000);
            const state = (await session.command("/sc rcon.print(helpers.table_to_json({ done = storage.oin.done, t = game.tick - storage.oin.start }))")).trim();
            if (JSON.parse(state).done) break;
            if (Date.now() > deadline) throw new Error("timed out at " + state);
        }
        await session.command("/sc script.on_event(defines.events.on_tick, nil) game.tick_paused = true");
    } finally {
        await session.close();
    }
    const found = execFileSync("find", [work_dir, "-name", "oin-*", "-type", "f"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
    if (found.length !== 3) throw new Error("expected the three output files, found: " + found.join(", "));
    for (const file of found) {
        const to = path.join(OUT, path.basename(file));
        fs.copyFileSync(file, to);
        if (to.endsWith(".jsonl")) execFileSync("zstd", ["-q", "-19", "--rm", to]);
    }
    fs.rmSync(work_dir, { recursive: true, force: true });
    console.log("written", OUT);
})().catch(e => { console.error(e); process.exit(1); });
