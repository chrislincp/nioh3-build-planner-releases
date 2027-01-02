export type ItemKind =
  | 'melee_weapon'
  | 'ranged_weapon'
  | 'armor'
  | 'accessory'
  | 'soul_core'
  | 'scroll'
  | 'other';

export type StyleKind = 'samurai' | 'ninja' | 'shared';
export type ArmorWeight = 'light' | 'medium' | 'heavy';
export type ItemLocation = 'backpack' | 'storehouse' | 'scrolls';
export type TemplateScope = 'equipment' | 'soul_cores' | 'scrolls' | 'all';
export interface ItemEffect {
  slot: number;
  prefix: number;
  effect_id: number;
  name: string;
  raw_value: number;
  formatted_value: string;
  is_star: boolean;
  is_grace: boolean;
  is_set_bonus: boolean;
  is_fixed: boolean;
  required_magic?: number;
  finishing_grace_name?: string;
  is_tempered: boolean;
  is_accessory_skill: boolean;
  is_soul_core_special: boolean;
  has_flag_0x08: boolean;
  conflict_pool: number;
  meta_b9: number;
  meta_b10: number;
  recognized: boolean;
  roll_percent?: number;
  tail_1?: number;
}

export interface SoulTalisman {
  item_id: number;
  name: string;
  equip_count: number | null;
}

export interface InventoryItem {
  uid: number;
  inv_index: number;
  location: ItemLocation;
  slot_index: number;
  file_offset: number;
  item_id: number;
  appearance_id: number;
  name: string;
  category_id: number;
  category: string;
  kind: ItemKind;
  style_hint: StyleKind | null;
  armor_weight: ArmorWeight | null;
  base_weight_tenths?: number;
  base_toughness?: number;
  armor_remodel?: [number, number];
  level: number;
  plus_value: number;
  rarity: number;
  rarity_name: string;
  familiarity_raw: number;
  flags1: number;
  flags2: number;
  locked: boolean;
  is_new: boolean;
  is_favourite: boolean;
  is_crucible: boolean;
  enhanced_martial_art_id?: number | null;
  enhanced_martial_art_name?: string | null;
  crucible_martial_art_name?: string | null;
  equipped_samurai_slot: string | null;
  equipped_ninja_slot: string | null;
  equipped_onmyo_seat: string | null;
  soul_core?: {
    yang: SoulTalisman;
    yin: SoulTalisman;
    fixed_effect_ids: [number, number];
    magic_requirements: [number, number];
  };
  referenced_by_sets: string[];
  effects: ItemEffect[];
  grace_name: string | null;
  set_name: string | null;
  star_count: number;
  affix_slot_count: number;
  scroll_residuals?: { slot: number; raw_id: number; roll: number; tail_1: number }[];
  stat_reqs: number[];
  has_unknown_fields: boolean;
  scroll_unlocked: boolean | null;
  scroll_remaining_attempts: number | null;
  scroll_clear_count: number | null;
  scroll_seed?: number | null;
  scroll_revision?: number | null;
  scroll_pity?: number | null;
  scroll_painted?: boolean | null;
  scroll_raw_flags?: number | null;
  scroll_seventh_affix_round?: number;
  item_seed?: number;
  reroll_count?: number;
  item_raw_flags?: number;
}

export interface NativeSetItemRef {
  set_slot: number;
  slot_label: string;
  style: StyleKind;
  item_id: number;
  inv_index: number;
  uid: number;
  name: string;
  category: string;
  level: number;
  plus_value: number;
  rarity: number;
  rarity_name: string;
  is_crucible: boolean;
  enhanced_martial_art_name?: string | null;
  crucible_martial_art_name?: string | null;
  grace_or_set: string | null;
  star_count: number;
  present_in: ItemLocation | null;
  resolved_inv_index: number | null;
}

export interface ActiveSetCount {
  name: string;
  is_grace: boolean;
  equipped_pieces: number;
  effective_pieces: number;
  unlocked_bonuses: string[];
}

