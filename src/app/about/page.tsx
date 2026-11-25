import Link from 'next/link'
import { Nav } from '@/components/layout/Nav'
import { Footer } from '@/components/layout/Footer'
import type { Metadata } from 'next'
import { ArrowUpRight, FileText, Mail, MapPin, Phone, ShieldCheck, ChartNoAxesCombined } from 'lucide-react'

export const metadata: Metadata = {
  title: 'About ProfitPro | Revenue & OTA Management',
  description: 'ProfitPro is a Coimbatore-based revenue management and OTA distribution partner serving hotels, stays and resorts in Tamil Nadu, Kerala and Karnataka.',
}

const pillars = [
  {
    title: 'Revenue management',
    body: 'Pricing, demand analysis and channel performance, considered together in the context of your property and market.',
  },
  {
    title: 'OTA onboarding & distribution',
    body: 'Account setup, listing content, room mapping, rates and availability across the booking platforms your property uses.',
  },
  {
    title: 'Practical, ongoing support',
    body: 'Hands-on execution and straightforward explanations of the work, the numbers and the next practical improvements.',
  },
]

export default function AboutPage() {
  return (
    <div className="min-h-[100dvh] bg-zinc-1000">
      <Nav />
      <main>

      <section className="relative pt-28 pb-12 px-6 md:px-10 max-w-6xl mx-auto overflow-hidden">
        <div
          className="absolute inset-0 -z-10 pointer-events-none"
          style={{
            backgroundImage: `radial-gradient(ellipse 80% 60% at 50% -10%, rgba(102, 177, 89, 0.1), transparent),
                            radial-gradient(ellipse 50% 40% at 20% 110%, rgba(102, 177, 89, 0.08), transparent),
                            radial-gradient(ellipse 50% 40% at 80% 100%, rgba(102, 177, 89, 0.08), transparent)`,
            backgroundRepeat: 'no-repeat',
          }}
        />
        <div className="grid items-start gap-8 lg:grid-cols-[1.2fr_0.8fr]">
        <div>
          <div className="flex items-center gap-3 mb-6">
            <div className="w-2 h-2 rounded-full bg-[#66B159]" aria-hidden="true" />
            <span className="label-upper text-sub">About ProfitPro</span>
          </div>
          <h1 className="headline text-ink mb-4 max-w-3xl">
            Your property. Our focus. <span className="text-[#66B159]">A clearer way forward.</span>
          </h1>
          <p className="text-sub text-lg md:text-xl max-w-2xl leading-relaxed">
            ProfitPro is a hospitality revenue management and OTA distribution partner based in Coimbatore, Tamil Nadu. We work with hotels, stays and resorts to bring structure to pricing, online listings and distribution.
          </p>
          <p className="text-sub text-sm max-w-2xl leading-relaxed mt-4">Our role is practical: understand your property, carry out the agreed work and make the decisions behind it easier to understand. You stay focused on your guests and operations.</p>
        </div>
        <aside aria-label="Business information" className="surface-accent rounded-2xl p-6 md:p-7">
          <p className="label-upper text-[#a2d495] mb-5">Business at a glance</p>
          <dl className="space-y-5 text-sm">
            <div><dt className="text-sub mb-1">Based in</dt><dd className="text-ink flex items-start gap-2"><MapPin size={16} className="text-[#66B159] shrink-0 mt-0.5" aria-hidden="true" />Coimbatore, Tamil Nadu, India</dd></div>
            <div>
              <dt className="text-sub mb-2">Where we serve</dt>
              <dd className="flex flex-wrap gap-2">{['Tamil Nadu', 'Kerala', 'Karnataka'].map((state) => <span key={state} className="rounded-md border border-[#66B159]/30 bg-[#66B159]/10 px-2.5 py-1 text-ink">{state}</span>)}</dd>
            </div>
            <div><dt className="text-sub mb-1">Who we work with</dt><dd className="text-ink leading-relaxed">Hotels, resorts, homestays and other accommodation businesses</dd></div>
          </dl>
          <address className="not-italic mt-6 space-y-3 border-t border-[#66B159]/20 pt-5 text-sm">
            <a href="mailto:support@profitproz.com" className="flex items-center gap-2 text-[#a2d495] hover:underline break-all"><Mail size={16} className="shrink-0" aria-hidden="true" />support@profitproz.com</a>
            <a href="tel:+919363509110" className="flex items-center gap-2 text-[#a2d495] hover:underline"><Phone size={16} className="shrink-0" aria-hidden="true" />+91 936 350 9110</a>
          </address>
        </aside>
        </div>
      </section>

      <section className="px-6 md:px-10 pb-16 max-w-6xl mx-auto">
        <div
          className="grid grid-cols-1 lg:grid-cols-[1.1fr_0.9fr] gap-8"
        >
          <div className="surface rounded-2xl p-6 md:p-8">
            <p className="label-upper text-[#a2d495] mb-4">What we do</p>
            <h2 className="headline text-ink mb-4">Focused expertise. <span className="text-[#66B159]">Hands-on work.</span></h2>
            <p className="text-sub text-sm leading-relaxed">
              A good property deserves more than a generic pricing plan or an unfinished online listing. We look at your market, current setup and priorities, then work with you on the areas that need attention. The aim is a clearer, more manageable approach to revenue and distribution.
            </p>
            <div className="mt-6 flex flex-col items-start gap-4 text-sm text-[#a2d495]">
              <Link href="/revenue" className="inline-flex items-center gap-2 hover:underline">Explore revenue management<ArrowUpRight size={15} aria-hidden="true" /></Link>
              <Link href="/onboarding" className="inline-flex items-center gap-2 hover:underline">Explore OTA onboarding<ArrowUpRight size={15} aria-hidden="true" /></Link>
            </div>
          </div>

          <div className="space-y-4">
            {pillars.map((item) => (
              <div key={item.title} className="surface rounded-2xl p-6">
                <h3 className="font-sans font-semibold text-ink text-sm mb-2">{item.title}</h3>
                <p className="text-sub text-sm leading-relaxed">{item.body}</p>
              </div>
            ))}
          </div>
        </div>

      </section>

      <section aria-labelledby="expectations-title" className="px-6 md:px-10 pb-14 max-w-6xl mx-auto">
        <p className="label-upper text-sub mb-3">What you can expect</p>
        <h2 id="expectations-title" className="headline text-ink mb-7 max-w-3xl">Trust comes from <span className="text-[#66B159]">knowing where you stand.</span></h2>
        <div className="grid gap-4 md:grid-cols-3">
          {[
            { icon: FileText, title: 'Clear scope and commercial terms', body: 'The work, fees and payment terms are set out in your proposal or service agreement. You can review what is included before deciding to work with us.' },
            { icon: ShieldCheck, title: 'Access for the agreed purpose', body: 'We use the platform access you authorise to deliver the agreed services. Your non-public business information is treated as confidential, as explained in our policies.' },
            { icon: ChartNoAxesCombined, title: 'Straightforward performance conversations', body: 'We explain pricing decisions and review performance in context. Market demand, property operations and third-party platforms affect results; we do not promise guaranteed revenue.' },
          ].map(({ icon: Icon, title, body }) => (
            <article key={title} className="surface rounded-2xl p-6">
              <Icon size={22} className="text-[#66B159] mb-4" aria-hidden="true" />
              <h3 className="text-ink font-semibold text-base leading-snug mb-3">{title}</h3>
              <p className="text-sub text-sm leading-relaxed">{body}</p>
            </article>
          ))}
        </div>
        <p className="text-sm text-sub mt-5 leading-relaxed">Read how we handle information and how our services are governed in our{' '}<Link href="/privacy-policy" className="text-[#a2d495] underline underline-offset-4">privacy policy and service terms</Link>.</p>
      </section>

      <section aria-labelledby="working-title" className="px-6 md:px-10 pb-14 max-w-6xl mx-auto">
        <p className="label-upper text-sub mb-3">Working together</p>
        <h2 id="working-title" className="headline text-ink mb-7">A straightforward <span className="text-[#66B159]">working relationship.</span></h2>
        <ol className="grid gap-6 md:grid-cols-3">
          {[
            { title: 'Understand your property', body: 'We begin with your current setup, business priorities and the challenges you want to address.' },
            { title: 'Agree on the work', body: 'We define the services, commercial terms and access needed, so responsibilities are clear on both sides.' },
            { title: 'Manage, review, refine', body: 'We carry out the agreed work, review performance and discuss the next practical improvements with you.' },
          ].map((step, index) => (
            <li key={step.title} className="border-t border-[#66B159]/30 pt-5">
              <span className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#66B159]/10 text-[#a2d495] font-semibold text-sm mb-3" aria-hidden="true">{index + 1}</span>
              <h3 className="text-ink text-base font-semibold mb-2">{step.title}</h3>
              <p className="text-sub text-sm leading-relaxed">{step.body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="contact-title" className="px-6 md:px-10 pb-16 max-w-6xl mx-auto">
        <div className="surface-accent rounded-2xl p-6 md:p-8 flex flex-col lg:flex-row items-start lg:items-center justify-between gap-6">
          <div>
            <p className="label-upper text-[#a2d495] mb-3">Start with a conversation</p>
            <h2 id="contact-title" className="text-ink text-2xl font-semibold tracking-tight mb-3">Get to know us before you decide.</h2>
            <p className="text-sub text-sm leading-relaxed max-w-xl">Tell us about your property, ask how we work and discuss whether our services fit your needs.</p>
          </div>
          <Link href="/contact" className="inline-flex shrink-0 items-center justify-center gap-2 bg-[#66B159] hover:bg-[#73bd66] text-[#FFFCFC] font-semibold text-sm px-6 py-3 rounded-lg transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#66B159]">Contact ProfitPro<ArrowUpRight size={16} aria-hidden="true" /></Link>
        </div>
      </section>
      </main>

      <Footer />
    </div>
  )
}
