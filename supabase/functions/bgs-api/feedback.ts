// Feedback reports: bugs and ideas sent from the BGS site's report button, with what the reporter was
// looking at. Spec: cursor-sites-shared/feedback/FEEDBACK_REPORT.md (Alex is the reference; this is a
// port of theGolfApp's golfapp-api/feedback.ts).
//
// Reporters are theGolfApp accounts (BGS accounts are theGolfApp accounts): the client sends the
// session token it got from golfapp-api, and readActor() checks it against thegolfapp.sessions.
// Who may send: mayReport() (admin only for now; keep in step with canReport() in
// assets/js/config/feedback-config.js).
// Who may see: the reporter sees their own reports, an admin sees all of them.
// Table: thegolfapp.bgs_feedback_reports (BGS's own; not theGolfApp's feedback_reports).
// Images: private bucket bgs-feedback, <reportId>/<n>.<ext>, served through signed URLs.

import { decode as base64Decode } from "https://deno.land/std@0.208.0/encoding/base64.ts";

// deno-lint-ignore no-explicit-any
type Sb = any;
type Data = Record<string, unknown>;

export const FEEDBACK_ACTIONS = new Set([
  "submitFeedback",
  "listFeedback",
  "getFeedback",
  "setFeedbackStatus",
  "editFeedback",
  "deleteFeedback",
]);

const SOCIETY_ID = "botanic";
const BUCKET = "bgs-feedback";
const TABLE = "bgs_feedback_reports";
const KINDS = ["bug", "idea"] as const;
const STATUSES = ["new", "planned", "done", "declined", "duplicate"] as const;
const MAX_DESCRIPTION = 5000;
const MAX_PAGE_TEXT = 60_000;
const MAX_CONTEXT = 30_000;
const MAX_IMAGES = 3;
const MAX_IMAGE_BYTES = 1_048_576;
const MAX_PER_HOUR = 30;
const SIGNED_URL_TTL = 3600;
const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
/** Query parameters that may carry secrets; removed from the recorded URL. */
const SECRET_PARAMS = ["invite", "code", "token", "reset", "sessiontoken", "password"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LIST_COLUMNS =
  "id, account_id, reporter_handle, reporter_role, kind, description, page, url, " +
  "app_version, context, image_paths, status, review_note, plan_ref, duplicate_of, reviewed_at, " +
  "created_at, updated_at";

/** An error whose message is shown to the user; status 401/403/429 also sets an errorCode. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type Actor = {
  accountId: string;
  handle: string;
  isAdmin: boolean;
  /** Role in Botanic: 'captain', 'player', or null when the account isn't linked to Botanic. */
  botanicRole: "captain" | "player" | null;
};

type ReportRow = {
  id: string;
  account_id: string | null;
  reporter_handle: string;
  reporter_role: string;
  kind: string;
  description: string;
  page: string | null;
  url: string | null;
  app_version: string | null;
  context: Record<string, unknown> | null;
  page_text?: string | null;
  image_paths: string[] | null;
  status: string;
  review_note: string | null;
  plan_ref: string | null;
  duplicate_of: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
};

function check(error: { message: string } | null) {
  if (error) throw new Error(error.message);
}

async function sha256Hex(text: string) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The signed-in theGolfApp account for a session token, or null (no token, expired, revoked, disabled).
 * Same rules as readActor() in theGolfApp's golfapp-api/accounts.ts; read-only here.
 */
export async function readActor(sb: Sb, token: unknown): Promise<Actor | null> {
  const raw = typeof token === "string" ? token.trim() : "";
  if (!raw) return null;
  const { data: sessions, error } = await sb
    .from("sessions")
    .select("account_id")
    .eq("token_hash", await sha256Hex(raw))
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .limit(1);
  check(error);
  const session = sessions?.[0];
  if (!session) return null;
  const { data: accounts, error: aErr } = await sb
    .from("accounts")
    .select("id, handle, is_admin, disabled_at")
    .eq("id", session.account_id)
    .limit(1);
  check(aErr);
  const account = accounts?.[0];
  if (!account || account.disabled_at) return null;
  const { data: links, error: lErr } = await sb
    .from("account_societies")
    .select("role")
    .eq("account_id", account.id)
    .eq("society_id", SOCIETY_ID)
    .limit(1);
  check(lErr);
  const link = links?.[0];
  return {
    accountId: String(account.id),
    handle: String(account.handle),
    isAdmin: account.is_admin === true,
    botanicRole: link ? (link.role === "captain" ? "captain" : "player") : null,
  };
}

/** Who may send a report. Admin only for now. */
export function mayReport(actor: Actor | null): boolean {
  return !!actor?.isAdmin;
}

function requireActor(actor: Actor | null): Actor {
  if (!actor) throw new ApiError("Session expired. Connect again.", 401);
  return actor;
}

