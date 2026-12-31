import { Button, ConfirmDialog, Dialog, SegmentedControl, Spinner } from '@chrislincp/air-ui';
import { Undo2, X } from 'lucide-react';
import { useDeferredValue, useMemo, useReducer, useState, type ComponentProps } from 'react';
import {
  bulkUnlockProtection, cleanupKind, cleanupKinds, cleanupReferences, initialRules, planCleanup,
  type CleanupKind, type CleanupRow,
} from '../../storage/cleanup';
import { cleanupInput, cleanupRange, outdatedCleanupKinds } from '../../storage/cleanupStage';
import { prepareReview, type CleanupReview } from '../../storage/cleanupReview';
import type { QuickCleanupDialog } from '../QuickCleanupDialog';
import { useEquipmentStyle } from '../useEquipmentStyle';
import { weaponCategories } from '../inventorySort';
import { changed, newDrafts, removeLimit, type Choice, type Draft } from './draft';
import { Range, allItems, inRange } from './Range';
import { Results, defaultView, reasonFor } from './Results';
import { Rules } from './Rules';
import { Templates } from './Templates';
import { Review } from './Review';
import './dialog.css';

type Props = Omit<ComponentProps<typeof QuickCleanupDialog>, 'onStage'> & {
  onStage: (review: CleanupReview) => boolean;
};

