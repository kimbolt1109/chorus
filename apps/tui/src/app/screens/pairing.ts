import { looksLikeTailscaleHost, type RpcResult } from "@chorus/core";

import type { FormFieldSpec, Notice } from "@/app/state.js";

const CAN_EDIT = "Can edit";
const VIEW_ONLY = "View only";

/** Asked before a pairing code is made. The words are those of the web app's phone settings. */
export const PAIRING_FIELDS: readonly FormFieldSpec[] = [
  {
    key: "access",
    label: "The phone",
    kind: "choice",
    choices: [CAN_EDIT, VIEW_ONLY],
    value: CAN_EDIT,
    hint: "View only: no approvals, no edits, no terminal.",
  },
];

/** Whether the answered form gives the phone write access. */
export function mayEdit(values: Readonly<Record<string, string>>): boolean {
  return values.access !== VIEW_ONLY;
}

function isLoopbackHost(host: string): boolean {
  return host === "localhost" || host.startsWith("127.") || host === "[::1]";
}

/** What to know before opening this address on a phone, or null when there is nothing to say. */
function linkNote(url: string, canEdit: boolean): string | null {
  const address = URL.canParse(url) ? new URL(url) : null;
  if (address === null) return null;
  if (isLoopbackHost(address.hostname)) {
    return "This address only works on this computer. To reach it from a phone, set the address Uriel listens on in the web app: Settings, Phone, Advanced.";
  }
  const isPlain = address.protocol === "http:";
  if (looksLikeTailscaleHost(address.hostname)) {
    return `This looks like a Tailscale address. The phone needs Tailscale too.${
      isPlain
        ? " Tailscale encrypts the link. If you do not use Tailscale, others on this network can read it and take over the phone's access."
        : ""
    }`;
  }
  if (!isPlain) return null;
  return `This link is not encrypted. On a shared or public Wi-Fi, others can read it and take over the phone's access${
    canEdit ? ", which is enough to run commands on this computer" : ""
  }. Use it only on a Wi-Fi you trust. Anywhere else, use Tailscale on both devices.`;
}

/** The code to enter on the phone, what it allows, and how safe each address is. */
export function pairingNotice(code: RpcResult<"devices.createPairingCode">): Notice {
  const canEdit = code.permissions.filesystemWrite;
  const links = code.urls.map((url) => ({ url, note: linkNote(url, canEdit) }));
  return {
    kind: "notice",
    title: "Pair a device",
    rows: [
      `Code: ${code.code}`,
      `Expires ${code.expiresAt.slice(11, 16)}`,
      "",
      "Open an address on the phone and enter the code.",
      canEdit
        ? `${CAN_EDIT}: The phone can edit files, run commands and approve what agents ask.`
        : `${VIEW_ONLY}: The phone can read everything and message agents in Ask or Plan mode. It cannot approve, edit files or open a terminal.`,
      ...links.flatMap(({ url, note }, index) => [
        ...(index === 0 || links[index - 1]?.note !== note ? [""] : []),
        url,
        ...(note === null || links[index + 1]?.note === note ? [] : [note]),
      ]),
    ],
  };
}
