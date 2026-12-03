/** Shared DOM presentation for measured unread boundaries in message windows. */
export function createUnreadDivider(labelText: string): HTMLElement {
  const divider = document.createElement('div');
  divider.className = 'cb-unread-divider';
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', labelText);
  const label = document.createElement('span');
  label.textContent = labelText;
  divider.appendChild(label);
  return divider;
}
