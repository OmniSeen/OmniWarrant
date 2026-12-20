export function reviewed(prompt: string) {
  return [...prompt.matchAll(/^REVIEW KEY (.+)$/gm)].map(m => ({key:m[1]!,status:"reviewed",defect:"none",reason:"Inspected the assigned fixture source and its guards."}));
}
/** The gates a reviewer returns with a verdict that is not a rejection: all passed for validated, none settled for uncertain. */
export function answerGates(verdict: string) {
  const state = verdict === "validated" ? "pass" : "unknown";
  return { gates: { reachable: state, controlled: state, capability: state }, citations: [] };
}
/**
 * Fills in what the models are now required to return, so a fixture written for a recon or a
 * verdict keeps meaning what it meant: a recon with an empty defense catalogue, and a reviewer's
 * verdict with its three gates. A source review without `reviews` gets one entry per assigned key.
 */
export function withReviews(value: any, prompt: string) {
  if (value?.findings && !value.reviews) return {...value,reviews:reviewed(prompt)};
  if (value?.overview !== undefined && value.defenses === undefined) return {...value,defenses:[]};
  if (typeof value?.verdict === "string" && value.gates === undefined) return {...value,...answerGates(value.verdict)};
  return value;
}
