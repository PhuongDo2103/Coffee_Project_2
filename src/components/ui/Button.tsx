'use client';

import React from 'react';
import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import { Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center whitespace-nowrap font-medium transition-[color,background-color,border-color,transform,opacity] duration-150 ease-out active:scale-[0.98] disabled:active:scale-100 cursor-pointer disabled:cursor-not-allowed select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#315C48]',
  {
    variants: {
      variant: {
        primary:
          'bg-[#315C48] text-white hover:bg-[#274A39] active:bg-[#1E3B2D] border border-transparent disabled:bg-[#315C48]/50',
        secondary:
          'bg-white text-[#252B28] border border-[#DCE1DD] hover:bg-[#F5F6F3] active:bg-[#EBEEEA] disabled:text-[#9CA39F]',
        subtle:
          'bg-[#E9F0EA] text-[#274A39] border border-[#D4E3D7] hover:bg-[#DCE8DE] active:bg-[#CFE0D2] disabled:opacity-50',
        ghost:
          'bg-transparent text-[#4D5651] border border-transparent hover:bg-[#F0F2EF] active:bg-[#E5E8E5] disabled:opacity-50',
        danger:
          'bg-[#C93B3B] text-white hover:bg-[#AE2E2E] active:bg-[#932424] border border-transparent disabled:bg-[#C93B3B]/50',
        'danger-outline':
          'bg-white text-[#B83232] border border-[#F0C8C8] hover:bg-[#FDF2F2] active:bg-[#FCE4E4] disabled:opacity-50',
      },
      size: {
        sm: 'h-9 px-3 text-xs rounded-md gap-1.5',
        md: 'h-10 px-4 text-sm rounded-md gap-2',
        lg: 'h-11 px-5 text-sm font-semibold rounded-lg gap-2',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  }
);

export type ButtonVariant = NonNullable<VariantProps<typeof buttonVariants>['variant']>;
export type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
  loading?: boolean;
  leftIcon?: React.ReactNode;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      asChild = false,
      loading = false,
      disabled,
      leftIcon,
      children,
      type = 'button',
      ...props
    },
    ref
  ) => {
    if (asChild) {
      return (
        <Slot
          ref={ref}
          className={cn(buttonVariants({ variant, size }), className)}
          {...props}
        >
          {children}
        </Slot>
      );
    }

    return (
      <button
        ref={ref}
        type={type}
        disabled={disabled || loading}
        className={cn(buttonVariants({ variant, size }), className)}
        {...props}
      >
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin shrink-0" aria-hidden="true" />
        ) : leftIcon ? (
          <span className="shrink-0 flex items-center">{leftIcon}</span>
        ) : null}
        {children}
      </button>
    );
  }
);

Button.displayName = 'Button';
