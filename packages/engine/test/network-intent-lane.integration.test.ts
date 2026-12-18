import { DAY, EngineRng, type Facet, type Intent } from "@thenetwork/core";
import { expect, test } from "vitest";
import { cofounderIntentDetails, cofounderIntentObjective } from "../../core/src/generated/cofounderIntent.ts";
import { resolveConfig } from "../src/config.ts";
import { localEmbed } from "../src/embed.ts";
import { runEngine } from "../src/engine.ts";
import { explain } from "../src/explain.ts";
import { buildPassContext } from "../src/packs/network/judgeContext.ts";
import { intentToCapability, warmPath } from "../src/packs/network/generators.ts";
import { slotOverlapScore } from "../src/scoring.ts";
import { baseMember, emptyInput, facet } from "../src/testkit.ts";
import type { EngineInput } from "../src/types.ts";
import { World } from "../src/world.ts";

function workPair(ask: string, counterparty: string, intentData: Partial<Intent> = {}): EngineInput {
  const input = emptyInput();
  for (const [id, objective] of [["asker", ask], ["partner", counterparty]]) {
    input.members.push(baseMember(id));
    input.intents.push({ id: `intent-${id}`, memberId: id, objective, category: "professional", horizonDays: 14, status: "active", createdAt: input.now - DAY, ...intentData });
    const skills = ["fundraising", "design", "software"];
    input.facets.push(
      facet(id, 0, "offer", "Work experience I can share", skills),
      facet(id, 1, "desire", "Work experience I seek", skills, "matchable"),
      facet(id, 2, "interest", "Software and startups", ["software", "startups"]),
    );
  }
  return input;
}

function match(input: EngineInput) {
  const w = new World(input, resolveConfig({ maxPerIntent: 1 }), localEmbed);
  const unmatchedIntents = new Set<string>();
  const ctx = { w, rng: new EngineRng(1), memberExclusions: {}, unmatchedIntents };
  return { w, unmatchedIntents, proposals: intentToCapability(ctx), warm: warmPath(ctx) };
}

test.each([
  ["Find a mentor", "Mentor someone earlier in their career", "Mentor", { asker: "seeker", partner: "provider" }],
  ["Offer mentorship to junior engineers", "Find a mentor", "Mentor", { asker: "provider", partner: "seeker" }],
  ["Offering mentorship", "Find mentorship", "Mentor", { asker: "provider", partner: "seeker" }],
  ["Raise money for my company", "Meet founders to invest in", "Invest", { asker: "seeker", partner: "provider" }],
  ["Meet people in my field while my cofounder travels", "Meet people doing similar work", "Intro", { asker: "peer", partner: "peer" }],
  ["Find investors", "Find investors", undefined, undefined],
  ["Find a mentor", "Find a mentor", undefined, undefined],
] as const)("routes %s with %s to %s", (ask, counterparty, lane, roles) => {
  const { proposals, unmatchedIntents } = match(workPair(ask, counterparty));
  if (!lane) {
    expect(proposals).toEqual([]);
    expect(unmatchedIntents).toEqual(new Set(["intent-asker", "intent-partner"]));
    return;
  }
  expect(proposals).toEqual([
    expect.objectContaining({ lane, roles, kind: "intro", anchor: { type: "intent", id: expect.stringMatching(/^intent-(asker|partner)$/) } }),
  ]);
  expect(proposals[0]?.participants.toSorted()).toEqual(["asker", "partner"]);
});

test("structured partner skills preserve the member's stated lane", () => {
  const { w, proposals } = match(workPair("Get feedback on a pitch deck", "Meet people doing similar work",
    { details: "format: one_to_one; tags: startups,pitch_feedback,fundraising" }));
  expect(w.match.profilesOf("asker").map(p => `${p.lane}/${p.side}`)).toEqual(["Friend/Peer", "Intro/Peer"]);
  expect(proposals).toEqual([expect.objectContaining({ lane: "Intro", roles: { asker: "peer", partner: "peer" }, kind: "intro" })]);
});

const signed: Partial<Intent> = { app: "ntwrk", details: cofounderIntentDetails };
const cofounderPair = () => workPair(cofounderIntentObjective, cofounderIntentObjective, signed);

test("scoped Cofounder search keeps the requester and both exact grants on its direct introduction", () => {
  const input = cofounderPair();
  input.standingIntentSearch = ["intent-partner"];
  const { proposals, warm } = match(input);
  expect(proposals).toEqual([expect.objectContaining({
    lane: "Cofounder", kind: "intro", anchor: { type: "intent", id: "intent-partner" },
    cofounderIntents: { asker: "intent-asker", partner: "intent-partner" },
  })]);
  expect(warm).toEqual([]);
});

