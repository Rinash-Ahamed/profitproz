'use client'
import { useState, useEffect } from 'react'
import Image from 'next/image'
import { motion, AnimatePresence, useMotionValueEvent, useScroll } from 'framer-motion'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ease } from '@/lib/utils'

const links = [
  { label: 'Home', href: '/' },
  { label: 'Revenue Management', href: '/revenue' },
  { label: 'Hotel Onboarding', href: '/onboarding' },
  { label: 'Contact', href: '/contact' },
  { label: 'About Us', href: '/about' },
]

export function Nav() {
  const [scrolled, setScrolled] = useState(false)
  const [open, setOpen] = useState(false)
  const path = usePathname()
  const [hash, setHash] = useState('')
  const { scrollY } = useScroll()

  useMotionValueEvent(scrollY, 'change', (latest) => {
    setScrolled(latest > 24)
  })

  useEffect(() => { setOpen(false) }, [path])

  useEffect(() => {
    const onHashChange = () => {
      setHash(window.location.hash)
    }
    onHashChange() // Set initial hash on component mount

    window.addEventListener('hashchange', onHashChange, { passive: true })
    return () => window.removeEventListener('hashchange', onHashChange)
  }, [])

  return (
    <motion.header
      className="fixed top-0 inset-x-0 z-50"
      initial={{ y: -60, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      transition={{ duration: 0.7, ease: ease.out, delay: 0.1 }}
    >
      <div
        className={`flex h-20 items-center justify-between px-6 transition-colors duration-300 md:h-24 md:px-10 lg:grid lg:grid-cols-[1fr_auto_1fr] ${
          scrolled
            ? `bg-zinc-950/90 border-b ${!open ? 'border-zinc-800' : 'border-transparent'}`
            : 'bg-transparent border-b border-transparent'
        }`}
      >
        {/* Logo */}
        <Link href="/" className="group flex flex-shrink-0 items-center lg:justify-self-start">
          <Image src="/profitpro.png" alt="ProfitPro logo" width={320} height={320} className="h-14 md:h-20 w-auto object-contain" />
        </Link>

        {/* Desktop links */}
          <nav className="hidden items-center gap-1 lg:flex lg:justify-self-center">
            {links.map((l) => {
              const isExternal = l.href.startsWith('http')
              let isActive = path === l.href
              if (l.href === '/') {
                // Home remains active when viewing an anchored homepage section.
                isActive = path === '/'
              } else if (l.href.startsWith('/#')) {
                // Hash links are active if on root and hash matches
                isActive = path === '/' && hash === l.href.substring(1)
              }
              return isExternal ? (
                <a
                  key={l.href}
                  href={l.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 py-2 rounded-lg text-sm font-sans transition-colors duration-200 text-sub hover:text-ink"
                >
                  {l.label}
                </a>
              ) : (
                <Link
                  key={l.href}
                  href={l.href}
                  aria-current={isActive ? 'page' : undefined}
                  onClick={l.href === '/' ? () => setHash('') : undefined}
                  className={`px-3.5 py-2 rounded-lg text-sm font-sans transition-colors duration-200 ${
                    isActive ? 'text-ink' : 'text-sub hover:text-ink'
                  }`}
                >
                  <span className={`relative inline-block after:absolute after:-bottom-1.5 after:left-0 after:h-0.5 after:w-full after:origin-left after:rounded-full after:bg-[#66B159] after:transition-transform after:duration-200 ${isActive ? 'after:scale-x-100' : 'after:scale-x-0'}`}>{l.label}</span>
                </Link>
              )
            })}
          </nav>

          <div className="flex items-center gap-3 lg:justify-self-end">
            {/* Login */}
            <Link
              href="/login"
              className="group hidden lg:flex items-center gap-2 bg-[#66B159] hover:bg-[#73bd66] text-[#FFFCFC] text-xs font-sans font-semibold px-4 py-2 rounded-lg transition-colors duration-200"
            >
              Login
              <svg width="11" height="11" viewBox="0 0 11 11" fill="none" className="transition-transform duration-200 group-hover:translate-x-0.5">
                <path d="M1.5 5.5h8M6 2l3.5 3.5L6 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </Link>

            {/* Mobile toggle */}
            <button
              className="lg:hidden w-8 h-8 flex flex-col items-center justify-center gap-1.5"
              onClick={() => setOpen(!open)}
              aria-label="Toggle menu"
            >
              <motion.span
                className="block w-4 h-px bg-ink rounded-full"
                animate={open ? { rotate: 45, y: 3.5 } : { rotate: 0, y: 0 }}
                transition={{ duration: 0.22 }}
              />
              <motion.span
                className="block w-4 h-px bg-ink rounded-full"
                animate={open ? { rotate: -45, y: -3.5 } : { rotate: 0, y: 0 }}
                transition={{ duration: 0.22 }}
              />
            </button>
        </div>
      </div>

      {/* Mobile drawer */}
      <AnimatePresence>
        {open && (
          <motion.div
            className="lg:hidden bg-zinc-950/95 border-b border-zinc-800"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.3, ease: ease.out }}
          >
            <div className="p-3 flex flex-col gap-0.5">
              {links.map((l) => {
                const isExternal = l.href.startsWith('http')
                let isActive = path === l.href
                if (l.href === '/') {
                  // Home remains active when viewing an anchored homepage section.
                  isActive = path === '/'
                } else if (l.href.startsWith('/#')) {
                  // Hash links are active if on root and hash matches
                  isActive = path === '/' && hash === l.href.substring(1)
                }
                return isExternal ? (
                  <a
                    key={l.href}
                    href={l.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setOpen(false)}
                    className="px-3.5 py-3 rounded-lg text-sm font-sans transition-colors duration-150 text-sub hover:text-ink"
                  >
                    {l.label}
                  </a>
                ) : (
                  <Link
                    key={l.href}
                    href={l.href}
                    aria-current={isActive ? 'page' : undefined}
                    onClick={() => {
                      setOpen(false)
                      if (l.href === '/') {
                        setHash('')
                      }
                    }}
                    className={`px-3.5 py-3 rounded-lg text-sm font-sans transition-colors duration-150 ${
                      isActive ? 'text-ink' : 'text-sub hover:text-ink'
                    }`}
                  >
                    <span className={`relative inline-block after:absolute after:-bottom-1.5 after:left-0 after:h-0.5 after:w-full after:origin-left after:rounded-full after:bg-[#66B159] after:transition-transform after:duration-200 ${isActive ? 'after:scale-x-100' : 'after:scale-x-0'}`}>{l.label}</span>
                  </Link>
                )
              })}
              <div className="h-px bg-zinc-800 my-2 mx-1" />
              <Link
                href="/login"
                onClick={() => setOpen(false)}
                className="mx-1 flex items-center justify-center gap-2 bg-[#66B159] text-[#FFFCFC] text-sm font-sans font-semibold py-2.5 rounded-lg"
              >
                Login
              </Link>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.header>
  )
}
