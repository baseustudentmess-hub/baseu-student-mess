import { describe, expect, it } from 'vitest';
import {
  evaluateSupabaseConfig,
  getSupabaseConfigStatus,
} from '../../lib/supabase';
import { normalizeAuthError } from '../../services/authService';
import { normalizeStudentRpcError } from '../../services/studentService';
import { normalizeAdminError } from '../../services/adminService';

describe('Phase 2 backend configuration and error security guards', () => {
  it('accurately detects missing or placeholder Supabase credentials and valid credentials', () => {
    const empty = evaluateSupabaseConfig('', '');
    expect(empty.configured).toBe(false);
    expect(empty.missingKeys).toContain('VITE_SUPABASE_URL');
    expect(empty.missingKeys).toContain('VITE_SUPABASE_ANON_KEY');

    const placeholder = evaluateSupabaseConfig(
      'https://your-project-ref.supabase.co',
      'your-supabase-anon-key'
    );
    expect(placeholder.configured).toBe(false);

    const valid = evaluateSupabaseConfig(
      'https://ldwdjfoxpdpljadrgfbi.supabase.co',
      'sb_publishable_example_key'
    );
    expect(valid.configured).toBe(true);
    expect(valid.missingKeys).toEqual([]);

    // Current workspace .env.local should evaluate as configured
    expect(getSupabaseConfigStatus().configured).toBe(true);
  });

  it('normalizes auth, student RPC, and admin RPC errors without exposing internal SQL details', () => {
    expect(
      normalizeAuthError(new Error('Invalid login credentials'))
    ).toMatch(/Incorrect university email or password/i);

    expect(
      normalizeStudentRpcError(
        new Error('Deadline passed: requests must be submitted before 11:59 PM IST')
      )
    ).toMatch(/11:59 PM IST/i);

    expect(
      normalizeStudentRpcError(new Error('duplicate key value violates unique constraint 23505'))
    ).toMatch(/already submitted/i);

    expect(
      normalizeAdminError(new Error('Unauthorized: 42501'))
    ).toMatch(/administrator permissions/i);

    expect(
      normalizeAdminError(new Error('This request has already been approved'))
    ).toMatch(/already processed/i);
  });
});
