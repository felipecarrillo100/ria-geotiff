// Fails when the library depends on a catalog library. A model opens a list of files and never knows where the
// list came from: finding data (STAC or anything else) is the application's choice, made outside this package.
// Checked in src/ (what is written), lib/ (what is published) and test/ (what proves it): no import of stac-finder
// or ogc-cql2, and neither among the dependencies or peer dependencies. Only the STAC demo (demo/) uses stac-finder.
import {readdirSync, readFileSync, statSync} from "node:fs";
import {join, relative} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const FORBIDDEN = ["stac-finder", "ogc-cql2"];
const walk = (dir) => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
});

const problems = [];
for (const dir of ["src", "lib", "test"]) {
    let files;
    try { files = walk(join(root, dir)); } catch { if (dir === "lib") { console.error("check-no-stac: lib/ not found, run the build first"); process.exit(1); } throw new Error(`${dir}/ not found`); }
    for (const file of files.filter((f) => /\.(ts|js)$/.test(f))) {
        const text = readFileSync(file, "utf8");
        for (const name of FORBIDDEN) {
            const imported = new RegExp(`(from\\s+|import\\s*\\(\\s*|require\\s*\\(\\s*|import\\s+)["']${name}(/[^"']*)?["']`);
            if (imported.test(text)) problems.push(`${relative(root, file)} imports ${name}`);
        }
    }
}
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const name of FORBIDDEN) if (pkg[field]?.[name]) problems.push(`package.json lists ${name} in ${field}`);
}
if (problems.length) {
    console.error(`check-no-stac: the library must not depend on a catalog library:\n  ${problems.join("\n  ")}`);
    process.exit(1);
}
console.log("check-no-stac: src/, lib/ and test/ import no catalog library");
