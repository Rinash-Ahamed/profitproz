'use client'

import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { motion, useMotionValue, useReducedMotion, useSpring } from 'framer-motion'
import { ArrowLeft, ArrowRight, Building2, MoveHorizontal, Quote, Star } from 'lucide-react'
import { PortalActionButton } from '@/components/ui/PortalActionButton'
import { useVisibleActivity } from '@/hooks/useVisibleActivity'

type TestimonialCard = {
  author: string
  hotel: string
  role?: string
  quote?: string
  description?: string
  metric?: string
  rating?: number
}

const testimonials: TestimonialCard[] = [
  {
    quote: 'ProfitPro increased our RevPAR by 43% within the first quarter. What impressed us most was the proactive communication - they flagged a competitor rate drop before we even noticed it and adjusted our strategy overnight.',
    author: 'Liyakath Ali',
    role: 'Proprietor',
    hotel: 'Ambience Retreat, Karnataka',
    metric: '+43% RevPAR'
  },
  {
    quote: 'We were on just two OTAs before ProfitPro. Within 3 days we were live on all seven, fully optimised with professional copy and photos properly sequenced. Bookings came in on day one. I wish we had done this two years ago.',
    author: 'TamilArasi',
    role: 'Owner',
    hotel: 'Thekkady Arasi Hotel, Kerala',
    metric: '7 OTAs · 3 days'
  },
  {
    quote: 'The weekly reports are exactly what a busy hotel owner needs - one page, clear numbers, what changed and why. I stopped logging into the OTA extranets entirely. The team just handles it.',
    author: 'Adhilinga Perumal',
    role: 'Property Owner',
    hotel: 'ELMS Hotels, Kerala',
    metric: '+29% Occupancy'
  },
  {
    quote: 'Our ADR went from ₹1,200 to ₹3,500 in three months without any drop in occupancy. The dynamic pricing engine is smart - it captures corporate demand on weekdays and leisure premium on weekends automatically.',
    author: 'Gokul',
    role: 'Manager',
    hotel: 'Hotel Nachas, Coimbatore',
    metric: '+38% ADR'
  },
  {
    author: 'Santhosh Kumar',
    rating: 4.5,
    hotel: 'SPR Hotels Inn, Coimbatore',
    description: 'Smarter room pricing starts with understanding demand, competitor rates and occupancy. Revenue management brings these signals into a clear pricing plan, helping property teams make informed decisions instead of relying on guesswork.',
    metric: 'Smarter pricing decisions',
  },
  {
    author: 'Nisar',
    rating: 4.5,
    hotel: 'Aradhya Residency, Chennai',
    description: 'A clearer online presence makes it easier for guests to understand what a property offers. Accurate room details, well-organised OTA listings and consistent availability help reduce booking confusion and simplify day-to-day distribution.',
    metric: 'Clearer OTA presence',
  },
]


