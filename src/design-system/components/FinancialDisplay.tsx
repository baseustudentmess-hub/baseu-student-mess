import React, { useEffect, useState } from 'react';
import { animate, useMotionValue, useReducedMotion } from 'framer-motion';
import { formatINR } from '../../domain/finance';
import { motionTokens } from '../tokens';

interface AnimatedMoneyCounterProps {
  paise: number;
  className?: string;
  showDecimals?: boolean;
  showSign?: boolean;
}

/**
 * Smoothly animates an integer paise figure from 0 (or previous value) to target,
 * respecting user reduced-motion preferences.
 */
export const AnimatedMoneyCounter: React.FC<AnimatedMoneyCounterProps> = ({
  paise,
  className = '',
  showDecimals = false,
  showSign = false,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const motionVal = useMotionValue(prefersReducedMotion ? paise : 0);
  const [displayPaise, setDisplayPaise] = useState<number>(
    prefersReducedMotion ? paise : 0
  );

  useEffect(() => {
    if (prefersReducedMotion) {
      setDisplayPaise(paise);
      return;
    }

    const controls = animate(motionVal, paise, {
      duration: 0.85,
      ease: motionTokens.easeOut,
      onUpdate: (latest) => {
        setDisplayPaise(Math.round(latest));
      },
    });

    return () => controls.stop();
  }, [paise, prefersReducedMotion, motionVal]);

  return (
    <span className={['tabular-nums', className].join(' ')}>
      {formatINR(displayPaise, { showDecimals, showSign })}
    </span>
  );
};

interface AnimatedIntegerCounterProps {
  value: number;
  className?: string;
}

export const AnimatedIntegerCounter: React.FC<AnimatedIntegerCounterProps> = ({
  value,
  className = '',
}) => {
  const prefersReducedMotion = useReducedMotion();
  const motionVal = useMotionValue(prefersReducedMotion ? value : 0);
  const [displayVal, setDisplayVal] = useState<number>(
    prefersReducedMotion ? value : 0
  );

  useEffect(() => {
    if (prefersReducedMotion) {
      setDisplayVal(value);
      return;
    }

    const controls = animate(motionVal, value, {
      duration: 0.65,
      ease: motionTokens.easeOut,
      onUpdate: (latest) => setDisplayVal(Math.round(latest)),
    });

    return () => controls.stop();
  }, [value, prefersReducedMotion, motionVal]);

  return (
    <span className={['tabular-nums', className].join(' ')}>
      {new Intl.NumberFormat('en-IN').format(displayVal)}
    </span>
  );
};

interface FeeLineItemProps {
  label: string;
  sublabel?: string;
  paise: number;
  emphasis?: 'default' | 'total' | 'credit';
  badge?: React.ReactNode;
}

export const FeeLineItem: React.FC<FeeLineItemProps> = ({
  label,
  sublabel,
  paise,
  emphasis = 'default',
  badge,
}) => {
  const isTotal = emphasis === 'total';
  const isCredit = emphasis === 'credit';

  return (
    <div
      className={[
        'flex items-baseline justify-between gap-4 py-3',
        isTotal
          ? 'border-t border-[#142238]/15 pt-4 mt-1'
          : 'border-b border-[#142238]/[0.07] last:border-b-0',
      ].join(' ')}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className={[
              'text-sm',
              isTotal
                ? 'font-semibold text-[#142238]'
                : 'font-medium text-[#202A36]',
            ].join(' ')}
          >
            {label}
          </span>
          {badge}
        </div>
        {sublabel && (
          <p className="text-xs text-[#5F6B78] mt-0.5 leading-relaxed">
            {sublabel}
          </p>
        )}
      </div>

      <span
        className={[
          'tabular-nums shrink-0',
          isTotal
            ? 'font-editorial text-xl font-medium text-[#142238]'
            : isCredit
            ? 'text-sm font-semibold text-[#245235]'
            : 'text-sm font-semibold text-[#202A36]',
        ].join(' ')}
      >
        {formatINR(paise, { showSign: isCredit })}
      </span>
    </div>
  );
};