function str(v: unknown) {
  return String(v ?? "").trim();
}

function optText(v: unknown, max: number): string | null {
  const s = str(v);
  return s ? s.slice(0, max) : null;
}

function uuidField(data: Data, key: string, label: string): string {
  const s = str(data[key]);
  if (!UUID_RE.test(s)) throw new ApiError(`${label} is not valid`);
  return s.toLowerCase();
}

function optUuid(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  if (!UUID_RE.test(s)) throw new ApiError("Report ID is not valid");
  return s.toLowerCase();
}

function oneOf<T extends string>(v: unknown, list: readonly T[], label: string): T {
  const s = str(v).toLowerCase();
  if ((list as readonly string[]).includes(s)) return s as T;
  throw new ApiError(`${label} is not valid`);
}

function cleanUrl(raw: unknown): string | null {
  const s = str(raw).slice(0, 2000);
  if (!s) return null;
  try {
    const u = new URL(s);
    for (const key of [...u.searchParams.keys()]) {
      if (SECRET_PARAMS.includes(key.toLowerCase())) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return null;
  }
}

function reporterRole(actor: Actor): string {
  if (actor.isAdmin) return "admin";
  return actor.botanicRole === "captain" ? "captain" : "player";
}

function decodeImage(base64: unknown, mimeType: unknown): { bytes: Uint8Array; mime: string } {
  const raw = String(base64 || "").replace(/^data:[^,]+,/, "").replace(/\s/g, "");
  if (!raw) throw new ApiError("A picture is empty");
  const mime = str(mimeType).toLowerCase() || "image/jpeg";
  if (!IMAGE_MIMES.includes(mime)) throw new ApiError("Pictures must be JPEG, PNG or WebP");
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(raw);
  } catch {
    throw new ApiError("A picture could not be read");
  }
  if (bytes.length > MAX_IMAGE_BYTES) throw new ApiError("A picture is too large (1 MB at most)");
  return { bytes, mime };
}

function extFor(mime: string) {
  return mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
}

function toReport(r: ReportRow, full: boolean) {
  const paths = r.image_paths || [];
  const out: Record<string, unknown> = {
    id: r.id,
    reporterHandle: r.reporter_handle,
    reporterRole: r.reporter_role,
    kind: r.kind,
    description: r.description,
    page: r.page,
    url: r.url,
    appVersion: r.app_version,
    imageCount: paths.length,
    status: r.status,
    reviewNote: r.review_note,
    planRef: r.plan_ref,
    duplicateOf: r.duplicate_of,
    reviewedAt: r.reviewed_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
  if (full) {
    out.context = r.context || {};
    out.pageText = r.page_text ?? null;
  }
  return out;
}

async function loadReport(sb: Sb, id: string): Promise<ReportRow> {
  const { data, error } = await sb.from(TABLE).select("*").eq("id", id).limit(1);
  check(error);
  const row = data?.[0] as ReportRow | undefined;
  if (!row) throw new ApiError("Report not found", 404);
  return row;
}

/** The reporter of this report, or an admin. */
function requireReader(actor: Actor | null, r: ReportRow): Actor {
  const a = requireActor(actor);
  if (a.isAdmin || (r.account_id && r.account_id === a.accountId)) return a;
  throw new ApiError("Report not found", 404);
}

function requireReviewer(actor: Actor | null): Actor {
  const a = requireActor(actor);
  if (!a.isAdmin) throw new ApiError("Only an admin can review reports.", 403);
  return a;
}

async function removeImages(sb: Sb, paths: string[]) {
  if (!paths.length) return;
  const { error } = await sb.storage.from(BUCKET).remove(paths);
  if (error) console.warn("Failed to delete feedback images:", error.message);
}

/* ---------- send ---------- */

async function submitFeedback(sb: Sb, actor: Actor | null, data: Data) {
  const a = requireActor(actor);
  if (!mayReport(a)) throw new ApiError("Only an admin can send reports for now.", 403);

  const kind = oneOf(data.kind, KINDS, "Kind");
  const description = str(data.description);
  if (!description) throw new ApiError("Describe the bug or idea");
  if (description.length > MAX_DESCRIPTION) {
    throw new ApiError(`The description is too long (${MAX_DESCRIPTION} characters at most)`);
  }

  const context = data.context && typeof data.context === "object" && !Array.isArray(data.context)
    ? { ...(data.context as Record<string, unknown>) }
    : {};
  if (JSON.stringify(context).length > MAX_CONTEXT) throw new ApiError("The captured details are too large");

  const imagesIn = Array.isArray(data.images) ? data.images : [];
  if (imagesIn.length > MAX_IMAGES) throw new ApiError(`${MAX_IMAGES} pictures at most`);
  const images = imagesIn.map((img) => {
    const o = (img && typeof img === "object" ? img : {}) as Data;
    return decodeImage(o.base64 ?? o.data, o.mimeType ?? o.mime);
  });

  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count, error: cErr } = await sb.from(TABLE)
    .select("id", { count: "exact", head: true })
    .eq("account_id", a.accountId)
    .gt("created_at", since);
  check(cErr);
  if ((count ?? 0) >= MAX_PER_HOUR) {
    throw new ApiError("Too many reports in the last hour. Try again later.", 429);
  }

  const id = crypto.randomUUID();
  const paths: string[] = [];
  try {
    for (let i = 0; i < images.length; i++) {
      const path = `${id}/${i + 1}.${extFor(images[i]!.mime)}`;
      const { error } = await sb.storage.from(BUCKET).upload(path, images[i]!.bytes, {
        contentType: images[i]!.mime,
        upsert: false,
      });
      check(error);
      paths.push(path);
    }
    const { error } = await sb.from(TABLE).insert({
      id,
      account_id: a.accountId,
      reporter_handle: a.handle,
      reporter_role: reporterRole(a),
      kind,
      description,
      page: optText(data.page, 60),
      url: cleanUrl(data.url),
      app_version: optText(data.appVersion, 60),
      context,
      page_text: optText(data.pageText, MAX_PAGE_TEXT),
      image_paths: paths,
    });
    check(error);
  } catch (err) {
    await removeImages(sb, paths);
    throw err;
  }
  return { success: true, id };
}