test.each([
  { details: undefined }, { app: undefined }, { app: "career" }, { status: "closed" }, { horizonDays: 0 },
] satisfies Partial<Intent>[])("a peer with an ineligible Cofounder request cannot match: %j", changes => {
  const input = cofounderPair();
  input.intents[1] = { ...input.intents[1]!, ...changes };
  input.facets.push(facet("partner", 3, "goal", cofounderIntentObjective, ["lane:Cofounder"], "matchable"));

  const { w, proposals } = match(input);
  expect(w.match.profilesOf("partner").some(p => p.lane === "Cofounder")).toBe(false);
  expect(proposals).toEqual([]);
});

test("a private or cross-app skill cannot make the reciprocal Cofounder exchange", () => {
  const input = cofounderPair();
  input.facets = input.facets.map(f => f.kind !== "offer" ? f
    : f.memberId === "asker" ? { ...f, app: "career" } : { ...f, scope: "agent_private" });
  expect(match(input).proposals).toEqual([]);
});

// packages/engine/src/genkit.ts, pairCandidate: a pair's evidence is the facets that ground its pair
// value (tags that make the complement and affinity hits), shareable first, at most two per member.
// Scoring reads their provenance as confidence; explanations show only the shareable ones.
test("a lane candidate cites the facets that ground its pair value", () => {
  const { proposals } = match(workPair("Meet people in my field while my cofounder travels", "Meet people doing similar work"));
  expect(proposals).toEqual([expect.objectContaining({ lane: "Intro" })]);
  expect(proposals[0]?.evidence).toEqual({ asker: ["asker-f0", "asker-f2"], partner: ["partner-f0", "partner-f2"] });
});

test.each([
  ["Meet others in my field", "Meet others in my field", "Intro"],
  ["Find a mentor", "Mentor someone earlier in their career", "Mentor"],
  ["Find investors", "Meet founders to invest in", "Invest"],
] as const)("unrelated requests cannot supply or dilute the %s exchange with %s", (ask, other, lane) => {
  const input = workPair(ask, other);
  const value = (snapshot: EngineInput) => {
    const { w } = match(snapshot);
    return w.match.value(w.match.profileIn("asker", lane)!, w.match.profileIn("partner", lane)!);
  };
  const baseline = value(input);
  const sparse = value({ ...input, facets: [] });
  expect(baseline).toBeGreaterThan(0);
  for (const member of input.members) {
    const common = { memberId: member.id, status: "active", createdAt: input.now, horizonDays: 14 } as const;
    input.intents.push(
      { ...common, id: "date-" + member.id, objective: "Meet someone to date", category: "romance" },
      { ...common, id: "run-" + member.id, objective: "Find a running buddy", category: "hobby" },
    );
  }
  expect(value(input)).toBe(baseline);
  expect(value({ ...input, facets: [] })).toBe(sparse);
});

test("a professional introduction ignores dating-only records and unrelated tags in either order", () => {
  const input = workPair("Meet others in my field", "Meet others in my field");
  const reference = match(input).proposals;
  expect(reference).toHaveLength(1);
  for (const reverse of [false, true]) {
    const facets = input.facets.map(f => ({ ...f, tags: reverse
      ? ["want_romance", "romance:seeks:man", ...f.tags] : [...f.tags, "romance:seeks:man", "want_romance"] }));
    for (const member of input.members) {
      facets.push(
        facet(member.id, -1, "interest", "Dating only", ["lane:Love", "software"]),
        facet(member.id, -2, "interest", "Only in the dating app", ["love_preference:monogamous"]),
        facet(member.id, -3, "offer", "Volunteer for a running group", ["lane:Friend", "running"]),
        facet(member.id, -4, "interest", "Old dating profile", ["lane:Date", "software"]),
      );
    }
    const result = match({ ...input, facets });
    expect(result.proposals).toEqual(reference);
    for (const tag of ["lane:love", "lane:date", "love_preference:monogamous", "want_romance", "romance:seeks:man"]) {
      expect(result.w.tagPostings.has(tag)).toBe(false);
    }
  }
});

test("imported evidence changes a work match only after confirmation and while current in this app", () => {
  const input = workPair("Meet others in my field", "Meet others in my field");
  const imported = input.facets.map(f => ({ ...f, source: "linkedin", provenance: "connected_source",
    inferred: true, observedAt: input.now - DAY, confirmedByMember: true } as const));
  expect(match({ ...input, facets: imported }).proposals).toHaveLength(1);
  for (const changes of [
    { confirmedByMember: false }, { validTo: input.now - 1 }, { observedAt: input.now + DAY },
    { app: "career" }, { sensitive: "health" }, { scope: "agent_private" },
  ] satisfies Partial<Facet>[]) {
    const result = match({ ...input, facets: imported.map(f => ({ ...f, ...changes })) });
    expect(result.proposals, JSON.stringify(changes)).toEqual([]);
    expect(result.w.tagPostings.get("software")).toBeUndefined();
  }
  input.members[0]!.connectedSources = [{ source: "linkedin", link: "paste", status: "revoked", subject: "self",
    connectedAt: input.now - 2 * DAY, observations: 0 }];
  expect(match({ ...input, facets: imported }).proposals).toEqual([]);
});