export interface NativeEquipmentSet {
  write_issue?: 'attributes' | 'references' | null;
  index: number;
  name: string;
  file_offset: number;
  items: NativeSetItemRef[];
  soul_cores: NativeSetItemRef[];
  attributes: number[] | null;
  shortcuts: (string | null)[][] | null;
  samurai_guardian_spirit_id?: number | null;
  ninja_guardian_spirit_id?: number | null;
  missing_count: number;
  samurai_sets: ActiveSetCount[];
  ninja_sets: ActiveSetCount[];
}

export interface LayoutAnchors {
  scrolls_offset: number | null;
  storehouse_offset: number | null;
  backpack_offset: number;
  equipment_sets_offset: number | null;
  onmyo_box_offset: number | null;
  detection_mode: string;
}

export type Feature = 'locks' | 'transfer' | 'native' | 'rollback' | 'equipment' | 'soul_core' | 'scroll';

export interface CompatibilityReport {
  build: string | null;
  latest_verified: string | null;
  verified: boolean;
  revision: number;
  source: 'bundled' | 'cache' | 'remote';
  mode: 'verified' | 'compatible' | 'read_only';
  disabled: Partial<Record<Feature, string>>;
  planner_warnings: Partial<Record<Feature, string>>;
  reason: string | null;
}

export interface SnapshotCapabilities {
  transfer_enabled: boolean;
  read_only: boolean;
  write_lock_enabled: boolean;
  bulk_unlock_enabled: boolean;
  native_set_write_enabled: boolean;
  lock_bit_verified_live: boolean;
}

export interface SnapshotStats {
  total_items: number;
  backpack_equipment: number;
  backpack_soul_cores: number;
  storehouse_equipment: number;
  scrolls: number;
  equipped_count: number;
  locked_count: number;
  unknown_count: number;
  native_sets_count: number;
  unique_uid_verified: boolean;
  unique_inv_index_verified: boolean;
}

export interface GuardianSpiritState {
  save_id: number;
  name: string;
  style: StyleKind;
  level: number;
  max_level: number;
  unlocked: boolean;
  effects_summary?: string[];
}

export interface CharacterStats {
  level: number;
  attributes: number[];
  initial_attributes: number[];
  amrita?: number | null;
  max_reachable_level?: number;
  samurai_guardian_spirit_id?: number | null;
  ninja_guardian_spirit_id?: number | null;
  guardian_spirits?: GuardianSpiritState[];
}

export interface SaveSnapshot {
  source_label: string;
  fingerprint_sha256: string;
  temper_context?: { difficulty: number } | null;
  checksum_valid: boolean;
  character: CharacterStats | null;
  current_shortcuts: (string | null)[][] | null;
  checksum_seed: number;
  checksum_stored: number;
  catalog_source: string;
  anchors: LayoutAnchors;
  capabilities: SnapshotCapabilities;
  stats: SnapshotStats;
  items: InventoryItem[];
  native_sets: NativeEquipmentSet[];
  native_empty_slots: number[];
}

export interface SetTierBonus {
  pieces: number;
  tier_flags?: number | null;
  prefix: number;
  name: string;
  raw_value: number;
  formatted: string;
}

export interface SetBonusDef {
  set_id: number;
  prefix: number;
  name: string;
  is_grace: boolean;
  bonuses: SetTierBonus[];
}

export interface EffectTemplateDef {
  prefix: number;
  name: string;
  desc: string;
  fmt: string;
  set_id: number;
}

export interface EnhancedMartialArtDef {
  id: number;
  name: string;
  weapon_category: string;
  weapon_label: string;
  style: 'samurai' | 'ninja';
  bias: 'damage' | 'ki_damage' | string;
  desc: string;
}

export interface CodexPayload {
  source: string;
  sets: SetBonusDef[];
  effects: EffectTemplateDef[];
  effect_sources?: Record<number, Record<string, string[]>>;
  consumables: string[];
  enhanced_martial_arts?: EnhancedMartialArtDef[];
  item_count: number;
  variant_count: number;
}

export type LockOrigin =
  | { kind: 'manual' }
  | { kind: 'unknown' }
  | { kind: 'workshop'; name: string }
  | { kind: 'rule'; templates: string[] }
  | { kind: 'loadout'; sources: string[] };

