import React from 'react';

export const DashboardSkeleton: React.FC = () => (
  <div className="space-y-8 animate-pulse" aria-busy="true" aria-label="Loading workspace data">
    <div className="border-b border-[#E5E3DE] pb-6 flex flex-col md:flex-row md:items-end justify-between gap-4">
      <div className="space-y-2.5">
        <div className="h-3 w-48 bg-[#E5E3DE]" />
        <div className="h-8 w-64 bg-[#E5E3DE]" />
      </div>
      <div className="flex gap-3">
        <div className="h-10 w-36 bg-[#E5E3DE]" />
        <div className="h-10 w-36 bg-[#E5E3DE]" />
      </div>
    </div>

    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 border border-[#E5E3DE] bg-white divide-y md:divide-y-0 md:divide-x divide-[#E5E3DE]">
      {Array.from({ length: 6 }).map((_, idx) => (
        <div key={idx} className="p-5 space-y-2.5">
          <div className="h-3 w-24 bg-[#EFECE6]" />
          <div className="h-7 w-12 bg-[#E5E3DE]" />
        </div>
      ))}
    </div>

    <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
      <div className="lg:col-span-7 border border-[#E5E3DE] bg-white p-6 space-y-4">
        <div className="h-4 w-44 bg-[#E5E3DE]" />
        <div className="h-16 w-full bg-[#F7F6F2]" />
        <div className="h-16 w-full bg-[#F7F6F2]" />
      </div>
      <div className="lg:col-span-5 border border-[#E5E3DE] bg-white p-6 space-y-4">
        <div className="h-4 w-40 bg-[#E5E3DE]" />
        <div className="h-14 w-full bg-[#F7F6F2]" />
        <div className="h-14 w-full bg-[#F7F6F2]" />
      </div>
    </div>
  </div>
);

export const CardListSkeleton: React.FC<{ count?: number; label?: string }> = ({
  count = 2,
  label = 'Loading records',
}) => (
  <div className="space-y-6 animate-pulse" aria-busy="true" aria-label={label}>
    {Array.from({ length: count }).map((_, idx) => (
      <div key={idx} className="border border-[#E5E3DE] bg-white p-6 space-y-5">
        <div className="flex items-center justify-between gap-4 border-b border-[#E5E3DE] pb-4">
          <div className="space-y-2">
            <div className="h-3 w-36 bg-[#EFECE6]" />
            <div className="h-5 w-56 bg-[#E5E3DE]" />
          </div>
          <div className="h-6 w-28 bg-[#EFECE6]" />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="h-24 bg-[#F7F6F2]" />
          <div className="h-24 bg-[#F7F6F2]" />
        </div>
      </div>
    ))}
  </div>
);
