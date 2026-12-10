import type {
  AnnotationAttachment,
  AuthUser,
  CreateAnnotation,
  CreateMeasurement,
  CreateZoneMetadata,
  LoginRequest,
  LoginResponse,
  ReconstructionJob,
  ScanAsset,
  UpdateZone,
  ZoneAnnotation,
  ZoneDetectedInstance,
  ZoneDetail,
  ZoneMeasurement,
  ZoneSummary,
} from "@lidar-mapper/shared";

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function cleanBaseUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

export function resolveApiBaseUrl(
  configuredUrl?: string,
  locationObj?: { protocol: string; hostname: string },
): string {
  if (!configuredUrl || !configuredUrl.trim()) {
    return "";
  }

  const cleaned = cleanBaseUrl(configuredUrl.trim());

  try {
    const url = new URL(cleaned);
    const isLocalConfigured =
      url.hostname === "localhost" || url.hostname === "127.0.0.1";
    const locationHostname = locationObj?.hostname;
    const isLocalLocation =
      !locationHostname ||
      locationHostname === "localhost" ||
      locationHostname === "127.0.0.1";

    if (isLocalConfigured && locationHostname && !isLocalLocation) {
      url.hostname = locationHostname;
      return cleanBaseUrl(url.toString());
    }

    return cleanBaseUrl(url.toString());
  } catch {
    return cleaned;
  }
}

export function getApiBaseUrl(): string {
  const env = (import.meta as { env?: { VITE_API_URL?: string } }).env;
  const configured = env?.VITE_API_URL;
  const locationObj =
    typeof window !== "undefined" ? window.location : undefined;
  return resolveApiBaseUrl(configured, locationObj);
}

export function resolveAuthenticatedMediaUrl(
  pathOrUrl: string,
  token: string | null,
): string {
  const isAbsolute = /^https?:\/\//i.test(pathOrUrl);
  const base = isAbsolute ? "" : getApiBaseUrl();
  const absolute = `${base}${pathOrUrl}`;

  if (!token) {
    return absolute;
  }

  const separator = absolute.includes("?") ? "&" : "?";
  return `${absolute}${separator}token=${encodeURIComponent(token)}`;
}

async function readErrorMessage(response: Response): Promise<string> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const data = (await response.json()) as { error?: unknown; message?: unknown };
      if (typeof data.error === "string" && data.error.trim()) {
        return data.error;
      }
      if (typeof data.message === "string" && data.message.trim()) {
        return data.message;
      }
    } catch {
      // Fall through to status-based message.
    }
  } else {
    try {
      const text = await response.text();
      if (text.trim()) {
        return text.trim();
      }
    } catch {
      // Fall through to status-based message.
    }
  }

  return `Solicitud fallida (${response.status})`;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}${path}`, init);

  if (!response.ok) {
    throw new ApiError(response.status, await readErrorMessage(response));
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

function authHeaders(
  token: string,
  extra?: HeadersInit,
): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    ...(extra ?? {}),
  };
}

function jsonAuthHeaders(token: string): HeadersInit {
  return authHeaders(token, { "Content-Type": "application/json" });
}

export async function apiLogin(body: LoginRequest): Promise<LoginResponse> {
  return requestJson<LoginResponse>("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function apiGetMe(token: string): Promise<AuthUser> {
  return requestJson<AuthUser>("/api/auth/me", {
    method: "GET",
    headers: authHeaders(token),
  });
}

export async function apiListZones(token: string): Promise<ZoneSummary[]> {
  const data = await requestJson<{ zones: ZoneSummary[] }>("/api/zones", {
    method: "GET",
    headers: authHeaders(token),
  });
  return data.zones;
}

export async function apiGetZone(
  token: string,
  id: string,
): Promise<ZoneDetail> {
  return requestJson<ZoneDetail>(`/api/zones/${encodeURIComponent(id)}`, {
    method: "GET",
    headers: authHeaders(token),
  });
}

export async function apiCreateZoneMultipart(
  token: string,
  params: {
    metadata: CreateZoneMetadata;
    modelFile?: File | Blob;
    modelFilename?: string;
    thumbnailFile?: File | Blob;
  },
): Promise<ZoneDetail> {
  const formData = new FormData();
  formData.append("metadata", JSON.stringify(params.metadata));

  if (params.modelFile) {
    const filename =
      params.modelFilename ??
      (params.modelFile instanceof File ? params.modelFile.name : "model.glb");
    formData.append("model", params.modelFile, filename);
  }

  if (params.thumbnailFile) {
    formData.append("thumbnail", params.thumbnailFile);
  }

  return requestJson<ZoneDetail>("/api/zones", {
    method: "POST",
    headers: authHeaders(token),
    body: formData,
  });
}

export async function apiUploadZoneAsset(
  token: string,
  zoneId: string,
  modelFile: File | Blob,
  modelFilename?: string,
  thumbnailFile?: File | Blob,
): Promise<ScanAsset> {
  const formData = new FormData();
  const filename =
    modelFilename ?? (modelFile instanceof File ? modelFile.name : "model.glb");
  formData.append("model", modelFile, filename);

  if (thumbnailFile) {
    formData.append("thumbnail", thumbnailFile);
  }

  return requestJson<ScanAsset>(
    `/api/zones/${encodeURIComponent(zoneId)}/assets`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: formData,
    },
  );
}

export async function apiUpdateZone(
  token: string,
  id: string,
  patch: UpdateZone,
): Promise<ZoneDetail> {
  return requestJson<ZoneDetail>(`/api/zones/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: jsonAuthHeaders(token),
    body: JSON.stringify(patch),
  });
}

