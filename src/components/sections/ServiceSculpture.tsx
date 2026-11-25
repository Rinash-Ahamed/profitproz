'use client'

import { useEffect, useState, type CSSProperties } from 'react'
import { useInView } from '@/hooks/useInView'
import styles from './ServiceSculpture.module.css'

export function ServiceSculpture({ variant }: { variant: 'revenue' | 'onboarding' }) {
  const { ref, inView } = useInView<HTMLElement>(0.1, false)
  const [visible, setVisible] = useState(true)
  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    update()
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  return (
    <figure ref={ref} className={styles.scene} data-active={inView && visible} aria-label={variant === 'revenue' ? 'Revenue management illustration' : undefined}>
      <div className={styles.art} aria-hidden="true">
        <div className={styles.floor} />
        {variant === 'revenue' ? (
          <>
            <div className={styles.dashboard}>
              <div className={styles.panelHeader}><span>Revenue intelligence</span><span className={styles.light} /></div>
              <div className={styles.chart}>
                {[28, 42, 37, 57, 49, 73, 88].map((height, index) => (
                  <div key={index} className={styles.barTrack}>
                    <div className={styles.bar} style={{ '--height': `${height}%`, '--delay': `${index * -0.45}s` } as CSSProperties} />
                  </div>
                ))}
              </div>
              <div className={styles.chartLabels}><span>Demand</span><span>Pricing</span><span>Performance</span></div>
            </div>
            <div className={`${styles.floatingCard} ${styles.revenueTop}`}>
              <span className={styles.cardIcon}>↗</span><div><small>Built around demand</small><strong>Smarter daily rates</strong></div>
            </div>
            <div className={`${styles.floatingCard} ${styles.revenueBottom}`}>
              <div className={styles.miniChart}><i /><i /><i /><i /></div><div><small>Every room. Every night.</small><strong>More revenue potential</strong></div>
            </div>
          </>
        ) : (
          <>
            <svg className={styles.connections} viewBox="0 0 440 340" fill="none">
              <path d="M90 76L220 170L350 76M80 264L220 170L360 264" stroke="rgba(102,177,89,.35)" strokeWidth="1.5" strokeDasharray="5 7" />
              <path d="M220 55V285" stroke="rgba(102,177,89,.12)" />
            </svg>
            <div className={styles.property}>
              <div className={styles.roof} />
              <div className={styles.building}>
                <div className={styles.windows}>{Array.from({ length: 6 }, (_, i) => <i key={i} />)}</div>
                <div className={styles.door} />
              </div>
              <strong>Your property</strong><small>One connected presence</small>
            </div>
            {[
              { name: 'Booking.com', detail: 'Listing setup' },
              { name: 'Airbnb', detail: 'Content & photos' },
              { name: 'Expedia', detail: 'Rates & availability' },
              { name: 'MakeMyTrip', detail: 'Channel connection' },
            ].map((platform, index) => (
              <div key={platform.name} className={`${styles.platform} ${styles[`platform${index}`]}`}>
                <span className={styles.platformMark}>↗</span><strong>{platform.name}</strong><small>{platform.detail}</small>
              </div>
            ))}
          </>
        )}
      </div>
      {variant === 'onboarding' && (
        <figcaption className={styles.caption}>
          Your property, connected across the channels that matter.
        </figcaption>
      )}
    </figure>
  )
}
