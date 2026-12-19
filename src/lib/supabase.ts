import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
const supabaseAnonKey =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? '';

export function evaluateSupabaseConfig(
  url: string,
  anonKey: string
): {
  configured: boolean;
  missingKeys: string[];
} {
  const cleanUrl = url.trim();
  const cleanKey = anonKey.trim();
  const missingKeys: string[] = [];

  if (!cleanUrl || cleanUrl.includes('your-project-ref')) {
    missingKeys.push('VITE_SUPABASE_URL');
  }
  if (!cleanKey || cleanKey.includes('your-supabase-anon-key')) {
    missingKeys.push('VITE_SUPABASE_ANON_KEY');
  }

  return {
    configured: missingKeys.length === 0,
    missingKeys,
  };
}

export function isSupabaseConfigured(): boolean {
  return evaluateSupabaseConfig(supabaseUrl, supabaseAnonKey).configured;
}

export function getSupabaseConfigStatus(): {
  configured: boolean;
  missingKeys: string[];
} {
  return evaluateSupabaseConfig(supabaseUrl, supabaseAnonKey);
}

let clientInstance: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!clientInstance) {
    clientInstance = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return clientInstance;
}

export function requireSupabase(): SupabaseClient {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error(
      'Supabase backend is not configured. Add VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY to .env.local.'
    );
  }
  return client;
}
