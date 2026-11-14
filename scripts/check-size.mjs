import { gzipSync } from "node:zlib";
import { readFileSync, statSync } from "node:fs";

const core = readFileSync("dist/index.mjs");
const json = readFileSync("dist/json.mjs");
const markdown = readFileSync("dist/markdown.mjs");
for (const [name, buf] of [
  ["dist/index.mjs", core],
  ["dist/markdown.mjs", markdown],
  ["dist/json.mjs", json],
]) {
  console.log(`${name}: ${statSync(name).size} B raw, ${gzipSync(buf).length} B gzip`);
}
const combined = gzipSync(core).length;
const budget = 5120;
console.log(`core gzip: ${combined} B (budget ${budget})`);
if (combined > budget) {
  console.error(`Size budget exceeded: ${combined} > ${budget}`);
  process.exit(1);
}
