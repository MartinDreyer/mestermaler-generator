import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
// SUPABASE_SECRET_KEY (sb_secret_...) is Supabase's replacement for the legacy JWT
// service_role key, which Supabase deprecates in early 2027. The legacy key is still
// accepted as a fallback, e.g. for an older local stack. Either one bypasses RLS, so it
// belongs only in this backend's environment, never in the app or in git.
const secretKey = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !secretKey) {
    throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY must be set (see .env.example). This backend talks to Supabase only with a secret key.");
}

export const supabase = createClient(url, secretKey, {
    auth: { persistSession: false },
});

export const PUZZLES_BUCKET = "puzzles";
