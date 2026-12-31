import fs from "node:fs";
import path from "node:path";

/** Two electronic circuits a second: one belt of iron plates, one chest of copper cables and one chest for the circuits */
export const sample = () => JSON.parse(fs.readFileSync(path.resolve(__dirname,
    "../../resources/config-samples/intermediates/electronic-circuit/electronic-circuit-2-front-straight-end.json"), "utf8"));
