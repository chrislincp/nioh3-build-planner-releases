import { Badge, Button } from '@chrislincp/air-ui';
import { useEffect, useState } from 'react';
import { previewScrollRound } from '../api';
import type { InventoryItem, ScrollAction, ScrollTrial, ScrollTrialChoice } from '../types';
import { effectText } from './PlannerFeedback';

interface Props {
  item: InventoryItem;
  unlocked: boolean;
  actions: ScrollAction[];
  onChange: (actions: ScrollAction[]) => void;
  protectedSlots: number[];
}

function choiceText({ replacement }: ScrollTrialChoice) {
  return replacement ? `槽 ${replacement.slot + 1} 换为 ${effectText(replacement)}` : '保留不替换';
}

export function ScrollTrialPanel({ item, unlocked, actions, onChange, protectedSlots }: Props) {
  const [trial, setTrial] = useState<ScrollTrial | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    setError('');
    previewScrollRound(item, actions, protectedSlots).then(
      data => { if (active) setTrial(data); },
      reason => { if (active) setError(String(reason)); },
    );
    return () => { active = false; };
  }, [item, actions, protectedSlots, retry]);

  const depth = actions.length;
  const undo = () => onChange(actions.slice(0, -1));
  if (error) {
    return (
      <div className="danger-box" role="alert">
        {error}
        <Button size="sm" onClick={() => setRetry(retry + 1)}>重试</Button>
        {depth > 0 && <Button size="sm" onClick={undo}>撤销上轮</Button>}
      </div>
    );
  }
  if (!trial) return <div role="status">正在读取本轮候选…</div>;

  const busy = trial.history.length !== depth;
  const done = trial.choices.length === 0;
  return (
    <div className="scroll-planner-body scroll-trial" aria-busy={busy}>
      <div className="scroll-planner-right">
        <section className="scroll-planner-card">
          <div className="scroll-progress-head">
            <strong>{unlocked ? '当前词条' : '模拟词条'} · {trial.slots.length} 条</strong>
            {trial.rarity > item.rarity && trial.rarity === 5 && <Badge tone="gold">已升神宝</Badge>}
          </div>
          {trial.slots.map(slot => (
            <div className="scroll-trial-slot" key={slot.slot}>
              <span>槽 {slot.slot + 1}</span>
              <span className={slot.is_star ? 'affix-star' : ''}>{effectText(slot)}</span>
              {slot.is_fixed ? <Badge>固有</Badge> : trial.protected_slots.includes(slot.slot) && <Badge>已保护</Badge>}
            </div>
          ))}
          <div className="scroll-pool-note">
            保护槽位沿用路线规划。
          </div>
        </section>
        {!!trial.history.length && (
          <section className="scroll-planner-card">
            <strong>已选记录 · 点击回到该轮重选</strong>
            {trial.history.map(({ choice, grace }, index) => (
              <button type="button" className="scroll-trial-option" key={index} disabled={busy}
                onClick={() => onChange(actions.slice(0, index))}>
                第 {index + 1} 轮 · {choiceText(choice)}
                {grace && <div>加笔 · {effectText(grace)}</div>}
                {choice.painting && <div>添画 · {effectText(choice.painting)}</div>}
              </button>
            )).reverse()}
          </section>
        )}
      </div>
      <div className="scroll-planner-right">
        <section className="scroll-planner-card">
          <div className="scroll-progress-head">
            <strong aria-live="polite">{done ? '已到模拟上限' : `第 ${trial.history.length + 1} 轮`}</strong>
            <span>余 {trial.remaining} 次{trial.refills > 0 && ` · 累计需补 ${trial.refills} 次`}</span>
            <Button size="sm" disabled={busy || depth === 0} onClick={undo}>撤销上轮</Button>
            <Button size="sm" variant="ghost" disabled={busy || depth === 0} onClick={() => onChange([])}>重新开始</Button>
          </div>
          {!done && trial.remaining === 0 && <div className="scroll-pool-note">本轮需要补充 1 次挑战机会。</div>}
          {trial.finishing_in != null && <div>预计第 {trial.history.length + trial.finishing_in} 轮加笔</div>}
          {trial.painted ? <div>已添画</div> : trial.painting_in === 1 ? (
            <strong>本轮添画 · 各选项下方显示对应结果</strong>
          ) : trial.painting_in && trial.keep_painting ? (
            <div>从本轮起全保留，预计第 {trial.history.length + trial.painting_in} 轮添画 · {effectText(trial.keep_painting)}</div>
          ) : <div>不可添画</div>}
        </section>
        {!done && <div className="scroll-pool-note">选择一项进入下一轮，最多模拟 25 轮。</div>}
        {trial.choices.map(choice => {
          const next = choice.replacement;
          const current = next && trial.slots.find(slot => slot.slot === next.slot);
          return (
            <button className="scroll-trial-option" key={next?.slot ?? 'keep'} type="button" disabled={busy}
              onClick={() => onChange([...actions, choice.action])}>
              <strong>{choiceText(choice)}</strong>
              {current && <div className="scroll-pool-note">替换前 · {effectText(current)}</div>}
              {choice.painting && <div className="scroll-trial-paint">添画 · {effectText(choice.painting)}</div>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
