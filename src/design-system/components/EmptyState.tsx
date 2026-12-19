import React from 'react';
import { motion } from 'framer-motion';
import { motionTokens } from '../tokens';
import { StatusBadge } from './StatusBadge';

interface EmptyStateProps {
  icon: React.ReactNode;
  eyebrow?: string;
  title: string;
  description: string;
  badgeLabel?: string;
  action?: React.ReactNode;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  icon,
  eyebrow,
  title,
  description,
  badgeLabel,
  action,
}) => {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: motionTokens.durationBase, ease: motionTokens.easeOut }}
      className="rounded-2xl bg-white border border-[#142238]/10 px-6 py-12 sm:px-10 sm:py-16 text-center max-w-2xl mx-auto"
    >
      <div className="w-12 h-12 rounded-2xl bg-[#F7F7F3] border border-[#142238]/10 flex items-center justify-center mx-auto text-[#142238]">
        {icon}
      </div>

      {badgeLabel && (
        <div className="mt-5 flex justify-center">
          <StatusBadge tone="demo" label={badgeLabel} />
        </div>
      )}

      {eyebrow && (
        <p className="mt-4 text-[11px] font-semibold uppercase tracking-[0.08em] text-[#5F6B78]">
          {eyebrow}
        </p>
      )}

      <h3 className="mt-2 font-editorial text-2xl font-medium text-[#142238] tracking-[-0.015em]">
        {title}
      </h3>

      <p className="mt-2.5 text-sm text-[#5F6B78] leading-relaxed max-w-md mx-auto">
        {description}
      </p>

      {action && <div className="mt-6 flex justify-center">{action}</div>}
    </motion.div>
  );
};
