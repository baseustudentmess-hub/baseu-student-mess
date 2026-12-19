import React from 'react';

export type BadgeTone =
  | 'approved'
  | 'pending'
  | 'rejected'
  | 'posted'
  | 'compulsory'
  | 'demo';

interface StatusBadgeProps {
  tone: BadgeTone;
  label: string;
  className?: string;
}

const toneStyles: Record<
  BadgeTone,
  { container: string; dot: string }
> = {
  approved: {
    container: 'bg-[#EEF4EF] text-[#245235] border-[#9DBBA5]/55',
    dot: 'bg-[#467E59]',
  },
  pending: {
    container: 'bg-[#F9F3E6] text-[#6F5524] border-[#C8AD7F]/55',
    dot: 'bg-[#B38E4D]',
  },
  rejected: {
    container: 'bg-[#FDF2F1] text-[#9E342D] border-[#9E342D]/20',
    dot: 'bg-[#9E342D]',
  },
  posted: {
    container: 'bg-[#F0F2F5] text-[#34465D] border-[#34465D]/15',
    dot: 'bg-[#34465D]',
  },
  compulsory: {
    container: 'bg-[#142238]/[0.05] text-[#142238] border-[#142238]/15',
    dot: 'bg-[#142238]',
  },
  demo: {
    container: 'bg-[#F9F3E6]/75 text-[#6F5524] border-[#C8AD7F]/45',
    dot: 'bg-[#C8AD7F]',
  },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  tone,
  label,
  className = '',
}) => {
  const style = toneStyles[tone];

  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border tracking-[0.01em] whitespace-nowrap',
        style.container,
        className,
      ].join(' ')}
    >
      <span
        className={['w-1.5 h-1.5 rounded-full shrink-0', style.dot].join(' ')}
        aria-hidden="true"
      />
      {label}
    </span>
  );
};
