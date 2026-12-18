import { INTERESTS } from "../../taxonomy.ts";
import { TASTE_DIMS, TYPE_SIGNAL } from "@thenetwork/engine/src/packs/slop/profile.ts";

const labels = new Map(INTERESTS.map(({ tag, label }) => [tag, label]));

export function interestAnswer(tags: readonly string[]): string {
  return tags.map(t => labels.get(t) ?? t.replace(/_/g, " ")).join(", ");
}

export function typeAnswer(wants: readonly number[], self: readonly number[]): string {
  const stated = (values: readonly number[]) => TASTE_DIMS.filter((_, i) => values[i]! >= TYPE_SIGNAL).join(" and ");
  const partner = stated(wants), member = stated(self);
  return [partner && `I click with people who are ${partner}.`, member && `My friends describe me as ${member}.`].filter(Boolean).join(" ");
}
