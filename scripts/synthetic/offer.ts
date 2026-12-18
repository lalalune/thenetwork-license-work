import { INTERESTS, SKILLS } from "../../packages/engine/src/packs/network/vocabulary.ts";

const terms: readonly [string, RegExp][] = [
  ["cooking", /\b(?:cook|bake|pasta|recipe|recipes)\b/],
  ["running", /\b(?:run|jog|marathon)\b/],
  ["dancing", /\bdance\b/],
  ["gardening", /\b(?:garden|seedlings|compost)\b/],
  ["writing_editor", /\b(?:proofread|edit|copyedit)\b/],
  ["writing", /\b(?:write|poetry|essay)\b/],
  ["urbanism", /\b(?:walkable|city planning|housing|urban design)\b/],
  ["hardware", /\b(?:solder|circuit|circuits|microcontroller|sensors?|electronics|pinouts?)\b/],
  ["hiking", /\b(?:hikes?|hiking|trailhead)\b/],
  ["cycling", /\b(?:cycling|bike rides?|biking)\b/],
  ["climbing", /\b(?:climb(?:ing)?|boulder(?:ing|ers?)|belay)\b/],
  ["ceramics", /\b(?:pottery|glaz(?:e|ing)|clay)\b/],
  ["photography", /\b(?:photos?|photo walk|portraits?|camera(?! mounts?))\b/],
  ["books", /\b(?:book|novels?|fiction|short stor(?:y|ies))\b/],
  ["ai", /\b(?:machine learning|ml models?)\b/],
  ["startups", /\b(?:startup|founders?)\b/],
  ["board_games", /\bboard games?\b/],
  ["dogs", /\b(?:dog|puppies|puppy)\b/],
  ["moving_help", /\b(?:carry|haul|lift|moving help|move (?:a |your |the )?(?:couch|sofa|furniture|boxes)|help (?:you )?move|help with (?:a |the )?move|nudge (?:a |the )?sofa)\b/],
  ["interview_practice", /\b(?:mock interviews?|interview prep|practice interviews?)\b/],
  ["pitch_feedback", /\bpitch(?: deck)?s?\b.*\b(?:feedback|review|notes)\b|\b(?:review|feedback|notes|critique|cut|trim|edit)\b.*\b(?:pitch|deck)\b/],
  ["volunteering", /\bvolunteers?\b/],
  ["chess", /\bchessboard\b/],
  ["drums", /\b(?:drum|drummers?|drumming)\b/],
  ["film", /\bmovies?\b/],
  ["hosting", /\bhost(?:ing)?\b/],
  ["climbing_belay", /\bbelay(?:ing)?\b/],
  ["pottery_wheel", /\b(?:pottery wheel|throw (?:a |an )?(?:simple )?(?:pot|bowl))\b/],
];
const vocabulary = [...INTERESTS, ...SKILLS].map(({ tag }) => [tag, new RegExp("\\b" + tag.replaceAll("_", " ") + "\\b")] as const);

export function offerTags(text: string): string[] {
  const normalized = text.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const tags = new Set<string>();
  for (const part of normalized.split(/\b(?:but|however)\b/)) {
    const clause = part.split(/\b(?:no|not|never|can t|cannot|don t|won t|unable|except|without)\b/)[0] ?? "";
    for (const [tag, pattern] of [...vocabulary, ...terms]) if (pattern.test(clause)) tags.add(tag);
  }
  if (tags.has("hosting")) tags.add("host");
  return [...tags];
}
