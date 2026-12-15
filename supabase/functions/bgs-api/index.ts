import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { decode as base64Decode } from "https://deno.land/std@0.208.0/encoding/base64.ts";
import * as Feedback from "./feedback.ts";
import * as Season from "./season.ts";

/** BGS public site always uses this society in the shared `thegolfapp` schema. */
const SOCIETY_ID = "botanic";

/** Private Storage bucket for scorecard photos (signed URLs only — no public access). */
const IMAGE_BUCKET = "bgs-scorecards";
/** Seconds a signed image URL stays valid for (6 hours — covers a full outing session). */
const IMAGE_SIGNED_URL_TTL = 21600;

/** Public Storage bucket for Gallery "Latest Uploads" holding photos. */
const GALLERY_BUCKET = "bgs-gallery-uploads";
const GALLERY_MAX_BYTES = 102400;
const GALLERY_LIST_LIMIT = 100;
const GALLERY_RATE_MAX = 8;
const GALLERY_RATE_WINDOW_MS = 60 * 60 * 1000;
const GALLERY_ALLOWED_MIMES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const galleryUploadHits = new Map<string, number[]>();

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function toInt(v: unknown, fallback = 0): number {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? n : fallback;
}

function toNum(v: unknown, fallback = 0): number {
  const n = parseFloat(String(v ?? ""));
  return Number.isFinite(n) ? n : fallback;
}

function normalizeName(name: string): string {
  if (!name) return "";
  return name.toLowerCase().replace(/\s+/g, "");
}

function normalizeCourseKey(name: string): string {
  return String(name || "").toLowerCase().replace(/\s+/g, "");
}

function toDateString(v: unknown): string {
  if (!v) return "";
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = new Date(String(v));
  if (isNaN(d.getTime())) return String(v || "").trim();
  return d.toISOString().slice(0, 10);
}

function normalizeDateForMatch(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().split("T")[0];
  let str = String(value).trim().replace(/\+/g, " ");
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) return parsed.toISOString().split("T")[0];
  if (str.includes("T") && str.length > 10) return str.split("T")[0];
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  return str;
}

function normalizeTimestampForMatch(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}

function padIntArray18(arr: unknown): number[] {
  const a = Array.isArray(arr) ? arr.map((v) => toInt(v, 0)) : [];
  const out: number[] = [];
  for (let i = 0; i < 18; i++) out.push(a[i] ?? 0);
  return out;
}

function isBulkDiscountRow(row: {
  outingLabel?: string;
  outing_label?: string;
  reason?: string;
}): boolean {
  const label = String(row.outingLabel || row.outing_label || row.reason || "");
  return /bulk\s*discount/i.test(label);
}

function historySortKey(row: {
  effectiveDate?: string;
  effective_date?: string;
  seasonYear?: number | null;
  season_year?: number | null;
  outingLabel?: string;
  outing_label?: string;
  reason?: string;
}): string {
  const syRaw = row.seasonYear ?? row.season_year;
  const sy = syRaw != null ? Number(syRaw) : null;
  if (isBulkDiscountRow(row) && sy != null) {
    return `${sy}-01-01`;
  }
  const effRaw = row.effectiveDate || row.effective_date;
  const eff = effRaw ? String(effRaw).trim().slice(0, 10) : "";
  if (eff && sy != null) {
    const ey = parseInt(eff.slice(0, 4), 10);
    if (!isNaN(ey) && ey > sy) return eff;
  }
  if (eff) return eff;
  if (sy != null) {
    const label = String(row.outingLabel || row.outing_label || "");
    const r = label.match(/^R(\d+)/i);
    const round = r ? parseInt(r[1], 10) : 0;
    const mm = String(Math.min(12, Math.max(1, Math.ceil(round / 2) + 1))).padStart(2, "0");
    const dd = String(Math.min(28, Math.max(1, round * 2))).padStart(2, "0");
    return `${sy}-${mm}-${dd}`;
  }
  return "0000-01-01";
}

function historySortTiebreaker(
  a: { outingLabel?: string; outing_label?: string; reason?: string },
  b: { outingLabel?: string; outing_label?: string; reason?: string },
): number {
  const aBulk = isBulkDiscountRow(a);
  const bBulk = isBulkDiscountRow(b);
  if (aBulk !== bBulk) return aBulk ? -1 : 1;
  const aLabel = String(a.outingLabel || a.outing_label || "");
  const bLabel = String(b.outingLabel || b.outing_label || "");
  const ar = aLabel.match(/^R(\d+)/i);
  const br = bLabel.match(/^R(\d+)/i);
  if (ar && br) return parseInt(ar[1], 10) - parseInt(br[1], 10);
  if (ar) return 1;
  if (br) return -1;
  return aLabel.localeCompare(bLabel);
}

function sortHandicapHistoryChronological(rows: unknown[]): unknown[] {
  return rows.slice().sort((a: any, b: any) => {
    const ak = historySortKey(a);
    const bk = historySortKey(b);
    if (ak !== bk) return ak.localeCompare(bk);
    return historySortTiebreaker(a, b);
  });
}

function mapHandicapAdjustmentRow(row: any, playerNames: Record<string, string> = {}) {
  const playerId = String(row.player_id || "");
  const outingLabel = String(row.outing_label || "");
  return {
    adjustmentId: row.adjustment_id,
    playerId,
    playerName: playerNames[playerId] || row.players?.player_name || playerId,
    effectiveDate: row.effective_date ? toDateString(row.effective_date) : "",
    seasonYear: row.season_year ?? null,
    source: row.source || "",
    outingId: row.outing_id || "",
    outingLabel,
    courseName: row.outings?.course_name || outingLabel.replace(/^R\d+\s*[-–—]\s*/i, "").trim(),
    position: row.position ?? null,
    amount: row.amount != null ? String(row.amount) : "0",
    indexBefore: row.index_before != null ? String(row.index_before) : "0",
    indexAfter: row.index_after != null ? String(row.index_after) : "0",
    reason: row.reason || "",
    createdAt: row.created_at || "",
  };
}

