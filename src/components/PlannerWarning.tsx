import { createContext, useContext } from 'react';
import { AlertTriangle } from 'lucide-react';
import type { CompatibilityReport } from '../types';

export const PlannerWarnings = createContext<CompatibilityReport['planner_warnings']>({});

interface PlannerWarningProps {
  feature: 'equipment' | 'soul_core' | 'scroll';
}

export const PlannerWarning = ({ feature }: PlannerWarningProps) => {
  const warning = useContext(PlannerWarnings)[feature];
  if (!warning) return null;
  return (
    <div className="planner-warning" role="status">
      <AlertTriangle size={14} />
      {warning}，预测可能有偏差。请先在游戏中核对首轮候选词条。
    </div>
  );
};
