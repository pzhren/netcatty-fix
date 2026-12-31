/**
 * ChatAvatars — per-message avatars for the AI chat.
 *
 * - User avatar: a round emoji (default 🙂) OR an uploaded image. Clicking it
 *   opens a small picker; the choice persists in localStorage and applies
 *   globally. Uploaded images are center-cropped to a square and resized to a
 *   small dataURL so storage stays tiny.
 * - Assistant avatar: reuses AgentIconBadge with the session's agent so the
 *   chat shows the same badge as the agent selector.
 */

import React, { useRef, useState } from 'react';
import type { AgentIconSource } from '../../domain/agentIcon';
import AgentIconBadge from './AgentIconBadge';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';

const USER_AVATAR_STORAGE_KEY = '{{SECRET_7m2qkwua}}';

const DEFAULT_USER_AVATAR = '🙂';

/** Uploaded images are stored as dataURLs with this prefix marker. */
const IMAGE_DATA_PREFIX = 'data:image/';

export const USER_AVATAR_CHOICES: readonly string[] = [
  '🙂', '😎', '🧑‍💻', '🐱',
  '🐶', '🦊', '🐼', '🐧',
  '🌸', '🚀', '⚡', '🌈',
  '🎩', '🧑‍🚀', '🐙', '🍀',
];

/** Max stored image size (dataURL string length) — roughly 200 KB on disk. */
const MAX_AVATAR_DATAURL_LENGTH = 260_000;

/** Rendered size of the avatar in the message row (CSS px). */
const AVATAR_RENDER_SIZE = 24;

/** Uploaded images are resized to this square (2× render size for crispness). */
const AVATAR_IMAGE_SIZE = 48;

function isKnownAvatar(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (USER_AVATAR_CHOICES.includes(value)) return true;
  return isImageAvatar(value);
}

export function isImageAvatar(value: string | null | undefined): value is string {
  return (
    typeof value === 'string'
    && value.startsWith(IMAGE_DATA_PREFIX)
    && value.length <= MAX_AVATAR_DATAURL_LENGTH
  );
}

export function readUserAvatar(): string {
  if (typeof window === 'undefined') return DEFAULT_USER_AVATAR;
  try {
    const stored = window.localStorage.getItem(USER_AVATAR_STORAGE_KEY);
    return isKnownAvatar(stored) ? stored : DEFAULT_USER_AVATAR;
  } catch {
    return DEFAULT_USER_AVATAR;
  }
}

export function writeUserAvatar(avatar: string) {
  if (typeof window === 'undefined') return;
  try {
    if (avatar === DEFAULT_USER_AVATAR) {
      window.localStorage.removeItem(USER_AVATAR_STORAGE_KEY);
    } else {
      window.localStorage.setItem(USER_AVATAR_STORAGE_KEY, avatar);
    }
  } catch {
    /* storage unavailable — avatar stays session-local */
  }
}

/**
 * Center-crop an image to a square and resize it to `size`×`size`, returning
 * a dataURL. Rejects non-image files and oversized results.
 */
