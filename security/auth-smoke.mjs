// Run manually with Node.js from repository root. Never put admin keys in VITE_*.
import { createClient } from '@supabase/supabase-js';
import { randomUUID, randomBytes } from 'node:crypto';
const url = process.env.AMIMAPER_TEST_URL;
const adminKey = process.env.AMIMAPER_TEST_SERVICE_KEY;
const publicKey = process.env.AMIMAPER_TEST_PUBLIC_KEY;
if (process.env.AMIMAPER_ALLOW_AUTH_TEST !== 'YES' || !url || !adminKey || !publicKey || adminKey === publicKey) throw new Error('Explicit test approval and distinct keys required');
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname)) throw new Error('Only isolated local Supabase is allowed');
const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const admin = createClient(url, adminKey, options);
const client = createClient(url, publicKey, options);
const email = 'amimaper-smoke-' + randomUUID() + '@example.invalid';
const password = randomBytes(32).toString('base64url') + 'Aa1!';
let id;
function check(condition, step) { if (!condition) throw new Error(step + ' failed'); console.log(step + ': PASS'); }
try {
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  id = created.data?.user?.id;
  check(!created.error && !!id, 'Create synthetic Auth user');
  const wrong = await client.auth.signInWithPassword({ email, password: password + 'wrong' });
  check(!!wrong.error && !wrong.data?.session, 'Reject incorrect password');
  const login = await client.auth.signInWithPassword({ email, password });
  check(!login.error && login.data?.session?.user?.id === id, 'Sign in');
  const current = await client.auth.getUser();
  check(!current.error && current.data?.user?.id === id, 'Validate user on server');
  const refreshed = await client.auth.refreshSession();
  check(!refreshed.error && refreshed.data?.session?.user?.id === id, 'Refresh session');
  const logout = await client.auth.signOut();
  check(!logout.error, 'Sign out');
  const session = await client.auth.getSession();
  check(!session.error && !session.data?.session, 'Clear local session');
} finally {
  if (id) {
    const deleted = await admin.auth.admin.deleteUser(id);
    if (deleted.error) throw new Error('Cleanup failed; remove synthetic Auth user ' + id + ' in dashboard');
    console.log('Synthetic Auth user removed');
  }
}
