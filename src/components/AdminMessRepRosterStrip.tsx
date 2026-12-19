import React, { useEffect, useMemo, useState } from 'react';
import { Award } from 'lucide-react';
import { formatINR } from '../domain/finance';
import { fetchAllMessRepresentativesAdmin } from '../services/repAndFeeService';
import type {
  MessRepresentativeRecord,
  ProfileRecord,
  RepresentativeBenefitTransactionRecord,
} from '../types/portal';

interface AdminMessRepRosterStripProps {
  students: ProfileRecord[];
  onOpenStudent: (student: ProfileRecord) => void;
}

export const AdminMessRepRosterStrip: React.FC<
  AdminMessRepRosterStripProps
> = ({ students, onOpenStudent }) => {
  const [reps, setReps] = useState<MessRepresentativeRecord[]>([]);
  const [benefits, setBenefits] = useState<
    RepresentativeBenefitTransactionRecord[]
  >([]);

  useEffect(() => {
    let active = true;
    fetchAllMessRepresentativesAdmin()
      .then((res) => {
        if (!active) return;
        setReps(res.representatives);
        setBenefits(res.benefits);
      })
      .catch(() => {
        // Non-blocking overview strip; profile modal shows detailed status/errors
      });
    return () => {
      active = false;
    };
  }, [students]);

  const activeReps = useMemo(
    () => reps.filter((r) => r.status === 'active'),
    [reps]
  );

  const studentById = useMemo(() => {
    const map = new Map<string, ProfileRecord>();
    students.forEach((s) => map.set(s.id, s));
    return map;
  }, [students]);

  const totalByStudent = useMemo(() => {
    const map = new Map<string, number>();
    benefits.forEach((b) => {
      map.set(b.student_id, (map.get(b.student_id) ?? 0) + b.amount_paise);
    });
    return map;
  }, [benefits]);

  if (activeReps.length === 0) return null;

  return (
    <div className="rounded-2xl bg-white border border-[#142238]/10 px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-lg bg-[#F9F3E6] border border-[#C8AD7F]/50 flex items-center justify-center shrink-0">
          <Award className="w-4 h-4 text-[#8A6727]" />
        </div>
        <div>
          <p className="text-xs font-semibold text-[#142238]">
            Active Mess Representatives ({activeReps.length})
          </p>
          <p className="text-[11px] text-[#5F6B78]">
            Select a representative to manage benefits or revoke designation.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {activeReps.map((rep) => {
          const st = studentById.get(rep.student_id);
          if (!st) return null;
          const total = totalByStudent.get(rep.student_id) ?? 0;
          return (
            <button
              key={rep.id}
              type="button"
              onClick={() => onOpenStudent(st)}
              className="inline-flex items-center gap-2 rounded-full bg-[#F7F7F3] hover:bg-[#EEF4EF] border border-[#142238]/12 px-3 py-1.5 text-xs text-[#142238] transition-colors cursor-pointer"
            >
              <span className="font-medium">{st.full_name}</span>
              <span className="text-[#5F6B78] capitalize">
                {rep.benefit_frequency.replace('_', '-')}
              </span>
              <span className="font-semibold text-[#245235] tabular-nums">
                {formatINR(total)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
