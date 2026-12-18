import { expect, test } from "vitest";
import { DATA_DIR } from "../synthetic/common.ts";
import { datingSnapshot } from "../synthetic/dating.ts";
import { loadPersonas, loadPublic, toSnapshot } from "../synthetic/load.ts";
import { offerTags } from "../synthetic/offer.ts";
import { canBeMatched } from "../../core/src/policy.ts";
import { runEngine } from "../../engine/src/index.ts";
import { lovePack, LOVE_ENGINE_CONFIG } from "../../engine/src/packs/love/index.ts";
import { buildSnapshot } from "../src/snapshot.ts";
import { desireById } from "../src/taxonomy.ts";

test("a disclosed offer gets only tags supported by the offer", () => {
  expect(offerTags("I can organize a hike, but cannot help you move")).toEqual(["hiking"]);
  expect(offerTags("I can help you move a couch")).toEqual(["moving_help"]);
  expect(offerTags("I can try to help")).toEqual([]);
});

test("interviews survive both snapshot paths without birth records or offline art", async () => {
  const data = await loadPublic();
  const direct = toSnapshot(data);
  const people = await loadPersonas();
  const sim = buildSnapshot(people, {
    now: direct.now, worldStart: direct.now, joined: new Map(direct.members.map(m => [m.id, m.joinedAt])),
    optedOut: new Set(), blocks: [], unanswered: new Map(), recentProposals: [],
  });
  const interviews = data.members.flatMap(m => (m.profile.detail?.interview ?? []).map(turn => [turn.facetId, turn.answer]));
  expect(interviews).toHaveLength(780);
  for (const snapshot of [direct, sim]) {
    const seen = snapshot.facets.filter(f => f.id.includes(":interview:")).map(f => [f.id, f.value]);
    expect(seen.sort()).toEqual(interviews.sort());
    expect(snapshot.facets.filter(f => f.kind === "goal" && f.tags.includes("friendship"))).toHaveLength(4);
    expect(snapshot.intents.some(i => i.details?.includes("tags: friendship"))).toBe(true);
    expect(snapshot.intents.some(i => /tags: friends\b/.test(i.details ?? ""))).toBe(false);
    expect(JSON.stringify(snapshot)).not.toMatch(/"(?:profile|birth|sunSign|risingSign|trueAge|ascendantLongitude|localTime|portrait|illustration)":/);
  }
  expect(data.facets.filter(f => f.kind === "offer" && String(f.tags) !== String(offerTags(f.value)))).toEqual([]);
}, 60000);

test("the corpus uses the engine vocabulary for both stated and underlying wants", async () => {
  const people = await loadPersonas();
  const stated = people.flatMap(p => p.public.statedIntents.map(i => i.desireId));
  const underlying = people.flatMap(p => p.hidden.desires.map(d => d.id));
  for (const ids of [stated, underlying]) {
    expect(ids).toEqual(expect.arrayContaining(["love", "new_friendship", "parent_friendship"]));
    expect([...new Set(ids.filter(id => !desireById.has(id)))]).toEqual([]);
  }
}, 60000);

test("the corpus replay preserves chat consent, uncertainty and observation times", async () => {
  const data = await loadPublic();
  const direct = toSnapshot(data);
  const people = await loadPersonas();
  const state = {
    now: direct.now, worldStart: direct.now, joined: new Map(direct.members.map(m => [m.id, m.joinedAt])),
    optedOut: new Set<string>(), blocks: [], unanswered: new Map(), recentProposals: [],
  };
  const chat = (facets: typeof direct.facets) => facets.filter(f => f.source === "chat"
    && (f.kind === "interest" || f.kind === "offer" || f.kind === "trait")).sort((a, b) => a.id.localeCompare(b.id));
  const expected = chat(direct.facets);
  const replay = chat(buildSnapshot(people, state).facets);
  const inferred = expected.filter(f => f.inferred && !f.confirmedByMember);
  expect(inferred.length).toBeGreaterThan(0);
  expect(replay.filter(f => f.inferred && !f.confirmedByMember)).toHaveLength(inferred.length);
  expect(replay).toEqual(expected);

  const before = chat(buildSnapshot(people, { ...state, now: state.now - 1 }).facets);
  expect(before.some(f => f.id.includes(":interview:"))).toBe(false);
  expect(before).toEqual(chat(toSnapshot(data, { now: state.now - 1 }).facets));
  const laterOffer = expected.find(f => f.kind === "offer" && f.observedAt! > f.validFrom!)!;
  const early = buildSnapshot(people, { ...state, now: laterOffer.observedAt! - 1 });
  expect(early.facets.some(f => f.id === laterOffer.id)).toBe(false);
  const restricted = chat(buildSnapshot(people, { ...state, features: { shareInterests: false } }).facets);
  expect(restricted.some(f => f.kind === "interest" && f.scope === "shareable")).toBe(false);
}, 60000);

