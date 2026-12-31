import { Button, Dialog } from '@chrislincp/air-ui';
import type { LoadedSnapshotPayload, ProfileChoice } from '../types';
import { loadBuildLibrary } from '../storage/builds';

export function saveKind(live: boolean | undefined, backup: boolean) {
  return live ? 'Steam 活动档' : backup ? '独立副本' : '手动存档';
}

export const SaveTarget = ({ save }: { save: LoadedSnapshotPayload }) => (
  <div className="save-target">
    <strong>将覆盖{saveKind(save.is_live_steam_save, save.is_backup_copy)}</strong>
    <div className="candidate-path">{save.save_path}</div>
  </div>
);

export type SessionAction =
  | { kind: 'discard'; pendingDraft: boolean; path?: string; action: () => void }
  | { kind: 'profile'; choice: ProfileChoice; select: (scope: string | null) => void };

interface SessionDialogProps {
  action: SessionAction;
  count: number;
  onDismiss: () => void;
}

export const SaveSessionDialog = ({ action, count, onDismiss }: SessionDialogProps) => {
  return (
    <Dialog open hideCloseButton ariaLabel="存档操作确认" className="panel session-dialog" onClose={onDismiss}>
      {action.kind === 'discard' ? (
        <>
          <h2>{action.path ? '切换或重读存档' : '关闭当前存档'}</h2>
          {action.path && <div className="candidate-path">{action.path}</div>}
          {action.pendingDraft && <p className="danger-box">本地方案保存失败，继续将丢失未保存的修改。可取消并回工坊重试保存。</p>}
          {count > 0 && <p>继续后将撤销 {count} 项暂存修改。取消可返回当前存档。</p>}
          <div className="session-actions" data-air-density="default">
            <Button onClick={onDismiss}>取消</Button>
            <Button variant="primary" onClick={action.action}>{action.pendingDraft ? '丢弃修改并继续' : '撤销暂存并继续'}</Button>
          </div>
        </>
      ) : (
        <>
          <h2>
            {action.choice.reason
              ? '游戏版本或存档结构变化'
              : `确认存档所属角色${action.choice.level != null ? ' · Lv.' + action.choice.level : ''}`}
          </h2>
          <div className="candidate-path">{action.choice.save_path}</div>
          <p>
            {action.choice.reason ??
              '无法自动判断这份存档属于哪个角色。如果是同一角色的新进度，请沿用对应资料。更换角色或无法确定时，请新建独立资料。'}
          </p>
          <div className="candidate-list">
            {action.choice.profiles.map(profile => {
              const plans = loadBuildLibrary(profile.scope)?.plans;
              return (
                <div className="candidate-row" key={profile.scope}>
                  <div>
                    <strong>{profile.last_seen ? '角色 · ' + profile.scope.slice(-6) : '已有角色资料'}</strong>
                    {profile.level != null && ' · Lv.' + profile.level}
                    <div className="page-desc">
                      {profile.last_seen > 0 && new Date(profile.last_seen).toLocaleString('zh-CN') + ' · '}
                      {plans ? plans.length + ' 套配装' : '配装待读取'}
                      {plans?.length ? ' · ' + plans[0].draft.name : ''}
                    </div>
                  </div>
                  <Button size="sm" onClick={() => action.select(profile.scope)}>沿用资料</Button>
                </div>
              );
            })}
          </div>
          <p className="page-desc">配装、模板、清理规则、锁定记录和备份按角色独立保存。选择资料不会修改游戏文件。</p>
          <div className="session-actions" data-air-density="default">
            <Button onClick={onDismiss}>取消</Button>
            <Button variant="primary" onClick={() => action.select(null)}>新建独立资料</Button>
          </div>
        </>
      )}
    </Dialog>
  );
};
