import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold transition-colors",
  {
    variants: {
      variant: {
        default: "bg-[#4F7A5F] text-white",
        secondary: "bg-[#EFECE4] text-[#55645A]",
        destructive: "bg-red-100 text-red-800",
        outline: "border border-[#E6E1D6] text-[#55645A]",
        warning: "bg-yellow-100 text-yellow-800",
        success: "bg-green-100 text-green-800",
        info: "bg-blue-100 text-blue-800",
        ghost: "bg-gray-100 text-gray-600",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
