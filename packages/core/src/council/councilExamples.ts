/**
 * The shapes council agents are asked to answer in. Values are placeholders, so that an example never
 * suggests a verdict, and labels are the ones the reader was actually shown, in that order. The same
 * text is used in the prompt and in the repair request.
 */

export function critiqueExample(labels: readonly string[]): string {
  const first = labels[0] ?? "...";
  return `{"ranking":${JSON.stringify(labels)},"notes":[{"label":"${first}","strongest":"...","problems":["..."]}],"changedPosition":<true|false>,"revisedPosition":<"your new position"|null>}`;
}

export function verificationExample(labels: readonly string[]): string {
  const winner = [...labels.map((label) => `"${label}"`), "null"].join("|");
  return `{"passed":<true|false>,"winningLabel":<${winner}>,"score":<0-100>,"checks":[{"check":"<the acceptance check>","met":<true|false>,"evidence":"..."}],"requiredFixes":<[] when passed, else ["..."]>}`;
}

export function decisionExample(labels: readonly string[]): string {
  const dissenter = labels.join("|");
  return `{"recommendation":"...","reasons":["..."],"agreement":"unanimous|majority|split","dissent":[{"label":"<${dissenter}>","point":"..."}],"confidence":"low|medium|high","openQuestions":[],"nextSteps":["..."]}`;
}
