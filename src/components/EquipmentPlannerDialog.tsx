import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Loader2,
  Lock,
  Play,
  Search,
  Sparkles,
  Square,
  Unlock,
  Wrench,
  X,
} from 'lucide-react';
import {
  cancelEquipmentPlan,
  inspectEquipmentPlanner,
  planEquipmentGraceRoute,
} from '../api';
import { Dialog } from './Dialog';
import type {
  EquipmentGracePlanResponse,
  EquipmentInspectPayload,
  InventoryItem,
} from '../types';

interface EquipmentPlannerDialogProps {
  item: InventoryItem;
  initialTargetGraceName?: string;
  onClose: () => void;
}

type ModalTab = 'grace' | 'ordinary';

export const EquipmentPlannerDialog = ({ item, initialTargetGraceName, onClose }: EquipmentPlannerDialogProps) => {
  const dialog = useRef<HTMLDialogElement>(null);
  const [inspect, setInspect] = useState<EquipmentInspectPayload | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [tab, setTab] = useState<ModalTab>('grace');
  const [allowedOrdinarySlots, setAllowedOrdinarySlots] = useState<number[]>([]);
  const [selectedGraceId, setSelectedGraceId] = useState<number | null>(null);
  const [graceQuery, setGraceQuery] = useState('');
  const [includeManuals, setIncludeManuals] = useState(false);

  const [selectedOrdinarySlot, setSelectedOrdinarySlot] = useState<number | null>(null);
  const [ordinaryQuery, setOrdinaryQuery] = useState('');

  const [planning, setPlanning] = useState(false);
  const [planError, setPlanError] = useState<string | null>(null);
  const [graceResult, setGraceResult] = useState<EquipmentGracePlanResponse | null>(null);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  useEffect(() => {
    let alive = true;
    setLoadError(null);
    setInspect(null);
    setGraceResult(null);
    setPlanError(null);
    inspectEquipmentPlanner(item)
      .then((payload) => {
        if (!alive) return;
        setInspect(payload);
        const canGrace = payload.grace_info?.status === 'preview';
        setTab(canGrace ? 'grace' : 'ordinary');
        const firstEditable = payload.slots.find((s) => s.editable_ordinary)?.slot ?? null;
        setSelectedOrdinarySlot(firstEditable);
        // Default: open 1st editable ordinary slot so user can break cycles immediately if needed, or let them toggle
        const defaultAllowed = firstEditable != null ? [firstEditable] : [];
        setAllowedOrdinarySlots(defaultAllowed);
        if (initialTargetGraceName && payload.grace_info?.status === 'preview') {
          const match = payload.grace_info.targets.find((g) => g.name === initialTargetGraceName);
          if (match) {
            setSelectedGraceId(match.effect_id);
            setPlanning(true);
            planEquipmentGraceRoute(item, {
              target_grace_effect_id: match.effect_id,
              allowed_ordinary_slots: defaultAllowed,
              include_manual_options: false,
              max_steps: 33,
            })
              .then((resp) => {
                if (alive) setGraceResult(resp);
              })
              .catch((err) => {
                if (alive) setPlanError(err instanceof Error ? err.message : String(err));
              })
              .finally(() => {
                if (alive) setPlanning(false);
              });
          }
        }
      })
      .catch((err) => {
        if (!alive) return;
        setLoadError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
      void cancelEquipmentPlan();
    };
  }, [item, initialTargetGraceName]);

  const toggleAllowedSlot = (slot: number) => {
    setAllowedOrdinarySlots((prev) =>
      prev.includes(slot) ? prev.filter((s) => s !== slot) : [...prev, slot],
    );
  };

  const filteredGraces = useMemo(() => {
    const list = inspect?.grace_info?.targets ?? [];
    const q = graceQuery.trim().toLowerCase();
    return q ? list.filter((g) => g.name.toLowerCase().includes(q)) : list;
  }, [inspect, graceQuery]);

  const activeOrdinarySlotObj = useMemo(
    () => inspect?.slots.find((s) => s.slot === selectedOrdinarySlot) ?? null,
    [inspect, selectedOrdinarySlot],
  );

  const filteredOrdinaryOptions = useMemo(() => {
    const list = activeOrdinarySlotObj?.temper_options ?? [];
    const q = ordinaryQuery.trim().toLowerCase();
    return q ? list.filter((o) => o.name.toLowerCase().includes(q)) : list;
  }, [activeOrdinarySlotObj, ordinaryQuery]);

  const runGracePlan = async () => {
    if (!inspect?.grace_info || selectedGraceId == null) return;
    setPlanning(true);
    setPlanError(null);
    try {
      const resp = await planEquipmentGraceRoute(item, {
        target_grace_effect_id: selectedGraceId,
        allowed_ordinary_slots: allowedOrdinarySlots,
        include_manual_options: includeManuals,
        max_steps: 33,
      });
      setGraceResult(resp);
    } catch (err) {
      setPlanError(err instanceof Error ? err.message : String(err));
    } finally {
      setPlanning(false);
    }
  };

  const roleBadge = (role: string) => {
    switch (role) {
      case 'grace':
        return '恩宠';
      case 'set':
        return '套装';
      case 'fixed':
        return '固有';
      case 'star':
        return '★星号';
      case 'locked':
        return '不可加工';
      default:
        return '可加工';
    }
  };

  const hasGraceSection = Boolean(inspect?.grace_info);

  return (
    <Dialog
      ref={dialog}
      className="panel scroll-planner-dialog"
      aria-labelledby="equip-planner-title"
      onDismiss={() => {
        void cancelEquipmentPlan();
        onClose();
      }}
    >
      <div className="scroll-planner-head">
        <div className="scroll-planner-title-row">
          <Wrench size={17} style={{ color: 'var(--accent)' }} />
          <h2 id="equip-planner-title" className={`r-text-${Math.min(5, item.rarity)}`}>
            锻造铺洗词条规划 · {item.name}
          </h2>
          <span className="tag" data-tone="muted">
            Lv.{item.level}{item.plus_value > 0 ? ` (+${item.plus_value})` : ''}
          </span>
          {inspect?.grace_info && (
            <span className="tag" data-tone="accent">
              当前：{inspect.grace_info.current.name}
            </span>
          )}
          {inspect?.grace_info?.next_offer && (
            <span className="tag" data-tone="brass">
              下个候选：{inspect.grace_info.next_offer.name}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {hasGraceSection && (
            <div className="segmented" role="tablist" aria-label="装备洗练模式">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'grace'}
                aria-pressed={tab === 'grace'}
                onClick={() => setTab('grace')}
              >
                <Sparkles size={12} /> 恩宠洗练路径
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'ordinary'}
                aria-pressed={tab === 'ordinary'}
                onClick={() => setTab('ordinary')}
              >
                <Wrench size={12} /> 普通词条加工池
              </button>
            </div>
          )}
          <button
            type="button"
            className="quiet sm"
            aria-label="关闭装备洗词条规划"
            onClick={() => {
              void cancelEquipmentPlan();
              onClose();
            }}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {loadError ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {loadError}
        </div>
      ) : !inspect ? (
        <div className="scroll-planner-empty scroll-planner-loading">
          <Loader2 size={22} className="scroll-spinner" />
          <div>正在读取锻造铺加工规则与恩宠序列…</div>
        </div>
      ) : !inspect.supported ? (
        <div className="danger-box" style={{ margin: '0.8rem 0' }}>
          <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
          {inspect.unsupported_reason ?? '该装备暂不支持锻造铺洗词条规划。'}
        </div>
      ) : tab === 'grace' && inspect.grace_info ? (
        <div className="scroll-planner-body">
          {/* Left Column: Ordinary slot seed-shift toggles + Target Grace selector */}
          <div className="scroll-planner-left">
            <section className="scroll-planner-card scroll-slots-compact-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span>槽位保护（解锁普通槽用于跳循环）</span>
                <span style={{ fontSize: '0.71rem', color: 'var(--subtle)', fontVariantNumeric: 'tabular-nums' }}>
                  Seed 0x{inspect.item_seed.toString(16).toUpperCase().padStart(8, '0')}
                </span>
              </div>
              <div className="scroll-slot-compact-list">
                {inspect.slots.map((sl) => {
                  const allowed = allowedOrdinarySlots.includes(sl.slot);
                  return (
                    <div
                      key={sl.slot}
                      className={`scroll-slot-compact-row${sl.editable_ordinary && !allowed ? ' is-protected' : ''}`}
                    >
                      <span className="scroll-slot-idx">槽{sl.slot + 1}</span>
                      <span
                        className={`scroll-slot-name ${
                          sl.role === 'grace'
                            ? 'affix-grace'
                            : sl.role === 'star'
                              ? 'affix-star'
                              : ''
                        }`}
                        title={`${sl.name}${sl.formatted_value ? ` ${sl.formatted_value}` : ''}`}
                      >
                        {sl.role === 'star' ? '★' : ''}
                        {sl.name}
                      </span>
                      {sl.formatted_value && (
                        <strong className="scroll-slot-val">{sl.formatted_value}</strong>
                      )}
                      {sl.editable_ordinary ? (
                        <button
                          type="button"
                          className={`quiet sm scroll-prot-icon${!allowed ? ' is-protected' : ''}`}
                          title={allowed ? '允许加工改动以跳循环（点击改为保护）' : '已保护不动（点击允许改动变种子）'}
                          aria-pressed={!allowed}
                          onClick={() => toggleAllowedSlot(sl.slot)}
                        >
                          {allowed ? <Unlock size={11} /> : <Lock size={11} />}
                        </button>
                      ) : (
                        <span className="scroll-slot-badge">{roleBadge(sl.role)}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="scroll-planner-card scroll-target-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span>目标恩宠（32 种可洗恩宠）</span>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: '0.72rem', color: 'var(--muted)', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={includeManuals}
                    onChange={(e) => setIncludeManuals(e.target.checked)}
                  />
                  含秘传书词条
                </label>
              </div>
              <div className="scroll-search-box">
                <Search size={13} style={{ color: 'var(--subtle)', flex: 'none' }} />
                <input
                  type="search"
                  placeholder="搜索目标恩宠（如：素盏、天照、稻荷…）"
                  value={graceQuery}
                  onChange={(e) => setGraceQuery(e.target.value)}
                />
              </div>
              <div className="scroll-pool-list">
                {filteredGraces.map((gr) => {
                  const isCurrent = gr.effect_id === inspect.grace_info?.current.effect_id;
                  const active = selectedGraceId === gr.effect_id;
                  const directIdx = inspect.grace_info?.direct_sequence.findIndex(
                    (s) => s.effect_id === gr.effect_id,
                  );
                  return (
                    <button
                      key={gr.effect_id}
                      type="button"
                      className={`scroll-pool-item${active ? ' is-selected' : ''}`}
                      onClick={() => setSelectedGraceId(gr.effect_id)}
                    >
                      <span className="affix-grace">{gr.name}</span>
                      <span className="scroll-pool-meta">
                        {isCurrent
                          ? '当前'
                          : directIdx != null && directIdx > 0
                            ? `直洗 ${directIdx} 步`
                            : '需改普通槽'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="scroll-plan-controls">
              <span style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
                已开放 {allowedOrdinarySlots.length} 个普通槽变种子
              </span>
              {planning ? (
                <button type="button" className="danger sm" onClick={() => void cancelEquipmentPlan()}>
                  <Square size={12} /> 取消搜索
                </button>
              ) : (
                <button
                  type="button"
                  className="primary"
                  disabled={selectedGraceId == null || inspect.grace_info.status !== 'preview'}
                  onClick={runGracePlan}
                >
                  <Play size={13} /> 计算最短路径
                </button>
              )}
            </div>
          </div>

          {/* Right Column: Direct Grace Sequence & Shortest BFS Route */}
          <div className="scroll-planner-right">
            {inspect.grace_info.status !== 'preview' && (
              <div className="danger-box">
                <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                {inspect.grace_info.reason}
              </div>
            )}

            {inspect.grace_info.direct_sequence.length > 0 && (
              <section className="scroll-planner-card" style={{ flex: 'none' }}>
                <div className="section-head" style={{ marginBottom: '0.45rem' }}>
                  <span>不改普通词条 · 直洗恩宠序列</span>
                  {inspect.grace_info.cycle_start != null && (
                    <span className="tag" data-tone="muted">
                      第 {inspect.grace_info.cycle_start + 1} 项起循环（周期{' '}
                      {inspect.grace_info.direct_sequence.length - inspect.grace_info.cycle_start}）
                    </span>
                  )}
                </div>
                <div className="grace-chain-wrap">
                  {inspect.grace_info.direct_sequence.map((gr, idx) => (
                    <span key={`${gr.effect_id}-${idx}`} className="grace-chain-node">
                      {idx > 0 && <ArrowRight size={11} style={{ color: 'var(--subtle)' }} />}
                      <span
                        className={`tag${idx === 0 ? '' : ''}`}
                        data-tone={
                          selectedGraceId === gr.effect_id
                            ? 'success'
                            : idx === 0
                              ? 'accent'
                              : 'muted'
                        }
                      >
                        {idx > 0 ? `${idx}. ` : '现: '}
                        {gr.name}
                      </span>
                    </span>
                  ))}
                </div>
              </section>
            )}

            {planError && (
              <div className="danger-box">
                <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                {planError}
              </div>
            )}

            {planning ? (
              <div className="scroll-planner-empty scroll-planner-loading" role="status" aria-live="polite">
                <Loader2 size={26} className="scroll-spinner" />
                <div style={{ fontWeight: 600, color: 'var(--text-strong)' }}>
                  正在 BFS 搜索最短恩宠洗练路径…
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--subtle)' }}>
                  允许改动 {allowedOrdinarySlots.length} 个普通槽（后台线程计算中）
                </div>
                <button
                  type="button"
                  className="danger sm"
                  style={{ marginTop: 6 }}
                  onClick={() => void cancelEquipmentPlan()}
                >
                  <Square size={12} /> 取消搜索
                </button>
              </div>
            ) : !graceResult ? (
              <div className="scroll-planner-empty">
                <Sparkles size={22} style={{ color: 'var(--accent)', opacity: 0.75 }} />
                <div>在左侧选择目标恩宠后点击「计算最短路径」</div>
                <div style={{ fontSize: '0.78rem', color: 'var(--subtle)', maxWidth: 440 }}>
                  如果目标恩宠不在上方直洗循环里，在左侧解锁 1 个可加工的普通词条槽，系统会自动算出「先改哪条普通词条变种子 → 再接候选恩宠」的最短步骤。
                </div>
              </div>
            ) : graceResult.status !== 'found' ? (
              <div className={graceResult.status === 'already_satisfied' ? 'protect-box' : 'danger-box'}>
                {graceResult.status === 'already_satisfied' ? (
                  <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                ) : (
                  <AlertTriangle size={14} style={{ verticalAlign: -2, marginRight: 6 }} />
                )}
                {graceResult.message}
              </div>
            ) : (
              <>
                <div className="protect-box" style={{ marginBottom: 4 }}>
                  <CheckCircle2 size={14} style={{ verticalAlign: -2, marginRight: 6, color: 'var(--success)' }} />
                  <strong>{graceResult.message}</strong>
                  <span style={{ marginLeft: 8, fontSize: '0.74rem', color: 'var(--subtle)' }}>
                    （搜索 {graceResult.expanded_states.toLocaleString()} 状态）
                  </span>
                </div>
                <div className="scroll-steps-table-wrap">
                  <table className="scroll-steps-table">
                    <thead>
                      <tr>
                        <th style={{ width: '4.4rem' }}>步次</th>
                        <th style={{ width: '16%' }}>操作类型</th>
                        <th style={{ width: '42%' }}>锻造铺加工操作</th>
                        <th>步后恩宠与下轮候选</th>
                      </tr>
                    </thead>
                    <tbody>
                      {graceResult.moves.map((mv) => (
                        <tr key={mv.step}>
                          <td><strong>第 {mv.step} 步</strong></td>
                          <td>
                            <span
                              className="tag"
                              data-tone={mv.action_kind === 'grace' ? 'accent' : 'brass'}
                            >
                              {mv.action_kind === 'grace' ? '洗恩宠' : '改普通词条'}
                            </span>
                          </td>
                          <td>
                            <span style={{ fontWeight: 600 }}>
                              槽{mv.slot + 1} →{' '}
                              <span className={mv.action_kind === 'grace' ? 'affix-grace' : undefined}>
                                {mv.effect_name}
                              </span>
                              {mv.formatted_value ? ` ${mv.formatted_value}` : ''}
                            </span>
                          </td>
                          <td>
                            <div style={{ fontSize: '0.78rem' }}>
                              当前：<strong className="affix-grace">{mv.current_grace_name}</strong>
                              {mv.next_grace_offer && (
                                <span style={{ color: 'var(--muted)' }}>
                                  {' '}· 下个候选：{mv.next_grace_offer}
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        /* Ordinary Blacksmith Tempering Pool View */
        <div className="scroll-planner-body">
          <div className="scroll-planner-left">
            <section className="scroll-planner-card scroll-target-card">
              <div className="section-head" style={{ marginBottom: 0 }}>
                <span>选择要加工的词条槽位</span>
              </div>
              <div className="scroll-slot-compact-list" style={{ overflowY: 'auto' }}>
                {inspect.slots.map((sl) => {
                  const selected = selectedOrdinarySlot === sl.slot;
                  return (
                    <button
                      key={sl.slot}
                      type="button"
                      disabled={!sl.editable_ordinary}
                      className={`scroll-pool-item${selected ? ' is-selected' : ''}`}
                      onClick={() => setSelectedOrdinarySlot(sl.slot)}
                    >
                      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                        <span className="scroll-slot-idx">槽{sl.slot + 1}</span>
                        <span
                          className={`scroll-slot-name ${
                            sl.role === 'grace'
                              ? 'affix-grace'
                              : sl.role === 'star'
                                ? 'affix-star'
                                : ''
                          }`}
                        >
                          {sl.role === 'star' ? '★' : ''}
                          {sl.name}
                          {sl.formatted_value ? ` ${sl.formatted_value}` : ''}
                        </span>
                      </span>
                      <span className="scroll-pool-meta">
                        {sl.editable_ordinary
                          ? `${sl.temper_options.length} 条可加工`
                          : roleBadge(sl.role)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>

          <div className="scroll-planner-right">
            {!activeOrdinarySlotObj ? (
              <div className="scroll-planner-empty">
                <Wrench size={22} style={{ color: 'var(--accent)', opacity: 0.75 }} />
                <div>该装备没有可加工的普通词条槽位</div>
              </div>
            ) : (
              <section className="scroll-planner-card" style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <div className="section-head" style={{ marginBottom: 0 }}>
                  <span>
                    槽{activeOrdinarySlotObj.slot + 1}「{activeOrdinarySlotObj.name}」可直接加工的词条（
                    {filteredOrdinaryOptions.length}/{activeOrdinarySlotObj.temper_options.length}）
                  </span>
                </div>
                <div className="scroll-search-box">
                  <Search size={13} style={{ color: 'var(--subtle)', flex: 'none' }} />
                  <input
                    type="search"
                    placeholder="过滤可加工词条名…"
                    value={ordinaryQuery}
                    onChange={(e) => setOrdinaryQuery(e.target.value)}
                  />
                </div>
                <div className="scroll-pool-list" style={{ flex: 1 }}>
                  {filteredOrdinaryOptions.length === 0 ? (
                    <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--subtle)', fontSize: '0.8rem' }}>
                      无匹配可加工词条（可能已被其他槽位的冲突词条或类目上限占用）
                    </div>
                  ) : (
                    filteredOrdinaryOptions.map((opt) => (
                      <div key={opt.effect_id} className="scroll-pool-item" style={{ cursor: 'default' }}>
                        <span>
                          {opt.name}
                          {opt.requires_manual && (
                            <span
                              className="tag"
                              data-tone={opt.manual_unlocked ? 'success' : 'warning'}
                              style={{ marginLeft: 6 }}
                            >
                              {opt.manual_unlocked ? '秘传书（已解锁）' : '需秘传书'}
                            </span>
                          )}
                        </span>
                        <strong className="scroll-pool-meta" style={{ color: 'var(--text-strong)' }}>
                          {opt.formatted_value}
                        </strong>
                      </div>
                    ))
                  )}
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      <div className="scroll-planner-foot">
        <span>规则基线：{inspect?.game_build ?? '待核对'} · 完全离线内置规则</span>
        <span>纯只读锻造铺加工与恩宠路径规划，不修改装备词条或种子</span>
      </div>
    </Dialog>
  );
};
