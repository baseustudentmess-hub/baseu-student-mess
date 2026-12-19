export const colors = {
  midnightNavy: '#142238',
  slateBlue: '#34465D',
  warmIvory: '#F7F7F3',
  pureWhite: '#FFFFFF',
  mutedSage: '#9DBBA5',
  champagne: '#C8AD7F',
  primaryText: '#202A36',
  secondaryText: '#5F6B78',
  hairline: 'rgba(20, 34, 56, 0.09)',
  hairlineStrong: 'rgba(20, 34, 56, 0.16)',
  sageTint: '#EEF4EF',
  sageText: '#245235',
  champagneTint: '#F9F3E6',
  champagneText: '#6F5524',
  dangerTint: '#FDF2F1',
  dangerText: '#9E342D',
  dangerBorder: 'rgba(158, 52, 45, 0.18)',
} as const;

export const typography = {
  sans: '"Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  serif: '"Newsreader", Georgia, Cambria, "Times New Roman", serif',
} as const;

export const spacing = {
  sectionGap: '2rem',
  panelPadding: '1.5rem',
  compactPadding: '1rem',
} as const;

export const motionTokens = {
  easeOut: [0.16, 1, 0.3, 1] as const,
  springSnappy: {
    type: 'spring' as const,
    stiffness: 380,
    damping: 32,
    mass: 0.8,
  },
  durationFast: 0.18,
  durationBase: 0.32,
  durationSlow: 0.48,
} as const;