export interface LedgerEntry {
  item_id: number | null;
  uid: number;
  inv_index: number;
  item_name: string;
  origins: LockOrigin[];
  updated_at_ms: number;
}

export interface LockLedger {
  version: number;
  entries: Record<string, LedgerEntry>;
}

export interface BackupMeta {
  game_build: string | null;
  id: string;
  created_at_ms: number;
  reason: string;
  source_path: string;
  sha256: string;
  size_bytes: number;
  changes_count: number;
  changes_summary: string[];
}

export interface GameStatusPayload {
  nioh3_running: boolean;
  is_live_steam_save: boolean;
  current_save_path: string | null;
  watch_enabled: boolean;
}

export interface LockPatchOp {
  uid: number;
  inv_index: number;
  set_locked: boolean;
}

export interface AppliedLockChange {
  uid: number;
  inv_index: number;
  name: string;
  location: ItemLocation;
  slot_index: number;
  flags_file_offset: number;
  flags_before: number;
  flags_after: number;
}

export type TransferDirection = 'to_storehouse' | 'to_backpack';

export interface AppliedTransferChange {
  uid: number;
  inv_index: number;
  name: string;
  from_location: ItemLocation;
  from_slot: number;
  to_location: ItemLocation;
  to_slot: number;
}

export interface StagedTransferOp {
  uid: number;
  inv_index: number;
  direction: TransferDirection;
}

type NativeSlot = Pick<InventoryItem, 'uid' | 'inv_index' | 'item_id'> | null;

export interface NativeLoadout {
  samurai: NativeSlot[];
  ninja: NativeSlot[];
  soul_cores: NativeSlot[];
  attributes: number[];
  shortcuts: (string | null)[][];
  samurai_guardian_spirit_id?: number | null;
  ninja_guardian_spirit_id?: number | null;
}

export type NativeEdit = { index: number; name: string } & (
  | { action: 'rename' }
  | { action: 'create'; base_index: number; loadout: NativeLoadout }
  | { action: 'overwrite'; loadout: NativeLoadout }
);

export interface StagedLock {
  identity?: string;
  replacement?: {uid: number; identity: string};
  locked: boolean;
  workshop?: string;
  cleanup?: boolean;
  cleanupBatch?: import('./storage/cleanupStage').CleanupBatch;
  bulk?: boolean;
}

export interface ApplyStagedRequest {
  cleanup_uids: number[];
  bulk_unlock: boolean;
  save_scope: string;
  workshop_locks: Record<string, string>;
  native_edits: NativeEdit[];
  lock_ops: LockPatchOp[];
  transfer_ops: StagedTransferOp[];
  delete_native_set_indices: number[];
  expected_fingerprint_sha256: string;
}

export interface ApplyStagedResult {
  profile_saved: boolean;
  ledger_saved: boolean;
  compatibility: CompatibilityReport;
  snapshot: SaveSnapshot;
  ledger: LockLedger;
  backups: BackupMeta[];
  backup_created: BackupMeta;
  lock_changes: AppliedLockChange[];
  transfer_changes: AppliedTransferChange[];
  deleted_native_sets: [number, string][];
  old_checksum: number;
  new_checksum: number;
  total_changed_plaintext_bytes: number;
}

export interface RollbackOutcome {
  restored_backup_id: string;
  pre_rollback_backup_id: string;
  target_path: string;
  restored_sha256: string;
}

export interface RollbackResultPayload {
  profile_saved: boolean;
  outcome: RollbackOutcome;
  compatibility: CompatibilityReport;
  snapshot: SaveSnapshot;
  ledger: LockLedger;
  backups: BackupMeta[];
}

export interface SaveChangedEvent {
  path: string;
  sha256: string;
  detected_at_ms: number;
}

export interface ProfileChoice {
  save_path: string;
  fingerprint: string;
  level: number | null;
  reason?: string;
  profiles: { scope: string; level: number | null; last_seen: number }[];
}

export interface ProfileBinding {
  fingerprint: string;
  scope: string | null;
}