/** Parse `courses.par_indx`: 18 pars + 18 stroke indexes (comma-separated). Optional leading course name token if length >= 37. */
function parseParIndx(parIndx: string): { pars: number[]; indexes: number[] } {
  const s = String(parIndx || "").trim();
  const parts = s.split(",").map((p) => p.trim());
  let offset = 0;
  if (parts.length >= 37) {
    offset = 1;
  }
  const pars: number[] = [];
  const indexes: number[] = [];
  for (let i = 0; i < 18; i++) {
    pars.push(toInt(parts[offset + i], 0));
  }
  if (parts.length - offset >= 36) {
    for (let i = 0; i < 18; i++) {
      indexes.push(toInt(parts[offset + 18 + i], 0));
    }
  } else {
    for (let i = 0; i < 18; i++) indexes.push(0);
  }
  return { pars, indexes };
}

type ScoreJoinRow = {
  outing_id: string;
  player_id: string;
  handicap?: number;
  holes?: number[];
  hole_points?: number[];
  total_score?: number;
  total_points?: number;
  out_score?: number;
  out_points?: number;
  in_score?: number;
  in_points?: number;
  back6_score?: number;
  back6_points?: number;
  back3_score?: number;
  back3_points?: number;
  score_timestamp?: string;
  image_path?: string | null;
  image_mime?: string | null;
  outings?: { course_name?: string; outing_date?: string } | null;
  players?: { player_name?: string } | null;
};

function mapScoreRow(row: ScoreJoinRow): Record<string, unknown> {
  const holesRaw = (row.holes as number[]) || [];
  const holes = holesRaw.map((h) => (toInt(h, 0) === 0 ? "" : toInt(h, 0)));
  const holePoints = padIntArray18(row.hole_points);
  const ts = row.score_timestamp;
  let timestamp = "";
  if (ts instanceof Date) timestamp = ts.toISOString();
  else if (ts) timestamp = String(ts);

  const outingDate = row.outings?.outing_date;

  return {
    playerId: String(row.player_id ?? ""),
    playerName: String(row.players?.player_name ?? row.player_id ?? ""),
    course: String(row.outings?.course_name ?? ""),
    date: outingDate ? toDateString(outingDate) : "",
    handicap: toInt(row.handicap, 0),
    holes,
    holePoints,
    totalScore: toInt(row.total_score, 0),
    totalPoints: toInt(row.total_points, 0),
    outScore: toInt(row.out_score, 0),
    outPoints: toInt(row.out_points, 0),
    inScore: toInt(row.in_score, 0),
    inPoints: toInt(row.in_points, 0),
    back6Score: toInt(row.back6_score, 0),
    back6Points: toInt(row.back6_points, 0),
    back3Score: toInt(row.back3_score, 0),
    back3Points: toInt(row.back3_points, 0),
    timestamp,
    imagePath: row.image_path || null,
    imageMime: row.image_mime || null,
  };
}

/** Sign a Storage path for temporary browser access (bucket is private). */
async function getSignedImageUrl(
  sb: ReturnType<typeof createClient>,
  imagePath: string | null | undefined,
): Promise<string | null> {
  if (!imagePath) return null;
  const { data, error } = await sb.storage
    .from(IMAGE_BUCKET)
    .createSignedUrl(imagePath, IMAGE_SIGNED_URL_TTL);
  if (error) {
    console.warn("Failed to sign scorecard image URL:", error.message);
    return null;
  }
  return data?.signedUrl || null;
}

/** Attach a signed `imageUrl` to a mapped score row when it has an `imagePath`. */
async function withImageUrl(
  sb: ReturnType<typeof createClient>,
  score: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const imagePath = score.imagePath as string | null;
  if (!imagePath) return { ...score, imageUrl: null };
  const imageUrl = await getSignedImageUrl(sb, imagePath);
  return { ...score, imageUrl };
}

/** Batch-sign `imageUrl` for many mapped score rows with a single Storage call. */
async function attachSignedImageUrls(
  sb: ReturnType<typeof createClient>,
  scores: Record<string, unknown>[],
): Promise<void> {
  const paths = [
    ...new Set(scores.map((s) => s.imagePath as string | null).filter((p): p is string => !!p)),
  ];
  const byPath: Record<string, string> = {};
  if (paths.length) {
    const { data, error } = await sb.storage
      .from(IMAGE_BUCKET)
      .createSignedUrls(paths, IMAGE_SIGNED_URL_TTL);
    if (error) {
      console.warn("Failed to batch-sign scorecard image URLs:", error.message);
    } else {
      for (const item of data || []) {
        if (item.path && item.signedUrl) byPath[item.path] = item.signedUrl;
      }
    }
  }
  for (const s of scores) {
    s.imageUrl = (s.imagePath && byPath[s.imagePath as string]) || null;
  }
}

function decodeImagePayload(base64: unknown, mimeType: unknown): { bytes: Uint8Array; mime: string } | null {
  const raw = String(base64 || "").replace(/^data:[^,]+,/, "").replace(/\s/g, "");
  if (!raw) return null;
  return { bytes: base64Decode(raw), mime: String(mimeType || "image/jpeg") };
}

/** Upload (or replace) the scorecard photo for one (outingId, playerId) pair. */
async function uploadScorecardImageBytes(
  sb: ReturnType<typeof createClient>,
  outingId: string,
  playerId: string,
  bytes: Uint8Array,
  mime: string,
): Promise<string> {
  const path = `scores/${outingId}-${playerId}.jpg`;
  const { error } = await sb.storage.from(IMAGE_BUCKET).upload(path, bytes, {
    contentType: mime,
    upsert: true,
  });
  if (error) throw new Error(error.message);
  return path;
}

async function deleteScorecardImage(
  sb: ReturnType<typeof createClient>,
  imagePath: string | null | undefined,
): Promise<void> {
  if (!imagePath) return;
  const { error } = await sb.storage.from(IMAGE_BUCKET).remove([imagePath]);
  if (error) console.warn("Failed to delete scorecard image:", error.message);
}

function courseMatches(a: string, b: string): boolean {
  return normalizeCourseKey(a) === normalizeCourseKey(b);
}

