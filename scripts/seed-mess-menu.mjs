/**
 * Official BASEU Student-Run Mess Menu Seeder (`Mess Menu 2.pdf` -> `mess_menus` + `mess_menu_entries`)
 *
 * Usage (PowerShell):
 *   $env:SUPABASE_URL="https://ldwdjfoxpdpljadrgfbi.supabase.co"
 *   $env:SUPABASE_SERVICE_ROLE_KEY="<your-service-role-key>"
 *   node scripts/seed-mess-menu.mjs --dry-run
 *   node scripts/seed-mess-menu.mjs --publish --start-date=2026-12-07
 */

import { createClient } from '@supabase/supabase-js';

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry-run');
const shouldPublish = args.includes('--publish');
const startArg = args.find((a) => a.startsWith('--start-date='));

function getCurrentIstMonday() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const y = Number(parts.find((p) => p.type === 'year')?.value);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const d = Number(parts.find((p) => p.type === 'day')?.value);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const diff = dt.getUTCDay() === 0 ? -6 : 1 - dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

function snapToMonday(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const diff = dt.getUTCDay() === 0 ? -6 : 1 - dt.getUTCDay();
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

const FOOTER_NOTE = 'Subject to changes across the entire menu.';

const BREAKFAST_W1_W3 = {
  Monday: ['Idli', 'Vada', 'Sambar', 'Chutney', 'Milk or coffee'],
  Tuesday: ['Puliyogare', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Wednesday: ['Plain dosa', 'Aloo palya', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Thursday: ['Vegetable poha', 'Bread butter/jam', 'Seasonal fruit', 'Milk or coffee'],
  Friday: ['Vegetable uthappam (carrot and onion)', 'Sambar', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Saturday: ['Idli', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Sunday: ['Masala dosa', 'Chutney', 'Boiled egg', 'Milk or coffee'],
};

const BREAKFAST_W2_W4 = {
  Monday: ['Idli', 'Vada', 'Sambar', 'Chutney', 'Milk or coffee'],
  Tuesday: ['Rava idli', 'Chutney', 'Sambar', 'Seasonal fruit', 'Milk or coffee'],
  Wednesday: ['Ragi dosa', 'Tomato gojju', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Thursday: ['Lemon rice', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Friday: ['Set dosa', 'Vegetable sagu', 'Chutney', 'Boiled egg or banana', 'Seasonal fruit', 'Milk or coffee'],
  Saturday: ['Vegetable poha', 'Chutney', 'Boiled egg or banana', 'Seasonal fruit', 'Milk or coffee'],
  Sunday: ['Boiled egg', 'Masala dosa', 'Chutney', 'Milk or coffee'],
};

const LUNCH = {
  Monday: ['Poori', 'Channa masala', 'Rice', 'Mixed-vegetable sambar', 'Curd', 'Pickle', 'Salad', 'Semiya / moong-dal kheer'],
  Tuesday: ['Methi chapathi', 'Beetroot palya', 'Jeera rice', 'Kadai soyabean', 'Raita', 'Salad', 'Papad'],
  Wednesday: ['Chapathi', 'Chicken Curry / Kadai chicken (NON VEG)', 'Kadai paneer / paneer-capsicum masala (VEG)', 'Rice', 'Yellow dal', 'Kosambari', 'Roasted / fried papad', 'Curd'],
  Thursday: ['Paratha', 'Dal makhani', 'Rasam', 'White rice', 'Curd / masala buttermilk', 'Salad', 'Papad'],
  Friday: ['Paratha', 'Rajma curry', 'White rice', 'Rasam', 'Papad', 'Salad', 'Curd'],
  Saturday: ['Chapathi', 'Cauliflower-peas dry masala', 'Rice', 'Drumstick sambar', 'Curd', 'Papad'],
  Sunday: ['Chapathi', 'White rice', 'Paneer-peas curry', 'Dal', 'Raita', 'Papad', 'Salad'],
};

const DINNER = {
  Monday: ['Chapathi', 'Mixed-vegetable curry (cauliflower, carrot, peas, capsicum, beans)', 'Rice', 'Dal palak', 'Masala buttermilk', 'Salad', 'Papad'],
  Tuesday: ['Chapathi', 'Aloo jeera', 'Rice', 'Radish sambar', 'Curd', 'Salad', 'Papad'],
  Wednesday: ['Chapathi', 'Egg curry / kala-chana masala', 'Rice', 'Tomato rasam', 'Buttermilk / masala buttermilk', 'Salad', 'Papad'],
  Thursday: ['Chapathi', 'Cauliflower-carrot-beans sabzi', 'Rice', 'Tomato dal', 'Amaranth greens palya', 'Curd', 'Papad'],
  Friday: ['Fried rice', 'Chilli chicken', 'Chilli Paneer', 'Raita / curd / buttermilk (any one)', 'Salad'],
  Saturday: ['Chapathi', 'Ridge gourd Sambar', 'Seasonal palya', 'Rice', 'Curd', 'Salad'],
  Sunday: ['Chapathi', 'Beans-carrot palya', 'Rice', 'Madras rasam', 'Buttermilk / masala buttermilk', 'Salad', 'Roasted / fried papad'],
};

const SNACKS = {
  Monday: ['Pav bhaji (more vegetables, less potato)', 'Tea'],
  Tuesday: ['Vegetable pasta (tomato, carrot, capsicum)', 'Tea'],
  Wednesday: ['Vegetable cutlet with ketchup', 'Tea'],
  Thursday: ['Vegetable noodles', 'Tea'],
  Friday: ['Bhel puri (cucumber and carrot)', 'Tea'],
  Saturday: ['Vada pav', 'Tea'],
  Sunday: ['Samosa', 'Tea'],
};

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const effectiveFrom = startArg ? snapToMonday(startArg.split('=')[1]) : getCurrentIstMonday();

if (isDryRun) {
  let slotCount = 0;
  let itemCount = 0;
  for (const day of DAYS) {
    slotCount += 5;
    itemCount +=
      BREAKFAST_W1_W3[day].length +
      BREAKFAST_W2_W4[day].length +
      LUNCH[day].length +
      SNACKS[day].length +
      DINNER[day].length;
  }
  console.log(`Title: BASEU Student-Run Mess — Official Menu`);
  console.log(`Effective From (Monday): ${effectiveFrom}`);
  console.log(`Slots: ${slotCount} (Breakfast W1&3 + Breakfast W2&4 + Common Lunch/Snacks/Dinner), Total Items: ${itemCount}`);
  process.exit(0);
}

const supabaseUrl = process.env.SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) {
  console.error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY environment variables first.');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});

const { data: adminProfile, error: adminErr } = await supabase
  .from('profiles')
  .select('id')
  .eq('role', 'admin')
  .eq('account_status', 'active')
  .limit(1)
  .single();

if (adminErr || !adminProfile) {
  console.error('No active admin profile found:', adminErr?.message);
  process.exit(1);
}

const { error: checkErr } = await supabase.from('mess_menus').select('id').limit(1);
if (checkErr) {
  console.error('mess_menus table missing (apply migration 202612130007 first):', checkErr.message);
  process.exit(2);
}

const { data: menuRow, error: menuErr } = await supabase
  .from('mess_menus')
  .insert({
    title: 'BASEU Student-Run Mess — Official Menu',
    effective_from: effectiveFrom,
    status: shouldPublish ? 'published' : 'draft',
    version_number: 1,
    footer_note: FOOTER_NOTE,
    published_at: shouldPublish ? new Date().toISOString() : null,
    published_by: shouldPublish ? adminProfile.id : null,
    created_by: adminProfile.id,
    updated_by: adminProfile.id,
  })
  .select('id')
  .single();

if (menuErr || !menuRow) {
  console.error('Failed creating menu header:', menuErr?.message);
  process.exit(1);
}

const entries = [];
for (let i = 0; i < DAYS.length; i++) {
  const dayName = DAYS[i];
  const dow = i + 1;
  entries.push(
    {
      menu_id: menuRow.id,
      day_of_week: dow,
      day_name: dayName,
      meal_category: 'breakfast',
      schedule_variant: 'week_1_3',
      items: BREAKFAST_W1_W3[dayName],
      notes: 'Week 1 & 3 Breakfast Schedule',
      updated_by: adminProfile.id,
    },
    {
      menu_id: menuRow.id,
      day_of_week: dow,
      day_name: dayName,
      meal_category: 'breakfast',
      schedule_variant: 'week_2_4',
      items: BREAKFAST_W2_W4[dayName],
      notes: 'Week 2 & 4 Breakfast Schedule',
      updated_by: adminProfile.id,
    },
    {
      menu_id: menuRow.id,
      day_of_week: dow,
      day_name: dayName,
      meal_category: 'lunch',
      schedule_variant: 'common',
      items: LUNCH[dayName],
      notes: null,
      updated_by: adminProfile.id,
    },
    {
      menu_id: menuRow.id,
      day_of_week: dow,
      day_name: dayName,
      meal_category: 'evening_snacks',
      schedule_variant: 'common',
      items: SNACKS[dayName],
      notes: FOOTER_NOTE,
      updated_by: adminProfile.id,
    },
    {
      menu_id: menuRow.id,
      day_of_week: dow,
      day_name: dayName,
      meal_category: 'dinner',
      schedule_variant: 'common',
      items: DINNER[dayName],
      notes: FOOTER_NOTE,
      updated_by: adminProfile.id,
    }
  );
}

const { error: entriesErr } = await supabase.from('mess_menu_entries').insert(entries);
if (entriesErr) {
  console.error('Failed inserting menu entries:', entriesErr.message);
  process.exit(1);
}

await supabase.from('mess_menu_audit_logs').insert({
  menu_id: menuRow.id,
  acting_admin_id: adminProfile.id,
  action: shouldPublish ? 'seed_and_publish' : 'seed_draft',
  summary: `Seeded BASEU Student-Run Mess — Official Menu (${entries.length} schedule entries)`,
  metadata: { effective_from: effectiveFrom, published: shouldPublish },
});

console.log(`Seeded BASEU Student-Run Mess — Official Menu (${entries.length} entries, status=${shouldPublish ? 'published' : 'draft'}).`);
