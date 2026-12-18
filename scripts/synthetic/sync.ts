import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import * as Schema from "effect/Schema";
import pin from "../../data/synthetic/revision.json" with { type: "json" };
import { FILES, PINNED_DIR, sha256 } from "./common.ts";

const names = [...Object.values(FILES), "dating.jsonl"] as const;
type FileName = typeof names[number];
const row = Schema.Record(Schema.String, Schema.Unknown);
const person = Schema.decodeUnknownSync(Schema.Struct({
  id: Schema.String, synthetic: Schema.Literal(true), member: row, location: row,
  facets: Schema.Array(row), intents: Schema.Array(row), presence: Schema.Array(row),
  edges: Schema.Array(row), truth: row, birthTruth: row, dating: Schema.NullOr(row), images: Schema.Array(row),
}));
const git = promisify(execFile);

async function checkout(dir: string) {
  const run = (...args: string[]) => git("git", args, { cwd: dir, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, timeout: 120000 });
  await run("clone", "--quiet", "--no-checkout", "--filter=blob:none", "--no-tags", "https://github.com/eliza-research/thenetwork-data.git", ".");
  await run("sparse-checkout", "set", "--no-cone", "/" + pin.version + "/people/", "/" + pin.version + "/manifest.json");
  await run("checkout", "--quiet", "--detach", pin.revision);
  return join(dir, pin.version);
}

export async function projectPeople(source: string): Promise<Record<FileName, string>> {
  const metadata = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
  const dir = join(source, "people");
  const files = await readdir(dir, { withFileTypes: true });
  if (metadata.synthetic !== true || metadata.layout !== "person" || files.length !== metadata.counts.members) {
    throw new Error("Unexpected synthetic population");
  }
  const entries: Record<Exclude<FileName, "manifest.json">, Record<string, unknown>[]> = {
    "members.jsonl": [], "facets.jsonl": [], "intents.jsonl": [], "presence.jsonl": [],
    "edges.jsonl": [], "hidden_truth.jsonl": [], "dating.jsonl": [],
  };
  const refinements: Record<string, unknown>[] = [];
  for (const file of files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!file.isFile() || !/^(ny|sf)-\d{4}\.json$/.test(file.name)) throw new Error("Invalid synthetic member file");
    const p = person(JSON.parse(await readFile(join(dir, file.name), "utf8")));
    if (p.id + ".json" !== file.name || p.member.id !== p.id || p.truth.memberId !== p.id ||
      p.birthTruth.memberId !== p.id || (p.dating && p.dating.memberId !== p.id) ||
      [...p.facets, ...p.intents, ...p.presence].some(r => r.memberId !== p.id) ||
      !/^\d{5}$/.test(String(p.location.zipCode)) || p.images.length < 1 || p.images.length > 5) {
      throw new Error("Invalid ownership or profile in " + file.name);
    }
    entries[FILES.members].push({ ...p.member, location: p.location });
    for (const f of p.facets) (String(f.id).startsWith(p.id + ":interview:") ? refinements : entries[FILES.facets]).push(f);
    entries[FILES.presence].push(...p.presence);
    entries[FILES.intents].push(...p.intents);
    entries[FILES.edges].push(...p.edges.filter(e => e.from === p.id));
    entries[FILES.hidden].push(p.truth);
    if (p.dating) entries["dating.jsonl"].push(p.dating);
  }
  entries[FILES.facets].push(...refinements);
  entries[FILES.edges].sort((a, b) => String(a.type) < String(b.type) ? -1 : String(a.type) > String(b.type) ? 1 : 0);
  const texts = {} as Record<FileName, string>;
  const hashes: Record<string, { records: number; sha256: string }> = {};
  for (const name of names) {
    if (name === FILES.manifest) continue;
    const rows = entries[name];
    const text = rows.map(v => JSON.stringify(v) + "\n").join("");
    texts[name] = text;
    if (name !== "dating.jsonl") hashes[name] = { records: rows.length, sha256: sha256(text) };
  }
  texts[FILES.manifest] = JSON.stringify({ ...metadata, files: hashes }) + "\n";
  return texts;
}

function verify(name: FileName, text: string): void {
  if (sha256(text) !== pin.sha256[name]) throw new Error("Invalid synthetic data digest for " + name);
}

async function check(dir: string): Promise<void> {
  for (const name of names) verify(name, await readFile(join(dir, name), "utf8"));
}

async function install(source?: string): Promise<void> {
  if (!source && existsSync(PINNED_DIR)) return check(PINNED_DIR);
  const parent = dirname(PINNED_DIR);
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(join(parent, ".install-"));
  try {
    const data = await projectPeople(source ?? await checkout(stage));
    const cache = join(stage, "projected");
    await mkdir(cache);
    for (const name of names) {
      verify(name, data[name]);
      await writeFile(join(cache, name), data[name], { flag: "wx" });
    }
    try {
      await rename(cache, PINNED_DIR);
    } catch (error) {
      if (!existsSync(PINNED_DIR)) throw error;
    }
    await check(PINNED_DIR);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { source: { type: "string" }, check: { type: "boolean" }, json: { type: "boolean" } } });
  if (!/^[0-9a-f]{40}$/.test(pin.revision) || !/^v[1-9]\d*$/.test(pin.version)) throw new Error("Invalid synthetic data pin");
  if (values.check) await check(PINNED_DIR);
  else await install(values.source ? resolve(values.source) : undefined);
  process.stdout.write((values.json ? JSON.stringify({ revision: pin.revision, version: pin.version, path: PINNED_DIR, files: names.length }) : "Verified " + pin.version + " at " + PINNED_DIR) + "\n");
}