export function Testimonials() {
  const [selected, setSelected] = useState(0)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [dragging, setDragging] = useState(false)
  const reduceMotion = useReducedMotion()
  const sectionRef = useRef<HTMLElement>(null)
  const visible = useVisibleActivity(sectionRef)
  const autoPlaying = visible && !hovered && !focused && !dragging && !reduceMotion
  const stageRef = useRef<HTMLDivElement>(null)
  const tiltX = useMotionValue(0)
  const tiltY = useMotionValue(0)
  const rotateX = useSpring(tiltX, { stiffness: 180, damping: 24 })
  const rotateY = useSpring(tiltY, { stiffness: 180, damping: 24 })

  useEffect(() => {
    if (!autoPlaying) return
    const timer = window.setTimeout(() => {
      tiltX.set(0)
      tiltY.set(0)
      setSelected((current) => (current + 1) % testimonials.length)
    }, 3000)
    return () => window.clearTimeout(timer)
  }, [autoPlaying, selected, tiltX, tiltY])

  function resetTilt() {
    tiltX.set(0)
    tiltY.set(0)
  }

  function select(index: number) {
    resetTilt()
    setSelected((index + testimonials.length) % testimonials.length)
  }

  function tilt(event: PointerEvent<HTMLDivElement>) {
    if (reduceMotion || event.pointerType !== 'mouse') return
    const bounds = stageRef.current?.getBoundingClientRect()
    if (!bounds) return
    tiltX.set(Math.max(-3, Math.min(3, -(event.clientY - bounds.top - bounds.height / 2) / 60)))
    tiltY.set(Math.max(-4, Math.min(4, (event.clientX - bounds.left - bounds.width / 2) / 90)))
  }

  return (
    <section id="testimonials" ref={sectionRef} aria-labelledby="testimonials-heading"
      onPointerEnter={(event) => { if (event.pointerType === 'mouse') setHovered(true) }}
      onPointerLeave={() => setHovered(false)}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
      className="testimonial-gallery overflow-hidden px-6 py-12 md:px-10 md:py-14">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-col justify-between gap-5 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <h2 id="testimonials-heading" className="headline text-ink">
              What our <span className="text-[#66B159]">clients say.</span>
            </h2>
          </div>
          <div className="flex w-fit items-center gap-3 rounded-2xl border border-[#66B159]/20 bg-[#66B159]/5 px-4 py-3">
            <Star className="h-5 w-5 fill-[#83cf76] text-[#83cf76]" aria-hidden="true" />
            <div><p className="text-sm font-semibold text-ink">4.8 <span className="font-normal text-sub">/ 5</span></p><p className="text-xs text-sub">from 80+ reviews</p></div>
          </div>
        </div>

        <div className="relative mt-5">
          <div aria-hidden="true" className="testimonial-halo" />
          <motion.div
            id="testimonial-stage"
            ref={stageRef}
            role="region"
            aria-roledescription="carousel"
            aria-label="Client stories. Use the previous and next buttons, swipe, or use arrow keys."
            tabIndex={0}
            className="testimonial-stage cursor-grab select-none rounded-3xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#66B159] active:cursor-grabbing"
            style={{ touchAction: 'pan-y' }}
            onPointerMove={tilt}
            onPointerLeave={resetTilt}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') { event.preventDefault(); select(selected + 1) }
              if (event.key === 'ArrowLeft') { event.preventDefault(); select(selected - 1) }
              if (event.key === 'Home') { event.preventDefault(); select(0) }
              if (event.key === 'End') { event.preventDefault(); select(testimonials.length - 1) }
            }}
            drag="x"
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={reduceMotion ? 0 : 0.06}
            dragSnapToOrigin
            onDragStart={() => { resetTilt(); setDragging(true) }}
            onDragEnd={(_, info) => {
              setDragging(false)
              if (Math.abs(info.offset.x) > 45 || (Math.abs(info.offset.x) > 8 && Math.abs(info.velocity.x) > 400)) select(selected + (info.offset.x < 0 ? 1 : -1))
            }}
          >
            {testimonials.map((item, index) => {
              const offset = ((index - selected + testimonials.length + Math.floor(testimonials.length / 2)) % testimonials.length) - Math.floor(testimonials.length / 2)
              const depth = Math.abs(offset)
              const current = index === selected
              const rating = item.rating ?? (item.quote ? 5 : null)
              return (
                <article
                  key={item.author}
                  role="group"
                  aria-roledescription="slide"
                  aria-label={`${index + 1} of ${testimonials.length}: ${item.hotel}`}
                  aria-hidden={!current}
                  data-current={current}
                  data-far={depth > 2}
                  className="testimonial-slot"
                  style={{
                    transform: `translateX(calc(${offset} * var(--testimonial-spread))) translateY(${depth * 18}px) translateZ(${depth * -130}px) rotateY(${offset * -16}deg)`,
                    opacity: depth === 0 ? 1 : depth === 1 ? 0.48 : depth === 2 ? 0.16 : 0,
                    zIndex: 10 - depth,
                    pointerEvents: current ? 'auto' : 'none',
                  }}
                >
                  <motion.div className="testimonial-sculpted-card" style={{ rotateX: current && !reduceMotion ? rotateX : 0, rotateY: current && !reduceMotion ? rotateY : 0 }}>
                    <div aria-hidden="true" className="testimonial-card-sheen" />
                    <div className="relative flex h-full flex-col">
                      <div className="mb-6 flex items-start justify-between gap-3">
                        <span className="inline-flex max-w-[80%] items-center gap-2 rounded-full border border-[#66B159]/25 bg-[#66B159]/10 px-3 py-1.5 text-xs font-semibold text-[#a2e295]">
                          <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#83cf76]" />{item.metric || 'Client spotlight'}
                        </span>
                      </div>
                      <div className="mb-5 flex items-center gap-2 text-[#83cf76]">
                        {item.quote ? <Quote className="h-7 w-7" strokeWidth={1.25} aria-hidden="true" /> : <Building2 className="h-7 w-7" strokeWidth={1.25} aria-hidden="true" />}
                        <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-sub">{item.quote ? 'Client story' : 'Service spotlight'}</span>
                      </div>
                      <h3 className="mb-3 font-sans text-xl font-semibold tracking-tight text-ink sm:text-2xl">{item.hotel}</h3>
                      {item.quote ? (
                        <blockquote className="mb-6 flex-1 text-sm leading-7 text-zinc-300">&ldquo;{item.quote}&rdquo;</blockquote>
                      ) : (
                        <p className="mb-6 flex-1 text-sm leading-7 text-zinc-300">{item.description}</p>
                      )}
                      <div className="flex flex-wrap items-center gap-3 border-t border-white/10 pt-5">
                        <span aria-hidden="true" className="testimonial-avatar flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl font-sans text-sm font-bold text-[#b6eca9]">{item.author.split(' ').map((part) => part[0]).join('')}</span>
                        <div className="min-w-0"><p className="text-sm font-semibold text-ink">{item.author}</p><p className="mt-0.5 text-xs text-sub">{item.role || 'Client contact'}</p></div>
                        {rating !== null && <div role="img" aria-label={`${rating} out of 5 stars`} className="ml-auto flex items-center gap-1">
                          <span aria-hidden="true" className="flex gap-0.5">{Array.from({ length: 5 }, (_, star) => (
                            <span key={star} className="relative block h-3 w-3">
                              <Star className="h-3 w-3 text-zinc-600" />
                              <span className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${Math.max(0, Math.min(1, rating - star)) * 100}%` }}><Star className="h-3 w-3 fill-[#83cf76] text-[#83cf76]" /></span>
                            </span>
                          ))}</span>
                        </div>}
                      </div>
                    </div>
                  </motion.div>
                </article>
              )
            })}
          </motion.div>
        </div>

        <div className="relative z-20 mx-auto flex max-w-lg flex-wrap items-center justify-between gap-3">
          <PortalActionButton onClick={() => select(selected - 1)} aria-controls="testimonial-stage" className="h-11 rounded-xl border border-zinc-700 bg-zinc-900/80 px-3 text-sm text-ink transition-colors hover:border-[#66B159]/60 hover:bg-[#66B159]/10 sm:px-4"><ArrowLeft className="h-4 w-4" aria-hidden="true" />Previous</PortalActionButton>
          <span title="Swipe or drag to explore" className="flex h-11 items-center justify-center gap-2 text-sm text-sub"><MoveHorizontal className="h-5 w-5" aria-hidden="true" />Swipe</span>
          <p role="status" aria-live={autoPlaying ? 'off' : 'polite'} aria-atomic="true" className="sr-only">{testimonials[selected].hotel}</p>
          <PortalActionButton onClick={() => select(selected + 1)} aria-controls="testimonial-stage" className="h-11 rounded-xl border border-zinc-700 bg-zinc-900/80 px-3 text-sm text-ink transition-colors hover:border-[#66B159]/60 hover:bg-[#66B159]/10 sm:px-4">Next<ArrowRight className="h-4 w-4" aria-hidden="true" /></PortalActionButton>
        </div>
      </div>
    </section>
  )
}