test("the corpus replay carries public settings and active links until the world changes them", async () => {
  const data = await loadPublic();
  const direct = toSnapshot(data);
  const people = await loadPersonas();
  const state = {
    now: direct.now, worldStart: direct.now, joined: new Map(direct.members.map(m => [m.id, m.joinedAt])),
    optedOut: new Set<string>(), blocks: [], unanswered: new Map(), recentProposals: [],
  };
  for (const person of people) person.hidden.romance.optIn = !person.hidden.romance.optIn;
  const replay = buildSnapshot(people, state);
  expect(replay.members).toEqual(direct.members);
  const links = (edges: typeof direct.edges) => edges.filter(e => e.type === "blocked" || e.type === "vouched_for")
    .sort((a, b) => JSON.stringify([a.from, a.to, a.type]).localeCompare(JSON.stringify([b.from, b.to, b.type])));
  expect(links(direct.edges).every(e => e.createdAt <= direct.now)).toBe(true);
  expect(links(replay.edges)).toEqual(links(direct.edges));

  const future = data.edges.find(e => e.type === "vouched_for" && e.createdAt > direct.now);
  if (future) {
    const atVouch = buildSnapshot(people, { ...state, now: future.createdAt });
    expect(links(atVouch.edges)).toEqual(links(toSnapshot(data, { now: future.createdAt }).edges));
  }
  const block = direct.edges.find(e => e.type === "blocked")!;
  const pause = direct.members.find(m => m.state === "open")!;
  const quiet = direct.members.find(m => m.unansweredProactive >= 2)!;
  const later = buildSnapshot(people, {
    ...state, now: direct.now + 1, optedOut: new Set([pause.id]), unanswered: new Map([[quiet.id, 0], [pause.id, 2]]),
    blocks: [{ from: block.from, to: block.to, at: direct.now }],
  });
  expect(later.members.find(m => m.id === pause.id)).toMatchObject({ state: "paused", prefs: { onlyWhenAsked: true } });
  expect(later.members.find(m => m.id === quiet.id)).toMatchObject({ unansweredProactive: 0, prefs: { onlyWhenAsked: false } });
  expect(links(later.edges).filter(e => e.from === block.from && e.to === block.to && e.type === "blocked"))
    .toEqual([{ ...block, createdAt: direct.now }]);
  const single = buildSnapshot(people, { ...state, joined: new Map([[block.from, direct.now]]) });
  expect(links(single.edges)).toEqual([]);
}, 60000);

test("the separate dating replay requires adult enrollment and only uses app-specific facts", async () => {
  const direct = toSnapshot(await loadPublic());
  const dates = await datingSnapshot(direct, DATA_DIR);
  expect(dates.members).toHaveLength(119);
  expect(dates.members.every(m => canBeMatched(m.age) && m.prefs.romanceOptIn && !m.connectedSources)).toBe(true);
  expect(dates.members.every(m => m.apps?.length === 1 && m.apps[0] === "love")).toBe(true);
  expect(dates.facets.filter(f => f.kind === "preference" && f.tags.some(tag => tag.startsWith("love:goal:")))).toHaveLength(dates.members.length);
  expect(dates.facets.every(f => f.id.startsWith(f.memberId + ":date:"))).toBe(true);
  expect(dates.edges.every(e => e.type === "blocked")).toBe(true);
  const { proposals } = await runEngine(dates, { ...LOVE_ENGINE_CONFIG, seed: 1 }, { pack: lovePack });
  const active = new Set(dates.members.filter(m => m.state !== "paused").map(m => m.id));
  expect(proposals.length).toBeGreaterThan(0);
  expect(proposals.every(p => p.participants.length === 2 && p.participants.every(id => active.has(id)))).toBe(true);
  await expect(datingSnapshot({ ...direct, members: direct.members.filter(m => m.id !== dates.members[0]!.id) }, DATA_DIR)).rejects.toThrow("eligibility");
}, 60000);
