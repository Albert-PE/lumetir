export * from "./users";
export * from "./catalog";
export * from "./rules";
export * from "./telemetry";

import { appAliases, appGroups, canonicalApps } from "./catalog";
import { goals, usageLimits, userAppGroupOverrides, userIgnoredIdentifiers } from "./rules";
import { activitySessions, limitAlertEvents } from "./telemetry";
import { devices, refreshTokens, users, userSettings } from "./users";

export const schema = {
  users,
  userSettings,
  devices,
  refreshTokens,
  appGroups,
  canonicalApps,
  appAliases,
  userAppGroupOverrides,
  goals,
  usageLimits,
  userIgnoredIdentifiers,
  activitySessions,
  limitAlertEvents,
};

export type DatabaseSchema = typeof schema;
