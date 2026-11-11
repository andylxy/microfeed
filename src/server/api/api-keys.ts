import {SETTINGS_CATEGORIES} from "@/shared/Constants";
import {
  resolveApiAccessSettings,
  type ApiAccessSettings,
  updateApiAccessEnabled,
} from "@/shared/Api";

interface ApiSettingsRow {
  data: string;
}

function boolJson(value: boolean): string {
  return value ? "true" : "false";
}

function upsertApiSettingsStatement(
  database: D1Database,
  settings: ApiAccessSettings,
): D1PreparedStatement {
  const timestamp = new Date().toISOString();
  return database.prepare(
    "INSERT INTO settings (category, data, created_at, updated_at) " +
      "VALUES (?, json_object(" +
      "'enabled', json(?), 'publicDocsEnabled', json(?)), ?, ?) " +
      "ON CONFLICT(category) DO UPDATE SET " +
      "data = json_set(" +
      "CASE WHEN json_valid(settings.data) THEN settings.data ELSE '{}' END, " +
      "'$.enabled', json(?), '$.publicDocsEnabled', json(?)), " +
      "updated_at = ?",
  ).bind(
    SETTINGS_CATEGORIES.API_SETTINGS,
    boolJson(settings.enabled),
    boolJson(settings.publicDocsEnabled),
    timestamp,
    timestamp,
    boolJson(settings.enabled),
    boolJson(settings.publicDocsEnabled),
    timestamp,
  );
}

export async function readApiAccessSettings(
  database: D1Database,
): Promise<ApiAccessSettings> {
  const row = await database.prepare(
    "SELECT data FROM settings WHERE category = ? LIMIT 1",
  ).bind(SETTINGS_CATEGORIES.API_SETTINGS).first<ApiSettingsRow>();
  if (!row) {
    return resolveApiAccessSettings(undefined);
  }
  try {
    return resolveApiAccessSettings(JSON.parse(row.data));
  } catch {
    return resolveApiAccessSettings(undefined);
  }
}

export async function updateApiAccessSettings(
  database: D1Database,
  settings: ApiAccessSettings,
): Promise<ApiAccessSettings> {
  const normalized = updateApiAccessEnabled(settings, settings.enabled);
  await upsertApiSettingsStatement(database, normalized).run();
  return normalized;
}
