import { MultiSelectCombobox, type SelectOption } from './Select';
import type { EnhancedArtMode } from './WeaponMark';

interface ArtConfig {
  mainWeaponEnhancedArtMode?: EnhancedArtMode;
  mainWeaponEnhancedArts?: string[];
}

// 旧版「无强化武技」下的残留名称从未参与筛选，不能在升级后重新启用。
export function readSolverArts({ mainWeaponEnhancedArtMode, mainWeaponEnhancedArts }: ArtConfig) {
  if (mainWeaponEnhancedArtMode === 'none' || !Array.isArray(mainWeaponEnhancedArts)) return [];
  return mainWeaponEnhancedArts;
}

export function solverArtNotice(scope: 'set' | 'stat_cap', { id, config }: { id: string; config: ArtConfig }) {
  const mode = config.mainWeaponEnhancedArtMode;
  if (mode !== 'none' && mode !== 'has') return '';
  if (readSolverArts(config).length) return '';

  // 只记录已提示的模板，保留旧模板原文，直到玩家主动覆盖保存。
  const key = `nioh3_solver_art_notice_v1:${scope}:${id}`;
  try {
    if (localStorage.getItem(key) === mode) return '';
    localStorage.setItem(key, mode);
  } catch {
    // 本地存储不可用时仍要让玩家知道本次放宽了条件。
  }
  return `旧模板的「${mode === 'none' ? '无强化武技' : '任意强化武技'}」已调整为「不限」，可在进阶筛选中指定武技。`;
}

const unrestricted = { value: 'mode:any', label: '不限' };

interface SolverArtSelectProps {
  selected: string[];
  options: readonly SelectOption<string>[];
  onChange: (names: string[]) => void;
}

export function SolverArtSelect({ selected, options, onChange }: SolverArtSelectProps) {
  return (
    <MultiSelectCombobox
      label="主武器强化武技"
      logicHint="多选 · 任一命中"
      placeholder="不限"
      emptyLabel="当前武器无匹配强化武技"
      options={[unrestricted, ...options]}
      maxVisible={options.length + 1}
      selected={selected}
      onSelectedChange={next => {
        if (next.includes(unrestricted.value)) {
          if (selected.length) onChange([]);
          return;
        }
        onChange(next);
      }}
    />
  );
}
