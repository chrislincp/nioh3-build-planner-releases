import type { AgilityTarget } from '../storage/buildSolver';
import type { SelectOption } from './Select';

export const AGILITY_OPTIONS: readonly SelectOption<AgilityTarget>[] = [
  { value: 'any', label: '不限' },
  { value: 'B', label: 'B 敏 (≤70%)' },
  { value: 'A', label: 'A 敏 (≤30%)' },
  { value: 'AA', label: 'AA 敏 (<20%)' },
];
