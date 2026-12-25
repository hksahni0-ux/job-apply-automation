import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { toast } from 'sonner'
import { AppShell } from '@/components/app-shell'
import { Page, PageSkeleton } from '@/components/page'

const Landing = lazy(() => import('@/pages/landing'))
const Login = lazy(() => import('@/pages/login'))
const Dashboard = lazy(() => import('@/pages/dashboard'))
const Profile = lazy(() => import('@/pages/profile'))
const Preferences = lazy(() => import('@/pages/preferences'))
const Answers = lazy(() => import('@/pages/answers'))
const Account = lazy(() => import('@/pages/settings/account'))
const Keys = lazy(() => import('@/pages/settings/keys'))
const Email = lazy(() => import('@/pages/settings/email'))
const Billing = lazy(() => import('@/pages/settings/billing'))
const Admin = lazy(() => import('@/pages/admin'))

// Messages the server sends back in the address (?ok= / ?err=), e.g. after connecting Gmail.
function UrlToasts() {
  const { search, pathname } = useLocation()
  useEffect(() => {
    const p = new URLSearchParams(search)
    const ok = p.get('ok'), err = p.get('err')
    if (ok) toast.success(ok)
    if (err) toast.error(err)
    if (ok || err) { p.delete('ok'); p.delete('err'); window.history.replaceState(null, '', pathname + (p.toString() ? `?${p}` : '')) }
  }, [search, pathname])
  return null
}

export default function App() {
  return (
    <Suspense fallback={<Page><PageSkeleton /></Page>}>
      <UrlToasts />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<Login />} />
        <Route element={<AppShell />}>
          <Route path="/app" element={<Dashboard />} />
          <Route path="/app/profile" element={<Profile />} />
          <Route path="/app/preferences" element={<Preferences />} />
          <Route path="/app/answers" element={<Answers />} />
          <Route path="/app/account" element={<Account />} />
          <Route path="/app/keys" element={<Keys />} />
          <Route path="/app/email" element={<Email />} />
          <Route path="/app/billing" element={<Billing />} />
          <Route path="/app/settings" element={<Navigate to="/app/account" replace />} />
          <Route path="/admin" element={<Admin />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  )
}
