'use client'
import Link from 'next/link'
import Image from 'next/image'
import { motion, useReducedMotion } from 'framer-motion'
import { ProvyLauncher } from '@/components/provy/ProvyLauncher'
import { useRef } from 'react'
import { useVisibleActivity } from '@/hooks/useVisibleActivity'
import { company } from '@/lib/company'

const services = [
  { label: 'Revenue Management', href: '/revenue' },
  { label: 'Hotel Onboarding', href: '/onboarding' },
]

const companyLinks = [
  { label: 'About ProfitPro', href: '/about' },
  { label: 'Contact Us', href: '/contact' },
  { label: 'Free Audit', href: '/contact' },
]

const platforms = ['MakeMyTrip', 'Booking.com', 'Agoda', 'Yatra', 'Expedia', 'Goibibo', 'Airbnb']

export function Footer() {
  const footerRef = useRef<HTMLElement>(null)
  const active = useVisibleActivity(footerRef)
  const reduceMotion = useReducedMotion()
  return (
    <>
    <footer ref={footerRef} className="border-t border-zinc-800">
      <div className="max-w-6xl mx-auto px-6 md:px-10 pt-10 pb-8">
        <div className="grid grid-cols-2 gap-x-6 gap-y-8 md:gap-12 lg:grid-cols-4 lg:gap-8">

          <div className="col-span-2 md:col-span-1">
            <Link href="/" className="block mb-5">
              <motion.div
                animate={{ scale: active && !reduceMotion ? [1, 1.02, 1] : 1 }}
                transition={active && !reduceMotion ? { duration: 2.5, repeat: Infinity, repeatType: 'loop', ease: 'easeInOut' } : { duration: 0 }}
              >
                <Image src="/profitpro.png" alt="ProfitPro logo" width={240} height={240} className="h-20 w-auto object-contain" />
              </motion.div>
            </Link>
            <p className="text-sub text-sm leading-relaxed mb-6 max-w-[220px]">
              Hotel revenue management and full OTA distribution - handled end-to-end, so you earn more without the complexity.
            </p>
            <div className="space-y-2.5">
              <a href="mailto:support@profitproz.com" className="flex items-center gap-2.5 text-ghost hover:text-ink text-xs font-sans transition-colors duration-200">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="flex-shrink-0 text-[#66B159]">
                  <rect x="1" y="3" width="12" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.2"/>
                  <path d="M1 4.5l6 4 6-4" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
                </svg>
                support@profitproz.com
              </a>
              <a href="tel:+919363509110" className="flex items-center gap-2.5 text-ghost hover:text-ink text-xs font-sans transition-colors duration-200">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="flex-shrink-0 text-[#66B159]">
                  <path d="M2 2.5C2 2 2.5 1.5 3 1.5h1.5l1 2.5-1 1c.5 1 1.5 2 2.5 2.5l1-1 2.5 1V9c0 .5-.5 1-1 1C5 10 2 6.5 2 2.5z" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
                +91 936 350 9110
              </a>
              <p className="flex items-center gap-2.5 text-ghost text-xs font-sans">
                <svg width="14" height="14" viewBox="0 0 14 14" fill="none" className="flex-shrink-0 text-[#66B159]">
                  <circle cx="7" cy="6" r="2" stroke="currentColor" strokeWidth="1.2"/>
                  <path d="M7 1C4.5 1 2.5 3 2.5 5.5c0 3.5 4.5 7.5 4.5 7.5s4.5-4 4.5-7.5C11.5 3 9.5 1 7 1z" stroke="currentColor" strokeWidth="1.2"/>
                </svg>
                Coimbatore, India
              </p>
            </div>
          </div>

          <div>
            <p className="label-upper text-sub mb-5">Services</p>
            <ul className="space-y-3">
              {services.map((s) => (
                <li key={s.label}>
                  <Link href={s.href} className="text-ghost hover:text-ink text-sm font-sans transition-colors duration-200 hover:translate-x-0.5 inline-block transition-transform">
                    {s.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className="label-upper text-sub mb-5">Company</p>
            <ul className="space-y-3">
              {companyLinks.map((c) => (
                <li key={c.label}>
                  <Link href={c.href} className="text-ghost hover:text-ink text-sm font-sans transition-colors duration-200 inline-block">
                    {c.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="col-span-2 md:col-span-1">
            <p className="label-upper text-sub mb-5">OTA Platforms</p>
            <ul className="flex flex-nowrap gap-x-6 overflow-x-auto overscroll-x-contain pb-2 md:block md:overflow-visible md:pb-0 md:space-y-3">
              {platforms.map((p) => (
                <li key={p} className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                  <div className="w-1 h-1 rounded-full bg-[#66B159] flex-shrink-0" />
                  <span className="text-ghost text-sm font-sans">{p}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>

        <div className="h-px bg-zinc-800 mt-8 mb-6" />

        <div className="mb-5 space-y-1 text-center text-xs leading-relaxed text-sub md:text-left">
          <p className="font-medium text-ink">{company.legalName}<span className="mx-2 text-zinc-600" aria-hidden="true">|</span><span className="inline-block font-normal">CIN: {company.cin}</span></p>
          <address className="not-italic">Registered office: {company.registeredOffice}</address>
        </div>

        <div className="flex flex-col md:flex-row items-center justify-between gap-4">
          <p className="text-ghost text-xs font-sans">
            © 2026 {company.legalName}. All rights reserved.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-5">
            <Link href="/privacy-policy" className="text-ghost hover:text-ink text-xs font-sans transition-colors">Privacy Policy</Link>
            <span className="text-zinc-700">·</span>
            <Link href="/privacy-policy#terms-of-service" className="text-ghost hover:text-ink text-xs font-sans transition-colors">Terms of Service</Link>
            <span className="text-zinc-700">·</span>
            <div className="flex items-center gap-1.5">
              <div className="w-1.5 h-1.5 rounded-full bg-[#66B159] pulse-dot" />
              <span className="text-ghost text-xs font-sans">All systems live</span>
            </div>
          </div>
        </div>
      </div>
    </footer>
    <ProvyLauncher />
    </>
  )
}
