import React from 'react';
import { motion, type HTMLMotionProps } from 'framer-motion';
import { Loader2 } from 'lucide-react';
import { motionTokens } from '../tokens';

export type ButtonVariant =
  | 'primary'
  | 'secondary'
  | 'ghost'
  | 'approve'
  | 'reject'
  | 'champagne';

export type ButtonSize = 'sm' | 'md' | 'lg';

interface ButtonProps
  extends Omit<HTMLMotionProps<'button'>, 'children' | 'size'> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  fullWidth?: boolean;
  children: React.ReactNode;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-[#142238] text-white border border-[#142238] hover:bg-[#1C2F4C] focus-visible:ring-[#142238]/30 shadow-[0_1px_2px_rgba(20,34,56,0.12)]',
  secondary:
    'bg-white text-[#202A36] border border-[#142238]/15 hover:bg-[#F7F7F3] hover:border-[#142238]/25 focus-visible:ring-[#34465D]/25',
  ghost:
    'bg-transparent text-[#34465D] border border-transparent hover:bg-[#142238]/[0.05] hover:text-[#142238] focus-visible:ring-[#34465D]/20',
  approve:
    'bg-[#EEF4EF] text-[#245235] border border-[#9DBBA5]/60 hover:bg-[#E1EDE4] hover:border-[#7EA488] focus-visible:ring-[#9DBBA5]/40',
  reject:
    'bg-[#FDF2F1] text-[#9E342D] border border-[#9E342D]/20 hover:bg-[#FBE6E4] hover:border-[#9E342D]/35 focus-visible:ring-[#9E342D]/25',
  champagne:
    'bg-[#C8AD7F] text-[#142238] border border-[#C8AD7F] hover:bg-[#BFA16E] focus-visible:ring-[#C8AD7F]/40',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'min-h-[36px] sm:min-h-[32px] px-3 text-xs gap-1.5 rounded-lg',
  md: 'h-10 px-4 text-sm gap-2 rounded-lg',
  lg: 'h-11 px-5 text-sm gap-2 rounded-xl',
};

export const Button: React.FC<ButtonProps> = ({
  variant = 'primary',
  size = 'md',
  loading = false,
  leftIcon,
  rightIcon,
  fullWidth = false,
  disabled,
  className = '',
  children,
  type = 'button',
  ...props
}) => {
  const isDisabled = disabled || loading;

  return (
    <motion.button
      type={type}
      disabled={isDisabled}
      whileTap={isDisabled ? undefined : { scale: 0.985 }}
      transition={{ duration: motionTokens.durationFast, ease: motionTokens.easeOut }}
      className={[
        'inline-flex items-center justify-center font-medium tracking-[-0.01em] transition-colors cursor-pointer',
        'focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[#F7F7F3]',
        'disabled:opacity-55 disabled:cursor-not-allowed select-none whitespace-nowrap',
        variantClasses[variant],
        sizeClasses[size],
        fullWidth ? 'w-full' : '',
        className,
      ].join(' ')}
      {...props}
    >
      {loading ? (
        <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
      ) : (
        leftIcon && <span className="shrink-0 inline-flex">{leftIcon}</span>
      )}
      <span>{children}</span>
      {!loading && rightIcon && (
        <span className="shrink-0 inline-flex">{rightIcon}</span>
      )}
    </motion.button>
  );
};
