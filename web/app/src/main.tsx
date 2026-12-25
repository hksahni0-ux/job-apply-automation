import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { ThemeProvider } from 'next-themes'
import { QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import './index.css'
import App from './App'
import { SignedOut } from './lib/api'

// The landing page also checks /api/me to show signed-in visitors their dashboard.
// Only redirect on protected app pages, where a 401 means the session expired.
const toLogin = () => {
  const path = window.location.pathname
  if (!path.startsWith('/app/') && path !== '/app' && path !== '/admin') return
  window.location.href = `/login?returnTo=${encodeURIComponent(window.location.pathname + window.location.search)}`
}
const queryClient = new QueryClient({
  queryCache: new QueryCache({ onError: (e) => { if (e instanceof SignedOut) toLogin() } }),
  defaultOptions: { queries: { staleTime: 30_000, retry: (n, e) => !(e instanceof SignedOut) && n < 3 } },
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider attribute="class" storageKey="jb-theme" defaultTheme="system" enableSystem themes={['light', 'warm', 'dark']} disableTransitionOnChange>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <TooltipProvider delayDuration={200}>
          <App />
          <Toaster position="top-right" richColors closeButton />
        </TooltipProvider>
      </BrowserRouter>
    </QueryClientProvider>
    </ThemeProvider>
  </StrictMode>,
)
