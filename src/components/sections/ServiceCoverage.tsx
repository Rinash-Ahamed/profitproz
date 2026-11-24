const states = ['Tamil Nadu', 'Kerala', 'Karnataka']

export function ServiceCoverage() {
  return (
    <section aria-labelledby="service-coverage-heading" className="px-6 py-10 md:px-10 md:py-12">
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 id="service-coverage-heading" className="headline text-ink">Where we <span className="text-[#66B159]">work.</span></h2>
            <p className="mt-3 max-w-xl text-sm leading-relaxed text-sub">Three states. One team helping your property grow.</p>
          </div>
          <p className="label-upper text-[#83cf76]">Serving South India</p>
        </div>
        <ul className="coverage-network mt-6" aria-label="Our three service areas">
          {states.map((state) => (
            <li key={state} className="coverage-node">
              <div aria-hidden="true" className="coverage-scene">
                <div className="coverage-platform coverage-platform-bottom" />
                <div className="coverage-platform coverage-platform-middle" />
                <div className="coverage-platform coverage-platform-top"><span className="coverage-platform-inset" /></div>
                <div className="coverage-pin">
                  <svg width="58" height="78" viewBox="0 0 58 78" fill="none">
                    <defs>
                      <linearGradient id={`coverage-pin-${state.replaceAll(' ', '-')}`} x1="8" y1="5" x2="50" y2="68" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#d7fac9" /><stop offset="0.42" stopColor="#83cf76" /><stop offset="1" stopColor="#3a7539" />
                      </linearGradient>
                    </defs>
                    <path d="M29 76C25 70 5 49 5 29a24 24 0 1 1 48 0c0 20-20 41-24 47Z" fill="#254c2a" transform="translate(2 0)" />
                    <path d="M29 73C25 67 3 46 3 27a26 26 0 1 1 52 0c0 19-22 40-26 46Z" fill={`url(#coverage-pin-${state.replaceAll(' ', '-')})`} />
                    <path d="M8 28A21 21 0 0 1 29 7" stroke="white" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" />
                    <circle cx="29" cy="27" r="12" fill="#12271b" stroke="#d7fac9" strokeOpacity="0.3" />
                    <path d="m23 27 4 4 8-8" stroke="#b6eca9" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
              </div>
              <div className="coverage-node-label">
                <h3 className="font-sans text-lg font-semibold tracking-tight text-ink md:text-xl">{state}</h3>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