export interface LoadedSnapshotPayload {
  is_backup_copy: boolean;
  save_scope: string;
  read_only_reason: string | null;
  compatibility: CompatibilityReport;
  snapshot: SaveSnapshot;
  codex: CodexPayload;
  elapsed_ms: number;
  save_path: string | null;
  is_live_steam_save: boolean;
  ledger: LockLedger;
  backups: BackupMeta[];
}

export interface SaveCandidate {
  label: string;
  path: string;
}

export interface ScrollValueOption {
  raw_value: number;
  label: string;
}

export interface ScrollPoolOption {
  prefix: number;
  name: string;
  category: number;
  conflict_lo: number;
  conflict_hi: number;
  min_raw_value: number;
  max_raw_value: number;
  min_formatted: string;
  max_formatted: string;
  values?: ScrollValueOption[];
  is_star: boolean;
  is_special_pool: boolean;
}

export interface ScrollTargetInput {
  prefix: number;
  min_raw_value: number | null;
  require_star: boolean;
}

export interface ScrollPlanRequest {
  targets: ScrollTargetInput[];
  protected_slots: number[];
  max_steps: number;
  max_nodes: number;
  max_routes: number;
}

export type ScrollAction =
  | { type: 'keep' }
  | { type: 'replace'; slot: number };

export interface FormattedCandidate {
  slot: number;
  effect_id: number;
  prefix: number;
  name: string;
  raw_value: number;
  formatted_value: string;
  roll: number;
  is_star: boolean;
  is_special_pool: boolean;
}

export interface FormattedSlot {
  slot: number;
  prefix: number;
  effect_id: number;
  name: string;
  raw_value: number;
  formatted_value: string;
  roll: number;
  is_fixed: boolean;
  is_star: boolean;
  is_grace: boolean;
  is_special_pool: boolean;
  matched_target: boolean;
}

export interface PaintingTicket {
  pity: number;
  draw: number;
  threshold: number;
  success: boolean;
}

export interface PaintingOutcome {
  eligible: boolean;
  ticket: PaintingTicket;
  will_succeed: boolean;
}

export interface PlanStepDetail {
  round: number;
  action: ScrollAction;
  action_label: string;
  candidates: FormattedCandidate[];
  finishing_triggered?: boolean;
  finishing_grace?: FormattedCandidate | null;
  finishing_new_rarity?: number | null;
  painting_triggered: boolean;
  painting_effect: FormattedCandidate | null;
  resulting_slots: FormattedSlot[];
  matched_targets: number;
}

export interface PlannedRoute {
  complete: boolean;
  total_reroll_steps: number;
  total_clears_including_unlock: number;
  replace_count: number;
  refills_needed: number;
  matched_targets: number;
  target_count: number;
  matched_value_sum: number;
  steps: PlanStepDetail[];
  final_slots: FormattedSlot[];
}

export interface ScrollTrialChoice {
  action: ScrollAction;
  replacement: FormattedCandidate | null;
  painting: FormattedCandidate | null;
}

export interface ScrollTrial {
  slots: FormattedSlot[];
  rarity: number;
  protected_slots: number[];
  history: { choice: ScrollTrialChoice; grace: FormattedCandidate | null }[];
  choices: ScrollTrialChoice[];
  finishing_in: number | null;
  painting_in: number | null;
  keep_painting: FormattedCandidate | null;
  painted: boolean;
  remaining: number;
  refills: number;
}

export interface ScrollInspectPayload {
  game_build: string;
  supported: boolean;
  unsupported_reason: string | null;
  unlocked: boolean;
  painted: boolean;
  remaining_attempts: number;
  clear_count: number;
  pity: number;
  seed_hex: string;
  painting_eligible: boolean;
  painting_clears_needed: number | null;
  unlock_added_slot?: number | null;
  finishing_clears_needed: number | null;
  finishing_grace_name?: string | null;
  finishing_new_rarity?: number | null;
  start_slots: FormattedSlot[];
  next_round_preview: FormattedCandidate[];
  eligible_targets: ScrollPoolOption[];
}