export async function apiDeleteZone(token: string, id: string): Promise<void> {
  await requestJson<void>(`/api/zones/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: authHeaders(token),
  });
}

export async function apiCreateMeasurement(
  token: string,
  zoneId: string,
  body: CreateMeasurement,
): Promise<ZoneMeasurement> {
  return requestJson<ZoneMeasurement>(
    `/api/zones/${encodeURIComponent(zoneId)}/measurements`,
    {
      method: "POST",
      headers: jsonAuthHeaders(token),
      body: JSON.stringify(body),
    },
  );
}

export async function apiDeleteMeasurement(
  token: string,
  zoneId: string,
  measurementId: string,
): Promise<void> {
  await requestJson<void>(
    `/api/zones/${encodeURIComponent(zoneId)}/measurements/${encodeURIComponent(measurementId)}`,
    {
      method: "DELETE",
      headers: authHeaders(token),
    },
  );
}

export async function apiCreateAnnotation(
  token: string,
  zoneId: string,
  body: CreateAnnotation,
): Promise<ZoneAnnotation> {
  return requestJson<ZoneAnnotation>(
    `/api/zones/${encodeURIComponent(zoneId)}/annotations`,
    {
      method: "POST",
      headers: jsonAuthHeaders(token),
      body: JSON.stringify(body),
    },
  );
}

export async function apiDeleteAnnotation(
  token: string,
  zoneId: string,
  annotationId: string,
): Promise<void> {
  await requestJson<void>(
    `/api/zones/${encodeURIComponent(zoneId)}/annotations/${encodeURIComponent(annotationId)}`,
    {
      method: "DELETE",
      headers: authHeaders(token),
    },
  );
}

export async function apiUploadAnnotationAttachment(
  token: string,
  zoneId: string,
  annotationId: string,
  file: File,
): Promise<AnnotationAttachment> {
  const formData = new FormData();
  formData.append("file", file);

  return requestJson<AnnotationAttachment>(
    `/api/zones/${encodeURIComponent(zoneId)}/annotations/${encodeURIComponent(annotationId)}/attachments`,
    {
      method: "POST",
      headers: authHeaders(token),
      body: formData,
    },
  );
}

export async function apiGetZoneReconstruction(
  token: string,
  zoneId: string,
): Promise<{
  zoneId: string;
  latestJob: ReconstructionJob | null;
  primaryAsset: ScanAsset | null;
  detectedInstances: ZoneDetectedInstance[];
}> {
  return requestJson(`/api/zones/${encodeURIComponent(zoneId)}/reconstruction`, {
    method: "GET",
    headers: authHeaders(token),
  });
}

export async function apiListZoneInstances(
  token: string,
  zoneId: string,
): Promise<ZoneDetectedInstance[]> {
  const data = await requestJson<{ instances: ZoneDetectedInstance[] }>(
    `/api/zones/${encodeURIComponent(zoneId)}/instances`,
    {
      method: "GET",
      headers: authHeaders(token),
    },
  );
  return data.instances;
}
