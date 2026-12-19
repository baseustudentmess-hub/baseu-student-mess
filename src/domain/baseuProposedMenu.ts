import type { MealCategory } from '../types/portal';

export type WeekDayName =
  | 'Monday'
  | 'Tuesday'
  | 'Wednesday'
  | 'Thursday'
  | 'Friday'
  | 'Saturday'
  | 'Sunday';

export const BASEU_MENU_FOOTER_NOTE =
  'Subject to changes across the entire menu.';

export interface BaseuDayMeals {
  dayName: WeekDayName;
  dayOfWeek: number; // 1 = Monday ... 7 = Sunday
  meals: Record<
    MealCategory,
    {
      items: string[];
      notes?: string;
    }
  >;
}

const BREAKFAST_WEEKS_1_AND_3: Record<WeekDayName, string[]> = {
  Monday: ['Idli', 'Vada', 'Sambar', 'Chutney', 'Milk or coffee'],
  Tuesday: ['Puliyogare', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Wednesday: [
    'Plain dosa',
    'Aloo palya',
    'Chutney',
    'Seasonal fruit',
    'Milk or coffee',
  ],
  Thursday: [
    'Vegetable poha',
    'Bread butter/jam',
    'Seasonal fruit',
    'Milk or coffee',
  ],
  Friday: [
    'Vegetable uthappam (carrot and onion)',
    'Sambar',
    'Chutney',
    'Seasonal fruit',
    'Milk or coffee',
  ],
  Saturday: ['Idli', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Sunday: ['Masala dosa', 'Chutney', 'Boiled egg', 'Milk or coffee'],
};

const BREAKFAST_WEEKS_2_AND_4: Record<WeekDayName, string[]> = {
  Monday: ['Idli', 'Vada', 'Sambar', 'Chutney', 'Milk or coffee'],
  Tuesday: [
    'Rava idli',
    'Chutney',
    'Sambar',
    'Seasonal fruit',
    'Milk or coffee',
  ],
  Wednesday: [
    'Ragi dosa',
    'Tomato gojju',
    'Chutney',
    'Seasonal fruit',
    'Milk or coffee',
  ],
  Thursday: ['Lemon rice', 'Chutney', 'Seasonal fruit', 'Milk or coffee'],
  Friday: [
    'Set dosa',
    'Vegetable sagu',
    'Chutney',
    'Boiled egg or banana',
    'Seasonal fruit',
    'Milk or coffee',
  ],
  Saturday: [
    'Vegetable poha',
    'Chutney',
    'Boiled egg or banana',
    'Seasonal fruit',
    'Milk or coffee',
  ],
  Sunday: ['Boiled egg', 'Masala dosa', 'Chutney', 'Milk or coffee'],
};

const LUNCH_ALL_WEEKS: Record<WeekDayName, string[]> = {
  Monday: [
    'Poori',
    'Channa masala',
    'Rice',
    'Mixed-vegetable sambar',
    'Curd',
    'Pickle',
    'Salad',
    'Semiya / moong-dal kheer',
  ],
  Tuesday: [
    'Methi chapathi',
    'Beetroot palya',
    'Jeera rice',
    'Kadai soyabean',
    'Raita',
    'Salad',
    'Papad',
  ],
  Wednesday: [
    'Chapathi',
    'Chicken Curry / Kadai chicken (NON VEG)',
    'Kadai paneer / paneer-capsicum masala (VEG)',
    'Rice',
    'Yellow dal',
    'Kosambari',
    'Roasted / fried papad',
    'Curd',
  ],
  Thursday: [
    'Paratha',
    'Dal makhani',
    'Rasam',
    'White rice',
    'Curd / masala buttermilk',
    'Salad',
    'Papad',
  ],
  Friday: [
    'Paratha',
    'Rajma curry',
    'White rice',
    'Rasam',
    'Papad',
    'Salad',
    'Curd',
  ],
  Saturday: [
    'Chapathi',
    'Cauliflower-peas dry masala',
    'Rice',
    'Drumstick sambar',
    'Curd',
    'Papad',
  ],
  Sunday: [
    'Chapathi',
    'White rice',
    'Paneer-peas curry',
    'Dal',
    'Raita',
    'Papad',
    'Salad',
  ],
};

const DINNER_ALL_WEEKS: Record<WeekDayName, string[]> = {
  Monday: [
    'Chapathi',
    'Mixed-vegetable curry (cauliflower, carrot, peas, capsicum, beans)',
    'Rice',
    'Dal palak',
    'Masala buttermilk',
    'Salad',
    'Papad',
  ],
  Tuesday: [
    'Chapathi',
    'Aloo jeera',
    'Rice',
    'Radish sambar',
    'Curd',
    'Salad',
    'Papad',
  ],
  Wednesday: [
    'Chapathi',
    'Egg curry / kala-chana masala',
    'Rice',
    'Tomato rasam',
    'Buttermilk / masala buttermilk',
    'Salad',
    'Papad',
  ],
  Thursday: [
    'Chapathi',
    'Cauliflower-carrot-beans sabzi',
    'Rice',
    'Tomato dal',
    'Amaranth greens palya',
    'Curd',
    'Papad',
  ],
  Friday: [
    'Fried rice',
    'Chilli chicken',
    'Chilli Paneer',
    'Raita / curd / buttermilk (any one)',
    'Salad',
  ],
  Saturday: [
    'Chapathi',
    'Ridge gourd Sambar',
    'Seasonal palya',
    'Rice',
    'Curd',
    'Salad',
  ],
  Sunday: [
    'Chapathi',
    'Beans-carrot palya',
    'Rice',
    'Madras rasam',
    'Buttermilk / masala buttermilk',
    'Salad',
    'Roasted / fried papad',
  ],
};

const EVENING_SNACKS_ALL_WEEKS: Record<WeekDayName, string[]> = {
  Monday: ['Pav bhaji (more vegetables, less potato)', 'Tea'],
  Tuesday: ['Vegetable pasta (tomato, carrot, capsicum)', 'Tea'],
  Wednesday: ['Vegetable cutlet with ketchup', 'Tea'],
  Thursday: ['Vegetable noodles', 'Tea'],
  Friday: ['Bhel puri (cucumber and carrot)', 'Tea'],
  Saturday: ['Vada pav', 'Tea'],
  Sunday: ['Samosa', 'Tea'],
};

const ORDERED_DAYS: { dayName: WeekDayName; dayOfWeek: number }[] = [
  { dayName: 'Monday', dayOfWeek: 1 },
  { dayName: 'Tuesday', dayOfWeek: 2 },
  { dayName: 'Wednesday', dayOfWeek: 3 },
  { dayName: 'Thursday', dayOfWeek: 4 },
  { dayName: 'Friday', dayOfWeek: 5 },
  { dayName: 'Saturday', dayOfWeek: 6 },
  { dayName: 'Sunday', dayOfWeek: 7 },
];

export function buildBaseuWeekDays(weekNumber: 1 | 2 | 3 | 4): BaseuDayMeals[] {
  const breakfastSource =
    weekNumber === 1 || weekNumber === 3
      ? BREAKFAST_WEEKS_1_AND_3
      : BREAKFAST_WEEKS_2_AND_4;

  return ORDERED_DAYS.map(({ dayName, dayOfWeek }) => ({
    dayName,
    dayOfWeek,
    meals: {
      breakfast: {
        items: [...breakfastSource[dayName]],
        notes:
          weekNumber === 1 || weekNumber === 3
            ? 'Week 1 & 3 Breakfast Cycle'
            : 'Week 2 & 4 Breakfast Cycle',
      },
      lunch: {
        items: [...LUNCH_ALL_WEEKS[dayName]],
      },
      evening_snacks: {
        items: [...EVENING_SNACKS_ALL_WEEKS[dayName]],
        notes: BASEU_MENU_FOOTER_NOTE,
      },
      dinner: {
        items: [...DINNER_ALL_WEEKS[dayName]],
        notes: BASEU_MENU_FOOTER_NOTE,
      },
    },
  }));
}

export const BASEU_4_WEEK_CYCLE: {
  weekNumber: 1 | 2 | 3 | 4;
  label: string;
  days: BaseuDayMeals[];
}[] = [
  {
    weekNumber: 1,
    label: 'BASEU Mess Menu — Week 1 (Weeks 1 & 3 Cycle)',
    days: buildBaseuWeekDays(1),
  },
  {
    weekNumber: 2,
    label: 'BASEU Mess Menu — Week 2 (Weeks 2 & 4 Cycle)',
    days: buildBaseuWeekDays(2),
  },
  {
    weekNumber: 3,
    label: 'BASEU Mess Menu — Week 3 (Weeks 1 & 3 Cycle)',
    days: buildBaseuWeekDays(3),
  },
  {
    weekNumber: 4,
    label: 'BASEU Mess Menu — Week 4 (Weeks 2 & 4 Cycle)',
    days: buildBaseuWeekDays(4),
  },
];
