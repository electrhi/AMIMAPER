import { createClient } from "@supabase/supabase-js";
import { signInWithLegacyIdPreview } from "./auth-login-id.js";

// Deliberately not imported by the production application yet.
// This client must not be used for business data until RLS is ready.
let client;
export const AUTH_PREVIEW = import.meta.env.VITE_AMIMAPER_AUTH_PREVIEW === "true";
export const AUTH_MAP_PREVIEW = import.meta.env.VITE_AMIMAPER_AUTH_MAP_PREVIEW === "true";
export const LEGACY_ID_PREVIEW = import.meta.env.VITE_AMIMAPER_LEGACY_ID_PREVIEW === "true";
export const LOGIN_GATE_PREVIEW = import.meta.env.VITE_AMIMAPER_LOGIN_GATE_PREVIEW === "true";
if (LOGIN_GATE_PREVIEW && (!AUTH_PREVIEW || !AUTH_MAP_PREVIEW)) throw Error("Login gate requires isolated Auth map");
if (LEGACY_ID_PREVIEW && (!AUTH_PREVIEW || !AUTH_MAP_PREVIEW)) throw Error("Legacy ID preview requires isolated Auth map");
if (AUTH_MAP_PREVIEW && (!AUTH_PREVIEW || import.meta.env.VITE_AMIMAPER_WORK_RPC_PREVIEW !== "true")) throw Error("Map preview requires isolated Auth and work RPC previews");
function authClient() {
  if (!AUTH_PREVIEW) {
    throw new Error("Auth preview is disabled");
  }
  const url = new URL(import.meta.env.VITE_SUPABASE_URL);
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("Auth preview requires an isolated local Supabase instance");
  }
  if (!client) {
    client = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_KEY, {
      auth: {
        storageKey: "amimaper-auth-preview-v1",
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false
      }
    });
  }
  return client;
}

export async function signInPreview(email, password) {
  const c = authClient();
  const { data, error } = LEGACY_ID_PREVIEW
    ? await signInWithLegacyIdPreview(c,email,password)
    : await c.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error("Auth login failed");
  return { id: data.user.id };
}

export async function restorePreviewSession() {
  const auth = authClient().auth;
  const { data, error } = await auth.getSession();
  if (error) throw new Error("Session restore failed");
  if (!data.session) return null;
  const verified = await auth.getUser();
  if (verified.error || !verified.data.user) throw new Error("Session verification failed");
  return { id: verified.data.user.id };
}

export async function refreshPreviewSession() {
  const { data, error } = await authClient().auth.refreshSession();
  if (error || !data.session) throw new Error("Session refresh failed");
  return { id: data.user.id };
}

export async function signOutPreview() {
  const { error } = await authClient().auth.signOut({ scope: "local" });
  if (error) throw new Error("Sign out failed");
}

export function subscribePreviewSession(callback) {
  const { data } = authClient().auth.onAuthStateChange((event, session) => {
    // Notification only. Consumers must verify identity via restorePreviewSession
    // outside this callback before granting access.
    callback(event, session ? { id: session.user.id } : null);
  });
  return () => data.subscription.unsubscribe();
}

export async function invokePreviewAdmin(body) {
  if (import.meta.env.VITE_AMIMAPER_AUTH_ADMIN_PREVIEW !== "true") throw new Error("Admin preview disabled");
  const c = authClient();
  const verified = await c.auth.getUser();
  if (verified.error || !verified.data.user) throw new Error("Authentication required");
  const { data, error } = await c.functions.invoke("amimaper-auth-admin-preview", { body });
  if (error || !data) throw new Error("Admin request failed");
  return data;
}

// Isolated work preview only; never return the legacy client.
export function getWorkPreviewClient() {
  if (import.meta.env.VITE_AMIMAPER_WORK_RPC_PREVIEW !== "true") throw new Error("Work preview disabled");
  return authClient();
}
