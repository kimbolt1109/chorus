export type WireObject = Record<string, unknown>;

export function wireObject(value: unknown): WireObject | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return value as WireObject;
}

export function wireObjects(value: unknown): WireObject[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap<WireObject>((entry: unknown) => {
    const object = wireObject(entry);
    return object === undefined ? [] : [object];
  });
}

export function wireString(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function parseWireLine(line: string): WireObject | undefined {
  try {
    const parsed: unknown = JSON.parse(line);
    return wireObject(parsed);
  } catch {
    return undefined;
  }
}

export function textPreview(value: unknown): string {
  return typeof value === "string" ? value : (JSON.stringify(value) ?? "");
}
