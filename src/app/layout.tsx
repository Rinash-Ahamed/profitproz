import type { Metadata, Viewport } from 'next'
import { GoogleAnalytics } from '@/components/analytics/GoogleAnalytics'
import { Inter } from 'next/font/google'
import { ServiceWorkerRegistration } from '@/components/pwa/ServiceWorkerRegistration'
import { AppDialogProvider } from '@/components/ui/AppDialogProvider'
import { MotionPreferences } from '@/components/ui/MotionPreferences'
import './globals.css'

const inter = Inter({
  subsets: ['latin'],
  variable: '--font-inter',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'ProfitPro - Hotel Revenue & Distribution',
  description:
    'Revenue management and OTA onboarding for hotels that want to grow. Dynamic pricing, market intelligence, and full-channel setup across 7+ platforms.',
  keywords:
    'hotel revenue management, OTA onboarding, hotel distribution, dynamic pricing, Booking.com, MakeMyTrip',
  manifest: '/manifest.webmanifest',
  applicationName: 'ProfitPro Portal',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'ProfitPro',
  },
  formatDetection: {
    telephone: false,
  },
  icons: {
    icon: [
      { url: '/icons/pwa-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/pwa-512.png', sizes: '512x512', type: 'image/png' },
    ],
    shortcut: '/icons/pwa-192.png',
    apple: '/icons/apple-touch-icon.png',
  },
  openGraph: {
    title: 'ProfitPro - Turn Potential Into Profit',
    description: 'Hotel revenue management and OTA distribution specialists.',
    type: 'website',
  },
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#09090b',
  colorScheme: 'dark',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <head>
        <meta name="apple-mobile-web-app-capable" content="yes" />
      </head>
      <body className="bg-zinc-1000 text-ink font-sans antialiased overflow-x-hidden">
        <MotionPreferences>
          <AppDialogProvider>{children}</AppDialogProvider>
        </MotionPreferences>
        <ServiceWorkerRegistration />
        <GoogleAnalytics production={process.env.NODE_ENV === 'production' && process.env.VERCEL_ENV !== 'preview'} />
      </body>
    </html>
  )
}
