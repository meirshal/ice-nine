import { forwardRef, memo, type InputHTMLAttributes } from 'react';
import { cn } from '../../utils';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  /** Label text displayed above the input */
  label?: string;
  /** Error message displayed below the input */
  error?: string;
  /** Hint text displayed below the input (hidden when error is present) */
  hint?: string;
  /** Additional CSS classes for the input element */
  className?: string;
  /** Additional CSS classes for the wrapper element */
  wrapperClassName?: string;
}

export const Input = memo(
  forwardRef<HTMLInputElement, InputProps>(
    (
      {
        label,
        error,
        hint,
        className,
        wrapperClassName,
        id,
        disabled = false,
        ...props
      },
      ref,
    ) => {
      const inputId = id ?? (label ? label.toLowerCase().replace(/\s+/g, '-') : undefined);

      return (
        <div className={cn('flex flex-col gap-1.5', wrapperClassName)}>
          {label && (
            <label
              htmlFor={inputId}
              className="text-sm font-medium text-neutral-700"
            >
              {label}
            </label>
          )}
          <input
            ref={ref}
            id={inputId}
            disabled={disabled}
            aria-invalid={!!error}
            aria-describedby={
              error
                ? `${inputId}-error`
                : hint
                  ? `${inputId}-hint`
                  : undefined
            }
            className={cn(
              'w-full rounded border px-3 py-2 text-sm transition-colors',
              'placeholder:text-neutral-400',
              'focus:outline-none focus:ring-2 focus:ring-offset-1',
              'disabled:cursor-not-allowed disabled:opacity-50',
              error
                ? 'border-danger-500 focus:ring-danger-500'
                : 'border-neutral-300 focus:border-primary-500 focus:ring-primary-500',
              className,
            )}
            {...props}
          />
          {error && (
            <p
              id={`${inputId}-error`}
              className="text-sm text-danger-500"
              role="alert"
            >
              {error}
            </p>
          )}
          {!error && hint && (
            <p id={`${inputId}-hint`} className="text-sm text-neutral-500">
              {hint}
            </p>
          )}
        </div>
      );
    },
  ),
);

Input.displayName = 'Input';
