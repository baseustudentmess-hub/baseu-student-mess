import React from 'react';

interface SkeletonProps {
  className?: string;
}

export const Skeleton: React.FC<SkeletonProps> = ({ className = '' }) => {
  return (
    <div
      aria-hidden="true"
      className={[
        'rounded-lg bg-[#142238]/[0.06] animate-pulse',
        className,
      ].join(' ')}
    />
  );
};

export const DashboardSkeleton: React.FC = () => {
  return (
    <div className="space-y-8" aria-label="Loading student dashboard">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-2xl bg-[#142238] p-7 space-y-6">
          <Skeleton className="h-4 w-36 bg-white/15" />
          <Skeleton className="h-12 w-48 bg-white/15" />
          <div className="grid grid-cols-3 gap-4 pt-4 border-t border-white/10">
            <Skeleton className="h-10 w-full bg-white/10" />
            <Skeleton className="h-10 w-full bg-white/10" />
            <Skeleton className="h-10 w-full bg-white/10" />
          </div>
        </div>
        <div className="lg:col-span-5 rounded-2xl bg-white border border-[#142238]/10 p-7 space-y-4">
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map((item) => (
          <div
            key={item}
            className="rounded-xl bg-white border border-[#142238]/10 p-5 space-y-3"
          >
            <Skeleton className="h-3.5 w-24" />
            <Skeleton className="h-7 w-20" />
          </div>
        ))}
      </div>

      <div className="rounded-2xl bg-white border border-[#142238]/10 p-6 space-y-4">
        <Skeleton className="h-5 w-40" />
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-12 w-full" />
        ))}
      </div>
    </div>
  );
};

export const AdminDashboardSkeleton: React.FC = () => {
  return (
    <div className="space-y-8" aria-label="Loading admin operations">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[0, 1, 2].map((item) => (
          <div
            key={item}
            className="rounded-2xl bg-white border border-[#142238]/10 p-6 space-y-3"
          >
            <Skeleton className="h-3.5 w-28" />
            <Skeleton className="h-9 w-20" />
            <Skeleton className="h-3 w-32" />
          </div>
        ))}
        <div className="rounded-2xl bg-[#142238] p-6 space-y-3">
          <Skeleton className="h-3.5 w-28 bg-white/15" />
          <Skeleton className="h-9 w-24 bg-white/15" />
          <Skeleton className="h-3 w-32 bg-white/10" />
        </div>
      </div>

      <div className="rounded-2xl bg-white border border-[#142238]/10 p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="h-8 w-56" />
        </div>
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-14 w-full" />
        ))}
      </div>
    </div>
  );
};