async function fetchScoresJoined(
  sb: ReturnType<typeof createClient>,
  limit: number,
  outingId = "",
  outingIds: string[] | null = null,
): Promise<ScoreJoinRow[]> {
  if (outingIds && !outingIds.length) return [];
  let query = sb
    .from("scores")
    .select(
      "outing_id, player_id, handicap, holes, hole_points, total_score, total_points, out_score, out_points, in_score, in_points, back6_score, back6_points, back3_score, back3_points, score_timestamp, image_path, image_mime, outings!scores_outing_fk(course_name, outing_date), players!scores_player_fk(player_name)",
    )
    .eq("society_id", SOCIETY_ID);
  if (outingId) query = query.eq("outing_id", outingId);
  else if (outingIds) query = query.in("outing_id", outingIds);
  const { data, error } = await query
    .order("score_timestamp", { ascending: false })
    .limit(limit);
  if (error) throw new Error(error.message);
  return (data || []) as ScoreJoinRow[];
}

async function loadScores(
  sb: ReturnType<typeof createClient>,
  args: Record<string, unknown>,
) {
  const limit = Math.max(1, Math.min(5000, toInt(args.limit, 50)));
  const playerName = String(args.playerName || "").trim();
  const course = String(args.course || "").trim();
  const outingId = String(args.outingId || "").trim();

  // One outing's scores ignore the season; otherwise only the season's (default: the results season).
  let seasonInfo: { seasonYear: number; seasonLabel: string } | null = null;
  let outingIds: string[] | null = null;
  if (!outingId) {
    const ctx = await seasonContext(sb);
    const season = resolveSeason(args.season, ctx, "results");
    outingIds = seasonOutings(ctx, season).map((o) => o.outing_id);
    seasonInfo = seasonFields(ctx, season);
  }

  const preLimit = playerName && !course && !outingId ? Math.min(5000, Math.max(limit * 20, 200)) : limit;
  let rows = await fetchScoresJoined(sb, preLimit, outingId, outingIds);

  if (course) {
    rows = rows.filter((r) => courseMatches(String(r.outings?.course_name || ""), course));
  }
  if (playerName) {
    const want = normalizeName(playerName);
    rows = rows.filter((r) => normalizeName(String(r.players?.player_name || "")) === want);
  }
  rows = rows.slice(0, limit);
  const scores = rows.map(mapScoreRow);
  await attachSignedImageUrls(sb, scores);
  return { success: true, scores, ...(seasonInfo || {}) };
}

async function checkExistingScore(
  sb: ReturnType<typeof createClient>,
  args: Record<string, unknown>,
) {
  const playerName = String(args.playerName || "").trim();
  const course = String(args.course || "").trim();
  if (!playerName || !course) return { success: true, exists: false };

  // Only this season's scores: a course played again in a new season is a new score.
  const ctx = await seasonContext(sb);
  const ids = seasonOutings(ctx, resolveSeason(args.season, ctx, "current")).map((o) => o.outing_id);
  const rows = await fetchScoresJoined(sb, 500, "", ids);
  const want = normalizeName(playerName);
  const matching = rows.filter(
    (r) =>
      courseMatches(String(r.outings?.course_name || ""), course) &&
      normalizeName(String(r.players?.player_name || "")) === want,
  );
  const row = matching[0];
  if (!row) return { success: true, exists: false };
  const score = await withImageUrl(sb, mapScoreRow(row));
  return { success: true, exists: true, score };
}

class ClientError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClientError";
  }
}

async function resolvePlayerId(
  sb: ReturnType<typeof createClient>,
  args: Record<string, unknown>,
): Promise<string> {
  const playerId = String(args.playerId || "").trim();
  if (playerId) return playerId;
  const playerName = String(args.playerName || "").trim();
  if (!playerName) return "";
  const want = normalizeName(playerName);
  const { data: players, error } = await sb
    .from("players")
    .select("player_id, player_name")
    .eq("society_id", SOCIETY_ID);
  if (error) throw new Error(error.message);
  const matches = (players || []).filter((p: { player_name: string }) =>
    normalizeName(String(p.player_name || "")) === want
  );
  if (!matches.length) return "";
  if (matches.length > 1) {
    throw new ClientError(`Multiple players match "${playerName}"; contact an admin`);
  }
  return String(matches[0].player_id || "").trim();
}

async function getHandicapHistory(
  sb: ReturnType<typeof createClient>,
  args: Record<string, unknown>,
) {
  const filterPlayerId = await resolvePlayerId(sb, args);
  const requestedPlayer = String(args.playerId || args.playerName || "").trim();
  if (requestedPlayer && !filterPlayerId) {
    return { success: true, adjustments: [], playerId: null };
  }
  let query = sb
    .from("handicap_adjustments")
    .select("*")
    .eq("society_id", SOCIETY_ID);
  if (filterPlayerId) query = query.eq("player_id", filterPlayerId);
  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const playerNames: Record<string, string> = {};
  const { data: playerRows, error: pErr } = await sb
    .from("players")
    .select("player_id, player_name")
    .eq("society_id", SOCIETY_ID);
  if (pErr) throw new Error(pErr.message);
  (playerRows || []).forEach((p: { player_id: string; player_name: string }) => {
    playerNames[p.player_id] = p.player_name;
  });

  const rows = (data || []).map((row) => mapHandicapAdjustmentRow(row, playerNames));
  return {
    success: true,
    adjustments: sortHandicapHistoryChronological(rows),
    playerId: filterPlayerId || null,
  };
}

async function resolveOutingIdForDateAndCourse(
  sb: ReturnType<typeof createClient>,
  playedOn: string,
  course: string,
): Promise<string | null> {
  const { data: outings, error } = await sb
    .from("outings")
    .select("outing_id, course_name, outing_date, outing_time")
    .eq("society_id", SOCIETY_ID)
    .eq("outing_date", playedOn)
    .order("outing_time", { ascending: true })
    .order("outing_id", { ascending: true });
  if (error) throw new Error(error.message);
  const match = (outings || []).find((o: { course_name: string }) =>
    courseMatches(String(o.course_name || ""), course)
  );
  return match ? String(match.outing_id) : null;
}

