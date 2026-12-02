import { ApiError } from "../middleware/auth.ts";

export const medicalBucket = "queuecare-medical";

export interface DocumentStorage {
  uploadUrl(path: string): Promise<string>;
  read(path: string, maxBytes?: number): Promise<Uint8Array>;
  signedUrl(path: string): Promise<string>;
  remove(path: string): Promise<void>;
}

function supabaseConfig() {
  const rawUrl = process.env["SUPABASE_URL"]?.trim() ?? "";
  const key =
    process.env["SUPABASE_SECRET_KEY"]?.trim() ||
    process.env["SUPABASE_SERVICE_ROLE_KEY"]?.trim() ||
    "";
  if (!rawUrl || !key) {
    throw new ApiError(503, "STORAGE_UNAVAILABLE", "Document storage is not configured.");
  }
  return { baseUrl: rawUrl.replace(/\/+$/, ""), key };
}

function supabaseStorageHeaders(
  key: string,
  extra?: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = { apikey: key, ...extra };
  // New sb_secret_ keys are not JWTs; sending them in Authorization: Bearer causes 401 errors.
  if (!key.startsWith("sb_secret_") && key.split(".").length === 3) {
    headers["Authorization"] = "Bearer " + key;
  }
  return headers;
}

function resolveStorageUrl(baseUrl: string, rawPath: string): string {
  if (/^https?:\/\//i.test(rawPath)) return rawPath;
  const normalized = rawPath.startsWith("/") ? rawPath : "/" + rawPath;
  if (normalized.startsWith("/storage/v1/")) return baseUrl + normalized;
  return baseUrl + "/storage/v1" + normalized;
}

export class SupabaseDocumentStorage implements DocumentStorage {
  private bucketReady: Promise<void> | null = null;

  private async ensureBucket(): Promise<void> {
    if (this.bucketReady) return this.bucketReady;
    const { baseUrl, key } = supabaseConfig();
    this.bucketReady = (async () => {
      const r = await fetch(baseUrl + "/storage/v1/bucket", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: supabaseStorageHeaders(key, { "Content-Type": "application/json" }),
        body: JSON.stringify({
          id: medicalBucket,
          name: medicalBucket,
          public: false,
          file_size_limit: 10485760,
          allowed_mime_types: ["application/pdf", "image/jpeg", "image/png"],
        }),
      });
      if (!r.ok && r.status !== 409) {
        this.bucketReady = null;
        console.error("QueueCare storage bucket setup error", r.status);
        throw new ApiError(
          502,
          "STORAGE_ERROR",
          "Unable to access private document storage. Please try again.",
        );
      }
    })();
    return this.bucketReady;
  }

  private async request(
    path: string,
    method = "GET",
    body?: unknown,
    extraHeaders?: Record<string, string>,
    retryMissingBucket = true,
  ): Promise<Response> {
    const { baseUrl, key } = supabaseConfig();
    let r: Response;
    try {
      r = await fetch(baseUrl + "/storage/v1/" + path, {
        method,
        signal: AbortSignal.timeout(30000),
        headers: supabaseStorageHeaders(key, {
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
          ...extraHeaders,
        }),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError(
        502,
        "STORAGE_ERROR",
        "Unable to access private document storage. Please try again.",
      );
    }
    if (!r.ok) {
      const detail = await r.text().catch(() => "");
      if (
        retryMissingBucket &&
        (r.status === 400 || r.status === 404) &&
        (/bucket/i.test(detail) || /not found/i.test(detail))
      ) {
        await this.ensureBucket();
        return this.request(path, method, body, extraHeaders, false);
      }
      console.error("QueueCare storage error", r.status, path);
      throw new ApiError(
        502,
        "STORAGE_ERROR",
        "Unable to access private document storage. Please try again.",
      );
    }
    return r;
  }

  async uploadUrl(path: string) {
    const { baseUrl } = supabaseConfig();
    const r = (await (
      await this.request("object/upload/sign/" + medicalBucket + "/" + path, "POST", {}, {
        "x-upsert": "true",
      })
    ).json()) as { url?: string };
    if (!r.url) {
      throw new ApiError(
        502,
        "STORAGE_ERROR",
        "Unable to access private document storage. Please try again.",
      );
    }
    return resolveStorageUrl(baseUrl, r.url);
  }

  async read(path: string, maxBytes = 10485760) {
    const r = await this.request("object/authenticated/" + medicalBucket + "/" + path);
    const size = Number(r.headers.get("content-length"));
    if (size > maxBytes)
      throw new ApiError(
        400,
        "FILE_TOO_LARGE",
        `Files must be no larger than ${Math.round(maxBytes / 1048576)} MB.`,
      );
    return new Uint8Array(await r.arrayBuffer());
  }

  async signedUrl(path: string) {
    const { baseUrl } = supabaseConfig();
    const r = (await (
      await this.request("object/sign/" + medicalBucket + "/" + path, "POST", { expiresIn: 60 })
    ).json()) as { signedURL?: string; signedUrl?: string };
    const signed = r.signedURL ?? r.signedUrl;
    if (!signed) {
      throw new ApiError(
        502,
        "STORAGE_ERROR",
        "Unable to access private document storage. Please try again.",
      );
    }
    return resolveStorageUrl(baseUrl, signed);
  }

  async remove(path: string) {
    await this.request("object/" + medicalBucket, "DELETE", { prefixes: [path] });
  }
}

export function actualMime(data: Uint8Array) {
  const b = Buffer.from(data);
  if (b.subarray(0, 5).toString() === "%PDF-") return "application/pdf";
  if (b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return "image/jpeg";
  throw new ApiError(400, "INVALID_FILE", "Upload a valid PDF, JPEG or PNG file.");
}

export function validateFileName(filename: string, mime: string) {
  const extensions: Record<string, RegExp> = {
    "application/pdf": /\.pdf$/i,
    "image/jpeg": /\.jpe?g$/i,
    "image/png": /\.png$/i,
  };
  if (/[\\/\x00-\x1f]/.test(filename) || !extensions[mime]?.test(filename))
    throw new ApiError(
      400,
      "INVALID_FILE",
      "Choose a PDF, JPG/JPEG or PNG file with a matching filename.",
    );
  return filename;
}
