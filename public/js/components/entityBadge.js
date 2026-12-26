import { escapeHtml } from '../utils/format.js';

const DEFAULT_AVATAR = 'assets/guide.webp';

const profileUrl = entity => escapeHtml(entity.profile_url || `https://app.warera.io/${String(entity.type || 'user').toLowerCase()}/${entity.id || ''}`);

/** For a row where the name itself only opens the row. */
export const renderProfileLink = entity =>
  `<a class="profile-link" href="${profileUrl(entity)}" target="_blank" rel="noopener noreferrer">Open profile in WarEra ↗</a>`;

export function renderEntityInline(entity, showTypeBadge = true, link = true) {
  if (!entity) return '<span class="text-muted">Unknown</span>';
  const name = escapeHtml(entity.name || 'Unknown');
  const type = String(entity.type || 'user').toLowerCase();
  const avatarUrl = entity.avatar_url ? escapeHtml(entity.avatar_url) : DEFAULT_AVATAR;
  const isFlag = type === 'country';

  // Almost every participant is a user, so only the exceptions are marked.
  const badgeHtml = showTypeBadge && type !== 'user'
    ? `<span class="entity-type-tag type-${escapeHtml(type)}">${escapeHtml(type.toUpperCase())}</span>`
    : '';

  return `
    <span class="entity-inline">
      <img
        src="${avatarUrl}"
        alt=""
        class="entity-avatar ${isFlag ? 'flag' : ''}"
        loading="lazy"
        onerror="this.onerror=null;this.src='${DEFAULT_AVATAR}';"
      />
      ${link ? `<a
        href="${profileUrl(entity)}"
        target="_blank"
        rel="noopener noreferrer"
        class="entity-name-link"
        onclick="event.stopPropagation();"
      >${name}</a>` : `<span class="entity-name-link">${name}</span>`}
      ${badgeHtml}
    </span>
  `;
}
