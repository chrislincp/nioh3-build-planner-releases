import { InfiniteScroll, SearchInput, SegmentedControl } from '@chrislincp/air-ui';
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { changeLabels, type ChangeLabel, type CleanupReview } from '../../storage/cleanupReview';
import { matchesSearch } from './Range';
import { CrucibleTag } from '../WeaponMark';

export const Review = ({ review }: { review: CleanupReview }) => {
  const { changes, request, oldLock, oldUnlock, lock, unlock, promoted, result } = review;
  const tabs = useMemo(() => changeLabels.map(value => ({
    value, count: changes.filter(c => c.action === value).length,
  })).filter(t => t.count), [changes]);
  const [tab, setTab] = useState<ChangeLabel>(tabs[0]?.value);
  const [text, setText] = useState('');
  const query = useDeferredValue(text.trim().toLowerCase());
  const [limit, setLimit] = useState(60);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => {
    const terms = query.split(/\s+/);
    return changes.filter(({ item, action, reason }) => {
      if (action !== tab) return false;
      if (!query) return true;
      return matchesSearch(item, terms, reason);
    });
  }, [changes, tab, query]);

  useLayoutEffect(() => {
    setLimit(60);
    if (list.current) list.current.scrollTop = 0;
  }, [tab, query]);

  return <section className="cn-results cn-review" aria-label="核对清单变更">
    <div className="cn-line">
      <div>
        <strong>核对{request.kind}清单</strong>
        <small>{request.stage ? (request.stage.mode === 'lock' ? '仅追加锁定' : '包含锁定与解锁') : '仅更新原范围'}
          {request.stage && ' · 本次范围 ' + request.stage.uids.length + ' 件'}
          {' · '}合计处理范围 {result.batch.range.size} 件</small>
      </div>
      <div className="cn-counts">
        <span>锁定 <b>{oldLock} → {lock}</b></span>
        <span>解锁 <b>{oldUnlock} → {unlock}</b></span>
      </div>
    </div>
    {promoted > 0 && <div className="cn-alert">原来仅锁定的 {promoted} 件将允许解锁，请核对新增解锁。</div>}
    {tabs.length ? <>
      <div className="cn-line">
        <SegmentedControl size="sm" ariaLabel="清单变化" value={tab}
          onChange={setTab}
          options={tabs.map(t => ({value: t.value, label: t.value + ' ' + t.count}))} />
        <SearchInput type="search" autoFocus size="sm" value={text} aria-label="在变更中搜索" placeholder="查变更、词条、#编号…"
          onChange={e => setText(e.target.value)} onKeyDown={e => {
            if (text && e.key === 'Escape' && !e.nativeEvent.isComposing) {
              e.preventDefault(); setText('');
            }
          }} />
      </div>
      <div ref={list} className="cn-review-list">
        {rows.slice(0, limit).map(({ item, reason }) => (
          <div key={item.uid} className="cn-review-row">
            <div>
              <strong>{item.name}</strong> <span className={'r-text-' + item.rarity}>{item.rarity_name} Lv.{item.level}{item.plus_value > 0 && ' +' + item.plus_value}</span>
              <small>{item.location === 'backpack' ? '背包' : '仓库'} #{item.slot_index + 1} · {item.locked ? '原已锁定' : '原未锁定'}</small>
            </div>
            <div className="cn-traits">
              {item.grace_name || item.set_name}
              <CrucibleTag item={item} />
              {item.effects.filter(e => e.is_star).map((e, i) => <span key={i}>★ {e.name} {e.formatted_value}</span>)}
            </div>
            <span className={tab === '新增解锁' ? 'cn-alert' : ''}>{reason}</span>
          </div>
        ))}
        {!rows.length && <p>没有匹配的装备</p>}
        <InfiniteScroll root={list} count={Math.min(limit, rows.length)} hasMore={limit < rows.length}
          rootMargin="200px 0px" onLoadMore={() => setLimit(n => n + 60)} label="加载更多变更" />
      </div>
      <small>{tab === '取消锁定' ? '这些物品将保持未锁定。' : tab === '取消解锁' ? '这些物品将保持锁定。' : ''}
        本页搜索只影响显示。确认会应用本次核对的全部变更。</small>
    </> : <p>锁定和解锁的物品不变，仅更新本分类的规则和处理范围。</p>}
  </section>;
};
