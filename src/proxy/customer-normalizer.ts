type JsonRecord = Record<string, unknown>;

export type SyncMode = "customers" | "active";

export type NormalizedCustomer = {
  remoteId: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  status: string | null;
  billing: string | null;
  verified: string | null;
  salesId: string | null;
  expiredDate: string | null;
  isActive: number;
  rawJson: string;
  syncedAt: string;
};

export type PaginationMeta = {
  totalPages?: number;
  currentPage?: number;
  pageSize?: number;
  totalItems?: number;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getValue(record: JsonRecord, keys: string[]): unknown {
  for (const key of keys) {
    if (key in record) {
      return record[key];
    }
  }

  return undefined;
}

function toNullableString(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  return JSON.stringify(value);
}

function toNullableDate(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = toNullableDate(item);
      if (found) {
        return found;
      }
    }
    return null;
  }

  if (isRecord(value)) {
    const nested = getValue(value, [
      "expired_date",
      "expire_date",
      "expiry_date",
      "expiredDate",
      "expireDate",
      "expiryDate",
      "due_date",
      "dueDate",
    ]);
    if (nested !== undefined) {
      return toNullableDate(nested);
    }
    return null;
  }

  if (typeof value === "number") {
    const millis = value > 1_000_000_000_000 ? value : value * 1000;
    const date = new Date(millis);
    if (!Number.isNaN(date.getTime())) {
      return date.toISOString().slice(0, 10);
    }
    return null;
  }

  const text = toNullableString(value);
  if (!text) {
    return null;
  }

  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }

  const slashFormat = trimmed.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (slashFormat) {
    const [, dd, mm, yyyy] = slashFormat;
    return `${yyyy}-${mm}-${dd}`;
  }

  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return null;
}

function toNullableNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === "string") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return Math.trunc(parsed);
    }
  }

  return undefined;
}

function toActiveNumber(value: unknown): number | undefined {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }

  if (typeof value === "number") {
    return value > 0 ? 1 : 0;
  }

  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["1", "true", "yes", "active"].includes(normalized)) {
      return 1;
    }
    if (["0", "false", "no", "inactive"].includes(normalized)) {
      return 0;
    }
  }

  return undefined;
}

function inferIsActive(mode: SyncMode, record: JsonRecord): number {
  if (mode === "active") {
    return 1;
  }

  const explicitActive = toActiveNumber(getValue(record, ["is_active", "active", "isActive"]));
  if (explicitActive !== undefined) {
    return explicitActive;
  }

  const status = toNullableString(getValue(record, ["status", "customer_status"]));
  if (status && status.toLowerCase() === "active") {
    return 1;
  }

  return 0;
}

function pickRemoteId(record: JsonRecord): string | null {
  const value = getValue(record, ["id", "customer_id", "customerId", "uuid", "code", "customer_code"]);
  const normalized = toNullableString(value);
  if (!normalized) {
    return null;
  }

  return normalized;
}

function findFirstObjectArray(payload: unknown): JsonRecord[] {
  const queue: unknown[] = [payload];
  const seen = new Set<unknown>();

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || current === null) {
      continue;
    }

    if (seen.has(current)) {
      continue;
    }
    seen.add(current);

    if (Array.isArray(current)) {
      if (current.length === 0) {
        continue;
      }

      const objects = current.filter((item): item is JsonRecord => isRecord(item));
      if (objects.length > 0) {
        return objects;
      }

      for (const item of current) {
        queue.push(item);
      }
      continue;
    }

    if (isRecord(current)) {
      const priorityKeys = ["customers", "items", "rows", "results", "list", "data"];
      for (const key of priorityKeys) {
        const candidate = current[key];
        if (Array.isArray(candidate)) {
          const objects = candidate.filter((item): item is JsonRecord => isRecord(item));
          if (objects.length > 0) {
            return objects;
          }
        }
      }

      for (const value of Object.values(current)) {
        queue.push(value);
      }
    }
  }

  return [];
}

function readPaginationMeta(record: JsonRecord): PaginationMeta {
  return {
    totalPages: toNullableNumber(
      getValue(record, ["totalPages", "total_pages", "totalPage", "last_page", "pageCount"]),
    ),
    currentPage: toNullableNumber(getValue(record, ["currentPage", "current_page", "page"])),
    pageSize: toNullableNumber(getValue(record, ["pageSize", "page_size", "per_page", "limit"])),
    totalItems: toNullableNumber(getValue(record, ["total", "totalData", "total_data", "count"])),
  };
}

export function extractPaginationMeta(payload: unknown): PaginationMeta {
  if (!isRecord(payload)) {
    return {};
  }

  const rootMeta = readPaginationMeta(payload);
  if (rootMeta.totalPages || rootMeta.currentPage || rootMeta.pageSize || rootMeta.totalItems) {
    return rootMeta;
  }

  const dataSection = payload.data;
  if (isRecord(dataSection)) {
    const dataMeta = readPaginationMeta(dataSection);
    if (dataMeta.totalPages || dataMeta.currentPage || dataMeta.pageSize || dataMeta.totalItems) {
      return dataMeta;
    }
  }

  const metaSection = payload.meta;
  if (isRecord(metaSection)) {
    const metaMeta = readPaginationMeta(metaSection);
    if (metaMeta.totalPages || metaMeta.currentPage || metaMeta.pageSize || metaMeta.totalItems) {
      return metaMeta;
    }
  }

  return {};
}

export function extractCustomersFromPayload(payload: unknown): JsonRecord[] {
  if (Array.isArray(payload)) {
    return payload.filter((item): item is JsonRecord => isRecord(item));
  }

  if (isRecord(payload)) {
    const directData = payload.data;
    if (Array.isArray(directData)) {
      return directData.filter((item): item is JsonRecord => isRecord(item));
    }

    if (isRecord(directData)) {
      for (const key of ["customers", "items", "rows", "results", "list", "data"]) {
        const candidate = directData[key];
        if (Array.isArray(candidate)) {
          return candidate.filter((item): item is JsonRecord => isRecord(item));
        }
      }
    }
  }

  return findFirstObjectArray(payload);
}

export function normalizeCustomer(
  row: JsonRecord,
  mode: SyncMode,
  syncedAt: string,
): NormalizedCustomer | null {
  const remoteId = pickRemoteId(row);
  if (!remoteId) {
    return null;
  }

  return {
    remoteId,
    name: toNullableString(getValue(row, ["name", "customer_name", "full_name"])),
    email: toNullableString(getValue(row, ["email"])),
    phone: toNullableString(getValue(row, ["phone", "phone_number", "mobile"])),
    status: toNullableString(getValue(row, ["status", "customer_status"])),
    billing: toNullableString(getValue(row, ["billing", "billing_status"])),
    verified: toNullableString(getValue(row, ["verified", "is_verified"])),
    salesId: toNullableString(getValue(row, ["sales_id", "salesId"])),
    expiredDate: toNullableDate(
      getValue(row, [
        "expired_date",
        "expire_date",
        "expiry_date",
        "expiredDate",
        "expireDate",
        "expiryDate",
        "due_date",
        "dueDate",
        "jatuh_tempo",
        "jatuhTempo",
      ]),
    ),
    isActive: inferIsActive(mode, row),
    rawJson: JSON.stringify(row),
    syncedAt,
  };
}
