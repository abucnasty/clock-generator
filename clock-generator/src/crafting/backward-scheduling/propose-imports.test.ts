import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

const BUILT = path.resolve(__dirname, "../../../dist");
const ENTRY = "crafting/backward-scheduling/propose.js";
/** The plan of an output cycle loads these two makers' arithmetic, and nothing else may */
const EXCEPTIONS = ["crafting/candidates/exhaust.js", "crafting/candidates/random-margins.js"];
const PLANNER = /^crafting\/plan\/allocation\//;
/** The folders that run or choose clocks, and the makers that lie outside `candidates` */
const FORBIDDEN = /^crafting\/(trial|search|candidates|kepler)\/|^crafting\/generate\/generate-clock\.js$/;

const nameOf = (file: string) => path.relative(BUILT, file).split(path.sep).join("/");

/** The files of the engine that a built file loads. The compiler has left out the imports of types. */
function loadedBy(name: string): string[] {
    const file = path.join(BUILT, name);
    return [...readFileSync(file, "utf8").matchAll(/\brequire\("(\.[^"]*)"\)/g)].flatMap(([, request]) => {
        const target = path.resolve(path.dirname(file), request);
        const found = [target, `${target}.js`, path.join(target, "index.js")].find(it => existsSync(it) && statSync(it).isFile());
        if (found === undefined) throw new Error(`${name} loads ${request}, which is not in the build`);
        return found.endsWith(".js") ? [nameOf(found)] : [];
    });
}

/** The files that load the core add-on, and the backend that they hand it to */
function simulatorBackends(): string[] {
    const files = readdirSync(BUILT, { recursive: true, encoding: "utf8" }).filter(it => it.endsWith(".js")).map(it => it.split(path.sep).join("/"));
    const loaders = files.filter(it => readFileSync(path.join(BUILT, it), "utf8").includes("engine-node.node"));
    return [...loaders, ...loaders.flatMap(loadedBy).filter(it => it.endsWith("-backend.js"))];
}

it("loads no simulator, no search and no other maker, also not behind the two exceptions", () => {
    const loaded = new Set([ENTRY]), imports: { name: string; by: string }[] = [];
    for (const by of loaded) {
        for (const name of loadedBy(by)) {
            loaded.add(name);
            imports.push({ name, by });
        }
    }
    const backends = simulatorBackends();
    expect(backends).toEqual(expect.arrayContaining(["node/native.js", "crafting/plan/run-backend.js"]));
    expect([...loaded]).toEqual(expect.arrayContaining(["crafting/backward-scheduling/build-walk.js", ...EXCEPTIONS]));

    const isException = ({ name, by }: { name: string; by: string }) => EXCEPTIONS.includes(name) && (PLANNER.test(by) || EXCEPTIONS.includes(by));
    const forbidden = imports.filter(it => !isException(it) && (FORBIDDEN.test(it.name) || backends.includes(it.name)));
    expect(forbidden.map(({ name, by }) => `${name}, loaded by ${by}`)).toEqual([]);
});
