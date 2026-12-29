import { describe, expect, it } from "vitest";

import { holdsSecret } from "./secretText.js";

const RANDOM = "Zk3vQ9xT1bLm7RwP5sYd2HfJ";
const HEX = "0123456789abcdef0123456789abcdef";
const LOWER = "k3v9x1b7w5y2h8q4t6m0z3r9";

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
    ["Groq", `gsk_${RANDOM}${RANDOM}`],
    ["DigitalOcean", `dop_v1_${HEX}${HEX}`],
    ["Shopify", `shpat_${HEX}`],
    ["Stripe webhook", `whsec_${RANDOM}Ab4d`],
    ["Supabase", `sbp_${HEX}01234567`],
    ["Linear", `lin_api_${RANDOM}${RANDOM}`],
    ["Figma", "figd_Zk3vQ9xT1b-Lm7RwP5sYd_2HfJkQ8nB4c-V6"],
    ["Google", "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8"],
    ["Notion", `ntn_${RANDOM}${RANDOM}`],
    ["Vercel", `vcp_${RANDOM}`],
    ["Replicate", `r8_${RANDOM}Ab4dE6gH`],
    ["Databricks", `dapi${HEX}`],
    ["lowercase", `acme_${LOWER}`],
  ])("refuses a %s key, whatever its prefix", (_name, key) => {
    expect(holdsSecret(`Our jobs sign in with ${key} at night`)).toBe(true);
  });

  it.each([
    "AWS uses wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY for the bucket.",
    "The storage account takes Zk3vQ9xT1/Lm7RwP5s+d2HfJkQ8/B4cV6xW1a+E5== on every host",
  ])("refuses random text that slashes and pluses cut into short runs: %j", (text) => {
    expect(holdsSecret(text)).toBe(true);
  });

  it.each([
    "The database user is shop and its password hunter2.",
    "Sign in as admin with password 47110815 on staging",
    "The dev password is swordfish on every machine.",
    "The passphrase is Swordfish, also on staging",
    "Open the database with mysql -uroot -phunter2",
    "The sudo pin is 4711 on the build machine",
  ])("refuses a password that is not the last word: %j", (text) => {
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
    "The entry point is apps/web/src/features/facts/RememberProvider2",
    "Types come from packages/core/src/facts/projectFactsRpc and Node24/typings",
    "The council uses Qwen3-Coder-480B-A35B-Instruct-FP8 as the judge",
    "The password is not needed on this computer",
    "The password is read from the keychain",
    "The admin password is kept in 1Password",
    "The password is in the vault of the team",
    "The password is the same on every test machine",
    "Each password sha256 hash gets its own salt",
    "The password field takes 12 characters or more",
    "Open the database with mysql -u root -p shop -P 3307",
  ])("lets %j through", (text) => {
    expect(holdsSecret(text)).toBe(false);
  });
});