export interface ScrollPlanResponse {
  game_build: string;
  feasible: boolean;
  infeasibility_reason: string | null;
  already_satisfied: boolean;
  requires_unlock_clear: boolean;
  cancelled: boolean;
  searched_nodes: number;
  exact_depth_reached: number;
  painting_clears_needed: number | null;
  next_round_preview: FormattedCandidate[];
  next_round_painting: PaintingOutcome;
  routes: PlannedRoute[];
}

export interface DetectedPaths {
  game_archive_dir: string | null;
  unpacked_dir: string | null;
  has_embedded_catalog: boolean;
  save_candidates: SaveCandidate[];
  recovery_backups: SaveCandidate[];
}

// =========================================================================
// Soul Core Shrine Reroll Planner Types
// =========================================================================

export interface SoulCoreOfferView {
  offer_index: number;
  effect_id: number;
  group_key: number;
  name: string;
  formatted_value: string;
  roll: number;
  raw_value: number;
  is_star: boolean;
}

export interface SoulCoreSlotInspect {
  slot: number;
  effect_id: number;
  group_key: number;
  name: string;
  formatted_value: string;
  is_fixed: boolean;
  is_star: boolean;
  editable: boolean;
  current_offers: SoulCoreOfferView[];
}

export interface SoulCorePoolOption {
  group_key: number;
  name: string;
  is_star: boolean;
  max_formatted_value: string;
  values: { raw_value: number; label: string }[];
  category: number;
  unlocked: boolean;
}

export interface SoulCoreInspectPayload {
  game_build: string;
  supported: boolean;
  unsupported_reason: string | null;
  item_id: number;
  item_seed: number;
  reroll_count: number;
  difficulty: number;
  unlocked_group_count: number;
  slots: SoulCoreSlotInspect[];
  eligible_targets: SoulCorePoolOption[];
}

export interface SoulCoreTarget {
  group_key: number;
  min_raw_value: number | null;
  max_raw_value: number | null;
}

export interface SoulCorePlanRequest {
  targets: SoulCoreTarget[];
  protected_slots: number[];
  max_steps: number;
  max_routes: number;
}

export interface SoulCoreSlotSummary {
  slot: number;
  group_key: number;
  name: string;
  formatted_value: string;
  matched: boolean;
  is_fixed: boolean;
  is_star: boolean;
}

export interface SoulCorePlanStep {
  step: number;
  reroll_count_before: number;
  action_kind: 'refresh' | 'replace' | string;
  target_slot: number | null;
  chosen_offer_index: number | null;
  chosen_effect_name: string | null;
  chosen_value: string | null;
  chosen_is_star: boolean;
  slot_offers: SoulCoreOfferView[];
  slots_after: SoulCoreSlotSummary[];
}

export interface SoulCorePlanRoute {
  total_steps: number;
  replace_count: number;
  refresh_count: number;
  matched_targets: number;
  total_targets: number;
  complete: boolean;
  steps: SoulCorePlanStep[];
}

export interface SoulCorePlanResponse {
  status: string;
  message: string;
  routes: SoulCorePlanRoute[];
  expanded_states: number;
  exact_depth_reached: number;
}

// =========================================================================
// Equipment Blacksmith Tempering & Grace Seeker Types
// =========================================================================

export interface OrdinaryTemperOptionView {
  effect_id: number;
  group_key: number;
  name: string;
  formatted_value: string;
  requires_manual: boolean;
  manual_unlocked: boolean;
}

export interface EquipSlotInspect {
  slot: number;
  group_key: number;
  effect_id: number;
  name: string;
  formatted_value: string;
  role: 'ordinary' | 'grace' | 'set' | 'fixed' | 'star' | 'locked' | string;
  editable_ordinary: boolean;
  temper_options: OrdinaryTemperOptionView[];
}

export interface GraceOptionView {
  effect_id: number;
  group_key: number;
  name: string;
}

export interface GraceSequenceInfo {
  grace_slot: number;
  current: GraceOptionView;
  next_offer: GraceOptionView | null;
  status: 'preview' | 'locked' | 'restricted' | 'unsupported' | string;
  reason: string | null;
  direct_sequence: GraceOptionView[];
  cycle_start: number | null;
  targets: GraceOptionView[];
}

