export function pip(expression = 'happy', { label = '', className = '' } = {}) {
  const a11y = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
  return `<svg class="pip pip-${expression} ${className}" viewBox="0 0 96 96" ${a11y}><image href="/icons/mascot.png" width="96" height="96"/></svg>`;
}
