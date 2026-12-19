import React, { useId } from 'react';
import { Search, X } from 'lucide-react';

interface TextareaProps
  extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label: string;
  helperText?: string;
  error?: string;
}

export const Textarea: React.FC<TextareaProps> = ({
  label,
  helperText,
  error,
  className = '',
  id,
  ...props
}) => {
  const generatedId = useId();
  const textareaId = id ?? generatedId;
  const hasError = Boolean(error);

  return (
    <div className="space-y-1.5 w-full">
      <label
        htmlFor={textareaId}
        className="block text-[13px] font-medium text-[#202A36] tracking-[-0.005em]"
      >
        {label}
      </label>
      <textarea
        id={textareaId}
        aria-invalid={hasError}
        aria-describedby={
          error
            ? `${textareaId}-error`
            : helperText
            ? `${textareaId}-helper`
            : undefined
        }
        className={[
          'w-full rounded-xl bg-white text-sm text-[#202A36] placeholder:text-[#5F6B78]/65 p-3.5',
          'border transition-all duration-150 focus:outline-none',
          hasError
            ? 'border-[#9E342D]/50 focus:border-[#9E342D] focus:ring-2 focus:ring-[#9E342D]/15'
            : 'border-[#142238]/14 hover:border-[#142238]/25 focus:border-[#142238] focus:ring-2 focus:ring-[#142238]/10',
          className,
        ].join(' ')}
        {...props}
      />
      {error ? (
        <p
          id={`${textareaId}-error`}
          role="alert"
          className="text-xs text-[#9E342D] font-medium leading-relaxed"
        >
          {error}
        </p>
      ) : (
        helperText && (
          <p
            id={`${textareaId}-helper`}
            className="text-xs text-[#5F6B78] leading-relaxed"
          >
            {helperText}
          </p>
        )
      )}
    </div>
  );
};

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  compact?: boolean;
}

export const Select: React.FC<SelectProps> = ({
  label,
  compact = false,
  className = '',
  id,
  children,
  ...props
}) => {
  const generatedId = useId();
  const selectId = id ?? generatedId;

  const selectElement = (
    <select
      id={selectId}
      className={[
        'w-full bg-white text-[#202A36] border border-[#142238]/14 hover:border-[#142238]/25 focus:border-[#142238] focus:ring-2 focus:ring-[#142238]/10 focus:outline-none transition-all duration-150 cursor-pointer',
        compact
          ? 'h-9 px-3 rounded-lg text-xs font-medium'
          : 'h-11 px-3.5 rounded-xl text-sm',
        className,
      ].join(' ')}
      {...props}
    >
      {children}
    </select>
  );

  if (!label) return selectElement;

  return (
    <div className="space-y-1.5 w-full">
      <label
        htmlFor={selectId}
        className="block text-[13px] font-medium text-[#202A36] tracking-[-0.005em]"
      >
        {label}
      </label>
      {selectElement}
    </div>
  );
};

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel: string;
  className?: string;
}

export const SearchInput: React.FC<SearchInputProps> = ({
  value,
  onChange,
  placeholder = 'Search...',
  ariaLabel,
  className = '',
}) => {
  return (
    <div className={['relative flex items-center w-full', className].join(' ')}>
      <Search
        className="w-3.5 h-3.5 text-[#5F6B78] absolute left-3 pointer-events-none"
        aria-hidden="true"
      />
      <input
        type="search"
        aria-label={ariaLabel}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="w-full h-9 pl-8.5 pr-8 rounded-lg border border-[#142238]/14 bg-[#F7F7F3] focus:bg-white text-xs text-[#202A36] placeholder:text-[#5F6B78]/70 focus:outline-none focus:border-[#142238] focus:ring-2 focus:ring-[#142238]/10 transition-all"
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2 p-1 rounded-md text-[#5F6B78] hover:text-[#142238] cursor-pointer"
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </div>
  );
};