export function imageFileToAvatarDataUrl(file: File, size = AVATAR_IMAGE_SIZE): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) {
      reject(new Error('not-an-image'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read-failed'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('decode-failed'));
      img.onload = () => {
        try {
          const side = Math.min(img.naturalWidth, img.naturalHeight);
          if (side <= 0) {
            reject(new Error('decode-failed'));
            return;
          }
          const sx = (img.naturalWidth - side) / 2;
          const sy = (img.naturalHeight - side) / 2;
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('canvas-failed'));
            return;
          }
          ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
          // Small squares compress fine as PNG; keeps transparency for sources that have it.
          const dataUrl = canvas.toDataURL('image/png');
          if (!isImageAvatar(dataUrl)) {
            reject(new Error('too-large'));
            return;
          }
          resolve(dataUrl);
        } catch (err) {
          reject(err instanceof Error ? err : new Error('crop-failed'));
        }
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

const AVATAR_ROW_SIZE_CLASS = 'h-6 w-6 text-[13px]';

/** Round emoji/image avatar for the user's own messages; click to pick or upload. */
export const UserChatAvatar: React.FC<{
  t: (key: string) => string;
}> = ({ t }) => {
  const [avatar, setAvatar] = useState<string>(() => readUserAvatar());
  const [error, setError] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const showImage = isImageAvatar(avatar);

  const handleFile = async (file: File | undefined | null) => {
    if (!file) return;
    setError(false);
    try {
      const dataUrl = await imageFileToAvatarDataUrl(file);
      setAvatar(dataUrl);
      writeUserAvatar(dataUrl);
    } catch {
      setError(true);
    }
  };

  // 头像后面不要任何底色/描边（2026-12-22 用户要求）：与助手头像一致，只保留图标本身；hover 仅微调透明度。
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={t('ai.chat.userAvatarPicker')}
          aria-label={t('ai.chat.userAvatarPicker')}
          className={`${AVATAR_ROW_SIZE_CLASS} flex shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-transparent bg-transparent transition-opacity hover:opacity-80`}
          data-chat-user-avatar="true"
        >
          {showImage ? (
            <img
              src={avatar}
              alt=""
              aria-hidden="true"
              className="h-6 w-6 object-cover"
              data-chat-user-avatar-image="true"
              onError={() => setError(true)}
            />
          ) : (
            <span aria-hidden="true">{avatar}</span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-auto p-2.5" data-chat-user-avatar-picker="true">
        <div className="text-[11px] text-muted-foreground/80">{t('ai.chat.userAvatarPicker')}</div>
        <div className="mt-1.5 grid grid-cols-8 gap-0.5">
          {USER_AVATAR_CHOICES.map((choice) => (
            <button
              key={choice}
              type="button"
              className={`flex h-7 w-7 items-center justify-center rounded-md text-[15px] transition-colors hover:bg-accent/20 ${choice === avatar ? 'bg-accent/25' : ''}`}
              onClick={() => {
                setAvatar(choice);
                writeUserAvatar(choice);
              }}
            >
              <span aria-hidden="true">{choice}</span>
            </button>
          ))}
        </div>
        <div className="mt-1.5 flex items-center gap-1.5">
          <button
            type="button"
            className="flex h-6 cursor-pointer items-center gap-1 rounded-md border border-border/50 px-2 text-[11px] transition-colors hover:bg-accent/20"
            data-chat-user-avatar-upload="true"
            onClick={() => fileInputRef.current?.click()}
          >
            <span aria-hidden="true">🖼️</span>
            <span>{t('ai.chat.userAvatarUpload')}</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            data-chat-user-avatar-file-input="true"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              void handleFile(file);
            }}
          />
        </div>
        {error ? (
          <div className="mt-1 text-[11px] text-destructive" data-chat-user-avatar-error="true">
            {t('ai.chat.userAvatarUploadError')}
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
};

/**
 * Agent badge avatar for assistant replies (same visuals as the agent selector).
 *
 * 尺寸必须与 UserChatAvatar 对齐：用户头像外框 24×24（h-6 w-6），所以这里也不加
 * `mt-0.5`、并且让 badge 容器与内部图片都正好 24×24，否则两列头像一大一小
 * （2026-12-09 用户反馈）。
 */
export const AssistantChatAvatar: React.FC<{
  agent: AgentIconSource;
}> = ({ agent }) => (
  <div
    className="flex h-6 w-6 shrink-0 items-center justify-center"
    data-chat-assistant-avatar="true"
    aria-hidden="true"
  >
    {/* 对话头像去掉气泡底色/描边，只留官方图标（2026-12-08 用户要求）。 */}
    <AgentIconBadge agent={agent} size="sm" variant="badge" transparent />
  </div>
);

export default { UserChatAvatar, AssistantChatAvatar, imageFileToAvatarDataUrl, AVATAR_RENDER_SIZE };
