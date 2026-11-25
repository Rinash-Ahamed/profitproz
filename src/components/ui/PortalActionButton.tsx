import type { ButtonHTMLAttributes } from 'react'

/** Portal actions must keep their text labels visible on all screen sizes. */
export function PortalActionButton({ className = '', type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props} type={type} className={`portal-action ${className}`} />
}
