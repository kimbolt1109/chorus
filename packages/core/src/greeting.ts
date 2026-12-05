export class InvalidNameError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidNameError";
  }
}

export function buildGreeting(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") {
    throw new InvalidNameError("name must be a non-empty string");
  }
  return `Hello, ${trimmed}!`;
}