async function saveScore(sb: ReturnType<typeof createClient>, data: Record<string, unknown>) {
  const playerName = String(data.playerName || "").trim();
  const course = String(data.course || "").trim();
  if (!playerName || !course) throw new Error("playerName and course are required");

  const playedOn = toDateString(data.date || new Date().toISOString().slice(0, 10));
  const holes = padIntArray18(data.holes);
  const holePoints = padIntArray18(data.holePoints);

  const outingId = await resolveOutingIdForDateAndCourse(sb, playedOn, course);
  if (!outingId) {
    throw new ClientError(
      "No outing found for this date and course in society botanic. Create the outing in the admin first.",
    );
  }

  const playerId = await resolvePlayerId(sb, { playerId: data.playerId, playerName });
  if (!playerId) {
    throw new ClientError("Pick your name from the list in order to submit a score");
  }
  const now = new Date().toISOString();

  const { data: existing, error: exErr } = await sb
    .from("scores")
    .select("score_timestamp")
    .eq("society_id", SOCIETY_ID)
    .eq("outing_id", outingId)
    .eq("player_id", playerId)
    .maybeSingle();
  if (exErr) throw new Error(exErr.message);

  const scoreTimestamp = existing?.score_timestamp ? String(existing.score_timestamp) : now;

  const rowBody: Record<string, unknown> = {
    handicap: toInt(data.handicap, 0),
    holes,
    hole_points: holePoints,
    total_score: toInt(data.totalScore, 0),
    total_points: toInt(data.totalPoints, 0),
    out_score: toInt(data.outScore, 0),
    out_points: toInt(data.outPoints, 0),
    in_score: toInt(data.inScore, 0),
    in_points: toInt(data.inPoints, 0),
    back6_score: toInt(data.back6Score, 0),
    back6_points: toInt(data.back6Points, 0),
    back3_score: toInt(data.back3Score, 0),
    back3_points: toInt(data.back3Points, 0),
    score_timestamp: scoreTimestamp,
    updated_at: now,
  };

  // A photo picked before the first submit (no score row existed yet) is uploaded here,
  // alongside the score, rather than creating a placeholder zero-score row earlier.
  let imagePath: string | null = null;
  const imagePayload = decodeImagePayload(data.imageBase64, data.imageMimeType);
  if (imagePayload) {
    imagePath = await uploadScorecardImageBytes(sb, outingId, playerId, imagePayload.bytes, imagePayload.mime);
    rowBody.image_path = imagePath;
    rowBody.image_mime = imagePayload.mime;
  }

  if (existing) {
    const { error } = await sb
      .from("scores")
      .update(rowBody)
      .eq("society_id", SOCIETY_ID)
      .eq("outing_id", outingId)
      .eq("player_id", playerId);
    if (error) throw new Error(error.message);
    const imageUrl = imagePath ? await getSignedImageUrl(sb, imagePath) : null;
    return { success: true, message: "Score updated successfully", timestamp: scoreTimestamp, imagePath, imageUrl };
  }

  const { error } = await sb.from("scores").insert({
    society_id: SOCIETY_ID,
    outing_id: outingId,
    player_id: playerId,
    ...rowBody,
    created_at: now,
  });
  if (error) throw new Error(error.message);
  const imageUrl = imagePath ? await getSignedImageUrl(sb, imagePath) : null;
  return { success: true, message: "Score saved successfully", timestamp: scoreTimestamp, imagePath, imageUrl };
}

async function uploadScoreImage(sb: ReturnType<typeof createClient>, data: Record<string, unknown>) {
  const playerName = String(data.playerName || "").trim();
  const course = String(data.course || "").trim();
  if (!playerName || !course) throw new Error("playerName and course are required");

  const imagePayload = decodeImagePayload(data.base64, data.mimeType);
  if (!imagePayload) throw new ClientError("No image supplied");

  const playedOn = toDateString(data.date || new Date().toISOString().slice(0, 10));
  const outingId = await resolveOutingIdForDateAndCourse(sb, playedOn, course);
  if (!outingId) {
    throw new ClientError("No outing found for this date and course in society botanic.");
  }
  const playerId = await resolvePlayerId(sb, { playerId: data.playerId, playerName });
  if (!playerId) {
    throw new ClientError("Pick your name from the list in order to attach a photo");
  }

  const { data: existing, error: exErr } = await sb
    .from("scores")
    .select("outing_id")
    .eq("society_id", SOCIETY_ID)
    .eq("outing_id", outingId)
    .eq("player_id", playerId)
    .maybeSingle();
  if (exErr) throw new Error(exErr.message);
  if (!existing) {
    throw new ClientError("Enter and submit at least one hole score before attaching a photo");
  }

  const imagePath = await uploadScorecardImageBytes(sb, outingId, playerId, imagePayload.bytes, imagePayload.mime);
  const { error } = await sb
    .from("scores")
    .update({ image_path: imagePath, image_mime: imagePayload.mime, updated_at: new Date().toISOString() })
    .eq("society_id", SOCIETY_ID)
    .eq("outing_id", outingId)
    .eq("player_id", playerId);
  if (error) throw new Error(error.message);

  const imageUrl = await getSignedImageUrl(sb, imagePath);
  return { success: true, imagePath, imageUrl };
}

async function removeScoreImage(sb: ReturnType<typeof createClient>, data: Record<string, unknown>) {
  const playerName = String(data.playerName || "").trim();
  const course = String(data.course || "").trim();
  if (!playerName || !course) throw new Error("playerName and course are required");

  const playedOn = toDateString(data.date || new Date().toISOString().slice(0, 10));
  const outingId = await resolveOutingIdForDateAndCourse(sb, playedOn, course);
  if (!outingId) {
    throw new ClientError("No outing found for this date and course in society botanic.");
  }
  const playerId = await resolvePlayerId(sb, { playerId: data.playerId, playerName });
  if (!playerId) {
    throw new ClientError("Pick your name from the list in order to remove the photo");
  }

  const { data: existing, error: exErr } = await sb
    .from("scores")
    .select("image_path")
    .eq("society_id", SOCIETY_ID)
    .eq("outing_id", outingId)
    .eq("player_id", playerId)
    .maybeSingle();
  if (exErr) throw new Error(exErr.message);
  if (!existing) return { success: true, message: "No score found for this player/course" };

  await deleteScorecardImage(sb, existing.image_path as string | null);

  const { error } = await sb
    .from("scores")
    .update({ image_path: null, image_mime: null, updated_at: new Date().toISOString() })
    .eq("society_id", SOCIETY_ID)
    .eq("outing_id", outingId)
    .eq("player_id", playerId);
  if (error) throw new Error(error.message);
  return { success: true, message: "Photo removed" };
}

