import { forwardRef, memo, type HTMLAttributes, type ReactNode } from 'react';
import { cn } from '../../utils';

/* -------------------------------------------------------------------------- */
/*  Card (compound component pattern)                                         */
/*                                                                            */
/*  Usage:                                                                    */
/*    <Card>                                                                  */
/*      <CardHeader>                                                          */
/*        <CardTitle>Title</CardTitle>                                        */
/*        <CardDescription>Subtitle</CardDescription>                         */
/*      </CardHeader>                                                         */
/*      <CardContent>Body</CardContent>                                       */
/*      <CardFooter>Actions</CardFooter>                                      */
/*    </Card>                                                                 */
/* -------------------------------------------------------------------------- */

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  className?: string;
}

export const Card = memo(
  forwardRef<HTMLDivElement, CardProps>(({ className, children, ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        'rounded-lg border border-neutral-200 bg-white shadow-sm',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  )),
);
Card.displayName = 'Card';

/* -- CardHeader ------------------------------------------------------------ */

export interface CardHeaderProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  className?: string;
}

export const CardHeader = memo(
  forwardRef<HTMLDivElement, CardHeaderProps>(({ className, children, ...props }, ref) => (
    <div
      ref={ref}
      className={cn('flex flex-col gap-1.5 p-6', className)}
      {...props}
    >
      {children}
    </div>
  )),
);
CardHeader.displayName = 'CardHeader';

/* -- CardTitle ------------------------------------------------------------- */

export interface CardTitleProps extends HTMLAttributes<HTMLHeadingElement> {
  children: ReactNode;
  className?: string;
}

export const CardTitle = memo(
  forwardRef<HTMLHeadingElement, CardTitleProps>(({ className, children, ...props }, ref) => (
    <h3
      ref={ref}
      className={cn('text-lg font-semibold leading-tight text-neutral-900', className)}
      {...props}
    >
      {children}
    </h3>
  )),
);
CardTitle.displayName = 'CardTitle';

/* -- CardDescription ------------------------------------------------------- */

export interface CardDescriptionProps extends HTMLAttributes<HTMLParagraphElement> {
  children: ReactNode;
  className?: string;
}

export const CardDescription = memo(
  forwardRef<HTMLParagraphElement, CardDescriptionProps>(
    ({ className, children, ...props }, ref) => (
      <p
        ref={ref}
        className={cn('text-sm text-neutral-500', className)}
        {...props}
      >
        {children}
      </p>
    ),
  ),
);
CardDescription.displayName = 'CardDescription';

/* -- CardContent ----------------------------------------------------------- */

export interface CardContentProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  className?: string;
}

export const CardContent = memo(
  forwardRef<HTMLDivElement, CardContentProps>(({ className, children, ...props }, ref) => (
    <div ref={ref} className={cn('p-6 pt-0', className)} {...props}>
      {children}
    </div>
  )),
);
CardContent.displayName = 'CardContent';

/* -- CardFooter ------------------------------------------------------------ */

export interface CardFooterProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  className?: string;
}

export const CardFooter = memo(
  forwardRef<HTMLDivElement, CardFooterProps>(({ className, children, ...props }, ref) => (
    <div
      ref={ref}
      className={cn('flex items-center p-6 pt-0', className)}
      {...props}
    >
      {children}
    </div>
  )),
);
CardFooter.displayName = 'CardFooter';
