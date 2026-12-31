import { Button, Dialog } from '@chrislincp/air-ui';
import { X } from 'lucide-react';
import { effectDisplayName } from '../storage/setNames';
import { CrucibleTag } from './WeaponMark';
import { ItemEffectLink } from './EffectInfo';
import type { InventoryItem } from '../types';

interface EquipmentEffectsDialogProps {
  item: InventoryItem;
  visible: boolean;
  onClose: () => void;
}

export const EquipmentEffectsDialog = ({ item, visible, onClose }: EquipmentEffectsDialogProps) => {

  return (
    <Dialog open hideCloseButton className="panel equipment-effects-dialog" ariaLabel="装备效果" onClose={onClose}>
      <div>
        <div className="section-head">
          <h2 id="equipment-effects-title" className={`r-text-${Math.min(5, item.rarity)}`}>{item.name} <CrucibleTag item={item} /></h2>
          <Button size="sm" variant="ghost" aria-label="关闭词条" onClick={onClose}><X size={15} /></Button>
        </div>
        <p className="page-desc">
          {item.rarity_name} · Lv.{item.level}{item.plus_value > 0 && ` (+${item.plus_value})`} ·{' '}
          {item.location === 'backpack' ? '背包' : item.location === 'scrolls' ? '绘卷' : '仓库'} {item.slot_index + 1}
        </p>
        <div className="affix-list">
          {item.effects.length === 0 && <span>暂无词条</span>}
          {item.effects.map((e) => !visible && !e.is_fixed ? (
            <div key={e.slot} className="affix-row affix-masked">？？？</div>
          ) : (
            <div key={e.slot} className="affix-row" data-star={e.is_star}>
              <span className={e.is_grace ? 'affix-grace' : e.is_set_bonus ? 'affix-set' : e.is_star ? 'affix-star' : undefined}>
                {e.is_star && '★ '}<ItemEffectLink effect={e}>{effectDisplayName(e, item.rarity)}</ItemEffectLink>
              </span>
              <strong>{e.formatted_value}</strong>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
};
