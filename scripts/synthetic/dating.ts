import * as Schema from "effect/Schema";
import { canBeMatched } from "../../packages/core/src/policy.ts";
import type { Facet, Member, WorldSnapshot } from "../../packages/core/src/types.ts";
import { SLOTS } from "../../packages/engine/src/packs/dating/profile.ts";
import { readJsonl } from "./common.ts";

const registration = Schema.decodeUnknownSync(Schema.Struct({
  synthetic: Schema.Literal(true), app: Schema.Literal("slop"), optIn: Schema.Literal(true),
  memberId: Schema.String, maxMiles: Schema.Number, area: Schema.String,
  goal: Schema.Literals(["long_term", "casual", "unsure"]), free: Schema.Array(Schema.Literals(SLOTS)),
  preferenceTags: Schema.Array(Schema.String), interests: Schema.Array(Schema.String),
}));

export async function datingSnapshot(base: WorldSnapshot, dir: string): Promise<WorldSnapshot> {
  const answers = (await readJsonl<unknown>(dir + "/dating.jsonl")).map(row => registration(row));
  const eligible = new Map(base.members.filter(m => canBeMatched(m.age) && m.prefs.romanceOptIn
    && m.prefs.categoriesOptIn.includes("romance")).map(m => [m.id, m]));
  const members: Member[] = [], facets: Facet[] = [];
  const ids = new Set<string>();
  for (const row of answers) {
    const m = eligible.get(row.memberId);
    if (!m || ids.has(m.id)) throw new Error("Missing or duplicate dating eligibility");
    if (!/^(?:zip:\d{5}|area:[a-z_]+)$/.test(row.area) || !Number.isSafeInteger(row.maxMiles)
      || row.maxMiles < 1 || row.maxMiles > 100 || row.interests.some(tag => !/^[a-z0-9_]+$/.test(tag))
      || row.preferenceTags.some(tag => !/^romance:(?:(?:is|seeks):(?:woman|man|nonbinary)|age:\d+-\d+)$/.test(tag))) {
      throw new Error("Invalid synthetic dating preferences");
    }
    ids.add(m.id);
    const { connectedSources: _sources, invitedBy: _inviter, ...member } = m;
    members.push({ ...member, apps: ["slop"], prefs: { ...m.prefs, categoriesOptIn: ["romance"], formats: ["one_to_one"] } });
    const info = { memberId: m.id, provenance: "said", confirmedByMember: true, confidence: 1, source: "chat", validFrom: base.now } as const;
    facets.push({ ...info, id: m.id + ":date:prefs", kind: "preference", value: "Dating preferences", scope: "agent_private",
      tags: [...row.preferenceTags, "slop:" + row.area, "slop:scope:city", "slop:max_miles:" + row.maxMiles,
        "slop:goal:" + row.goal, ...row.free.map(slot => "slop:free:" + slot)] });
    for (const tag of new Set(row.interests)) facets.push({ ...info, id: m.id + ":date:" + tag, kind: "interest",
      value: tag.replaceAll("_", " "), scope: "matchable", tags: [tag] });
  }
  return {
    now: base.now, members, facets, recentProposals: [],
    intents: members.map(m => ({ memberId: m.id, id: m.id + ":date", objective: "meet someone to date",
      category: "romance", createdAt: base.now, horizonDays: 60, status: "active" })),
    presence: members.map(m => ({ memberId: m.id, city: m.homeCity, type: "home", areas: [], from: base.now })),
    edges: base.edges.filter(e => e.type === "blocked" && ids.has(e.from) && ids.has(e.to)),
  };
}