async function deleteScore(sb: ReturnType<typeof createClient>, data: Record<string, unknown>) {
  const searchPlayerName = String(data.playerName || "").trim();
  const searchCourse = String(data.course || "").trim();
  const searchDate = normalizeDateForMatch(data.date || "");
  const searchTimestamp = normalizeTimestampForMatch(data.timestamp || "");

  const rows = await fetchScoresJoined(sb, 2000);
  const want = normalizeName(searchPlayerName);
  const candidates = rows.filter(
    (r) =>
      courseMatches(String(r.outings?.course_name || ""), searchCourse) &&
      normalizeName(String(r.players?.player_name || "")) === want,
  );
  const row = candidates.find((r) => {
    const rowDate = normalizeDateForMatch(r.outings?.outing_date);
    const rowTs = normalizeTimestampForMatch(r.score_timestamp);
    return rowDate === searchDate && rowTs === searchTimestamp;
  });
  if (!row) return { success: false, error: "Score not found" };

  await deleteScorecardImage(sb, row.image_path);

  const { error: delErr } = await sb
    .from("scores")
    .delete()
    .eq("society_id", SOCIETY_ID)
    .eq("outing_id", row.outing_id)
    .eq("player_id", row.player_id);
  if (delErr) throw new Error(delErr.message);
  return { success: true, message: "Score deleted successfully" };
}

async function getSociety(sb: ReturnType<typeof createClient>, args: Record<string, unknown> = {}) {
  const { data, error } = await sb
    .from("societies")
    .select("*")
    .eq("society_id", SOCIETY_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return { success: false, error: "Society not found" };
  // With `season`, `status` is that season's Overall settings (theGolfApp freezes them per season when they change).
  let status = data.status;
  let seasonInfo: { seasonYear: number; seasonLabel: string } | null = null;
  if (args.season != null && String(args.season) !== "") {
    const ctx = await seasonContext(sb);
    const season = resolveSeason(args.season, ctx, "current");
    seasonInfo = seasonFields(ctx, season);
    const frozen = await seasonStatus(sb, season);
    if (frozen != null) status = frozen;
  }
  return {
    ...(seasonInfo || {}),
    success: true,
    society: {
      societyId: data.society_id,
      societyName: data.society_name,
      contactPerson: data.contact_person,
      numberOfPlayers: data.number_of_players,
      numberOfOutings: data.number_of_outings,
      status,
      seasonEnd: data.season_end || Season.DEFAULT_SEASON_END,
      createdDate: data.created_date ? toDateString(data.created_date) : "",
      captainsNotes: data.captains_notes || "",
    },
  };
}

type SeasonOuting = { outing_id: string; outing_date: string; season: number };
type SeasonContext = {
  seasonEnd: string;
  outings: SeasonOuting[]; // date ascending
  current: number; // schedule season: next outing's, else the latest outing's
  results: number; // the latest season with scores (falls back to current)
};

/**
 * Seasons for botanic (rule: season.ts). The schedule moves to a new season when its first outing is created;
 * results move when that season's first score is saved.
 */
async function seasonContext(sb: ReturnType<typeof createClient>): Promise<SeasonContext> {
  const [socRes, outRes] = await Promise.all([
    sb.from("societies").select("season_end").eq("society_id", SOCIETY_ID).maybeSingle(),
    sb.from("outings").select("outing_id, outing_date").eq("society_id", SOCIETY_ID).order("outing_date", { ascending: true }),
  ]);
  if (socRes.error) throw new Error(socRes.error.message);
  if (outRes.error) throw new Error(outRes.error.message);
  const seasonEnd = Season.normalizeSeasonEnd(socRes.data?.season_end) || Season.DEFAULT_SEASON_END;
  const today = new Date().toISOString().slice(0, 10);
  const outings: SeasonOuting[] = (outRes.data || []).map((o: any) => {
    const date = toDateString(o.outing_date);
    return { outing_id: o.outing_id, outing_date: date, season: Season.seasonOf(date, seasonEnd) ?? 0 };
  });
  const next = outings.find((o) => o.outing_date >= today);
  const latest = outings[outings.length - 1];
  const current = next?.season || latest?.season || Season.seasonOf(today, seasonEnd) || new Date().getUTCFullYear();

  let results = current;
  const seasons = Array.from(new Set(outings.map((o) => o.season))).filter((y) => y && y <= current).sort((a, b) => b - a);
  for (const y of seasons) {
    const ids = outings.filter((o) => o.season === y).map((o) => o.outing_id);
    const { data, error } = await sb.from("scores").select("outing_id").eq("society_id", SOCIETY_ID).in("outing_id", ids).limit(1);
    if (error) throw new Error(error.message);
    if (data && data.length) {
      results = y;
      break;
    }
  }
  return { seasonEnd, outings, current, results };
}

/** `season`: a year, "results", "current", or empty for `fallback`. */
function resolveSeason(raw: unknown, ctx: SeasonContext, fallback: "current" | "results"): number {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "results") return ctx.results;
  if (v === "current") return ctx.current;
  const n = parseInt(v, 10);
  if (/^\d{4}$/.test(v) && Number.isFinite(n)) return n;
  return fallback === "results" ? ctx.results : ctx.current;
}

function seasonOutings(ctx: SeasonContext, season: number): SeasonOuting[] {
  return ctx.outings.filter((o) => o.season === season);
}

function seasonFields(ctx: SeasonContext, season: number) {
  return {
    seasonYear: season,
    seasonLabel: Season.seasonLabel(season, seasonOutings(ctx, season).map((o) => o.outing_date)),
  };
}

