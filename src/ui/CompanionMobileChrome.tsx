import React, { useEffect, useState } from 'react';
import './companion-mobile.css';

export type CompanionTabKey =
  | 'chat'
  | 'cards'
  | 'personas'
  | 'presets'
  | 'lorebooks'
  | 'memory'
  | 'state';

const TAB_LABELS: Record<CompanionTabKey, string> = {
  chat: '正文',
  cards: '角色卡',
  personas: '玩家人设',
  presets: '预设',
  lorebooks: '世界书',
  memory: '记忆与规划',
  state: '状态与设置',
};

export interface CompanionMobileHeaderProps {
  tab: CompanionTabKey;
  onSelectTab: (tab: CompanionTabKey) => void;
  cardName: string;
  avatarDataUrl?: string;
  rpEnabled: boolean;
  desktopOnline: boolean;
  turnCount: number;
  cardCount: number;
  userName: string;
  presetCount: number;
  lorebookCount: number;
  memoryActive: boolean;
  onRefresh: () => void;
  onToggleRp: () => void;
  onLogout?: () => void;
}

export const CompanionMobileHeader: React.FC<CompanionMobileHeaderProps> = ({
  tab,
  onSelectTab,
  cardName,
  avatarDataUrl,
  rpEnabled,
  desktopOnline,
  turnCount,
  cardCount,
  userName,
  presetCount,
  lorebookCount,
  memoryActive,
  onRefresh,
  onToggleRp,
  onLogout,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);

  const handlePickTab = (next: CompanionTabKey) => {
    onSelectTab(next);
    setMenuOpen(false);
  };

  const dotClass = !rpEnabled ? 'is-paused' : desktopOnline ? 'is-online' : 'is-offline';
  const dotTitle = !rpEnabled
    ? 'RP 已暂停'
    : desktopOnline
      ? 'RP 运行中 · 电脑在线'
      : 'RP 运行中 · 等待电脑 /rp 窗口';

  return (
    <>
      <header className="cm-header">
        <div className="cm-header-left">
          {tab === 'chat' ? (
            <>
              {avatarDataUrl ? (
                <img src={avatarDataUrl} alt={cardName} className="cm-avatar" />
              ) : (
                <span aria-hidden="true" style={{ fontSize: 18 }}>🕯️</span>
              )}
              <div className="cm-title-wrap">
                <span className="cm-title">{cardName}</span>
                <span className={`cm-status-dot ${dotClass}`} title={dotTitle} aria-label={dotTitle} />
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                className="cm-back-btn"
                onClick={() => handlePickTab('chat')}
              >
                ← 正文
              </button>
              <span className="cm-title">{TAB_LABELS[tab]}</span>
            </>
          )}
        </div>

        <div className="cm-header-actions">
          <button
            type="button"
            className="cm-icon-btn"
            onClick={onRefresh}
            title="同步最新楼层与状态"
            aria-label="刷新"
          >
            ↻
          </button>
          <button
            type="button"
            className={`cm-icon-btn ${menuOpen ? 'is-active' : ''}`}
            onClick={() => setMenuOpen((v) => !v)}
            title="打开导航菜单"
            aria-label={menuOpen ? '关闭菜单' : '打开菜单'}
            aria-expanded={menuOpen}
          >
            {menuOpen ? '✕' : '☰'}
          </button>
        </div>
      </header>

      {menuOpen && (
        <div
          className="cm-menu-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="手机导航菜单"
          onClick={() => setMenuOpen(false)}
        >
          <div className="cm-menu-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="cm-menu-status-row">
              <span>{rpEnabled ? 'RP 运行中' : 'RP 已暂停'}</span>
              <span style={{ color: desktopOnline ? '#5d9b67' : '#d0873c' }}>
                {desktopOnline ? '● 电脑侧栏在线 · E2E 加密' : '● 电脑侧栏离线（仅可阅读）'}
              </span>
            </div>

            <div className="cm-menu-grid">
              <button
                type="button"
                className={`cm-menu-item ${tab === 'chat' ? 'is-active' : ''}`}
                onClick={() => handlePickTab('chat')}
              >
                <span>📖 正文</span>
                <span className="cm-menu-item-meta">{turnCount} 轮</span>
              </button>
              <button
                type="button"
                className={`cm-menu-item ${tab === 'cards' ? 'is-active' : ''}`}
                onClick={() => handlePickTab('cards')}
              >
                <span>🎭 角色卡</span>
                <span className="cm-menu-item-meta">{cardCount}</span>
              </button>
              <button
                type="button"
                className={`cm-menu-item ${tab === 'personas' ? 'is-active' : ''}`}
                onClick={() => handlePickTab('personas')}
              >
                <span>👤 玩家</span>
                <span className="cm-menu-item-meta">{userName || 'User'}</span>
              </button>
              <button
                type="button"
                className={`cm-menu-item ${tab === 'presets' ? 'is-active' : ''}`}
                onClick={() => handlePickTab('presets')}
              >
                <span>📝 预设</span>
                <span className="cm-menu-item-meta">{presetCount}</span>
              </button>
              <button
                type="button"
                className={`cm-menu-item ${tab === 'lorebooks' ? 'is-active' : ''}`}
                onClick={() => handlePickTab('lorebooks')}
              >
                <span>📚 世界书</span>
                <span className="cm-menu-item-meta">{lorebookCount}</span>
              </button>
              <button
                type="button"
                className={`cm-menu-item ${tab === 'memory' ? 'is-active' : ''}`}
                onClick={() => handlePickTab('memory')}
              >
                <span>🧠 记忆</span>
                <span className="cm-menu-item-meta">{memoryActive ? '已启' : '关闭'}</span>
              </button>
              <button
                type="button"
                className={`cm-menu-item ${tab === 'state' ? 'is-active' : ''}`}
                style={{ gridColumn: '1 / -1' }}
                onClick={() => handlePickTab('state')}
              >
                <span>⚙️ 状态与设置</span>
                <span className="cm-menu-item-meta">外观 / 文本 / 运行</span>
              </button>
            </div>

            <div className="cm-menu-footer">
              <button
                type="button"
                className={`btn ${rpEnabled ? '' : 'btn-primary'}`}
                onClick={() => {
                  onToggleRp();
                  setMenuOpen(false);
                }}
              >
                {rpEnabled ? '暂停 RP' : '启用 RP'}
              </button>
              {onLogout && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setMenuOpen(false);
                    onLogout();
                  }}
                >
                  断开退出
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export interface CompanionMobileToastProps {
  message: string;
}

export const CompanionMobileToast: React.FC<CompanionMobileToastProps> = ({ message }) => {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const trimmed = message.trim();
    if (!trimmed) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const isErr = /(失败|错误|离线|超时|未在线|拒绝|异常)/.test(trimmed);
    const timer = window.setTimeout(() => setVisible(false), isErr ? 4500 : 2600);
    return () => window.clearTimeout(timer);
  }, [message]);

  if (!visible || !message.trim()) return null;
  const isErr = /(失败|错误|离线|超时|未在线|拒绝|异常)/.test(message);

  return (
    <div
      className={`cm-toast ${isErr ? 'is-error' : ''}`}
      role="status"
      onClick={() => setVisible(false)}
      title="点击关闭提示"
    >
      {message}
    </div>
  );
};