export interface EquipmentInspectPayload {
  game_build: string;
  supported: boolean;
  unsupported_reason: string | null;
  item_id: number;
  item_seed: number;
  reroll_count: number;
  rarity: number;
  difficulty: number;
  slots: EquipSlotInspect[];
  grace_info: GraceSequenceInfo | null;
}

export interface EquipmentGracePlanRequest {
  target_grace_effect_id: number;
  allowed_ordinary_slots: number[];
  include_manual_options: boolean;
  max_steps: number;
}

export interface EquipmentGraceMove {
  step: number;
  action_kind: 'grace' | 'ordinary' | string;
  slot: number;
  effect_id: number;
  effect_name: string;
  formatted_value: string;
  current_grace_name: string;
  next_grace_offer: string | null;
}

export interface EquipmentGracePlanResponse {
  status: string;
  message: string;
  moves: EquipmentGraceMove[];
  expanded_states: number;
}

// =========================================================================
// Single-Stat Extreme Build Planner (单属性极限配装)
// =========================================================================

export interface StatCapTargetOption {
  name: string;
  fmt: string;
  featured: boolean;
  set_sources: number;
  gear_sources: number;
  soul_core_sources: number;
  scroll_sources: number;
  external_sources: number;
  cap_formatted: string | null;
}

export interface StatCapTargetSpec {
  effect_name: string;
  min_threshold_raw?: number | null;
}

export interface StatCapSlotTargetValue {
  effect_name: string;
  current_raw: number;
  current_formatted: string;
  final_raw: number;
  final_formatted: string;
  source_tag: string;
}

export interface StatCapSetTargetBonus {
  effect_name: string;
  bonus_raw: number;
  bonus_formatted: string;
}

export interface StatCapTargetTotal {
  effect_name: string;
  fmt: string;
  build_raw: number;
  build_formatted: string;
  external_raw: number;
  external_formatted: string;
  grand_total_raw: number;
  grand_total_formatted: string;
  effective_total_raw: number;
  effective_total_formatted: string;
  overflow_raw: number;
  overflow_formatted: string | null;
  threshold_raw: number | null;
  threshold_met: boolean | null;
}

export interface StatCapResponseTarget {
  effect_name: string;
  fmt: string;
  target_prefixes: number[];
  stat_cap: StatCapLimitInfo | null;
  threshold_raw: number | null;
  threshold_formatted: string | null;
}

export interface StatCapRequest {
  search_budget?: number;
  power_skill?: boolean;
  clan_toughness?: number;
  effect_name: string;
  targets?: StatCapTargetSpec[];
  style: 'samurai' | 'ninja';
  agility: 'any' | 'B' | 'A' | 'AA';
  toughness?: 'any' | 'B' | 'A' | 'AA';
  allow_toughness_temper?: boolean;
  min_rarity: number;
  location: 'all' | 'backpack';
  locked_only: boolean;
  stat_mode: 'any' | 'fit_current';
  main_weapon_category: string | null;
  main_weapon_enhanced_art_mode?: 'any' | 'has' | 'none';
  main_weapon_enhanced_arts?: string[];
  allow_temper: boolean;
  allow_grace_temper: boolean;
  attributes: [number, number, number, number, number, number, number];
  current_yang?: [number | null, number | null];
  pinned_slots?: Record<string, number>;
  pinned_scroll_key?: string | null;
  secondary_effect_name?: string | null;
  primary_threshold_raw?: number | null;
}

export interface StatCapLimitInfo {
  cap_raw: number;
  cap_formatted: string;
  label: string;
}

export interface StatCapExternalSource {
  category: 'guardian_spirit' | 'clan' | 'title' | 'passive_skill' | string;
  category_label: string;
  name: string;
  value_raw: number;
  value_formatted: string;
  detail: string;
  has_downside: boolean;
  downside_note: string | null;
  guardian_spirit_save_id?: number | null;
  unlocked?: boolean | null;
  current_level?: number | null;
  max_level?: number | null;
  current_value_formatted?: string | null;
}