/** The season's frozen Overall settings, or null (no row, or theGolfApp's table isn't there yet). */
async function seasonStatus(sb: ReturnType<typeof createClient>, season: number): Promise<string | null> {
  const { data, error } = await sb
    .from("society_season_settings")
    .select("status")
    .eq("society_id", SOCIETY_ID)
    .eq("season_year", season)
    .maybeSingle();
  if (error) {
    console.warn("society_season_settings:", error.message);
    return null;
  }
  return data ? String(data.status ?? "") : null;
}

async function getOutingsList(sb: ReturnType<typeof createClient>, args: Record<string, unknown> = {}) {
  const ctx = await seasonContext(sb);
  const season = resolveSeason(args.season, ctx, "current");
  const range = Season.seasonRange(season, ctx.seasonEnd);
  const { data, error } = await sb
    .from("outings")
    .select("*")
    .eq("society_id", SOCIETY_ID)
    .gte("outing_date", range.from)
    .lte("outing_date", range.to)
    .order("outing_date", { ascending: true })
    .order("outing_time", { ascending: true })
    .order("outing_id", { ascending: true });
  if (error) throw new Error(error.message);
  return {
    success: true,
    ...seasonFields(ctx, season),
    outings: (data || []).map((row: Record<string, unknown>) => ({
      outingId: row.outing_id,
      date: toDateString(row.outing_date),
      time: String(row.outing_time || ""),
      courseName: String(row.course_name || ""),
      comps: String(row.comps || ""),
      blurLeaderboard: !!row.blur_leaderboard,
    })),
  };
}

async function getCoursesList(sb: ReturnType<typeof createClient>) {
  const { data, error } = await sb.from("courses").select("*").order("course_name");
  if (error) throw new Error(error.message);
  return {
    success: true,
    courses: (data || []).map((row: Record<string, unknown>) => ({
      courseName: String(row.course_name || ""),
      parIndx: String(row.par_indx || ""),
      courseURL: String(row.course_url || ""),
      courseMaploc: String(row.course_maploc || ""),
      clubName: String(row.club_name || ""),
      courseImage: String(row.course_image || ""),
    })),
  };
}

async function getEditorNotesRows(sb: ReturnType<typeof createClient>) {
  const { data, error } = await sb
    .from("societies")
    .select("captains_notes")
    .eq("society_id", SOCIETY_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const text = String(data?.captains_notes || "").trim();
  if (!text) return { success: true, rows: [] as string[][] };
  const chunks = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const rows = chunks.length > 0 ? chunks.map((c) => [c]) : [[text]];
  return { success: true, rows };
}

async function getCourseDefsObject(sb: ReturnType<typeof createClient>, args: Record<string, unknown> = {}) {
  const ctx = await seasonContext(sb);
  const season = resolveSeason(args.season, ctx, "current");
  const range = Season.seasonRange(season, ctx.seasonEnd);
  const { data: outings, error: oErr } = await sb
    .from("outings")
    .select("course_name")
    .eq("society_id", SOCIETY_ID)
    .gte("outing_date", range.from)
    .lte("outing_date", range.to);
  if (oErr) throw new Error(oErr.message);
  const outingCourseNorm = new Set(
    (outings || []).map((o: { course_name: string }) => normalizeCourseKey(String(o.course_name || ""))),
  );

  const { data: courses, error: cErr } = await sb.from("courses").select("course_name, par_indx");
  if (cErr) throw new Error(cErr.message);

  const coursesOut: Record<string, { pars: number[]; indexes: number[] }> = {};
  for (const r of courses || []) {
    const row = r as { course_name: string; par_indx: string };
    const keyNorm = normalizeCourseKey(row.course_name);
    if (!outingCourseNorm.has(keyNorm)) continue;
    const { pars, indexes } = parseParIndx(row.par_indx || "");
    coursesOut[row.course_name] = { pars, indexes };
  }
  return { success: true, ...seasonFields(ctx, season), courses: coursesOut };
}

async function getSocietyPlayers(sb: ReturnType<typeof createClient>) {
  const { data, error } = await sb
    .from("players")
    .select("player_id, player_name, handicap, handicap_index, visitor")
    .eq("society_id", SOCIETY_ID)
    .order("player_name");
  if (error) throw new Error(error.message);
  return {
    success: true,
    players: (data || []).map(
      (p: {
        player_id: string;
        player_name: string;
        handicap?: number | null;
        handicap_index?: number | null;
        visitor?: boolean | null;
      }) => ({
        playerId: p.player_id,
        playerName: p.player_name,
        handicap: p.handicap ?? 0,
        handicapIndex: toNum(p.handicap_index, p.handicap ?? 0),
        visitor: p.visitor === true,
      }),
    ),
  };
}

/** Read team rosters for leaderboard team competitions, grouped by outing ID. */
async function getOutingTeams(sb: ReturnType<typeof createClient>) {
  const { data: teams, error } = await sb
    .from("teams")
    .select("team_id, team_name, outing_id")
    .eq("society_id", SOCIETY_ID)
    .order("team_name");
  if (error) throw new Error(error.message);

  const { data: members, error: memberError } = await sb
    .from("team_members")
    .select("outing_id, team_id, player_id")
    .eq("society_id", SOCIETY_ID);
  if (memberError) throw new Error(memberError.message);

  const { data: players, error: playerError } = await sb
    .from("players")
    .select("player_id, player_name")
    .eq("society_id", SOCIETY_ID);
  if (playerError) throw new Error(playerError.message);

  const playerNames: Record<string, string> = {};
  (players || []).forEach((player: { player_id: string; player_name: string }) => {
    playerNames[player.player_id] = player.player_name;
  });

  const membersByTeam: Record<string, string[]> = {};
  (members || []).forEach((member: { outing_id: string; team_id: string; player_id: string }) => {
    const key = `${member.outing_id}|${member.team_id}`;
    if (!membersByTeam[key]) membersByTeam[key] = [];
    membersByTeam[key].push(member.player_id);
  });

  const teamsByOuting: Record<string, Array<Record<string, unknown>>> = {};
  (teams || []).forEach((row: { team_id: string; team_name: string; outing_id: string }) => {
    const outingId = String(row.outing_id || "");
    if (!outingId) return;
    const playerIds = membersByTeam[`${outingId}|${row.team_id}`] || [];
    if (!teamsByOuting[outingId]) teamsByOuting[outingId] = [];
    teamsByOuting[outingId].push({
      teamId: row.team_id,
      teamName: row.team_name,
      playerIds,
      playerNames: playerIds.map((playerId) => playerNames[playerId] || playerId),
    });
  });

  return { success: true, teamsByOuting };
}

type OutingRow = {
  outing_id: string;
  outing_date: string;
  outing_time: string;
  course_name: string;
  comps: string;
};

async function outingWithCourse(sb: ReturnType<typeof createClient>, o: OutingRow) {
  const { data: courseRow, error: cErr } = await sb
    .from("courses")
    .select("course_name, course_url, course_maploc, club_name, course_image")
    .eq("course_name", o.course_name)
    .maybeSingle();
  if (cErr) throw new Error(cErr.message);
  const c = courseRow as {
    course_name: string;
    course_url: string;
    course_maploc: string;
    club_name: string;
    course_image: string;
  } | null;

  return {
    outingId: o.outing_id,
    date: toDateString(o.outing_date),
    time: o.outing_time || "",
    courseName: o.course_name || "",
    comps: o.comps || "",
    clubName: c?.club_name || "",
    courseUrl: c?.course_url || "",
    courseMaploc: c?.course_maploc || "",
    courseImage: c?.course_image || "",
  };
}

/**
 * Next outing (today or later) and the most recent outing before today.
 * The home page and the scorecard fall back to `lastOuting` once the season's outings are over.
 */
async function getNextOuting(sb: ReturnType<typeof createClient>) {
  const today = new Date().toISOString().slice(0, 10);
  const ctx = await seasonContext(sb);
  const range = Season.seasonRange(ctx.current, ctx.seasonEnd);
  const cols = "outing_id, outing_date, outing_time, course_name, comps";
  const [nextRes, lastRes] = await Promise.all([
    sb.from("outings").select(cols)
      .eq("society_id", SOCIETY_ID)
      .gte("outing_date", today)
      .order("outing_date", { ascending: true })
      .order("outing_time", { ascending: true })
      .order("outing_id", { ascending: true })
      .limit(1),
    sb.from("outings").select(cols)
      .eq("society_id", SOCIETY_ID)
      .lt("outing_date", today)
      .gte("outing_date", range.from)
      .order("outing_date", { ascending: false })
      .order("outing_time", { ascending: false })
      .order("outing_id", { ascending: false })
      .limit(1),
  ]);
  if (nextRes.error) throw new Error(nextRes.error.message);
  if (lastRes.error) throw new Error(lastRes.error.message);
  const next = nextRes.data?.[0] as OutingRow | undefined;
  const last = lastRes.data?.[0] as OutingRow | undefined;

  return {
    success: true,
    ...seasonFields(ctx, ctx.current),
    outing: next ? await outingWithCourse(sb, next) : null,
    lastOuting: last ? await outingWithCourse(sb, last) : null,
  };
}

function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for") || "";
  const first = fwd.split(",")[0].trim();
  return first || req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || "unknown";
}

