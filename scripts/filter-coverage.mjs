import { readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2];
const json = JSON.parse(readFileSync(file, "utf8"));
const keep = json.source_files.filter((f) => !/^cmd\//.test(f.name));
for (const f of keep) {
  f.name = `server/${f.name}`;
}
console.log(
  `coverage: dropped ${json.source_files.length - keep.length} source files, kept ${keep.length}`,
);
json.source_files = keep;
writeFileSync(file, JSON.stringify(json));
