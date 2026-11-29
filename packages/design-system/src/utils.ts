import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

/**
 * Merge class names with Tailwind CSS conflict resolution.
 *
 * Combines `clsx` (conditional classes) with `tailwind-merge` (deduplication
 * of conflicting Tailwind utilities, e.g. `px-2` vs `px-4`).
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