/* ---------- read ---------- */

async function listFeedback(sb: Sb, actor: Actor | null, data: Data) {
  const a = requireActor(actor);
  const all = a.isAdmin && !data.mine;
  const statusRaw = str(data.status).toLowerCase();
  const status = !statusRaw || statusRaw === "all" ? null : oneOf(statusRaw, STATUSES, "Status");
  const beforeRaw = str(data.before);
  const before = beforeRaw && !isNaN(Date.parse(beforeRaw)) ? new Date(beforeRaw).toISOString() : null;
  const limitN = Math.min(Math.max(Number(data.limit) || 50, 1), 100);

  let q = sb.from(TABLE).select(LIST_COLUMNS);
  if (!all) q = q.eq("account_id", a.accountId);
  if (status) q = q.eq("status", status);
  if (before) q = q.lt("created_at", before);
  const { data: rowsRaw, error } = await q.order("created_at", { ascending: false }).limit(limitN + 1);
  check(error);
  const rows = (rowsRaw || []) as ReportRow[];

  let cq = sb.from(TABLE).select("status");
  if (!all) cq = cq.eq("account_id", a.accountId);
  const { data: statusRows, error: sErr } = await cq;
  check(sErr);
  const counts: Record<string, number> = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of statusRows || []) {
    if (r.status in counts) counts[r.status] += 1;
  }

  const page = rows.slice(0, limitN);
  return {
    success: true,
    reports: page.map((r) => toReport(r, false)),
    counts,
    nextBefore: rows.length > limitN ? page[page.length - 1]!.created_at : null,
    canReport: mayReport(a),
    canReview: a.isAdmin,
  };
}

async function signedImages(sb: Sb, paths: string[]): Promise<{ url: string | null }[]> {
  if (!paths.length) return [];
  const { data: signed, error } = await sb.storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_TTL);
  check(error);
  return paths.map((p) => ({
    url: (signed || []).find((s: Data) => s.path === p)?.signedUrl as string ?? null,
  }));
}

async function getFeedback(sb: Sb, actor: Actor | null, data: Data) {
  const r = await loadReport(sb, uuidField(data, "id", "Report"));
  requireReader(actor, r);
  const images = await signedImages(sb, r.image_paths || []);
  return { success: true, report: { ...toReport(r, true), images } };
}

/* ---------- review ---------- */

async function setFeedbackStatus(sb: Sb, actor: Actor | null, data: Data) {
  requireReviewer(actor);
  const id = uuidField(data, "id", "Report");
  const r = await loadReport(sb, id);
  const status = oneOf(data.status ?? r.status, STATUSES, "Status");
  const reviewNote = "reviewNote" in data ? optText(data.reviewNote, 2000) : r.review_note;
  const planRef = "planRef" in data ? optText(data.planRef, 300) : r.plan_ref;
  let duplicateOf = "duplicateOf" in data ? optUuid(data.duplicateOf) : r.duplicate_of;
  if (status !== "duplicate") duplicateOf = null;
  if (status === "duplicate") {
    if (!duplicateOf) throw new ApiError("Say which report this one duplicates");
    if (duplicateOf === id) throw new ApiError("A report can't duplicate itself");
    const { data: other, error } = await sb.from(TABLE).select("id").eq("id", duplicateOf).limit(1);
    check(error);
    if (!other?.length) throw new ApiError("The report it duplicates was not found", 404);
  }
  const now = new Date().toISOString();
  const { error } = await sb.from(TABLE).update({
    status,
    review_note: reviewNote,
    plan_ref: planRef,
    duplicate_of: duplicateOf,
    reviewed_at: status === "new" ? null : (r.reviewed_at || now),
    updated_at: now,
  }).eq("id", id);
  check(error);
  return { success: true, report: toReport(await loadReport(sb, id), false) };
}

