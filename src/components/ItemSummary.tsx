import { Button } from '@chrislincp/air-ui';
import type { SoulCoreSlotKey } from '../storage/builds';
import { effectDisplayName, setDisplayName } from '../storage/setNames';
import { soulReferenceNote, soulTalismanLabels } from '../storage/soulCores';
import { EffectLink, ItemEffectLink } from './EffectInfo';
import { CrucibleTag } from './WeaponMark';
import type { InventoryItem, StyleKind } from '../types';

const styleLabels = { samurai: '武士', ninja: '忍者', shared: '通用' };

interface ItemSummaryProps {
  item: InventoryItem;
  visible: boolean;
  soulSlot?: SoulCoreSlotKey;
  styleKind?: StyleKind | null;
  onInspect?: () => void;
  variant: 'warehouse' | 'slot' | 'picker';
}

export const talismanLinks = (item: InventoryItem, slot?: SoulCoreSlotKey) =>
  soulTalismanLabels(item, slot).map(({ seat, label, charm }) => (
    <span key={seat} className={charm ? 'soul-talisman' : 'affix-unknown'} title={charm ? soulReferenceNote : undefined}>
      <EffectLink talisman={charm}>{label}</EffectLink>
    </span>
  ));

export const ItemSummary = ({ item, visible, styleKind, onInspect, variant, soulSlot }: ItemSummaryProps) => {
  const charms = talismanLinks(item, soulSlot);
  if (variant === 'picker') {
    return (
      <div className="picker-effects">
        {charms.length > 0 && <div className="picker-effect" data-set="true">{charms}</div>}
        {item.effects.map((effect) => !visible && !effect.is_fixed ? (
          <div key={effect.slot} className="picker-effect affix-masked">？？？</div>
        ) : (
          <div
            key={effect.slot}
            className="picker-effect"
            data-set={effect.is_grace || effect.is_set_bonus}
          >
            <span className={
              effect.is_grace ? 'affix-grace' : effect.is_set_bonus ? 'affix-set' :
              !effect.recognized ? 'affix-unknown' : effect.is_star ? 'affix-star' : undefined
            }>
              {effect.is_grace ? '◆ ' : effect.is_set_bonus ? '◇ ' : ''}
              {effect.is_star && '★ '}
              <ItemEffectLink effect={effect}>{effectDisplayName(effect, item.rarity)}</ItemEffectLink>
            </span>
            {effect.formatted_value && <strong>{effect.formatted_value}</strong>}
          </div>
        ))}
      </div>
    );
  }

  const equipment = item.kind !== 'soul_core' && item.kind !== 'scroll';
  const effects = visible ? item.effects : item.effects.filter((effect) => effect.is_fixed);
  const stars = effects
    .filter((effect) => effect.is_star && !effect.is_grace && !effect.is_set_bonus)
    .map((effect) => (
      <span key={effect.slot} className="affix-star" title={effect.finishing_grace_name && effectDisplayName(effect, item.rarity)}>
        <ItemEffectLink effect={effect}>
          ★ {effect.finishing_grace_name ? effectDisplayName(effect, item.rarity) : effect.name} {effect.formatted_value}
        </ItemEffectLink>
      </span>
    ));
  const graceEffect = effects.find(effect => effect.is_grace);
  const setEffect = effects.find(effect => effect.is_set_bonus && !effect.is_grace);
  const grace = visible ? item.grace_name : graceEffect?.name;
  const setName = visible ? item.set_name : setEffect?.name;
  const set = setName && setDisplayName(setName, item.rarity === 5);
  const hasWeaponTraits = variant === 'warehouse' && Boolean(item.is_crucible || item.enhanced_martial_art_name);
  const hasMetaRow = Boolean(
    (equipment && styleKind !== undefined) ||
    hasWeaponTraits ||
    charms.length > 0 ||
    grace ||
    set ||
    (variant === 'warehouse' && stars.length > 0) ||
    onInspect,
  );
  if (!hasMetaRow && !(variant === 'slot' && stars.length > 0)) return null;

  return (
    <>
      {hasMetaRow && (
        <div className="equipment-summary">
          {equipment && styleKind !== undefined && (
            <span className="item-style-text">{styleKind ? styleLabels[styleKind] : '职业未识别'}</span>
          )}
          {hasWeaponTraits && <CrucibleTag item={item} />}
          {charms}
          {grace && (
            <span className="affix-grace" title={grace}>◆ <ItemEffectLink effect={graceEffect}>{grace}</ItemEffectLink></span>
          )}
          {set && (
            <span className="affix-set" title={set}>◇ <ItemEffectLink effect={setEffect}>{set}</ItemEffectLink></span>
          )}
          {variant === 'warehouse' && stars}
          {onInspect && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`查看${item.name}的全部词条`}
              aria-haspopup="dialog"
              onClick={e => {
                e.stopPropagation();
                onInspect();
              }}
            >
              词条
            </Button>
          )}
        </div>
      )}
      {variant === 'slot' && stars.length > 0 && <div className="item-affix-inline">{stars}</div>}
    </>
  );
};
