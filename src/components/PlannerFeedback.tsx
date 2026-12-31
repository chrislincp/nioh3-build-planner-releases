import { Button } from '@chrislincp/air-ui';
import { createContext, useContext } from 'react';
import type { InventoryItem } from '../types';

export const FeedbackEntry = createContext<(module: string, context?: string) => void>(() => {});

interface Props {
  module: '装备观星' | '魂核观星' | '绘卷观星';
  item: InventoryItem;
  details: () => string[];
}

export function effectText(effect: { name: string; formatted_value?: string; is_star?: boolean }) {
  return (effect.is_star ? '★' : '') + effect.name + (effect.formatted_value ?? '');
}

export const PlannerFeedback = ({ module, item, details }: Props) => {
  const open = useContext(FeedbackEntry);
  const report = () => {
    const lines = [
      `${item.name} · ${item.rarity_name} · Lv.${item.level}`,
      '当前词条　' + item.effects.map(effectText).join('、'),
      ...details(),
    ].filter(Boolean).join('\n');
    open(module, lines.length > 23500 ? lines.slice(0, 23500) + '\n（后续内容已省略）' : lines);
  };
  return (
    <Button size="sm" variant="ghost" onClick={report} title="预测结果与游戏不一致？反馈问题">
      反馈问题
    </Button>
  );
};
