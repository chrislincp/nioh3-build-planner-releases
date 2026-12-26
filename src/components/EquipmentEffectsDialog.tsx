import { useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { effectDisplayName } from '../storage/setNames';
import { CrucibleTag } from './WeaponMark';
import { Dialog } from './Dialog';
import type { InventoryItem } from '../types';

interface EquipmentEffectsDialogProps {
  item: InventoryItem;
  visible: boolean;
  onClose: () => void;
}

export const EquipmentEffectsDialog = ({ item, visible, onClose }: EquipmentEffectsDialogProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  return (
    <Dialog
      ref={dialog}
      className="panel equipment-effects-dialog"
      aria-labelledby="equipment-effects-title"
      onDismiss={onClose}
    >
      <div>
        <div className="section-head">
          <h2 id="equipment-effects-title" className={`r-text-${Math.min(5, item.rarity)}`}>{item.name} <CrucibleTag item={item} /></h2>
          <button type="button" className="quiet sm" aria-label="关闭词条" onClick={onClose}><X size={15} /></button>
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
                {e.is_star && '★ '}{effectDisplayName(e, item.rarity)}
              </span>
              <strong>{e.formatted_value}</strong>
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
};
