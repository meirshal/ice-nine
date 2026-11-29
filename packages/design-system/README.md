# design-system

Shared React UI component library built with Radix UI primitives, Tailwind CSS, and Storybook 8.

## Development

```bash
# Start Storybook (port 6006)
pnpm storybook

# Build the library
pnpm build

# Run component tests
pnpm test
```

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm storybook` | Start Storybook dev server (port 6006) |
| `pnpm build-storybook` | Build static Storybook |
| `pnpm build` | Compile TypeScript (`tsc --build`) |
| `pnpm test` | Run Jest tests |
| `pnpm test:watch` | Tests in watch mode |
| `pnpm type-check` | TypeScript checking |

## Adding a Component

1. Create directory: `src/components/MyComponent/`
2. Create files:
   - `MyComponent.tsx` — Component implementation
   - `MyComponent.stories.tsx` — Storybook stories
   - `index.ts` — Barrel export
3. Export from `src/index.tsx`:
   ```typescript
   export { MyComponent } from './components/MyComponent';
   ```

## Design Principles

- **Presentational only** — No API calls, no business logic, no context providers
- **Prop-driven** — All behavior controlled via props
- **forwardRef** — All components forward refs for composition
- **React.memo** — Applied for rendering optimization
- **className prop** — Every component accepts `className` for extension
- **cn() utility** — Use `cn()` from `src/utils.ts` for conditional class merging (clsx + tailwind-merge)

## Example Component

```typescript
import { forwardRef, memo } from 'react';
import { cn } from '../utils';

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost';
  size?: 'sm' | 'md' | 'lg';
}

export const Button = memo(forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'primary', size = 'md', ...props }, ref) => (
    <button ref={ref} className={cn(baseStyles, variantStyles[variant], sizeStyles[size], className)} {...props} />
  )
));
```

## Consuming in Apps

In your app's `package.json`:
```json
{ "@ice-nine/design-system": "workspace:*" }
```

Then import:
```typescript
import { Button, Input, Card } from '@ice-nine/design-system';
```