function assertGalleryRateLimit(ip: string): void {
  const now = Date.now();
  const hits = (galleryUploadHits.get(ip) || []).filter((t) => now - t < GALLERY_RATE_WINDOW_MS);
  if (hits.length >= GALLERY_RATE_MAX) {
    throw new ClientError("Too many uploads. Please try again later.");
  }
  hits.push(now);
  galleryUploadHits.set(ip, hits);
}

function looksLikeImageBytes(bytes: Uint8Array, mime: string): boolean {
  if (bytes.byteLength < 12) return false;
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const riff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const webp = riff && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  if (mime === "image/jpeg") return jpeg;
  if (mime === "image/png") return png;
  if (mime === "image/webp") return webp;
  return jpeg || png || webp;
}

async function hashUploaderToken(token: unknown): Promise<string> {
  const t = String(token || "").trim();
  if (t.length < 16) throw new ClientError("Missing upload session");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function mapGalleryRow(row: {
  id?: string;
  public_url?: string;
  uploaded_at?: string;
  byte_size?: number;
}): Record<string, unknown> {
  return {
    id: row.id,
    url: row.public_url,
    uploadedAt: row.uploaded_at,
    byteSize: row.byte_size,
  };
}

async function listGalleryUploads(sb: ReturnType<typeof createClient>) {
  const { data, error } = await sb
    .from("gallery_uploads")
    .select("id, public_url, uploaded_at, byte_size")
    .eq("society_id", SOCIETY_ID)
    .is("archived_at", null)
    .order("uploaded_at", { ascending: false })
    .limit(GALLERY_LIST_LIMIT);
  if (error) throw new Error(error.message);
  return { success: true, photos: (data || []).map(mapGalleryRow) };
}

async function uploadGalleryPhoto(
  sb: ReturnType<typeof createClient>,
  data: Record<string, unknown>,
  req: Request,
) {
  assertGalleryRateLimit(clientIp(req));
  const tokenHash = await hashUploaderToken(data.uploaderToken);
  const imagePayload = decodeImagePayload(data.base64, data.mimeType);
  if (!imagePayload) throw new ClientError("No image supplied");
  const mime = imagePayload.mime.toLowerCase() === "image/jpg" ? "image/jpeg" : imagePayload.mime.toLowerCase();
  if (!GALLERY_ALLOWED_MIMES.has(mime)) {
    throw new ClientError("Only JPEG, PNG, or WebP photos can be uploaded");
  }
  if (imagePayload.bytes.byteLength > GALLERY_MAX_BYTES) {
    throw new ClientError("Photo is too large. Please choose a smaller image.");
  }
  if (!looksLikeImageBytes(imagePayload.bytes, mime)) {
    throw new ClientError("That file does not look like a photo");
  }

  const id = crypto.randomUUID();
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const path = `${SOCIETY_ID}/${id}.${ext}`;
  const { error: upErr } = await sb.storage.from(GALLERY_BUCKET).upload(path, imagePayload.bytes, {
    contentType: mime,
    upsert: false,
    cacheControl: "86400",
  });
  if (upErr) throw new Error(upErr.message);

  const { data: pub } = sb.storage.from(GALLERY_BUCKET).getPublicUrl(path);
  const publicUrl = pub?.publicUrl || "";
  const filename = String(data.originalFilename || "").replace(/[/\\]/g, "").slice(0, 200);

  const { data: row, error: insErr } = await sb
    .from("gallery_uploads")
    .insert({
      society_id: SOCIETY_ID,
      storage_path: path,
      public_url: publicUrl,
      original_filename: filename || null,
      mime_type: mime,
      byte_size: imagePayload.bytes.byteLength,
      uploader_token_hash: tokenHash,
    })
    .select("id, public_url, uploaded_at, byte_size")
    .single();
  if (insErr) {
    await sb.storage.from(GALLERY_BUCKET).remove([path]);
    throw new Error(insErr.message);
  }
  return { success: true, photo: mapGalleryRow(row) };
}

async function deleteGalleryPhoto(sb: ReturnType<typeof createClient>, data: Record<string, unknown>) {
  const id = String(data.id || "").trim();
  if (!id) throw new ClientError("Missing photo");
  const tokenHash = await hashUploaderToken(data.uploaderToken);
  const { data: row, error } = await sb
    .from("gallery_uploads")
    .select("id, storage_path, archived_at, uploader_token_hash")
    .eq("id", id)
    .eq("society_id", SOCIETY_ID)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!row || row.archived_at || row.uploader_token_hash !== tokenHash) {
    throw new ClientError("You can only delete a photo you uploaded in this session");
  }
  const { error: storageErr } = await sb.storage.from(GALLERY_BUCKET).remove([row.storage_path]);
  if (storageErr) console.warn("Failed to delete gallery file:", storageErr.message);
  const { error: delErr } = await sb.from("gallery_uploads").delete().eq("id", id).eq("society_id", SOCIETY_ID);
  if (delErr) throw new Error(delErr.message);
  return { success: true };
}

