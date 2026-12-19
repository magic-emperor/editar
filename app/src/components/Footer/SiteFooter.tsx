import { useEffect, useRef, useState } from 'react'
import styles from './SiteFooter.module.css'

const LETTERS = ['E', 'D', 'I', 'T', 'A', 'R'] as const

export function SiteFooter() {
  const year = new Date().getFullYear()
  const wordmarkRef = useRef<HTMLDivElement>(null)
  const [revealed, setRevealed] = useState(false)

  useEffect(() => {
    const el = wordmarkRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(
      entries => {
        if (entries.some(e => e.isIntersecting)) {
          setRevealed(true)
          io.disconnect()
        }
      },
      { threshold: 0.12 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <footer className={styles.footer}>
      {/* ── Top section: 4-column editorial grid ── */}
      <div className={styles.top}>
        {/* Col 1 — Brand + Compact Kinetic Portfolio & LinkedIn Pills */}
        <div className={styles.brandCol}>
          <div className={styles.brandLogo}>
            <span className={styles.logoText}>E D I T A R</span>
          </div>
          <p className={styles.brandTagline}>
            A little simpler. A lot more private.
          </p>
          <p className={styles.brandSub}>
            Thoughtfully made for the way<br />you work.
          </p>

          <div className={styles.makerPills}>
            <a
              href="https://faizzanportfolio.netlify.app/"
              target="_blank"
              rel="noopener noreferrer"
              className={styles.makerPill}
              aria-label="Faizan Khan Portfolio"
            >
              <span className={styles.pillBeam} aria-hidden="true" />
              <span className={styles.pillIconWrap} aria-hidden="true">
                <svg className={styles.pillSvg} viewBox="0 0 20 20" fill="none">
                  <circle className={styles.pillOrbit} cx="10" cy="10" r="8.5" stroke="#e07a62" strokeOpacity="0.65" strokeWidth="1.2" strokeDasharray="12 16" strokeLinecap="round" />
                  <path d="M7.5 6.2H11L12.8 8V13.4C12.8 13.7 12.6 13.9 12.3 13.9H7.5C7.2 13.9 7 13.7 7 13.4V6.7C7 6.4 7.2 6.2 7.5 6.2Z" stroke="#f4f2ef" strokeWidth="1.1" strokeLinejoin="round" />
                </svg>
              </span>
              <span className={styles.pillRoll}>
                <span className={styles.pillText}>Portfolio</span>
                <span className={styles.pillTextAlt} aria-hidden="true">Portfolio ↗</span>
              </span>
            </a>

            <a
              href="https://www.linkedin.com/in/faizan-khan-personal-lkn/"
              target="_blank"
              rel="noopener noreferrer"
              className={styles.makerPill}
              aria-label="Faizan Khan LinkedIn"
            >
              <span className={styles.pillBeam} aria-hidden="true" />
              <span className={styles.pillIconWrap} aria-hidden="true">
                <svg className={styles.pillSvg} viewBox="0 0 20 20" fill="none">
                  <circle className={styles.pillOrbitReverse} cx="10" cy="10" r="8.5" stroke="#f4f2ef" strokeOpacity="0.55" strokeWidth="1.2" strokeDasharray="12 16" strokeLinecap="round" />
                  <path
                    className={styles.liStroke}
                    d="M7.6 9.3V13M7.6 7.3V7.4M9.8 13V9.3M9.8 10.7C9.8 9.7 10.6 9.1 11.4 9.1C12.3 9.1 12.8 9.8 12.8 10.8V13"
                    stroke="#e07a62"
                    strokeWidth="1.45"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className={styles.pillRoll}>
                <span className={styles.pillText}>LinkedIn</span>
                <span className={styles.pillTextAlt} aria-hidden="true">LinkedIn ↗</span>
              </span>
            </a>

            <a
              href="https://www.linkedin.com/in/syeda-mehnaz-8a1252392?utm_source=share_via&utm_content=profilec"
              target="_blank"
              rel="noopener noreferrer"
              className={styles.makerPill}
              aria-label="Aien LinkedIn"
            >
              <span className={styles.pillBeam} aria-hidden="true" />
              <span className={styles.pillIconWrap} aria-hidden="true">
                <svg className={styles.pillSvg} viewBox="0 0 20 20" fill="none">
                  <circle className={styles.pillOrbit} cx="10" cy="10" r="8.5" stroke="#e07a62" strokeOpacity="0.65" strokeWidth="1.2" strokeDasharray="12 16" strokeLinecap="round" />
                  <path
                    className={styles.liStroke}
                    d="M7.6 9.3V13M7.6 7.3V7.4M9.8 13V9.3M9.8 10.7C9.8 9.7 10.6 9.1 11.4 9.1C12.3 9.1 12.8 9.8 12.8 10.8V13"
                    stroke="#f4f2ef"
                    strokeWidth="1.35"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
              <span className={styles.pillRoll}>
                <span className={styles.pillText}>Aien</span>
                <span className={styles.pillTextAlt} aria-hidden="true">Aien ↗</span>
              </span>
            </a>
          </div>
        </div>

        {/* Col 2 — Less, But Better */}
        <div className={styles.col}>
          <span className={styles.colHeading}>LESS, BUT BETTER</span>
          <ul className={styles.colList}>
            <li>Less friction</li>
            <li>More focus</li>
            <li>More done</li>
          </ul>
        </div>

        {/* Col 3 — Private by Design */}
        <div className={styles.col}>
          <span className={styles.colHeading}>PRIVATE BY DESIGN</span>
          <p className={styles.colBody}>
            Your ideas. Your space.<br />
            A calmer place to make<br />
            things happen.
          </p>
        </div>

        {/* Col 4 — Make Room */}
        <div className={styles.col}>
          <span className={styles.colHeading}>MAKE ROOM FOR WHAT MATTERS</span>
          <p className={styles.colQuote}>
            Less friction.<br />
            More done.
          </p>
        </div>
      </div>

      {/* ── Giant wordmark with continuous specular gleam + staggered reveal ── */}
      <div ref={wordmarkRef} className={`${styles.wordmarkWrap} ${revealed ? styles.wordmarkIn : ''}`} aria-hidden="true">
        <div className={styles.wordmark}>
          {LETTERS.map((ch, idx) => (
            <span
              key={ch}
              className={styles.wordmarkChar}
              style={{ animationDelay: `${idx * 70}ms` }}
            >
              {ch}
            </span>
          ))}
        </div>
      </div>

      {/* ── Bottom strip ── */}
      <div className={styles.bottom}>
        <span className={styles.copyright}>
          © {year} EDITAR. All rights reserved.
        </span>
        <span className={styles.credit}>
          Designed and Developed by{' '}
          <a
            href="https://faizzanportfolio.netlify.app/"
            target="_blank"
            rel="noopener noreferrer"
            className={styles.creditLink}
          >
            Faizan Khan
          </a>
          <span className={styles.creditSep} aria-hidden="true">·</span>
          <a
            href="https://www.linkedin.com/in/faizan-khan-personal-lkn/"
            target="_blank"
            rel="noopener noreferrer"
            className={styles.creditLink}
          >
            LinkedIn
          </a>
          <span
            className={styles.testerSecret}
            title="Tested with care by Aien"
            aria-label="Tested with care by Aien"
          >
            <span className={styles.testerName}>
              Tested with care by{' '}
              <a
                href="https://www.linkedin.com/in/syeda-mehnaz-8a1252392?utm_source=share_via&utm_content=profilec"
                target="_blank"
                rel="noopener noreferrer"
                className={styles.creditLink}
              >
                Aien
              </a>
              <span className={styles.creditSep} aria-hidden="true">·</span>
              <a
                href="https://www.linkedin.com/in/syeda-mehnaz-8a1252392?utm_source=share_via&utm_content=profilec"
                target="_blank"
                rel="noopener noreferrer"
                className={styles.creditLink}
              >
                LinkedIn
              </a>
            </span>
          </span>
        </span>
        <span className={styles.motto}>Less noise. More possibility.</span>
      </div>
    </footer>
  )
}
