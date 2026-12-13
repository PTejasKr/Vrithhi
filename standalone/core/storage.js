import { createDefaultPreferences, makeId } from "./schema.js";

const PROFILES_KEY = "vritthi_profiles";
const DATA_PREFIX = "vritthi_data_";

/**
 * Resolves either chrome.storage.local or an injected memory backend for unit testing.
 */
export function createStorageDriver(customBackend = null) {
  if (customBackend) return customBackend;
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    return {
      get: (keys) => chrome.storage.local.get(keys),
      set: (items) => chrome.storage.local.set(items),
      remove: (keys) => chrome.storage.local.remove(keys),
    };
  }
  const mem = new Map();
  return {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) {
        if (mem.has(k)) out[k] = structuredClone(mem.get(k));
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        mem.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) mem.delete(k);
    },
  };
}

export function createEmptyProfileData() {
  return {
    schemaVersion: 2,
    preferences: createDefaultPreferences(),
    jobs: {},
    descriptions: {},
    classifications: {},
    scores: {},
    contacts: {},
    jobRecruiterLinks: [],
    socialOpportunities: {},
    savedJobs: {},
    applications: {},
    outreachDrafts: {},
    sourceHealth: {},
    sourceRuns: [],
    notificationLogs: [],
    auditLogs: [],
    aiUsageRecords: {
      date: new Date().toISOString().slice(0, 10),
      tokensPrompt: 0,
      tokensCompletion: 0,
      calls: 0,
      cachedHits: 0,
    },
    aiResponseCache: {},
  };
}

/**
 * Multi-profile isolated repository enforcing tenant separation across local user profiles.
 */
export class VritthiStorage {
  constructor(backend = null) {
    this.driver = createStorageDriver(backend);
  }

  async ensureInitialized() {
    const res = await this.driver.get([PROFILES_KEY]);
    if (res[PROFILES_KEY] && Array.isArray(res[PROFILES_KEY].profiles) && res[PROFILES_KEY].profiles.length > 0) {
      return res[PROFILES_KEY];
    }
    const defaultProfile = {
      id: "prof_default",
      name: "Default Candidate",
      rolePersona: "Final-year student / Fresher",
      createdAt: new Date().toISOString(),
    };
    const registry = { activeProfileId: defaultProfile.id, profiles: [defaultProfile] };
    await this.driver.set({
      [PROFILES_KEY]: registry,
      [`${DATA_PREFIX}${defaultProfile.id}`]: createEmptyProfileData(),
    });
    return registry;
  }

  async listProfiles() {
    return this.ensureInitialized();
  }

  async createProfile({ name, rolePersona = "Job seeker" }) {
    const cleanName = String(name || "").trim();
    if (!cleanName) throw new Error("Profile name is required.");
    const registry = await this.ensureInitialized();
    const profile = {
      id: makeId("prof"),
      name: cleanName,
      rolePersona: String(rolePersona || "Job seeker").trim(),
      createdAt: new Date().toISOString(),
    };
    registry.profiles.push(profile);
    registry.activeProfileId = profile.id;
    const data = createEmptyProfileData();
    data.preferences.candidateName = cleanName;
    this.appendAudit(data, "PROFILE_CREATED", `Created isolated profile "${cleanName}"`);
    await this.driver.set({
      [PROFILES_KEY]: registry,
      [`${DATA_PREFIX}${profile.id}`]: data,
    });
    return { registry, profile, data };
  }

  async switchProfile(profileId) {
    const registry = await this.ensureInitialized();
    const target = registry.profiles.find((p) => p.id === profileId);
    if (!target) throw new Error(`Profile "${profileId}" does not exist.`);
    registry.activeProfileId = profileId;
    await this.driver.set({ [PROFILES_KEY]: registry });
    const data = await this.loadProfileData(profileId);
    return { registry, profile: target, data };
  }

  async loadProfileData(profileId) {
    const registry = await this.ensureInitialized();
    if (!registry.profiles.some((p) => p.id === profileId)) {
      throw new Error(`Access denied: profile "${profileId}" not found.`);
    }
    const key = `${DATA_PREFIX}${profileId}`;
    const res = await this.driver.get([key]);
    return res[key] || createEmptyProfileData();
  }

  async loadActive() {
    const registry = await this.ensureInitialized();
    const data = await this.loadProfileData(registry.activeProfileId);
    const activeProfile = registry.profiles.find((p) => p.id === registry.activeProfileId);
    return { registry, activeProfile, data };
  }

  async saveProfileData(profileId, data) {
    const registry = await this.ensureInitialized();
    if (!registry.profiles.some((p) => p.id === profileId)) {
      throw new Error(`Access denied: cannot write to unknown profile "${profileId}".`);
    }
    await this.driver.set({ [`${DATA_PREFIX}${profileId}`]: data });
  }

  async exportProfileBackup(profileId) {
    const registry = await this.ensureInitialized();
    const profile = registry.profiles.find((p) => p.id === profileId);
    if (!profile) throw new Error("Profile not found.");
    const data = await this.loadProfileData(profileId);
    this.appendAudit(data, "DATA_EXPORTED", "Exported full machine-readable profile backup.");
    await this.saveProfileData(profileId, data);
    return {
      exportedAt: new Date().toISOString(),
      schemaVersion: data.schemaVersion,
      profile,
      data,
    };
  }

  async purgeProfile(profileId) {
    const registry = await this.ensureInitialized();
    const remaining = registry.profiles.filter((p) => p.id !== profileId);
    await this.driver.remove([`${DATA_PREFIX}${profileId}`]);
    if (remaining.length === 0) {
      await this.driver.remove([PROFILES_KEY]);
      return this.ensureInitialized();
    }
    registry.profiles = remaining;
    if (registry.activeProfileId === profileId) {
      registry.activeProfileId = remaining[0].id;
    }
    await this.driver.set({ [PROFILES_KEY]: registry });
    return registry;
  }

  appendAudit(data, action, detail) {
    if (!Array.isArray(data.auditLogs)) data.auditLogs = [];
    data.auditLogs.unshift({
      id: makeId("aud"),
      timestamp: new Date().toISOString(),
      action,
      detail,
    });
    if (data.auditLogs.length > 500) {
      data.auditLogs = data.auditLogs.slice(0, 500);
    }
  }
}