test("future and cross-app requests cannot create an introduction", () => {
  for (const changes of [{ app: "career" }, { createdAt: emptyInput().now + 1 }] satisfies Partial<Intent>[]) {
    const input = workPair("Meet others in my field", "Meet others in my field", changes);
    expect(match(input).proposals).toEqual([]);
  }
});

test("unconfirmed guesses and profile-learning records alone cannot ground introductions", () => {
  const input = workPair("Meet others in my field", "Meet others in my field");
  const inferred = input.facets.map(f => ({ ...f, source: "chat", provenance: "inferred", scope: "matchable",
    inferred: true, confirmedByMember: false } as const));
  for (const changes of [
    {}, { source: undefined, inferred: undefined }, { provenance: "said" },
    { source: "gmail", confirmedByMember: true }, { source: "google_calendar", confirmedByMember: true },
  ] satisfies Partial<Facet>[]) {
    const result = match({ ...input, facets: inferred.map(f => ({ ...f, ...changes })) });
    expect(result.proposals, JSON.stringify(changes)).toEqual([]);
    expect(result.w.tagPostings.has("software")).toBe(false);
  }
  const confirmed = inferred.map(f => ({ ...f, confirmedByMember: true }));
  expect(match({ ...input, facets: confirmed }).proposals).toHaveLength(1);
  const learning = confirmed.map(f => ({ ...f, id: "source-suggestion:" + f.id }));
  expect(match({ ...input, facets: learning }).proposals).toEqual([]);
});

test("a private veto survives even when its text is excluded from every judgment", () => {
  const input = workPair("Meet others in my field", "Meet others in my field");
  const foreign = facet("partner", 15, "boundary", "Oboequartets", ["lane:Love", "dealbreaker:unrelated"], "matchable");
  const unconfirmed = { ...facet("partner", 16, "boundary", "Kayaktrips", ["lane:Intro"], "shareable"),
    provenance: "inferred" as const, confirmedByMember: false };
  input.facets.push(foreign, unconfirmed,
    facet("partner", 17, "preference", "Ballroomworkshops", ["lane:Friend"], "matchable"),
    facet("partner", 18, "fact", "Treasurehunts", ["lane:Intro"], "agent_private"),
    facet("partner", 19, "boundary", "No work talk at dinner", ["lane:Intro"], "agent_private"),
    { ...facet("partner", 20, "boundary", "Discgolf", ["lane:Intro"], "agent_private"), validTo: input.now - 1 },
  );
  for (const m of input.members) input.facets.push(facet(m.id, 21, "availability_pattern", "Monday", ["free:mon_eve"], "agent_private"));
  const { w, proposals } = match(input);
  const intro = proposals.find(p => p.lane === "Intro")!;
  expect(w.get("partner")!.dealbreakers).toContain("unrelated");
  expect(slotOverlapScore(w, intro.participants)).toBeUndefined();
  const withheld = ["Oboequartets", "Kayaktrips", "Ballroomworkshops", "Treasurehunts", "Discgolf"];
  for (const mode of ["public", "compact", "matchable", "private"] as const) {
    const packet = JSON.stringify(buildPassContext(w, intro, mode).context);
    for (const text of withheld) expect(packet).not.toContain(text);
    expect(packet.includes("No work talk at dinner")).toBe(mode === "private");
  }
  for (const text of withheld) {
    const why = { asker: "You can discuss " + text };
    expect(explain(w, intro, undefined, why).explanations.asker).not.toContain(text);
  }
});

test("one explicit shared interest in an otherwise sparse request can ground a friendship", () => {
  const input = workPair("I'd like to get out this week", "Find something to do", { category: "hobby" });
  input.facets = [];
  expect(match(input).proposals).toEqual([]);
  for (const request of input.intents) request.details = "format: one_to_one; tags: jazz";
  expect(match(input).proposals).toEqual([expect.objectContaining({ lane: "Friend", category: "hobby" })]);
  input.intents[1]!.details = "format: one_to_one; tags: hiking";
  expect(match(input).proposals).toEqual([]);
});

