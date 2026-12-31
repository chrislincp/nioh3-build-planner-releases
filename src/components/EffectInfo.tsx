import { Button, DropdownPopup } from '@chrislincp/air-ui';
import { createContext, useContext, useId, useMemo, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { effectNumbers, type EffectNumbers } from '../data/effectNumbers';
import { talismanInfo } from '../data/talismans';
import type { EffectTemplateDef, ItemEffect, SetBonusDef, SoulTalisman } from '../types';
import { EffectValuesDialog } from './CodexEffectCard';
import { SetBonusTiers } from './SetBonusTiers';

interface EffectTarget {
  anchor: { current: HTMLButtonElement };
  effect: Pick<EffectTemplateDef, 'name' | 'desc'>;
  numbers?: EffectNumbers;
  setDef?: SetBonusDef;
  value?: string;
  details?: boolean;
  back?: EffectTarget;
}

const EffectContext = createContext<{
  byPrefix: Map<number, EffectTemplateDef>;
  bySetName: Map<string, SetBonusDef>;
  open: (target: EffectTarget, fromPopup: boolean) => void;
} | null>(null);

const InPopupContext = createContext(false);

interface EffectInfoProviderProps {
  effects?: readonly EffectTemplateDef[];
  sets?: readonly SetBonusDef[];
  children: ReactNode;
}

export function EffectInfoProvider({ effects, sets, children }: EffectInfoProviderProps) {
  const [target, setTarget] = useState<EffectTarget | null>(null);
  const id = useId();
  const context = useMemo(() => ({
    byPrefix: new Map(effects?.map(effect => [effect.prefix, effect])),
    bySetName: new Map(sets?.map(set => [set.name, set])),
    open: (next: EffectTarget, fromPopup: boolean) => setTarget(prev => {
      if (fromPopup && prev) {
        return { ...next, anchor: prev.anchor, back: prev };
      }
      return prev?.anchor.current === next.anchor.current ? null : next;
    }),
  }), [effects, sets]);
  const numbers = target?.numbers;
  const close = () => setTarget(null);

  // 浮层放在列表之外，避免点详情时触发选装备、展开卡片等行操作。
  return (
    <EffectContext.Provider value={context}>
      {children}
      {target && (target.details && numbers ? (
        <EffectValuesDialog name={target.effect.name} numbers={numbers} value={target.value} onClose={close} />
      ) : (
        <DropdownPopup open width={330} maxHeight={360} className="effect-popup" id={id} anchor={target.anchor} role="dialog" label={target.effect.name} onDismiss={close}>
          <InPopupContext.Provider value={true}>
            <div className="effect-info">
              {target.back && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="effect-info-back"
                  onClick={() => setTarget(target.back ?? null)}
                >
                  <ChevronLeft size={13} aria-hidden /> 返回 {target.back.effect.name}
                </Button>
              )}
              <div className="effect-info-head">
                <strong>{target.effect.name}</strong>
                {target.value && <span className="effect-info-value">{target.value}</span>}
              </div>
              {target.effect.desc && <p>{target.effect.desc}</p>}
              {target.setDef && (
                <div className="effect-info-tiers">
                  <SetBonusTiers set={target.setDef} showEthereal />
                </div>
              )}
              {numbers && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="effect-info-action"
                  aria-haspopup="dialog"
                  onClick={() => {
                    target.anchor.current.focus({ preventScroll: true });
                    setTarget({ ...target, details: true });
                  }}
                >
                  具体效果 <ChevronRight size={13} aria-hidden />
                </Button>
              )}
            </div>
          </InPopupContext.Provider>
        </DropdownPopup>
      ))}
    </EffectContext.Provider>
  );
}

interface EffectLinkProps {
  prefix?: number;
  talisman?: SoulTalisman;
  setName?: string;
  value?: string;
  children: ReactNode;
}

export function EffectLink({ prefix, talisman, setName, value, children }: EffectLinkProps) {
  const context = useContext(EffectContext);
  const fromPopup = useContext(InPopupContext);
  const info = talisman && talismanInfo(talisman);
  const template = prefix !== undefined ? context?.byPrefix.get(prefix) : undefined;
  const setDef = (setName ? context?.bySetName.get(setName) : undefined)
    ?? (template?.name ? context?.bySetName.get(template.name) : undefined);
  const effect = talisman && info ? { name: talisman.name, desc: info.desc }
    : template ?? (setDef ? { name: setDef.name, desc: '' } : undefined);
  const numbers = prefix !== undefined ? effectNumbers[prefix] : info?.numbers;
  if (!context || !effect || (!effect.desc && !numbers && !setDef)) return children;

  return (
    <button
      type="button"
      className="effect-link"
      aria-haspopup="dialog"
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      }}
      onClick={event => {
        event.stopPropagation();
        context.open({ anchor: { current: event.currentTarget }, effect, value, numbers, setDef }, fromPopup);
      }}
    >
      {children}
    </button>
  );
}

export function ItemEffectLink({ effect, children }: { effect?: ItemEffect; children: ReactNode }) {
  if (!effect?.recognized) return children;
  const setName = effect.is_grace || effect.is_set_bonus ? effect.name : effect.finishing_grace_name ?? undefined;
  return <EffectLink prefix={effect.prefix} setName={setName} value={effect.formatted_value}>{children}</EffectLink>;
}