export interface StatCapExternalSummary {
  total_raw: number;
  total_formatted: string;
  sources: StatCapExternalSource[];
}

export interface StatCapCombatBuff {
  id: string;
  category: 'onmyo_ninjutsu' | 'conditional' | 'set_trigger' | string;
  category_label: string;
  name: string;
  value_raw: number;
  value_formatted: string;
  condition_note: string;
  from_current_build: boolean;
  is_reference: boolean;
  exclusive_group?: string | null;
}

export interface StatCapSlotContribution {
  slot_key: string;
  slot_label: string;
  item_uid: number | null;
  item_id: number | null;
  item_name: string;
  item_rarity: number | null;
  item_level: number | null;
  item_plus: number | null;
  set_name: string | null;
  current_raw: number;
  current_formatted: string;
  final_raw: number;
  final_formatted: string;
  source_tag: string;
  action_hint: string | null;
  grace_from: string | null;
  grace_to: string | null;
  can_open_planner: 'equipment' | 'soul_core' | 'scroll' | null;
  scroll_stable_key: string | null;
  is_pinned: boolean;
  secondary_final_raw?: number | null;
  secondary_final_formatted?: string | null;
  secondary_source_tag?: string | null;
  target_contributions?: StatCapSlotTargetValue[];
}

export interface StatCapSetActivation {
  set_name: string;
  is_grace: boolean;
  pieces: number;
  effective_pieces: number;
  bonus_raw: number;
  bonus_formatted: string;
  tier_details: string[];
  secondary_bonus_raw?: number | null;
  secondary_bonus_formatted?: string | null;
  target_bonuses?: StatCapSetTargetBonus[];
}

export interface StatCapBuildResult {
  truncated?: boolean;
  total_raw: number;
  total_formatted: string;
  from_sets_raw: number;
  from_sets_formatted: string;
  from_gear_raw: number;
  from_gear_formatted: string;
  from_scroll_raw: number;
  from_scroll_formatted: string;
  from_soul_cores_raw: number;
  from_soul_cores_formatted: string;
  external_raw: number;
  external_formatted: string;
  grand_total_raw: number;
  grand_total_formatted: string;
  effective_total_raw: number;
  effective_total_formatted: string;
  overflow_raw: number;
  overflow_formatted: string | null;
  has_minus_one: boolean;
  agility: string | null;
  weight_ratio: number | null;
  toughness?: number | null;
  toughness_grade?: string | null;
  toughness_potential?: number | null;
  toughness_planned?: number | null;
  scroll_toughness_target?: number | null;
  scroll_toughness_max?: number | null;
  replaces_scroll_toughness?: boolean;
  toughness_potential_grade?: string | null;
  toughness_met?: boolean | null;
  action_count: number;
  active_sets: StatCapSetActivation[];
  slots: StatCapSlotContribution[];
  threshold_met?: boolean | null;
  secondary_total_raw?: number | null;
  secondary_total_formatted?: string | null;
  secondary_external_raw?: number | null;
  secondary_external_formatted?: string | null;
  secondary_grand_total_raw?: number | null;
  secondary_grand_total_formatted?: string | null;
  target_totals?: StatCapTargetTotal[];
}

export interface StatCapGapItem {
  slot_label: string;
  detail: string;
  gap_raw: number;
  gap_formatted: string;
}

export interface StatCapResponse {
  game_build: string;
  effect_name: string;
  fmt: string;
  target_prefixes: number[];
  targets?: StatCapResponseTarget[];
  stat_cap: StatCapLimitInfo | null;
  external: StatCapExternalSummary;
  combat_buffs: StatCapCombatBuff[];
  secondary_effect_name?: string | null;
  secondary_fmt?: string | null;
  primary_threshold_raw?: number | null;
  primary_threshold_formatted?: string | null;
  theoretical: StatCapBuildResult;
  inventory_potential: StatCapBuildResult | null;
  inventory_as_is: StatCapBuildResult | null;
  gaps: StatCapGapItem[];
  note: string;
}