export const CleanupNextDialog = ({
  session, items: originals, nativeSets, nativeEdits, locks, transfers, codex, scope, startKind, writable,
  bulkEnabled, pendingTotal, onStage, onOpenCommit, onClose,
}: Props) => {
  const input = useMemo(() => cleanupInput(originals, locks, transfers), [originals, locks, transfers]);
  const { items, staged, stagedUnlocks, batches, counts } = input;
  const getStyle = useEquipmentStyle(originals, nativeSets);
  const references = useMemo(() => cleanupReferences(scope, nativeEdits, session, originals),
    [scope, nativeEdits, session, originals]);
  const source = useMemo(() => ({
    nextDialog: true, scope, items: originals, locks, transfers, references: references ?? new Map<number, string>(), getStyle,
    bulkEnabled: bulkEnabled && !!references && !items.some(i => i.kind !== 'scroll' &&
      stagedUnlocks.has(i.uid) && bulkUnlockProtection(i, references)),
  }), [scope, originals, locks, transfers, references, getStyle, bulkEnabled, items, stagedUnlocks]);
  const [rulesRevision, refreshRules] = useReducer(n => n + 1, 0);
  const outdated = useMemo(() => counts.size ? outdatedCleanupKinds(scope, originals, locks, transfers, source)
    : new Set<CleanupKind>(), [counts, source, scope, originals, locks, transfers, rulesRevision]);
  const [kind, setKind] = useState<CleanupKind>(startKind);
  const [drafts, setDrafts] = useState(() => newDrafts(scope, batches));
  const [filters, setFilters] = useState(allItems);
  const [view, setView] = useState(defaultView);
  const [review, setReview] = useState<CleanupReview>();
  const [discard, setDiscard] = useState<'close' | 'commit'>();
  const [notice, setNotice] = useState('');
  const draft = drafts[kind];
  const { current, previous, base, emptyBatch } = draft;
  const { rules, pinned, excluded } = current;
  const edits = cleanupKinds.filter(k => changed(drafts[k]));
  const active = counts.has(kind);
  const update = (active || !!emptyBatch) && (edits.includes(kind) || outdated.has(kind));
  // 首次打开先挂载规则和搜索框，预览与后续输入走同一轮延迟渲染。
  const selection = useMemo(() => ({ kind, current }), [kind, current]);
  const pending = useDeferredValue<typeof selection | null>(selection, null);
  // ＋值在失焦时提交。若由点击核对触发，同步应用，避免按钮在按下和抬起之间被禁用。
  const deferred = pending?.kind !== kind ? null
    : pending.current.rules.keepPlus !== rules.keepPlus ? current : pending.current;
  const resultView = useDeferredValue(view);
  const range = useDeferredValue(filters);
  const busy = deferred !== current || filters !== range || view !== resultView;
  const inventory = useMemo(() => items.filter(i => cleanupKind(i) === kind && !stagedUnlocks.has(i.uid)),
    [items, stagedUnlocks, kind]);
  const parts = useMemo(() => kind === '防具' ? ['头盔', '胸甲', '护手', '腿甲', '足具'].filter(p =>
    inventory.some(i => i.category === p)) : weaponCategories(inventory), [inventory, kind]);
  const groups = useMemo(() => deferred ? planCleanup(inventory, deferred.rules, {
    ...source, staged, pinned: deferred.pinned, excluded: deferred.excluded,
  }) : [], [inventory, deferred, source, staged]);
  const visible = useMemo(() => inRange(groups, range), [groups, range]);
  const previousBatch = batches.get(kind) ?? (update ? emptyBatch : undefined);
  const planned = useMemo(() => cleanupRange(inventory, locks, staged, previousBatch,
    update ? undefined : { uids: [...visible], mode: 'all' }),
    [inventory, locks, staged, previousBatch, update, visible]);
  const manual = [...pinned, ...excluded].filter(uid => visible.has(uid));
  const outside = pinned.size + excluded.size - manual.length;
  const canLock = writable && !!references;
  const canUnlock = canLock && source.bulkEnabled;
  const blocked = !writable ? '当前只读，仅供预览' : !references ? '无法核对配装或备料，已暂停操作'
    : !canUnlock ? '批量解锁不可用，仅可锁定' : '';
  const replace = (next: Draft) => {
    setNotice('');
    setDrafts(all => ({ ...all, [kind]: next }));
  };
  const change = (next: Choice) => replace({
    ...draft, previous: changed({base: current, current: next}) ? current : draft.previous, current: next,
  });
  const cancelLimit = () => {
    try {
      replace(removeLimit(scope, kind, draft));
      if (current.limitSource === 'local') {
        refreshRules();
        setNotice(active ? '件数限制已取消，请核对更新原清单。' : '已保存本存档的' + kind + '规则，其他条件不变。');
      } else if (current.limitSource) {
        setNotice('模板已取消件数限制，其他条件不变。');
      }
    } catch {
      setNotice('未能取消件数限制。请检查本地存储或重开快速清理后再试。');
    }
  };
  const adjust = (reset: number[], row?: CleanupRow) => {
    const next = { ...current, pinned: new Set(pinned), excluded: new Set(excluded) };
    for (const uid of reset) { next.pinned.delete(uid); next.excluded.delete(uid); }
    if (row && !row.protected && !pinned.has(row.item.uid) && !excluded.has(row.item.uid)) {
      (row.keep ? next.excluded : next.pinned).add(row.item.uid);
    }
    change(next);
  };
  const check = (onlyLock: boolean) => {
    if (!canLock || busy) return;
    if (!update && !visible.size) return;
    const next = prepareReview(source, {
      nextDialog: source.nextDialog, kind, rules, pinned, excluded, emptyBatch: update ? emptyBatch : undefined,
      stage: update ? undefined : { uids: [...visible], mode: onlyLock || !canUnlock ? 'lock' : 'all' },
    }, groups.flatMap(group => {
      const kept = group.rows.find(row => row.keep);
      return group.rows.map(row => ({ ...row, reason: reasonFor(row, rules, kept) }));
    }));
    if (!next) return setNotice('清单或保护状态已变化，无法核对。请先检查原清单。');
    if (!next.changes.length && !update && !next.promoted) {
      return setNotice(onlyLock ? '当前范围没有需要新增锁定的物品。' : '当前范围没有需要加入清单的新操作。');
    }
    setNotice('');
    setReview(next);
  };
  const apply = () => {
    if (!review || !canLock) return;
    if (!onStage(review)) {
      setNotice('未能更新清单。请返回检查保护状态和本地存储，再重新核对。');
      return;
    }
    const { lock, unlock, result } = review;
    // 确认后分类规则有了独立副本。保留选中的模板，但不让后续更新模板同时更改已确认的基线。
    const saved: Choice = rules.limit ? { ...current, template: undefined, limitSource: 'local' } : current;
    replace({ base: saved, current: current.template ? current : saved,
      previous: changed(draft) ? { ...base, limitSource: undefined } : undefined,
      emptyBatch: lock + unlock ? undefined : result.batch });
    setNotice(kind + '清单已更新，锁定 ' + lock + ' 件，解锁 ' + unlock + ' 件。可在写入清单中撤销。');
    setReview(undefined);
  };
  const close = () => {
    if (review) { setReview(undefined); setNotice(''); }
    else if (edits.length) setDiscard('close');
    else onClose();
  };
  const skippedOnly = review && !update && review.changes.every(c => c.action === '安全跳过') && !review.promoted;
  const disabled = busy || !canLock || (!update && !visible.size);
  const editor = <Dialog open hideCloseButton className="panel cn-dialog" onClose={close} ariaLabel="快速清理">
    <header className="cn-line">
      <h2>快速清理</h2>
      <div inert={!!review}>
        <SegmentedControl<CleanupKind> size="sm" ariaLabel="清理分类" value={kind}
          options={cleanupKinds.map(k => ({value:k, label:k + (edits.includes(k) ? ' · 已调整' :
            outdated.has(k) ? ' · 待更新' : counts.has(k) ? ' · ' + counts.get(k) : '')}))}
          onChange={k => { setKind(k); setFilters(allItems); setView(defaultView); setNotice(''); }} />
      </div>
      <Button variant="ghost" iconOnly size="sm" aria-label={review ? '返回预览' : '关闭快速清理'} onClick={close}><X size={18} /></Button>
    </header>
    <div className="cn-body">
      <aside key={kind} className="cn-rules" inert={!!review}>
        <div className="cn-line">
          <strong>保留规则</strong>
          <div className="cn-inline">
            {previous && <Button size="sm" variant="ghost" title="只改变预览，核对确认后才更新清单"
              onClick={() => change(previous)}><Undo2 size={14}/>{edits.includes(kind) ? '撤销调整' : '恢复上次调整'}</Button>}
            <Button size="sm" variant="ghost" onClick={() => change({...current, rules: initialRules(kind), template: undefined, limitSource: undefined})}>恢复默认</Button>
          </div>
        </div>
        <Templates kind={kind} rules={rules} selected={current.template}
          limitSource={current.limitSource} onRemoveLimit={cancelLimit}
          onSelect={(rules, template) => change({ ...current, rules, template, limitSource: template ? { id: template } : undefined })}/>
        <Rules kind={kind} rules={rules} getStyle={getStyle} inventory={inventory} codex={codex}
          onChange={rules => change({ ...current, rules, template: undefined })} />
      </aside>
      <div className="cn-results" hidden={!!review} aria-busy={busy}>
        <Range kind={kind} parts={parts} value={filters} onChange={next => { setFilters(next); setNotice(''); }}/>
        {busy && <div className="cn-progress" role="status"><Spinner size={16} label="" />正在更新预览…</div>}
        {deferred && <Results key={kind} filter={view} deferred={resultView} setFilter={setView}
          planned={planned} update={update} groups={groups} visible={visible} staged={staged} locks={locks}
          pinned={deferred.pinned} excluded={deferred.excluded} rules={deferred.rules} disabled={busy}
          viewKey={JSON.stringify([range, deferred.rules])} canUnlock={canUnlock} canLock={canLock}
          onFlip={row => adjust([row.item.uid], row)}>
          {outside > 0 && <small>范围外另有 {outside} 件手动调整</small>}
          {manual.length > 0 && <Button variant="ghost" size="sm" disabled={busy}
            onClick={() => adjust(manual)}>重置范围内调整 ({manual.length})</Button>}
        </Results>}
      </div>
      {review && <Review review={review} />}
    </div>
    <footer className="cn-line">
      {review ? <>
        <small role="status">{notice || (skippedOnly ? '没有可加入的操作。请扩大范围，包含同组保留件。'
          : rules.keepOneIfAllExcluded && rules.excludedStars.length ? '按旧规则整件排除，同组都被排除时择优留一件。'
          : rules.requireSelectedStars && rules.stars.length && rules.preference === 'quality'
          ? '每种命中的星号组合分别比较品质。'
          : '确认后保存本分类规则。写入存档前仍可撤销清单中的操作。')}</small>
        <div className="cn-inline">
          <Button size="sm" onClick={close}>返回调整</Button>
          <Button size="sm" variant="primary" disabled={!canLock || skippedOnly || !!notice} onClick={apply}>
            {update ? '确认更新清单' : '加入写入清单'}
          </Button>
        </div>
      </> : <>
        <div role="status">
          <strong>{blocked || (update ? '更新' + kind + '原范围 · 不受当前搜索和筛选限制'
            : edits.length ? edits.join('、') + '已调整 · 尚未加入写入清单' : '预览不会写入存档')}</strong>
          <small>{notice || (update ? '确认本次调整后，可继续追加当前范围。'
            : filters.search.trim() ? '搜索已限定本次范围。清空搜索可恢复原范围。'
            : '保留件锁定，清理件解锁，物品仍在游戏内。')}</small>
        </div>
        <div className="cn-inline">
          {pendingTotal > 0 && <Button size="sm" onClick={() => edits.length ? setDiscard('commit') : onOpenCommit()}>
            查看写入清单 ({pendingTotal})</Button>}
          {edits.includes(kind) && <Button size="sm" variant="ghost" onClick={() => change(base)}>放弃调整</Button>}
          {!update && canUnlock && <Button size="sm" disabled={disabled} onClick={() => check(true)}>仅核对锁定</Button>}
          <Button size="sm" variant="primary" disabled={disabled} onClick={() => check(false)}>
            {update ? '核对更新' : !canUnlock ? '核对锁定' : active ? '核对追加' : '核对变更'}
          </Button>
        </div>
      </>}
    </footer>
  </Dialog>;

  return <>
    {editor}
    {discard && <ConfirmDialog
      open
      danger
      title="要放弃未确认的调整吗？"
      message={edits.join('、') + '的调整尚未确认。放弃后，已确认的写入清单不受影响。'}
      cancelLabel="继续编辑"
      confirmLabel={discard === 'close' ? '放弃调整并关闭' : '放弃调整并查看清单'}
      onCancel={() => setDiscard(undefined)}
      onConfirm={discard === 'close' ? onClose : onOpenCommit}
    />}
  </>;
};