/**
 * Correct a report's kind or text, replace its pictures with marked copies, or add pictures: the
 * reporter while it is new, an admin at any status. images[]: { index (0-based in image_paths),
 * base64, mimeType } replaces; addImages[]: { base64, mimeType } adds, up to MAX_IMAGES in all.
 */
async function editFeedback(sb: Sb, actor: Actor | null, data: Data) {
  const r = await loadReport(sb, uuidField(data, "id", "Report"));
  const a = requireReader(actor, r);
  if (!a.isAdmin && r.status !== "new") {
    throw new ApiError("Only new reports can be edited by their reporter.", 409);
  }
  const kind = "kind" in data ? oneOf(data.kind, KINDS, "Kind") : r.kind;
  const description = "description" in data ? str(data.description) : r.description;
  if (!description) throw new ApiError("Describe the bug or idea");
  if (description.length > MAX_DESCRIPTION) {
    throw new ApiError(`The description is too long (${MAX_DESCRIPTION} characters at most)`);
  }
  const current = r.image_paths || [];
  const imagesIn = Array.isArray(data.images) ? data.images : [];
  const seen = new Set<number>();
  const replace = imagesIn.map((img) => {
    const o = (img && typeof img === "object" ? img : {}) as Data;
    const index = Number(o.index);
    if (!Number.isInteger(index) || index < 0 || index >= current.length || seen.has(index)) {
      throw new ApiError("That picture is not part of this report");
    }
    seen.add(index);
    return { index, ...decodeImage(o.base64 ?? o.data, o.mimeType ?? o.mime) };
  });
  const addIn = Array.isArray(data.addImages) ? data.addImages : [];
  if (current.length + addIn.length > MAX_IMAGES) throw new ApiError(`${MAX_IMAGES} pictures at most`);
  const add = addIn.map((img) => {
    const o = (img && typeof img === "object" ? img : {}) as Data;
    return decodeImage(o.base64 ?? o.data, o.mimeType ?? o.mime);
  });
  // A marked picture overwrites the stored one at <reportId>/<n>.<ext>; the unmarked original isn't kept.
  const paths = [...current];
  const old: string[] = [];
  for (const img of replace) {
    const path = `${r.id}/${img.index + 1}.${extFor(img.mime)}`;
    const { error } = await sb.storage.from(BUCKET).upload(path, img.bytes, { contentType: img.mime, upsert: true });
    check(error);
    if (paths[img.index] !== path) {
      old.push(paths[img.index]!);
      paths[img.index] = path;
    }
  }
  for (const img of add) {
    const path = `${r.id}/${paths.length + 1}.${extFor(img.mime)}`;
    const { error } = await sb.storage.from(BUCKET).upload(path, img.bytes, { contentType: img.mime, upsert: true });
    check(error);
    paths.push(path);
  }
  const { error } = await sb.from(TABLE).update({
    kind,
    description,
    image_paths: paths,
    updated_at: new Date().toISOString(),
  }).eq("id", r.id);
  check(error);
  await removeImages(sb, old);
  const images = await signedImages(sb, paths);
  return { success: true, report: { ...toReport(await loadReport(sb, r.id), true), images } };
}

async function deleteFeedback(sb: Sb, actor: Actor | null, data: Data) {
  const r = await loadReport(sb, uuidField(data, "id", "Report"));
  const a = requireReader(actor, r);
  if (!a.isAdmin && r.status !== "new") {
    throw new ApiError("Only new reports can be deleted by their reporter.", 409);
  }
  const { error } = await sb.from(TABLE).delete().eq("id", r.id);
  check(error);
  await removeImages(sb, r.image_paths || []);
  return { success: true };
}

/** Feedback actions (POST only). `sessionToken` is the theGolfApp session from AccountSession. */
export async function dispatchFeedback(sb: Sb, action: string, sessionToken: unknown, data: Data) {
  const actor = await readActor(sb, sessionToken);
  switch (action) {
    case "submitFeedback": return await submitFeedback(sb, actor, data);
    case "listFeedback": return await listFeedback(sb, actor, data);
    case "getFeedback": return await getFeedback(sb, actor, data);
    case "setFeedbackStatus": return await setFeedbackStatus(sb, actor, data);
    case "editFeedback": return await editFeedback(sb, actor, data);
    case "deleteFeedback": return await deleteFeedback(sb, actor, data);
  }
  return undefined;
}