test("engineAsks offers one private clarification only for a current, eligible, unsupported request", async () => {
  const input = emptyInput();
  const ids = ["open", "general", "unknown", "not-in-list", "teen", "paused", "only-on-request", "held",
    "asked", "known", "expired", "declined", "romance", "foreign", "busy"];
  for (const id of ids) {
    input.members.push(baseMember(id, {
      age: id === "teen" ? 16 : 30,
      state: id === "paused" ? "paused" : "normal",
      prefs: { onlyWhenAsked: id === "only-on-request", categoriesOptIn: id === "declined" ? ["professional"] : ["social", "hobby"] },
    }));
    if (id === "unknown") continue;
    input.intents.push({
      id: "request-" + id, memberId: id, objective: id === "general" ? "Make new friends" : "Try something specific on private avenue",
      category: id === "romance" ? "romance" : "social", status: "active", horizonDays: 14,
      createdAt: input.now - (id === "expired" ? 14 : 1) * DAY, app: id === "foreign" ? "career" : "ntwrk",
    });
  }
  input.facets.push(facet("known", 0, "interest", "Hiking", ["hiking"]));
  input.openOpportunities = [{ id: "opp", participants: ["busy"], stage: "inviting" }];
  input.safetyHolds = [{ memberId: "held", from: input.now - DAY, reason: "hold" }];
  input.recentAsks = [{ memberId: "asked", reason: "few_facets", at: input.now - 8 * DAY }];
  const questions = async (changes: Partial<EngineInput>) => (await runEngine({ ...input, ...changes }, { seed: 1 })).asks;
  expect(await questions({})).toEqual([]);
  const singleQuestionRecipients = ids.filter(id => id !== "not-in-list");
  const asks = await questions({ singleQuestionRecipients });
  expect(asks).toEqual([
    expect.objectContaining({ memberId: "general", reason: "few_facets", intentId: "request-general" }),
    expect.objectContaining({ memberId: "open", reason: "no_structured_want", intentId: "request-open" }),
  ]);
  expect(asks.every(a => !a.question.includes("private avenue"))).toBe(true);
  expect(await questions({ singleQuestionRecipients, standingIntentSearch: ["request-open"] })).toEqual([]);
});

test("an Intro explanation and its review packets do not borrow a Friend request or a duplicate hobby label", () => {
  const input = workPair("Meet others in my field", "Meet others in my field");
  input.members[0]!.prefs.categoriesOptIn = ["professional"];
  input.intents.push({ memberId: "partner", id: "hobby", objective: "Meet friends for hiking", category: "hobby",
    status: "active", createdAt: input.now, horizonDays: 7 });
  input.facets = input.facets.map(f => ({ ...f, scope: "matchable" }));
  input.facets.push(facet("partner", -1, "interest", "Weekend hiking retreats", ["lane:Friend", "software"]));
  input.facets.push({ ...facet("partner", 13, "skill", "Oboeforgery", ["oboeforgery"], "matchable"),
    source: "linkedin", provenance: "connected_source", confirmedByMember: false });
  const { w, proposals } = match(input);
  const proposal = proposals.find(p => p.lane === "Intro")!;
  expect(proposal.evidence.partner).not.toContain("partner-f-1");
  expect(explain(w, proposal).explanations.asker).not.toContain("hiking");
  const why = { asker: "There is an opportunity for Oboeforgery." };
  expect(explain(w, proposal, undefined, why).explanations.asker).not.toContain("Oboeforgery");
  for (const mode of ["public", "compact", "matchable", "private"] as const) {
    const packet = JSON.stringify(buildPassContext(w, proposal, mode).context);
    expect(packet).toContain("Work experience");
    expect(packet).not.toContain("hiking");
  }
});

test("only in-lane facts and requests can boost a professional introduction via the human vector", () => {
  const input = workPair("Meet others in my field", "Meet others in my field");
  input.facets = input.members.flatMap(({ id }) => [
    facet(id, 1, "offer", "Skills I offer", ["software"]),
    facet(id, 2, "desire", "Skills I want", ["software", "fundraising"]),
    facet(id, 3, "interest", "Travel", ["travel", id]),
  ]);
  const score = (data: EngineInput) => {
    const { w } = match(data);
    return w.match.value(w.match.profileIn("asker", "Intro")!, w.match.profileIn("partner", "Intro")!);
  };
  const sharedHumor = (lane: string, scope: Facet["scope"]) => score({ ...input, facets: [
    ...input.facets, ...input.members.map(m => facet(m.id, 4, "trait", "Funny", [lane, "humor:dry_ironic"], scope)),
  ] });
  const baseline = score(input);
  expect(sharedHumor("lane:Intro", "shareable")).toBeGreaterThan(baseline);
  expect(sharedHumor("lane:Friend", "shareable")).toBe(baseline);
  expect(sharedHumor("lane:Intro", "agent_private")).toBe(baseline);
  const dates = input.intents.map((it, index) => ({
    ...it, id: "date-" + it.id, category: "romance" as const,
    objective: index ? "Date, native English learning French" : "Date, native French learning English",
  }));
  expect(score({ ...input, intents: [...input.intents, ...dates] })).toBe(baseline);
});
