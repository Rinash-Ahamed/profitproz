'use client'

import { useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Image from 'next/image'
import { MessageCircle } from 'lucide-react'
import { useVisibleActivity } from '@/hooks/useVisibleActivity'

const ProvyChat = dynamic(() => import('./ProvyChat'), {
  ssr: false,
  loading: () => <p role="status" className="fixed bottom-28 right-4 z-[80] rounded-xl border border-zinc-700 bg-zinc-900 p-4 text-sm text-ink">Opening Provy…</p>,
})

export function ProvyLauncher() {
  const [open, setOpen] = useState(false)
  const launcherRef = useRef<HTMLButtonElement>(null)
  const active = useVisibleActivity(launcherRef)
  const close = () => {
    setOpen(false)
    launcherRef.current?.focus()
  }

  return <>
    <button
      ref={launcherRef}
      type="button"
      onClick={() => open ? close() : setOpen(true)}
      aria-expanded={open}
      aria-haspopup="dialog"
      className="fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-3 z-[80] flex min-h-12 items-center gap-1.5 rounded-xl border border-[#66B159]/50 bg-zinc-950 px-2 py-1.5 text-left text-ink shadow-[0_8px_24px_rgba(0,0,0,0.35)] transition-colors hover:border-[#66B159] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#66B159] md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:right-6 md:gap-2 md:rounded-2xl md:px-3 md:py-2"
    >
      <Image src="/provy.png" alt="" width={64} height={64} sizes="(max-width: 767px) 36px, 64px" className="provy-mascot h-9 w-9 object-contain md:h-16 md:w-16" style={{ animationPlayState: active && !open ? 'running' : 'paused' }} />
      <span><span className="flex items-center gap-1.5 text-xs font-semibold md:gap-2 md:text-sm"><MessageCircle size={15} aria-hidden="true" className="hidden md:block" />Ask Provy</span><span className="mt-1 hidden text-xs text-sub md:block">Your enquiry buddy</span></span>
    </button>
    {open && <ProvyChat onClose={close} />}
  </>
}