async function dispatchGet(sb: ReturnType<typeof createClient>, action: string, params: URLSearchParams) {
  const args = Object.fromEntries(params.entries());
  if (action === "getSociety") return await getSociety(sb, args);
  if (action === "getOutings") return await getOutingsList(sb, args);
  if (action === "getCourses") return await getCoursesList(sb);
  if (action === "getEditorNotesRows") return await getEditorNotesRows(sb);
  if (action === "getCourseDefs") return await getCourseDefsObject(sb, args);
  if (action === "getSocietyPlayers") return await getSocietyPlayers(sb);
  if (action === "getOutingTeams") return await getOutingTeams(sb);
  if (action === "getNextOuting") return await getNextOuting(sb);
  if (action === "loadScores") return await loadScores(sb, args);
  if (action === "checkExistingScore") return await checkExistingScore(sb, args);
  if (action === "getHandicapHistory") return await getHandicapHistory(sb, args);
  if (action === "listGalleryUploads") return await listGalleryUploads(sb);
  return { success: false, error: `Unknown action: ${action}` };
}

async function dispatchPost(
  sb: ReturnType<typeof createClient>,
  action: string,
  body: Record<string, unknown>,
  req: Request,
) {
  const data = (body.data as Record<string, unknown>) || body;
  if (Feedback.FEEDBACK_ACTIONS.has(action)) {
    return await Feedback.dispatchFeedback(sb, action, body.sessionToken, data);
  }
  if (action === "saveScore") return await saveScore(sb, data);
  if (action === "deleteScore") return await deleteScore(sb, data);
  if (action === "uploadScoreImage") return await uploadScoreImage(sb, data);
  if (action === "removeScoreImage") return await removeScoreImage(sb, data);
  if (action === "uploadGalleryPhoto") return await uploadGalleryPhoto(sb, data, req);
  if (action === "deleteGalleryPhoto") return await deleteGalleryPhoto(sb, data);
  if (action === "listGalleryUploads") return await listGalleryUploads(sb);
  if (action === "loadScores") return await loadScores(sb, data);
  if (action === "checkExistingScore") return await checkExistingScore(sb, data);
  // Read-only actions (same as GET) — supports POST clients and form-encoded `data` JSON.
  if (action === "getSociety") return await getSociety(sb, data);
  if (action === "getOutings") return await getOutingsList(sb, data);
  if (action === "getCourses") return await getCoursesList(sb);
  if (action === "getEditorNotesRows") return await getEditorNotesRows(sb);
  if (action === "getCourseDefs") return await getCourseDefsObject(sb, data);
  if (action === "getSocietyPlayers") return await getSocietyPlayers(sb);
  if (action === "getOutingTeams") return await getOutingTeams(sb);
  if (action === "getNextOuting") return await getNextOuting(sb);
  if (action === "getHandicapHistory") return await getHandicapHistory(sb, data);
  return { success: false, error: `Unknown action: ${action}` };
}

async function parsePostBody(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    const form = new URLSearchParams(text);
    const dataBlob = form.get("data");
    if (!dataBlob) return {};
    try {
      return JSON.parse(dataBlob);
    } catch {
      return {};
    }
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ success: false, error: "Missing Supabase credentials" }, 500);
  }

  const sb = createClient(supabaseUrl, serviceRoleKey, { db: { schema: "thegolfapp" } });

  try {
    if (req.method === "GET") {
      const url = new URL(req.url);
      const action = url.searchParams.get("action") || "";
      const result = await dispatchGet(sb, action, url.searchParams);
      return jsonResponse(result);
    }
    if (req.method === "POST") {
      const body = await parsePostBody(req);
      const action = String(body.action || "");
      const result = await dispatchPost(sb, action, body, req);
      return jsonResponse(result);
    }
    return jsonResponse({ success: false, error: "Method not allowed" }, 405);
  } catch (err) {
    if (err instanceof ClientError) {
      return jsonResponse({ success: false, error: err.message }, 400);
    }
    if (err instanceof Feedback.ApiError) {
      const payload: Record<string, unknown> = { success: false, error: err.message };
      if (err.status === 401) payload.errorCode = "AUTH_REQUIRED";
      if (err.status === 403) payload.errorCode = "FORBIDDEN";
      if (err.status === 429) payload.errorCode = "RATE_LIMITED";
      return jsonResponse(payload, err.status);
    }
    const message = err instanceof Error ? err.message : String(err);
    return jsonResponse({ success: false, error: message }, 500);
  }
});
