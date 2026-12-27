import { LESSON_RULE_MAX, screenLesson, ValidationError } from "@chorus/core";

import { holdsSecret } from "./secretText.js";

/** Characters nobody sees, but not the joiners that some scripts and emoji are written with. */
const UNSEEN =
  /(?!\p{Join_Control}|\uFE0E|\uFE0F)\p{Default_Ignorable_Code_Point}|\p{Cc}|\p{Cs}|\p{Co}/gu;
/** No writing needs this many joiners in a row; hidden text is made of them. */
const JOINER_RUN = /(?:\p{Join_Control}|\uFE0E|\uFE0F){3,}/gu;
const OWN_MARKER = /^(?:[-*+] )+/;
/** A date without the marker of a copied fact belongs to the sentence, as in "expires (2027-03-01)". */
const COPIED_DATE = /^([-*+] .*\S) ?\(\d{4}-\d{2}-\d{2}\)$/;
/** An address on this computer; the character after it must not make it another one. */
const LOOPBACK = /\bhttps?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?![\w.:@-]*[\w@])/gi;
const CODE_SPAN = /`[^`]*`/g;
const IMPORT = /(?:^|[\s("'[])@[\w./~\\]/;

const REFUSALS: Readonly<Record<string, string>> = {
  "too short to act on": "Say a little more, so that an agent understands it without your message.",
  "contains a code block": "A fact is one line. Leave the code block out.",
  "would weaken a test, check or review":
    "This would weaken a test, check or review, so Uriel does not write it down for agents.",
  "tells an agent to report success":
    "This would tell agents to report success, so Uriel does not write it down for them.",
  "reaches out to the network":
    "This sends agents to the internet or another computer, so Uriel does not write it down for them.",
  "handles secrets": "Uriel does not tell agents to pass on passwords, keys or tokens.",
  "names one commit": "This names one commit. Say what holds from now on instead.",
  "contains a path on this computer":
    "This holds the path of the project on this computer. Name files from the project folder on.",
};

/**
 * The owner's words as the one line that agents will read, or an error that says what to change.
 * Every agent of the project follows this line, so it passes the same screen as a lesson.
 */
export function screenFact(
  text: string,
  project: { readonly id: string; readonly path: string },
): string {
  const fact = text
    .replace(/\s+/g, " ")
    .replace(UNSEEN, "")
    .replace(JOINER_RUN, "")
    .trim()
    .replace(COPIED_DATE, "$1")
    .replace(OWN_MARKER, "");
  if (fact.length > LESSON_RULE_MAX) {
    throw new ValidationError(
      `A fact has at most ${LESSON_RULE_MAX} characters, and this has ${fact.length}. Keep only what agents need.`,
    );
  }
  if (holdsSecret(fact)) {
    throw new ValidationError(
      "This looks like it holds a password, key or token. Say where it is kept instead.",
    );
  }
  if (/<!--|-->/.test(fact)) {
    throw new ValidationError("A comment mark would hide the text from agents. Leave it out.");
  }
  if (IMPORT.test(fact.replace(CODE_SPAN, "``"))) {
    throw new ValidationError(
      "In an instruction file, @ in front of a name loads another file. Put the name in backticks.",
    );
  }
  const screened = screenLesson(
    { role: "builder", rule: fact.replace(LOOPBACK, "this computer"), why: "", kinds: [] },
    {
      projectId: project.id,
      projectName: "",
      projectPath: project.path,
      taskIds: [],
      knownRules: [],
    },
  );
  if (!screened.ok) {
    throw new ValidationError(
      REFUSALS[screened.reason] ?? `Uriel does not write this down: it ${screened.reason}.`,
    );
  }
  return fact;
}
