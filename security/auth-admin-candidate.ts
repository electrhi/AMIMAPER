// REVIEW ONLY: not deployed. Do not enable until legacy account writes,
// mapping lifecycle and session revocation have been secured and tested.
import { createClient } from "npm:@supabase/supabase-js@2";
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
Deno.serve(async (req) => {
  if (Deno.env.get("AMIMAPER_AUTH_ADMIN_ENABLED") !== "true") return json(503, { error: "disabled" });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const allowed = new Set((Deno.env.get("AMIMAPER_AUTH_ADMIN_UUIDS") ?? "").split(",").map(x => x.trim()).filter(x => uuid.test(x)));
  const token = req.headers.get("Authorization")?.match(/^Bearer ([^ ]+)$/i)?.[1];
  if (!url || !key || !allowed.size || !token) return json(403, { error: "forbidden" });
  const admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  try {
    const caller = await admin.auth.getUser(token);
    if (caller.error || !caller.data.user || !allowed.has(caller.data.user.id)) return json(403, { error: "forbidden" });
    // Require MFA assurance for privileged actions; token already verified above.
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (payload.aal !== "aal2") return json(403, { error: "mfa_required" });
    const raw = await req.text();
    if (raw.length > 8192) return json(413, { error: "too_large" });
    const b = JSON.parse(raw);
    if (!b || typeof b !== "object" || Array.isArray(b)) return json(400, { error: "invalid_request" });
    const validPassword = typeof b.password === "string" && b.password.length >= 16 && b.password.length <= 128;
    // Only synthetic, unlinked preview accounts are supported by this candidate.
    // Real account provisioning requires a separate reviewed transaction workflow.
    const validEmail = (v: unknown) => typeof v === "string" && /^amimaper-preview-[a-z0-9-]{1,64}@example\.invalid$/.test(v);
    if (b.action === "create") {
      if (!validEmail(b.email) || !validPassword) return json(400, { error: "invalid_input" });
      const r = await admin.auth.admin.createUser({ email: b.email, password: b.password, email_confirm: true, app_metadata: { amimaper_preview: true } });
      if (r.error) return json(409, { error: "create_failed" });
      return json(201, { id: r.data.user.id });
    }
    if (!["update", "reset_password", "delete"].includes(b.action) || typeof b.id !== "string" || !uuid.test(b.id) || allowed.has(b.id)) return json(400, { error: "invalid_target" });
    const target = await admin.auth.admin.getUserById(b.id);
    if (target.error || !target.data.user || target.data.user.app_metadata.amimaper_preview !== true || !validEmail(target.data.user.email)) return json(403, { error: "invalid_target" });
    if (b.action === "delete") {
      const r = await admin.auth.admin.deleteUser(b.id);
      return json(r.error ? 409 : 200, r.error ? { error: "delete_failed" } : { ok: true });
    }
    if (b.action === "update" && !validEmail(b.email)) return json(400, { error: "invalid_input" });
    if (b.action === "reset_password" && !validPassword) return json(400, { error: "invalid_input" });
    const r = await admin.auth.admin.updateUserById(b.id, b.action === "update" ? { email: b.email, email_confirm: true } : { password: b.password });
    return json(r.error ? 409 : 200, r.error ? { error: "update_failed" } : { ok: true });
  } catch {
    return json(400, { error: "request_failed" });
  }
});
// No legacy table writes, no automatic mapping, no credential logging.
// Before deployment: verify MFA claim handling, request limits, rate limiting,
// audit trail, session revocation, CORS, and concurrency/idempotency.
// Password changes alone do not guarantee immediate access-token invalidation.
