import React, { useId } from 'react';

interface InputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label: string;
  helperText?: string;
  error?: string;
  leftIcon?: React.ReactNode;
  rightElement?: React.ReactNode;
}

export const Input: React.FC<InputProps> = ({
  label,
  helperText,
  error,
  leftIcon,
  rightElement,
  className = '',
  id,
  ...props
}) => {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hasError = Boolean(error);

  return (
    <div className="space-y-1.5 w-full">
      <label
        htmlFor={inputId}
        className="block text-[13px] font-medium text-[#202A36] tracking-[-0.005em]"
      >
        {label}
      </label>

      <div className="relative flex items-center">
        {leftIcon && (
          <span
            className="absolute left-3.5 text-[#5F6B78] pointer-events-none inline-flex"
            aria-hidden="true"
          >
            {leftIcon}
          </span>
        )}

        <input
          id={inputId}
          aria-invalid={hasError}
          aria-describedby={
            error
              ? `${inputId}-error`
              : helperText
              ? `${inputId}-helper`
              : undefined
          }
          className={[
            'w-full h-11 rounded-xl bg-white text-sm text-[#202A36] placeholder:text-[#5F6B78]/65',
            'border transition-all duration-150 focus:outline-none',
            leftIcon ? 'pl-10' : 'pl-3.5',
            rightElement ? 'pr-11' : 'pr-3.5',
            hasError
              ? 'border-[#9E342D]/50 focus:border-[#9E342D] focus:ring-2 focus:ring-[#9E342D]/15'
              : 'border-[#142238]/14 hover:border-[#142238]/25 focus:border-[#142238] focus:ring-2 focus:ring-[#142238]/10',
            className,
          ].join(' ')}
          {...props}
        />

        {rightElement && (
          <div className="absolute right-2.5 flex items-center">
            {rightElement}
          </div>
        )}
      </div>

      {error ? (
        <p
          id={`${inputId}-error`}
          role="alert"
          className="text-xs text-[#9E342D] font-medium leading-relaxed"
        >
          {error}
        </p>
      ) : (
        helperText && (
          <p
            id={`${inputId}-helper`}
            className="text-xs text-[#5F6B78] leading-relaxed"
          >
            {helperText}
          </p>
        )
      )}
    </div>
  );
};
