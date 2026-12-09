import { ValidationError } from "@chorus/core";

import type { Backend } from "./backendModel.js";
import { slugifyProviderId } from "./backendValidation.js";

export interface QwenPatchResult {
  content: string;
  providerKey: string;
  capturedOfficialModel: string | null | undefined;
  capturedOfficialAuthType: string | null | undefined;
}

export interface QwenConfigInspection {
  modelName: string | null;
  authSelectedType: string | null;
  switchboardProviders: string[];
}

export function applyQwenCustomProvider(
  rawJson: string | null,
  profile: Backend,
  alreadyInCustomMode: boolean,
): QwenPatchResult {
  const doc = parseJsonObject(rawJson, "Qwen settings.json");
  const modelSection = isPlainRecord(doc.model) ? { ...doc.model } : {};
  const existingModel = typeof modelSection.name === "string" ? modelSection.name : null;

  const securitySection = isPlainRecord(doc.security) ? { ...doc.security } : {};
  const authSection = isPlainRecord(securitySection.auth) ? { ...securitySection.auth } : {};
  const existingAuthType =
    typeof authSection.selectedType === "string" ? authSection.selectedType : null;

  const capturedOfficialModel = alreadyInCustomMode ? undefined : existingModel;
  const capturedOfficialAuthType = alreadyInCustomMode ? undefined : existingAuthType;

  const providerKey = slugifyProviderId(profile.id);
  const providers = isPlainRecord(doc.providers) ? { ...doc.providers } : {};

  for (const key of Object.keys(providers)) {
    if (key.startsWith("switchboard_") && key !== providerKey) {
      delete providers[key];
    }
  }

  const modelEntry: Record<string, unknown> = {
    model: profile.modelName,
    displayName: profile.modelName,
  };
  if (profile.maxContextLength !== null) {
    modelEntry.contextWindow = profile.maxContextLength;
  }

  providers[providerKey] = {
    baseUrl: profile.baseUrl,
    apiKey: profile.authToken,
    protocol: profile.qwenProtocol ?? "openai",
    authType: profile.qwenAuthType ?? "bearer",
    models: [modelEntry],
  };

  doc.providers = providers;
  doc.model = {
    ...modelSection,
    name: `${providerKey}/${profile.modelName}`,
  };

  return {
    content: `${JSON.stringify(doc, null, 2)}\n`,
    providerKey,
    capturedOfficialModel,
    capturedOfficialAuthType,
  };
}

export function applyQwenOfficialAccount(
  rawJson: string | null,
  restoreModel: string | null | undefined,
  restoreAuthType: string | null | undefined,
): string {
  const doc = parseJsonObject(rawJson, "Qwen settings.json");

  if (isPlainRecord(doc.providers)) {
    const providers = { ...doc.providers };
    for (const key of Object.keys(providers)) {
      if (key.startsWith("switchboard_")) {
        delete providers[key];
      }
    }
    if (Object.keys(providers).length === 0) {
      delete doc.providers;
    } else {
      doc.providers = providers;
    }
  }

  if (restoreModel !== undefined) {
    const modelSection = isPlainRecord(doc.model) ? { ...doc.model } : {};
    if (restoreModel === null) {
      delete modelSection.name;
    } else {
      modelSection.name = restoreModel;
    }
    if (Object.keys(modelSection).length === 0) {
      delete doc.model;
    } else {
      doc.model = modelSection;
    }
  }

  if (restoreAuthType !== undefined) {
    const securitySection = isPlainRecord(doc.security) ? { ...doc.security } : {};
    const authSection = isPlainRecord(securitySection.auth) ? { ...securitySection.auth } : {};
    if (restoreAuthType === null) {
      delete authSection.selectedType;
    } else {
      authSection.selectedType = restoreAuthType;
    }
    if (Object.keys(authSection).length > 0) {
      securitySection.auth = authSection;
      doc.security = securitySection;
    }
  }

  return `${JSON.stringify(doc, null, 2)}\n`;
}

export function inspectQwenConfig(rawJson: string | null): QwenConfigInspection {
  if (rawJson === null || rawJson.trim().length === 0) {
    return { modelName: null, authSelectedType: null, switchboardProviders: [] };
  }
  try {
    const doc = parseJsonObject(rawJson, "Qwen settings.json");
    const modelName =
      isPlainRecord(doc.model) && typeof doc.model.name === "string" ? doc.model.name : null;
    const authSelectedType =
      isPlainRecord(doc.security) &&
      isPlainRecord(doc.security.auth) &&
      typeof doc.security.auth.selectedType === "string"
        ? doc.security.auth.selectedType
        : null;
    const providers = isPlainRecord(doc.providers) ? Object.keys(doc.providers) : [];
    return {
      modelName,
      authSelectedType,
      switchboardProviders: providers.filter((key) => key.startsWith("switchboard_")),
    };
  } catch {
    return { modelName: null, authSelectedType: null, switchboardProviders: [] };
  }
}

function parseJsonObject(rawJson: string | null, label: string): Record<string, unknown> {
  if (rawJson === null || rawJson.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    // The parser's own message can quote part of the file, and so a token: name the file only.
    throw new ValidationError(`${label} is not valid JSON`);
  }
  if (!isPlainRecord(parsed)) {
    throw new ValidationError(`${label} root must be a JSON object`);
  }
  return { ...parsed };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
