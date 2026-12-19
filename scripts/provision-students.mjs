/**
 * Bulk Student Provisioning Script for BASE University Mess Portal
 *
 * Reads scripts/students-roster.json (excluded from Git via .gitignore) and:
 *   1. Creates each student in Supabase Auth with their assigned University Email & initial password
 *      (email_confirm: true so they can sign in immediately).
 *   2. Upserts their row in public.profiles with role = 'student', account_status = 'active',
 *      and must_change_password = true (requiring password change at first login).
 *   3. Initializes their current IST month ledger (₹1,700 fixed + ₹3,000 base food wallet)
 *      idempotently via ensure_student_monthly_account.
 *
 * Usage (PowerShell):
 *   $env:SUPABASE_URL="https://ldwdjfoxpdpljadrgfbi.supabase.co"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<your-service-role-key>"
 *   node scripts/provision-students.mjs --dry-run
 *   node scripts/provision-students.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const args = new Set(process.argv.slice(2));
const isDryRun = args.has('--dry-run');
const resetPasswords = args.has('--reset-existing-passwords');

const rosterPath = path.resolve(process.cwd(), 'scripts', 'students-roster.json');
if (!fs.existsSync(rosterPath)) {
  console.error(`Roster file not found at: ${rosterPath}`);
  process.exit(1);
}

const roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
if (!Array.isArray(roster) || roster.length === 0) {
  console.error('Roster JSON is empty or invalid.');
  process.exit(1);
}

console.log(`Loaded ${roster.length} student records from students-roster.json.`);

if (isDryRun) {
  const seenEmails = new Set();
  const seenRolls = new Set();
  for (const item of roster) {
    const email = item.email.trim().toLowerCase();
    const roll = item.registrationNumber.trim().toUpperCase();
    if (seenEmails.has(email)) {
      console.error(`Duplicate email in roster: ${email}`);
      process.exit(1);
    }
    if (seenRolls.has(roll)) {
      console.error(`Duplicate registration number in roster: ${roll}`);
      process.exit(1);
    }
    seenEmails.add(email);
    seenRolls.add(roll);
  }
  console.log('Dry-run validation passed: 0 duplicate emails, 0 duplicate roll numbers.');
  console.log('Sample first record:', {
    name: roster[0].name,
    registrationNumber: roster[0].registrationNumber,
    email: roster[0].email.toLowerCase(),
  });
  process.exit(0);
}

const supabaseUrl =
  process.env.SUPABASE_URL?.trim() || process.env.VITE_SUPABASE_URL?.trim();
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

if (!supabaseUrl || !serviceRoleKey) {
  console.error(
    'Missing SUPABASE_URL (or VITE_SUPABASE_URL) or SUPABASE_SERVICE_ROLE_KEY environment variable.'
  );
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

function getCurrentIstMonth() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  return `${y}-${m}-01`;
}

async function listAllAuthUsersByEmail() {
  const map = new Map();
  let page = 1;
  const perPage = 1000;
  while (true) {
    const { data, error } = await supabase.auth.admin.listUsers({
      page,
      perPage,
    });
    if (error) throw error;
    for (const u of data.users) {
      if (u.email) map.set(u.email.toLowerCase(), u);
    }
    if (data.users.length < perPage) break;
    page += 1;
  }
  return map;
}

const billingMonth = getCurrentIstMonth();
const existingUsers = await listAllAuthUsersByEmail();

let createdCount = 0;
let updatedCount = 0;
let failedCount = 0;

for (const row of roster) {
  const fullName = row.name.trim();
  const rollNo = row.registrationNumber.trim().toUpperCase();
  const email = row.email.trim().toLowerCase();
  const password = row.password;

  try {
    let userId = existingUsers.get(email)?.id;

    if (!userId) {
      const { data: created, error: createErr } =
        await supabase.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
          user_metadata: {
            full_name: fullName,
            student_roll_no: rollNo,
          },
        });
      if (createErr || !created.user) {
        throw new Error(createErr?.message ?? 'Auth createUser failed');
      }
      userId = created.user.id;
      createdCount += 1;
    } else {
      if (resetPasswords) {
        const { error: updAuthErr } = await supabase.auth.admin.updateUserById(
          userId,
          { password, email_confirm: true }
        );
        if (updAuthErr) throw new Error(updAuthErr.message);
      }
      updatedCount += 1;
    }

    const { error: profErr } = await supabase.from('profiles').upsert(
      {
        id: userId,
        full_name: fullName,
        student_roll_no: rollNo,
        university_email: email,
        role: 'student',
        account_status: 'active',
        must_change_password: true,
      },
      { onConflict: 'id' }
    );

    if (profErr) {
      throw new Error(`Profile upsert error: ${profErr.message}`);
    }

    const { error: acctErr } = await supabase.rpc(
      'ensure_student_monthly_account',
      {
        p_student_id: userId,
        p_billing_month: billingMonth,
      }
    );
    if (acctErr) {
      throw new Error(`Monthly account error: ${acctErr.message}`);
    }
  } catch (err) {
    failedCount += 1;
    console.error(
      `FAILED [${rollNo} / ${email}]:`,
      err instanceof Error ? err.message : err
    );
  }
}

console.log(
  `Provisioning complete for ${billingMonth}: created=${createdCount}, existing_synced=${updatedCount}, failed=${failedCount}`
);
if (failedCount > 0) process.exit(1);
