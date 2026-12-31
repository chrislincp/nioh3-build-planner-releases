import { Badge } from '@chrislincp/air-ui';
import { getEtherealBonusCandidate } from '../storage/builds';
import { EffectLink } from './EffectInfo';
import type { SetBonusDef } from '../types';

interface SetBonusTiersProps {
  set: SetBonusDef;
  codex?: boolean;
  showEthereal: boolean;
  effectivePieces?: number;
}

export function SetBonusTiers({ set, codex, showEthereal, effectivePieces }: SetBonusTiersProps) {
  const extra = getEtherealBonusCandidate(set);
  return (
    <div className={codex ? 'codex-set-tiers' : 'affix-set-tiers'}>
      {!set.bonuses.length && <Badge tone="neutral">套装效果待核对</Badge>}
      {set.bonuses.map((bonus, index) => {
        const ethereal = bonus === extra;
        if (ethereal && !showEthereal) return null;
        return (
          <div
            key={index}
            className="affix-set-tier-row"
            data-ethereal={ethereal || undefined}
            title={ethereal ? '神宝品质专属追加套装效果' : undefined}
            style={{ opacity: effectivePieces !== undefined && effectivePieces < bonus.pieces ? 0.48 : undefined }}
          >
            <span className="affix-set-tier-pcs">{bonus.pieces}{codex ? '件' : ' 件'}</span>
            <span>
              <EffectLink prefix={bonus.prefix} value={bonus.formatted}>{bonus.name}</EffectLink>
            </span>
            {bonus.formatted && <strong>{bonus.formatted}</strong>}
          </div>
        );
      })}
    </div>
  );
}
