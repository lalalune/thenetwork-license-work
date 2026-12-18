import { describe, expect, it } from "vitest";
import { extractSlopProfile, slopOnboardTags } from "../src/packs/dating/extract.ts";
import { dateTags } from "../src/packs/dating/generators.ts";
import { datingProfiles } from "../src/packs/dating/profile.ts";
import { slopHardPairCurrent } from "../src/packs/dating/rules.ts";
import { baseMember, emptyInput, facet } from "../src/testkit.ts";

describe("dating type answer", () => {
  it("keeps each trait in its named position from a combined chat reply through the matching tags", () => {
    const p = extractSlopProfile(["I click with adventurous, artsy people and my friends describe me as intellectual and ambitious."]);
    const input = emptyInput();
    input.members.push(baseMember("rae"));
    input.facets = slopOnboardTags(p).tags.map(({ tag, kind, scope }, i) => ({
      ...facet("rae", i, kind, tag, [tag], scope), id: `rae:app:${tag}`,
    }));
    const profile = datingProfiles(input).get("rae")!;
    expect(profile.wants).toEqual([1, 0, 1, 0, 0]);
    expect(profile.self).toEqual([0, 1, 0, 1, 0]);
    expect(dateTags(profile).offers.filter(t => t.startsWith("type:"))).toEqual(["type:1:high", "type:3:high"]);
    expect(dateTags(profile).seeks.filter(t => t.startsWith("type:"))).toEqual(["type:0:high", "type:2:high"]);
  });

  it("reads signed traits across both tag formats and discards incomplete or contradictory vectors", () => {
    const input = emptyInput();
    input.members.push(baseMember("rae"));
    const tags = ["dating:self:artsy=-0.64", "slop:self:intellectual=+0.18", "slop:self:homebody=+0.70", "slop:self:ambitious=-1.35"];
    const profile = (extra: string[]) => datingProfiles({
      ...input, facets: [facet("rae", 0, "fact", "Self description", [...tags, ...extra], "matchable")],
    }).get("rae")!;
    const full = ["slop:self:adventurous=+0.41"];
    expect(profile(full).self).toEqual([0.41, 0.18, -0.64, -1.35, 0.7]);
    expect(profile([...full, "dating:self:adventurous=0.410"]).self).toEqual(profile(full).self);
    for (const extra of [[], ["slop:self:homebody=0.1"], ["slop:self:other=2"], ["slop:self:adventurous="],
      ["slop:self:adventurous=NaN"], ["slop:self:adventurous=Infinity"], [...full, "dating:self:adventurous=-0.41"]]) {
      expect(dateTags(profile(extra)).offers.filter(t => t.startsWith("type:")), extra.join(",")).toEqual([]);
    }
  });

  it("keeps the member's own interests and uses only shareable evidence in explanations", () => {
    const p = extractSlopProfile(["I love climbing and jazz, and I'm looking for someone who likes chess."]);
    expect(p.interests.map(i => i.value).sort()).toEqual(["climbing", "jazz"]);
    const input = emptyInput();
    input.members.push(baseMember("rae"));
    const shared = facet("rae", 0, "interest", "Hobbies", ["climbing", "jazz", "race", "appearance:face=0.7"], "shareable");
    input.facets.push(shared, facet("rae", 1, "interest", "More hobbies", ["jazz", "books"], "matchable"),
      facet("rae", 2, "interest", "Private", ["painting"], "agent_private"));
    const profile = datingProfiles(input).get("rae")!;
    expect(dateTags(profile).interests).toEqual(["books", "climbing", "jazz"]);
    expect(profile.shareableInterests).toEqual(["climbing", "jazz"]);
    expect([...profile.interestFacet]).toEqual([["climbing", shared.id], ["jazz", shared.id]]);
  });

  it("stores a stated type and self-description as wants/self tags", () => {
    const p = extractSlopProfile([
      "I click with adventurous, artsy people. My friends would describe me as intellectual and a homebody.",
    ]);
    expect(p.typeWants?.value).toEqual([1, 0, 1, 0, 0]);
    expect(p.typeSelf?.value).toEqual([0, 1, 0, 0, 1]);
    const tags = slopOnboardTags(p).tags.map(t => t.tag);
    expect(tags).toContain("slop:wants:adventurous=1");
    expect(tags).toContain("slop:self:homebody=1");
    expect(tags.filter(t => t.startsWith("slop:wants:"))).toHaveLength(5);
    expect(tags.filter(t => t.startsWith("slop:self:"))).toHaveLength(5);
  });

  it("stores a type stated with my-type and friends-say wording", () => {
    const p = extractSlopProfile(["My type is ambitious and creative. Friends say I'm pretty adventurous."]);
    expect(p.typeWants?.value).toEqual([0, 0, 1, 1, 0]);
    expect(p.typeSelf?.value).toEqual([1, 0, 0, 0, 0]);
  });

  it("does not store quoted, third-party, hypothetical, or negated type talk", () => {
    for (const text of [
      "She said her type is adventurous people.",
      'She said "my type is adventurous".',
      "She said 'my type is adventurous'.",
      "My friend says my type is adventurous.",
      'My friend told me "friends describe me as artsy".',
      "My friend's type is ambitious guys.",
      "What if my type is adventurous?",
      "My type is not adventurous at all.",
      "I am adventurous and artsy.",
      "My type is tall people with dogs.",
    ]) {
      const p = extractSlopProfile([text]);
      expect(p.typeWants, text).toBeUndefined();
      expect(p.typeSelf, text).toBeUndefined();
    }
  });
});

describe("dating approval recheck", () => {
  it("holds a pair after fresh safety evidence or an unresolved age failure", () => {
    const input = emptyInput();
    for (const id of ["rae", "bo"]) {
      input.members.push(baseMember(id, { homeCity: "nyc", prefs: { categoriesOptIn: ["romance"], romanceOptIn: true } }));
      input.facets.push(facet(id, 0, "preference", "Dating", [
        "romance:is:nonbinary", "romance:seeks:nonbinary", "romance:age:25-35", "slop:zip:11222", "slop:max_miles:10",
      ], "agent_private"));
    }
    const evidence = (i: number, tag: string) => ({ ...facet("rae", i, "fact", tag, [tag], "agent_private"), observedAt: input.now - 10 + i });
    const current = (...facts: ReturnType<typeof evidence>[]) =>
      slopHardPairCurrent({ ...input, facets: [...input.facets, ...facts] }, ["rae", "bo"], "nyc");
    const earlier = evidence(1, "safety:scam_pattern"), cleared = evidence(3, "review:cleared");
    expect(current(earlier, cleared)).toBe(true);
    expect(current(earlier, cleared, evidence(4, "safety:age_signal"))).toBe(false);
    expect(current(earlier, cleared, evidence(4, "safety:hostile_language"))).toBe(false);
    expect(current(evidence(1, "verify:age:fail"), evidence(2, "verify:age:pass"), cleared)).toBe(false);
  });
});
