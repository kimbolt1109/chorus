import { describe, expect, it } from "vitest";

import { holdsSecret } from "./secretText.js";

const RANDOM = "Zk3vQ9xT1bLm7RwP5sYd2HfJ";

describe("holdsSecret", () => {
  it.each([
    `The key is sk-ant-api03-${RANDOM}`,
    `Stripe runs with sk_test_${RANDOM}`,
    `Clone with ghp_${RANDOM}abcdef`,
    `Clone with github_pat_${RANDOM}`,
    `GitLab takes glpat-${RANDOM}`,
    `The bot uses xoxb-1234567890-${RANDOM}`,
    "The bucket user is AKIAIOSFODNN7EXAMPLE",
    `Maps needs AIza${RANDOM}abcdefg`,
    `Publish with npm_${RANDOM}abcdef`,
    `Models come through hf_${RANDOM}`,
    "Sign in with eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2ln",
    "It starts with -----BEGIN RSA PRIVATE KEY-----",
    `Send Bearer ${RANDOM}`,
    "The database is postgres://app:hunter22@db.example/app",
    "The admin password is hunter2",
    "The admin password is swordfish.",
    "The admin password is `sword fish`",
    "The password for staging is hunter2",
    "Login: admin, password: swordfish",
    "DB_PASSWORD=swordfish",
    "The API key = 12345",
    "The PIN is 4711",
    `The checksum of the licence is ${RANDOM}`,
    "The licence is 0123456789abcdef0123456789abcdef01234567",
  ])("refuses %j", (text) => {
    expect(holdsSecret(text)).toBe(true);
  });

  it.each([
    "The dev server listens on port 4173",
    "The tests read the API key from the environment",
    "The API key is in the .env file of the server",
    "The password is hashed before it is stored",
    "The password is never logged",
    "The session token is optional",
    "The token is required.",
    "Passwords are stored in 1Password",
    "The package manager is pnpm, not npm",
    "Integration tests live in apps/server/tests/integration/providers/claudeMcp2",
    "The queue uses postgres://localhost:5432/app",
    "The tokenizer is tiktoken",
    "The pinned version is 24.1.0",
    "The token limit of a task is 40000",
    "The LED pin is 13",
  ])("lets %j through", (text) => {
    expect(holdsSecret(text)).toBe(false);
  });
});
